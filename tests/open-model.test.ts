// The open model on this Mac, against a pretend Ollama: what is sent, what is refused, and what the user is told.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// config/providers.yaml as an older Fortlet saved it, without touching the real file.
const yaml = vi.hoisted(() => ({ change: null as null | ((text: string) => string) }));
vi.mock("node:fs", async (real) => {
  const fs = await real<typeof import("node:fs")>();
  const readFileSync = (path: string, ...rest: []) => {
    const text = fs.readFileSync(path, ...rest);
    return yaml.change && String(path).endsWith("providers.yaml") ? yaml.change(String(text)) : text;
  };
  return { ...fs, readFileSync, default: { ...fs, readFileSync } };
});
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { GET as listModels } from "@/app/api/open-models/route";
import { saveOpenModel, saveSettings } from "@/app/settings/actions";
import { addArtifact, addDelegation, createConversation, getDelegations, getHandoffCards, getSetting, recentProviderTrouble, setSetting, updateDelegation } from "@/lib/db/queries";
import { buildNote } from "@/lib/export/obsidian";
import { findMentions, mentionInstruction } from "@/lib/mentions";
import { activeOpenModel, buildSystemPrompt, loadProvidersConfig } from "@/lib/orchestrator/prompt";
import { approveHandoff, cancelHandoff } from "@/lib/orchestrator/tools";
import { checkOpenModel } from "@/lib/providers/health"; // only this part: the rest of the full check would ask the real Claude
import { memory } from "@/lib/providers/memory-guard";
import { isCloudName, notRunning } from "@/lib/providers/ollama";
import { askOpen } from "@/lib/providers/open";
import { estimateTokens, withoutThinking } from "@/lib/providers/read-results";
import { forgetProviderStatus, providerStatus } from "@/lib/providers/status";
import { openModel, savedOpenModel } from "@/lib/settings";
import { claudeBlocks } from "@/lib/uploads";
import { play, request, turn, until } from "./helpers";
import { done, lines, MODEL, pretendOllama, thinking, words } from "./pretend-server";

vi.spyOn(memory, "free").mockResolvedValue(60); // so that these tests do not depend on how much memory this Mac has free

let ollama: Awaited<ReturnType<typeof pretendOllama>>;
const NOWHERE = process.env.OLLAMA_URL; // set by tests/setup.ts: an address where nothing answers
const choose = (model = MODEL, place = "mac") => { setSetting("open_place", place); setSetting("open_model_mac", model); forgetProviderStatus(); };
const job = (extra = {}) => request("open", "text_job", extra);
beforeEach(async () => { ollama = await pretendOllama(); process.env.OLLAMA_URL = ollama.url; choose(); });
afterEach(async () => { await ollama.close(); process.env.OLLAMA_URL = NOWHERE; yaml.change = null; setSetting("open_place", "off"); });

