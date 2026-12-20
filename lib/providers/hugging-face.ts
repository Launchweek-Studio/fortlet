// Hugging Face: where it is, which models its partner companies run, and asking one of them. Nothing here touches the database.
import OpenAI from "openai";
import { isThisMac, PlainProblem, type Answer, type ModelChoice } from "./ollama";
import { estimateTokens } from "./read-results";
import { CREDIT_LINK, TOKEN_LINK } from "./types";

// The tests put a pretend Hugging Face here. Only an address on this Mac counts, so this can never send anything to another website.
function address(real: string): string {
  const pretend = URL.parse(process.env.FORTLET_PRETEND_HUGGING_FACE ?? "");
  return pretend && isThisMac(pretend) ? pretend.origin : real;
}
export const hubUrl = () => address("https://huggingface.co");
const routerUrl = () => `${address("https://router.huggingface.co")}/v1`;

// --- which models it offers, and what they cost. Free, and no token is sent.

interface Offer { status?: string; context_length?: number; max_completion_tokens?: number; supported_parameters?: string[]; pricing?: { input?: number; output?: number } }
interface Listed { id: string; reasoning?: { supported_efforts?: string[] } | null; architecture?: { output_modalities?: string[] }; providers?: Offer[] }
export interface HostedModel { name: string; input: number; output: number; context: number; answerLimit: number; effort?: string } // prices in dollars per million tokens

// Hugging Face decides for each question which company answers it. So the dearest price and the smallest size among them are what counts.
function readModel(m: Listed): HostedModel | null {
  const offers = (m.providers ?? []).filter((p) => !p.status || p.status === "live");
  const numbers = (pick: (p: Offer) => unknown) => offers.map(pick).filter((n): n is number => typeof n === "number" && n >= 0);
  const input = numbers((p) => p.pricing?.input), output = numbers((p) => p.pricing?.output), context = numbers((p) => p.context_length);
  if (!input.length || !output.length || !context.length || m.architecture?.output_modalities?.includes("text") === false) return null;
  const efforts = offers.every((p) => p.supported_parameters?.includes("reasoning_effort")) ? m.reasoning?.supported_efforts : undefined;
  return {
    name: m.id, input: Math.max(...input), output: Math.max(...output), context: Math.min(...context),
    answerLimit: Math.min(...numbers((p) => p.max_completion_tokens), Infinity),
    effort: ["none", "minimal", "low"].find((e) => efforts?.includes(e)), // thinking is paid for too, so as little as the model allows
  };
}

async function look(path: string, signal: AbortSignal): Promise<Response> {
  try {
    return await fetch(routerUrl() + path, { cache: "no-store", redirect: "error", signal });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new PlainProblem("Fortlet could not reach Hugging Face, so nothing was sent. Check that you are online, then try again.");
  }
}
const oddAnswer = () => new PlainProblem("Hugging Face did not give its list of models, so nothing was sent. Try again later.");

