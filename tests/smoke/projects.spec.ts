// Building in a project: make one, let the stand-in for Claude change files, undo, and bring it back. Real files, in a throwaway folder.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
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
  for (const path of [PRACTICE_PROJECTS, join(smokeData, "pick-folder")]) rmSync(path, { recursive: true, force: true });
});

const say = async (at: Page | Locator, text: string) => { const box = at.getByRole("textbox", { name: "Message" }); await expect(at.getByRole("button", { name: "Send" })).toBeVisible(); await box.fill(text); await box.press("Enter"); };
const make = async (page: Page, name: string) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByRole("textbox", { name: "What do you want to call it?" }).fill(name);
  await page.getByRole("button", { name: "Make project" }).click();
  await expect(page.getByRole("heading", { name: `What shall we build in ${name}?` })).toBeVisible();
  return (file: string) => join(PRACTICE_PROJECTS, name, file);
};
const pick = (folder: string) => writeFileSync(join(smokeData, "pick-folder"), `${folder}\n`);

test.use({ viewport: { width: 1280, height: 480 } }); // so low that a chat has to scroll
test("Claude builds in a new project, undo puts the files back, and bring it back undoes that", async ({ page }) => {
  const file = await make(page, "Plant shop");
  await expect(page.getByRole("button", { name: "Project Plant shop", exact: true })).toContainText("Builds freely");
  writeFileSync(file("mine.txt"), "mine");
  await say(page, "write index.html: <h1>Plants</h1>\nwrite style.css: h1 { color: green }");
  await page.getByText("2 files changed").click();
  await page.getByText("index.html new").click();
  await expect(page.getByLabel("What changed in index.html")).toContainText("+<h1>Plants</h1>");
  await say(page, "write index.html: <h1>Trees</h1>");
  await expect(page.getByText("1 file changed")).toBeVisible();
  writeFileSync(file("style.css"), "h1 { color: my own pink }");

  await page.getByRole("button", { name: "Undo from here" }).last().click();
  const list = page.getByRole("dialog", { name: "Undo from here" });
  await expect(list.getByRole("list", { name: "Files that change" })).toHaveText("index.html goes back to how it was");
  await list.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("You put 1 file back")).toBeVisible();
  const [button, box] = [await page.getByRole("button", { name: "Bring it back" }).boundingBox(), await page.getByRole("textbox", { name: "Message" }).boundingBox()];
  expect(button!.y + button!.height).toBeLessThan(box!.y); // not hidden behind the message box
  expect(readFileSync(file("index.html"), "utf8")).toBe("<h1>Plants</h1>\n");

  await page.getByRole("button", { name: "Bring it back" }).click();
  await page.getByRole("dialog", { name: "Bring it back" }).getByRole("button", { name: "Bring it back" }).click();
  await expect(page.getByText("You brought the changes to 1 file back")).toBeVisible();
  await expect(page.getByRole("button", { name: "Bring it back" })).toHaveCount(0);
  expect(readFileSync(file("index.html"), "utf8")).toBe("<h1>Trees</h1>\n");

  await page.reload(); // from the first message on: what the user changed stays
  await page.getByRole("button", { name: "Undo from here" }).first().click();
  await expect(list.getByRole("list", { name: "Files that change" })).toHaveText("index.html goes away");
  await expect(list.getByRole("list", { name: "Files that stay" })).toHaveText("style.css");
  writeFileSync(file("index.html"), "changed while the list was open");
  await list.getByRole("button", { name: "Undo" }).click();
  await expect(list.getByRole("alert")).toContainText("nothing was done yet");
  await expect(list).toContainText("There is nothing to put back");
  await list.getByRole("button", { name: "Close" }).click();
  expect(readFileSync(file("index.html"), "utf8")).toBe("changed while the list was open");
  expect([readFileSync(file("mine.txt"), "utf8"), readFileSync(file("style.css"), "utf8")]).toEqual(["mine", "h1 { color: my own pink }"]);
});

