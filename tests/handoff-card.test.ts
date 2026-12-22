// What a card says a handoff cost.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("@/app/actions", () => ({ answerHandoffApproval: () => {}, cancelHandoff: () => {} }));

import { HandoffCardView } from "@/components/handoff-card";
import type { HandoffCard } from "@/lib/db/queries";

test("a tool that was never installed is not called signed out", () => {
  const label = (error: string) => renderToStaticMarkup(createElement(HandoffCardView, { card: { id: "1", provider: "gemini", mode: "research", status: "failed", needsLogin: true, error, brief: "Hi", imageIds: [], citations: [], createdAt: 1, startedAt: 1, finishedAt: 2 } as unknown as HandoffCard }));
  expect(label("Gemini (Antigravity CLI) is not installed. The Providers page shows how to set it up.")).toContain("Not installed");
  expect(label('Gemini (Antigravity CLI) is signed out. Fix: run "agy login" in Terminal.')).toContain("Signed out");
});

test.each([
  [0.0000113, false, "on Hugging Face, less than $0.0001<"], // a real question cost this, and $0.0000 looked free
  [0.00002, true, "on Hugging Face, less than $0.0001 (estimate)<"],
  [0.0001, false, "on Hugging Face, $0.0001<"],
  [0.0012, true, "on Hugging Face, about $0.0012 (estimate)<"],
  [0.75, false, "on Hugging Face, $0.75<"],
  [0, false, "on Hugging Face<"],
])("a cost of %d (estimated: %s)", (costUsd, costEstimated, words) => {
  const card = { id: "1", provider: "open", mode: "text_job", status: "done", model: "acme/river-8b", accessPath: "api", costUsd, costEstimated, brief: "Hi", imageIds: [], citations: [], createdAt: 1, startedAt: 1, finishedAt: 2 };
  expect(renderToStaticMarkup(createElement(HandoffCardView, { card: card as unknown as HandoffCard }))).toContain(words);
});

test("a card that waits for the user's OK in a project shows all of it, with nothing to scroll in a box", () => {
  const card = { id: "1", provider: "project", mode: "command", status: "needs_approval", brief: "line\n".repeat(60), note: "OK?", imageIds: [], citations: [], createdAt: 1 };
  const box = /<pre[^>]*>/.exec(renderToStaticMarkup(createElement(HandoffCardView, { card: card as unknown as HandoffCard })))![0];
  expect(box).not.toMatch(/max-h|overflow/);
});