const price = (usd: number) => `$${usd.toFixed(usd < 0.1 ? 3 : 2)}`;
export async function hostedModels(): Promise<ModelChoice[]> {
  const res = await look("/models", AbortSignal.timeout(15_000));
  const list = ((await res.json().catch(() => ({}))) as { data?: Listed[] }).data;
  if (!res.ok || !Array.isArray(list)) throw oddAnswer();
  return list.map(readModel).filter((m) => m !== null)
    .map((m) => ({ name: m.name, note: `${price(m.input)} in, ${price(m.output)} out` }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
// Runs right before every question, because prices and companies change.
export async function hostedModel(name: string, signal: AbortSignal): Promise<HostedModel> {
  const res = await look(`/models/${name.split("/").map(encodeURIComponent).join("/")}`, signal);
  const listed = ((await res.json().catch(() => ({}))) as { data?: Listed }).data;
  if (res.status !== 404 && (!res.ok || !listed)) throw oddAnswer();
  const model = listed && readModel(listed);
  if (!model) throw new PlainProblem(`Hugging Face does not offer "${name}" any more, or does not say what it costs. Nothing was sent. Pick another model in Settings.`);
  return model;
}
export const costOf = (m: HostedModel, tokensIn: number, tokensOut: number) => (tokensIn * m.input + tokensOut * m.output) / 1e6;

// --- asking. This costs money.

export interface PaidAnswer extends Answer { costUsd?: number; costEstimated?: boolean } // no cost: nothing was said about it at all
export async function chatHosted(o: {
  model: HostedModel; prompt: string; answerLimit: number; token: string; signal: AbortSignal; onProgress?: (line: string) => void; log: (text: string) => void;
  onTokens: (written: number) => void; // about how much was written, also when the answer is stopped or breaks off
}): Promise<PaidAnswer> {
  const client = new OpenAI({
    apiKey: o.token, baseURL: routerUrl(), maxRetries: 0, organization: null, project: null,
    // The package also reads keys and extra headers meant for OpenAI from this Mac's environment. Only these three lines go out, whatever it finds.
    fetch: (url, init) => fetch(url, { ...init, redirect: "error", headers: { Authorization: `Bearer ${o.token}`, "Content-Type": "application/json", Accept: "text/event-stream" } }),
  });
  const stream = await client.chat.completions.create({
    model: o.model.name, messages: [{ role: "user", content: o.prompt }], stream: true, stream_options: { include_usage: true }, max_tokens: o.answerLimit,
    ...(o.model.effort && { reasoning_effort: o.model.effort as "low" }),
  }, { signal: o.signal });
  let text = "", thought = false, reason = "", said = "", all = "", usage: OpenAI.CompletionUsage & { cost?: unknown; estimated_cost?: unknown } | undefined;
  const say = (line: string) => { if (line !== said) o.onProgress?.((said = line)); };
  try {
    for await (const piece of stream) {
      usage = piece.usage ?? usage;
      const choice = piece.choices?.[0], delta = choice?.delta as { content?: string; reasoning?: string; reasoning_content?: string } | undefined;
      const thinking = delta?.reasoning || delta?.reasoning_content;
      if (thinking) { thought = true; say("Thinking…"); }
      if (delta?.content) { text += delta.content; say("Writing…"); }
      all += (thinking ?? "") + (delta?.content ?? "");
      // Far more than the limit that was asked for, so some company does not keep to it. Leaving the loop hangs up.
      if (all.length > o.answerLimit * 40) throw new PlainProblem(`${o.model.name} went on far past its answer limit, so it was stopped.`);
      reason = choice?.finish_reason ?? reason;
    }
  } finally {
    o.onTokens(estimateTokens(all));
  }
  if (!reason) o.signal.throwIfAborted(); // the package ends a stopped stream as if it were complete
  o.log(`${text}\n--- finished: ${reason || "broke off"}\n--- usage ${JSON.stringify(usage)}\n`);
  return { text, thought, reason, ...(reason && readCost(o.model, usage)) }; // counts from an answer that broke off are not the whole bill
}

// What the call cost: the real amount, or else an estimate from the tokens at the dearest price.
function readCost(model: HostedModel, usage: { cost?: unknown; estimated_cost?: unknown; prompt_tokens?: number; completion_tokens?: number } | undefined) {
  if (!usage) return {};
  if (typeof usage.cost === "number" && usage.cost > 0) return { costUsd: usage.cost, costEstimated: false };
  if (typeof usage.estimated_cost === "number" && usage.estimated_cost > 0) return { costUsd: usage.estimated_cost, costEstimated: true };
  const { prompt_tokens: tokensIn = 0, completion_tokens: tokensOut = 0 } = usage;
  return tokensIn > 0 && tokensOut > 0 ? { costUsd: costOf(model, tokensIn, tokensOut), costEstimated: true } : {};
}

// A failed call in words the user can act on. What the companies themselves write only goes to the log.
export function hostedProblem(e: unknown, name: string): { error: string; needsLogin?: boolean; quotaHit?: boolean } {
  const status = e instanceof OpenAI.APIError ? e.status : undefined;
  if (status === 401) return { needsLogin: true, error: `Hugging Face did not accept your token. Fix: check HF_TOKEN in .env.local, or make a new one at ${TOKEN_LINK}, then restart Fortlet.` };
  if (status === 403) return { needsLogin: true, error: `Your Hugging Face token may not be used for this. Fix: make one with the permission "Make calls to Inference Providers" at ${TOKEN_LINK}, put it in .env.local as HF_TOKEN, then restart Fortlet.` };
  if (status === 402) return { quotaHit: true, error: `Your Hugging Face account has no credit left. A free account has none to begin with. Not tried again. Add credit at ${CREDIT_LINK}.` };
  if (status === 429) return { quotaHit: true, error: "Hugging Face is refusing more requests from your account right now. Not tried again. Wait a while." };
  if (status === 400 && /context.{0,20}(length|window|size)|too long|too many tokens/i.test((e as Error).message)) return { error: `Too long for ${name}, so it read none of it. Send a shorter piece, or pick a model that holds more.` };
  if (status === 400 || status === 404) return { error: `Hugging Face would not run this on ${name} (error ${status}). The model may not be offered any more: pick another one in Settings.` };
  if (status) return { error: `Hugging Face, or the company that runs ${name}, had a problem (error ${status}). Not tried again.` };
  return { error: "The connection to Hugging Face broke off. Not tried again." };
}