describe("asking the model on this Mac", () => {
  test("a good answer, with every guard switched on in what is sent", async () => {
    const req = job();
    const r = await askOpen(req);
    expect(r).toMatchObject({ provider: "open", ok: true, text: "A short answer.", path: "local", model: MODEL });
    const [sent] = ollama.sentTo("/api/chat");
    expect(sent.body).toMatchObject({ model: `${MODEL}:local`, truncate: false, shift: false, think: false, stream: true, options: { num_ctx: 4096 } });
    const limit = (sent.body.options as { num_predict: number }).num_predict;
    expect(limit).toBeGreaterThan(1000);
    expect(limit).toBeLessThan(4096);
    expect(req.progress).toEqual(["Loading the model and reading the text…", "Writing…"]);
  });

  test("thinking stays out of the answer, and only a way of thinking the model knows is asked for", async () => {
    ollama.handlers["/api/show"] = () => ({ thinking: { values: ["low", "high"] } });
    ollama.handlers["/api/chat"] = (_, res) => { lines(res, thinking("Hmm, let me see"), words("<think>more</think>\n\n42"), done()); res.end(); };
    const req = job();
    expect(await askOpen(req)).toMatchObject({ ok: true, text: "42" });
    expect(ollama.sentTo("/api/chat")[0].body.think).toBe("low");
    expect(req.progress).toContain("Thinking…");
    expect(withoutThinking("so it is 4\n</think>\n\n4")).toBe("4"); // some models only write the closing tag
    expect(withoutThinking("Line 2 holds the tag </think> and line 3 is empty.")).toBe("Line 2 holds the tag </think> and line 3 is empty.");
    expect(withoutThinking("Use <think> and </think> tags.")).toBe("Use <think> and </think> tags.");
  });

  test.each([
    ["only thinking until the limit", [thinking("Hmm"), done("length")], "used up its whole answer limit on thinking"],
    ["thinking inside the answer that never ends", [words("<think>Hmm"), done("length")], "used up its whole answer limit on thinking"],
    ["nothing at all", [done()], "gave an empty answer"],
    ["a stream that breaks off", [words("Half an ans")], "stopped before the answer was finished"],
    ["an error halfway", [words("Half"), { error: "model runner crashed at /Users/someone/.ollama/x" }], "could not run"],
  ])("a failure says why: %s", async (_, parts, reason) => {
    ollama.handlers["/api/chat"] = (_b, res) => { lines(res, ...parts); res.end(); };
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: false, text: "", model: MODEL });
    expect(r.error).toContain(reason);
    expect(r.error).not.toContain("/Users/");
  });

  test("a text that holds a closing thinking tag comes back whole", async () => {
    const answer = "Line 1: hello\n</think>\nLine 3: goodbye";
    ollama.handlers["/api/chat"] = (_, res) => { lines(res, words(answer), done()); res.end(); };
    expect((await askOpen(job({ brief: "Tag these lines:\nhello\n</think>\ngoodbye" }))).text).toBe(answer);
    expect((await askOpen(job())).text).toBe("Line 3: goodbye"); // otherwise it is the end of the model's own thinking
  });

  test("only the thinking in front of a lone closing tag goes, also when the answer names the tags", () => {
    expect(withoutThinking("so it is 4</think>\n4")).toBe("4");
    expect(withoutThinking("Hmm, tags.\n</think>\nWrite <think> to open it.")).toBe("Write <think> to open it.");
    expect(withoutThinking("Tags:\n1. closing: </think>\n2. opening: <think>")).toBe("Tags:\n1. closing: </think>\n2. opening: <think>");
    expect(withoutThinking("Use <think> and </think> tags.")).toBe("Use <think> and </think> tags.");
  });

  test("when Node itself gives up after long silence, that is called a time limit", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (String(url).endsWith("/api/chat") ? Promise.reject(new TypeError("terminated", { cause: Object.assign(new Error("silent"), { code: "UND_ERR_BODY_TIMEOUT" }) })) : real(url, init)));
    expect((await askOpen(job())).error).toContain("took too long");
    vi.unstubAllGlobals();
  });

  test("an answer that hits its limit is never passed off as a whole one", async () => {
    ollama.handlers["/api/chat"] = (_, res) => { lines(res, words("First part"), done("length")); res.end(); };
    expect(await askOpen(job())).toMatchObject({ ok: false, text: "First part", error: expect.stringContaining("stops partway") });
  });

  test("text that is too long is not sent at all", async () => {
    const r = await askOpen(job({ brief: "The quick brown fox. ".repeat(2000) }));
    expect(r).toMatchObject({ ok: false, text: "" });
    expect(r.error).toMatch(/^Too long for pretend:8b: .+ Nothing was sent, so it read none of it/);
    expect(ollama.sentTo("/api/chat")).toHaveLength(0);
  });

  // Copied from a real Ollama 0.35.1, except the folder names.
  test.each([
    [400, { error: '{"error":{"code":400,"message":"request (5649 tokens) exceeds the available context size (1024 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":5649,"n_ctx":1024}}' }, /Too long for pretend:8b: it counts 5,649 tokens/],
    [404, { error: "model 'pretend:8b:local' not found" }, /not in Ollama any more/],
    [500, { error: { message: "model requires more system memory (20 GiB) than is available at /Users/someone/.ollama" } }, /not enough free memory/],
    [500, { error: "unable to load model: /Users/someone/.ollama/models/blobs/sha256-1" }, /could not run pretend:8b/],
  ])("Ollama's own error %i becomes a plain message, without folder names or code", async (status, body, plain) => {
    ollama.handlers["/api/chat"] = (_, res) => { res.statusCode = status; return body; };
    const r = await askOpen(job());
    expect(r.error).toMatch(plain);
    expect(r.error).not.toMatch(/Users|[{}]/);
  });

  test("a hang is stopped at the time limit", async () => {
    ollama.handlers["/api/chat"] = () => undefined;
    const r = await askOpen(job({ timeoutMs: 300 }));
    expect(r).toMatchObject({ ok: false, error: `${MODEL} took too long and was stopped.` });
    await until(() => ollama.sentTo("/api/chat")[0].hungUp);
  });

  test("Stop hangs up, which is what makes Ollama itself stop", async () => {
    ollama.handlers["/api/chat"] = (_, res) => { lines(res, words("A very long")); };
    const stop = new AbortController(), req = job({ signal: stop.signal });
    const answer = askOpen(req);
    await until(() => req.progress.includes("Writing…"));
    stop.abort();
    expect(await answer).toMatchObject({ ok: false, error: "Cancelled." });
    await until(() => ollama.sentTo("/api/chat")[0].hungUp);
  });

  test("one job at a time, and a job that waited is not sent when the choice in Settings has changed meanwhile", async () => {
    let finish = () => {};
    ollama.handlers["/api/chat"] = (_, res) => { finish = () => { lines(res, words("First"), done()); res.end(); }; };
    const first = askOpen(job()), second = askOpen(job());
    await until(() => ollama.sentTo("/api/chat").length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(ollama.sentTo("/api/chat")).toHaveLength(1);
    choose("another:latest");
    finish();
    expect(await first).toMatchObject({ ok: true, text: "First", model: MODEL });
    expect(await second).toMatchObject({ ok: false, error: expect.stringContaining("was changed in Settings") });
    expect(ollama.sentTo("/api/chat")).toHaveLength(1);
  });
});

