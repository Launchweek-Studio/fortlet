// The second way to run Claude: through the user's own Claude Code. A stand-in program says whether it is signed in, and a pretend Claude answers.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

type Options = { env: Record<string, string>; pathToClaudeCodeExecutable?: string; maxBudgetUsd?: number; settingSources: string[]; skills: string[]; strictMcpConfig?: boolean; settings: object; cwd: string; tools: string[]; hooks: object; canUseTool: (name: string, input: object, o: object) => Promise<{ behavior: string }> };
const claude = vi.hoisted(() => ({ answer: null as null | ((o: Options) => AsyncGenerator<unknown>), started: [] as Options[], forgotten: [] as string[] }));
vi.mock("@anthropic-ai/claude-agent-sdk", async (real) => ({
  ...(await real<object>()),
  deleteSession: async (id: string) => { claude.forgotten.push(id); }, // never looks in the real folder of Claude Code
  query: ({ options }: { options: Options }) => { claude.started.push(options); return Object.assign(claude.answer!(options), { interrupt: async () => {} }); },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { removeConversation } from "@/app/actions";
import { saveSettings } from "@/app/settings/actions";
import { banners, claudeSpend, effectiveDefaultModel } from "@/lib/budget/caps";
import { chatSpend, createConversation, getConversation, getMessages, getSetting, setSetting, updateConversation } from "@/lib/db/queries";
import { startTurn, watch, type TurnEvent } from "@/lib/orchestrator/agent";
import { changingParts } from "@/lib/orchestrator/prompt";
import { fullChecks } from "@/lib/providers/health";
import { providerStatus } from "@/lib/providers/status";
import { claudeRunsOn } from "@/lib/settings";
import { play } from "./helpers";

const SESSION = "11111111-2222-4333-8444-555555555555";
const init = (apiKeySource = "none") => ({ type: "system", subtype: "init", session_id: SESSION, apiKeySource });
const says = (text: string) => ({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const result = (x: object = {}) => ({ type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 7, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, ...x });
const simple = (source?: string) => async function* () { yield init(source); yield says("Hello"); yield result(); };
const chat = (title = "Named") => { const { id } = createConversation("claude-haiku-5-5"); updateConversation(id, { title }); return id; };
async function send(id: string) {
  const events: TurnEvent[] = [];
  let unwatch = () => {};
  const ended = new Promise<void>((r) => { unwatch = watch((m) => { if (m.type !== "event" || m.conversationId !== id) return; events.push(m.event); if (m.event.type === "end") r(); }); });
  startTurn(id, "q");
  await ended;
  unwatch();
  return { errors: events.flatMap((e) => (e.type === "error" ? [e] : [])), notices: events.flatMap((e) => (e.type === "notice" ? [e.text] : [])) };
}
const save = (runsOn: string) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ claude_runs_on: runsOn, claude_monthly_budget_usd: "20", grok_monthly_cap_usd: "5", billing_cycle_start_day: "1", default_model: "claude-opus-5-6", grok_path: "auto", obsidian_vault_path: "" })) form.set(k, v);
  return saveSettings(null, form);
};

beforeEach(() => { play("ok"); claude.answer = simple(); claude.started = []; claude.forgotten = []; setSetting("claude_runs_on", "own"); setSetting("own_claude_sign_in", "claude.ai"); });
afterEach(() => { vi.unstubAllEnvs(); });

test("a new Fortlet uses the API key, and anything unknown counts as that too", async () => {
  setSetting("claude_runs_on", "");
  expect(claudeRunsOn()).toBe("key");
  setSetting("claude_runs_on", "something");
  expect(claudeRunsOn()).toBe("key");
  claude.answer = simple("ANTHROPIC_API_KEY");
  await send(chat());
  expect(claude.started[0].env).toMatchObject({ ANTHROPIC_API_KEY: "pretend-key" });
  expect(claude.started[0].maxBudgetUsd).toBeGreaterThan(0);
  expect(claude.started[0].pathToClaudeCodeExecutable).toBeUndefined();
});

test("no key or token reaches the user's own Claude Code, and nothing of its settings comes in", async () => {
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "XAI_API_KEY", "HF_TOKEN"]) vi.stubEnv(name, "must-not-go-along");
  vi.stubEnv("CLAUDE_CONFIG_DIR", "/the/users/own/choice");
  await send(chat("New chat")); // an answer and a title
  expect(claude.started).toHaveLength(2);
  for (const o of claude.started) {
    expect(JSON.stringify(o.env)).not.toContain("must-not-go-along");
    expect(Object.keys(o.env)).not.toContain("ANTHROPIC_API_KEY");
    expect(o.env.CLAUDE_CONFIG_DIR).toBe("/the/users/own/choice");
    expect(o).toMatchObject({ settingSources: [], skills: [], strictMcpConfig: true, settings: { disableClaudeAiConnectors: true }, pathToClaudeCodeExecutable: join(process.env.FORTLET_TEST_CLIS!, "claude") });
    expect(o.maxBudgetUsd).toBeUndefined();
  }
  expect(readFileSync(join(process.env.FORTLET_TEST_CLIS!, "claude-env"), "utf8")).not.toContain("must-not-go-along"); // nor the two questions before it
});

