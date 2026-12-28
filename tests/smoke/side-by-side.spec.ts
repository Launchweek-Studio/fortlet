// Several chats next to each other. Only the stand-in for Claude answers.
import { rmSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { deleteAllChats, holds, row, send, signal } from "./several-chats";

test.use({ viewport: { width: 1600, height: 900 } });
test.afterEach(() => deleteAllChats());

const panels = (page: Page) => page.locator("section[data-panel]");
const withText = (page: Page, text: string) => panels(page).filter({ hasText: text });
const box = (panel: Locator) => panel.getByRole("textbox", { name: "Message" });
const place = async (panel: Locator) => (await panel.boundingBox())!;
const start = async (page: Page, ...texts: string[]) => { await page.goto("/usage"); const ids: string[] = []; for (const t of texts) ids.push(await send(page, t)); for (const id of ids) await expect(row(page, id)).toContainText("New answer"); return ids; };
const turnOn = async (page: Page) => { await page.goto("/"); await page.getByRole("switch", { name: "Side by side" }).click(); await expect(page).toHaveURL(/\/side-by-side$/); await expect(panels(page).first()).toBeVisible(); };
const layout = async (page: Page, name: string) => { await page.getByRole("button", { name: "Layouts" }).click(); await page.getByRole("menuitem", { name }).click(); };

test("the switch puts chats next to each other, each with its own message box, and what belongs to all of them shows once", async ({ page }) => {
  const [first] = await start(page, "hello one");
  await row(page, first).click();
  await expect(page.getByText("A short answer.")).toBeVisible();
  await page.getByRole("switch", { name: "Side by side" }).click();
  await expect(panels(page)).toHaveCount(2);
  const one = withText(page, "hello one"), file = signal("side-new");
  await expect(one.getByText("A short answer.")).toBeVisible();
  await expect(page.getByRole("link", { name: /^Provider status/ })).toHaveCount(1);

  // A new chat in the empty panel: it stays in its panel, and what is typed meanwhile stays with it.
  const other = panels(page).filter({ hasNotText: "hello one" });
  await box(other).fill(`wait for ${file}`);
  await box(other).evaluate((el) => { el.dataset.same = "yes"; });
  await box(other).press("Enter");
  const two = withText(page, "wait for");
  await expect(two.getByText("So far.")).toBeVisible();
  await expect(box(two)).toHaveAttribute("data-same", "yes"); // the panel was not built again
  await box(two).pressSequentially("typing on");
  writeFileSync(file, "");
  await expect(two.getByText("So far. And the rest.")).toBeVisible();
  await holds(box(two), "typing on");
  await expect(box(two)).toBeFocused();
  await expect(page).toHaveTitle("Fortlet"); // both are on screen, so nothing is unread
  rmSync(file);

  await page.reload(); // the same chats in the same places
  await expect(panels(page)).toHaveCount(2);
  await expect(one.getByText("A short answer.")).toBeVisible();
  await expect(two.getByText("So far. And the rest.")).toBeVisible();
  await page.goto("/"); // Fortlet's own address leads here while the switch is on
  await expect(page).toHaveURL(/\/side-by-side$/);

  await box(one).click();
  await page.getByRole("switch", { name: "Side by side" }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${first}$`));
  await expect(page.getByText("hello one")).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/c/${first}$`));
  await page.goto("/side-by-side"); // a bookmark: off means one chat
  await expect(page).toHaveURL(new RegExp(`/c/${first}$`));
  await expect(panels(page)).toHaveCount(0);
});

