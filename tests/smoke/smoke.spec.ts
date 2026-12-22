import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { PRETEND_OLLAMA_PORT } from "../../playwright.config";
import { handoffMarker } from "@/lib/handoff-marker";
import { deleteAllChats, row, send, signal, smokeData } from "./several-chats";
import { HOSTED, MODEL, pretendHuggingFace, pretendOllama } from "../pretend-server";

// Only a stand-in ever answers here (tests/pretend-claude.mjs), so nothing costs money or uses your plans.
test("the app opens, and its pages, the @ menu and the keyboard shortcuts work", async ({ page }) => {
  // Belt and braces: even if a key press went wrong, no message could leave the browser.
  await page.route("**/api/chat", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));

  await page.goto("/");
  const message = page.getByRole("textbox", { name: "Message" });
  await expect(message).toBeVisible();
  await expect(page.getByText("No conversations yet")).toBeVisible();

  // Typing @ offers the teammates. Tab picks the highlighted one.
  await message.pressSequentially("@gr");
  await expect(page.getByRole("option", { name: /@grok/ })).toBeVisible();
  await message.press("Tab");
  await expect(message).toHaveValue("@grok ");

  // Cmd+K (Ctrl+K) jumps to the search box.
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("textbox", { name: "Search conversations" })).toBeFocused();

  for (const name of ["Usage", "Providers", "Settings"]) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  }

  // Cmd+Shift+O (Ctrl+Shift+O) starts a new chat.
  await page.keyboard.press("Control+Shift+O");
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
});

test("the @ menu offers single models, and a name that is not on the list is not sent", async ({ page }) => {
  await page.goto("/");
  const message = page.getByRole("textbox", { name: "Message" });
  await message.pressSequentially("@ne");
  await expect(page.getByRole("option", { name: /@gemini:neon/ })).toBeVisible();
  await message.press("Tab");
  await expect(message).toHaveValue("@gemini:neon ");

  await message.fill("@gemini:nope hello");
  await message.press("Enter");
  await expect(page.getByText("There is no model called @gemini:nope")).toBeVisible();
  await expect(message).toHaveValue("@gemini:nope hello");
});