test("Claude may do just as little in this way", async () => {
  await send(chat());
  const [own] = claude.started;
  setSetting("claude_runs_on", "key");
  claude.answer = simple("ANTHROPIC_API_KEY");
  await send(chat());
  const [, key] = claude.started;
  expect(own.tools).toEqual(key.tools);
  expect(Object.keys(own.hooks)).toEqual(Object.keys(key.hooks));
  for (const o of [own, key]) for (const name of ["Bash", "Read", "Write", "mcp__other__tool"]) expect(await o.canUseTool(name, {}, { signal: new AbortController().signal, toolUseID: "x" })).toMatchObject({ behavior: "deny" });
});

test("no dollar amounts, and a budget that is used up does not matter", async () => {
  setSetting("claude_monthly_budget_usd", "0");
  const id = chat(), before = claudeSpend();
  expect((await send(id)).errors).toEqual([]);
  expect(getMessages(id).at(-1)).toMatchObject({ contentMd: "Hello", costUsd: null });
  expect([claudeSpend() - before, chatSpend(id), banners(), effectiveDefaultModel()]).toEqual([0, 0, [], "claude-opus-5-6"]);
  expect(changingParts().budget.split("\n")[1]).not.toContain("$");
  setSetting("claude_monthly_budget_usd", "20");
});

test.each([["signed-out", "claude auth login"], ["old", "claude update"]])("when the program is %s, Fortlet says so with the command, and the key is not used instead", async (scenario, command) => {
  play(scenario);
  const id = chat();
  expect((await send(id)).errors).toEqual([expect.objectContaining({ message: expect.stringContaining(command) })]);
  expect(claude.started).toEqual([]);
  expect(claudeRunsOn()).toBe("own");
  expect((await providerStatus(true))[0]).toMatchObject({ id: "claude", level: "fail", fix: command, path: "your own Claude Code" });
  expect((await fullChecks(() => "a-key", null, "own")).filter((c) => c.name.startsWith("Claude"))).toEqual([expect.objectContaining({ status: "fail", fix: command })]);
  expect(claude.started).toEqual([]); // not by the checks either
});

test("when the program is not installed, nothing is sent and the key is not used instead", async () => {
  const empty = mkdtempSync(join(tmpdir(), "fortlet-test-home-"));
  vi.stubEnv("PATH", empty); vi.stubEnv("HOME", empty);
  const id = chat();
  expect(() => startTurn(id, "q")).toThrow("Claude Code is not installed");
  expect(banners()).toEqual([expect.objectContaining({ tone: "stop" })]);
  expect([claude.started, getMessages(id)]).toEqual([[], []]);
  rmSync(empty, { recursive: true });
});

