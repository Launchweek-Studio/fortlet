// Talks to Ollama, the program that runs open AI models on this Mac.
// Two promises are kept here: the address is always this Mac's own, and a model that really runs on another computer is never used.
import { existsSync } from "node:fs";
import { homedir, totalmem } from "node:os";
import { join } from "node:path";
import { onPath } from "./run-subprocess";

// A problem in words the user can act on. Ollama's own words can hold folder names, so those only go to the log.
export class PlainProblem extends Error {
  constructor(readonly detail: string, readonly fix?: string) { super(fix ? `${detail}. ${fix}.` : detail); }
}

const THIS_MAC = ["127.0.0.1", "localhost", "[::1]"];
export const isThisMac = (url: URL) => url.protocol === "http:" && THIS_MAC.includes(url.hostname);
// On a company network Node can be told to send everything through another computer (a proxy). Questions for this Mac never take that way.
const direct = (process.env.no_proxy ?? process.env.NO_PROXY ?? "").trim();
if (direct !== "*") process.env.no_proxy = [...new Set([...direct.split(","), ...THIS_MAC])].filter(Boolean).join(","); // a lone * already means everything
export function ollamaUrl(): string {
  const url = URL.parse(process.env.OLLAMA_URL?.trim() || "http://127.0.0.1:11434");
  if (!url || !isThisMac(url)) {
    throw new PlainProblem("OLLAMA_URL in .env.local must be an address on this Mac, such as http://127.0.0.1:11434. Nothing was sent.");
  }
  return url.origin;
}

// --- is it there

export type Installed = "app" | "command" | null;
// Only looks for the files. Nothing is started.
function findOllama(): Installed {
  if (["/Applications", join(homedir(), "Applications")].some((dir) => existsSync(join(dir, "Ollama.app")))) return "app";
  return onPath("ollama", ["/opt/homebrew/bin", "/usr/local/bin"]) ? "command" : null;
}
export function notRunning(installed: Installed = findOllama()): { detail: string; fix: string } {
  if (!installed) return { detail: "Ollama is not installed on this Mac", fix: "Install it from https://ollama.com/download" };
  return { detail: "Ollama is not running", fix: installed === "app" ? "Open the Ollama app (it is in Applications)" : "In Terminal run: ollama serve   and leave that window open" };
}

