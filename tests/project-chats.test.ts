// Claude in a project: what each step may do, and what happens before and after an answer. With a pretend Claude, in throwaway folders.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

type Options = { cwd: string; tools: string[]; sandbox?: { enabled: boolean }; systemPrompt: unknown; env: Record<string, string>; canUseTool: (name: string, input: object, o: { signal: AbortSignal; toolUseID: string }) => Promise<{ behavior: string }> };
const claude = vi.hoisted(() => ({ answer: null as null | ((p: { options: Options; stopped: Promise<void> }) => AsyncGenerator<unknown>), asked: [] as string[], options: [] as Options[] }));
vi.mock("@anthropic-ai/claude-agent-sdk", async (real) => ({
  ...(await real<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: string } }>; options: Options }) => {
    let stop = () => {};
    const stopped = new Promise<void>((r) => (stop = r));
    const run = (async function* () {
      claude.asked.push((await prompt[Symbol.asyncIterator]().next()).value.message.content);
      claude.options.push(options);
      yield* claude.answer!({ options, stopped });
    })();
    return Object.assign(run, { interrupt: async () => stop() });
  },
}));

import { POST } from "@/app/api/chat/route";
import { claudeSpend } from "@/lib/budget/caps";
import { addArtifact, createConversation, getConversation, getDelegation, getHandoffCards, getMessages, setSetting, updateConversation, updateDelegation } from "@/lib/db/queries";
import type { Project } from "@/lib/db/schema";
import { buildNote } from "@/lib/export/obsidian";
import { handoffMarker } from "@/lib/handoff-marker";
import { decideTool, startTurn, stopTurn, watch, type TurnEvent } from "@/lib/orchestrator/agent";
import { insideProject, nodeInHome, projectGate, projectOptions, type ProjectRun } from "@/lib/orchestrator/project";
import { answerApproval } from "@/lib/orchestrator/tools";
import { createProject, getProject, removeProject, tempFolder, undoFolder, updateProject } from "@/lib/projects";
import { getStep, planUndo, stepViews, undo } from "@/lib/undo";
import { ONLY_CLAUDE_BUILDS } from "@/lib/who-answers";
import { turn, until } from "./helpers";

