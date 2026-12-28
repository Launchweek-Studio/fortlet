// How hard a model thinks, and a chat in which every message goes to a council. Claude is a pretend one, and ChatGPT's and Gemini's tools are stand-ins.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

const claude = vi.hoisted(() => ({ asked: [] as { text: string; effort?: string; model: string }[] }));
vi.mock("@anthropic-ai/claude-agent-sdk", async (real) => ({
  ...(await real<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: string } }>; options: { model: string; effort?: string } }) => Object.assign((async function* () {
    claude.asked.push({ text: (await prompt[Symbol.asyncIterator]().next()).value.message.content, effort: options.effort, model: options.model });
    yield { type: "system", subtype: "init", session_id: "s1", apiKeySource: "ANTHROPIC_API_KEY" };
    yield { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Words" } } };
    yield { type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
  })(), { interrupt: async () => {} }),
}));

import { POST } from "@/app/api/chat/route";
import { GET } from "@/app/api/thinking-levels/route";
import { councilIn, inOneLine } from "@/components/council-answer";
import { dataDir } from "@/lib/data-dir";
import { createConversation, getConversation, updateConversation, type HandoffCard } from "@/lib/db/queries";
import { handoffMarker, splitAtHandoffs } from "@/lib/handoff-marker";
import { mentionInstruction } from "@/lib/mentions";
import { isActive } from "@/lib/orchestrator/agent";
import { levelsOf } from "@/lib/providers/levels";
import { play, until } from "./helpers";

const OPUS = "claude-opus-5-6", ASTRA = "chatgpt:gpt-6.3-astra", NEON = "gemini:gemini-4-neon-high";
const realHome = process.env.HOME, home = dataDir("home");
const codexFile = (name: string, text: string) => { mkdirSync(join(home, ".codex"), { recursive: true }); writeFileSync(join(home, ".codex", name), text); };
beforeEach(() => {
  play("ok");
  claude.asked = [];
  rmSync(home, { recursive: true, force: true });
  process.env.HOME = home;
  codexFile("models_cache.json", JSON.stringify({ models: [{ slug: "gpt-6.3-astra", default_reasoning_level: "low", supported_reasoning_levels: ["low", "medium", "high", "ultra", "persistent"].map((effort) => ({ effort })) }] }));
});
afterAll(() => { process.env.HOME = realHome; });

