// A pretend Ollama and a pretend Hugging Face on this Mac. Each records everything it is sent, so a test can prove that nothing was.
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface Seen { method: string; path: string; body: Record<string, unknown>; headers: Record<string, unknown>; hungUp: boolean }
type Handler = (body: Record<string, unknown>, res: ServerResponse, seen: Seen) => unknown;

// Each handler returns what to send as JSON, or writes to `res` itself and returns nothing.
export async function pretendServer(handlers: Record<string, Handler>, port = 0) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => (text += d));
    req.on("end", async () => {
      const path = (req.url ?? "").split("?")[0];
      const one: Seen = { method: req.method ?? "", path: req.url ?? "", body: text ? JSON.parse(text) : {}, headers: req.headers, hungUp: false };
      seen.push(one);
      res.on("close", () => { one.hungUp = !res.writableEnded; });
      const handler = handlers[path];
      if (!handler) { res.statusCode = 404; return res.end(JSON.stringify({ error: "not found" })); }
      const answer = await handler(one.body, res, one);
      if (answer !== undefined) res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, handlers,
    sentTo: (path: string) => seen.filter((s) => s.path.split("?")[0] === path),
    close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); },
  };
}

// An answer the way Ollama streams it: one JSON object per line.
export const lines = (res: ServerResponse, ...parts: object[]) => { for (const p of parts) res.write(`${JSON.stringify(p)}\n`); };
export const words = (content: string) => ({ message: { role: "assistant", content }, done: false });
export const thinking = (text: string) => ({ message: { role: "assistant", content: "", thinking: text }, done: false });
export const done = (done_reason = "stop") => ({ message: { role: "assistant", content: "" }, done: true, done_reason });

const chatModel = (name: string, extra: object = {}) => ({ name, size: 5.2e9, capabilities: ["completion"], ...extra });
export const MODEL = "pretend:8b";
// What a healthy Ollama with a few models answers. Tests replace the parts they need.
export const pretendOllama = (port?: number) => pretendServer({
  "/api/version": () => ({ version: "0.35.1" }),
  "/api/tags": () => ({ models: [
    chatModel(MODEL),
    { name: "pictures-of-words:latest", size: 3e8, capabilities: ["embedding"] }, // cannot chat
    { name: "innocent-name:latest", size: 300, remote_host: "https://ollama.com:443", remote_model: "big" }, // looks local, is not (copied from a real one)
    chatModel("looks-fine:latest", { remote_model: "big" }),
    chatModel("big:120b-cloud"), chatModel("Other:CLOUD"),
  ] }),
  "/api/show": () => ({ thinking: { values: [false, true], default: true }, capabilities: ["completion"], model_info: { "general.architecture": "llama", "llama.context_length": 4096 } }),
  "/api/chat": (_, res) => { lines(res, words("A short "), words("answer."), done()); res.end(); },
}, port);

// --- a pretend Hugging Face

export const HOSTED = "acme/river-8b";
const offer = (input: number, output: number, extra: object = {}) => ({ status: "live", context_length: 32_768, max_completion_tokens: 8192, supported_parameters: ["max_tokens", "reasoning_effort"], pricing: { input, output }, ...extra });
// Two companies run it, at different prices and sizes (the shape is copied from the real list).
export const hostedEntry = { id: HOSTED, architecture: { output_modalities: ["text"] }, reasoning: { mandatory: false, supported_efforts: ["high", "low", "none"] }, providers: [offer(1, 4), offer(2, 3, { context_length: 16_384 })] };
// Server-sent events, the way the router streams an answer.
export const events = (res: ServerResponse, ...parts: object[]) => {
  if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream" });
  for (const p of parts) res.write(`data: ${JSON.stringify(p)}\n\n`);
};
export const said = (content: string) => ({ choices: [{ index: 0, delta: { content } }] });
export const ended = (finish_reason = "stop") => ({ choices: [{ index: 0, delta: {}, finish_reason }] });
export const used = (extra: object = {}) => ({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, ...extra } });
export const pretendHuggingFace = (port?: number) => pretendServer({
  "/v1/models": () => ({ data: [hostedEntry, { id: "acme/free-of-prices", providers: [offer(1, 1, { pricing: undefined })] }, { id: "acme/nobody-runs-it", providers: [] }] }),
  [`/v1/models/${HOSTED}`]: () => ({ data: hostedEntry }),
  "/v1/chat/completions": (_, res) => { events(res, said("A hosted "), said("answer."), ended(), used({ cost: 0.0012 })); res.end("data: [DONE]\n\n"); },
  "/api/whoami-v2": (_, res, seen) => { if (seen.headers.authorization !== "Bearer hf_pretend") res.statusCode = 401; return { name: "someone" }; },
}, port);
