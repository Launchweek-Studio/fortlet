// The open model on Hugging Face's servers, against a pretend one: what is sent, what it costs, and that nothing gets past the cap.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { GET as listModels } from "@/app/api/open-models/route";
import { saveOpenModel } from "@/app/settings/actions";
import { openSpend } from "@/lib/budget/caps";
import { claudeEnv } from "@/lib/claude-key";
import { addDelegation, chatSpend, createConversation, db, getDelegation, getHandoffCards, getSetting, paidSpendSince, recentProviderTrouble, setSetting, updateDelegation, usageSince } from "@/lib/db/queries";
import { delegations } from "@/lib/db/schema";
import { buildNote } from "@/lib/export/obsidian";
import { buildSystemPrompt } from "@/lib/orchestrator/prompt";
import { answerApproval, approveHandoff, cancelHandoff, closeLeftoverCards } from "@/lib/orchestrator/tools";
import { askGrok, xSearchGoesToApi } from "@/lib/providers/grok";
import { checkOpenModel } from "@/lib/providers/health";
import { askOpen } from "@/lib/providers/open";
import { notCharged } from "@/lib/providers/read-results";
import { childEnv } from "@/lib/providers/run-subprocess";
import { forgetProviderStatus, providerStatus } from "@/lib/providers/status";
import { grokCap, openCap, openModel, savedOpenModel } from "@/lib/settings";
import { play, request, turn, until } from "./helpers";
import { ended, events, HOSTED, hostedEntry, MODEL, pretendHuggingFace, said, used } from "./pretend-server";

const ASK = "/v1/chat/completions", TOKEN = "hf_pretend";
let hub: Awaited<ReturnType<typeof pretendHuggingFace>>;
const NOWHERE = process.env.FORTLET_PRETEND_HUGGING_FACE; // set by tests/setup.ts: an address where nothing answers
// A handoff whose costs are saved on its card, the way the app does it.
const job = (extra = {}) => {
  const req = request("open", "text_job", extra);
  req.onCost = (costUsd, costEstimated) => { db.update(delegations).set({ accessPath: "api", costUsd, costEstimated }).run(); };
  return req;
};
const choose = (place: "mac" | "huggingface" | "off", cap = "5") => { setSetting("open_place", place); setSetting("open_model_huggingface", HOSTED); setSetting("open_monthly_cap_usd", cap); forgetProviderStatus(); };
beforeEach(async () => {
  hub = await pretendHuggingFace();
  process.env.FORTLET_PRETEND_HUGGING_FACE = hub.url;
  process.env.HF_TOKEN = TOKEN;
  db.delete(delegations).run();
  choose("huggingface");
});
afterEach(async () => {
  await hub.close();
  process.env.FORTLET_PRETEND_HUGGING_FACE = NOWHERE;
  for (const key of ["HF_TOKEN", "OPENAI_API_KEY", "OPENAI_ADMIN_KEY", "OPENAI_ORG_ID", "OPENAI_CUSTOM_HEADERS", "XAI_API_KEY"]) delete process.env[key];
  choose("off");
  vi.unstubAllGlobals();
});

