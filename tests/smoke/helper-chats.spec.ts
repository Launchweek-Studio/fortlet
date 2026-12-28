// One main chat for a project: it sends out helper chats, they report back, and a job can be undone. The stand-in for Claude, real files, in a throwaway folder.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { PRACTICE_PROJECTS } from "../../playwright.config";
import { deleteAllChats, signal, smokeData } from "./several-chats";

test.beforeEach(() => mkdirSync(PRACTICE_PROJECTS, { recursive: true }));
test.afterEach(() => {
  deleteAllChats();
  const db = new Database(join(smokeData, "fortlet.db"));
  for (const { id } of db.prepare("select id from projects").all() as { id: string }[]) rmSync(`/private/tmp/fortlet-${id.slice(0, 8)}`, { recursive: true, force: true });
  db.exec("pragma foreign_keys = on; delete from projects");
  db.close();
  rmSync(PRACTICE_PROJECTS, { recursive: true, force: true });
});
const say = async (page: Page, text: string) => { await expect(page.getByRole("button", { name: "Send" })).toBeVisible(); const box = page.getByRole("textbox", { name: "Message" }); await box.fill(text); await box.press("Enter"); };
const make = async (page: Page, name: string) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByRole("textbox", { name: "What do you want to call it?" }).fill(name);
  await page.getByRole("button", { name: "Make project" }).click();
  await expect(page.getByText("This is the main chat of your project")).toBeVisible();
  return (file: string) => join(PRACTICE_PROJECTS, name, file);
};

test("a wish becomes a card, a second one waits, the reports come back, and the job can be undone", async ({ page }) => {
  const file = await make(page, "Plant shop"), go = signal("helper");
  await say(page, `hand over Contact form: write form.html: <form>; run node check.js; wait for ${go}\nhand over Prices: write prices.html: 5; run bad.js`);
  const form = page.getByRole("region", { name: "Helper: Contact form" }), prices = page.getByRole("region", { name: "Helper: Prices" });
  await expect(form.getByRole("status")).toHaveText("Working");
  await expect(prices.getByRole("status")).toHaveText("Waits in line");
  await expect(prices).toContainText('Starts when "Contact form" is over.');

  await say(page, "How are you?"); // the main chat stays free
  await expect(page.getByText("A short answer.")).toBeVisible();
  await page.reload();
  await expect(form.getByRole("status")).toHaveText("Working"); // also for a page that came later
  writeFileSync(go, "");
  await expect(form.getByRole("status")).toHaveText("Done");
  await expect(form).toContainText("The page opens: node check.js ran without an error.");
  await expect(prices).toContainText("FAILED: bad.js ended with an error");
  await expect(page.getByText("Contact form went to a helper chat. Its card is further down")).toBeVisible();
  await expect(page.getByText("Working", { exact: true })).toHaveCount(0);
  rmSync(go);

  await page.getByRole("button", { name: "Memory page" }).click();
  const memory = page.getByRole("dialog", { name: "Memory page" });
  await expect(memory.getByRole("textbox", { name: /^Done/ })).toHaveValue(/Contact form\. Visitors can now[^]*Prices\./);
  await memory.getByRole("textbox", { name: /^Goal/ }).fill("A shop for rare plants");
  await memory.getByRole("button", { name: "Save" }).click();
  await expect(memory).toHaveCount(0);

  await form.getByRole("button", { name: "Undo this job" }).click();
  const list = page.getByRole("dialog", { name: "Undo this job" });
  await expect(list.getByRole("list", { name: "Files that change" })).toHaveText("form.html goes away");
  await list.getByRole("button", { name: "Undo" }).click();
  await expect(form.getByRole("status")).toHaveText("Done, then undone");
  expect([existsSync(file("form.html")), existsSync(file("prices.html"))]).toEqual([false, true]);

  await form.getByRole("link", { name: "Open" }).click(); // the helper is a normal chat
  await expect(page.getByText("You put 1 file back")).toBeVisible();
  await page.getByRole("link", { name: "Main chat", exact: true }).click();
  await expect(form).toBeVisible();
  await page.getByRole("button", { name: "Memory page" }).click();
  await expect(memory.getByRole("textbox", { name: /^Goal/ })).toHaveValue("A shop for rare plants");
  await expect(memory.getByRole("textbox", { name: /^Done/ })).toHaveValue(/The user undid changes of "Contact form"/);
});

test("a helper asks in the main chat, stop and do it here work, and the page is never stuck on working", async ({ page }) => {
  await make(page, "Asking shop");
  await say(page, "hand over Color: ask me");
  const color = page.getByRole("region", { name: "Helper: Color" });
  await expect(color.getByRole("status")).toHaveText("Needs you");
  await color.getByRole("button", { name: /^Blue/ }).click();
  await color.getByRole("button", { name: "Answer" }).click();
  await expect(color.getByRole("status")).toHaveText("Done");
  await expect(color).toContainText("it was not. No check was run.");

  await say(page, "hand over Quiet: no report");
  const quiet = page.getByRole("region", { name: "Helper: Quiet" });
  await expect(quiet.getByRole("link", { name: "Open and answer" })).toBeVisible();

  const never = signal("never");
  await say(page, `hand over Long: wait for ${never}`);
  const long = page.getByRole("region", { name: "Helper: Long" });
  await expect(long.getByRole("status")).toHaveText("Working");
  await long.getByRole("button", { name: "Stop" }).click();
  await expect(long.getByRole("status")).toHaveText("Stopped");
  await long.getByRole("button", { name: /Try again|Carry on/ }).click();
  await expect(long.getByRole("status")).not.toHaveText("Stopped");

  await say(page, `hand over Tiny: wait for ${never}`);
  const tiny = page.getByRole("region", { name: "Helper: Tiny" });
  await expect(tiny.getByRole("status")).toHaveText("Working");
  await tiny.getByRole("button", { name: "Do it here" }).click();
  await expect(page.getByText("Do it here: Tiny")).toBeVisible();
  await expect(tiny.getByRole("status")).toHaveText("Stopped");
  await expect(tiny).toContainText("You chose to have this done in the main chat.");
});
