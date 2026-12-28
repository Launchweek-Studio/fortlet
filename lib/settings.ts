import { homedir } from "node:os";
import { getSetting } from "@/lib/db/queries";
import { currentModel, DEFAULT_MODEL, MODEL_IDS, type ModelId } from "@/lib/models";
import { MEMORY_GUARDS, type MemoryGuard } from "@/lib/providers/types";

// Every setting is read the same way: a value saved in the app wins, then .env.local, then the default.
const read = (key: string, env?: string) => (getSetting(key) ?? (env ? process.env[env] : undefined) ?? "").trim();
const amount = (raw: string, fallback: number) => {
  const n = Number(raw);
  return raw !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
};

export const claudeBudget = () => amount(read("claude_monthly_budget_usd", "CLAUDE_MONTHLY_BUDGET_USD"), 20);
// "key": the user's Anthropic API key. "own": the Claude Code program they installed and signed in to. Only the user changes this, never a failure.
export const claudeRunsOn = (): "key" | "own" => (read("claude_runs_on") === "own" ? "own" : "key");
// How their Claude Code was signed in when they last saved Settings. Another sign-in that may cost money needs a new yes.
export const acceptedSignIn = () => read("own_claude_sign_in");
export const grokCap = () => amount(read("grok_monthly_cap_usd", "GROK_MONTHLY_CAP_USD"), 5);
export const askBeforeEveryHandoff = () => read("ask_before_every_handoff") === "1";
// "auto": try the Grok CLI (plan) first, then the paid API. "api": always the paid API for X search.
export const grokPath = (): "auto" | "api" => (read("grok_path") === "api" ? "api" : "auto");
// The open model the user added: where it runs, and which one. Each place remembers its own choice.
export const OPEN_PLACES = ["mac", "huggingface"] as const;
export type OpenPlace = (typeof OPEN_PLACES)[number];
export const openPlace = (): OpenPlace | "off" => OPEN_PLACES.find((p) => p === read("open_place")) ?? "off";
export const savedOpenModel = (place: OpenPlace) => read(`open_model_${place}`);
// Null until a model is chosen in Settings. Until then Fortlet has no such teammate.
export function openModel(): { place: OpenPlace; model: string } | null {
  const place = openPlace(), model = place === "off" ? "" : savedOpenModel(place);
  return place !== "off" && model ? { place, model } : null;
}
export const openCap = () => amount(read("open_monthly_cap_usd"), 5); // only for Hugging Face. A model on this Mac costs nothing
export const GUARD_LEVELS = Object.keys(MEMORY_GUARDS) as [MemoryGuard, ...MemoryGuard[]];
export const memoryGuard = (): MemoryGuard => GUARD_LEVELS.find((g) => g === read("open_memory_guard")) ?? "medium"; // only for a model on this Mac
export const savedDefaultModel = (): ModelId => {
  const model = currentModel(read("default_model")) as ModelId;
  return MODEL_IDS.includes(model) ? model : DEFAULT_MODEL;
};
export const vaultPath = () => {
  const path = read("obsidian_vault_path", "OBSIDIAN_VAULT_PATH") ?? ""; // empty until the user chooses one
  return path.startsWith("~") ? homedir() + path.slice(1) : path;
};

// The day of the month the billing cycle starts (1 to 28, so it exists in every month).
export const billingCycleStartDay = () => Math.min(28, Math.max(1, Math.floor(amount(read("billing_cycle_start_day"), 1))));

// When the current billing cycle began: the most recent start day that is not in the future.
export function cycleStart(now = new Date()): number {
  const start = new Date(now.getFullYear(), now.getMonth(), billingCycleStartDay());
  if (start.getTime() > now.getTime()) start.setMonth(start.getMonth() - 1);
  return start.getTime();
}
