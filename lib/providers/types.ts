// The contract every provider adapter implements. Swapping a provider to its official API later is one file.
import type { ThinkingLevel } from "@/lib/thinking";

export type ProviderId = "chatgpt" | "gemini" | "grok" | "open";
export type AccessPath = "plan" | "api" | "local"; // the teammate's own plan, a paid API, or a model running on this Mac

export interface Citation { title?: string; url: string; date?: string }
export interface ImageArtifact { artifactId: string; path: string; mime: string }

export interface DelegateRequest {
  taskId: string;
  conversationId: string;
  brief: string; // self-contained instructions written by Claude
  mode: string; // provider-specific
  files?: string[]; // absolute paths inside data/uploads or data/artifacts
  options?: Record<string, unknown>;
  mainAnswer?: boolean; // ChatGPT and Gemini: this is an answer in a chat, not a handoff. The brief is then the whole prompt, and it gets one try only
  onText?: (delta: string) => void; // Gemini, for a main answer: its words as they arrive
  model?: string; // ChatGPT and Gemini: the model picked with @teammate:name. Without one the tool uses its own default
  level?: ThinkingLevel; // how hard the picked model thinks: one that it has. Without one it is the usual
  timeoutMs: number;
  signal: AbortSignal;
  onProgress?: (line: string) => void;
  onCost?: (usd: number, estimated: boolean) => void; // saves what a paid call costs at once: an estimate right before it is sent, the real amount when it is known. Works after Stop too
  onRunning?: (at?: { model: string; path?: AccessPath }) => void; // called when the task leaves the queue and actually starts. The open model also says what runs, and where once that is certain
}

export interface DelegateResult {
  provider: ProviderId;
  ok: boolean;
  text: string;
  images: ImageArtifact[];
  citations: Citation[];
  durationMs: number;
  costUsd?: number; // metered paths only
  costEstimated?: boolean;
  path?: AccessPath; // which access path served this call
  model?: string; // the open model's exact name
  quotaHit?: boolean;
  needsLogin?: boolean;
  error?: string;
}

// `open` is long because a big model on this Mac can take minutes to load, read and write.
export const TIMEOUTS = { text: 180_000, answer: 600_000 /* a main answer in a chat */, image: 300_000, research: 600_000, open: 900_000 };

// The memory safeguard stops a model on this Mac when less than this much memory (in percent) has been free for this many seconds.
// On a 36 GB Mac, Qwen3.8 27B went down to 9% and still answered well, so only the strictest level may stop that.
export const MEMORY_GUARDS = {
  off: { name: "Off", free: 0, seconds: 0 },
  soft: { name: "Soft", free: 4, seconds: 10 },
  medium: { name: "Medium", free: 7, seconds: 5 },
  strict: { name: "Super strict", free: 15, seconds: 2 },
};
export type MemoryGuard = keyof typeof MEMORY_GUARDS;

// Shown in Settings and on every card of an open model that runs on Hugging Face.
export const LEAVES_THIS_MAC = "Text sent to this model leaves this Mac: it goes to Hugging Face, OpenRouter and the company that runs the model.";
// Opens Hugging Face's own form with only the one permission Fortlet needs. The user makes the token and pastes it into .env.local.
export const TOKEN_LINK = "https://huggingface.co/settings/tokens/new?tokenType=fineGrained&ownUserPermissions=inference.serverless.write&displayName=fortlet";
export const CREDIT_LINK = "https://huggingface.co/settings/billing";
