import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { dataDir } from "../data-dir";

// Only these reach a provider CLI. API keys are never passed, so each CLI
// uses the user's signed-in plan instead of silently switching to paid API billing.
const PASS = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|TERM|TMPDIR|LC_.*|XDG_.*|(HTTPS?|NO|ALL)_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/i;

export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && PASS.test(k)) env[k] = v;
  return { ...env, ...extra };
}

// Where this command is on this Mac, or undefined. Only looks for the file and never starts it, so it can be asked before every answer.
export const findProgram = (cmd: string, alsoIn: string[] = []) => [...(process.env.PATH ?? "").split(":"), ...alsoIn].filter(Boolean).map((dir) => join(dir, cmd)).find((path) => existsSync(path));
export const onPath = (cmd: string, alsoIn?: string[]) => !!findProgram(cmd, alsoIn);

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  missing: boolean; // the command is not installed
}

interface RunOptions {
  cmd: string;
  args: string[];
  cwd?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onLine?: (line: string) => void; // each complete stdout line, as it arrives
  env?: Record<string, string>; // instead of childEnv()
}

export function runSubprocess(opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    // detached = own process group, so a timeout or cancel can kill the whole tree
    const child = spawn(opts.cmd, opts.args, {
      cwd: opts.cwd,
      env: (opts.env ?? childEnv()) as NodeJS.ProcessEnv,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "", pending = "", timedOut = false, missing = false;
    const killTree = (sig: NodeJS.Signals) => {
      try { if (child.pid) process.kill(-child.pid, sig); } catch { /* already gone */ }
    };
    const stop = () => { killTree("SIGTERM"); setTimeout(() => killTree("SIGKILL"), 2000).unref(); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, opts.timeoutMs);
    if (opts.signal?.aborted) stop();
    opts.signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (d) => {
      stdout += d;
      if (!opts.onLine) return;
      const lines = (pending + d).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) opts.onLine(stripVTControlCharacters(line));
    });
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e: NodeJS.ErrnoException) => { missing = e.code === "ENOENT"; stderr += e.message; });
    child.on("close", (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", stop);
      if (pending && opts.onLine) opts.onLine(stripVTControlCharacters(pending));
      resolve({ code, stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr), timedOut, missing });
    });
  });
}

// Message patterns that mean "out of quota", "signed out" or "the CLI gave up waiting". Checked only on runs that failed.
const QUOTA = /quota|rate.?limit|usage limit|too many requests|\b429\b|exhausted|limit reached/i;
const GAVE_UP = /deadline.?exceeded|print timeout|timed out/i;
// A quick failure may be a hiccup worth one more try. A run that already took this long is not repeated: it would spend plan allowance twice.
const RETRY_ONLY_IF_FASTER_THAN_MS = 60_000;
const LOGIN = /not (logged|signed) in|(log|sign) ?in (required|again)|please (log|sign) in|unauthori[sz]ed|\b401\b|authentication (failed|required)|(token|session|credentials) (has )?expired/i;

// No credit left is not the same as a limit: waiting does not help. An offer to buy credits next to a reached limit is not this.
const NO_CREDIT = /out of credits|no credits? (left|remaining)|insufficient[_ ](credits?|balance|funds|quota)|credit balance is too low|billing details|payment required|\b402\b/i;

export interface CliResult extends RunResult { quotaHit: boolean; needsLogin: boolean; cancelled: boolean; quotaNote?: string; noCredit?: boolean }

// Reads a failed run's output and says what kind of failure it was.
export function classifyFailure(output: string) {
  const noCredit = NO_CREDIT.test(output), quotaHit = noCredit || QUOTA.test(output);
  return {
    quotaHit, noCredit,
    needsLogin: LOGIN.test(output),
    timedOut: !quotaHit && GAVE_UP.test(output),
    // The CLI's own words usually say when the allowance resets. Passed on to the card.
    quotaNote: quotaHit
      ? output.split("\n").map((line) => line.trim()).find((line) => QUOTA.test(line) && !/^(\{|[A-Z_]+:\s*\{)/.test(line))?.replace(/^error:\s*/i, "").slice(0, 200)
      : undefined,
  };
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});

// One provider CLI run: logged to data/logs/<taskId>.log, classified, and retried at most once
// (after 20 s, and only after a quick failure: never on quota, sign-out, timeout, cancel, a run that took over a minute, or with `once`).
export async function runCli(o: RunOptions & { taskId: string; once?: boolean }): Promise<CliResult> {
  const logDir = dataDir("logs");
  mkdirSync(logDir, { recursive: true });
  const log = (text: string) => appendFileSync(join(logDir, `${o.taskId}.log`), text);
  // Cancelled while it waited in line: don't start at all.
  if (o.signal?.aborted) return { code: null, stdout: "", stderr: "", timedOut: false, missing: false, quotaHit: false, needsLogin: false, cancelled: true };
  for (let attempt = 1; ; attempt++) {
    log(`\n--- attempt ${attempt}: ${o.cmd} (${new Date().toISOString()})\n`);
    const began = Date.now();
    const r = await runSubprocess(o);
    log(`${r.stdout}\n--- stderr\n${r.stderr}\n--- exit ${r.code}${r.timedOut ? " (timed out)" : ""}\n`);
    const cancelled = !!o.signal?.aborted;
    const failed = r.code !== 0;
    const kind = classifyFailure(failed ? `${r.stderr}\n${r.stdout.slice(-2000)}` : "");
    const result: CliResult = { ...r, cancelled, ...kind, timedOut: r.timedOut || kind.timedOut };
    const slow = Date.now() - began > RETRY_ONLY_IF_FASTER_THAN_MS;
    if (!failed || o.once || attempt > 1 || cancelled || result.timedOut || r.missing || result.quotaHit || result.needsLogin || slow) return result;
    await sleep(20_000, o.signal);
    if (o.signal?.aborted) return { ...result, cancelled: true };
  }
}

// Limits how many tasks run at once per key (1 per CLI provider). Extra tasks wait their turn.
const g = globalThis as { __fortletSlots?: Map<string, { active: number; waiting: (() => void)[] }> };
const slots = (g.__fortletSlots ??= new Map());

export async function withLimit<T>(key: string, max: number, fn: () => Promise<T>): Promise<T> {
  const slot = slots.get(key) ?? { active: 0, waiting: [] };
  slots.set(key, slot);
  if (slot.active >= max) await new Promise<void>((resolve) => slot.waiting.push(resolve));
  else slot.active++;
  try {
    return await fn();
  } finally {
    const next = slot.waiting.shift();
    if (next) next(); // hand the slot straight to the next in line
    else slot.active--;
  }
}
