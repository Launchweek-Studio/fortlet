import { askChatGPT } from "./chatgpt";
import { askGemini } from "./gemini";
import { askGrok } from "./grok";
import { askOpen } from "./open";
import { TIMEOUTS, type DelegateRequest, type DelegateResult, type ProviderId } from "./types";

// The one list of teammates: what each is called, how to reach it, and how long each kind of job may take.
export const PROVIDERS: Record<ProviderId, { name: string; ask: (req: DelegateRequest) => Promise<DelegateResult>; timeoutMs: (mode: string) => number }> = {
  chatgpt: { name: "ChatGPT", ask: askChatGPT, timeoutMs: (mode) => (mode === "text" ? TIMEOUTS.text : TIMEOUTS.image) },
  // Reading very long documents is given the research time limit, a short one would cut it off.
  gemini: { name: "Gemini", ask: askGemini, timeoutMs: (mode) => (mode === "image" ? TIMEOUTS.image : mode === "text" ? TIMEOUTS.text : TIMEOUTS.research) },
  grok: { name: "Grok", ask: askGrok, timeoutMs: () => TIMEOUTS.text },
  open: { name: "The open model", ask: askOpen, timeoutMs: () => TIMEOUTS.open },
};