test("asking first shows each change before it happens, and Claude's own question has buttons", async ({ page }) => {
  const file = await make(page, "Careful shop");
  await page.getByRole("button", { name: "Project Careful shop", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /^Ask me first/ }).click();
  await expect(page.getByRole("button", { name: "Project Careful shop", exact: true })).toContainText("Asks first");
  await say(page, "write a.txt: one\nwrite b.txt: two");
  await expect(page.getByLabel("What Claude asks for")).toContainText("one");
  expect(existsSync(file("a.txt"))).toBe(false);
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByLabel("What Claude asks for")).toContainText("two");
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByText("I may not write b.txt.")).toBeVisible();
  await expect(page.getByText("1 file changed")).toBeVisible();
  expect([existsSync(file("a.txt")), existsSync(file("b.txt"))]).toEqual([true, false]);

  await say(page, "ask me");
  const question = page.getByRole("region", { name: "Question from Claude" });
  await expect(question.getByRole("button", { name: "Answer" })).toBeDisabled();
  await question.getByRole("button", { name: /^Blue/ }).click();
  await question.getByRole("button", { name: "Answer" }).click();
  await expect(page.getByText("You picked Blue.")).toBeVisible();
  await say(page, "ask me");
  await question.last().getByRole("textbox", { name: /^Something else/ }).fill("Bright pink");
  await question.last().getByRole("button", { name: "Answer" }).click();
  await expect(page.getByText("You picked Bright pink.")).toBeVisible();
  await page.reload();
  await expect(question.first()).toHaveText("Which color? Blue");

  await page.getByRole("button", { name: "Opus 5.6", exact: true }).click(); // only Claude answers in a project
  const models = page.getByRole("listbox", { name: "Models" }).getByRole("option");
  await expect(models).toHaveText([/^Fable 5.2/, /^Opus 5.6/, /^Sonnet 5.6/, /^Haiku 5.5/]);
  await page.getByRole("radio", { name: "ChatGPT, not ready" }).press("Space");
  await expect(page.getByText("In a project only Claude answers.")).toBeVisible();
  await page.keyboard.press("Escape");
  await say(page, "run out of credit");
  await expect(page.getByText("Half of it.")).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "credits" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Carry on with ChatGPT" })).toHaveCount(0);
});

test("open a folder that is already there, two chats in it take turns, and removing it from Fortlet keeps the files", async ({ page }) => {
  const mine = join(PRACTICE_PROJECTS, "Old shop");
  mkdirSync(mine);
  await page.goto("/");
  await page.getByRole("button", { name: "Open a folder" }).click(); // the window is closed again: nothing happens
  await expect(page.getByRole("button", { name: "Open a folder" })).toBeEnabled();
  pick(homedir());
  await page.getByRole("button", { name: "Open a folder" }).click();
  await expect(page.getByText("That folder holds everything on your account.")).toBeVisible();
  pick(mine);
  await page.getByRole("button", { name: "Open a folder" }).click();
  await expect(page.getByRole("heading", { name: "What shall we build in Old shop?" })).toBeVisible();

  const go = signal("project-turn");
  await say(page, `write first.txt: 1\nwait for ${go}`);
  await expect(page.getByText("So far.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo from here" })).toHaveCount(0);
  const project = page.getByRole("region", { name: "Project Old shop" });
  await project.getByRole("button", { name: "New chat in Old shop" }).click();
  await expect(page.getByRole("heading", { name: "What shall we build in Old shop?" })).toBeVisible();
  await say(page, "write second.txt: 2");
  await expect(page.getByText(/^Waiting in line/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/^Waiting in line/)).toBeVisible(); // also on a page that was opened later
  const remove = async () => { await project.hover(); await project.getByRole("button", { name: "Options for project Old shop" }).click(); await page.getByRole("menuitem", { name: "Remove from Fortlet…" }).click(); await project.getByRole("button", { name: "Remove", exact: true }).click(); };
  await remove();
  await expect(page.getByText("Claude is working in this project.")).toBeVisible();
  expect(existsSync(join(mine, "second.txt"))).toBe(false);
  writeFileSync(go, "");
  await expect(page.getByText("1 file changed")).toBeVisible();
  rmSync(go);
  await expect(project.getByRole("listitem")).toHaveCount(2);

  await remove();
  await expect(project).toHaveCount(0);
  await expect(page.getByText("write second.txt: 2")).toBeVisible(); // the chat is an ordinary one now
  await expect(page.getByRole("button", { name: "Undo from here" })).toHaveCount(0);
  expect([existsSync(join(mine, "first.txt")), existsSync(join(mine, "second.txt"))]).toEqual([true, true]);
  await say(page, "write third.txt: 3");
  await expect(page.getByText("I may not write third.txt.")).toBeVisible();
});
