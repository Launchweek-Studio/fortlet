// Checks that every login and tool Fortlet needs is working, with the exact fix for anything that is not.
// Used by "npm run doctor" and by the Providers page. Nothing here touches the database.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { claudeEnv, claudeKeyProblem } from "../claude-key";
import { ownClaude, PAYS_BY_USE, PLAN } from "../own-claude";
import { agyFence, asOwnProject, GROK_FENCE, grokProgram, limitsProblem } from "./file-fence";
import { hubUrl } from "./hugging-face";
import { ollamaVersion, PlainProblem } from "./ollama";
import { keyProblem } from "./read-results";
import { runSubprocess } from "./run-subprocess";
import { TOKEN_LINK } from "./types";
import { dataDir } from "../data-dir";

export type Level = "ok" | "warn" | "fail";
export interface Check { name: string; status: Level; detail: string; fix?: string }
// Reads a key such as XAI_API_KEY. The app reads its environment; the doctor script also reads .env.local.
export type KeyReader = (name: string) => string | undefined;

const ok = (name: string, detail: string): Check => ({ name, status: "ok", detail });
const warn = (name: string, detail: string, fix: string): Check => ({ name, status: "warn", detail, fix });
const fail = (name: string, detail: string, fix: string): Check => ({ name, status: "fail", detail, fix });

// One folder, reused by every check run, so the CLIs never run in the project or the home folder.
function scratch(name: string) {
  const dir = dataDir("scratch", "doctor", name);
  return asOwnProject(dir);
}
const sh = (cmd: string, args: string[], timeoutMs = 15_000, cwd?: string) => runSubprocess({ cmd, args, timeoutMs, cwd });
const firstLine = (s: string) => s.trim().split("\n")[0]?.slice(0, 160) ?? "";
const QUOTA = /quota|rate.?limit|usage limit|exhausted/i;

// --- quick checks: free, no model is called. Used for the status dots.

export interface CliStatus { installed: boolean; signedIn: boolean; allowanceLeft?: number; allowanceResets?: string }

async function signedIn(cmd: string, versionArgs: string[], statusArgs: string[], test: (r: { code: number | null; stdout: string; stderr: string }) => boolean): Promise<CliStatus> {
  if ((await sh(cmd, versionArgs)).code !== 0) return { installed: false, signedIn: false };
  return { installed: true, signedIn: test(await sh(cmd, statusArgs)) };
}

// "agy usage" prints a line like: Gemini Models   Weekly Limit Remaining   0%   2026-12-24T23:12:14Z
export function readAgyUsage(output: string): { allowanceLeft?: number; allowanceResets?: string } {
  const line = output.split("\n").find((l) => /remaining/i.test(l)) ?? "";
  const percent = /(\d+(?:\.\d+)?)\s*%/.exec(line)?.[1];
  return { allowanceLeft: percent === undefined ? undefined : Number(percent), allowanceResets: /\d{4}-\d{2}-\d{2}T[\d:.]+Z?/.exec(line)?.[0] };
}

export async function cliStatus(): Promise<{ chatgpt: CliStatus; gemini: CliStatus; grok: CliStatus }> {
  const [chatgpt, gemini, grok] = await Promise.all([
    signedIn("codex", ["--version"], ["login", "status"], (r) => /logged in/i.test(r.stdout + r.stderr) && !/not logged in/i.test(r.stdout + r.stderr)),
    signedIn("agy", ["--version"], ["login", "--status"], (r) => r.code === 0),
    signedIn("grok", ["--version"], ["whoami"], (r) => r.code === 0),
  ]);
  if (gemini.signedIn) Object.assign(gemini, readAgyUsage((await sh("agy", ["usage"], 20_000)).stdout));
  return { chatgpt, gemini, grok };
}

// --- the full check: makes one tiny real call per provider, so it runs only when asked for.

