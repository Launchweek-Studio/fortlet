import { copyFileSync, cpSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { collectImages, failure } from "./artifacts";
import { agyFence, limitsProblem, scratchDir } from "./file-fence";
import { geminiAt } from "./levels";
import { pageDate, parseCitations } from "./read-results";
import { classifyFailure, runCli, runSubprocess, withLimit } from "./run-subprocess";
import type { DelegateRequest, DelegateResult } from "./types";

const NAME = "Gemini (Antigravity CLI)";
const LOGIN_FIX = "agy login";
// Left alone, Gemini kept searching for ten minutes and used up the week's allowance without answering.
// The brief asks for at most this many searches, and the run is stopped if it goes far past that.
const SEARCHES_ASKED = 8;
const SEARCHES_HARD_STOP = 16;
// Its tool can keep trying to connect forever. A main answer is stopped when it says and does nothing for this long.
const QUIET_MS = 3 * 60_000;
// Its program ends the whole job when it tries another place, so it has to know beforehand.
const ONLY_THIS_FOLDER = "\n\n(You can open only the files in the current folder. Do not try any other place on this Mac: that ends the job without an answer.)";
const GOOGLE_REDIRECT = /https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[\w\-=%.~]+/g;

// Gemini gives its sources as temporary Google redirect links. Swap each for the real page address, so links keep working and show where they go.
async function realLinks(text: string): Promise<string> {
  const links = [...new Set(text.match(GOOGLE_REDIRECT) ?? [])].slice(0, 40);
  const real = await Promise.all(links.map((link) =>
    fetch(link, { redirect: "manual", signal: AbortSignal.timeout(5000) }).then((r) => r.headers.get("location"), () => null)));
  links.forEach((link, i) => {
    const target = real[i];
    if (target && /^https?:\/\//.test(target)) text = text.replaceAll(link, target);
  });
  return text;
}

// Public web addresses only, checked again after every redirect: no plain http, no bare IP address, no "localhost" or ".local" name.
// So a link in an answer cannot name this Mac or the home network. (A public name that leads to a private address is not caught.)
const PUBLIC_PAGE = /^https:\/\/(?:[\w-]+\.)+(?!local)[a-z][a-z\d-]*(?:[:/?#]|$)/i;

async function dateOnPage(link: string, hops = 4): Promise<string | undefined> {
  const url = new URL(link).href; // spells out disguised addresses, such as 0x7f.1 for 127.0.0.1
  if (!PUBLIC_PAGE.test(url) || hops === 0) return;
  const r = await fetch(url, { redirect: "manual", headers: { accept: "text/html" }, signal: AbortSignal.timeout(5000) });
  const next = r.headers.get("location");
  if (next) return dateOnPage(new URL(next, url).href, hops - 1);
  if (r.ok && r.headers.get("content-type")?.includes("html")) return pageDate(await r.text());
}

// Gemini often writes "undated" beside a source. Where the page itself states a publish date, use that (first 40 sources).
// Shops and spec pages mostly state none, and some sites refuse automated visits: those stay undated.
export async function fillDates(text: string): Promise<string> {
  let left = 40;
  return (await Promise.all(text.split("\n").map(async (line) => {
    const url = /\bundated\b/i.test(line) && parseCitations(line)[0]?.url;
    const date = url && left-- > 0 && await dateOnPage(url).catch(() => undefined);
    return date ? line.replace(/\bundated\b(?!.*\bundated\b)/i, date) : line;
  }))).join("\n");
}

// Gemini through the official Antigravity CLI in headless mode, on the user's Google plan.
// Flags verified against `agy --help` (agy 1.6.2). What it can reach on this Mac: file-fence.ts. Plain spawn returns output fine, so no pseudo-terminal.
export async function askGemini(req: DelegateRequest): Promise<DelegateResult> {
  const started = Date.now();
  const off = await limitsProblem("agy");
  if (off) return { provider: "gemini", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, path: "plan", error: `${off.problem}. Fix: ${off.fix}` };
  const dir = scratchDir(req.taskId);

  const fileNames: string[] = [];
  for (const file of req.files ?? []) {
    copyFileSync(file, join(dir, basename(file)));
    fileNames.push(basename(file));
  }

  const today = new Date().toISOString().slice(0, 10);
  const prompt = (req.mainAnswer ? req.brief : {
    research:
      `Research the task below with web search. Use at most ${SEARCHES_ASKED} searches in total, then stop searching and write the answer from what you found. ` +
      `Do not open a browser, do not ask questions, do not create or modify files.\n` +
      `Return, in this order:\n1. A summary, dated ${today}.\n2. Key findings as bullets.\n` +
      `3. A section titled "Sources": a numbered list with one source per line, each formatted exactly as\n   N. Title - URL - publish date (YYYY-MM-DD, or "undated")\n\nTask: ${req.brief}`,
    long_context:
      `Read ${fileNames.length ? `these files in the current folder: ${fileNames.map((f) => `./${f}`).join(", ")}` : "the material in the task"} carefully, then do the task. Do not modify files.\n\nTask: ${req.brief}`,
    image:
      `Generate the image described below with your image generation tool. Do not write code to draw it. ` +
      `You cannot run commands here, and the image does not have to be copied or moved: it is picked up from where your tool saves it. Make it once. When done, reply with one short line describing what you made.\n\nImage brief: ${req.brief}`,
  }[req.mode] ?? `Answer the task below directly. Do not create or modify files.\n\nTask: ${req.brief}`) + ONLY_THIS_FOLDER;

  let answer = "", live = "", finished = "", refused = false, searches = 0;
  const conversations = new Set<string>(); // this one, and those of the helpers it starts: it hands a picture to a helper
  const runaway = new AbortController(), quiet = new AbortController();
  let silence: NodeJS.Timeout | undefined;
  const heard = () => { clearTimeout(silence); if (req.mainAnswer) silence = setTimeout(() => quiet.abort(), QUIET_MS); };
  const r = await withLimit("gemini", 1, async () => {
    req.onRunning?.();
    const status = await runSubprocess({ cmd: "agy", args: ["login", "--status"], timeoutMs: 15_000 });
    if (!status.missing && status.code !== 0) return { ...status, needsLogin: true, quotaHit: false, cancelled: false };
    heard();
    return runCli({
      taskId: req.taskId,
      once: req.mainAnswer,
      cmd: "agy",
      args: ["-p", prompt, "--print-timeout", `${Math.ceil(req.timeoutMs / 60_000)}m`, ...agyFence(dir), "--output-format", "stream-json", ...(req.model ? ["--model", geminiAt(req.model, req.level)!] : [])],
      cwd: dir,
      timeoutMs: req.timeoutMs + 15_000, // let agy's own time limit fire first
      signal: AbortSignal.any([req.signal, runaway.signal, quiet.signal]),
      // One JSON event per line: each tool step as it starts, and the final answer in a "result" event.
      onLine: (line) => {
        try {
          const event = JSON.parse(line);
          const step = event.step_update;
          if (step || event.event === "result") heard();
          for (const [, id] of line.matchAll(/"conversation_id"\s*:\s*"([\w-]+)"/g)) conversations.add(id);
          if (event.event === "result") {
            answer = String(event.result?.response ?? "");
            finished = String(event.result?.status ?? "");
            refused = Boolean(event.result?.denied_actions?.length);
          } else if (step?.step_type === "agent_response" && step.text_delta) {
            live += step.text_delta;
            req.onText?.(step.text_delta);
          } else if (step?.step_type === "tool" && step.state === "ACTIVE") {
            if (step.tool_name !== "search_web") return req.onProgress?.(`Using ${String(step.tool_name).replaceAll("_", " ")}…`);
            searches++;
            req.onProgress?.(`Search ${searches}: ${step.tool_info?.parameters?.query ?? ""}`);
            if (searches > SEARCHES_HARD_STOP) runaway.abort();
          }
        } catch { /* not a JSON line */ }
      },
    });
  }).finally(() => clearTimeout(silence));

  if (quiet.signal.aborted && !req.signal.aborted) {
    return {
      provider: "gemini", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, path: "plan",
      error: "Gemini did nothing for 3 minutes, so it was stopped. Its tool was probably still trying to connect. Check your internet connection, then send the message again.",
    };
  }
  if (runaway.signal.aborted && !req.signal.aborted) {
    return {
      provider: "gemini", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, path: "plan",
      error: `Gemini kept searching without answering, so it was stopped after ${SEARCHES_HARD_STOP} searches to protect your Google plan allowance.`,
    };
  }
  // agy can exit normally and still report an error (out of quota, for one) in its result event and on stderr.
  const errored = r.code === 0 && finished !== "" && finished !== "SUCCESS" && !answer.trim();
  const failed = failure("gemini", NAME, LOGIN_FIX, errored ? { ...r, code: 1, ...classifyFailure(`${r.stderr}\n${r.stdout.slice(-2000)}`) } : r, started);
  if (failed) return failed;

  if (refused && !answer.trim()) {
    return {
      provider: "gemini", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, path: "plan",
      error: "Gemini tried to open something that Fortlet does not let it reach, and its program then ended the job without an answer. If it needs a file, attach that file. Otherwise try again.",
    };
  }

  let text = await realLinks((answer.trim() || (req.mainAnswer ? live : "")).trim());
  if (req.mode === "research") text = await fillDates(text);
  if (req.mode === "image") for (const conversation of conversations) {
    // Its image tool saves in Gemini's own folder for a conversation, and without commands Gemini cannot copy the picture here.
    const made = join(homedir(), ".gemini", "antigravity-cli", "brain", conversation);
    if (existsSync(made)) cpSync(made, join(dir, "made", conversation), { recursive: true, filter: (path) => !basename(path).startsWith(".") });
  }
  const images = req.mode === "image" ? collectImages(dir, req.conversationId, req.taskId, new Set(fileNames)) : [];
  const base = { provider: "gemini" as const, text, images, citations: req.mode === "research" ? parseCitations(text) : [], durationMs: Date.now() - started, path: "plan" as const };
  if (req.mode === "image" && images.length === 0) return { ...base, ok: false, error: "Gemini finished but did not save an image." };
  if (req.mode !== "image" && !text) return { ...base, ok: false, error: "Gemini returned an empty answer." };
  return { ...base, ok: true };
}
