// Switching AI in the middle of a chat, on the screen. Claude, ChatGPT and Gemini are all stand-ins.
import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { deleteAllChats, holds, signal } from "./several-chats";

test.beforeEach(deleteAllChats);

test("Claude, then ChatGPT, then Gemini for one message, then Claude until its credit is gone and on with ChatGPT", async ({ page }) => {
  const box = page.getByLabel("Message", { exact: true }), log = page.locator("[aria-live=polite]"), question = page.getByRole("group").filter({ hasText: "will get the text of this chat" });
  const menu = (name: string) => page.getByRole("button", { name, exact: true });
  const send = async (text: string) => { await box.fill(text); await box.press("Enter"); };
  const pickChatGPT = async () => {
    await menu("Opus 5.6").click();
    await page.getByRole("radio", { name: "ChatGPT" }).press("Space");
    await expect(page.getByText("Only Claude has the team")).toBeVisible();
    await page.getByRole("option", { name: "ChatGPT, its usual model" }).click();
  };
  await page.goto("/");
  await send("My dog is called Biscuit.");
  await expect(log.getByText("A short answer.")).toBeVisible();
  await expect(log.getByText("Claude Opus 5.6")).toBeVisible();

  // The question comes first, and "Not now" changes nothing.
  await pickChatGPT();
  await expect(question).toContainText("ChatGPT will get the text of this chat, including anything Claude quoted from files you attached. Carry on?");
  await question.getByRole("button", { name: "Not now" }).click();
  await expect(question).toBeHidden();
  await pickChatGPT();
  await question.getByRole("button", { name: "Carry on" }).click();
  await expect(menu("ChatGPT")).toBeVisible();
  await send("What is my dog called?");
  await expect(log.getByText("Stand-in ChatGPT answer.")).toBeVisible();
  await expect(log.getByText("ChatGPT received all 3 messages.")).toBeVisible();
  await page.reload();
  await expect(log.getByText("ChatGPT received all 3 messages.")).toBeVisible();
  await expect(log.getByText("ChatGPT", { exact: true })).toBeVisible();

  // One message for another AI: asked about when it is sent, and the menu stays.
  await box.pressSequentially("@");
  await expect(page.getByRole("option")).toHaveText([/^Gemini.*Answers this one message/, /^Claude.*Answers this one message/]);
  await send("@grok hello");
  await expect(page.getByRole("alert").filter({ hasText: "only Claude can bring in Grok" })).toBeVisible();
  await holds(box, "@grok hello");
  await send("@gemini which camera?");
  await expect(question).toContainText("Gemini will get the text of this chat");
  await holds(box, "@gemini which camera?"); // not sent yet
  await question.getByRole("button", { name: "Carry on" }).click();
  await expect(log.getByText("Gemini received all 5 messages.")).toBeVisible();
  await expect(menu("ChatGPT")).toBeVisible();

  // Back to Claude without a question. Its credit runs out halfway, and ChatGPT goes on with the same message.
  await menu("ChatGPT").click();
  await page.getByRole("radio", { name: "Claude" }).press("Space");
  await page.getByRole("option", { name: "Claude Opus 5.6" }).click();
  await expect(menu("Opus 5.6")).toBeVisible();
  await send("Now run out of credit");
  await expect(log.getByText("Claude received the 4 messages it missed.")).toBeVisible();
  await page.getByRole("button", { name: "Carry on with ChatGPT" }).click();
  await expect(log.getByText("Stand-in ChatGPT answer.")).toHaveCount(2);
  await expect(log.getByText("Now run out of credit")).toHaveCount(1);
  await expect(log.getByText("Half of it.")).toBeVisible();
  await expect(menu("ChatGPT")).toBeVisible();
  await send("@grok hello"); // another problem does not bring that button back
  await expect(page.getByRole("alert").filter({ hasText: "only Claude can bring in Grok" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Carry on with ChatGPT" })).toBeHidden();
});

test("Claude's safety check stops the picked model: the answer shows who really wrote it, and the next one is the picked model's again", async ({ page }) => {
  const box = page.getByLabel("Message", { exact: true }), log = page.locator("[aria-live=polite]");
  const line = log.getByText("Claude's safety check stopped Opus 5.6, so Opus 4.8 took over, for this answer only.");
  const send = async (text: string) => { await box.fill(text); await box.press("Enter"); };
  const shows = async () => {
    await expect(log.getByText("Claude Opus 4.8", { exact: true })).toBeVisible();
    await expect(line).toBeVisible();
    await expect(log.getByText("The first half.")).toBeVisible();
    await expect(log.getByText("Taken back.")).toHaveCount(0);
  };
  const end = signal("stopped");
  await page.goto("/");
  await send(`get stopped until ${end}`);
  await expect(log.getByText("The second half.")).toBeVisible();
  await shows(); // while it is still being written
  await page.reload();
  await shows(); // and on a page that opens in the middle of it
  writeFileSync(end, "");
  await expect(log.getByText("The second half. The end.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  await shows();
  await page.reload();
  await shows();

  await expect(page.getByRole("button", { name: "Opus 5.6", exact: true })).toBeVisible(); // the menu never moved
  await send("which model");
  await expect(log.getByText("Asked for claude-opus-5-6.")).toBeVisible();
  await expect(log.getByText("Claude Opus 5.6", { exact: true })).toHaveCount(1);
  await expect(line).toHaveCount(1);
});
