// The memory safeguard in Settings, against a pretend Ollama. No model is asked anything.
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { PRETEND_OLLAMA_PORT } from "../../playwright.config";
import { MODEL, pretendOllama } from "../pretend-server";

test("the memory safeguard is only offered for a model on this Mac, starts at medium, and the choice stays", async ({ page }) => {
  const db = new Database(join(process.cwd(), "data", "smoke-test", "fortlet.db"));
  const clear = () => db.exec("delete from settings where key like 'open_%'");
  const ollama = await pretendOllama(PRETEND_OLLAMA_PORT);
  try {
    clear();
    const guard = page.getByRole("combobox", { name: /^Memory safeguard/ });
    await page.goto("/settings");
    await expect(page.getByRole("radio", { name: /^Off/ })).toBeChecked();
    await expect(guard).toHaveCount(0);
    await page.getByRole("radio", { name: /^On this Mac/ }).check();
    await expect(guard).toHaveValue("medium");
    await expect(guard.getByRole("option")).toHaveText([
      "Off (never stops a model)", "Soft (stops when less than 4% is free for 10 seconds)",
      "Medium (stops when less than 7% is free for 5 seconds)", "Super strict (stops when less than 15% is free for 2 seconds)",
    ]);
    await page.getByRole("combobox", { name: /^Model/ }).selectOption(MODEL);
    await guard.selectOption("strict");
    await page.getByRole("button", { name: "Save open model" }).click();
    await expect(page.getByText(`Saved. Type @open to use ${MODEL}.`)).toBeVisible();
    await page.reload();
    await expect(guard).toHaveValue("strict");
    await page.getByRole("radio", { name: /^On Hugging Face's servers/ }).check();
    await expect(guard).toHaveCount(0);
    expect(ollama.sentTo("/api/chat")).toEqual([]);
  } finally {
    await ollama.close();
    clear();
    db.close();
  }
});