async function checkBasics(): Promise<Check[]> {
  const major = Number(process.versions.node.split(".")[0]);
  const pnpm = await sh("pnpm", ["--version"]);
  return [
    major >= 22 ? ok("Node", process.version) : fail("Node", `${process.version} is too old`, "Install Node 22 or newer from https://nodejs.org"),
    pnpm.code === 0
      ? ok("pnpm", pnpm.stdout.trim())
      : warn("pnpm", "not installed as its own command (everything still runs through corepack)", "corepack enable pnpm   (optional; until then use: corepack pnpm <command>)"),
  ];
}

// One tiny Haiku call through the Agent SDK. apiKeySource says which credential actually served it.
async function claudeCall(apiKey: string) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 90_000);
  let source = "unknown", success = false, error = "";
  try {
    for await (const m of query({
      prompt: "Reply with exactly: OK",
      options: {
        model: "claude-haiku-5-5",
        cwd: scratch("claude"),
        env: claudeEnv("doctor", apiKey), // replaces the environment: this key and nothing else
        settingSources: [], // none of the Claude Code settings, CLAUDE.md files or skills on this Mac
        settings: { disableClaudeAiConnectors: true },
        tools: [],
        systemPrompt: "You are a connectivity check. Reply with exactly: OK",
        maxTurns: 1,
        persistSession: false,
        abortController: abort,
      },
    })) {
      if (m.type === "system" && m.subtype === "init") {
        source = m.apiKeySource;
        if (source !== "ANTHROPIC_API_KEY") break;
      }
      if (m.type === "assistant" && m.error) error = m.error;
      if (m.type === "result") {
        success = m.subtype === "success" && !m.is_error;
        if (!success && !error) error = m.subtype;
      }
    }
  } catch (e) {
    error ||= abort.signal.aborted ? "timed out after 90 s" : firstLine(String((e as Error).message ?? e));
  } finally {
    clearTimeout(timer);
  }
  return { source, success, error };
}

const WORDS: Record<string, string> = { authentication_failed: "Anthropic rejected it", billing_error: "the account has no credit to pay with" };
async function checkClaude(key: KeyReader): Promise<Check[]> {
  const name = "Claude API key", apiKey = key("ANTHROPIC_API_KEY") ?? "", fix = "Make a key at https://platform.claude.com (it needs some credit too), and add ANTHROPIC_API_KEY=... to .env.local";
  if (!apiKey) return [fail(name, "not set, and Claude does not work without it", fix)];
  const odd = claudeKeyProblem(apiKey);
  if (odd) return [fail(name, odd, "Paste the key again, then restart Fortlet")];
  const r = await claudeCall(apiKey);
  return [r.success && r.source === "ANTHROPIC_API_KEY" ? ok(name, "works (Haiku answered)")
    : r.error === "rate_limit" ? warn(name, "accepted, but it is being used too fast right now", "Wait a minute, then try again")
    : fail(name, WORDS[r.error] ?? (r.error || `Claude was about to use "${r.source}", not the key`), "Check the key and the credit balance at https://platform.claude.com, then update .env.local")];
}

// Only asks the program itself: nothing of the user's limits is used.
async function checkOwnClaude(): Promise<Check[]> {
  const name = "Claude (your own Claude Code)", r = await ownClaude();
  if ("problem" in r) return [fail(name, r.problem, r.fix)];
  return [r.signIn === PLAN ? ok(name, "installed, new enough and signed in with your Claude plan (it was not asked anything)") : warn(name, PAYS_BY_USE, "claude auth login   (to use your plan)")];
}

async function checkCodex(): Promise<Check[]> {
  const name = "ChatGPT (Codex CLI)";
  const v = await sh("codex", ["--version"]);
  if (v.code !== 0) return [warn(name, "not installed (optional)", "Install it from https://developers.openai.com/codex/cli   then run: codex login")];
  const s = await sh("codex", ["login", "status"]);
  const text = s.stdout + s.stderr;
  const off = await limitsProblem("codex");
  if (off) return [fail(name, off.problem, off.fix)];
  if (/logged in using chatgpt/i.test(text)) return [ok(name, `${v.stdout.trim()}, signed in with ChatGPT`)];
  if (/api key/i.test(text)) return [fail(name, "signed in with an API key, which bills the API instead of your ChatGPT plan", "codex logout   then: codex login   and choose Sign in with ChatGPT")];
  return [fail(name, "not signed in", "codex login")];
}