test("a missing key is no problem in this way, and a missing program is none with a key", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  expect((await send(chat())).errors).toEqual([]);
});

test("a sign-in that may cost money needs a yes in Settings first", async () => {
  play("pays-by-use");
  const id = chat();
  expect((await send(id)).errors).toEqual([expect.objectContaining({ message: expect.stringContaining("nothing was sent") })]);
  expect(claude.started).toEqual([]);
  expect(await save("own")).toMatchObject({ ok: true, text: expect.stringContaining("may bill that by use") });
  expect((await send(id)).errors).toEqual([]);
  expect((await providerStatus(true))[0]).toMatchObject({ level: "warn" }); // and it stays in sight
});

test("an answer that an API key would pay for is stopped", async () => {
  claude.answer = simple("ANTHROPIC_API_KEY");
  const id = chat();
  expect((await send(id)).errors).toEqual([expect.objectContaining({ message: expect.stringContaining("API key was about to pay") })]);
  expect(getMessages(id).map((m) => m.role)).toEqual(["user"]);
});

test("a plan's limit that is reached is explained, with when it ends, and nothing else takes over", async () => {
  const at = Date.UTC(2030, 0, 2, 12);
  for (const resetsAt of [at, at / 1000]) {
    claude.started = [];
    claude.answer = async function* () {
      yield init();
      yield { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt } };
      yield { type: "assistant", parent_tool_use_id: null, error: "rate_limit", message: { content: [] } };
      yield result({ is_error: true, result: "limit" });
    };
    const { errors } = await send(chat());
    expect(errors).toEqual([expect.objectContaining({ message: expect.stringMatching(/plan's limit is reached\. It starts over on \w+, January \d/), carryOn: true })]);
    expect(claude.started).toHaveLength(1);
  }
});

test("paid extra usage is mentioned once", async () => {
  const info = { type: "rate_limit_event", rate_limit_info: { status: "allowed", isUsingOverage: true } };
  claude.answer = async function* () { yield init(); yield info; yield info; yield says("Hello"); yield result(); };
  expect((await send(chat())).notices).toEqual([expect.stringContaining("paid extra usage")]);
});

test("Settings saves the choice, and says so when Claude cannot answer yet", async () => {
  expect(await save("key")).toEqual({ ok: true, text: "Saved." });
  expect(claudeRunsOn()).toBe("key");
  expect(await save("something")).toMatchObject({ ok: false, text: expect.stringContaining("How Claude runs") });
  play("signed-out");
  expect(await save("own")).toMatchObject({ ok: true, text: expect.stringContaining("claude auth login") });
  expect([claudeRunsOn(), getSetting("own_claude_sign_in")]).toEqual(["own", ""]);
  play("ok");
  expect(await save("own")).toEqual({ ok: true, text: "Saved." });
});

test("a chat goes on from its saved text after the choice changed, and its old record is taken away", async () => {
  const id = chat();
  await send(id);
  setSetting("claude_runs_on", "key");
  let tries = 0;
  claude.answer = async function* () { yield init("ANTHROPIC_API_KEY"); if (!tries++) { yield result({ subtype: "error_during_execution", is_error: true, errors: ["No conversation found"] }); return; } yield says("Going on"); yield result(); };
  const { errors, notices } = await send(id);
  expect([errors, notices]).toEqual([[], [expect.stringContaining("changed how Claude runs")]]);
  expect(claude.forgotten).toEqual([SESSION]);
});

test("deleting a chat also takes away the record that Claude Code kept of it", async () => {
  const id = chat();
  await send(id);
  expect(getConversation(id)!.sdkSessionId).toBe(SESSION);
  await removeConversation(id);
  expect(claude.forgotten).toEqual([SESSION]);
});