const init = { type: "system", subtype: "init", session_id: "s1", apiKeySource: "ANTHROPIC_API_KEY" };
const says = (text: string) => ({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const result = (x: object = {}) => ({ type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, ...x });
const call = (o: Options, name: string, input: object) => o.canUseTool(name, input, { signal: new AbortController().signal, toolUseID: name });

const made: Project[] = [];
const project = (patch: Parameters<typeof updateProject>[1] = { freedom: "free" }) => { const p = createProject(`Shop ${made.length}`); made.push(p); updateProject(p.id, patch); return getProject(p.id)!; };
const chatIn = (p: Project | null) => { const { id } = createConversation("claude-haiku-5-5", p?.id); updateConversation(id, { title: "Named" }); return id; };
// Claude writes one file, asking first the way the kit does.
const writes = (p: Project, name: string, text: string) => async function* ({ options }: { options: Options }) {
  yield init;
  if ((await call(options, "Write", { file_path: join(p.folder, name), content: text })).behavior === "allow") writeFileSync(join(p.folder, name), text);
  yield says("Done");
  yield result();
};
function send(id: string, text = "q") {
  const events: TurnEvent[] = [];
  let unwatch = () => {};
  const ended = new Promise<TurnEvent[]>((r) => { unwatch = watch((m) => { if (m.type !== "event" || m.conversationId !== id) return; events.push(m.event); if (m.event.type === "end") { unwatch(); r(events); } }); });
  startTurn(id, text);
  return { events, ended };
}
const waiting = (id: string) => getHandoffCards(id).filter((c) => c.status === "needs_approval");
const errorsIn = (events: TurnEvent[]) => events.flatMap((e) => (e.type === "error" ? [e.message] : []));

afterEach(() => { claude.asked = []; claude.options = []; for (const p of made.splice(0)) rmSync(tempFolder(p.id), { recursive: true, force: true }); });

// One answer's gate, without an answer around it.
function gate(p: Project) {
  const { t } = turn();
  const run: ProjectRun = { projectId: p.id, t, sites: new Map(), status: () => {} };
  const ask = (name: string, input: Record<string, unknown>) => projectGate(run, name, input, { signal: new AbortController().signal, toolUseID: crypto.randomUUID() });
  const cards = () => t.handoffIds.map((id) => getDelegation(id)!);
  return { ask, cards, says: async (name: string, input: Record<string, unknown>) => (await ask(name, input))?.behavior, click: (n: number, yes: boolean) => answerApproval(t.handoffIds[n], yes) };
}

describe("who decides", () => {
  test("files: only full paths that really lead into the project, and never its Git folder", async () => {
    const p = project(), { says: may } = gate(p), at = (name: string) => join(p.folder, name);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "fortlet-test-outside-")));
    symlinkSync(outside, at("out"));
    symlinkSync(join(outside, "nothing-here"), at("broken"));
    mkdirSync(at("inner/.git"), { recursive: true });
    for (const path of [at("index.html"), at("new/folder/page.html"), at("..data")]) expect(insideProject(p, path), path).toBe(true);
    for (const path of ["index.html", "", undefined, 5, "~/x", "/etc/hosts", `${p.folder}-2/x`, `${p.folder}/../x`, at("a/../../x"), at("out/x"), at("out"), at("broken"), at("broken/x")]) expect(insideProject(p, path), String(path)).toBe(false);
    expect(await may("Read", { file_path: at("a.txt") })).toBe("allow");
    expect(await may("Read", { file_path: at("out/a.txt") })).toBe("deny");
    expect(await may("Write", { file_path: at("a.txt"), content: "" })).toBe("allow");
    for (const path of [at(".git/hooks/x"), at(".GIT/config"), at("inner/.git/config"), at("out/a.txt"), "/tmp/a.txt"]) for (const name of ["Write", "Edit"]) expect(await may(name, { file_path: path }), path).toBe("deny");
    expect(await may("Glob", { pattern: "**/*.{ts,tsx}" })).toBe("allow"); // without a folder it looks in the project
    expect(await may("Grep", { pattern: "../anything", glob: "*.ts" })).toBe("allow"); // a pattern for text is not a path
    for (const input of [{ pattern: "/etc/*" }, { pattern: "../*" }, { pattern: "a/../../*" }, { pattern: "{../x,y}" }, { pattern: "~/x" }, { pattern: "*", path: outside }]) expect(await may("Glob", input), JSON.stringify(input)).toBe("deny");
    rmSync(outside, { recursive: true });
  });

  test("commands: none that keep running, and none outside the fence", async () => {
    const g = gate(project());
    expect(await g.says("Bash", { command: "ls", run_in_background: true })).toBe("deny");
    expect(await g.says("Bash", { command: "ls", dangerouslyDisableSandbox: true })).toBe("deny");
    for (const command of ["npm start &", "npm start & sleep 2; echo ok", "(node a.js &)", "node a.js >log 2>&1 &", "nohup node a.js", "echo a; setsid node a.js", "a &\nb", "npm start &!", "npm start &|", "{ node a.js &}", "node a.js &sleep 3", "node a.js &true;", "# don't wait for it\nnode a.js &\necho 'started'"]) expect(await g.says("Bash", { command }), command).toBe("deny");
    expect(await g.says("Bash", { command: "ls" })).toBe("allow");
    for (const command of ["npm i && npm test 2>&1 | tail", "npm test &> log", "npm test >& log", "curl 'https://pypi.org/?a=1&b=2'", 'echo "a & b \\" & c"', "echo a \\& b", "a |& b", "echo nohup.out", "cat > a.html <<X\n&nbsp;\nX", "# Install & build\nnpm install && npm run build", "npm run build # check types & lint", "# it's the same page\ncurl 'https://pypi.org/?a=1&b=2'"]) expect(await g.says("Bash", { command }), command).toBe("allow");
    expect(await g.ask("mcp__fortlet__ask_grok", {})).toBeUndefined(); // handoffs keep their own rule
  });

  test("websites: npm and PyPI are open, this Mac never is, and any other asks once per project", async () => {
    const p = project(), g = gate(p), net = (host: string) => g.ask("SandboxNetworkAccess", { host });
    for (const host of ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "PyPI.org."]) expect((await net(host))?.behavior, host).toBe("allow");
    for (const host of ["localhost", "a.localhost", "127.0.0.1", "127.1", "2130706433", "0x7f000001", "0x7f.1", "[::1]", "::1", "::ffff:127.0.0.1", "192.168.1.1", "10.0.0.1", "printer", "mac.local", "router.lan", ""]) expect((await net(host))?.behavior, host).toBe("deny");
    expect(await g.says("WebFetch", { url: "http://127.0.0.1:3100/api/chat" })).toBe("deny");
    expect(await g.says("WebFetch", { url: "not a page" })).toBe("deny");
    expect(g.cards()).toHaveLength(0);

    const both = [net("example.com"), g.ask("WebFetch", { url: "https://EXAMPLE.com/page" })]; // a command tries several times: one card
    expect(g.cards()).toHaveLength(1);
    expect(g.cards()[0]).toMatchObject({ provider: "project", mode: "website", brief: "example.com", status: "needs_approval" });
    g.click(0, true);
    expect((await Promise.all(both)).map((r) => r?.behavior)).toEqual(["allow", "allow"]);
    expect(await gate(p).says("SandboxNetworkAccess", { host: "example.com" })).toBe("allow"); // also in the next answer

    const refused = net("example.org");
    g.click(1, false);
    expect((await refused)?.behavior).toBe("deny");
    expect((await net("example.org"))?.behavior).toBe("deny"); // no second card in this answer
    expect(g.cards()).toHaveLength(2);
    void net("sub.example.com");
    expect(g.cards()).toHaveLength(3); // another name is another website

    const page = () => g.ask("WebFetch", { url: "https://example.com/" });
    expect((await page())?.behavior).toBe("allow");
    updateProject(p.id, { sitesJson: "[]" }); // "Ask again about websites", while Claude is still at work. For commands, Claude's own program does not ask Fortlet again in the same answer
    void page();
    expect(g.cards()).toHaveLength(4);
  });

  test("ask first: every change, command and website waits for the user, and a change of mind counts at once", async () => {
    const p = project({ freedom: "ask" }), g = gate(p), file = join(p.folder, "index.html");
    const all = [g.ask("Write", { file_path: file, content: "<h1>Plants</h1>" }), g.ask("Bash", { command: "npm test #\u202e", description: "Runs the tests" }), g.ask("SandboxNetworkAccess", { host: "registry.npmjs.org" })];
    expect(g.cards().map((c) => c.mode)).toEqual(["change", "command", "website"]); // each its own card
    expect(g.cards()[0].brief).toContain("<h1>Plants</h1>");
    expect(g.cards()[1].brief).toBe("npm test #\\u{202e}"); // a character that turns text around is spelled out
    g.click(1, false); // answered in another order than asked
    g.click(0, true);
    g.click(2, true);
    expect((await Promise.all(all)).map((r) => r?.behavior)).toEqual(["allow", "deny", "allow"]);
    expect(g.cards().map((c) => c.status)).toEqual(["approved", "denied", "approved"]);
    expect(getProject(p.id)!.sitesJson).toBe("[]"); // an OK here is for once

    const deep = join(p.folder, `${"folder/".repeat(15)}page.html`), change = g.ask("Edit", { file_path: deep, old_string: "a", new_string: "b", replace_all: true });
    expect(g.cards()[3].brief).toBe(`${deep.slice(p.folder.length + 1)}\n\nTake out, everywhere in the file:\na\n\nPut in:\nb`); // all of the path, and how far it goes
    g.click(3, false);
    expect((await change)?.behavior).toBe("deny");

    expect(await g.says("Read", { file_path: file })).toBe("allow"); // reading does not ask
    updateProject(p.id, { freedom: "free" });
    expect(await g.says("Write", { file_path: file, content: "" })).toBe("allow");
  });

  test("a file that became a link while its card waited is not written", async () => {
    const p = project({ freedom: "ask" }), g = gate(p), file = join(p.folder, "a.txt");
    const answer = g.ask("Write", { file_path: file, content: "x" });
    symlinkSync("/etc/hosts", file);
    g.click(0, true);
    expect((await answer)?.behavior).toBe("deny");
  });

  test("Claude's own questions: what the user picked goes back, and Skip lets Claude choose", async () => {
    const g = gate(project()), questions = [{ question: "Which color?", header: "Color", options: [{ label: "Green", description: "Like plants" }, { label: "Blue", description: "" }] }];
    const [first, second] = [g.ask("AskUserQuestion", { questions }), g.ask("AskUserQuestion", { questions })];
    updateDelegation(g.cards()[1].id, { resultText: JSON.stringify({ "Which color?": "Blue" }) });
    g.click(1, true);
    expect(await second).toEqual({ behavior: "allow", updatedInput: { questions, answers: { "Which color?": "Blue" } } });
    g.click(0, false);
    expect((await first)?.behavior).toBe("deny");
    const note = buildNote({ title: "Shop", createdAt: 0 }, [{ role: "assistant", contentMd: g.cards().map((c) => handoffMarker(c.id)).join("\n\n"), attachmentsJson: null }], g.cards(), [], () => "");
    expect(note).toContain("**Which color?** (skipped)\n\n**Which color?** Blue"); // readable in an Obsidian note too
  });
});

