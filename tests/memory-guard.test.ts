// The memory safeguard, with made-up memory readings and a pretend Ollama: when it stops a model, when it leaves it alone, and what is said about it.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { saveOpenModel, saveSettings } from "@/app/settings/actions";
import { getHandoffCards, setSetting } from "@/lib/db/queries";
import { memory, watchMemory } from "@/lib/providers/memory-guard";
import { askOpen } from "@/lib/providers/open";
import { memoryGuard } from "@/lib/settings";
import { request, turn, until } from "./helpers";
import { done, lines, MODEL, pretendOllama, words } from "./pretend-server";

const realReading = memory.free, free = vi.spyOn(memory, "free");
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
beforeEach(() => { free.mockReset().mockResolvedValue(60); vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("when it stops", () => {
  test.each([["soft", 3, 10], ["medium", 6, 5], ["strict", 14, 2]] as const)("%s: at %i%% free, after %i seconds in a row, and once", async (level, low, after) => {
    const onLow = vi.fn(), stop = watchMemory(level, onLow);
    free.mockResolvedValue(low);
    await seconds(after - 1);
    free.mockResolvedValue(low + 1); // exactly the limit is enough, and the count starts again
    await seconds(1);
    free.mockResolvedValue(low);
    await seconds(after - 1);
    expect(onLow).not.toHaveBeenCalled();
    await seconds(1);
    expect(onLow).toHaveBeenCalledTimes(1);
    await seconds(20);
    expect(onLow).toHaveBeenCalledTimes(1);
    stop();
    free.mockClear();
    await seconds(5);
    expect(free).not.toHaveBeenCalled();
  });

  test("what Qwen3.8 27B did on a 36 GB Mac (down to 9% free) is fine, except for the strictest level", async () => {
    free.mockResolvedValue(9);
    const stopped: string[] = [], watching = (["off", "soft", "medium", "strict"] as const).map((level) => watchMemory(level, () => stopped.push(level)));
    await seconds(120);
    expect(stopped).toEqual(["strict"]);
    for (const stop of watching) stop();
  });

  test("a reading that comes too late does not start the count again", async () => {
    const onLow = vi.fn(), stop = watchMemory("medium", onLow);
    for (const reading of [3, 3, NaN, 3, 3]) { free.mockResolvedValue(reading); await seconds(1); }
    expect(onLow).not.toHaveBeenCalled();
    free.mockResolvedValue(3);
    await seconds(1);
    expect(onLow).toHaveBeenCalledTimes(1);
    stop();
  });

  test("a reading macOS does not give never stops anything, and Off does not even look", async () => {
    free.mockResolvedValue(NaN);
    const onLow = vi.fn(), stop = watchMemory("strict", onLow);
    await seconds(30);
    expect(onLow).not.toHaveBeenCalled();
    stop();
    free.mockClear();
    watchMemory("off", onLow);
    await seconds(30);
    expect(free).not.toHaveBeenCalled();
  });

  test.runIf(process.platform === "darwin")("the real reading is a percentage", async () => {
    const now = await realReading();
    expect(now).toBeGreaterThan(0);
    expect(now).toBeLessThanOrEqual(100);
  });
});

describe("a job on this Mac", () => {
  let ollama: Awaited<ReturnType<typeof pretendOllama>>;
  const NOWHERE = process.env.OLLAMA_URL;
  const job = (extra = {}) => request("open", "text_job", extra);
  const loaded = (...names: string[]) => { ollama.handlers["/api/ps"] = () => ({ models: names.map((name) => ({ name })) }); };
  beforeEach(async () => {
    ollama = await pretendOllama();
    ollama.handlers["/api/generate"] = () => ({ done: true, done_reason: "unload" });
    loaded();
    process.env.OLLAMA_URL = ollama.url;
    setSetting("open_place", "mac"); setSetting("open_model_mac", MODEL); setSetting("open_memory_guard", "medium");
  });
  afterEach(async () => { await ollama.close(); process.env.OLLAMA_URL = NOWHERE; setSetting("open_place", "off"); });
  const halfway = () => { ollama.handlers["/api/chat"] = (_, res) => { lines(res, words("A very long")); }; };

  test("with enough memory nothing changes, and the watching ends with the job", async () => {
    expect(await askOpen(job())).toMatchObject({ ok: true, text: "A short answer." });
    free.mockClear();
    await seconds(10);
    expect(free).not.toHaveBeenCalled();
    expect(ollama.sentTo("/api/generate")).toEqual([]); // the model stays ready for the next question
  });

  test("too little for too long: the job stops, the model leaves the memory, and Claude is told not to send it again", async () => {
    halfway();
    const { t, call } = turn(), answer = call("ask_open", { brief: "Write a long story" });
    await until(() => ollama.sentTo("/api/chat").length === 1);
    free.mockResolvedValue(3);
    await seconds(5);
    const r = await answer;
    expect(r).toMatchObject({ ok: false, ran_on: "this Mac", error: expect.stringMatching(/^Stopped by the memory safeguard: less than 7% of this Mac's memory was free for 5 seconds\. Do not try it again in this answer\. .+ in Settings, under Open model\.$/) });
    expect(getHandoffCards(t.conversationId)[0]).toMatchObject({ status: "failed", error: r.error, accessPath: "local" });
    expect(ollama.sentTo("/api/generate")[0].body).toEqual({ model: `${MODEL}:local`, keep_alive: 0 });
    await until(() => ollama.sentTo("/api/chat")[0].hungUp);
    free.mockClear();
    await seconds(3);
    expect(free).not.toHaveBeenCalled(); // the watching ends with a stopped job too
  });

  test("the level chosen in Settings is the one a job gets, also when the model was already loaded", async () => {
    setSetting("open_memory_guard", "strict");
    loaded(MODEL);
    halfway();
    const answer = askOpen(job());
    await until(() => ollama.sentTo("/api/chat").length === 1);
    free.mockResolvedValue(14);
    await seconds(2);
    expect((await answer).error).toMatch(/^Stopped by the memory safeguard: less than 15% of this Mac's memory was free for 2 seconds\./);
  });

  test("when macOS gives no reading, a job still starts", async () => {
    free.mockResolvedValue(NaN);
    expect(await askOpen(job())).toMatchObject({ ok: true });
  });

  test("it also guards the loading, before the first word arrives, and an Ollama that will not unload changes nothing", async () => {
    ollama.handlers["/api/chat"] = () => undefined;
    ollama.handlers["/api/generate"] = (_, res) => { res.destroy(); };
    const answer = askOpen(job());
    await until(() => ollama.sentTo("/api/chat").length === 1);
    free.mockResolvedValue(3);
    await seconds(5);
    expect((await answer).error).toMatch(/^Stopped by the memory safeguard/);
  });

  test("when there is too little before it starts, nothing is sent, unless the model itself is already in there", async () => {
    free.mockResolvedValue(5);
    loaded("another:latest");
    expect(await askOpen(job())).toMatchObject({ ok: false, error: expect.stringMatching(/^Not started, because of the memory safeguard: only 5% of this Mac's memory is free, and it wants at least 7%\. Nothing was sent\. Do not try it again in this answer\. To make room, close some apps, or make/) });
    expect(ollama.sentTo("/api/chat")).toEqual([]);
    ollama.handlers["/api/ps"] = (_, res) => { res.destroy(); }; // an Ollama that does not say what is loaded does not change the reason
    expect((await askOpen(job())).error).toMatch(/^Not started, because of the memory safeguard/);
    loaded(MODEL);
    expect(await askOpen(job())).toMatchObject({ ok: true });
  });

  test("jobs that were waiting in line when one was stopped do not load the model again, and a later question does", async () => {
    ollama.handlers["/api/chat"] = () => undefined;
    const three = [askOpen(job()), askOpen(job()), askOpen(job())];
    await until(() => ollama.sentTo("/api/chat").length === 1);
    free.mockResolvedValue(3);
    await seconds(5);
    free.mockResolvedValue(60); // unloading gave the memory back
    expect((await Promise.all(three)).map((r) => r.error?.split(/[:,]/)[0])).toEqual(["Stopped by the memory safeguard", "Not started", "Not started"]);
    expect(ollama.sentTo("/api/chat")).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 5));
    ollama.handlers["/api/chat"] = (_, res) => { lines(res, words("Fine"), done()); res.end(); };
    expect(await askOpen(job())).toMatchObject({ ok: true, text: "Fine" });
  });

  test("Off lets a job run however little is free, and never looks", async () => {
    setSetting("open_memory_guard", "off");
    free.mockResolvedValue(1);
    expect(await askOpen(job())).toMatchObject({ ok: true });
    expect(free).not.toHaveBeenCalled();
  });

  test("pressing Cancel is still called Cancelled, and leaves the model in memory", async () => {
    halfway();
    const stop = new AbortController(), req = job({ signal: stop.signal }), answer = askOpen(req);
    await until(() => req.progress.includes("Writing…"));
    stop.abort();
    expect(await answer).toMatchObject({ ok: false, error: "Cancelled." });
    expect(ollama.sentTo("/api/generate")).toEqual([]);
  });

  test("the choice is medium until another is saved, and only saving a model on this Mac changes it", async () => {
    for (const odd of ["", "toString", "MEDIUM", "very"]) { setSetting("open_memory_guard", odd); expect(memoryGuard()).toBe("medium"); }
    expect(await saveOpenModel("mac", MODEL, "", "strict")).toMatchObject({ ok: true });
    expect(memoryGuard()).toBe("strict");
    expect(await saveOpenModel("mac", MODEL, "", "very")).toMatchObject({ ok: false });
    expect(await saveOpenModel("off", "", "", "off")).toMatchObject({ ok: true });
    setSetting("open_model_huggingface", "acme/river-8b");
    expect(await saveOpenModel("huggingface", "acme/river-8b", "5", "off")).toMatchObject({ ok: true });
    expect(await saveOpenModel("mac", MODEL)).toMatchObject({ ok: true });
    const form = new FormData();
    for (const [k, v] of Object.entries({ claude_runs_on: "key", claude_monthly_budget_usd: "5", grok_monthly_cap_usd: "10", billing_cycle_start_day: "1", default_model: "claude-opus-5-6", grok_path: "auto", obsidian_vault_path: "" })) form.set(k, v);
    expect(await saveSettings(null, form)).toMatchObject({ ok: true });
    expect(memoryGuard()).toBe("strict");
  });
});
