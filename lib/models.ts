// Safe to import from the browser: no server code here.
export const MODELS = [
  { id: "claude-fable-5-2", label: "Fable 5.2" },
  { id: "claude-opus-5-6", label: "Opus 5.6" },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
] as const;
export type ModelId = (typeof MODELS)[number]["id"];
export const MODEL_IDS = MODELS.map((m) => m.id) as [ModelId, ...ModelId[]];
export const DEFAULT_MODEL: ModelId = "claude-opus-5-6";
export const TITLE_MODEL: ModelId = "claude-haiku-5-5";

// These cannot be picked any more, but they wrote older answers. A chat or a setting that still has one goes on with `now`.
export const EARLIER_MODELS: { id: string; label: string; now: ModelId }[] = [
  { id: "claude-opus-5-5", label: "Opus 5.5", now: "claude-opus-5-6" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", now: "claude-sonnet-5-6" },
];
export const currentModel = (id: string): string => EARLIER_MODELS.find((m) => m.id === id)?.now ?? id;