test("a chat whose teammate is busy with another chat says it is waiting in line, and the wait does not use up its time", async () => {
  let finish = () => {};
  ollama.handlers["/api/chat"] = (_, res) => {
    const answer = () => { lines(res, words("Ready"), done()); res.end(); };
    if (ollama.sentTo("/api/chat").length === 1) finish = answer;
    else answer();
  };
  const first = askOpen(job());
  await until(() => ollama.sentTo("/api/chat").length === 1);
  const started = vi.fn(), second = askOpen(job({ timeoutMs: 500, onRunning: started }));
  await new Promise((r) => setTimeout(r, 900)); // longer than the second job may take
  expect(started).not.toHaveBeenCalled(); // until then its card says "Waiting in line"
  finish();
  expect(await first).toMatchObject({ ok: true });
  expect(await second).toMatchObject({ ok: true, text: "Ready" });
  expect(started).toHaveBeenCalled();
});

describe("nothing is sent unless the model is proven to run on this Mac", () => {
  test.each(["innocent-name:latest", "looks-fine:latest", "big:120b-cloud", "Other:CLOUD", "not-installed:cloud"])("%s runs elsewhere", async (name) => {
    choose(name);
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("runs on someone else's computer") });
    expect(ollama.seen.map((s) => s.path).filter((p) => p !== "/api/tags")).toEqual([]);
  });

  test("a model that turns out to be remote, or that Ollama will not promise to keep here, is refused at the last check", async () => {
    ollama.handlers["/api/show"] = () => ({ remote_host: "https://ollama.com" });
    expect((await askOpen(job())).error).toContain("runs on someone else's computer");
    ollama.handlers["/api/show"] = (_, res) => { res.statusCode = 404; return { error: "not found" }; };
    expect((await askOpen(job())).error).toContain("could not make sure");
    expect(ollama.sentTo("/api/show")[0].body).toEqual({ model: `${MODEL}:local` });
    expect(ollama.sentTo("/api/chat")).toHaveLength(0);
  });

  test.each(["http://192.168.1.20:11434", "http://example.com", "https://127.0.0.1:11434", "http://127.0.0.1.example.com", "nonsense"])("an address that is not this Mac is never contacted: %s", async (url) => {
    const asked = vi.fn();
    vi.stubGlobal("fetch", asked);
    process.env.OLLAMA_URL = url;
    const r = await askOpen(job()).finally(() => vi.unstubAllGlobals());
    expect(r.error).toContain("must be an address on this Mac");
    expect(asked).not.toHaveBeenCalled();
  });

  test("the card of a model that runs elsewhere never says it ran on this Mac", async () => {
    choose("innocent-name:latest");
    const { t, call } = turn();
    expect((await call("ask_open", { brief: "x" })).ran_on).toBeUndefined();
    expect(getHandoffCards(t.conversationId)[0]).toMatchObject({ status: "failed", model: "innocent-name:latest", accessPath: null });
  });

  test("a redirect to somewhere else is not followed", async () => {
    ollama.handlers["/api/chat"] = (_, res) => { res.writeHead(307, { location: `${ollama.url}/elsewhere` }); res.end(); };
    expect((await askOpen(job())).ok).toBe(false);
    expect(ollama.sentTo("/elsewhere")).toHaveLength(0);
  });

  test("questions for this Mac skip a company network's proxy", async () => {
    expect(process.env.no_proxy!.split(",")).toEqual(expect.arrayContaining(["127.0.0.1", "localhost", "[::1]"]));
    const before = process.env.no_proxy;
    process.env.no_proxy = "*"; // "never use it" only counts when it stands alone
    vi.resetModules();
    await import("@/lib/providers/ollama");
    expect(process.env.no_proxy).toBe("*");
    process.env.no_proxy = before;
  });

  test("cloud names, in any spelling", () => {
    expect(["a:cloud", "a:CLOUD", "a:120b-cloud", "hf.co/a/b:x-Cloud"].every(isCloudName)).toBe(true);
    expect(["cloud:latest", "my-cloud:8b", "a:cloudy"].some(isCloudName)).toBe(false);
  });
});

