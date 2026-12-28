// Which thinking levels a model really has, as the tools on this Mac say it themselves. Free: no model is asked anything.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLAUDE_LEVELS, LEVEL_IDS, type ModelLevels, type ThinkingLevel } from "@/lib/thinking";
import { toolModel, whoIs } from "@/lib/who-answers";
import { keptCodexSettings } from "./file-fence";
import { runSubprocess } from "./run-subprocess";

// Codex keeps a list of its models. It also names "ultra" and "persistent", which are no levels but other ways of working: with helpers, and for hours.
function chatgptLevels(name: string): ModelLevels | null {
  try {
    const { models } = JSON.parse(readFileSync(join(homedir(), ".codex", "models_cache.json"), "utf8")) as { models: { slug: string; default_reasoning_level?: string; supported_reasoning_levels: { effort: string }[] }[] };
    const model = models.find((m) => m.slug === name)!, has = model.supported_reasoning_levels.map((l) => l.effort);
    const own = keptCodexSettings().map((line) => /^model_reasoning_effort\s*=\s*"(\w+)"/.exec(line)?.[1]).find(Boolean); // the user's own setting goes before the model's
    return { all: LEVEL_IDS.filter((l) => has.includes(l)), usual: LEVEL_IDS.find((l) => l === (own ?? model.default_reasoning_level)) };
  } catch { return null; } // no list yet, or not this model: then there is nothing to pick
}

// With Gemini the level is the end of the model's name: gemini-4-neon-high.
const NAMED = /^(.+)-(low|medium|high|xhigh)$/;
export const geminiAt = (model: string | undefined, level: string | undefined) => (model && level ? model.replace(NAMED, `$1-${level}`) : model);

const g = globalThis as { __fortletGeminiModels?: { at: number; names: string[] } };
const FRESH_MS = 60 * 60_000;
async function geminiModels(): Promise<string[]> {
  if (g.__fortletGeminiModels && Date.now() - g.__fortletGeminiModels.at < FRESH_MS) return g.__fortletGeminiModels.names;
  const r = await runSubprocess({ cmd: "agy", args: ["models"], timeoutMs: 15_000 });
  const names = r.code === 0 ? r.stdout.split("\n").map((line) => line.split(/\s/)[0]).filter((name) => NAMED.test(name)) : [];
  if (names.length) g.__fortletGeminiModels = { at: Date.now(), names };
  return names;
}
async function geminiLevels(name: string): Promise<ModelLevels | null> {
  const usual = NAMED.exec(name)?.[2] as ThinkingLevel | undefined;
  if (!usual) return null;
  const names = await geminiModels();
  return { all: LEVEL_IDS.filter((l) => names.includes(geminiAt(name, l)!)), usual };
}

// Null when there is nothing to pick. Without a name of its own ("chatgpt") the tool decides which model answers, and how hard it thinks.
export async function levelsOf(model: string): Promise<ModelLevels | null> {
  const who = whoIs(model), name = toolModel(model);
  const levels = who === "claude" ? CLAUDE_LEVELS : !name ? null : who === "chatgpt" ? chatgptLevels(name) : await geminiLevels(name);
  return levels && levels.all.length > 1 ? levels : null;
}
