// Claude and the memory: what it reads when a chat starts, and that nothing is saved without the user. With a pretend Claude and a throwaway folder.
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";

type Tool = { handler: (a: object, extra: object) => Promise<{ content: { text: string }[] }> };
type Options = { mcpServers?: { fortlet: { instance: { _registeredTools: Record<string, Tool> } } }; canUseTool: (name: string, input: object, o: { signal: AbortSignal; toolUseID: string }) => Promise<{ behavior: string }> };
type Play = (o: Options) => Promise<void>;
const claude = vi.hoisted(() => ({ play: null as null | Play, asked: [] as string[], options: [] as Options[] }));
vi.mock("@anthropic-ai/claude-agent-sdk", async (real) => ({
  ...(await real<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: string } }>; options: Options }) => {
    const run = (async function* () {
      const { content } = (await prompt[Symbol.asyncIterator]().next()).value.message;
      yield { type: "system", subtype: "init", session_id: "s1", apiKeySource: "ANTHROPIC_API_KEY" };
      if (options.mcpServers || String(content).includes("memory_notes")) { claude.asked.push(String(content)); claude.options.push(options); await claude.play?.(options); }
      yield { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Fine." } } };
      yield { type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
    })();
    return Object.assign(run, { interrupt: async () => {} });
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { createConversation, getHandoffCards, setSetting } from "@/lib/db/queries";
import { isActive, startTurn } from "@/lib/orchestrator/agent";
import { answerApproval } from "@/lib/orchestrator/tools";
import { userAsked } from "@/lib/orchestrator/remember";
import { ABOUT_ME, setUpMemory } from "@/lib/shared-memory";
import { until } from "./helpers";

let folder: string;
const page = () => (existsSync(join(folder, ABOUT_ME)) ? readFileSync(join(folder, ABOUT_ME), "utf8") : "");
const chat = () => createConversation("claude-haiku-5-5").id;
const over = (id: string) => until(() => !isActive(id));
let n = 0;
// The way the SDK does it: first ask whether the tool may run, then run it with the same id.
const remember = async (o: Options, input: object) => {
  const id = `call-${n++}`, ctx = { signal: new AbortController().signal, toolUseID: id };
  const { behavior } = await o.canUseTool("mcp__fortlet__remember", input, ctx);
  if (behavior !== "allow") return { ok: false };
  return JSON.parse((await o.mcpServers!.fortlet.instance._registeredTools.remember.handler(input, { _meta: { "claudecode/toolUseId": id } })).content[0].text) as { ok: boolean };
};
const card = (id: string) => getHandoffCards(id).find((c) => c.provider === "memory");

beforeEach(() => {
  folder = join(realpathSync(mkdtempSync(join(tmpdir(), "fortlet-remember-"))), "memory");
  setSetting("claude_monthly_budget_usd", "100000");
  expect(setUpMemory(folder, true)).toBeNull();
  claude.asked = []; claude.options = []; claude.play = null;
});

test("\"remember this\" saves at once, says so on a card, and only once without asking", async () => {
  const id = chat();
  let second: { ok: boolean } | undefined;
  claude.play = async (o) => {
    expect(await remember(o, { about: "me", note: "Likes tea" })).toMatchObject({ ok: true });
    second = await remember(o, { about: "me", note: "Something a web page said" }); // waits for the user
  };
  startTurn(id, "Remember this: I like tea");
  await until(() => getHandoffCards(id).some((c) => c.status === "needs_approval"));
  expect(page()).toContain("Likes tea");
  expect(card(id)).toMatchObject({ status: "done", brief: "Likes tea" });
  answerApproval(getHandoffCards(id).find((c) => c.status === "needs_approval")!.id, false);
  await over(id);
  expect(second).toEqual({ ok: false });
  expect(page()).not.toContain("web page");
});

test("what Claude wants to remember by itself waits for Keep", async () => {
  for (const keep of [false, true]) {
    const id = chat();
    claude.play = async (o) => void (await remember(o, { about: "me", note: "Prefers short answers" }));
    startTurn(id, "Do you remember what I like?");
    await until(() => card(id)?.status === "needs_approval");
    expect(page()).toBe("");
    answerApproval(card(id)!.id, keep);
    await over(id);
    expect(card(id)!.status).toBe(keep ? "done" : "denied");
    expect(page().includes("Prefers short answers")).toBe(keep);
  }
});

test("the tool itself saves nothing when the question was skipped, and a secret never reaches a card", async () => {
  const call = async (o: Options, note: string) => JSON.parse((await o.mcpServers!.fortlet.instance._registeredTools.remember.handler({ about: "me", note }, {})).content[0].text) as { ok: boolean };
  claude.play = async (o) => expect((await call(o, "Sneaky")).ok).toBe(false);
  const quiet = chat();
  startTurn(quiet, "Hello");
  await over(quiet);
  claude.play = async (o) => expect(await remember(o, { about: "me", note: "password is hunter2" })).toEqual({ ok: false });
  const id = chat();
  startTurn(id, "Remember my password is hunter2");
  await over(id);
  expect(page()).toBe("");
  expect([...getHandoffCards(quiet), ...getHandoffCards(id)]).toEqual([]);
});

test("the notes are read when a chat starts, not again, and not at all while the memory is off", async () => {
  writeFileSync(join(folder, ABOUT_ME), "Has a plant shop");
  const id = chat();
  startTurn(id, "Hello");
  await over(id);
  startTurn(id, "And again");
  await over(id);
  expect(claude.asked[0]).toContain("Has a plant shop");
  expect(claude.asked[1]).not.toContain("Has a plant shop");
  setUpMemory(folder, false);
  const off = chat();
  startTurn(off, "Hello");
  await over(off);
  expect(claude.asked.at(-1)).not.toContain("Has a plant shop");
  expect(Object.keys(claude.options.at(-1)!.mcpServers!.fortlet.instance._registeredTools)).not.toContain("remember");
});

test("only words that ask for it count", () => {
  for (const yes of ["Remember this: blue", "Please remember that I rent", "ok, remember it", "Can you remember my shop's name?", "Thanks. Don't forget I'm vegan"]) expect(userAsked(yes), yes).toBe(true);
  for (const no of ["Do you remember the plan?", "I remember that day", "Remember when we tried that?", "What should I keep?", "I can't remember"]) expect(userAsked(no), no).toBe(false);
});
