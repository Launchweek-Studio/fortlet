import { claudeBudgetState, grokSpend, openSpend } from "@/lib/budget/caps";
import { claudeKey, claudeKeyProblem } from "@/lib/claude-key";
import { ownClaude, PAYS_BY_USE, PLAN } from "@/lib/own-claude";
import { recentProviderTrouble } from "@/lib/db/queries";
import { claudeRunsOn, grokCap, openCap } from "@/lib/settings";
import { xSearchGoesToApi } from "./grok";
import { cliStatus, type Level } from "./health";
import { localModels, PlainProblem } from "./ollama";
import { keyProblem } from "./read-results";
import { activeOpenModel } from "@/lib/orchestrator/prompt";

// One line per provider for the header dots and the Providers page: is it ready, and which path does it use.
export interface ProviderStatus { id: "claude" | "chatgpt" | "gemini" | "grok" | "open"; name: string; level: Level; detail: string; fix?: string; path: string }

const g = globalThis as { __fortletStatus?: { at: number; value: ProviderStatus[] } };
const FRESH_MS = 60_000;
export const forgetProviderStatus = () => { g.__fortletStatus = undefined; }; // a choice in Settings shows at once

// Null until the user has chosen an open model. Only looks at Ollama's list, or for a token: no model is asked anything.
async function openStatus(): Promise<ProviderStatus | null> {
  const open = activeOpenModel();
  if (!open) return null;
  if (open.place === "huggingface") {
    const spent = openSpend(), cap = openCap(), used = `$${spent.toFixed(2)} of $${cap.toFixed(2)}`;
    const hosted = { id: "open" as const, name: "Open model", path: `${open.model}, on Hugging Face's servers (${used} used)` };
    const token = process.env.HF_TOKEN?.trim(), odd = token && keyProblem("HF_TOKEN", token);
    if (odd) return { ...hosted, level: "fail", detail: odd, fix: "Paste the token again, then restart Fortlet" };
    if (!token) return { ...hosted, level: "fail", detail: "there is no Hugging Face token", fix: "Make a token (Settings, under Open model, has the link), add HF_TOKEN=... to .env.local, then restart Fortlet" };
    if (spent >= cap * 0.8) return { ...hosted, level: "warn", detail: `close to its monthly cap (${used})`, fix: "Raise the open model's cap in Settings." };
    return { ...hosted, level: "ok", detail: `ready, ${open.model}` };
  }
  const base = { id: "open" as const, name: "Open model", path: `${open.model}, on this Mac (Ollama)` };
  try {
    return (await localModels()).some((m) => m.name === open.model)
      ? { ...base, level: "ok", detail: `ready, ${open.model}` }
      : { ...base, level: "fail", detail: `${open.model} is not in Ollama any more`, fix: "Pick another model in Settings, or download it again" };
  } catch (e) {
    return { ...base, level: "fail", ...(e instanceof PlainProblem ? { detail: e.detail, fix: e.fix } : { detail: "Ollama does not answer", fix: "Restart Ollama" }) };
  }
}