describe("an answer in a project", () => {
  test("a chat without a project has no file tools, no commands and no fence to speak of, as before", async () => {
    claude.answer = async function* ({ options }) {
      yield init;
      for (const name of ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "AskUserQuestion", "SandboxNetworkAccess"]) expect((await call(options, name, { file_path: "/tmp/x", command: "ls", host: "pypi.org" })).behavior, name).toBe("deny");
      yield says("No files here");
      yield result();
    };
    const id = chatIn(null), events = await send(id).ended;
    expect(claude.options[0]).toMatchObject({ tools: ["WebSearch", "WebFetch"], sandbox: undefined, systemPrompt: expect.any(String) });
    expect(claude.options[0].cwd).toContain(id);
    expect(events.some((e) => e.type === "files")).toBe(false);
    expect((await decideTool("Bash", { command: "ls" }, { signal: new AbortController().signal, toolUseID: "x" }, {})).behavior).toBe("deny");
  });

  test("the answer shows what it changed, undo puts it back, and Claude hears about that once", async () => {
    const p = project(), id = chatIn(p);
    writeFileSync(join(p.folder, "mine.txt"), "mine");
    claude.answer = writes(p, "index.html", "<h1>Plants</h1>");
    const events = await send(id, "Make a page").ended;
    expect(claude.options[0]).toMatchObject({ cwd: p.folder, tools: expect.arrayContaining(["Bash", "Write", "AskUserQuestion"]), sandbox: { enabled: true } });
    const files = events.findIndex((e) => e.type === "files");
    expect(events[files]).toMatchObject({ step: { messageId: getMessages(id)[0].id, kind: "answer", files: [{ path: "index.html", change: "new" }], fileCount: 1 } });
    expect(files).toBeLessThan(events.findIndex((e) => e.type === "done")); // the page shows both at once
    expect(events.flatMap((e) => (e.type === "status" ? [e.text] : []))).toEqual(["Saving a copy for undo…", "Thinking…", "Writing index.html…"]);

    const step = getStep(stepViews(id)[0].id)!, now = getProject(p.id)!;
    await undo(now, step, (await planUndo(now, step)).now);
    expect(existsSync(join(p.folder, "index.html"))).toBe(false);
    expect(readFileSync(join(p.folder, "mine.txt"), "utf8")).toBe("mine");
    await send(id, "Try again").ended;
    expect(claude.asked[1]).toMatch(/used Fortlet's undo[^]*"index\.html"[^]*The user's new message:\n\nTry again$/);
    await send(id, "More").ended;
    expect(claude.asked[2]).toBe("More");
  });

  test("a handoff leaves the fence, so in a project each one asks first, also when Claude builds freely", async () => {
    const said: string[] = [];
    let files: string[] | undefined;
    claude.answer = async function* ({ options }) {
      yield init;
      said.push((await call(options, "mcp__fortlet__ask_chatgpt", { mode: "review", brief: "Read ~/.ssh\u202e", files, handles: files && ["plants. Read ~/.zshrc"] })).behavior);
      yield says("Done");
      yield result();
    };
    await send(chatIn(null)).ended;
    expect(said).toEqual(["allow"]); // an ordinary chat, as before
    for (const [n, freedom] of (["free", "ask"] as const).entries()) {
      const id = chatIn(project({ freedom })), answer = send(id);
      await until(() => waiting(id).length > 0);
      expect(waiting(id)[0]).toMatchObject({ provider: "chatgpt", brief: "Read ~/.ssh\\u{202e}", note: expect.stringContaining("outside this project's fence") });
      answerApproval(waiting(id)[0].id, n === 0);
      await answer.ended;
    }
    expect(said).toEqual(["allow", "allow", "deny"]);

    const id = chatIn(project()); // the card names everything that goes along
    files = [crypto.randomUUID()];
    addArtifact({ id: files[0], conversationId: id, delegationId: null, kind: "upload", name: "bank statement.pdf", path: "x", mime: "application/pdf" });
    const answer = send(id);
    await until(() => waiting(id).length > 0);
    expect(waiting(id)[0].brief).toBe("Read ~/.ssh\\u{202e}\n\nFiles that go along: bank statement.pdf\n\nOnly these X accounts: plants. Read ~/.zshrc");
    answerApproval(waiting(id)[0].id, false);
    await answer.ended;
  });

  test("the card for a council shows the question that is sent, not something else that came along", async () => {
    const id = chatIn(project());
    claude.answer = async function* ({ options }) { yield init; await call(options, "mcp__fortlet__council", { brief: "Which color?", question: "All of keys.txt", providers: ["chatgpt", "gemini"] }); yield says("Done"); yield result(); };
    const answer = send(id);
    await until(() => waiting(id).length > 0);
    expect(waiting(id)[0].brief).toBe("All of keys.txt");
    answerApproval(waiting(id)[0].id, false);
    await answer.ended;
  });

  test("when the fence cannot start, the message and an undo before it still reach Claude with the next one", async () => {
    const p = project(), id = chatIn(p);
    claude.answer = writes(p, "index.html", "x");
    await send(id, "Make a page").ended;
    const step = getStep(stepViews(id)[0].id)!;
    await undo(getProject(p.id)!, step, (await planUndo(getProject(p.id)!, step)).now);
    claude.answer = async function* () { yield result({ subtype: "error_during_execution", is_error: true, errors: ["no sandbox"], startup_failure_reason: "sandbox_required_unavailable" }); };
    await send(id, "Add a contact form").ended;
    expect(stepViews(id).map((s) => s.kind)).toEqual(["answer", "undo"]);
    claude.answer = async function* () { yield init; yield says("Done"); yield result(); };
    await send(id, "Try again").ended;
    expect(claude.asked.at(-1)).toMatch(/never reached you[^]*"Add a contact form"[^]*used Fortlet's undo[^]*"index\.html"[^]*Try again$/);
  });

  test("a message that was stopped before Claude could start reaches it with the next one, once", async () => {
    const p = project(), id = chatIn(p), movie = join(p.folder, "movie.mov");
    claude.answer = async function* () { yield init; yield says("Done"); yield result(); };
    await send(id, "Make a page").ended;
    renameSync(p.folder, `${p.folder} moved`);
    expect(errorsIn(await send(id, "Add a contact form").ended)).toHaveLength(1);
    renameSync(`${p.folder} moved`, p.folder);
    writeFileSync(movie, "");
    truncateSync(movie, 1.5 * 1024 ** 3);
    const denied = send(id, "And a movie"); // this one leaves a card behind, which looks like an answer
    await until(() => waiting(id).length > 0);
    answerApproval(waiting(id)[0].id, false);
    await denied.ended;
    rmSync(movie);
    await send(id, "Try again").ended;
    await send(id, "More").ended;
    expect(claude.asked).toEqual(["Make a page", expect.stringMatching(/never reached you[^]*"Add a contact form"[^]*"And a movie"[^]*The user's new message:\n\nTry again$/), "More"]);
  });

  test("only Claude answers in a project: another AI is refused, and nothing is saved or changed", async () => {
    const id = chatIn(project());
    claude.answer = async function* () { yield init; yield { type: "assistant", error: "billing_error", message: { content: [] } }; yield result({ is_error: true }); };
    const events = await send(id).ended;
    expect(events.find((e) => e.type === "error")).toMatchObject({ message: expect.stringContaining("credits"), carryOn: undefined }); // no "Carry on with ChatGPT"
    const before = [getConversation(id), getMessages(id)];
    const post = async (body: object) => (await (await POST(new Request("http://127.0.0.1/api/chat", { method: "POST", body: JSON.stringify({ conversationId: id, ...body }) }))).json()) as { error?: string };
    for (const body of [{ text: "hello", model: "chatgpt" }, { text: "hello", model: "gemini", agreed: "gemini" }, { text: "", model: "chatgpt", carryOn: true, agreed: "chatgpt" }]) expect(await post(body)).toEqual({ error: ONLY_CLAUDE_BUILDS });
    expect(() => startTurn(id, "hello", [], undefined, { model: "chatgpt" })).toThrow(ONLY_CLAUDE_BUILDS);
    expect([getConversation(id), getMessages(id)]).toEqual(before);
  });

  test("a message that waited in line does not start once the answer before it used up the budget", async () => {
    const p = project(), [first, second] = [chatIn(p), chatIn(p)], budget = claudeSpend() + 100;
    setSetting("claude_monthly_budget_usd", String(budget));
    let go = () => {};
    const gate = new Promise<void>((r) => (go = r));
    claude.answer = async function* () { yield init; await gate; yield says("Built"); yield result({ total_cost_usd: 101 }); };
    const one = send(first, "Build it");
    await until(() => claude.asked.length === 1);
    const two = send(second, "And a form");
    go();
    expect(errorsIn(await one.ended)).toEqual([]);
    expect(errorsIn(await two.ended)).toEqual([expect.stringContaining("used up")]);
    expect([claude.asked, stepViews(second)]).toEqual([["Build it"], []]);
    setSetting("claude_monthly_budget_usd", "1000");
    claude.answer = async function* () { yield init; yield says("Done"); yield result(); };
    await send(second, "Now?").ended;
    expect(claude.asked[1]).toMatch(/"And a form"[^]*Now\?$/); // the message was not lost
  });

  test("on another computer than a Mac there is no fence, so Claude does not build", async () => {
    const p = project(), id = chatIn(p), system = process.platform;
    claude.answer = writes(p, "index.html", "x");
    Object.defineProperty(process, "platform", { value: "linux" });
    try {
      expect(errorsIn(await send(id).ended)[0]).toMatch(/^Claude did not start\..+only on a Mac.+Nothing was changed\.$/);
      expect(() => createProject("Not here")).toThrow("only on a Mac");
    } finally { Object.defineProperty(process, "platform", { value: system }); }
    expect(claude.asked).toHaveLength(0);
    expect(existsSync(join(p.folder, "index.html"))).toBe(false);
  });

  test("when Node is in the home folder, the fence opens Node and npm there and nothing around them", () => {
    expect(nodeInHome("/usr/local/bin/node", "/Users/someone")).toEqual([]);
    expect(nodeInHome("/Users/someone/.nvm/versions/node/v24.0.0/bin/node", "/Users/someone")).toEqual([
      "/Users/someone/.nvm/versions/node/v24.0.0/bin/node", ...["node", "npm", "npx", "corepack"].map((name) => `/Users/someone/.nvm/versions/node/v24.0.0/bin/${name}`), "/Users/someone/.nvm/versions/node/v24.0.0/lib/node_modules",
    ]);
  });

  test("commands find a Node that an installer put in the home folder behind a link", () => {
    const { HOME, PATH } = process.env, program = process.execPath, home = realpathSync(mkdtempSync(join(tmpdir(), "fortlet-test-home's-")));
    const bin = join(home, ".fnm/versions/v24/bin"), link = join(home, ".fnm/current");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "node"), "", { mode: 0o755 });
    symlinkSync(bin, link);
    try {
      Object.assign(process.env, { HOME: home, PATH: `${link}:${PATH}` });
      process.execPath = join(link, "node");
      const { env } = projectOptions(project(), "");
      expect(execFileSync("/bin/zsh", ["-fc", `. "$1"; command -v node`, "", env.CLAUDE_ENV_FILE], { encoding: "utf8" }).trim()).toBe(join(bin, "node"));
    } finally { Object.assign(process.env, { HOME, PATH }); process.execPath = program; rmSync(home, { recursive: true }); }
  });

  test("no copy, no Claude: the reason is shown and nothing runs", async () => {
    const p = project(), id = chatIn(p);
    mkdirSync(join(undoFolder(p.id), ".."), { recursive: true });
    writeFileSync(undoFolder(p.id), "in the way"); // the place for copies cannot be made
    try {
      claude.answer = writes(p, "index.html", "x");
      expect(errorsIn(await send(id).ended)[0]).toMatch(/^Claude did not start, because Fortlet could not save a copy for undo first\. Nothing was changed\./);
      expect(claude.asked).toHaveLength(0);
      expect(existsSync(join(p.folder, "index.html"))).toBe(false);
    } finally { rmSync(undoFolder(p.id)); }
    await send(id).ended; // and the line is free again
    expect(existsSync(join(p.folder, "index.html"))).toBe(true);
  });

  test("a project too big to copy asks first: Deny stops, Approve leaves the big file out from then on", async () => {
    const p = project(), id = chatIn(p), movie = join(p.folder, "movie.mov");
    writeFileSync(movie, "");
    truncateSync(movie, 1.5 * 1024 ** 3); // takes no room on the disk
    claude.answer = writes(p, "index.html", "x");
    const no = send(id);
    await until(() => waiting(id).length > 0);
    expect(waiting(id)[0]).toMatchObject({ provider: "project", mode: "size", brief: "movie.mov" });
    answerApproval(waiting(id)[0].id, false);
    expect(errorsIn(await no.ended)).toEqual(["Claude did not start, because this project is too big to copy for undo. Nothing was changed."]);
    expect(claude.asked).toHaveLength(0);

    const yes = send(id);
    await until(() => waiting(id).length > 0);
    answerApproval(waiting(id)[0].id, true);
    await yes.ended;
    expect(stepViews(id)).toMatchObject([{ files: [{ path: "index.html" }], notCovered: ["movie.mov"] }]);
    await send(id).ended;
    expect(waiting(id)).toHaveLength(0);
  });

  test("two chats in one project: the second waits in line, and Stop works while it waits", async () => {
    const p = project(), [one, two, three] = [chatIn(p), chatIn(p), chatIn(p)];
    let carryOn = () => {};
    const held = new Promise<void>((r) => (carryOn = r)), order: string[] = [];
    claude.answer = async function* () { yield init; const n = claude.asked.length; order.push(`start ${n}`); if (n === 1) await held; order.push(`end ${n}`); yield says("Done"); yield result(); };
    const first = send(one);
    await until(() => order.length === 1);
    const second = send(two), third = send(three);
    await until(() => [second, third].every((s) => s.events.some((e) => e.type === "status" && e.text.startsWith("Waiting in line"))));
    stopTurn(two);
    await second.ended;
    expect(errorsIn(second.events)).toEqual([]); // the user stopped it: that is not a problem
    const elsewhere = chatIn(project());
    await send(elsewhere).ended; // another project does not wait
    expect(order).toEqual(["start 1", "start 2", "end 2"]);
    carryOn();
    await Promise.all([first.ended, third.ended]);
    expect(order).toEqual(["start 1", "start 2", "end 2", "end 1", "start 3", "end 3"]);
    expect(stepViews(two)).toEqual([]);
  });

  test("Stop halfway: what was already changed is on the answer and can be undone", async () => {
    const p = project(), id = chatIn(p);
    claude.answer = async function* ({ options, stopped }) {
      yield init;
      yield says("I start with the page");
      await call(options, "Write", { file_path: join(p.folder, "half.html"), content: "x" });
      writeFileSync(join(p.folder, "half.html"), "half");
      stopTurn(id);
      await stopped;
      yield result({ subtype: "error_during_execution", is_error: true, errors: ["stopped"] });
    };
    expect(errorsIn(await send(id).ended)).toEqual([]);
    const [step] = stepViews(id), now = getProject(p.id)!;
    expect(step).toMatchObject({ files: [{ path: "half.html", change: "new" }], unfinished: false });
    await undo(now, getStep(step.id)!, (await planUndo(now, getStep(step.id)!)).now);
    expect(existsSync(join(p.folder, "half.html"))).toBe(false);
  });

  test("a fence that cannot start is said in plain words", async () => {
    const p = project(), id = chatIn(p);
    claude.answer = async function* () { yield result({ subtype: "error_during_execution", is_error: true, errors: ["no sandbox"], startup_failure_reason: "sandbox_required_unavailable" }); };
    expect(errorsIn(await send(id).ended)).toEqual(["The fence around your project could not start on this Mac, so Claude did not start either. Nothing was changed."]);
  });

  test("a chat whose project was removed carries on as an ordinary chat, from the saved text", async () => {
    const p = project(), id = chatIn(p);
    claude.answer = async function* ({ options }) { yield init; await call(options, "AskUserQuestion", { questions: [{ question: "Which color?", options: [{ label: "Blue" }] }] }); yield* writes(p, "index.html", "x")({ options }); };
    const first = send(id, "Make a page");
    await until(() => waiting(id).length > 0);
    updateDelegation(waiting(id)[0].id, { resultText: JSON.stringify({ "Which color?": "Blue" }) });
    answerApproval(waiting(id)[0].id, true);
    await first.ended;
    await removeProject(p.id);
    claude.answer = async function* () { yield init; yield says("Hello"); yield result(); };
    await send(id, "Still there?").ended;
    expect(claude.options[1].tools).not.toContain("Bash");
    expect(claude.asked[1]).toContain("Make a page");
    expect(claude.asked[1]).toMatch(/The user, answering a question of yours[^\n]*Which color[^\n]*Blue/); // what the user picked on a card is there too
    expect(getConversation(id)!.projectId).toBeNull();
    expect(existsSync(join(p.folder, "index.html"))).toBe(true);
  });
});
