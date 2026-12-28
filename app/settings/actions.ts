"use server";

import { existsSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { setSetting } from "@/lib/db/queries";
import { MODEL_IDS } from "@/lib/models";
import { activeOpenModel, loadProvidersConfig, providersProblem } from "@/lib/orchestrator/prompt";
import { checkFile, lookUp, searchModels, startDownload } from "@/lib/providers/add-model";
import { ownClaude, PAYS_BY_USE, PLAN } from "@/lib/own-claude";
import { hostedModels } from "@/lib/providers/hugging-face";
import { localModels, PlainProblem } from "@/lib/providers/ollama";
import { forgetProviderStatus } from "@/lib/providers/status";
import { GUARD_LEVELS, OPEN_PLACES, savedOpenModel, vaultPath } from "@/lib/settings";

export interface Saved { ok: boolean; text: string }

const LABELS: Record<string, string> = {
  claude_runs_on: "How Claude runs",
  claude_monthly_budget_usd: "Claude monthly budget (a number, 0 or more)",
  grok_monthly_cap_usd: "Grok monthly cap (a number, 0 or more)",
  billing_cycle_start_day: "Billing cycle start day (a whole number from 1 to 28)",
  default_model: "Default model",
  grok_path: "Grok X search path",
  obsidian_vault_path: "Obsidian vault folder",
};
const Settings = z.object({
  claude_runs_on: z.enum(["key", "own"]),
  claude_monthly_budget_usd: z.coerce.number().min(0).max(100_000),
  grok_monthly_cap_usd: z.coerce.number().min(0).max(100_000),
  billing_cycle_start_day: z.coerce.number().int().min(1).max(28),
  default_model: z.enum(MODEL_IDS),
  grok_path: z.enum(["auto", "api"]),
  obsidian_vault_path: z.string().trim(),
});

export async function saveSettings(_before: Saved | null, form: FormData): Promise<Saved> {
  const parsed = Settings.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    return { ok: false, text: `Not saved. Please check: ${[...new Set(parsed.error.issues.map((i) => LABELS[String(i.path[0])] ?? String(i.path[0])))].join("; ")}.` };
  }
  const s = parsed.data;
  // A new vault folder must exist. An unchanged one is not checked, so the other settings can be saved before Obsidian is set up.
  const vault = s.obsidian_vault_path.startsWith("~") ? homedir() + s.obsidian_vault_path.slice(1) : s.obsidian_vault_path;
  if (vault && vault !== vaultPath() && (!existsSync(vault) || !statSync(vault).isDirectory())) {
    return { ok: false, text: `Not saved. The Obsidian vault folder was not found: ${s.obsidian_vault_path}` };
  }
  for (const key of ["claude_runs_on", "claude_monthly_budget_usd", "grok_monthly_cap_usd", "billing_cycle_start_day", "default_model", "grok_path", "obsidian_vault_path"] as const) {
    setSetting(key, String(s[key]));
  }
  setSetting("ask_before_every_handoff", form.get("ask_before_every_handoff") ? "1" : "0");
  let text = "Saved.";
  if (s.claude_runs_on === "own") {
    const own = await ownClaude();
    setSetting("own_claude_sign_in", "problem" in own ? "" : own.signIn); // saving is the yes to a sign-in that may cost money, and the words below say so
    if ("problem" in own) text = `Saved, but Claude cannot answer yet. ${own.words}`;
    else if (own.signIn !== PLAN) text = `Saved. Please note: ${PAYS_BY_USE} To use your plan, run this in Terminal: claude auth login`;
  }
  forgetProviderStatus();
  revalidatePath("/", "layout");
  return { ok: true, text };
}

const OpenChoice = z.object({ place: z.enum(["off", ...OPEN_PLACES]), model: z.string().trim().max(300), guard: z.enum(GUARD_LEVELS).optional() });
const Cap = z.string().trim().min(1).transform(Number).pipe(z.number().min(0).max(100_000)); // an empty box is not the same as 0