async function checkAgy(): Promise<Check[]> {
  const name = "Gemini (Antigravity CLI)";
  const v = await sh("agy", ["--version"]);
  if (v.code !== 0) return [warn(name, "not installed (optional)", "Install the Antigravity CLI from https://antigravity.google   then run: agy login")];
  if ((await sh("agy", ["login", "--status"])).code !== 0) return [fail(name, "not signed in", "agy login")];
  const off = await limitsProblem("agy");
  if (off) return [fail(name, off.problem, off.fix)];
  const usage = readAgyUsage((await sh("agy", ["usage"], 20_000)).stdout);
  const dir = scratch("agy");
  const r = await sh("agy", ["-p", "Reply with exactly: AGY_OK", "--print-timeout", "2m", ...agyFence(dir)], 150_000, dir);
  const left = usage.allowanceLeft === undefined ? "" : `, ${usage.allowanceLeft}% of the weekly allowance left${usage.allowanceResets ? ` (resets ${usage.allowanceResets.slice(0, 10)})` : ""}`;
  if (r.stdout.includes("AGY_OK")) {
    return [usage.allowanceLeft !== undefined && usage.allowanceLeft <= 20
      ? warn(name, `${v.stdout.trim()}, signed in, answers${left}`, "Research may stop early until the allowance resets. Claude falls back to its own web search.")
      : ok(name, `${v.stdout.trim()}, signed in, headless mode returns output${left}`)];
  }
  if (QUOTA.test(r.stdout + r.stderr)) return [warn(name, `signed in, but out of quota right now${left}`, "agy usage   (shows when it resets)")];
  return [fail(name, `signed in, but headless mode returned ${r.timedOut ? "nothing before the 150 s timeout" : `"${firstLine(r.stdout || r.stderr) || "nothing"}"`}`,
    'Run in Terminal: agy -p "say hi"   If that prints nothing either, update the Antigravity CLI: https://antigravity.google')];
}

const X_LINK = /https?:\/\/(x|twitter)\.com\/\w+\/status\/\d+/;

async function checkGrok(key: KeyReader): Promise<Check[]> {
  const out: Check[] = [];
  let cliXSearch = false, cliNote = "the Grok CLI is not installed";
  const v = await sh("grok", ["--version"]), off = await limitsProblem("grok");
  if (v.code !== 0) {
    out.push(warn("Grok CLI", "not installed (optional)", "Only useful if you have SuperGrok or X Premium+. Install it from https://x.ai/cli   then run: grok login"));
  } else if ((await sh("grok", ["whoami"])).code !== 0) {
    cliNote = "the Grok CLI is not signed in";
    out.push(warn("Grok CLI", "not signed in", "grok login"));
  } else if (off) {
    cliNote = "the Grok CLI may not be started";
    out.push(fail("Grok CLI", off.problem, off.fix));
  } else {
    const plan = /Plan:\s*(.+)/.exec((await sh("grok", ["usage"])).stdout)?.[1]?.trim() ?? "unknown";
    out.push(ok("Grok CLI", `${firstLine(v.stdout)}, signed in, plan: ${plan} (chat runs on it)`));
    const dir = scratch("grok");
    const r = await sh(grokProgram(), ["-p",
      "Use only your built-in X (Twitter) search tool, not web search, to find the single most recent post from the account @xai. Reply with only the post link in the form https://x.com/<handle>/status/<id> and its date. If X search is unavailable, say so and do not invent a link.",
      "--output-format", "json", "--max-turns", "6", ...GROK_FENCE], 150_000, dir);
    let answer = r.stdout;
    try { answer = JSON.parse(r.stdout).result ?? answer; } catch { /* not JSON, use raw text */ }
    cliXSearch = X_LINK.test(answer);
    cliNote = r.timedOut ? "the Grok CLI timed out" : `the Grok CLI said: "${firstLine(answer.split("\n").filter(Boolean).pop() ?? "")}"`;
  }

  const name = "Grok X search";
  const xai = key("XAI_API_KEY");
  if (cliXSearch) return [...out, ok(name, "works through the Grok CLI (plan path active)")];
  if (!xai) return [...out, warn(name, `not available (optional): ${cliNote}, and XAI_API_KEY is not set`,
    "Create a key at https://console.x.ai, add some prepaid credit, and add XAI_API_KEY=... to .env.local   (SuperGrok or X Premium+ may also unlock it in the CLI; not confirmed)")];
  const odd = keyProblem("XAI_API_KEY", xai);
  if (odd) return [...out, fail(name, odd, "Paste the key again, then restart Fortlet")];
  // Listing models is free and proves the key works. No x_search call, so no per-post charges.
  const res = await fetch("https://api.x.ai/v1/models", { headers: { Authorization: `Bearer ${xai}` }, signal: AbortSignal.timeout(15_000) })
    .then((r) => (r.ok ? "" : `HTTP ${r.status}`), (e) => String(e.message));
  return [...out, res === ""
    ? ok(name, `xAI API key accepted (API path active; prepaid balance is not checked here; ${cliNote})`)
    : fail(name, `XAI_API_KEY was rejected (${res})`, "Check the key and prepaid balance at https://console.x.ai, then update .env.local")];
}

