// The open model: the teammate the user adds, such as Qwen or Gemma. Which one, and where it runs, is chosen in Settings.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { openCapProblem } from "@/lib/budget/caps";
import { dataDir } from "@/lib/data-dir";
import { memoryGuard, openModel } from "@/lib/settings";
import { chatHosted, costOf, hostedModel, hostedProblem } from "./hugging-face";
import { memory, watchMemory } from "./memory-guard";
import { chatLocal, isLoaded, PlainProblem, proveLocal, unload } from "./ollama";
import { estimateTokens, keyProblem, notCharged, wentSilent, withoutThinking } from "./read-results";
import { withLimit } from "./run-subprocess";
import { MEMORY_GUARDS, TOKEN_LINK, type DelegateRequest, type DelegateResult } from "./types";

const ANSWER_LIMIT = 8192; // tokens, thinking included. Without a limit some models never stop
const AROUND = 60; // tokens the model's own template puts around a question (measured: up to 48)

export async function askOpen(req: DelegateRequest): Promise<DelegateResult> {
  const started = Date.now();
  // The model Claude was told about when its turn began. Claude asks about private details by where it runs, so a choice changed since then is not followed.
  const chosen = (req.options?.chosen as ReturnType<typeof openModel>) || openModel();
  const fail = (error: string, extra: Partial<DelegateResult> = {}): DelegateResult => ({
    provider: "open", ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, model: chosen?.model, error, ...extra,
  });
  if (!chosen) return fail("No open model is chosen. Pick one in Settings, under Open model.");
  return withLimit("open", 1, async () => {
    if (req.signal.aborted) return fail("Cancelled.");
    const now = openModel();
    if (now?.place !== chosen.place || now.model !== chosen.model) return fail("The open model was changed in Settings after this answer began, so nothing was sent. Ask again.");
    req.onRunning?.({ model: chosen.model });
    return chosen.place === "huggingface" ? onHuggingFace(req, chosen.model, fail) : onThisMac(req, chosen.model, fail, started);
  });
}

type Fail = (error: string, extra?: Partial<DelegateResult>) => DelegateResult;

// The files come first and the job last, because small models forget what they were asked before a long text.
function promptFor(req: DelegateRequest): string {
  const names = (req.options?.names ?? []) as string[];
  return [...(req.files ?? []).map((path, i) => `<file name="${names[i] ?? "file"}">\n${readFileSync(path, "utf8")}\n</file>`), req.brief].join("\n\n");
}

// How much room is left for the answer, or why the text does not fit. Text is never cut to make it fit.
function answerRoom(size: number, context: number, name: string): { room: number } | { problem: string } {
  const room = context - size, least = Math.min(1024, Math.floor(context / 4)), about = (n: number) => Math.round(n).toLocaleString("en-US");
  if (room >= least) return { room: Math.min(room, ANSWER_LIMIT) };
  return { problem: `Too long for ${name}: this is up to ${about(size)} tokens (pieces of words), and it can read about ${about(context - least)} at once. Nothing was sent, so it read none of it. Send a shorter piece, or pick a model that holds more.` };
}

// What came back, checked: thinking taken out, an empty answer is a failure, and a cut-off answer says so.
function finish(a: { text: string; thought: boolean; reason: string }, prompt: string, name: string, fail: Fail): DelegateResult {
  const text = withoutThinking(a.text, prompt), full = a.reason === "length";
  if (!text) {
    const thought = a.thought || a.text.trim() !== "";
    return fail(full && thought ? `${name} used up its whole answer limit on thinking and gave no answer. Try a shorter or simpler job.` : `${name} gave an empty answer${thought ? ", only thinking" : ""}.`);
  }
  if (full) return fail("The answer reached its length limit and stops partway, so this is only the first part.", { text });
  // Only a normal ending counts as a whole answer. The other words are how some servers say the same.
  if (!/^(stop|stop_sequence|eos|eos_token|end_turn)$/i.test(a.reason)) return fail("The answer was stopped before it was finished, so this is only the first part.", { text });
  return { ...fail(""), ok: true, text, error: undefined };
}

function logFor(req: DelegateRequest) {
  mkdirSync(dataDir("logs"), { recursive: true });
  return (text: string) => appendFileSync(dataDir("logs", `${req.taskId}.log`), text);
}
const words = (e: unknown) => (e instanceof Error ? `${e.message} ${e.cause ?? ""}` : String(e));