describe("what is sent", () => {
  test("a good answer: only the user's own Hugging Face token goes out, whatever is set for OpenAI", async () => {
    Object.assign(process.env, { OPENAI_API_KEY: "sk-openai", OPENAI_ADMIN_KEY: "sk-admin", OPENAI_ORG_ID: "org-secret", OPENAI_CUSTOM_HEADERS: "Authorization: Bearer sk-other\nX-Secret: abc" });
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: true, text: "A hosted answer.", path: "api", model: HOSTED, costUsd: 0.0012, costEstimated: false });
    const [sent] = hub.sentTo(ASK);
    expect(sent.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(sent.headers)).not.toMatch(/sk-|org-secret|abc/);
    expect(sent.body).toMatchObject({ model: HOSTED, stream: true, stream_options: { include_usage: true }, reasoning_effort: "none", messages: [{ role: "user", content: "Test brief" }] });
    expect(sent.body.max_tokens).toBeLessThanOrEqual(8192);
    expect(hub.sentTo(`/v1/models/${HOSTED}`)[0].headers.authorization).toBeUndefined(); // looking up the price needs no token
  });

  test("without a token nothing is sent, also when there is an OpenAI key that could go out by mistake", async () => {
    delete process.env.HF_TOKEN;
    process.env.OPENAI_API_KEY = "sk-openai";
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("no Hugging Face token") });
    expect(r.error).toContain("https://huggingface.co/settings/tokens/new?");
    expect(hub.seen).toEqual([]);
  });

  test("text that is too long for the smallest company is not sent", async () => {
    const r = await askOpen(job({ brief: "The quick brown fox. ".repeat(4000) }));
    expect(r.error).toMatch(/^Too long for acme\/river-8b: .+ Nothing was sent, so it read none of it/);
    expect(hub.sentTo(ASK)).toEqual([]);
    expect(openSpend()).toBe(0);
  });

  test("a model that is gone, or Hugging Face that cannot be reached, sends nothing", async () => {
    hub.handlers[`/v1/models/${HOSTED}`] = () => ({ data: { ...hostedEntry, providers: [] } });
    expect((await askOpen(job())).error).toContain("does not offer");
    process.env.FORTLET_PRETEND_HUGGING_FACE = NOWHERE;
    expect((await askOpen(job())).error).toContain("could not reach Hugging Face");
    expect(hub.sentTo(ASK)).toEqual([]);
  });

  test("the token never reaches Claude, the other tools, or a log file", async () => {
    expect(JSON.stringify([childEnv(), claudeEnv("chat")])).not.toContain(TOKEN);
    hub.handlers[ASK] = (_, res) => { res.statusCode = 500; return { error: { message: `bad token ${TOKEN}` } }; };
    const req = job(), r = await askOpen(req);
    const log = readFileSync(join(process.env.FORTLET_DATA_DIR!, "logs", `${req.taskId}.log`), "utf8");
    expect(log).toContain("[token]");
    expect(log + JSON.stringify(r)).not.toContain(TOKEN);
  });
});