async function call(path: string, body?: object, signal: AbortSignal = AbortSignal.timeout(10_000)): Promise<Response> {
  const url = ollamaUrl() + path;
  try {
    // A redirect could lead off this Mac, so it counts as an error.
    return await fetch(url, { method: body ? "POST" : "GET", body: body && JSON.stringify(body), redirect: "error", cache: "no-store", signal });
  } catch (e) {
    if (!signal.aborted && (e as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED") {
      const { detail, fix } = notRunning();
      throw new PlainProblem(detail, fix);
    }
    throw e;
  }
}

// Free, and asks no model anything: only whether Ollama answers.
export async function ollamaVersion(): Promise<string> {
  const res = await call("/api/version", undefined, AbortSignal.timeout(3000));
  return String(((await res.json()) as { version?: string }).version ?? "unknown");
}

// --- which models are here, and which only look as if they are

interface Tag { name: string; size?: number; remote_host?: string; remote_model?: string; capabilities?: string[] }
// Ollama sends these names to its own servers, even when no such model is installed.
export const isCloudName = (name: string) => /:(.*-)?cloud$/i.test(name);
const isRemote = (m: { remote_host?: string; remote_model?: string }) => !!(m.remote_host || m.remote_model);

async function installed(signal?: AbortSignal): Promise<Tag[]> {
  const res = await call("/api/tags", undefined, signal);
  if (!res.ok) throw new PlainProblem("Ollama did not give its list of models. Restarting Ollama may help.");
  const models = ((await res.json()) as { models?: Tag[] }).models ?? [];
  const here = models.filter((m) => !isRemote(m)); // Ollama never says what a remote model can do
  if (here.length && here.every((m) => !m.capabilities)) throw new PlainProblem("This version of Ollama is too old for Fortlet. Update it from https://ollama.com/download.");
  return models;
}

export const installedNames = async () => (await installed()).map((m) => m.name);
export const fileSize = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
export interface ModelChoice { name: string; note: string }
// What Settings offers: models on this Mac that can chat.
export async function localModels(): Promise<ModelChoice[]> {
  return (await installed())
    .filter((m) => m.capabilities?.includes("completion") && !isRemote(m) && !isCloudName(m.name))
    .map((m) => ({ name: m.name, note: m.size ? fileSize(m.size) : "" }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// How much text and answer together a model may hold. Asking for a model's own maximum can need more memory than the Mac has.
// shortcut: three steps by memory size, switch to a sum of the model's own size and the Mac's free memory if people with big Macs need more
const GB = 1024 ** 3;
export const macLimit = (total = totalmem()) => (total >= 32 * GB ? 32_768 : total >= 16 * GB ? 16_384 : 8192);

export interface LocalModel { context: number; think: boolean | string | undefined; system: string }
// Ollama does not care about capital letters, and keeps the spelling of the first download.
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
// Runs right before every handoff. Throws, and nothing has been sent, unless the model is here and really runs here.
export async function proveLocal(name: string, signal: AbortSignal): Promise<LocalModel> {
  const elsewhere = new PlainProblem(`"${name}" runs on someone else's computer, not on this Mac, so nothing was sent. Pick another model in Settings.`);
  if (isCloudName(name)) throw elsewhere;
  const entry = (await installed(signal)).find((m) => sameName(m.name, name));
  if (!entry) throw new PlainProblem(`The model "${name}" is not in Ollama any more. Pick another one in Settings, or download it again.`);
  if (isRemote(entry)) throw elsewhere;
  if (!entry.capabilities?.includes("completion")) throw new PlainProblem(`"${name}" cannot chat. Pick another model in Settings.`);

  // With ":local" on the end, Ollama refuses to pass anything on to another computer.
  const res = await call("/api/show", { model: `${name}:local` }, signal);
  if (!res.ok) throw new PlainProblem(`Fortlet could not make sure that "${name}" runs on this Mac, so nothing was sent. Updating Ollama may help.`);
  const show = (await res.json()) as { remote_host?: string; remote_model?: string; system?: string; thinking?: { values?: (boolean | string)[] }; model_info?: Record<string, unknown> };
  if (isRemote(show)) throw elsewhere;
  const largest = Number(show.model_info?.[`${show.model_info["general.architecture"]}.context_length`]);
  const values = show.thinking?.values;
  return {
    context: Math.min(largest > 0 ? largest : 4096, macLimit()), // 4,096 is the smallest window Ollama itself would pick
    think: !values || values.includes(false) ? false : values.includes("low") ? "low" : undefined, // some models cannot stop thinking
    system: show.system ?? "",
  };
}

// --- asking

// One JSON object per line, as Ollama streams its answers and its downloads.
export async function* jsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let rest = "";
  const read = function* (text: string) { for (const line of text.split("\n")) if (line.trim()) yield JSON.parse(line) as Record<string, unknown>; };
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    rest += decoder.decode(bytes, { stream: true });
    const end = rest.lastIndexOf("\n") + 1;
    yield* read(rest.slice(0, end));
    rest = rest.slice(end);
  }
  yield* read(rest);
}

// Ollama's words about a problem: {"error":"text"}, {"error":{"message":"text"}}, or text that is JSON itself.
export const ollamaWords = (error: unknown): string => (typeof error === "string" ? error : JSON.stringify(error ?? ""));
function inPlainWords(status: number, words: string, name: string): string {
  const counts = /n_prompt_tokens\D+(\d+)/.exec(words)?.[1];
  if (counts || /context (size|length|window)|input length/i.test(words)) {
    return `Too long for ${name}${counts ? `: it counts ${Number(counts).toLocaleString("en-US")} tokens (pieces of words)` : ""}, so it read none of it. Send a shorter piece, or pick a model that holds more.`;
  }
  if (status === 404) return `The model "${name}" is not in Ollama any more. Pick another one in Settings, or download it again.`;
  if (/memory|allocat|signal: killed/i.test(words)) return `There is not enough free memory to run ${name}. Close some apps and try again, or pick a smaller model in Settings.`;
  return `Ollama could not run ${name}. Restarting Ollama may help.`;
}

export interface Answer { text: string; thought: boolean; reason: string }
// One question to a model that proveLocal has just checked. Hanging up (the signal) makes Ollama stop working.
export async function chatLocal(o: {
  name: string; model: LocalModel; prompt: string; answerLimit: number; signal: AbortSignal; onProgress?: (line: string) => void; log: (text: string) => void;
}): Promise<Answer> {
  const res = await call("/api/chat", {
    model: `${o.name}:local`, messages: [{ role: "user", content: o.prompt }], stream: true, think: o.model.think,
    truncate: false, // tells Ollama to refuse text that is too long instead of quietly cutting it. Not in its docs, so the length is also checked before this
    shift: false, // and to stop when the model is full, instead of quietly forgetting the start of the text to keep writing. Not in its docs either
    options: { num_ctx: o.model.context, num_predict: o.answerLimit },
  }, o.signal);
  const problem = (status: number, words: string) => { o.log(`--- Ollama said (${status}): ${words}\n`); return new PlainProblem(inPlainWords(status, words, o.name)); };
  if (!res.ok || !res.body) {
    const body = await res.text();
    let words = body;
    try { words = ollamaWords(JSON.parse(body).error); } catch { /* not JSON: keep it as it is */ }
    throw problem(res.status, words);
  }
  let text = "", thought = false, said = "";
  const say = (line: string) => { if (line !== said) o.onProgress?.((said = line)); };
  for await (const piece of jsonLines(res.body)) {
    if (piece.error) throw problem(500, ollamaWords(piece.error));
    const message = piece.message as { content?: string; thinking?: string } | undefined;
    if (message?.thinking) { thought = true; say("Thinking…"); }
    if (message?.content) { text += message.content; say("Writing…"); }
    if (piece.done) return { text, thought, reason: String(piece.done_reason ?? "stop") };
  }
  throw new PlainProblem("Ollama stopped before the answer was finished, so it was thrown away. Try again.");
}

// --- for the memory safeguard

export async function isLoaded(name: string): Promise<boolean> {
  const res = await call("/api/ps", undefined, AbortSignal.timeout(3000));
  return (((await res.json()) as { models?: Tag[] }).models ?? []).some((m) => sameName(m.name, name));
}
// Takes a model out of memory. Hanging up alone leaves it there for five more minutes.
export const unload = (name: string) => call("/api/generate", { model: `${name}:local`, keep_alive: 0 }, AbortSignal.timeout(3000));

// --- downloading

// Lets Ollama download a model from Hugging Face. Hanging up (the signal) stops it, and the part that arrived stays for the next try.
export async function pullModel(name: string, signal: AbortSignal, onPart: (digest: string, completed: number) => void): Promise<void> {
  const res = await call("/api/pull", { model: name, stream: true }, signal);
  if (!res.ok || !res.body) throw new PlainProblem("Ollama could not start this download. Updating Ollama may help.");
  for await (const line of jsonLines(res.body)) {
    if (line.error) {
      throw new PlainProblem(/no space|disk/i.test(ollamaWords(line.error)) ? "The disk is full, so the download stopped. Free some space, then try again." : "Ollama could not finish this download. Check that you are online, then try again. It carries on where it stopped.");
    }
    if (typeof line.digest === "string" && typeof line.completed === "number") onPart(line.digest, line.completed);
    if (line.status === "success") return;
  }
  throw new PlainProblem("The download broke off before it was complete. Try again: it carries on where it stopped.");
}