test("deleting a chat that spent money says how much first, and Keep keeps it, Delete anyway deletes it", async ({ page }) => {
  await page.goto("/"); // the app makes its database on first use
  const db = new Database(join(process.cwd(), "data", "smoke-test", "fortlet.db"));
  const clear = () => db.exec("pragma foreign_keys = on; delete from conversations where id like '00000000-%'");
  try {
    clear();
    const now = Date.now();
    for (const [id, title, cost] of [["00000000-0000-4000-8000-000000000001", "Paid chat", 1.234], ["00000000-0000-4000-8000-000000000002", "Free chat", null]] as const) {
      db.prepare("insert into conversations (id, title, model, created_at, updated_at) values (?, ?, 'claude-haiku-5-5', ?, ?)").run(id, title, now, now);
      db.prepare("insert into messages (id, conversation_id, role, content_md, cost_usd, created_at) values (?, ?, 'assistant', 'x', ?, ?)").run(`${id}-answer`, id, cost, now);
    }
    await page.reload();
    const askToDelete = async (title: string) => {
      await page.getByRole("button", { name: `Options for ${title}` }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
    };

    await askToDelete("Paid chat");
    await expect(page.getByText("This chat spent $1.23 on API credits. Are you sure you want to delete it?")).toBeVisible();
    await expect(page.getByRole("button", { name: "Keep" })).toBeFocused(); // a stray Enter must not delete it
    await page.getByRole("button", { name: "Keep" }).click();
    await expect(page.getByRole("link", { name: "Paid chat" })).toBeVisible();

    await askToDelete("Paid chat");
    await page.getByRole("button", { name: "Delete anyway" }).click();
    await expect(page.getByRole("link", { name: "Paid chat" })).toHaveCount(0);

    await askToDelete("Free chat");
    await expect(page.getByText("Delete this chat?")).toBeVisible();
    await expect(page.getByText("on API credits")).toHaveCount(0);
  } finally {
    clear();
    db.close();
  }
});

test("a picture from a website is never loaded by itself, the user's own attachments are, and the notices follow the truth", async ({ page }) => {
  const outside: string[] = [];
  page.on("request", (r) => { if (!/^(http:\/\/127\.0\.0\.1|data:|blob:)/.test(r.url())) outside.push(r.url()); });
  expect((await page.goto("/"))!.headers()["content-security-policy"]).toContain("frame-ancestors 'none'"); // and no website can show Fortlet inside itself
  const data = join(process.cwd(), "data", "smoke-test"), id = "00000000-0000-4000-8000-000000000003";
  mkdirSync(join(data, "uploads"), { recursive: true });
  const picture = join(data, "uploads", "dot.png");
  writeFileSync(picture, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  const db = new Database(join(data, "fortlet.db"));
  const clear = () => db.exec(`pragma foreign_keys = on; delete from conversations where id like '00000000-%'; delete from settings where key = 'claude_monthly_budget_usd'`);
  try {
    clear();
    db.prepare("insert into conversations (id, title, model, created_at, updated_at) values (?, 'Pictures', 'claude-haiku-5-5', 1, 1)").run(id);
    db.prepare("insert into artifacts (id, conversation_id, kind, name, path, mime, created_at) values ('00000000-dot', ?, 'upload', 'dot.png', ?, 'image/png', 1)").run(id, picture);
    const add = db.prepare("insert into messages (id, conversation_id, role, content_md, attachments_json, created_at) values (?, ?, ?, ?, ?, ?)");
    add.run("00000000-a", id, "user", "Look", JSON.stringify([{ id: "00000000-dot", name: "dot.png", mime: "image/png" }]), 1);
    add.run("00000000-b", id, "assistant", '![a chart](https://pictures.invalid/leak.png?secret=1) and <img src="https://pictures.invalid/html.png"> [![Watch it](https://pictures.invalid/t.png)](https://video.invalid/v)', null, 2);

    await page.goto(`/c/${id}`);
    await expect(page.getByRole("button", { name: "Open picture: a chart (pictures.invalid)" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Watch it" })).toHaveAttribute("href", "https://video.invalid/v"); // a picture that is a link stays a link
    await expect.poll(() => page.getByRole("img", { name: "dot.png" }).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    expect(outside).toEqual([]); // before the next step, where the browser lists the attempt it refuses
    // The lock itself, for anything the page might ever be tricked into showing.
    const blocked = await page.evaluate(() => new Promise<string>((done) => {
      document.addEventListener("securitypolicyviolation", (e) => done(e.blockedURI), { once: true });
      new Image().src = "https://pictures.invalid/lock.png";
    }));
    expect(blocked).toContain("pictures.invalid");

    // The budget was set to nothing in another tab: coming back to this one shows it.
    const usedUp = page.getByText("Claude's budget for this billing cycle is used up");
    await expect(usedUp).toHaveCount(0);
    db.prepare("insert into settings (key, value) values ('claude_monthly_budget_usd', '0')").run();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(usedUp).toBeVisible();
  } finally {
    clear();
    db.close();
  }
});

test("a picture that arrives late keeps the end of the chat in view, but never pulls the page away from what someone is reading", async ({ page }) => {
  await page.goto("/");
  deleteAllChats(); // also what a run that was cut off left behind
  const id = "00000000-0000-4000-8000-000000000005", picture = join(smokeData, "late.png"), now = Date.now();
  writeFileSync(picture, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  const db = new Database(join(smokeData, "fortlet.db"));
  db.prepare("insert into conversations (id, title, model, created_at, updated_at) values (?, 'Poster', 'claude-haiku-5-5', ?, ?)").run(id, now, now);
  db.prepare("insert into delegations (id, conversation_id, message_id, provider, mode, brief, status, created_at, started_at, finished_at) values ('00000000-card', ?, '00000000-d', 'chatgpt', 'image', ?, 'done', ?, ?, ?)").run(id, "A poster\n".repeat(40), now, now, now);
  db.prepare("insert into artifacts (id, conversation_id, delegation_id, kind, path, mime, created_at) values ('00000000-late', ?, '00000000-card', 'image', ?, 'image/png', ?)").run(id, picture, now);
  const add = db.prepare("insert into messages (id, conversation_id, role, content_md, created_at) values (?, ?, ?, ?, ?)");
  add.run("00000000-c", id, "user", "A line\n".repeat(60), now);
  add.run("00000000-d", id, "assistant", `${handoffMarker("00000000-card")}The end.`, now + 1);
  db.close();

  const chat = page.locator("[aria-live=polite]").locator(".."), image = page.getByRole("img", { name: "Image by ChatGPT" });
  const belowTheWindow = () => chat.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  const aFewFrames = () => page.evaluate(async () => { for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame); });
  const top = () => chat.evaluate((el) => el.scrollTop), pictureLoads = () => image.evaluate((el) => { el.dispatchEvent(new Event("load")); });
  const toTheEnd = async () => { await page.mouse.wheel(0, 5000); await expect.poll(belowTheWindow).toBe(0); await aFewFrames(); };
  let release = () => {};
  await page.route("**/api/artifacts/00000000-late", async (route) => { await new Promise<void>((go) => (release = go)); await route.continue(); });
  const open = async () => { await page.goto(`/c/${id}`, { waitUntil: "commit" }); await expect(page.getByText("The end.")).toBeVisible(); await expect.poll(belowTheWindow).toBe(0); await aFewFrames(); };
  const arrive = async () => { release(); await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1); await aFewFrames(); };
  try {
    await open();
    await arrive();
    expect(await belowTheWindow()).toBe(0);

    // The browser reports a scroll a moment late, and moves the page itself when a picture arrives further up. Neither is someone leaving the end.
    await image.evaluate((el) => { el.style.height = "600px"; el.dispatchEvent(new Event("load")); el.style.height = "900px"; });
    await aFewFrames();
    await chat.evaluate((el) => { el.scrollTop += 100; });
    await aFewFrames();
    await pictureLoads();
    expect(await belowTheWindow()).toBe(0);

    await open();
    await chat.hover();
    await page.mouse.wheel(0, -30); // even a small scroll up counts
    await expect.poll(belowTheWindow).toBe(30);
    const place = await top();
    await arrive();
    expect(await top()).toBe(place);
    await toTheEnd(); // further down than the chat was before the picture
    await page.mouse.wheel(0, -30);
    await expect.poll(belowTheWindow).toBe(30);
    const placeAfterPicture = await top();
    await image.evaluate((el) => { el.style.height = "600px"; });
    await pictureLoads();
    expect(await top()).toBe(placeAfterPicture);
    await toTheEnd(); // and back at the end, it follows again
    await image.evaluate((el) => { el.style.height = "900px"; });
    await pictureLoads();
    expect(await belowTheWindow()).toBe(0);

    await image.evaluate((el) => { el.style.height = ""; });
    await aFewFrames();
    const opened = await top();
    await page.getByText("What Claude asked for").click(); // it opens downwards, and stays where it is
    await aFewFrames();
    expect(await belowTheWindow()).toBeGreaterThan(80);
    await pictureLoads();
    expect(await top()).toBe(opened);
    await page.getByText("What Claude asked for").click(); // closed again: back at the end
    await aFewFrames();
    await image.evaluate((el) => { el.style.height = "600px"; });
    await pictureLoads();
    expect(await belowTheWindow()).toBe(0);
  } finally {
    deleteAllChats();
    rmSync(picture);
  }
});

test("a message that could not be sent goes back into the box, and survives coming back too early and a reload", async ({ page }) => {
  // Only the focus this test sends itself counts. The browser's own, on opening the page, could still be refreshing it when everything is cut off below.
  await page.addInitScript(() => window.addEventListener("focus", (e) => { if (e.isTrusted) e.stopImmediatePropagation(); }, true));
  await page.route("**/api/chat", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await page.goto("/");
  const message = page.getByRole("textbox", { name: "Message" });
  // Two at once and then another one: the browser empties its own list each time, so the files must have been copied by then.
  const attach = (...names: string[]) => page.locator("input[type=file]").setInputFiles(names.map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("x") })));
  await attach("notes.txt", "more.txt");
  await attach("last.txt");
  await expect(page.getByRole("list", { name: "Files to send" }).getByRole("listitem")).toHaveText(["notes.txt", "more.txt", "last.txt"]);
  await message.fill("A long message I do not want to type again");
  await message.press("Enter");
  await expect(page.getByText("Not sent. Check that Fortlet is running.")).toBeVisible();
  await expect(message).toHaveValue("A long message I do not want to type again");
  await expect(page.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
  await expect(page.getByText("What can I help with?")).toBeVisible(); // no half-sent message is left in the chat

  // The user goes to start Fortlet and comes back to this window before it is up.
  await page.route("**/*", (route) => route.abort());
  const asked = page.waitForEvent("requestfailed");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await asked;
  await page.waitForTimeout(500); // long enough for a refresh to have replaced the page
  await expect(message).toHaveValue("A long message I do not want to type again");

  await page.unrouteAll();
  await page.reload();
  await expect(message).toHaveValue("A long message I do not want to type again");
});

test("what is typed while a brand-new chat is being set up stays with that chat", async ({ page }) => {
  await page.goto("/");
  const db = new Database(join(process.cwd(), "data", "smoke-test", "fortlet.db")), id = "00000000-0000-4000-8000-000000000004";
  const clear = () => db.exec("pragma foreign_keys = on; delete from conversations where id like '00000000-%'");
  const message = page.getByRole("textbox", { name: "Message" });
  try {
    clear();
    db.prepare("insert into conversations (id, title, model, created_at, updated_at) values (?, 'Just started', 'claude-haiku-5-5', 1, 1)").run(id);
    // The reply only says which chat this is now. It is held back until more has been typed. No message leaves the browser.
    let reply = () => {};
    const typed = new Promise<void>((r) => (reply = r));
    await page.route("**/api/chat", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await typed;
      await route.fulfill({ json: { conversationId: id } });
    });
    await message.fill("First question");
    await message.press("Enter");
    await expect(message).toHaveValue("");
    await message.pressSequentially("Oh and");
    reply();
    await expect(page).toHaveURL(new RegExp(`/c/${id}$`));
    await expect(message).toHaveValue("Oh and");
    await page.keyboard.press("Control+Shift+O"); // a new chat
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
    await expect(message).toHaveValue("");
  } finally {
    clear();
    db.close();
  }
});

test("a browser that refuses to keep unsent text does not break the page", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "sessionStorage", { get() { throw new DOMException("refused", "SecurityError"); } }));
  await page.goto("/");
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill("Still here");
  await expect(message).toHaveValue("Still here");
});