describe("what it costs", () => {
  test.each([
    ["the real cost, when it is given", { cost: 0.0012 }, 0.0012, false],
    ["a cost Hugging Face itself calls an estimate", { estimated_cost: 0.002 }, 0.002, true],
    ["none given: from the tokens, at the dearest price of all companies", {}, (1000 * 2 + 500 * 4) / 1e6, true],
    ["a cost of 0 is not believed", { cost: 0 }, 0.004, true],
  ])("%s", async (_, usage, costUsd, costEstimated) => {
    hub.handlers[ASK] = (_b, res) => { events(res, said("Yes"), ended(), used(usage)); res.end(); };
    const req = job();
    expect(await askOpen(req)).toMatchObject({ ok: true, costUsd, costEstimated });
    expect(getDelegation(req.taskId)).toMatchObject({ costUsd, costEstimated });
    expect([openSpend(), chatSpend(req.conversationId)]).toEqual([costUsd, costUsd]);
  });

  test("nothing said about cost or tokens: the high estimate from before the call stays", async () => {
    hub.handlers[ASK] = (_, res) => { events(res, said("Yes"), ended()); res.end(); };
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: true, costEstimated: true });
    expect(r.costUsd).toBeGreaterThan(8192 * 4 / 1e6);
    expect(openSpend()).toBe(r.costUsd);
  });

  // [status, body, expected words, flags, charged]
  test.each([
    [401, { error: "Invalid username or password." }, "did not accept your token", { needsLogin: true }, false],
    [401, "<!doctype html><title>401</title>", "did not accept your token", { needsLogin: true }, false],
    [403, { error: "missing permissions" }, "Make calls to Inference Providers", { needsLogin: true }, false],
    [402, { error: "You have exceeded your credits" }, "no credit left", { quotaHit: true }, false],
    [429, { error: "slow down" }, "refusing more requests", { quotaHit: true }, false],
    [400, { error: { message: "not supported", code: "model_not_supported" } }, "pick another one in Settings", {}, false],
    [500, { error: "/Users/someone/secret broke" }, "had a problem (error 500)", {}, true],
  ])("error %i (%j) is asked once, explained, and only counted when it may have been charged", async (status, body, words, flags, charged) => {
    hub.handlers[ASK] = (_, res) => { res.statusCode = status; if (typeof body === "string") { res.end(body); return; } return body; };
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining(words), ...flags });
    expect([r.needsLogin, r.quotaHit]).toEqual([(flags as { needsLogin?: boolean }).needsLogin, (flags as { quotaHit?: boolean }).quotaHit]);
    expect(r.error).not.toMatch(/Users|doctype/);
    expect(hub.sentTo(ASK)).toHaveLength(1);
    expect(openSpend() > 0).toBe(charged);
  });

  test.each([
    ["only thinking until the limit", [{ choices: [{ delta: { reasoning: "Hmm" } }] }, ended("length"), used()], "whole answer limit on thinking"],
    ["an answer that breaks off", [said("Half an ans")], "stopped before the answer was finished"],
    ["an answer that hits its limit", [said("First part"), ended("length"), used()], "stops partway"],
    ["an error halfway", [said("Half"), { error: { message: "the machine crashed" } }], "broke off"],
    ["an answer the company held back halfway", [said("Points 1 and 2 of 9."), ended("content_filter"), used()], "stopped before it was finished"],
  ])("a failed answer is still paid for: %s", async (_, parts, words) => {
    hub.handlers[ASK] = (_b, res) => { events(res, ...parts); res.end(); };
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining(words), costEstimated: true });
    expect(openSpend()).toBeGreaterThan(0);
  });

  test("a time limit after the first words is called a time limit", async () => {
    hub.handlers[ASK] = (_, res) => { events(res, { ...said("Half an ans"), usage: { prompt_tokens: 5, completion_tokens: 3 } }); };
    const r = await askOpen(job({ timeoutMs: 400 }));
    expect(r.error).toContain("took too long");
    expect(openSpend()).toBeGreaterThan(8192 * 4 / 1e6);
  });

  test.each(["content", "reasoning"])("a company that ignores the answer limit is hung up on, and what it wrote is counted: %s", async (part) => {
    hub.handlers[ASK] = (_, res) => { events(res, { choices: [{ index: 0, delta: { [part]: "word ".repeat(80_000) } }] }); };
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: false, text: "", costEstimated: true, error: expect.stringContaining("far past its answer limit") });
    await until(() => hub.sentTo(ASK)[0].hungUp);
    expect(openSpend()).toBeGreaterThan(80_000 * 4 / 1e6); // at least one token for every word
  });

  test("stopped after it wrote more than it was allowed, a call still counts what was written", async () => {
    hub.handlers[ASK] = (_, res) => { events(res, said("word ".repeat(20_000))); };
    const { t, call } = turn(), answer = call("ask_open", { brief: "Go on" });
    await until(() => hub.sentTo(ASK).length === 1);
    await new Promise((r) => setTimeout(r, 100));
    cancelHandoff(t.handoffIds[0]);
    await answer;
    await until(() => openSpend() > 20_000 * 4 / 1e6);
  });

  test("token counts from an answer that broke off are not taken for the bill", async () => {
    hub.handlers[ASK] = (_, res) => { events(res, { ...said("Half an ans"), usage: { prompt_tokens: 5, completion_tokens: 3 } }); res.end(); };
    expect((await askOpen(job())).ok).toBe(false);
    expect(openSpend()).toBeGreaterThan(8192 * 4 / 1e6);
  });

  test.each(["stop_sequence", "eos", "eos_token", "end_turn", "STOP"])("%s is a normal ending too", async (reason) => {
    hub.handlers[ASK] = (_, res) => { events(res, said("All nine points."), ended(reason), used({ cost: 0.001 })); res.end("data: [DONE]\n\n"); };
    expect(await askOpen(job())).toMatchObject({ ok: true, text: "All nine points." });
  });

  test("when Node itself gives up after long silence, that is called a time limit", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (String(url).endsWith(ASK) ? Promise.reject(new TypeError("fetch failed", { cause: Object.assign(new Error("silent"), { code: "UND_ERR_HEADERS_TIMEOUT" }) })) : real(url, init)));
    expect((await askOpen(job())).error).toContain("took too long");
    expect(openSpend()).toBeGreaterThan(8192 * 4 / 1e6);
  });

  test.each([{ completion_tokens: -5_000_000 }, { prompt_tokens: -1 }, { completion_tokens: undefined }])("odd token counts are not taken for the bill: %j", async (counts) => {
    hub.handlers[ASK] = (_, res) => { events(res, said("Fine."), ended(), used(counts)); res.end("data: [DONE]\n\n"); };
    expect(await askOpen(job())).toMatchObject({ ok: true, costEstimated: true });
    expect(openSpend()).toBeGreaterThan(8192 * 4 / 1e6);
  });

  test("a company that counts the text as too long is quoted as that, not as a model that is gone", async () => {
    hub.handlers[ASK] = (_, res) => { res.statusCode = 400; return { error: { message: "This model's maximum context length is 16384 tokens." } }; };
    expect(await askOpen(job())).toMatchObject({ ok: false, error: expect.stringContaining("Too long for") });
    expect(openSpend()).toBe(0);
  });

  test("a key with a curly quote in it cannot be sent, so it costs nothing, and the message says what is wrong", async () => {
    process.env.HF_TOKEN = "\u201chf_pretend\u201d";
    const r = await askOpen(job());
    expect(r).toMatchObject({ ok: false, needsLogin: true, error: expect.stringMatching(/^HF_TOKEN in .env.local has a character/) });
    expect(r.error).not.toContain("hf_pretend");
    expect((await checkOpenModel(openModel()))[0]).toMatchObject({ status: "fail", detail: expect.stringContaining("curly quote") });
    play("ok");
    expect((await providerStatus(true)).find((s) => s.id === "open")).toMatchObject({ level: "fail", detail: expect.stringContaining("curly quote"), fix: expect.stringContaining("Paste the token again") });
    expect([hub.sentTo(ASK), openSpend()]).toEqual([[], 0]);
  });

  test("only a call that never got through is free: not one whose connection was lost on the way", () => {
    const lost = (code: string, syscall?: string) => new Error("failed", { cause: Object.assign(new Error(code), { code, syscall }) });
    expect([lost("ECONNREFUSED"), lost("EHOSTUNREACH", "connect"), lost("EHOSTUNREACH", "read"), lost("ENETUNREACH", "write"), lost("ECONNRESET", "read")].map(notCharged)).toEqual([true, true, false, false, false]);
  });

  test("a call counts in the billing cycle in which it ran, also when its card was made before that", () => {
    const { id } = addDelegation({ id: crypto.randomUUID(), conversationId: createConversation("claude-haiku-5-5").id, provider: "open", mode: "text_job", brief: "x" });
    updateDelegation(id, { accessPath: "api", costUsd: 2, quotaHit: true, createdAt: 1000, startedAt: 5000 });
    expect([paidSpendSince("open", 3000), paidSpendSince("open", 6000)]).toEqual([2, 0]);
    expect(usageSince(3000)).toMatchObject({ handoffs: [{ provider: "open", apiSpend: 2, quotaHits: 1 }], quotaEvents: [{ provider: "open" }] });
  });

  test("a hang is stopped at the time limit, and counted", async () => {
    hub.handlers[ASK] = () => undefined;
    expect(await askOpen(job({ timeoutMs: 400 }))).toMatchObject({ ok: false, error: `${HOSTED} took too long and was stopped.`, costEstimated: true });
    await until(() => hub.sentTo(ASK)[0].hungUp);
    expect(openSpend()).toBeGreaterThan(0);
  });
});

