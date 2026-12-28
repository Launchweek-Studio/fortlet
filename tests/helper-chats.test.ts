// The main chat of a project and its helper chats: who works, who waits, what comes back, and what is remembered. With a pretend Claude, in throwaway folders.
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

type Tool = { handler: (a: object, extra: object) => Promise<{ content: { text: string }[] }> };
type Options = { cwd: string; systemPrompt: { append: string }; resume?: string; persistSession: boolean; mcpServers?: { fortlet: { instance: { _registeredTools: Record<string, Tool> } } }; canUseTool: (name: string, input: object, o: { signal: AbortSignal; toolUseID: string }) => Promise<{ behavior: string }> };
type Play = (p: { options: Options; asked: string; stopped: Promise<void> }) => AsyncGenerator<unknown>;
const claude = vi.hoisted(() => ({ play: null as null | Play, asked: [] as string[], options: [] as Options[] }));
vi.mock("@anthropic-ai/claude-agent-sdk", async (real) => ({
  ...(await real<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: string } }>; options: Options }) => {
    let stop = () => {};
    const stopped = new Promise<void>((r) => (stop = r));
    const run = (async function* () {
      const { content } = (await prompt[Symbol.asyncIterator]().next()).value.message, asked = typeof content === "string" ? content : JSON.stringify(content);
      claude.asked.push(asked);
      claude.options.push(options);
      yield* claude.play!({ options, asked, stopped });
    })();
    return Object.assign(run, { interrupt: async () => stop() });
  },
}));

import { helperCardButton, saveMemory } from "@/app/actions";
import { POST } from "@/app/api/steps/[id]/route";
import { claudeSpend } from "@/lib/budget/caps";
import { addDelegation, addMessage, deleteConversation, getConversation, getDelegations, getHandoffCards, getMessages, setSetting, updateDelegation, usageHistory, usageSince } from "@/lib/db/queries";
import type { Project } from "@/lib/db/schema";
import { addLine, changeMemory, memoryForClaude, PLAN_FILE, readMemory } from "@/lib/memory-page";
import { isActive, startTurn, stopTurn, watch } from "@/lib/orchestrator/agent";
import { roleOf } from "@/lib/orchestrator/helpers";
import { answerApproval } from "@/lib/orchestrator/tools";
import { conversationView } from "@/lib/orchestrator/view";
import { createProject, getProject, mainChat, newProjectChat, projectChats, tempFolder } from "@/lib/projects";
import { planUndo, getStep } from "@/lib/undo";
import { until } from "./helpers";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const init = { type: "system", subtype: "init", session_id: "s1", apiKeySource: "ANTHROPIC_API_KEY" };
const says = (text: string) => ({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const result = (x: object = {}) => ({ type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, ...x });
const tools = (o: Options) => Object.keys(o.mcpServers?.fortlet.instance._registeredTools ?? {});
const use = async (o: Options, name: string, args: object) => {
  expect((await o.canUseTool(`mcp__fortlet__${name}`, args, { signal: new AbortController().signal, toolUseID: name })).behavior).toBe("allow"); // Fortlet's own tools never ask
  return JSON.parse((await o.mcpServers!.fortlet.instance._registeredTools[name].handler(args, {})).content[0].text) as Record<string, unknown>;
};
let n = 0;
const step = async (o: Options, name: string, input: object, failed = false) => {
  const id = `call-${n++}`, { behavior } = await o.canUseTool(name, input, { signal: new AbortController().signal, toolUseID: id });
  return { behavior, end: { type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "", is_error: failed }] } } };
};
const write = async (o: Options, name: string, text: string) => {
  const w = await step(o, "Write", { file_path: join(o.cwd, name), content: text });
  if (w.behavior === "allow") writeFileSync(join(o.cwd, name), text);
  return w.end;
};
const job = (title: string) => ({ title, wish: `Make the ${title}`, context: "It is green.", files: ["index.html"], done_when: "The page builds." });
const done = { changed: "There is a form now.", checks: [], finished: true };