let lowAt = 0; // when the memory safeguard last stopped a job
async function onThisMac(req: DelegateRequest, name: string, failed: Fail, askedAt: number): Promise<DelegateResult> {
  let here = false; // until it is proven, nothing may say that the model runs on this Mac
  const fail: Fail = (error, extra) => failed(error, { ...(here && { path: "local" }), ...extra });
  const level = memoryGuard(), least = MEMORY_GUARDS[level], low = new AbortController();
  const timer = AbortSignal.timeout(req.timeoutMs), signal = AbortSignal.any([req.signal, timer, low.signal]), log = logFor(req);
  // Claude reads this too. Without the middle part it may send the job again at once, which loads the whole model again.
  const advice = (also = "") => `Do not try it again in this answer. To make room, close some apps,${also} or make the safeguard less strict in Settings, under Open model.`;
  let stopWatching = () => {};
  try {
    const model = await proveLocal(name, signal);
    here = true;
    req.onRunning?.({ model: name, path: "local" });
    const prompt = promptFor(req), size = estimateTokens(prompt) + estimateTokens(model.system) + AROUND;
    const fits = answerRoom(size, model.context, name);
    if ("problem" in fits) return fail(fits.problem);
    if (level !== "off") {
      // Jobs that were already waiting in line would load the whole model again, one after another, and be stopped again.
      if (askedAt <= lowAt) return fail(`Not started: the memory safeguard has just stopped another job, because this Mac ran low on memory. Nothing was sent. ${advice(" pick a smaller model,")}`);
      const free = await memory.free();
      // A model that is already loaded is itself part of what is in use, so it is not refused for that.
      if (free < least.free && !(await isLoaded(name).catch(() => false))) return fail(`Not started, because of the memory safeguard: only ${free}% of this Mac's memory is free, and it wants at least ${least.free}%. Nothing was sent. ${advice()}`);
      stopWatching = watchMemory(level, () => low.abort());
    }
    log(`\n--- Ollama: ${name}, at most ${size} tokens in and ${fits.room} out (${new Date().toISOString()})\n`);
    req.onProgress?.("Loading the model and reading the text…");
    const answer = await chatLocal({ name, model, prompt, answerLimit: fits.room, signal, onProgress: req.onProgress, log });
    log(`${answer.text}\n--- finished: ${answer.reason}\n`);
    return finish(answer, prompt, name, fail);
  } catch (e) {
    if (req.signal.aborted) return fail("Cancelled.");
    if (low.signal.aborted) {
      lowAt = Date.now();
      await unload(name).catch(() => {});
      return fail(`Stopped by the memory safeguard: less than ${least.free}% of this Mac's memory was free for ${least.seconds} seconds. ${advice(" pick a smaller model,")}`);
    }
    if (timer.aborted || wentSilent(e)) return fail(`${name} took too long and was stopped.`);
    if (e instanceof PlainProblem) return fail(e.message);
    log(`--- failed: ${words(e)}\n`);
    return fail("The connection to Ollama broke off. Check that it is still running, then try again.");
  } finally {
    stopWatching();
  }
}

// The paid way. It runs inside the one-at-a-time line, so each cost is saved before the next job looks at the cap.
async function onHuggingFace(req: DelegateRequest, name: string, failed: Fail): Promise<DelegateResult> {
  let most: number | undefined; // the most this call can cost. Set once it is on its way, and only then did it run anywhere
  const fail: Fail = (error, extra) => failed(error, { ...(most !== undefined && { path: "api" }), ...extra });
  const overCap = (problem: string) => fail(`Blocked: ${problem}. Nothing was sent. To allow it, raise the cap in Settings, under Open model.`);
  // The cap comes first, so a blocked call says so even before there is a token.
  const blocked = openCapProblem();
  if (blocked) return overCap(blocked);
  const token = process.env.HF_TOKEN?.trim();
  if (!token) return fail(`There is no Hugging Face token yet, so nothing was sent. Fix: make one at ${TOKEN_LINK}, add it to .env.local as HF_TOKEN=..., then restart Fortlet. A free account has no credit, so some has to be bought first.`);
  const odd = keyProblem("HF_TOKEN", token);
  if (odd) return fail(`${odd}. Nothing was sent. Fix: paste the token again, then restart Fortlet.`, { needsLogin: true });

  const timer = AbortSignal.timeout(req.timeoutMs), signal = AbortSignal.any([req.signal, timer]), write = logFor(req);
  const log = (text: string) => write(text.replaceAll(token, "[token]"));
  try {
    const model = await hostedModel(name, signal);
    const prompt = promptFor(req), size = estimateTokens(prompt) + AROUND;
    const fits = answerRoom(size, model.context, name);
    if ("problem" in fits) return fail(fits.problem);
    const answerLimit = Math.min(fits.room, model.answerLimit), estimate = costOf(model, size, answerLimit);
    const tooDear = openCapProblem(estimate);
    if (tooDear) return overCap(tooDear);
    if (signal.aborted) return fail("Cancelled.");
    req.onCost?.((most = estimate), true);
    log(`\n--- Hugging Face: ${name}, at most ${size} tokens in, ${answerLimit} out and $${estimate} (${new Date().toISOString()})\n`);
    req.onProgress?.("Sending the text to Hugging Face…");
    const answer = await chatHosted({ model, prompt, answerLimit, token, signal, onProgress: req.onProgress, log,
      onTokens: (written) => { most = Math.max(estimate, costOf(model, size, written)); }, // more than was allowed, if a company does not keep to the limit
    });
    const cost = { costUsd: answer.costUsd ?? most!, costEstimated: answer.costEstimated ?? true };
    req.onCost?.(cost.costUsd, cost.costEstimated);
    if (!answer.reason) return fail("Hugging Face stopped before the answer was finished, so it was thrown away.", cost);
    return { ...finish(answer, prompt, name, fail), ...cost };
  } catch (e) {
    const free = most !== undefined && notCharged(e);
    // A call that was stopped may still be charged, so the estimate stays. After Stop only this still reaches the card.
    if (most !== undefined) req.onCost?.(free ? 0 : most, !free);
    const cost = most === undefined || free ? {} : { costUsd: most, costEstimated: true };
    if (req.signal.aborted) return fail("Cancelled.", cost);
    log(`--- failed: ${words(e)}\n`);
    if (timer.aborted || wentSilent(e)) return fail(`${name} took too long and was stopped.`, cost);
    if (e instanceof PlainProblem) return fail(e.message, cost);
    return fail("", { ...cost, ...hostedProblem(e, name) });
  }
}
