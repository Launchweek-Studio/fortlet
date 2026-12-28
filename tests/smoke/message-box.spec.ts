// Names inside the message, and the menu with models, thinking levels and the council. All AIs are stand-ins.
import { expect, test, type Page } from "@playwright/test";
import { deleteAllChats, holds } from "./several-chats";

test.beforeEach(deleteAllChats);
const boxOf = (page: Page) => page.getByRole("textbox", { name: "Message" });
const answers = (page: Page) => page.locator("[aria-live=polite]").first();
const switcher = (page: Page) => page.locator("form button[aria-haspopup=dialog]");

test("a name becomes a chip only when it is picked, goes in one piece, and is sent as plain text", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const box = boxOf(page), chips = box.locator("[data-tag]"), offer = page.getByRole("option");
  await box.pressSequentially("My gemini ring, and neon");
  await expect(offer).toHaveText([/^Neon/]);
  await box.press("Escape");
  await expect(offer).toHaveCount(0);
  await expect(chips).toHaveCount(0); // written as words, so it stays words

  await box.fill("");
  await box.pressSequentially("Ask neon");
  await box.press("Tab");
  await expect(chips).toHaveText(["Neon"]);
  await holds(box, "Ask @gemini:neon ");
  await box.press("Backspace");
  await box.press("Backspace");
  await holds(box, "Ask ");
  await box.press("ControlOrMeta+z");
  await holds(box, "Ask @gemini:neon");
  await box.pressSequentially(" and the coun");
  await offer.filter({ hasText: "Council" }).click();
  await holds(box, "Ask @gemini:neon and the @all ");

  // Several lines at once, as dictation writes them, over what is selected.
  await box.press("ControlOrMeta+a");
  await page.keyboard.insertText("one\ntwo\n\n@grok four");
  await holds(box, "one\ntwo\n\n@grok four");
  await expect(chips).toHaveText(["Grok"]);

  // Back from another place on the page, the writing goes on where it stopped. A click goes where it lands.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(box).not.toBeFocused();
  await box.focus();
  await page.keyboard.type("!");
  await holds(box, "one\ntwo\n\n@grok four!");
  await page.keyboard.press("ControlOrMeta+k");
  await box.click({ position: { x: 11, y: 14 } });
  await page.keyboard.type("At ");
  await holds(box, "At one\ntwo\n\n@grok four!");

  await box.fill("@grok hello"); // typed the old way
  await expect(chips).toHaveText(["Grok"]);
  await page.reload();
  await holds(box, "@grok hello"); // an unsent message comes back with its chip
  await expect(chips).toHaveText(["Grok"]);
  await box.press("Enter");
  const sent = answers(page).locator("[data-tag]");
  await expect(sent).toHaveText(["Grok"]);
  await expect(answers(page).getByText("A short answer.")).toBeVisible();
  await sent.locator("..").evaluate((el) => getSelection()!.selectAllChildren(el));
  await page.keyboard.press("ControlOrMeta+c");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("@grok hello");
});