describe("when Ollama or the model is missing", () => {
  test("each way to start it fits how it was installed", () => {
    expect(notRunning(null).fix).toContain("https://ollama.com/download");
    expect(notRunning("app").fix).toContain("Open the Ollama app");
    expect(notRunning("command").fix).toContain("ollama serve");
  });

  test("neither counts as signed out or out of quota, so Claude tries again as soon as it is fixed", async () => {
    process.env.OLLAMA_URL = NOWHERE;
    const off = await askOpen(job());
    expect(off.error).toMatch(/^Ollama is not (running|installed)/);
    process.env.OLLAMA_URL = ollama.url;
    choose("gone:latest");
    const gone = await askOpen(job());
    expect(gone.error).toContain("not in Ollama any more");
    choose("Pretend:8B"); // the same model, downloaded again from a link with other capital letters
    expect(await askOpen(job())).toMatchObject({ ok: true });
    for (const r of [off, gone]) expect([r.quotaHit, r.needsLogin]).toEqual([undefined, undefined]);
  });
});

// Claude's side: the tools, the instructions, the cards.
const attach = (conversationId: string, name: string, mime: string, text: string) => {
  const id = crypto.randomUUID(), path = join(process.env.FORTLET_DATA_DIR!, id);
  writeFileSync(path, text);
  addArtifact({ id, conversationId, delegationId: null, kind: "upload", name, path, mime });
  return id;
};