const newChat = (model = OPUS) => { const { id } = createConversation(model); updateConversation(id, { title: "Named" }); return id; };
const post = (body: object) => POST(new Request("http://127.0.0.1/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
async function send(conversationId: string, body: object) {
  const reply = await post({ conversationId, text: "Hello", ...body });
  if (!reply.ok) throw new Error((await reply.json()).error);
  await until(() => !isActive(conversationId));
}
const cliArgs = (cli: "codex" | "agy") => readFileSync(join(process.env.FORTLET_TEST_CLIS!, `${cli}-args`), "utf8").split("\n");

describe("thinking levels", () => {
  test("only those the model really has, and the one it uses by itself", async () => {
    expect(await levelsOf(OPUS)).toEqual({ all: ["low", "medium", "high", "xhigh", "max"], usual: "medium" });
    expect(await levelsOf(ASTRA)).toEqual({ all: ["low", "medium", "high"], usual: "low" }); // without "ultra" and "persistent": those are other ways of working
    expect(await levelsOf(NEON)).toEqual({ all: ["low", "medium", "high", "xhigh"], usual: "high" });
    expect(await levelsOf("gemini:gemini-4-carbon-high")).toEqual({ all: ["low", "high"], usual: "high" });
    for (const nothing of ["chatgpt", "gemini", "chatgpt:gpt-unknown", "gemini:no-level-in-its-name"]) expect(await levelsOf(nothing)).toBeNull();
  });

  test("the user's own Codex setting is the usual one, and no list means nothing to pick", async () => {
    codexFile("config.toml", 'model_reasoning_effort = "high"\n');
    expect(await levelsOf(ASTRA)).toMatchObject({ usual: "high" });
    rmSync(join(home, ".codex", "models_cache.json"));
    expect(await levelsOf(ASTRA)).toBeNull();
  });

  test("the menu asks about one model, and not about one that cannot be picked", async () => {
    const ask = async (model: string) => (await GET(new Request(`http://127.0.0.1/api/thinking-levels?model=${encodeURIComponent(model)}`))).json();
    expect(await ask(NEON)).toMatchObject({ usual: "high" });
    expect(await ask("gemini:--help-high")).toBeNull();
  });

  test("Claude gets the picked level, the chat keeps it, and the usual one sends nothing", async () => {
    const id = newChat();
    await send(id, { model: OPUS, level: "xhigh" });
    await send(id, {}); // a page that says nothing about it changes nothing
    await send(id, { model: OPUS, level: "" });
    expect(claude.asked.map((a) => a.effort)).toEqual(["xhigh", "xhigh", undefined]);
    expect(getConversation(id)!.level).toBeNull();
  });

  test("the title of a chat is never written with the picked level", async () => {
    const { id } = createConversation(OPUS);
    await send(id, { model: OPUS, level: "max" });
    await until(() => claude.asked.length === 2);
    expect(claude.asked.map((a) => a.effort)).toEqual(["max", undefined]);
  });

  test("another model starts at its usual level again", async () => {
    const id = newChat();
    await send(id, { model: OPUS, level: "max" });
    await send(id, { model: "claude-haiku-5-5" });
    expect(claude.asked.at(-1)).toMatchObject({ model: "claude-haiku-5-5", effort: undefined });
  });

  test("ChatGPT gets it instead of the user's own setting", async () => {
    codexFile("config.toml", 'model_reasoning_effort = "low"\n');
    const id = newChat(ASTRA);
    await send(id, { model: ASTRA, level: "high" });
    expect(cliArgs("codex").filter((a) => a.startsWith("model_reasoning_effort"))).toEqual(['model_reasoning_effort="high"']);
    await send(id, { model: ASTRA, level: "max" }); // this model has no such level
    expect(cliArgs("codex").filter((a) => a.startsWith("model_reasoning_effort"))).toEqual(['model_reasoning_effort = "low"']);
  });

  test("Gemini gets it as the end of the model's name", async () => {
    const id = newChat(NEON);
    await send(id, { model: NEON, level: "low" });
    expect(cliArgs("agy")).toContain("gemini-4-neon-low");
    await send(id, { model: NEON, level: "max" });
    expect(cliArgs("agy")).toContain("gemini-4-neon-high");
  });

  test("a message for another AI does not take the level along", async () => {
    const id = newChat(ASTRA);
    await send(id, { text: "@gemini:neon hello", model: ASTRA, level: "low" });
    expect(cliArgs("agy")).toContain("gemini-4-neon-high");
  });

  test("a level that does not exist is refused", async () => {
    expect((await post({ conversationId: newChat(), text: "Hello", level: "ultra" })).status).toBe(400);
  });
});

describe("a council chat", () => {
  test("the chat keeps who sits in it, and Claude is told to ask exactly those", async () => {
    const id = newChat();
    await send(id, { text: "@all Why?", council: "claude,gemini" });
    expect(claude.asked[0].text).toContain("with these providers: claude, gemini. Then give your verdict");
    expect(getConversation(id)!.council).toBe("claude,gemini");
    await send(id, { text: "@all Why?", council: "" });
    expect(claude.asked[1].text).toContain("with these providers: claude, chatgpt, gemini, grok.");
    expect(getConversation(id)!.council).toBeNull();
  });

  test.each(["claude,", "claude;rm", "everyone"])("%s is no council", async (council) => {
    expect((await post({ conversationId: newChat(), text: "Hello", council })).status).toBe(400);
  });

  test("someone who sits in it and is gone from this Mac is named, and someone who does not is not", () => {
    const told = mentionInstruction(new Set(["all"]), ["chatgpt"], ["gemini", "grok"], {}, ["claude", "chatgpt", "gemini"]);
    expect(told).toContain("with these providers: claude, chatgpt.");
    expect(told).toContain("left out: gemini.");
    expect(mentionInstruction(new Set(["all"]), ["chatgpt"], ["gemini"], {}, ["claude", "gemini"])).toContain("Do not run the council tool");
  });
});

describe("the answer of a council", () => {
  const card = (id: string, provider: string, mode: string, status = "done") => ({ id, provider, mode, status }) as HandoffCard;
  const answer = (...ids: string[]) => splitAtHandoffs(`I will ask. ${ids.map(handoffMarker).join("")} The verdict.`);
  const cards = (...all: HandoffCard[]) => Object.fromEntries(all.map((c) => [c.id, c]));

  test("the seats stand apart from what Claude said before and after", () => {
    const parts = answer("ok", "a", "b");
    const council = councilIn(parts, cards(card("ok", "council", "claude, gemini", "approved"), card("a", "claude", "council"), card("b", "gemini", "council")))!;
    expect(council.seats.map((c) => c.id)).toEqual(["a", "b"]);
    expect(council.before.map((p) => "text" in p && p.text.trim()).filter(Boolean)).toEqual(["I will ask."]);
    expect(council.verdict).toEqual([{ text: " The verdict." }]);
  });

  test("a question that still waits, a denied one, another handoff and a helper chat with that name are no council", () => {
    expect(councilIn(answer("ok"), cards(card("ok", "council", "claude, gemini", "needs_approval")))).toBeNull();
    expect(councilIn(answer("ok"), cards(card("ok", "council", "claude, gemini", "denied")))).toBeNull();
    expect(councilIn(answer("a"), cards(card("a", "gemini", "text")))).toBeNull();
    expect(councilIn(answer("a"), cards(card("a", "helper", "council")))).toBeNull();
  });

  test("a long answer in one line of plain words", () => {
    expect(inOneLine("```js\ncode\n```\n\n## **Go** with [SQLite](https://sqlite.org)\n\nMore")).toBe("Go with SQLite");
    expect(inOneLine("1. `my_file` first")).toBe("my_file first");
    expect(inOneLine("")).toBe("");
  });
});