describe("the monthly cap", () => {
  test("at $0 everything is blocked before anything goes out, and before the token is looked at", async () => {
    choose("huggingface", "0");
    delete process.env.HF_TOKEN;
    const r = await askOpen(job());
    expect(r.error).toMatch(/^Blocked: this call could pass the open model's monthly cap \(\$0\.00 spent of \$0\.00\)\. Nothing was sent/);
    expect(hub.seen).toEqual([]);
  });

  test("a council cannot get around it", async () => {
    play("ok");
    choose("huggingface", "0");
    const { answers } = await turn().call("council", { question: "Why?", providers: ["chatgpt", "open"] });
    expect(answers[1]).toMatchObject({ ok: false, error: expect.stringContaining("Blocked") });
    expect(hub.seen).toEqual([]);
  });

  test("the card for a council says that one member costs money and that its text leaves this Mac", async () => {
    const { t } = turn(), stop = new AbortController();
    const asked = approveHandoff(t, "council", { question: "Why?", providers: ["claude", "chatgpt", "open"] }, { signal: stop.signal, toolUseID: "x" });
    expect(getHandoffCards(t.conversationId)[0].note).toMatch(/council of 3.+costs real money.+leaves this Mac/);
    stop.abort();
    await asked;
  });

  test("an approved card that Claude never used is closed when the answer ends, and says that nothing was sent", async () => {
    choose("huggingface", "0");
    const { t, tools } = turn();
    const asked = approveHandoff(t, "ask_open", { brief: "x", files: ["made-up"] }, { signal: new AbortController().signal, toolUseID: "call1" });
    answerApproval(t.handoffIds[0], true);
    await asked;
    await tools.ask_open.handler({ brief: "x", files: ["made-up"] }, { _meta: { "claudecode/toolUseId": "call1" } });
    closeLeftoverCards(t);
    expect(getHandoffCards(t.conversationId)).toMatchObject([{ status: "failed", error: expect.stringContaining("never started") }]);
    expect(hub.sentTo(ASK)).toEqual([]);
  });

  test.each([["ask_open", "open_monthly_cap_usd", openCap], ["ask_grok", "grok_monthly_cap_usd", grokCap]] as const)("Approve never lowers a cap that was raised in Settings while the card waited: %s", async (tool, cap, now) => {
    setSetting("grok_path", "api");
    setSetting(cap, "0");
    const { t } = turn();
    const asked = approveHandoff(t, tool, { brief: "x", mode: "x_search" }, { signal: new AbortController().signal, toolUseID: "x" });
    expect(getHandoffCards(t.conversationId)[0].note).toContain("Approve raises the cap");
    setSetting(cap, "50");
    answerApproval(t.handoffIds[0], true);
    await asked;
    expect(now()).toBe(50);
    setSetting("grok_path", "auto");
    setSetting("grok_monthly_cap_usd", "10");
  });

  test("a job that could cost more than what is left is blocked once its price is known", async () => {
    choose("huggingface", "0.2");
    hub.handlers[`/v1/models/${HOSTED}`] = () => ({ data: { ...hostedEntry, providers: hostedEntry.providers.map((p) => ({ ...p, pricing: { input: 2, output: 30 } })) } });
    expect((await askOpen(job())).error).toContain("Blocked");
    expect(hub.sentTo(ASK)).toEqual([]);
  });

  test("jobs run one at a time, and the second one sees what the first one cost", async () => {
    choose("huggingface", "0.15");
    let finish = () => {};
    hub.handlers[ASK] = (_, res) => { finish = () => { events(res, said("One"), ended(), used({ cost: 0.12 })); res.end(); }; };
    const { call } = turn();
    const first = call("ask_open", { brief: "One" }), second = call("ask_open", { brief: "Two" });
    await until(() => hub.sentTo(ASK).length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.sentTo(ASK)).toHaveLength(1);
    finish();
    expect(await first).toMatchObject({ ok: true, ran_on: "Hugging Face's servers", cost_usd: 0.12 });
    expect((await second).error).toContain("Blocked: this call could pass the open model's monthly cap ($0.12 spent of $0.15)");
    expect(hub.sentTo(ASK)).toHaveLength(1);
  });

  test("a card asks first. Deny sends nothing and keeps the cap, Approve raises it and runs", async () => {
    choose("huggingface", "0");
    const { t, call } = turn();
    const ask = (toolUseID: string) => approveHandoff(t, "ask_open", { brief: "Sort these" }, { signal: new AbortController().signal, toolUseID });
    const denied = ask("a");
    const [card] = getHandoffCards(t.conversationId);
    expect(card).toMatchObject({ status: "needs_approval", note: expect.stringMatching(/^acme\/river-8b runs on Hugging Face and costs real money.+raises the cap to \$5.+nothing is sent.+leaves this Mac: it goes to Hugging Face, OpenRouter and the company/) });
    answerApproval(card.id, false);
    expect(await denied).toMatchObject({ behavior: "deny" });
    expect(getHandoffCards(t.conversationId)[0].status).toBe("denied");
    expect([openCap(), hub.seen]).toEqual([0, []]);

    const approved = ask("b");
    answerApproval(t.handoffIds[1], true);
    expect(await approved).toMatchObject({ behavior: "allow" });
    expect(openCap()).toBe(5);
    expect(await call("ask_open", { brief: "Sort these" })).toMatchObject({ ok: true });
  });
});

describe("Stop", () => {
  test("a stopped call keeps its estimate on the card, hangs up, and counts against the cap", async () => {
    hub.handlers[ASK] = (_, res) => { events(res, said("A very long")); };
    const { t, call } = turn();
    const answer = call("ask_open", { brief: "Go on" });
    await until(() => hub.sentTo(ASK).length === 1);
    cancelHandoff(t.handoffIds[0]);
    expect(await answer).toMatchObject({ ok: false, error: expect.stringMatching(/^Cancelled\. .+do not try it again/) });
    await until(() => hub.sentTo(ASK)[0].hungUp);
    await new Promise((r) => setTimeout(r, 50)); // whatever still comes in must not wipe it
    expect(getHandoffCards(t.conversationId)[0]).toMatchObject({ status: "cancelled", model: HOSTED, accessPath: "api", costEstimated: true });
    expect(openSpend()).toBeGreaterThan(0);
    expect(chatSpend(t.conversationId)).toBe(openSpend());
  });

  // Grok's paid path, with a stand-in for the internet.
  const grok = (answer: (init: RequestInit) => Promise<Response>) => {
    play("no-x-search");
    process.env.XAI_API_KEY = "xai-pretend";
    const sent = vi.fn((_url: unknown, init: RequestInit) => answer(init));
    vi.stubGlobal("fetch", sent);
    return sent;
  };
  const hang = (init: RequestInit) => new Promise<Response>((_, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)));
  const grokCard = (id: string) => getHandoffCards(id).find((c) => c.provider === "grok");
  test("Grok's paid search: stopped, it keeps its estimate; refused or never sent, it costs nothing", async () => {
    const sent = grok(hang), { t, call } = turn();
    const answer = call("ask_grok", { brief: "News?", mode: "x_search" });
    await until(() => sent.mock.calls.length === 1);
    cancelHandoff(t.handoffIds[0]);
    expect(await answer).toMatchObject({ ok: false, error: expect.stringMatching(/^Cancelled\. .+do not try it again/) });
    await new Promise((r) => setTimeout(r, 50));
    expect(grokCard(t.conversationId)).toMatchObject({ status: "cancelled", accessPath: "api", costUsd: 0.75, costEstimated: true });
    expect(xSearchGoesToApi()).toBe(true);

    grok(async () => new Response('{"error":"no credits"}', { status: 429 }));
    const refused = turn();
    expect(await refused.call("ask_grok", { brief: "News?", mode: "x_search" })).toMatchObject({ ok: false, quotaHit: true });
    expect(grokCard(refused.t.conversationId)).toMatchObject({ costUsd: 0, costEstimated: false });
  });

  test.each([
    [403, "Your team has used all available credits or reached its monthly spending limit.", "quotaHit", /out of credits/],
    [403, "The team has reached its monthly spending limit.", "quotaHit", /out of credits/],
    [403, "Your key may not use this model.", "needsLogin", /key was rejected/],
    [400, "Incorrect API key provided. You can obtain an API key from https://console.x.ai.", "needsLogin", /key was rejected/],
  ])("Grok says no with %i: %s", async (status, error, reason, words) => {
    grok(async () => Response.json({ error }, { status }));
    expect(await turn().call("ask_grok", { brief: "News?", mode: "x_search" })).toMatchObject({ ok: false, [reason]: true, error: expect.stringMatching(words) });
  });

  test("two chats that ask for a paid Grok search at the same moment cannot pass the cap together: the first one is counted before it goes out", async () => {
    setSetting("grok_monthly_cap_usd", "1");
    const sent = grok(hang), chats = [turn(), turn()];
    const both = chats.map(({ call }) => call("ask_grok", { brief: "News?", mode: "x_search" }));
    await until(() => chats.some(({ t }) => getHandoffCards(t.conversationId).some((c) => c.error?.startsWith("Blocked"))));
    await until(() => sent.mock.calls.length > 0);
    expect(sent).toHaveBeenCalledTimes(1);
    for (const id of chats.flatMap(({ t }) => t.handoffIds)) cancelHandoff(id);
    expect((await Promise.all(both)).map((r) => r.error).sort()).toEqual([expect.stringContaining("Blocked"), expect.stringContaining("Cancelled.")]);
    setSetting("grok_monthly_cap_usd", "10");
  });

  test("a Grok search that is stopped while it waits in line costs nothing, and the three before it keep their estimates", async () => {
    setSetting("grok_monthly_cap_usd", "100");
    const sent = grok(hang), { t, call } = turn();
    const all = ["1", "2", "3", "4"].map((brief) => call("ask_grok", { brief, mode: "x_search" }));
    const cards = () => getHandoffCards(t.conversationId).filter((c) => c.provider === "grok");
    await until(() => sent.mock.calls.length === 3 && cards().filter((c) => c.costUsd === 0.75).length === 4);
    for (const id of t.handoffIds.toReversed()) cancelHandoff(id);
    await Promise.all(all);
    await until(() => cards().some((c) => c.costUsd === 0));
    expect(cards().map((c) => c.costUsd).sort()).toEqual([0, 0.75, 0.75, 0.75]);
    expect(sent).toHaveBeenCalledTimes(3);
    setSetting("grok_monthly_cap_usd", "10");
  });

  test("a Grok key with a curly quote in it costs nothing", async () => {
    const sent = grok(hang), { t, call } = turn();
    process.env.XAI_API_KEY = "\u201cxai-pretend\u201d";
    expect(await call("ask_grok", { brief: "News?", mode: "x_search" })).toMatchObject({ ok: false, needsLogin: true, error: expect.stringMatching(/^XAI_API_KEY in .env.local has a character/) });
    expect(sent).not.toHaveBeenCalled();
    expect(grokCard(t.conversationId)!.costUsd).toBeNull();
  });

  test.each([[{ input_tokens: 10_000, output_tokens: 5000 }, 0.05], [{}, 0.75], [undefined, 0.75]])("without a price from xAI, the amount is called an estimate: %j", async (usage, costUsd) => {
    grok(async () => Response.json({ id: "r", object: "response", output: [{ type: "message", content: [{ type: "output_text", text: "Found it", annotations: [] }] }], usage }));
    const { t, call } = turn();
    await call("ask_grok", { brief: "News?", mode: "x_search" });
    expect(grokCard(t.conversationId)).toMatchObject({ costUsd, costEstimated: true });
  });

  test("Grok's real cost replaces the estimate, and only the xAI key goes out, whatever is set for OpenAI", async () => {
    Object.assign(process.env, { OPENAI_API_KEY: "sk-openai", OPENAI_ADMIN_KEY: "sk-admin", OPENAI_ORG_ID: "org-secret", OPENAI_CUSTOM_HEADERS: "Authorization: Bearer sk-other\nX-Secret: abc" });
    const sent = grok(async () => Response.json({ id: "r", object: "response", output: [{ type: "message", content: [{ type: "output_text", text: "Found it", annotations: [] }] }], usage: { cost_in_usd_ticks: 4_700_000_000 } }));
    const { t, call } = turn();
    expect(await call("ask_grok", { brief: "News?", mode: "x_search" })).toMatchObject({ cost_usd: 0.47 });
    expect(grokCard(t.conversationId)).toMatchObject({ costUsd: 0.47, costEstimated: false });
    const [url, init] = sent.mock.calls[0];
    expect(url).toBe("https://api.x.ai/v1/responses");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init.headers).toEqual({ Authorization: "Bearer xai-pretend", "Content-Type": "application/json", Accept: "application/json" });
    expect(JSON.parse(init.body as string)).toMatchObject({ tools: [{ type: "x_search" }] });
  });
});