describe("as a member of the team", () => {
  test("switched off, there is no trace of it, and @open says where to pick a model", async () => {
    play("ok");
    setSetting("open_place", "off");
    forgetProviderStatus();
    expect(buildSystemPrompt()).not.toMatch(/open model|ask_open|- open:/i);
    const { tools } = turn();
    expect(Object.keys(tools)).not.toContain("ask_open");
    expect(tools.council.description).not.toContain("open");
    expect((await providerStatus()).map((s) => s.id)).toEqual(["claude", "chatgpt", "gemini", "grok"]);
    expect(JSON.stringify(claudeBlocks([{ id: "1", name: "a.txt", mime: "image/png", path: "", size: 9e9 }]))).not.toContain("ask_open");
    const enabled = Object.keys(loadProvidersConfig().providers).filter((p) => p !== "claude");
    expect(mentionInstruction(findMentions("@all why?"), enabled)).not.toContain("open");
    expect(mentionInstruction(findMentions("@open sort this"), enabled)).toContain("pick one in Settings");
    expect(await askOpen(job())).toMatchObject({ ok: false, error: expect.stringContaining("Pick one in Settings") });
    expect(ollama.seen).toEqual([]);
  });

  test("a place without a model still counts as off", () => {
    choose("");
    expect([openModel(), activeOpenModel()]).toEqual([null, null]);
  });

  test("switched on, Claude knows what it is for, and an older settings file works", async () => {
    yaml.change = (text) => text.slice(0, text.indexOf("  open:"));
    const prompt = buildSystemPrompt();
    expect(prompt).toContain(`${MODEL}, an open-weight AI model that runs on this Mac`);
    expect(prompt).toContain("- open: enabled; strengths: sorting and tagging");
    expect(Object.keys(turn().tools)).toContain("ask_open");
    yaml.change = (text) => text.replace(/(open:.*\n\s+enabled:) true/, "$1 false");
    expect(activeOpenModel()).toBeNull();
    expect((await saveOpenModel("mac", MODEL)).text).toContain("@open stays off");
    const { id } = addDelegation({ id: crypto.randomUUID(), conversationId: createConversation("claude-haiku-5-5").id, provider: "open", mode: "text_job", brief: "x" });
    updateDelegation(id, { status: "failed", quotaHit: true, finishedAt: Date.now() });
    setSetting("open_place", "huggingface");
    setSetting("open_model_huggingface", "acme/river-8b");
    expect(buildSystemPrompt()).not.toMatch(/ask_open|^- open/m); // not even about trouble it had before it was turned off
    updateDelegation(id, { quotaHit: false });
    choose();
    yaml.change = () => "providers: [";
    expect(activeOpenModel()).toBeNull(); // a mistake in the file must not break the pages
  });

  test("mentions: @open is an instruction, @all includes it, and other words that start with open are left alone", () => {
    const enabled = ["chatgpt", "gemini", "grok", "open"];
    expect(mentionInstruction(findMentions("@open tag these"), enabled)).toContain("ask_open this turn (required)");
    expect(mentionInstruction(findMentions("@all why?"), enabled)).toContain("claude, chatgpt, gemini, grok, open");
    expect([...findMentions("ask @openai, @open-webui or me@open.org")]).toEqual([]);
  });

  test("a whole council of five answers, and its members keep their own names", async () => {
    play("ok");
    const { t, call } = turn();
    const { answers } = await call("council", { question: "Why is the sky blue?", providers: ["claude", "chatgpt", "gemini", "grok", "open"] });
    expect(answers.map((a: { provider: string }) => a.provider)).toEqual(["claude", "chatgpt", "gemini", "grok", "open"]);
    expect(answers[4]).toMatchObject({ ok: true, model: MODEL, ran_on: "this Mac", text: "A short answer." });
    expect(getDelegations(t.conversationId)).toHaveLength(5);
  });

  test("it reads attached text by id, and refuses pictures, PDFs and files from other chats", async () => {
    const { t, call } = turn();
    const notes = attach(t.conversationId, "notes.txt", "text/plain", "Otters hold hands."), pdf = attach(t.conversationId, "paper.pdf", "application/pdf", "%PDF-");
    expect(await call("ask_open", { brief: "Sum it up", files: [notes] })).toMatchObject({ ok: true, text: "A short answer." });
    expect(ollama.sentTo("/api/chat")[0].body.messages).toEqual([{ role: "user", content: '<file name="notes.txt">\nOtters hold hands.\n</file>\n\nSum it up' }]);
    expect((await call("ask_open", { brief: "Sum it up", files: [pdf] })).error).toContain('"paper.pdf" is not one');
    expect((await turn().call("ask_open", { brief: "Sum it up", files: [notes] })).error).toContain("not a file in this conversation");
    expect(ollama.sentTo("/api/chat")).toHaveLength(1);
  });

  test("a file that is too long fails as a whole, and Claude hears that none of it was read", async () => {
    const { t, call } = turn();
    const r = await call("ask_open", { brief: "Sum it up", files: [attach(t.conversationId, "book.txt", "text/plain", "All of it matters. ".repeat(3000))] });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("read none of it") });
    expect(r.text).toBeUndefined();
    expect(getHandoffCards(t.conversationId)[0]).toMatchObject({ status: "failed", model: MODEL, accessPath: "local" });
  });

  test("the card and the saved note keep the model that answered and where, also after the choice changes and after Cancel", async () => {
    const { t, call } = turn();
    await call("ask_open", { brief: "Sum it up" });
    ollama.handlers["/api/chat"] = (_, res) => { lines(res, words("Half")); };
    const stopped = call("ask_open", { brief: "Again" });
    await until(() => ollama.sentTo("/api/chat").length === 2);
    cancelHandoff(t.handoffIds[1]);
    await stopped;
    choose("another:latest");
    const cards = getHandoffCards(t.conversationId);
    expect(cards.map((c) => [c.status, c.model, c.accessPath])).toEqual([["done", MODEL, "local"], ["cancelled", MODEL, "local"]]);
    const note = buildNote({ title: "T", createdAt: 0 }, [{ role: "assistant", contentMd: `[[delegation:${cards[0].id}]]`, attachmentsJson: null }], getDelegations(t.conversationId), [], () => "");
    expect(note).toContain(`> [!info]- Open model text job\n> **Model:** ${MODEL}, on this Mac\n>\n> **Brief**`);
    expect(recentProviderTrouble()).toEqual([]);
  });

  test("with \"ask before every handoff\" on, it waits for an OK like the others", async () => {
    setSetting("ask_before_every_handoff", "1");
    const { t } = turn(), stop = new AbortController();
    const asked = approveHandoff(t, "ask_open", { brief: "Sort these" }, { signal: stop.signal, toolUseID: "x" });
    expect(getHandoffCards(t.conversationId)[0]).toMatchObject({ provider: "open", mode: "text_job", status: "needs_approval" });
    stop.abort();
    expect(await asked).toMatchObject({ behavior: "deny" });
    expect(getHandoffCards(t.conversationId)[0].status).toBe("cancelled");
    setSetting("ask_before_every_handoff", "0");
  });
});

