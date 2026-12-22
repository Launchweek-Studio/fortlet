// Every adapter against a stand-in CLI that plays: success, out of quota, signed out, and a hang.
import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { getArtifacts, setSetting } from "@/lib/db/queries";
import { askChatGPT } from "@/lib/providers/chatgpt";
import { askGemini, fillDates } from "@/lib/providers/gemini";
import { askGrok, xSearchGoesToApi, xSearchWorksInCli } from "@/lib/providers/grok";
import { play, request } from "./helpers";

describe("ChatGPT (Codex CLI)", () => {
  test("answers a question on the plan", async () => {
    play("ok");
    const r = await askChatGPT(request("chatgpt", "text"));
    expect(r).toMatchObject({ ok: true, text: "Stand-in ChatGPT answer.", path: "plan", images: [] });
  });

  test("saves the image it made and drops the local file link from its words", async () => {
    play("ok");
    const req = request("chatgpt", "image");
    const r = await askChatGPT(req);
    expect(r.ok).toBe(true);
    expect(r.images).toHaveLength(1);
    expect(existsSync(r.images[0].path)).toBe(true);
    expect(r.images[0].path).toContain(process.env.FORTLET_DATA_DIR!);
    expect(getArtifacts(req.conversationId)).toHaveLength(1);
    expect(r.text).toBe("Saved the image at out/stand-in.png.");
  });

  test("out of quota: says so with the CLI's own words, and does not try again", async () => {
    play("quota");
    const started = Date.now();
    const r = await askChatGPT(request("chatgpt", "text"));
    expect(r).toMatchObject({ ok: false, quotaHit: true });
    expect(r.error).toContain("try again at 9:00 PM");
    expect(Date.now() - started).toBeLessThan(10_000); // a second try would wait 20 seconds first
  });

  test("a refused model: the card gives the tool's reason", async () => {
    play("refused");
    const r = await askChatGPT(request("chatgpt", "text", { model: "gpt-x" }));
    expect(r).toMatchObject({ ok: false, error: "ChatGPT (Codex CLI) failed: That model is not supported with this account." });
  }, 40_000); // a quick failure is tried once more after 20 seconds

  test("signed out: gives the command that fixes it", async () => {
    play("signed-out");
    const r = await askChatGPT(request("chatgpt", "text"));
    expect(r).toMatchObject({ ok: false, needsLogin: true });
    expect(r.error).toContain("codex login");
  });

  test("a hang is stopped at the time limit", async () => {
    play("hang");
    const r = await askChatGPT(request("chatgpt", "text", { timeoutMs: 1000 }));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("took too long");
  });

  test("Cancel stops a running handoff", async () => {
    play("hang");
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 500);
    const r = await askChatGPT(request("chatgpt", "text", { signal: cancel.signal }));
    expect(r).toMatchObject({ ok: false, error: "Cancelled." });
  });
});