// --- several chats at once, answered by the stand-in

// Sits between the browser and Fortlet, so a test can break the connection and count how many live ones there are.
async function wire() {
  const open = new Set<Socket>();
  let down = false, live = 0;
  const server = createServer((page) => {
    if (down) return void page.destroy();
    const app = connect(3199, "127.0.0.1");
    for (const s of [page, app]) { open.add(s); s.on("error", () => {}); s.on("close", () => { open.delete(s); page.destroy(); app.destroy(); }); }
    page.on("data", (d) => { if (d.toString("latin1").startsWith("GET /api/live")) live++; });
    page.pipe(app);
    app.pipe(page);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    live: () => live,
    cut: () => { down = true; for (const s of open) s.destroy(); },
    mend: () => { down = false; },
    close: () => { for (const s of open) s.destroy(); server.close(); },
  };
}

test("eight chats answer at once over one connection, the rest of Fortlet still works, and each chat says how it is doing", async ({ page, context }) => {
  const line = await wire(), files = Array.from({ length: 8 }, (_, i) => signal(`eight-${i}`));
  try {
    await page.goto(line.url);
    const ids: string[] = [];
    for (const file of files) ids.push(await send(page, `wait for ${file}`));
    for (const id of ids) await expect(row(page, id)).toContainText("Working");
    const second = await context.newPage(); // another tab of the same browser
    await second.goto(`${line.url}/c/${ids[0]}`);
    await expect(second.getByText("So far.")).toBeVisible();
    await expect(second.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(second).toHaveTitle("Fortlet");

    for (const name of ["Usage", "Settings"]) {
      await page.getByRole("link", { name, exact: true }).click();
      await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible({ timeout: 5000 });
    }
    expect(line.live()).toBe(1);

    for (const file of files) writeFileSync(file, "");
    await expect(second.getByText("So far. And the rest.")).toBeVisible();
    await second.bringToFront();
    await expect(row(second, ids[0])).not.toContainText("New answer"); // it is on screen, so it is read
    for (const id of ids.slice(1)) await expect(row(page, id)).toContainText("New answer");
    await expect(page).toHaveTitle("(7) Fortlet");
    await expect(row(page, ids[7])).toContainText("Pretend title"); // a name given while no page was on that chat

    await page.bringToFront();
    await row(page, ids[1]).click();
    await expect(page.getByText("So far. And the rest.")).toBeVisible();
    await expect(page).toHaveTitle("(6) Fortlet");
    await expect(second).toHaveTitle("(6) Fortlet");
    await page.reload();
    await expect(page).toHaveTitle("(6) Fortlet"); // remembered
  } finally {
    for (const file of files) writeFileSync(file, "");
    deleteAllChats();
    line.close();
    for (const file of files) rmSync(file, { force: true });
  }
});

for (const shared of [true, false]) {
  test(`a dropped connection mends itself and nothing is missed (${shared ? "one connection for the whole browser" : "a browser that refuses shared workers"})`, async ({ page }) => {
    if (!shared) await page.addInitScript(() => { window.SharedWorker = class { constructor() { throw new DOMException("refused", "SecurityError"); } } as unknown as typeof SharedWorker; });
    const line = await wire(), [one, two] = [signal("drop-one"), signal("drop-two")];
    const message = page.getByRole("textbox", { name: "Message" }), lost = page.getByText("The connection to Fortlet was lost.");
    try {
      await page.goto(line.url);
      await message.fill(`wait for ${one}`);
      await message.press("Enter");
      await expect(page).toHaveURL(/\/c\//);
      await expect(page.getByText("So far.")).toBeVisible();

      await page.reload(); // in the middle of the answer
      await expect(page.getByText("So far.")).toBeVisible();
      await expect(page.getByText("Thinking…")).toBeVisible(); // it must not look finished
      await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();

      line.cut();
      await expect(lost).toBeVisible();
      await expect(page.getByText("So far.")).toBeVisible();
      writeFileSync(one, ""); // it finishes while nobody is listening
      await page.waitForTimeout(500);
      line.mend();
      await expect(page.getByText("So far. And the rest.")).toHaveCount(1);
      await expect(lost).toHaveCount(0);

      await message.fill(`wait for ${two}`);
      await message.press("Enter");
      await expect(page.getByText("So far.", { exact: true })).toBeVisible();
      line.cut();
      await expect(lost).toBeVisible();
      line.mend();
      await expect(lost).toHaveCount(0);
      await expect(page.getByText("So far.", { exact: true })).toHaveCount(1); // picked up again, not written twice
      await page.getByRole("button", { name: "Stop" }).click();
      await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
      await expect(page.getByText("So far.", { exact: true })).toHaveCount(1);
      await expect(page.getByRole("alert").filter({ hasText: /\w/ })).toHaveCount(0);
    } finally {
      for (const file of [one, two]) writeFileSync(file, "");
      deleteAllChats();
      line.close();
      for (const file of [one, two]) rmSync(file, { force: true });
    }
  });
}

test("a chat that is not on screen says it needs the user's OK, and goes on when they give it", async ({ page }) => {
  try {
    await page.goto("/usage");
    const id = await send(page, "ask a council");
    await expect(row(page, id)).toContainText("Needs your OK");
    await expect(page).toHaveTitle("(1) Fortlet");
    await page.goto("/c/a-deleted-chat");
    await expect(page.getByText("This page does not exist")).toBeVisible();
    await expect(page).toHaveTitle("(1) Fortlet");
    await row(page, id).click();
    await page.getByText("What Claude asked for").click();
    await expect(page.getByText("Are otters clever?")).toBeVisible();
    await expect(page).toHaveTitle("(1) Fortlet"); // looking at it is not an answer
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("You said yes.")).toBeVisible();
    await expect(page).toHaveTitle("Fortlet");

    // A message that is refused after the user went to another chat is not lost.
    const message = page.getByRole("textbox", { name: "Message" });
    let refuse = () => {};
    const left = new Promise<void>((r) => (refuse = r));
    await page.route("**/api/chat", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await left;
      await route.fulfill({ status: 400, json: { error: "Refused for a test." } });
    });
    await message.fill("Do not lose me");
    await message.press("Enter");
    await page.getByRole("link", { name: "Usage", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Usage", level: 1 })).toBeVisible();
    refuse();
    await expect(page.getByText(/A message in another chat was not sent\..*Refused for a test\./)).toBeVisible();
    await row(page, id).click();
    await expect(message).toHaveValue("Do not lose me");
    await page.unrouteAll();

    const asking = await send(page, "ask a council");
    await expect(page).toHaveTitle("(1) Fortlet");
    await row(page, asking).hover();
    await page.locator(`li:has(a[href="/c/${asking}"])`).getByRole("button", { name: /^Options for/ }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page).toHaveTitle("Fortlet"); // a deleted chat no longer needs the user
  } finally {
    deleteAllChats();
  }
});

test("the open model is off until one is picked in Settings, and the choice stays when Ollama is closed", async ({ page }) => {
  await page.route("**/api/chat", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await page.goto("/");
  const db = new Database(join(process.cwd(), "data", "smoke-test", "fortlet.db"));
  const clear = () => db.exec("delete from settings where key like 'open_%'");
  const message = page.getByRole("textbox", { name: "Message" }), menu = page.getByRole("option", { name: /@open/ });
  const offered = async () => { await page.goto("/"); await message.fill(""); await message.pressSequentially("@o"); return menu.count(); };
  const ollama = await pretendOllama(PRETEND_OLLAMA_PORT);
  try {
    clear();
    expect(await offered()).toBe(0);
    await page.goto("/settings");
    await expect(page.getByRole("radio", { name: /^Off/ })).toBeChecked();
    expect(ollama.seen).toEqual([]); // while it is off, Ollama is left alone

    await page.getByRole("radio", { name: /^On this Mac/ }).check();
    const select = page.getByRole("combobox", { name: /^Model/ });
    await expect(select.getByRole("option")).toHaveText(["Choose a model…", `${MODEL} (5.2 GB)`]); // none is picked by itself
    await page.getByRole("button", { name: "Save open model" }).click();
    await expect(page.getByText("Not saved. Choose a model from the list first.")).toBeVisible();

    await expect(page.getByRole("link", { name: "Get more models in the Model library" })).toBeVisible();

    await select.selectOption(MODEL);
    await page.getByRole("button", { name: "Save open model" }).click();
    await expect(page.getByText(`Saved. Type @open to use ${MODEL}.`)).toBeVisible();
    expect(await offered()).toBe(1);

    await ollama.close();
    await page.goto("/settings");
    await expect(page.getByText(/^Ollama is not (running|installed)/).last()).toBeVisible();
    await expect(select).toHaveValue(MODEL);

    // On Hugging Face's servers: where the text goes, the prices and the cap are all shown before anything is saved.
    const hub = await pretendHuggingFace(PRETEND_OLLAMA_PORT);
    try {
      await page.getByRole("radio", { name: /^On Hugging Face's servers/ }).check();
      await expect(page.getByText(/leaves this Mac: it goes to Hugging Face, OpenRouter and the company that runs the model/)).toBeVisible();
      await expect(page.getByRole("link", { name: "make one on this page" })).toHaveAttribute("href", /tokenType=fineGrained/);
      await expect(select.getByRole("option")).toHaveText(["Choose a model…", `${HOSTED} ($2.00 in, $4.00 out)`]);
      const cap = page.getByRole("spinbutton", { name: /^Open model monthly cap/ });
      await expect(cap).toHaveValue("5");
      await select.selectOption(HOSTED);
      await cap.fill("0");
      await page.getByRole("button", { name: "Save open model" }).click();
      await expect(page.getByText(`Saved. Type @open to use ${HOSTED}.`)).toBeVisible();
      await page.reload();
      await expect(select).toHaveValue(HOSTED);
      await expect(cap).toHaveValue("0");
      await page.goto("/usage");
      await expect(page.getByText("Open model spend on Hugging Face")).toBeVisible();
      expect(new Set(hub.seen.map((s) => s.path))).toEqual(new Set(["/v1/models"])); // only the free list was read
      expect(hub.seen.some((s) => s.headers.authorization)).toBe(false);
    } finally {
      await hub.close();
    }
    await page.goto("/settings");
    await page.getByRole("radio", { name: /^On this Mac/ }).check();
    await expect(select).toHaveValue(MODEL); // each place keeps its own choice

    await page.getByRole("radio", { name: /^Off/ }).check();
    await page.getByRole("button", { name: "Save open model" }).click();
    await expect(page.getByText("Saved. The open model is off.")).toBeVisible();
    expect(await offered()).toBe(0);
    expect(ollama.sentTo("/api/chat")).toEqual([]);
  } finally {
    await ollama.close().catch(() => {});
    clear();
    db.close();
  }
});

test("a typing mistake in the teammate list is refused, and what was typed stays", async ({ page }) => {
  await page.goto("/settings");
  const list = page.getByRole("textbox", { name: "config/providers.yaml" }), typed = `${await list.inputValue()}\n# a long edit by hand\nbroken: [\n`;
  await list.fill(typed);
  await page.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByText(/^Not saved\./)).toBeVisible();
  await expect(list).toHaveValue(typed);
});

test("an answer shows up in the usage history under its model, and the period can be changed", async ({ page }) => {
  try {
    await page.goto("/settings");
    const id = await send(page, "hello");
    await expect(row(page, id)).toContainText("New answer");
    await page.goto("/usage");
    await expect(page.getByRole("img", { name: /^Claude's answers by model: Haiku 5\.5 1\./ })).toBeVisible();
    await expect(page.getByRole("row").filter({ has: page.locator(`a[href="/c/${id}"]`) })).toBeVisible();
    await page.getByRole("link", { name: "7 days" }).click();
    await expect(page.getByRole("link", { name: "7 days" })).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("link", { name: "Earlier" })).toHaveCount(0); // nothing older to see
    await page.goto("/usage?days=7&back=1");
    await expect(page.getByText("Nothing in these 7 days.")).toHaveCount(2);
    await page.getByRole("link", { name: "Later" }).click();
    await expect(page.getByRole("img", { name: /^Who did the work/ })).toBeVisible();
    for (const odd of ["?days=x&back=-4", "?days=7&days=30&back=1e99", "?back=abc"]) {
      await page.goto(`/usage${odd}`);
      await expect(page.getByRole("heading", { name: "Usage", level: 1 })).toBeVisible();
    }
  } finally {
    deleteAllChats();
  }
});