describe("Settings and checks", () => {
  const list = async () => (await listModels(new Request("http://fortlet/?place=mac"))).json();
  test("only models that can chat and run here are offered", async () => {
    expect(await list()).toEqual({ models: [{ name: MODEL, note: "5.2 GB" }] });
    ollama.handlers["/api/tags"] = () => ({ models: [{ name: "old:latest", size: 1 }] });
    expect((await list()).error).toContain("too old");
    process.env.OLLAMA_URL = NOWHERE;
    expect((await list()).error).toMatch(/^Ollama is not (running|installed)/);
  });

  test("a new choice is checked, and the saved one survives a list that cannot load and any other save", async () => {
    expect(await saveOpenModel("mac", "innocent-name:latest")).toMatchObject({ ok: false });
    expect(await saveOpenModel("mac", "")).toMatchObject({ ok: false });
    expect(savedOpenModel("mac")).toBe(MODEL);
    process.env.OLLAMA_URL = NOWHERE;
    expect(await saveOpenModel("mac", "new:latest")).toMatchObject({ ok: false });
    expect(await saveOpenModel("mac", MODEL)).toMatchObject({ ok: true });
    const form = new FormData();
    for (const [k, v] of Object.entries({ claude_runs_on: "key", claude_monthly_budget_usd: "5", grok_monthly_cap_usd: "10", billing_cycle_start_day: "1", default_model: "claude-opus-5-6", grok_path: "auto", obsidian_vault_path: getSetting("obsidian_vault_path") ?? "" })) form.set(k, v);
    expect(await saveSettings(null, form)).toMatchObject({ ok: true });
    expect(openModel()).toEqual({ place: "mac", model: MODEL });
    expect(await saveOpenModel("off", "")).toMatchObject({ ok: true });
    expect([openModel(), savedOpenModel("mac")]).toEqual([null, MODEL]);
  });

  test("the dot and the full check only look whether Ollama is there", async () => {
    play("ok");
    const dot = async () => { forgetProviderStatus(); return (await providerStatus()).find((s) => s.id === "open"); };
    expect(await dot()).toMatchObject({ level: "ok" });
    choose("gone:latest");
    expect(await dot()).toMatchObject({ level: "fail", fix: expect.stringContaining("Settings") });
    process.env.OLLAMA_URL = NOWHERE;
    expect(await dot()).toMatchObject({ level: "fail", detail: expect.stringMatching(/^Ollama is not/) });
    expect(await checkOpenModel({ place: "mac", model: MODEL })).toMatchObject([{ status: "warn", detail: expect.stringMatching(/^Ollama is not/) }]);
    process.env.OLLAMA_URL = ollama.url;
    expect(await checkOpenModel({ place: "mac", model: MODEL })).toMatchObject([{ status: "ok", detail: expect.stringContaining("0.35.1") }]);
    expect(await checkOpenModel(null)).toEqual([]);
    expect(ollama.sentTo("/api/chat")).toHaveLength(0);
  });
});

