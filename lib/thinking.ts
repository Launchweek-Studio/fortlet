// Safe to import from the browser: no server code here.
// How hard a model thinks before it answers. A chat keeps the level that was picked, and nothing when it is the model's usual one.
export const LEVELS = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" } as const;
export type ThinkingLevel = keyof typeof LEVELS;
export const LEVEL_IDS = Object.keys(LEVELS) as [ThinkingLevel, ...ThinkingLevel[]];
export interface ModelLevels { all: ThinkingLevel[]; usual?: ThinkingLevel }
// Checked with the Claude program of SDK 0.3.354: every model in lib/models.ts takes all of these, and uses "medium" when nothing is said.
export const CLAUDE_LEVELS: ModelLevels = { all: LEVEL_IDS, usual: "medium" };