// Free to run (no model is called), and remembered for a minute so page loads do not keep starting CLIs.
export async function providerStatus(refresh = false): Promise<ProviderStatus[]> {
  if (!refresh && g.__fortletStatus && Date.now() - g.__fortletStatus.at < FRESH_MS) return g.__fortletStatus.value;
  const [cli, open, own] = await Promise.all([cliStatus(), openStatus(), claudeRunsOn() === "own" ? ownClaude() : null]);
  const trouble = new Map(recentProviderTrouble().map((t) => [t.provider, t.problem]));
  // A failed handoff in the past hour outranks a login check that still looks fine.
  const withTrouble = (s: ProviderStatus): ProviderStatus =>
    s.level === "ok" && trouble.has(s.id) ? { ...s, level: "fail", detail: `${trouble.get(s.id)} at its last handoff` } : s;

  const claude = claudeBudgetState(), oddKey = claudeKeyProblem(), used = `$${claude.spent.toFixed(2)} of $${claude.budget.toFixed(2)}`;
  const claudeStatus: ProviderStatus = {
    id: "claude", name: "Claude", path: own ? "your own Claude Code" : "your Anthropic API key",
    ...(own ? ("problem" in own ? { level: "fail", detail: own.problem, fix: own.fix }
        : own.signIn !== PLAN ? { level: "warn", detail: PAYS_BY_USE, fix: "claude auth login   (to use your plan)" }
        : { level: "ok", detail: "ready, signed in with your Claude plan" })
      : !claudeKey() ? { level: "fail", detail: "there is no Anthropic API key", fix: "Make a key at https://platform.claude.com, add ANTHROPIC_API_KEY=... to .env.local, then restart Fortlet" }
      : oddKey ? { level: "fail", detail: oddKey, fix: "Paste the key again, then restart Fortlet" }
      : claude.level === "out" ? { level: "fail", detail: `the monthly budget is used up (${used})`, fix: "Raise the budget in Settings." }
      : claude.level === "low" ? { level: "warn", detail: `the monthly budget is running low (${used})` }
      : { level: "ok", detail: `a key is set (${used} used). Run the full check to test it` }),
  };

  const chatgpt: ProviderStatus = !cli.chatgpt.installed
    ? { id: "chatgpt", name: "ChatGPT", path: "ChatGPT plan (Codex CLI)", level: "fail", detail: "Codex CLI is not installed", fix: "Install it from https://developers.openai.com/codex/cli   then run: codex login" }
    : !cli.chatgpt.signedIn
      ? { id: "chatgpt", name: "ChatGPT", path: "ChatGPT plan (Codex CLI)", level: "fail", detail: "signed out", fix: "codex login" }
      : { id: "chatgpt", name: "ChatGPT", path: "ChatGPT plan (Codex CLI)", level: "ok", detail: "ready, signed in" };

  const left = cli.gemini.allowanceLeft, resets = cli.gemini.allowanceResets?.slice(0, 10);
  const geminiPath = "Google plan (Antigravity CLI)";
  const gemini: ProviderStatus = !cli.gemini.installed
    ? { id: "gemini", name: "Gemini", path: geminiPath, level: "fail", detail: "Antigravity CLI is not installed", fix: "Install it from https://antigravity.google   then run: agy login" }
    : !cli.gemini.signedIn
      ? { id: "gemini", name: "Gemini", path: geminiPath, level: "fail", detail: "signed out", fix: "agy login" }
      : left !== undefined && left <= 0
        ? { id: "gemini", name: "Gemini", path: geminiPath, level: "fail", detail: `weekly allowance used up${resets ? `, resets ${resets}` : ""}`, fix: "Nothing to do but wait. Until then Claude uses its own web search." }
        : left !== undefined && left <= 20
          ? { id: "gemini", name: "Gemini", path: geminiPath, level: "warn", detail: `only ${left}% of the weekly allowance left${resets ? `, resets ${resets}` : ""}` }
          : { id: "gemini", name: "Gemini", path: geminiPath, level: "ok", detail: left === undefined ? "ready, signed in" : `ready, ${left}% of the weekly allowance left` };

  const hasKey = !!process.env.XAI_API_KEY?.trim();
  const toApi = xSearchGoesToApi();
  const cap = grokCap(), spent = grokSpend();
  const grokSignedIn = cli.grok.installed && cli.grok.signedIn;
  const xPath = !toApi && grokSignedIn ? "your Grok plan (CLI)" : hasKey ? `paid xAI API ($${spent.toFixed(2)} of $${cap.toFixed(2)} used)` : "not available";
  const grok: ProviderStatus = {
    id: "grok", name: "Grok",
    path: `Chat: ${grokSignedIn ? "your Grok plan (CLI)" : hasKey ? "paid xAI API" : "not available"}. X search: ${xPath}.`,
    ...(!grokSignedIn && !hasKey
      ? { level: "fail" as const, ...(cli.grok.installed
          ? { detail: "signed out, and no xAI API key", fix: "grok login   (or add XAI_API_KEY to .env.local)" }
          : { detail: "Grok CLI is not installed, and no xAI API key", fix: "Install it from https://x.ai/cli   then run: grok login   (or add XAI_API_KEY to .env.local)" }) }
      : xPath === "not available"
        ? { level: "warn" as const, detail: "chat works, but X search is not on this Grok plan and there is no xAI API key", fix: "Create a key at https://console.x.ai, add XAI_API_KEY=... to .env.local, then restart Fortlet." }
        : hasKey && toApi && spent >= cap * 0.8
          ? { level: "warn" as const, detail: `X search is close to its monthly cap ($${spent.toFixed(2)} of $${cap.toFixed(2)})`, fix: "Raise the Grok monthly cap in Settings." }
          : { level: "ok" as const, detail: "ready" }),
  };

  const value = [claudeStatus, withTrouble(chatgpt), withTrouble(gemini), withTrouble(grok), ...(open ? [withTrouble(open)] : [])];
  g.__fortletStatus = { at: Date.now(), value };
  return value;
}