describe("Gemini (Antigravity CLI)", () => {
  test("research: answer, dated sources, and each search shown as it happens", async () => {
    play("ok");
    const req = request("gemini", "research");
    const r = await askGemini(req);
    expect(r).toMatchObject({ ok: true, path: "plan" });
    expect(r.text).toContain("Sony a6400");
    expect(r.citations).toHaveLength(2);
    expect(r.citations[0]).toMatchObject({ title: "Sony a6400 at B&H", date: "2026-11-02" });
    expect(req.progress).toEqual(["Search 1: query 1", "Search 2: query 2"]);
  });

  test("undated sources get the date their page states, and links naming this Mac or the home network are never opened", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      if (url === "https://moved.example/a") return new Response(null, { status: 301, headers: { location: "/b" } });
      if (url === "https://moved.example/b") return new Response('<meta property="article:published_time" content="2026-03-05">', { headers: { "content-type": "text/html" } });
      if (url === "https://sneaky.example/") return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3100/api/chat" } });
      throw new Error("site down");
    });
    const text = await fillDates(["1. Moved - https://moved.example/a - undated", "2. Sneaky - https://sneaky.example/ - undated", "3. Down - https://down.example/ - undated", "4. Plain - http://192.168.1.1/ - undated", "4. Router - https://192.168.1.1/ - undated", "4. Mac - https://localhost:3100/ - undated", "4. Mac - https://0x7f.1/ - undated", "4. Mac - https://[::1]/ - undated", "4. Printer - https://printer.local/ - undated", "5. Dated - https://dated.example/ - 2026-01-02"].join("\n")).finally(() => vi.unstubAllGlobals());
    expect(text.split("\n").map((l) => l.split(" - ")[2])).toEqual(["2026-03-05", ...Array(8).fill("undated"), "2026-01-02"]);
    expect(asked.sort()).toEqual(["https://down.example/", "https://moved.example/a", "https://moved.example/b", "https://sneaky.example/"]);
  });

  test("a plain question gets a plain answer", async () => {
    play("opinion");
    const r = await askGemini(request("gemini", "text"));
    expect(r.ok).toBe(true);
    expect(r.text).toContain("Stand-in answer");
  });

  test("out of quota, even though the CLI exits normally: reported with the reset time", async () => {
    play("quota");
    const r = await askGemini(request("gemini", "research"));
    expect(r).toMatchObject({ ok: false, quotaHit: true });
    expect(r.error).toContain("Resets in 166h23m2s");
  });

  test("signed out: gives the command that fixes it", async () => {
    play("signed-out");
    const r = await askGemini(request("gemini", "research"));
    expect(r).toMatchObject({ ok: false, needsLogin: true });
    expect(r.error).toContain("agy login");
  });

  test("searching without end is stopped after 16 searches", async () => {
    play("runaway");
    const r = await askGemini(request("gemini", "research"));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("stopped after 16 searches");
  });

  test("the CLI's own time limit is a timeout, with no second try", async () => {
    play("deadline");
    const started = Date.now();
    const r = await askGemini(request("gemini", "research"));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("took too long");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("a hang is stopped at the time limit (plus the 15 seconds the CLI gets to stop by itself)", async () => {
    play("hang");
    const r = await askGemini(request("gemini", "text", { timeoutMs: 1000 }));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("took too long");
  });
});

describe("Grok (Grok Build CLI, then the paid API)", () => {
  test("chat runs on the plan", async () => {
    play("ok");
    const r = await askGrok(request("grok", "chat"));
    expect(r).toMatchObject({ ok: true, text: "Stand-in Grok answer.", path: "plan" });
  });

  test("cannot run commands, so it never loses its answer waiting for an approval", async () => {
    play("wants-command");
    const r = await askGrok(request("grok", "chat"));
    expect(r).toMatchObject({ ok: true, text: "Stand-in Grok answer." });
  });

  test("X search on the plan: post links come back with their dates", async () => {
    play("ok");
    xSearchWorksInCli();
    const r = await askGrok(request("grok", "x_search"));
    expect(r).toMatchObject({ ok: true, path: "plan" });
    expect(r.citations).toEqual([{ url: "https://x.com/standin/status/1212092628029698048", title: "@standin", date: "2019-12-31" }]);
  });

  test("X search not on the plan and no paid key: says how to fix it, and remembers to skip the CLI", async () => {
    play("no-x-search");
    xSearchWorksInCli();
    const r = await askGrok(request("grok", "x_search"));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("XAI_API_KEY");
    expect(xSearchGoesToApi()).toBe(true);
  });

  test("a paid call that would pass the cap is blocked before any key is used", async () => {
    setSetting("grok_monthly_cap_usd", "0.01");
    const r = await askGrok(request("grok", "x_search")); // the CLI is skipped: it said "unavailable" in the test above
    expect(r).toMatchObject({ ok: false, path: "api" });
    expect(r.error).toMatch(/^Blocked: this call could pass Grok's monthly cap \(\$0\.00 spent of \$0\.01\)/);
    setSetting("grok_monthly_cap_usd", "10");
  });

  test("out of quota: reported, not retried", async () => {
    play("quota");
    const started = Date.now();
    const r = await askGrok(request("grok", "chat"));
    expect(r).toMatchObject({ ok: false, quotaHit: true });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("signed out: gives the command that fixes it", async () => {
    play("signed-out");
    const r = await askGrok(request("grok", "chat"));
    expect(r).toMatchObject({ ok: false, needsLogin: true });
    expect(r.error).toContain("grok login");
  });

  test("a hang is stopped at the time limit", async () => {
    play("hang");
    const r = await askGrok(request("grok", "chat", { timeoutMs: 1000 }));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("took too long");
  });
});