test("the length estimate is never below what a real model with a poor word list counted", () => {
  const hashes = (n: number, as: "hex" | "base64") => Array.from({ length: n }, (_, i) => createHash("sha256").update(String(i)).digest(as)).join("");
  // Real counts from otter-500m-q8 on Ollama 0.35.1 (2026-12-19), without the 48 tokens it adds around every message.
  const real: [string, number][] = [
    [Array.from({ length: 60 }, (_, i) => `${i},2026-12-${10 + (i % 20)},Order ${i * 37},$${(i * 13.37).toFixed(2)},paid`).join("\n"), 1368],
    [hashes(30, "base64"), 1146], [hashes(20, "hex"), 881],
    ["THE USER SHALL NOT BE LIABLE FOR ANY INDIRECT DAMAGES. ".repeat(30), 781],
    ["internationalization antidisestablishmentarianism pneumonoultramicroscopic electroencephalographically ".repeat(15), 333],
    ["        if x:\n                return y\n".repeat(40), 360],
    ["L'été dernier, les élèves ont étudié l'évolution des espèces menacées à côté du château. ".repeat(20), 981],
    ["Река течёт через город и впадает в море, где её ждут корабли. ".repeat(12), 1320],
    ["川は山から海へ流れる水の道です。".repeat(20), 840], ["🦦🌊🐟".repeat(60), 720], ["xqzjvkwpfgh bcdfghjk zxcvbnm qwrtpsdf ".repeat(30), 871],
  ];
  for (const [text, counted] of real) expect(estimateTokens(text), text.slice(0, 20)).toBeGreaterThanOrEqual(counted);
  const plain = "The river runs slowly past the old mill, and the children watch the boats go by. ".repeat(100);
  expect(estimateTokens(plain)).toBeLessThan((plain.split(" ").length * 4) / 1.5); // and not so high that ordinary text is refused
});