describe("switching places", () => {
  test("a turn in which Claude was told that the model runs on this Mac never sends to Hugging Face", async () => {
    setSetting("open_model_mac", MODEL);
    choose("mac");
    const { t, call } = turn();
    choose("huggingface");
    play("ok");
    expect((await call("ask_open", { brief: "private details" })).error).toContain("was changed in Settings");
    expect((await call("council", { question: "Why?", providers: ["chatgpt", "open"] })).answers[1].error).toContain("was changed in Settings");
    expect(hub.sentTo(ASK)).toEqual([]);
    expect(getHandoffCards(t.conversationId).map((c) => c.accessPath)).toEqual([null, "plan", null]); // it ran nowhere
  });

  test("blocked means it ran nowhere, and the card does not say otherwise", async () => {
    choose("huggingface", "0");
    const { t, call } = turn();
    expect((await call("ask_open", { brief: "x" })).ran_on).toBeUndefined();
    expect(getHandoffCards(t.conversationId)[0]).toMatchObject({ model: HOSTED, accessPath: null, costUsd: null });
  });

  test("trouble at Hugging Face does not follow the user to a model on this Mac", async () => {
    play("ok");
    hub.handlers[ASK] = (_, res) => { res.statusCode = 402; return { error: "no credit" }; };
    await turn().call("ask_open", { brief: "Go" });
    const dot = async () => { forgetProviderStatus(); return (await providerStatus()).find((s) => s.id === "open"); };
    expect(recentProviderTrouble()).toEqual([{ provider: "open", problem: "out of quota or rate-limited" }]);
    expect(await dot()).toMatchObject({ level: "fail", detail: expect.stringContaining("out of quota") });
    setSetting("open_place", "mac");
    expect(recentProviderTrouble()).toEqual([]);
  });

  test("Claude and the saved note say where it really ran", async () => {
    const about = buildSystemPrompt();
    expect(about).toContain(`${HOSTED}, an open-weight AI model that runs on Hugging Face's servers`);
    expect(about).toContain("Every call costs the user real money and leaves this Mac");
    expect(about).toContain("- Open model on Hugging Face (paid): $0.00 of $5.00");
    expect(about).not.toContain("This model runs on this Mac");
    const { t, call, tools } = turn();
    expect(tools.ask_open.description).toContain("costs the user real money");
    await call("ask_open", { brief: "Go" });
    choose("mac");
    const [row] = [getDelegation(t.handoffIds[0])!];
    const note = buildNote({ title: "T", createdAt: 0 }, [{ role: "assistant", contentMd: `[[delegation:${row.id}]]`, attachmentsJson: null }], [row], [], () => "");
    expect(note).toContain(`> **Model:** ${HOSTED}, on Hugging Face's servers`);
  });
});

