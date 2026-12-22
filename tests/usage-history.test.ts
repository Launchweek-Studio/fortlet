import { describe, expect, test } from "vitest";
import { periodDays, scaleTop } from "@/components/usage-history";
import { addDelegation, addMessage, chatSpend, createConversation, updateDelegation, usageHistory } from "@/lib/db/queries";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();

describe("usage history", () => {
  test("a period is whole local days, and earlier periods join up without a gap", () => {
    const now = new Date(2026, 10, 10, 15);
    const [latest, before] = [periodDays(7, 0, now), periodDays(7, 1, now)];
    expect([latest[0], latest[6], latest[7]]).toEqual([new Date(2026, 10, 4), new Date(2026, 10, 10), new Date(2026, 10, 11)]);
    expect(before[7]).toEqual(latest[0]);
    expect(periodDays(30, 0, now).every((d) => d.getHours() === 0)).toBe(true); // also across the clock change
  });

  test("the scale always fits and has a whole number halfway", () => {
    expect([0, 1, 2, 3, 5, 7, 11, 41, 61, 101].map(scaleTop)).toEqual([2, 2, 2, 4, 6, 10, 20, 60, 100, 200]);
  });

  test("counts by local day, only what ran, and all the money", () => {
    const [busy, quiet] = [createConversation("claude-opus-5-6").id, createConversation("claude-opus-5-6").id];
    const answer = (conversationId: string, createdAt: number, extra: object = {}) => addMessage({ conversationId, role: "assistant", contentMd: "x", createdAt, ...extra });
    answer(busy, at(5, 23, 59), { model: "claude-opus-5-6", tokensIn: 900, tokensOut: 100, costUsd: 2 });
    answer(busy, at(6, 0, 1), { model: "claude-haiku-5-5", tokensIn: 10, tokensOut: 5 });
    answer(quiet, at(6, 12)); // from before models were recorded
    answer(quiet, at(8, 0)); // the first moment after the period
    addMessage({ conversationId: quiet, role: "user", contentMd: "stopped", createdAt: at(6, 13), costUsd: 0.25 });
    const handoff = (provider: string, startedAt: number | null) => {
      const { id } = addDelegation({ id: crypto.randomUUID(), conversationId: quiet, provider, mode: "x", brief: "x" });
      updateDelegation(id, { startedAt, createdAt: at(6, 9), accessPath: "api", costUsd: 0.5 });
    };
    handoff("grok", at(7, 10));
    handoff("grok", null); // denied: it never ran
    handoff("council", at(7, 10));
    handoff("claude", at(7, 10)); // its cost is already on the message

    const h = usageHistory(at(5, 0), at(8, 0));
    expect(h.work).toHaveLength(5);
    expect(h.work).toEqual(expect.arrayContaining([{ day: "2026-11-05", key: "answers", count: 1 }, { day: "2026-11-07", key: "grok", count: 1 }]));
    expect(h.work.filter((w) => w.day === "2026-11-06").reduce((n, w) => n + w.count, 0)).toBe(2);
    expect(h.models).toContainEqual({ day: "2026-11-06", key: null, count: 1 });
    expect(h.topChats).toMatchObject([{ id: busy, answers: 2, handoffs: 0, tokens: 1015, paid: 2 }, { id: quiet, answers: 1, handoffs: 2, tokens: 0, paid: 0.75 }]);
    // The same money as the sum shown before a chat is deleted.
    const spender = createConversation("claude-opus-5-6").id;
    addMessage({ conversationId: spender, role: "assistant", contentMd: "x", costUsd: 1 });
    for (const provider of ["grok", "open", "claude"]) {
      const { id } = addDelegation({ id: crypto.randomUUID(), conversationId: spender, provider, mode: "x", brief: "x" });
      updateDelegation(id, { startedAt: Date.now(), accessPath: "api", costUsd: 0.5 });
    }
    expect(usageHistory(0, Date.now() + 1000).topChats.find((c) => c.id === spender)?.paid).toBe(chatSpend(spender));
    expect([h.hasEarlier, usageHistory(at(6, 0), at(8, 0)).hasEarlier]).toEqual([false, true]);
  });
});