// Where the open model runs and which one it is. Choosing "off" keeps the model for next time. The cap only counts for Hugging Face, the memory safeguard only for this Mac.
export async function saveOpenModel(place: string, model: string, cap = "", guard?: string): Promise<Saved> {
  const parsed = OpenChoice.safeParse({ place, model, guard });
  if (!parsed.success) return { ok: false, text: "Not saved. Please choose again." };
  const s = parsed.data, hosted = s.place === "huggingface", limit = Cap.safeParse(cap);
  if (hosted && !limit.success) return { ok: false, text: "Not saved. The monthly cap must be a number, 0 or more." };
  if (s.place !== "off") {
    if (!s.model) return { ok: false, text: "Not saved. Choose a model from the list first." };
    // A new choice must be in the list. The saved one may stay, even while the list cannot load.
    if (s.model !== savedOpenModel(s.place)) {
      try {
        const listed = (await (hosted ? hostedModels : localModels)()).find((m) => m.name.toLowerCase() === s.model.toLowerCase());
        if (!listed) return { ok: false, text: `Not saved. "${s.model}" is not a chat model ${hosted ? "that Hugging Face offers" : "on this Mac"}.` };
        s.model = listed.name; // Ollama keeps the spelling of the first download, and may not have today's capital letters
      } catch (e) {
        return { ok: false, text: `Not saved. ${e instanceof PlainProblem ? e.message : `${hosted ? "Hugging Face" : "Ollama"} did not answer.`}` };
      }
    }
    setSetting(`open_model_${s.place}`, s.model);
  }
  if (hosted) setSetting("open_monthly_cap_usd", String(limit.data));
  if (s.place === "mac" && s.guard) setSetting("open_memory_guard", s.guard);
  setSetting("open_place", s.place);
  forgetProviderStatus();
  revalidatePath("/", "layout");
  if (s.place !== "off" && !activeOpenModel()) return { ok: true, text: "Saved, but @open stays off: config/providers.yaml (in Settings, under Who is good at what) turns it off or has a mistake." };
  return { ok: true, text: s.place === "off" ? "Saved. The open model is off." : `Saved. Type @open to use ${s.model}.` };
}

// The model library: search Hugging Face, look a model up, check one file, download it. Each answers with a value, or with a problem in plain words.
async function inPlainWords<T>(work: () => Promise<T>): Promise<{ value: T } | { error: string }> {
  try { return { value: await work() }; } catch (e) { return { error: e instanceof PlainProblem ? e.message : "Something went wrong. Try again." }; }
}
export async function searchLibrary(text: string) { return inPlainWords(() => searchModels(String(text).slice(0, 500))); }
export async function lookUpModel(link: string) { return inPlainWords(() => lookUp(String(link).slice(0, 500))); }
export async function checkModelFile(repo: string, file: string) { return inPlainWords(() => checkFile(String(repo), String(file))); }
export async function downloadModel(repo: string, file: string, size: number, sha256?: string) { return inPlainWords(() => startDownload(String(repo), String(file), { size, sha256 })); }

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Saves config/providers.yaml, but only when it is valid, so a typo can never break the next message.
export async function saveProvidersConfig(_before: Saved | null, form: FormData): Promise<Saved> {
  let text = String(form.get("yaml") ?? "").replace(/\r\n/g, "\n");
  if (text.length > 20_000) return { ok: false, text: "Not saved. The text is too long." };
  if (form.get("reviewed")) text = text.replace(/^last_reviewed:.*$/m, `last_reviewed: ${today()}`);
  const problem = providersProblem(text);
  if (problem) return { ok: false, text: `Not saved. ${problem}.` };
  writeFileSync(join(process.cwd(), "config", "providers.yaml"), text.endsWith("\n") ? text : `${text}\n`);
  forgetProviderStatus();
  revalidatePath("/", "layout");
  return { ok: true, text: `Saved. Claude uses it from the next message. Last reviewed: ${loadProvidersConfig().last_reviewed}.` };
}