test("the menu works with the keyboard alone, and the thinking level is used and stays with the chat", async ({ page }) => {
  await page.goto("/");
  const menu = page.getByRole("dialog", { name: "Who answers" }), search = menu.getByRole("combobox", { name: "Search models" });
  await expect(switcher(page)).toHaveText("Opus 5.6");
  await switcher(page).press("Enter");
  await expect(search).toBeFocused();
  await search.pressSequentially("son");
  await expect(menu.getByRole("option")).toHaveText([/^Sonnet 5.6/]);
  await search.press("Enter");
  await expect(menu).toBeHidden();
  await expect(boxOf(page)).toBeFocused();
  await expect(switcher(page)).toHaveText("Sonnet 5.6");

  await switcher(page).press("Enter");
  const levels = menu.getByRole("radiogroup", { name: "Thinking level" });
  await expect(levels.getByRole("radio")).toHaveCount(5);
  await expect(levels.getByRole("radio", { name: "Medium" })).toBeChecked();
  await levels.getByRole("radio", { name: "Medium" }).press("ArrowDown");
  await expect(levels.getByRole("radio", { name: "High", exact: true })).toBeChecked();
  await page.keyboard.press("Enter");
  await expect(switcher(page)).toHaveText("Sonnet 5.6High");
  await boxOf(page).fill("which model");
  await boxOf(page).press("Enter");
  await expect(page.getByText("Asked for claude-sonnet-5-6, thinking high.")).toBeVisible();
  await expect(page).toHaveURL(/\/c\//);
  await page.reload();
  await expect(switcher(page)).toHaveText("Sonnet 5.6High");

  // Escape goes back to the button and changes nothing. A press on the button closes the menu too.
  await switcher(page).press("Enter");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(switcher(page)).toBeFocused();
  await switcher(page).click();
  await expect(menu).toBeVisible();
  await switcher(page).click();
  await expect(menu).toBeHidden();

  // The quick key, and a favourite that is still there next time.
  await switcher(page).click();
  await menu.getByRole("button", { name: "Sonnet 5.6 is a favourite" }).click();
  await page.keyboard.press("Alt+Digit4");
  await expect(switcher(page)).toHaveText("Haiku 5.5"); // at its usual level
  await page.reload();
  await switcher(page).click();
  await menu.getByRole("radio", { name: "Favourites" }).press("Space");
  await expect(menu.getByRole("option")).toHaveText([/^Sonnet 5.6/]);

  // Gemini's levels come from its own tool.
  await menu.getByRole("radio", { name: "Gemini" }).press("Space");
  await menu.getByRole("option", { name: "Gemini Neon" }).click();
  await page.getByRole("button", { name: "Carry on" }).click();
  await switcher(page).click();
  await expect(levels.getByRole("radio")).toHaveCount(4);
  await expect(levels.getByRole("radio", { name: "High usual" })).toBeChecked();
});

test("a council: pick who sits in it, say yes, and the verdict stands above everyone's own answer", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 }); // also in a narrow window
  await page.goto("/");
  const menu = page.getByRole("dialog", { name: "Who answers" }), log = answers(page);
  await switcher(page).click();
  await menu.getByRole("radio", { name: "Council" }).press("Space");
  await expect(menu.getByText("Council of 4")).toBeVisible();
  await menu.getByRole("checkbox", { name: /^Gemini/ }).press("Space");
  await expect(menu.getByText("Council of 3")).toBeVisible();
  await menu.getByRole("button", { name: "Ask the council" }).click();
  await expect(switcher(page)).toHaveAttribute("title", /^The council answers: Claude, ChatGPT, Grok\./);
  await boxOf(page).fill("Are otters clever?");
  await boxOf(page).press("Enter");
  await expect(log.locator("[data-tag]")).toHaveText(["Council"]);
  await expect(log.getByText("A council of 3 asks several AIs at once.")).toBeVisible();
  await log.getByRole("button", { name: "Approve" }).click();
  await expect(log.getByText("3 answers, Claude Opus 5.6 sums up")).toBeVisible();
  const whole = async () => {
    const seats = log.getByRole("region", { name: /in the council$/ });
    await expect(seats).toHaveText([/^Claude.*A short answer\./, /^ChatGPT.*Stand-in ChatGPT answer\./, /^Grok/]);
    const verdict = (await log.getByText("Yes, they are.").boundingBox())!, first = (await seats.first().boundingBox())!;
    expect(verdict.y).toBeLessThan(first.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
    await seats.nth(1).getByRole("button").click();
    await expect(seats.nth(1).getByText(/^Answered in .* on its plan$/)).toBeVisible();
  };
  await whole();
  await page.reload();
  await whole();

  // One name in a message asks only that one. Picking a model ends the council.
  await expect(switcher(page)).toContainText("Council");
  await boxOf(page).fill("@claude hello");
  await boxOf(page).press("Enter");
  await expect(log.getByText("A short answer.").last()).toBeVisible();
  await expect(log.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await switcher(page).click();
  await menu.getByRole("radio", { name: "Claude" }).press("Space");
  await menu.getByRole("option", { name: "Claude Opus 5.6" }).click();
  await expect(switcher(page)).toHaveText("Opus 5.6");
});

test("side by side, each chat keeps its own model, level and council", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 850 });
  await page.goto("/");
  await page.getByRole("switch", { name: "Side by side" }).click();
  const panels = page.locator("section[data-panel]");
  await expect(panels).toHaveCount(2);
  const [left, right] = [panels.nth(0), panels.nth(1)], menu = page.getByRole("dialog", { name: "Who answers" });
  await switcher(page).nth(0).click();
  await menu.getByRole("radio", { name: "Max", exact: true }).press("Space");
  await page.keyboard.press("Enter");
  await switcher(page).nth(1).click();
  await menu.getByRole("radio", { name: "Council" }).press("Space");
  await menu.getByRole("button", { name: "Ask the council" }).click();
  await expect(left.locator("form")).toContainText("Opus 5.6Max");
  await expect(right.locator("form")).toContainText("Council");
  for (const [panel, words] of [[left, "which model"], [right, "@claude which model"]] as const) {
    await panel.getByRole("textbox", { name: "Message" }).fill(words);
    await panel.getByRole("textbox", { name: "Message" }).press("Enter");
  }
  await expect(left.getByText("Asked for claude-opus-5-6, thinking max.")).toBeVisible();
  await expect(right.getByText("Asked for claude-opus-5-6.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(left.locator("form")).toContainText("Opus 5.6Max");
  await expect(right.locator("form")).toContainText("Council");
  await right.getByRole("textbox", { name: "Message" }).pressSequentially("ask gemini");
  await expect(right.getByRole("option", { name: /^Gemini/ })).toBeVisible();
});

test("an AI that is not ready says what to do, and without Claude no council is offered", async ({ page }) => {
  await page.route("**/api/providers/health", (route) => route.fulfill({ json: [
    { id: "claude", name: "Claude", path: "", level: "fail", detail: "there is no Anthropic API key", fix: "Make a key" },
    { id: "chatgpt", name: "ChatGPT", path: "", level: "ok", detail: "ready" },
  ] }));
  await page.goto("/");
  const menu = page.getByRole("dialog", { name: "Who answers" });
  await switcher(page).click();
  await expect(menu.getByText("there is no Anthropic API key")).toBeVisible();
  await expect(menu.getByRole("radio", { name: "Claude, not ready" })).toBeChecked();
  await expect(menu.getByRole("radio", { name: "Council" })).toHaveCount(0);
  await expect(menu.getByRole("radio", { name: "ChatGPT", exact: true })).toHaveCount(1);
});
