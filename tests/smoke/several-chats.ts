// Shared by the browser tests that run several chats at once. The stand-in for Claude answers (tests/pretend-claude.mjs).
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import Database from "better-sqlite3";

export const smokeData = join(process.cwd(), "data", "smoke-test");
// Each test names files here. An answer told to wait for one ends when that file appears.
export const signal = (name: string) => join(smokeData, `${name}-${process.pid}-${Date.now()}`);
export const send = (page: Page, text: string) => page.evaluate(async (words) => {
  const res = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: words, model: "claude-haiku-5-5" }) });
  return (await res.json()).conversationId as string;
}, text);
// What is written in a message box, with each name as the @tag that is sent. A chip shows only its name.
export const holds = (box: Locator, text: string) => expect.poll(() => box.evaluate((el) => {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const chip of copy.querySelectorAll<HTMLElement>("[data-tag]")) chip.replaceWith(`@${chip.dataset.tag}`);
  return copy.textContent!.replaceAll("\u200b", "");
})).toBe(text);
export const row = (page: Page, id: string) => page.locator(`nav[aria-label="Conversations"] a[href="/c/${id}"]`);
export const deleteAllChats = () => { const db = new Database(join(smokeData, "fortlet.db")); db.exec("pragma foreign_keys = on; delete from conversations"); db.close(); };