describe("Settings and checks", () => {
  test("the list shows the dearest price and leaves out what has no price, without using the token", async () => {
    expect(await (await listModels(new Request("http://fortlet/?place=huggingface"))).json()).toEqual({ models: [{ name: HOSTED, note: "$2.00 in, $4.00 out" }] });
    expect(hub.seen[0].headers.authorization).toBeUndefined();
  });

  test("the cap is saved with the model, 0 counts, and an empty box does not turn into 0", async () => {
    expect(await saveOpenModel("huggingface", HOSTED, "0")).toMatchObject({ ok: true });
    expect([openCap(), openModel()]).toEqual([0, { place: "huggingface", model: HOSTED }]);
    for (const bad of ["", " ", "-1", "lots"]) expect(await saveOpenModel("huggingface", HOSTED, bad)).toMatchObject({ ok: false });
    expect(await saveOpenModel("huggingface", "acme/unknown", "5")).toMatchObject({ ok: false });
    expect([openCap(), savedOpenModel("huggingface")]).toEqual([0, HOSTED]);
    expect(await saveOpenModel("off", "")).toMatchObject({ ok: true });
    expect([getSetting("open_monthly_cap_usd"), savedOpenModel("huggingface")]).toEqual(["0", HOSTED]);
  });

  test("the dot and the full check ask no model anything", async () => {
    play("ok");
    const check = () => checkOpenModel({ place: "huggingface", model: HOSTED });
    const dot = async () => { forgetProviderStatus(); return (await providerStatus()).find((s) => s.id === "open"); };
    expect(await dot()).toMatchObject({ level: "ok" });
    expect(await check()).toMatchObject([{ status: "ok", detail: expect.stringContaining("token accepted") }]);
    process.env.HF_TOKEN = "hf_wrong";
    expect(await check()).toMatchObject([{ status: "fail" }]);
    delete process.env.HF_TOKEN;
    expect(await check()).toMatchObject([{ status: "warn", fix: expect.stringContaining("HF_TOKEN") }]);
    expect(await dot()).toMatchObject({ level: "fail", detail: "there is no Hugging Face token" });
    expect(hub.seen.map((s) => s.path)).toEqual(["/api/whoami-v2", "/api/whoami-v2"]);
  });
});
