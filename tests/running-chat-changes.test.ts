// Claude's own software keeps sending the instructions a chat began with. So what changes later has to reach Claude in another way, and once.
// With the real Claude program and a pretend Anthropic service on this Mac, so no AI is called and nothing is spent.
import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { addDelegation, createConversation, getConversation, setSetting, updateConversation, updateDelegation } from "@/lib/db/queries";
import { startTurn, stopTurn, watch } from "@/lib/orchestrator/agent";
import { changedNote } from "@/lib/orchestrator/prompt";
import { createProject } from "@/lib/projects";

interface Request { model: string; system: unknown; tools?: { name: string }[]; messages: { role: string; content: string | { type: string; text?: string }[] }[] }
let service: Server, own: string, program: string, tokens = 1; // how many the service says a request held. A very high number makes the program summarize the chat
const sent: Request[] = []; // each request of an answer, as it arrives at the service

beforeAll(async () => {
  let count = 0;
  service = createServer((q, s) => {
    let body = "";
    q.on("data", (d) => (body += d)).on("end", () => {
      if (!q.url!.startsWith("/v1/messages") || q.url!.includes("count_tokens")) { s.writeHead(404); return s.end("{}"); }
      const request = JSON.parse(body) as Request;
      if (request.tools?.length) sent.push(request); // without tools it is the call that gives a new chat its name
      s.writeHead(200, { "content-type": "text/event-stream" });
      const event = (e: { type: string } & Record<string, unknown>) => s.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      event({ type: "message_start", message: { id: `m${++count}`, type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: tokens, output_tokens: 1 } } });
      event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "pretend answer" } });
      event({ type: "content_block_stop", index: 0 });
      event({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
      event({ type: "message_stop" });
      s.end();
    });
  }).listen(0, "127.0.0.1");
  await new Promise((r) => service.once("listening", r));
  // The program that the kit itself would start, with the address of the pretend service. Fortlet passes such an address on to nobody.
  const packages = join(process.cwd(), "node_modules/.pnpm"), version = /claude-agent-sdk@([\d.]+)/.exec(realpathSync(join(process.cwd(), "node_modules/@anthropic-ai/claude-agent-sdk")))![1];
  const name = readdirSync(packages).find((n) => n.startsWith("@anthropic-ai+claude-agent-sdk-") && n.endsWith(`@${version}`))!.slice("@anthropic-ai+".length, -version.length - 1);
  own = mkdtempSync(join(tmpdir(), "fortlet-test-claude-"));
  program = join(own, "claude");
  writeFileSync(program, `#!/bin/sh\nexport ANTHROPIC_BASE_URL=http://127.0.0.1:${(service.address() as AddressInfo).port} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1\nexec "${packages}/@anthropic-ai+${name}@${version}/node_modules/@anthropic-ai/${name}/claude" "$@"\n`);
  chmodSync(program, 0o755);
  process.env.FORTLET_PRETEND_CLAUDE = program;
});
beforeEach(() => { sent.length = 0; tokens = 1; });
afterAll(() => { service?.close(); if (own) rmSync(own, { recursive: true, force: true }); });

// Sends a message and waits until its answer is over.
const answered = (chat: string, text: string) => new Promise<void>((done) => {
  const unwatch = watch((m) => { if (m.type === "event" && m.conversationId === chat && m.event.type === "end") { unwatch(); done(); } });
  startTurn(chat, text);
});
const chat = (projectId?: string) => createConversation("claude-haiku-5-5", projectId).id;
const texts = (r: Request) => r.messages.filter((m) => m.role === "user").flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.flatMap((b) => (b.type === "text" ? [b.text!] : []))));
const last = () => texts(sent.at(-1)!).at(-1)!; // the last message, as Claude got it
const times = (words: string) => texts(sent.at(-1)!).join("\n").split(words).length - 1; // in the whole chat, as Claude got it
const system = () => JSON.stringify(sent.at(-1)!.system);
const NOTE = "<note_from_fortlet>", limit = (dollars: number) => setSetting("claude_monthly_budget_usd", String(dollars));
// Everything Claude was sent before is sent again letter for letter, so nothing is read again at full price. Only the marks for what to remember move along.
const plain = (r: Request) => r.messages.map((m) => JSON.stringify([m.role, typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content.map((b) => ({ ...b, cache_control: undefined }))]));
function earlierPartIsTheSame() {
  for (const [i, r] of sent.slice(1).entries()) {
    expect(JSON.stringify(r.system)).toBe(JSON.stringify(sent[i].system));
    expect(plain(r).slice(0, sent[i].messages.length)).toEqual(plain(sent[i]));
  }
}

