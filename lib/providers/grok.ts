import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import OpenAI from "openai";
import { EXPECTED_CALL_USD, grokCapProblem } from "@/lib/budget/caps";
import { getSetting, setSetting } from "@/lib/db/queries";
import { grokPath } from "@/lib/settings";
import { failure, firstLine } from "./artifacts";
import { GROK_FENCE, grokProgram, limitsProblem, scratchDir } from "./file-fence";
import { estimateTokens, grokCostUsd, keyProblem, notCharged, xCitations } from "./read-results";
import { onPath, runCli, runSubprocess, withLimit } from "./run-subprocess";
import type { DelegateRequest, DelegateResult } from "./types";
import { dataDir } from "../data-dir";

const NAME = "Grok (Grok Build CLI)";
const LOGIN_FIX = "grok login";
const API_MODEL = "grok-4.7"; // xAI's flagship per its model docs, checked 2026-12-17. The CLI reports the same model.
const NO_SEARCH = "X_SEARCH_UNAVAILABLE";
const REMEMBER = "grok_cli_x_search_unavailable_at";
const DAY = 24 * 60 * 60 * 1000;

// True when an X search will skip the CLI and use the paid API: the user chose "API only" in Settings,
// the CLI said within the past day that X search is not on this account, or there is a key and no CLI.
export const xSearchGoesToApi = () => grokPath() === "api" || Date.now() - Number(getSetting(REMEMBER) ?? 0) < DAY || (!!process.env.XAI_API_KEY?.trim() && !onPath("grok"));

// A full check saw the CLI do an X search, so the app stops skipping it.
export const xSearchWorksInCli = () => setSetting(REMEMBER, "0");

interface Filters { handles: string[]; from?: string; to?: string }
type Outcome = DelegateResult & { searchUnavailable?: boolean };

// Grok has two paths. Plan path: the official Grok Build CLI on the user's Grok login (free of extra charges).
// API path: xAI's paid API, used for X search when the CLI cannot do it, or when the CLI is signed out or out of quota.
export async function askGrok(req: DelegateRequest): Promise<DelegateResult> {
  const started = Date.now();
  const o = req.options ?? {};
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const filters: Filters = {
    handles: (Array.isArray(o.handles) ? o.handles : []).map((h) => String(h).replace(/^@/, "").trim()).filter(Boolean).slice(0, 20),
    from: day(o.from_date),
    to: day(o.to_date),
  };
  const isSearch = req.mode === "x_search";

  const skipCli = isSearch && xSearchGoesToApi();
  let cli: Outcome | null = null;
  if (!skipCli) {
    cli = await viaCli(req, filters, started);
    if (cli.ok || !(cli.searchUnavailable || cli.needsLogin || cli.quotaHit)) return cli;
    if (cli.searchUnavailable) setSetting(REMEMBER, String(Date.now()));
  }

  // The paid path from here on. The cap is checked first, so a blocked call says so even before a key exists.
  const blocked = grokCapProblem();
  if (blocked) {
    return {
      provider: "grok", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, path: "api",
      error: `Blocked: ${blocked}. The user can raise the cap in Settings (Grok monthly cap).`,
    };
  }
  const key = process.env.XAI_API_KEY?.trim();
  if (!key) {
    if (cli && !cli.searchUnavailable) return cli; // signed out or out of quota, with its own fix line
    return {
      provider: "grok", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started,
      error: "X search is not available through the Grok CLI on this account, and the paid API path has no key. Fix: add XAI_API_KEY to .env.local (create one at console.x.ai), then restart Fortlet.",
    };
  }
  const odd = keyProblem("XAI_API_KEY", key);
  if (odd) return { provider: "grok", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, needsLogin: true, error: `${odd}. Nothing was sent. Fix: paste the key again, then restart Fortlet.` };
  return viaApi(req, filters, key, started);
}