test("a chat that finishes never takes the typing cursor, and each panel has its own Stop and its own approval", async ({ page }) => {
  await turnOn(page);
  await layout(page, "Three columns");
  await expect(panels(page)).toHaveCount(3);
  const files = [signal("cursor-a"), signal("cursor-b")];
  for (const words of [`wait for ${files[0]}`, `wait for ${files[1]}`, "ask a council"]) {
    const free = panels(page).filter({ hasText: "What can I help with?" }).first();
    await box(free).fill(words);
    await box(free).press("Enter");
    await expect(withText(page, words)).toHaveCount(1);
  }
  const [a, b, c] = [withText(page, files[0]), withText(page, files[1]), withText(page, "ask a council")];
  await expect(c.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(b.getByText("So far.")).toBeVisible();
  await box(b).click();
  await box(b).pressSequentially("I am here");
  writeFileSync(files[0], "");
  await expect(a.getByText("So far. And the rest.")).toBeVisible();
  await expect(box(b)).toBeFocused();
  await expect(b).toHaveAttribute("aria-current", "true");
  await c.getByRole("button", { name: "Approve" }).click();
  await expect(c.getByText("You said yes.")).toBeVisible();
  await b.getByRole("button", { name: "Stop" }).click();
  await expect(b.getByRole("button", { name: "Send" })).toBeVisible();
  await holds(box(b), "I am here");
  for (const f of files) { writeFileSync(f, ""); rmSync(f); }
});

test("drag chats in, move and resize panels with the mouse, and nothing in a panel is lost", async ({ page }) => {
  const [first, second, third] = await start(page, "hello one", "hello two", "hello three");
  await turnOn(page);
  await row(page, first).click(); // a click fills the empty panel
  await row(page, second).click();
  await expect(panels(page)).toHaveCount(2);
  const one = withText(page, "hello one"), two = withText(page, "hello two"), three = withText(page, "hello three");
  await expect(one.getByText("A short answer.")).toBeVisible();
  await expect(two.getByText("A short answer.")).toBeVisible();

  // Onto the message box on purpose: it is still a chat, not a file. The bottom edge means below.
  const at = await place(one);
  await row(page, third).dragTo(one, { targetPosition: { x: at.width / 2, y: at.height - 20 } });
  await expect(panels(page)).toHaveCount(3);
  await expect(three.getByText("A short answer.")).toBeVisible();
  const [p1, p3] = [await place(one), await place(three)];
  expect([Math.round(p1.x), p3.y > p1.y + p1.height]).toEqual([Math.round(p3.x), true]);

  // An attached file and unsent words survive being moved.
  await one.locator("input[type=file]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await box(one).fill("not sent yet");
  const before = await place(two);
  await one.locator("[draggable=true]").first().dragTo(two, { targetPosition: { x: before.width / 2, y: before.height / 2 } });
  await expect.poll(async () => Math.round((await place(one)).x)).toBe(Math.round(before.x));
  await expect(one.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
  await holds(box(one), "not sent yet");

  // A chat that is already open is moved, never opened twice.
  await row(page, third).dragTo(one, { targetPosition: { x: 10, y: before.height / 2 } });
  await expect(panels(page)).toHaveCount(3);
  await expect(three).toHaveCount(1);

  const line = page.getByRole("separator").first(), l = await place(line), w = (await place(two)).width;
  await page.mouse.move(l.x + l.width / 2, l.y + 100);
  await page.mouse.down();
  await page.mouse.move(l.x + l.width / 2 - 60, l.y + 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await place(two)).width - w)).toBe(-60);
  await page.mouse.move(l.x - 200, l.y + 100); // let go means let go
  expect(Math.round((await place(two)).width - w)).toBe(-60);
});

test("everything also works without a mouse", async ({ page }) => {
  const [first, second] = await start(page, "hello one", "hello two");
  await turnOn(page);
  await row(page, first).click();
  await row(page, second).click();
  const one = withText(page, "hello one"), two = withText(page, "hello two");
  await expect(two.getByText("A short answer.")).toBeVisible();
  await expect(box(two)).toBeFocused();
  await page.keyboard.press("Control+Meta+ArrowLeft");
  await expect(box(one)).toBeFocused();
  await page.keyboard.press("Control+Meta+ArrowLeft"); // there is nothing further left
  await expect(box(one)).toBeFocused();

  const menu = async (panel: Locator, ...keys: string[]) => { await expect(page.getByRole("menu")).toHaveCount(0); await panel.getByRole("button", { name: /^Panel menu/ }).focus(); await page.keyboard.press("Enter"); await expect(page.getByRole("menu").first()).toBeVisible(); for (const name of keys) { const item = page.getByRole("menuitem", { name, exact: true }); await item.focus(); await page.keyboard.press("Enter"); } };
  const [x1, x2] = [(await place(one)).x, (await place(two)).x];
  await menu(one, "Swap right");
  await expect.poll(async () => [(await place(one)).x, (await place(two)).x]).toEqual([x2, x1]);

  const width = (await place(one)).width;
  await menu(one, "Wider", "Wider"); // the menu stays open for a second step
  await page.keyboard.press("Escape");
  await expect.poll(async () => Math.round((await place(one)).width - width)).toBe(120);
  await page.getByRole("separator", { name: "Resize the panels on both sides" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round((await place(one)).width - width)).toBe(80);

  await menu(one, "Put next to…"); // two columns become two rows
  await page.getByRole("menuitem", { name: /^Below/ }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await place(one)).y - (await place(two)).y).toBeGreaterThan(200);

  await menu(one, "New chat below");
  await expect(panels(page)).toHaveCount(3);
  await expect(panels(page).filter({ hasText: "What can I help with?" }).getByRole("textbox", { name: "Message" })).toBeFocused();
  await menu(two, "Put next to…");
  await page.getByRole("menuitem", { name: /^Below Empty panel/ }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await place(two)).x).toBeGreaterThan(x1 - 1);
  await expect(panels(page)).toHaveCount(3);

  await expect(box(two)).toBeFocused(); // the cursor goes along with a moved panel, one frame later
  await one.getByRole("button", { name: /^Close panel/ }).focus();
  await page.keyboard.press("Enter");
  await expect(panels(page)).toHaveCount(2);
  await expect(row(page, first)).toBeVisible(); // closed, not deleted
  await page.keyboard.press("Control+Shift+O"); // the empty panel is the new chat
  await expect(panels(page)).toHaveCount(2);
});