test.each(["an ordinary chat", "a chat in a project"])("%s hears each change once, and only the part that changed", async (kind) => {
  const id = chat(kind === "an ordinary chat" ? undefined : createProject("Shop").id);
  const say = async (text: string) => { await answered(id, text); expect(last().endsWith(`\n\n${text}`)).toBe(true); return last(); };
  await answered(id, "one");
  expect(last()).toBe("one"); // it is all in the instructions
  setSetting("open_model_mac", "pretend:8b");
  setSetting("open_place", "mac");
  const added = await say("an open model is added");
  expect(added).toMatch(/## The user's open model \(ask_open\)[^]*- open: enabled/);
  expect(added).not.toContain("## Budget status");
  setSetting("open_place", "off");
  const removed = await say("the open model is gone");
  expect(removed).not.toContain("- open:");
  expect(removed).toContain("not on this list is not in your team");
  const trouble = addDelegation({ id: crypto.randomUUID(), conversationId: chat(), provider: "chatgpt", mode: "ask", brief: "x" });
  updateDelegation(trouble.id, { status: "failed", quotaHit: true, finishedAt: Date.now() });
  const quota = await say("ChatGPT ran out in another chat");
  expect(quota).toContain("- chatgpt: out of quota or rate-limited at its last handoff");
  expect(quota).not.toContain("## Providers summary");
  limit(50);
  expect(await say("another limit")).toContain("of $50.00 spent");
  await answered(id, "nothing changed");
  expect([last(), times(NOTE)]).toEqual(["nothing changed", 4]);
  earlierPartIsTheSame();
  limit(20);
  updateDelegation(trouble.id, { finishedAt: 1 });
}, 60_000);

test("a message that is stopped at once keeps its note, and the next one does not repeat it", async () => {
  const id = chat();
  await answered(id, "one");
  limit(50);
  const stopped = answered(id, "two");
  while (!getConversation(id)!.toldJson!.includes("of $50.00")) await new Promise((r) => setImmediate(r));
  stopTurn(id);
  await stopped;
  await answered(id, "three");
  expect([times("of $50.00 spent"), times(NOTE)]).toEqual([1, 1]);
  limit(20);
}, 60_000);

test("a chat from before Fortlet kept this hears once how things are", async () => {
  const id = chat();
  await answered(id, "one");
  updateConversation(id, { toldJson: null });
  await answered(id, "two");
  for (const words of ["## Providers summary", "## Budget status"]) expect(last()).toContain(words);
  await answered(id, "three");
  expect([last(), times(NOTE)]).toEqual(["three", 1]);
}, 60_000);

test("after the program summarized a chat, the instructions are the newest ones and nothing is said again", async () => {
  const id = chat();
  await answered(id, "one");
  limit(50);
  tokens = 5_000_000;
  await answered(id, "two");
  expect(system()).toContain("of $20.00 spent");
  tokens = 1;
  await answered(id, "three");
  expect(JSON.stringify(sent.at(-1)!.messages)).toContain("This session is being continued");
  expect(system()).toContain("of $50.00 spent");
  expect(last()).toBe("three");
  limit(20);
  await answered(id, "four");
  expect(last()).toContain("of $20.00 spent");
}, 60_000);

test("a new day: the program says it by itself, once, so Fortlet does not", async () => {
  const id = chat(), started = readFileSync(program, "utf8"), at = (zone: string) => writeFileSync(program, started.replace("\nexec", `\nexport TZ=${zone}\nexec`));
  try {
    at("Pacific/Pago_Pago"); // 25 hours apart, so never the same day
    await answered(id, "one");
    at("Pacific/Kiritimati");
    await answered(id, "two");
    await answered(id, "three");
  } finally { writeFileSync(program, started); }
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Pacific/Kiritimati" });
  expect(JSON.stringify(sent.at(-1)!.messages).split(`Today's date is now ${today}`).length - 1).toBe(1);
  expect(times(NOTE)).toBe(0);
}, 60_000);

test("money that was spent is only news when most of a limit is used, or when the limit changes", () => {
  const at = (spent: string, limit = "5.00") => ({ budget: `- Grok paid API: $${spent} of $${limit} spent this billing cycle` });
  expect(changedNote(at("0.10"), at("3.99"))).toBe("");
  expect(changedNote(at("3.99"), at("4.00"))).toContain("$4.00 of $5.00");
  expect(changedNote(at("4.00"), at("4.90"))).toBe("");
  expect(changedNote(at("4.90"), at("0.00"))).toContain("$0.00 of $5.00"); // a new month
  expect(changedNote(at("0.10"), at("0.10", "20.00"))).toContain("of $20.00");
});