function checkKeys(key: KeyReader): Check[] {
  return [
    key("OPENAI_API_KEY")
      ? warn("OPENAI_API_KEY", "is set. Codex would bill the API instead of your ChatGPT plan (the app hides it from Codex, but remove it to be safe)", "Delete OPENAI_API_KEY from .env.local and from your shell profile (~/.zshrc)")
      : ok("OPENAI_API_KEY", "absent (good: Codex uses your ChatGPT plan)"),
  ];
}

// Only while an open model is switched on, and only whether Ollama answers, or whether Hugging Face knows the token. Free: the model itself is never asked anything here.
export interface OpenChoice { place: string; model: string }
export async function checkOpenModel(open: OpenChoice | null | undefined, key: KeyReader = envKey): Promise<Check[]> {
  if (!open) return [];
  const { model } = open;
  if (open.place === "huggingface") {
    const name = "Open model (Hugging Face)", token = key("HF_TOKEN");
    if (!token) return [warn(name, "there is no token yet (HF_TOKEN)", `Make one at ${TOKEN_LINK}   and add HF_TOKEN=... to .env.local`)];
    const odd = keyProblem("HF_TOKEN", token);
    if (odd) return [fail(name, odd, "Paste the token again, then restart Fortlet")];
    const res = await fetch(`${hubUrl()}/api/whoami-v2`, { headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!res) return [warn(name, "Hugging Face did not answer", "Check that you are online")];
    if (res.status === 401) return [fail(name, "Hugging Face did not accept the token", `Make a new one at ${TOKEN_LINK}   and update HF_TOKEN in .env.local`)];
    return [res.ok ? ok(name, `token accepted (${model} was not asked anything, and credit is not checked here)`) : warn(name, `Hugging Face answered with error ${res.status}`, "Try again later")];
  }
  const name = "Open model (Ollama)";
  try {
    return [ok(name, `Ollama ${await ollamaVersion()} answers (your model, ${model}, was not asked anything)`)];
  } catch (e) {
    return [e instanceof PlainProblem ? warn(name, e.detail, e.fix ?? "See README.md") : warn(name, "Ollama does not answer", "Restart Ollama")];
  }
}

export const envKey: KeyReader = (name) => process.env[name]?.trim() || undefined;

export async function fullChecks(key: KeyReader = envKey, openModel?: OpenChoice | null, claude: "key" | "own" = "key"): Promise<Check[]> {
  return (await Promise.all([checkBasics(), claude === "own" ? checkOwnClaude() : checkClaude(key), checkCodex(), checkAgy(), checkGrok(key), checkOpenModel(openModel, key), checkKeys(key)])).flat();
}