test("ready-made layouts, the user's own ones, and a chat that is deleted", async ({ page }) => {
  const ids = await start(page, "hello one", "hello two", "hello three");
  await turnOn(page);
  await layout(page, "One big, two small");
  for (const id of ids) await row(page, id).click();
  await expect(panels(page).getByText("A short answer.")).toHaveCount(3);
  const big = (await place(withText(page, "hello one"))).width;

  await layout(page, "Save or edit my layouts");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name for the layout on screen").fill("Writing");
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.getByLabel("Rename Writing").fill("Writing day");
  await dialog.getByLabel("Rename Writing").press("Enter");
  await expect(dialog.getByLabel("Rename Writing day")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();

  await layout(page, "Two columns"); // one panel too few
  await expect(page.getByText(/One chat no longer has a panel\. Nothing was stopped/)).toBeVisible();
  await expect(panels(page)).toHaveCount(2);
  await page.reload();
  await layout(page, "Writing day");
  await expect(panels(page)).toHaveCount(3);
  await expect.poll(async () => Math.round((await place(withText(page, "hello one"))).width)).toBe(Math.round(big));

  await row(page, ids[0]).hover();
  await page.locator(`li:has(a[href="/c/${ids[0]}"])`).getByRole("button", { name: /^Options for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(withText(page, "hello one")).toHaveCount(0);
  await expect(panels(page)).toHaveCount(3);
  const empty = await panels(page).filter({ hasText: "What can I help with?" }).all(); // the deleted one, and the place "Two columns" had no chat for
  expect(Math.round(Math.max(...await Promise.all(empty.map(async (p) => (await place(p)).width))))).toBe(Math.round(big));

  await layout(page, "Save or edit my layouts");
  await dialog.getByRole("button", { name: "Delete Writing day" }).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Layouts" }).click();
  await expect(page.getByRole("menuitem", { name: "Writing day" })).toHaveCount(0);
});

test("a narrow window shows one chat, the hidden ones stay unread, and the layout comes back with the room", async ({ page }) => {
  const [first] = await start(page, "hello one");
  await turnOn(page);
  await row(page, first).click();
  const file = signal("narrow"), one = withText(page, "hello one"), other = panels(page).filter({ hasNotText: "hello one" });
  await other.locator("input[type=file]").setInputFiles({ name: "kept.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await box(one).fill(`wait for ${file}`);
  await box(one).press("Enter");
  await expect(one.getByText("So far.")).toBeVisible();
  await box(other).click();
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(one).toBeHidden();
  await expect(other).toBeVisible();
  await expect(page.getByText("Showing 1 of 2 panels.")).toBeVisible();
  writeFileSync(file, "");
  await expect(row(page, first)).toContainText("New answer");
  await expect(page).toHaveTitle("(1) Fortlet");
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(one.getByText("So far. And the rest.")).toBeVisible();
  await expect(page).toHaveTitle("Fortlet");
  await expect(other.getByRole("button", { name: "Remove kept.txt" })).toBeVisible();
  rmSync(file);
});

test("many panels scroll instead of shrinking, and nonsense in the browser's storage does not break the page", async ({ page }) => {
  await turnOn(page);
  for (let i = 0; i < 6; i++) await page.getByRole("button", { name: "Add a panel" }).click();
  await expect(panels(page)).toHaveCount(8);
  for (const p of await panels(page).all()) expect((await place(p)).width).toBeGreaterThanOrEqual(339);
  await page.evaluate(() => { for (const s of [localStorage, sessionStorage]) s.setItem("side-by-side-open", '{"layout":{"kind":"split","children":[]}}'); localStorage.setItem("side-by-side-saved", "5"); });
  await page.reload();
  await expect(panels(page)).toHaveCount(2);
  // A chat that was deleted while Fortlet was closed.
  const [first] = await start(page, "hello one");
  await row(page, first).click();
  await expect(withText(page, "hello one")).toHaveCount(1);
  deleteAllChats();
  await page.reload();
  await expect(panels(page).filter({ hasText: "What can I help with?" })).toHaveCount(2);
});

test("nothing unsent is lost when another chat is opened, another layout is chosen or the switch is turned off", async ({ page }) => {
  const [first, second] = await start(page, "hello one", "hello two");
  await turnOn(page);
  await row(page, first).click();
  const draft = panels(page).filter({ hasNotText: "hello" });
  await box(draft).fill("a long draft");
  await row(page, second).click(); // next to it, not over it
  await expect(panels(page)).toHaveCount(3);
  await expect(withText(page, "hello two")).toHaveCount(1);
  await expect(page.getByText("a long draft")).toHaveCount(1);
  await page.getByRole("button", { name: "Add a panel" }).click();
  await panels(page).filter({ hasText: "What can I help with?" }).filter({ hasNotText: "a long draft" }).locator("input[type=file]").setInputFiles({ name: "kept.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await expect(page.getByRole("button", { name: "Remove kept.txt" })).toBeVisible();
  await box(withText(page, "hello one")).click();
  await layout(page, "Two columns"); // no place for both
  await expect(page.getByText(/too few panels for the messages you have not sent/)).toBeVisible();
  await expect(panels(page)).toHaveCount(4);
  await layout(page, "Three columns"); // a chat makes room, the unsent ones stay
  await expect(panels(page)).toHaveCount(3);
  await expect(page.getByText("a long draft")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Remove kept.txt" })).toBeVisible();
  await box(withText(page, "a long draft")).click();
  await page.getByRole("switch", { name: "Side by side" }).click();
  await expect(page).toHaveURL(/\/$/);
  await holds(page.getByRole("textbox", { name: "Message" }), "a long draft");
  await page.getByRole("switch", { name: "Side by side" }).click(); // and back: the file waited in its panel
  await expect(page.getByText("a long draft")).toHaveCount(1);
  const waiting = panels(page).filter({ has: page.getByRole("button", { name: "Remove kept.txt" }) });
  await box(waiting).click();
  await page.getByRole("switch", { name: "Side by side" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Remove kept.txt" })).toBeVisible();
});

test("closing another panel leaves the cursor alone, a short panel keeps its buttons, and a press never makes a panel jump", async ({ page }) => {
  const ids = await start(page, "hello one", "hello two", "hello three");
  await turnOn(page);
  await layout(page, "Three columns");
  for (const id of ids) await row(page, id).click();
  const [one, two, three] = ["hello one", "hello two", "hello three"].map((t) => withText(page, t));
  for (const p of [one, two, three]) await expect(p.getByText("A short answer.")).toBeVisible();
  await box(three).click();
  await two.getByRole("button", { name: /^Close panel/ }).click();
  await expect(panels(page)).toHaveCount(2);
  await expect(box(three)).toBeFocused();

  // A file dropped on the conversation, not only on the message box.
  const files = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(["x"], "dropped.txt", { type: "text/plain" })); return d; });
  await one.getByText("A short answer.").dispatchEvent("drop", { dataTransfer: files });
  await expect(one.getByRole("button", { name: "Remove dropped.txt" })).toBeVisible();

  await page.setViewportSize({ width: 1600, height: 360 });
  await box(three).fill(Array(30).fill("a line").join("\n"));
  await expect(async () => { // the browser takes a moment to make its window smaller
    const send = await place(three.getByRole("button", { name: "Send" })), around = await place(three);
    expect(send.y + send.height).toBeLessThanOrEqual(around.y + around.height);
  }).toPass({ timeout: 3000 });
  await expect(three.getByRole("heading", { level: 2 })).toBeInViewport();

  await page.setViewportSize({ width: 1600, height: 900 });
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Add a panel" }).click();
  await box(one).click();
  const last = panels(page).filter({ hasText: "What can I help with?" }), xs = await Promise.all((await last.all()).map(async (p) => (await place(p)).x));
  const half = (await last.all())[xs.findIndex((x) => x < 1590 && x + 340 > 1600)];
  if (!half) throw new Error(`no half visible panel: ${xs}`);
  const was = await place(half);
  await page.mouse.move(was.x + 20, was.y + 200);
  await page.mouse.down();
  await expect(half).toHaveAttribute("aria-current", "true");
  expect((await place(half)).x).toBe(was.x);
  await page.mouse.up();
});