const made: Project[] = [];
const project = () => { const p = createProject(`Shop ${made.length}`); made.push(p); return { p, main: mainChat(p.id, "claude-haiku-5-5") }; };
const over = (id: string) => until(() => !isActive(id));
const cards = (main: string) => getHandoffCards(main).filter((c) => c.provider === "helper");
const quiet = (p: Project) => until(() => !projectChats(p.id).some(isActive) && !getDelegations(mainChat(p.id, "")).some((d) => ["queued", "running"].includes(d.status)));
// The main chat hands over what a message asks for ("hand over A, B"), and a helper does `work`.
const plays = (work: Play): Play => async function* (x) {
  if (roleHere(x.options) === "helper") return yield* work(x);
  yield init;
  for (const title of /hand over (.+)$/.exec(x.asked)?.[1].split(", ") ?? []) await use(x.options, "start_helper", job(title));
  yield says("Handed over.");
  yield result();
};
const roleHere = (o: Options) => (tools(o).includes("report_back") ? "helper" : tools(o).includes("update_memory") ? "main" : undefined);
const reports = (report: object = done, name = "form.html"): Play => async function* ({ options }) { yield init; yield await write(options, name, "form"); await use(options, "report_back", report); yield says("Done."); yield result(); };

beforeEach(() => setSetting("claude_monthly_budget_usd", "100000"));
afterEach(() => { claude.asked = []; claude.options = []; for (const p of made) rmSync(tempFolder(p.id), { recursive: true, force: true }); });