async function viaCli(req: DelegateRequest, f: Filters, started: number): Promise<Outcome> {
  const off = await limitsProblem("grok");
  if (off) return { provider: "grok", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, path: "plan", error: `${off.problem}. Fix: ${off.fix}` };
  const dir = scratchDir(req.taskId);
  const isSearch = req.mode === "x_search";
  const prompt = isSearch
    ? `Use your built-in X search tools to do the task below. Do not create or modify files.\n` +
      `Return each relevant post with its author handle, its date (YYYY-MM-DD), a one-line summary or quote, and its link in the form https://x.com/<handle>/status/<id>.\n` +
      (f.handles.length ? `Only look at posts from these accounts: ${f.handles.map((h) => `@${h}`).join(", ")}.\n` : "") +
      (f.from || f.to ? `Only include posts${f.from ? ` from ${f.from}` : ""}${f.to ? ` up to ${f.to}` : ""}.\n` : "") +
      `If X search is not available to you, reply with exactly: ${NO_SEARCH}\n\nTask: ${req.brief}`
    : `Answer the task below directly. Do not create or modify files.\n\nTask: ${req.brief}`;

  // Flags verified against `grok --help` (grok 2.0.21). What it can reach on this Mac: file-fence.ts.
  const r = await withLimit("grok", 1, async () => {
    req.onRunning?.();
    const who = await runSubprocess({ cmd: "grok", args: ["whoami"], timeoutMs: 15_000 });
    if (!who.missing && who.code !== 0) return { ...who, needsLogin: true, quotaHit: false, cancelled: false };
    return runCli({
      taskId: req.taskId,
      cmd: grokProgram(),
      // Nobody can approve a command or a file change here, and Grok drops its whole answer when it asks for one. So it gets neither tool.
      args: ["-p", prompt, "--output-format", "json", "--max-turns", "12", ...GROK_FENCE],
      cwd: dir,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
    });
  });
  const failed = failure("grok", NAME, LOGIN_FIX, r, started);
  if (failed) return failed;

  let text = r.stdout.trim(), cliError = false;
  try {
    const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    text = String(json.result ?? json.text ?? "").trim();
    cliError = json.is_error === true;
  } catch { /* not JSON: keep the plain text */ }

  const citations = isSearch ? xCitations(text) : [];
  const base = { provider: "grok" as const, text, images: [], citations, durationMs: Date.now() - started, path: "plan" as const };
  if (isSearch && citations.length === 0 && (text.includes(NO_SEARCH) || /x search is(n't| not) available|not available (for|on) (this|your) account/i.test(text))) {
    return { ...base, ok: false, searchUnavailable: true, error: "X search is not available through the Grok CLI on this account." };
  }
  if (cliError || !text) return { ...base, ok: false, error: `Grok failed: ${firstLine(text) || "it returned an empty answer."}` };
  return { ...base, ok: true };
}

async function viaApi(req: DelegateRequest, f: Filters, key: string, started: number): Promise<DelegateResult> {
  const base = { provider: "grok" as const, text: "", images: [], citations: [], path: "api" as const };
  const fail = (extra: Partial<DelegateResult>): DelegateResult => ({ ...base, ok: false, durationMs: Date.now() - started, ...extra });
  const isSearch = req.mode === "x_search";
  // The API's end date is exclusive, so move it one day on to include the day that was asked for.
  const dayAfter = (d: string) => new Date(Date.parse(d) + DAY).toISOString().slice(0, 10);
  const search = { type: "x_search", ...(f.handles.length && { allowed_x_handles: f.handles }), ...(f.from && { from_date: f.from }), ...(f.to && { to_date: dayAfter(f.to) }) };
  const body = {
    model: API_MODEL,
    input: isSearch
      ? `Search X for the task below. For every relevant post give the author handle, the date, a one-line summary or quote, and the link to the post.\n\nTask: ${req.brief}`
      : req.brief,
    ...(isSearch && { tools: [search] }),
  };

  // Never retried here: a quota error must not repeat.
  const client = new OpenAI({
    apiKey: key, baseURL: "https://api.x.ai/v1", maxRetries: 0, organization: null, project: null,
    // The package also reads extra headers meant for OpenAI from this Mac's environment. Only these three lines go out, whatever it finds.
    fetch: (url, init) => fetch(url, { ...init, redirect: "error", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" } }),
  });
  const logDir = dataDir("logs");
  mkdirSync(logDir, { recursive: true });
  const log = (text: string) => appendFileSync(join(logDir, `${req.taskId}.log`), text.replaceAll(key, "[key]"));

  // The cost is saved before the call goes out, so a call that is stopped still counts, and so does one that runs next to this one.
  const estimate = isSearch ? EXPECTED_CALL_USD : grokCostUsd({ input_tokens: estimateTokens(body.input), output_tokens: 8000 });
  let sent = false;
  req.onCost?.(estimate, true);
  try {
    const res = await withLimit("grok-api", 3, () => {
      req.signal.throwIfAborted(); // stopped while it waited in line
      sent = true;
      req.onRunning?.();
      req.onProgress?.(isSearch ? "Searching X through the paid API…" : "Asking Grok through the paid API…");
      log(`\n--- xAI API: ${API_MODEL}, ${req.mode} (${new Date().toISOString()})\n`);
      return client.responses.create(body as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming, { signal: req.signal, timeout: req.timeoutMs });
    });
    const text = (res.output_text ?? "").trim();
    const linked: { url: string; title?: string }[] = [];
    for (const item of res.output ?? []) {
      if (item.type !== "message") continue;
      for (const part of item.content) {
        if (part.type !== "output_text") continue;
        for (const a of part.annotations ?? []) if (a.type === "url_citation") linked.push({ url: a.url, title: a.title });
      }
    }
    const posts = xCitations(text, linked.map((l) => l.url));
    const postUrls = new Set(posts.map((p) => p.url));
    const others = linked.filter((l) => !/(x|twitter)\.com\/\w+\/status\//.test(l.url) && !postUrls.has(l.url));
    const used = res.usage as { cost_in_usd_ticks?: number } | undefined, costUsd = grokCostUsd(used) || estimate, costEstimated = !used?.cost_in_usd_ticks;
    req.onCost?.(costUsd, costEstimated);
    log(`${text}\n--- usage ${JSON.stringify(res.usage)}\n--- cost $${costUsd}\n`);
    const done = { ...base, text, citations: [...posts, ...others], costUsd, costEstimated, durationMs: Date.now() - started };
    return text ? { ...done, ok: true } : { ...done, ok: false, error: "Grok returned an empty answer." };
  } catch (e) {
    if (!sent || notCharged(e)) req.onCost?.(0, false);
    if (req.signal.aborted) return fail({ error: "Cancelled." });
    const status = e instanceof OpenAI.APIError ? e.status : undefined;
    const message = (e instanceof Error ? e.message : String(e)).replaceAll(key, "[key]");
    log(`--- failed (${status ?? "no status"}): ${message}\n`);
    if (status === 401 || (status === 403 && !/credit|spending limit/i.test(message)) || (status === 400 && /api key/i.test(message))) {
      return fail({ needsLogin: true, error: "The xAI API key was rejected. Fix: check XAI_API_KEY in .env.local (console.x.ai), then restart Fortlet." });
    }
    if (status === 429 || /credit|quota|billing|rate.?limit|spending limit/i.test(message)) {
      return fail({ quotaHit: true, error: "The xAI API is out of credits or rate-limited right now. Not retried. Check the balance at console.x.ai." });
    }
    return fail({ error: `The xAI API call failed: ${firstLine(message)}` });
  }
}
