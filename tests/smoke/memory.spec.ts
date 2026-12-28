// The memory folder in the real app: turn it on, say Keep on a card, and correct the page in Settings. Made-up notes in a throwaway folder.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { deleteAllChats, smokeData } from "./several-chats";

const root = realpathSync(mkdtempSync(join(tmpdir(), "fortlet-smoke-memory-")));
test.afterAll(() => {
  deleteAllChats();
  const db = new Database(join(smokeData, "fortlet.db"));
  db.exec("delete from settings where key like 'memory_%'");
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test("turn it on, keep a note from a chat, correct it, and a change from outside is not overwritten", async ({ page }) => {
  const folder = join(root, "AI memory"), note = () => readFileSync(join(folder, "About me.md"), "utf8");
  await page.goto("/settings");
  const memory = page.getByRole("region", { name: "Memory" });
  await memory.getByRole("textbox", { name: /Folder for the notes/ }).fill(folder);
  await memory.getByRole("button", { name: "Turn memory on" }).click();
  await expect(memory.getByRole("status")).toContainText("The memory is on.");

  await page.goto("/");
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill("note this: Prefers short answers");
  await box.press("Enter");
  const card = page.getByRole("region", { name: "Handoff to Memory" });
  await expect(card).toContainText("Needs your OK");
  await expect(card).toContainText("Prefers short answers");
  if (process.env.FORTLET_PICTURE) await page.screenshot({ path: join(process.env.FORTLET_PICTURE, "memory-card.png") });
  await card.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(card).toContainText("Saved");
  expect(note()).toContain("Prefers short answers");

  await page.goto("/settings");
  const mine = memory.getByRole("textbox", { name: "About me" });
  await expect(mine).toHaveValue(/Prefers short answers/);
  await mine.fill("Has a small plant shop.\nPrefers short answers.");
  await memory.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(note).toBe("Has a small plant shop.\nPrefers short answers.");

  writeFileSync(join(folder, "About me.md"), "Typed in Obsidian.");
  await mine.fill("Typed in Fortlet.");
  await memory.getByRole("button", { name: "Save", exact: true }).click();
  await expect(memory.getByRole("alert")).toContainText("changed meanwhile");
  expect(note()).toBe("Typed in Obsidian.");
  await page.reload();
  await mine.fill("Has a small plant shop.\nPrefers short answers.\n");
  await memory.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(note).toContain("plant shop");
  if (process.env.FORTLET_PICTURE) await memory.screenshot({ path: join(process.env.FORTLET_PICTURE, "memory-settings.png") });
});