test("the whole way: a wish, a helper with a short brief, its report in the main chat, the memory page, and undo", async () => {
  const { p, main } = project();
  changeMemory(p.id, () => ({ goal: "A shop for plants" }));
  const heard: string[] = [], unwatch = watch((m) => { if (m.type === "event" && m.conversationId === main && m.event.type === "handoff") heard.push(m.event.card.status); });
  claude.play = plays(async function* ({ options }) {
    yield init;
    yield await write(options, "form.html", "form");
    yield (await step(options, "Bash", { command: "npm run build" })).end;
    yield (await step(options, "Bash", { command: "npm test" }, true)).end;
    yield (await step(options, "Bash", { command: "npm run lint -- --max-warnings 0 --config the-very-strict-one.json | tail" })).end;
    expect(await use(options, "report_back", { ...done, checks: [{ command: "npm run e2e", shows: "It all works" }] })).toMatchObject({ ok: false, error: expect.stringContaining("no record that this ran") });
    expect(await use(options, "report_back", { ...done, changed: "The form is tested and works." })).toMatchObject({ ok: false, error: expect.stringContaining("nothing ran without an error") });
    expect(await use(options, "report_back", { ...done, open: "Nobody sent a real message.", decisions: ["Mail goes to the owner"], checks: [{ command: "npm  run build", shows: "The page builds" }, { command: "npm test", shows: "The tests pass" }, { command: "npm run lint -- --max-warnings 0 --config the-very-strict-one.json | tail", shows: "Clean code" }] })).toMatchObject({ ok: true });
    yield says("Done.");
    yield result();
  });
  startTurn(main, "I want this: hand over Contact form");
  await until(() => cards(main)[0]?.status === "done");
  unwatch();
  expect(heard.filter((s, i) => s !== heard[i - 1])).toEqual(["queued", "running", "done"]);

  const [card] = cards(main), helper = getConversation(card.helperChatId!)!;
  expect(helper).toMatchObject({ projectId: p.id, title: "Contact form" });
  expect(roleOf(helper)).toBe("helper");
  expect(claude.options.map(roleHere)).toEqual(["main", "helper"]);
  expect(claude.asked[1]).toBe(getMessages(helper.id)[0].contentMd); // nothing hidden: the brief is the first message of that chat
  for (const part of ["Make the Contact form", "> I want this: hand over Contact form", "It is green.", "A shop for plants", "- index.html", "The page builds."]) expect(claude.asked[1]).toContain(part);
  // What was checked is Fortlet's own record, not Claude's words.
  expect(card.resultText).toBe("**What changed:** There is a form now.\n\n**How it was checked:**\n- The page builds: `npm run build` ran without an error.\n- FAILED: `npm test` ended with an error (The tests pass).\n- `npm run lint -- --max-warnings 0 --config the-very-strict-on…` ran, and Fortlet cannot tell whether it passed (Clean code).\n\n**Still open:** Nobody sent a real message.");
  expect(readMemory(getProject(p.id)!)).toMatchObject({ decisions: expect.stringMatching(/^- \d{4}-\d\d-\d\d: Mail goes to the owner$/), done: expect.stringMatching(/Contact form\. There is a form now\. Checked: The page builds.*FAILED.*Open: Nobody sent/) });
  expect(card.steps).toMatchObject([{ kind: "answer", files: [{ path: "form.html", change: "new" }] }]);
  expect(getConversation(main)!.unseen).toBe("finished"); // the main chat shows that there is news
  expect(getMessages(main)).toHaveLength(2); // the card is already the last thing there

  // The next message knows the report, without going on from the whole old talk.
  claude.play = plays(reports());
  startTurn(main, "And now?");
  await over(main);
  expect(claude.options[2]).toMatchObject({ resume: undefined, persistSession: false });
  expect(claude.asked[2]).toMatch(/<memory_page>[^]*A shop for plants[^]*<saved_chat>[^]*A helper chat, for the job[^]*npm test[^]*The user's new message:\n\nAnd now\?$/);

  const first = getStep(card.steps![0].id)!, { now } = await planUndo(getProject(p.id)!, first);
  const undone = await POST(new Request("http://127.0.0.1", { method: "POST", body: JSON.stringify({ seen: now }) }), { params: Promise.resolve({ id: first.id }) });
  expect(await undone.json()).toMatchObject({ done: true });
  expect(existsSync(join(p.folder, "form.html"))).toBe(false);
  expect(cards(main)[0].steps!.map((s) => s.kind)).toEqual(["answer", "undo"]);
  expect(readMemory(getProject(p.id)!).done).toContain('The user undid changes of "Contact form"');
});

test("one helper at a time: the next waits in line, and meanwhile the main chat answers and changes nothing", async () => {
  const { p, main } = project();
  let go = () => {};
  const held = new Promise<void>((r) => (go = r)), told: unknown[] = [];
  const work = plays(async function* (x) { yield init; if (x.asked.startsWith("**One")) await held; yield* reports(done, `${n++}.html`)(x); });
  claude.play = async function* (x) {
    if (!x.asked.endsWith("Make it red")) return yield* work(x);
    yield init;
    for (const [name, input] of [["Write", { file_path: join(p.folder, "x"), content: "" }], ["Edit", { file_path: join(p.folder, "x") }], ["Bash", { command: "ls" }]] as const) told.push((await step(x.options, name, input)).behavior);
    told.push((await step(x.options, "Read", { file_path: join(p.folder, "x") })).behavior, (await use(x.options, "start_helper", job("Three"))).jobs_ahead_of_it);
    yield says("Later.");
    yield result();
  };
  startTurn(main, "hand over One, Two");
  await until(() => cards(main)[0]?.status === "running");
  expect(cards(main).map((c) => c.status)).toEqual(["running", "queued"]);
  expect(cards(main)[1].helperChatId).toBeNull();
  startTurn(main, "Make it red"); // does not wait for the helper
  await over(main);
  expect(told).toEqual(["deny", "deny", "deny", "allow", 2]);
  expect(cards(main).map((c) => c.status)).toEqual(["running", "queued", "queued"]);
  go();
  await quiet(p);
  expect(cards(main).map((c) => c.status)).toEqual(["done", "done", "done"]);
  const [one, two, three] = cards(main);
  expect(two.startedAt!).toBeGreaterThanOrEqual(one.finishedAt!);
  expect(three.startedAt!).toBeGreaterThanOrEqual(two.finishedAt!);
  // The talk went on, so each report comes back at the end of the main chat.
  expect(getMessages(main).slice(-3).map((m) => m.contentMd)).toEqual(cards(main).map((c) => `[[delegation:${c.id}]]`));
  expect(cards(main).map((c) => c.messageId)).toEqual(getMessages(main).slice(-3).map((m) => m.id));
});

test("a question of a helper is on its own running chat, and an end without a report needs the user, never says done", async () => {
  const { main } = project();
  claude.play = plays(async function* ({ options, asked }) {
    yield init;
    if (asked.includes("Green")) { await use(options, "report_back", { ...done, finished: false, open: "No mail address yet." }); yield says("Reported."); return yield result(); }
    const { behavior } = await options.canUseTool("AskUserQuestion", { questions: [{ question: "Which color?", options: [{ label: "Green" }] }] }, { signal: new AbortController().signal, toolUseID: "q" });
    yield says(`You said ${behavior}. Which green?`);
    yield result();
  });
  startTurn(main, "hand over Form");
  await until(() => !!cards(main)[0]?.helperChatId && getHandoffCards(cards(main)[0].helperChatId!).some((c) => c.status === "needs_approval"));
  const helper = cards(main)[0].helperChatId!, [question] = getHandoffCards(helper);
  const snapshot = await new Promise((r) => { const stop = watch((m) => { if (m.type === "snapshot") { r(m); queueMicrotask(() => stop()); } }); });
  expect(snapshot).toMatchObject({ marks: { [helper]: "approval" }, running: [{ conversationId: helper, cards: [{ id: question.id }] }] }); // what the card in the main chat shows it from
  answerApproval(question.id, true);
  await over(helper);
  await until(() => cards(main)[0].status !== "running");
  expect(cards(main)[0]).toMatchObject({ status: "needs_answer", resultText: expect.stringMatching(/without a report[^]*> You said allow\. Which green\?/) });
  startTurn(helper, "Green, like leaves"); // the user goes into the helper and answers there
  expect(cards(main)[0].status).toBe("running");
  await until(() => cards(main)[0].status !== "running");
  expect(cards(main)[0]).toMatchObject({ status: "needs_answer", resultText: expect.stringContaining("(Fortlet saw no changed files.)\n\n**How it was checked:** it was not. No check was run.\n\n**Still open:** No mail address yet.") });
});

test("a question about finished work leaves the card on done", async () => {
  const { main } = project();
  claude.play = plays(async function* (x) { if (x.asked.endsWith("Why blue?")) { yield init; yield says("It is calm."); return yield result(); } yield* reports()(x); });
  startTurn(main, "hand over Form");
  await until(() => cards(main)[0]?.status === "done");
  const report = cards(main)[0].resultText;
  startTurn(cards(main)[0].helperChatId!, "Why blue?");
  await until(() => cards(main)[0].status === "done");
  expect(cards(main)[0].resultText).toBe(report);
});

test("stop, failure and an empty budget end in an honest card, and it can carry on", async () => {
  const { main } = project();
  let mode = "stop";
  claude.play = plays(async function* (x) {
    yield init;
    if (mode === "stop") { yield await write(x.options, "half.html", "half"); void helperCardButton(cards(main)[0].id, "stop"); await x.stopped; return yield result({ subtype: "error_during_execution", is_error: true, errors: ["stopped"] }); }
    if (mode === "fail") { yield { type: "assistant", error: "overloaded", message: { content: [] } }; return yield result({ is_error: true }); }
    if (mode === "money") return yield result({ subtype: "error_max_budget_usd", is_error: true, errors: [] });
    yield* reports()(x);
  });
  startTurn(main, "hand over Form");
  const ends = () => until(() => !["queued", "running"].includes(cards(main)[0]?.status ?? "queued"));
  await ends();
  expect(cards(main)[0]).toMatchObject({ status: "cancelled", resultText: null, steps: [{ files: [{ path: "half.html" }], canUndo: true }] });
  for (const [next, words] of [["fail", "overloaded"], ["money", "monthly budget"]]) {
    mode = next;
    await helperCardButton(cards(main)[0].id, "carry on");
    await ends();
    expect(cards(main)[0]).toMatchObject({ status: "failed", error: expect.stringContaining(words) });
  }
  expect(claude.asked.at(-1)).toMatch(/Carry on with this job where it stopped/);
  setSetting("claude_monthly_budget_usd", String(claudeSpend())); // not even started
  await helperCardButton(cards(main)[0].id, "carry on");
  expect(cards(main)[0]).toMatchObject({ status: "failed", error: expect.stringContaining("budget") });
  setSetting("claude_monthly_budget_usd", "100000");
  mode = "work";
  await helperCardButton(cards(main)[0].id, "carry on");
  await ends();
  expect(cards(main)[0]).toMatchObject({ status: "done", error: null });
});

test("Fortlet was closed: no card says working for ever, and nothing starts by itself", async () => {
  const { p, main } = project();
  const chat = newProjectChat(p.id, "claude-haiku-5-5"), message = addMessage({ conversationId: main, role: "assistant", contentMd: "x" });
  for (const [id, status, helperChatId] of [["lost-1", "running", chat], ["lost-2", "queued", null]] as const) {
    addDelegation({ id, conversationId: main, provider: "helper", mode: id, brief: "b" });
    updateDelegation(id, { status, helperChatId, messageId: message.id });
  }
  claude.play = plays(reports());
  expect(conversationView(main).cards).toMatchObject([{ status: "cancelled", error: expect.stringContaining("still in the files") }, { status: "cancelled", error: expect.stringContaining("nothing was done") }]);
  startTurn(main, "Hello");
  await over(main);
  expect(claude.options.map(roleHere)).toEqual(["main"]);
  expect(claude.asked[0]).toContain('\\"cancelled\\"'.replaceAll("\\", ""));
});

test("Do it here: the helper stops, and the main chat does the job itself, without a tool for helpers", async () => {
  const { p, main } = project();
  claude.play = async function* (x) {
    if (x.asked.endsWith("Do it here: Form")) { yield init; expect(tools(x.options)).not.toContain("start_helper"); yield await write(x.options, "here.html", "here"); yield says("Did it."); return yield result(); }
    yield* plays(async function* ({ stopped }) { yield init; await stopped; yield result({ subtype: "error_during_execution", is_error: true, errors: ["stopped"] }); })(x);
  };
  startTurn(main, "hand over Form, Second");
  expect(await helperCardButton("nothing", "here")).toContain("not the main chat");
  await until(() => cards(main)[0]?.status === "running");
  expect(await helperCardButton(cards(main)[0].id, "here")).toBeNull();
  await over(main);
  expect(existsSync(join(p.folder, "here.html"))).toBe(true);
  expect(claude.asked.find((a) => a.endsWith("Do it here: Form"))).toContain("Make the Form");
  expect(cards(main)[0]).toMatchObject({ status: "cancelled", note: expect.stringContaining("in the main chat") });
  await until(() => cards(main)[1].status === "running"); // the line goes on afterwards
  stopTurn(cards(main)[1].helperChatId!);
  await quiet(p);
});

test("Stop in the main chat takes back what it was handing over, and a deleted chat stops its helper", async () => {
  const { p, main } = project();
  claude.play = plays(async function* ({ stopped }) { yield init; await stopped; yield result({ subtype: "error_during_execution", is_error: true, errors: ["stopped"] }); });
  const handOver = claude.play;
  claude.play = async function* (x) { yield init; await use(x.options, "start_helper", job("Form")); stopTurn(main); await x.stopped; yield result({ subtype: "error_during_execution", is_error: true, errors: ["stopped"] }); };
  startTurn(main, "hand over Form");
  await over(main);
  await until(() => cards(main)[0].status === "cancelled");
  claude.play = handOver;
  startTurn(main, "hand over Other");
  await until(() => cards(main)[1]?.status === "running");
  const helper = cards(main)[1].helperChatId!;
  stopTurn(helper);
  deleteConversation(helper);
  await until(() => cards(main)[1].status === "cancelled");
  expect(cards(main)[1]).toMatchObject({ helperChatId: null, error: expect.stringContaining("deleted") });
  await quiet(p);
});

test("other chats of a project stay what they were, and an unused main chat is not given away as a new one", async () => {
  const { p, main } = project(), other = newProjectChat(p.id, "claude-haiku-5-5");
  expect(other).not.toBe(main);
  expect(mainChat(p.id, "x")).toBe(main);
  claude.play = async function* ({ options }) { yield init; expect(roleHere(options)).toBeUndefined(); yield says("Hi"); yield result(); };
  startTurn(other, "Hello");
  await over(other);
  expect(claude.asked[0]).toBe("Hello"); // no memory page, no brief
  expect(claude.options[0].persistSession).toBe(true);
});

test("the memory page: The plan.md is the plan and is never copied, long pages are cut for Claude and not on the page, and nobody overwrites the other", async () => {
  const { p } = project(), now = () => getProject(p.id)!;
  changeMemory(p.id, () => ({ plan: "Mine" }));
  expect(readMemory(now())).toMatchObject({ plan: "Mine", planIsFile: false });
  symlinkSync("/etc/hosts", join(p.folder, PLAN_FILE));
  expect(readMemory(now()).planIsFile).toBe(false); // a link can lead anywhere
  rmSync(join(p.folder, PLAN_FILE));
  mkdirSync(join(p.folder, PLAN_FILE));
  expect(readMemory(now()).planIsFile).toBe(false);
  rmSync(join(p.folder, PLAN_FILE), { recursive: true });
  writeFileSync(join(p.folder, PLAN_FILE), "# From the file");
  expect(readMemory(now())).toMatchObject({ plan: "# From the file", planIsFile: true });
  expect(now().memoryJson).not.toContain("From the file");
  expect(await saveMemory(p.id, [{ part: "plan", was: "# From the file", now: "x" }])).toBe(false);

  expect(await saveMemory(p.id, [{ part: "goal", was: "", now: "Plants" }])).toBe(true);
  addLine(p.id, "decisions", "Green");
  expect(await saveMemory(p.id, [{ part: "goal", was: "Plants", now: "Trees" }, { part: "decisions", was: "", now: "Blue" }])).toBe(false);
  expect(readMemory(now())).toMatchObject({ goal: "Plants", decisions: expect.stringContaining("Green") });
  for (let i = 0; i < 300; i++) addLine(p.id, "done", `Job ${i} ${"x".repeat(50)}`);
  expect(memoryForClaude(now()).done).toMatch(/^\(Older work is left out here[^]*Job 299/);
  expect(memoryForClaude(now()).done.length).toBeLessThan(10_200);
  expect(readMemory(now()).done).toContain("Job 0 ");
});

test("the Usage page counts a helper as answers of Claude, not as a handoff", async () => {
  const { p, main } = project(), before = usageSince(0).answers;
  claude.play = plays(reports());
  startTurn(main, "hand over Form");
  await until(() => cards(main)[0]?.status === "done");
  await quiet(p);
  expect(usageSince(0).answers).toBe(before + 2);
  expect(usageSince(0).handoffs.map((h) => h.provider)).not.toContain("helper");
  expect(usageHistory(0, Date.now() + 1).work.map((w) => w.key)).not.toContain("helper");
});
