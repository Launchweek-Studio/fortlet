// Safe to import from the browser: no server code here.
// Who answers in a chat. Saved with a chat and with each message as Claude's own model name, or as "chatgpt", "gemini"
// or "chatgpt:<the tool's own model name>". Without a name after the colon the tool uses its own default.
import { findMentions, pickedModels, type ModelLists } from "@/lib/mentions";
import { EARLIER_MODELS, MODEL_IDS, MODELS } from "@/lib/models";

export const OTHERS = ["chatgpt", "gemini"] as const;
export type Other = (typeof OTHERS)[number];
export type Who = "claude" | Other;
export const NAMES: Record<Who, string> = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini" };

// An answer without a model is from before models were saved, when only Claude answered.
export const whoIs = (model: string | null | undefined): Who => OTHERS.find((o) => o === model?.split(":")[0]) ?? "claude";
// Their tools work outside a project's fence, and undo could not tell their changes from the user's.
export const ONLY_CLAUDE_BUILDS = "Not sent. In a project only Claude answers. Pick a Claude model in the menu of the message box. ChatGPT and Gemini can still help: type @chatgpt or @gemini, and Claude hands them the job.";
export const toolModel = (model: string): string | undefined => model.split(":")[1];

export function canBePicked(model: string, lists: ModelLists): boolean {
  const who = whoIs(model), named = toolModel(model);
  if (who === "claude") return (MODEL_IDS as string[]).includes(model);
  return !!lists[who] && (named === undefined || Object.values(lists[who]).includes(named));
}

// "Opus 5.6", "Astra", or nothing when the model is not known. A Claude model on no list wrote an answer after a safety stop: its name is made from its id.
export function modelLabel(model: string | null | undefined, lists: ModelLists): string {
  const who = whoIs(model), named = model && toolModel(model);
  if (who === "claude") {
    const [, name, version] = /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)(?!\d)/.exec(model ?? "") ?? [];
    return [...MODELS, ...EARLIER_MODELS].find((m) => m.id === model)?.label ?? (name ? `${name[0].toUpperCase()}${name.slice(1)} ${version.replace("-", ".")}` : "");
  }
  const short = Object.entries(lists[who] ?? {}).find(([, name]) => name === named)?.[0];
  return short ? short[0].toUpperCase() + short.slice(1) : (named ?? "");
}
export const authorLabel = (model: string | null | undefined, lists: ModelLists) => `${NAMES[whoIs(model)]} ${modelLabel(model, lists)}`.trim();

// The line under an answer that another Claude model wrote. The user's message is saved with the model it went to and the answer with the one
// that wrote it. Between two Claude models only a safety stop makes them differ, so this needs nothing else saved.
export function safetyLine(asked: string | null | undefined, wrote: string | null | undefined): string {
  const [from, to] = [asked, wrote].map((m) => (whoIs(m) === "claude" ? modelLabel(m, {}) : ""));
  return from && to && from !== to ? `Claude's safety check stopped ${from}, so ${to} took over, for this answer only.` : "";
}

// Who answers this one message. In a Claude chat always Claude, who then works with the teammates that are named.
// In a ChatGPT or Gemini chat, one @name lets that AI answer. "claude" alone means: whichever Claude model fits.
export function whoAnswers(text: string, chatModel: string, lists: ModelLists): { model: string } | { problem: string } {
  const who = whoIs(chatModel), tags = [...findMentions(text)];
  if (who === "claude" || !tags.length) return { model: chatModel };
  if (tags.includes("claude")) return { model: "claude" };
  const asked = OTHERS.find((o) => o === tags[0]), models = pickedModels(text, lists).pins[tags[0]] ?? [];
  if (tags.length > 1 || !asked || models.length > 1) {
    return { problem: `Not sent. In this chat ${NAMES[who]} answers, and only Claude can bring in Grok, your open model or several AIs at once. Add @claude to your message, or pick a Claude model in the menu of the message box.` };
  }
  if (!lists[asked]) return { problem: `Not sent. ${NAMES[asked]} is not installed on this Mac, or it is turned off in config/providers.yaml. The Providers page shows how to set it up.` };
  return { model: models[0] ? `${asked}:${models[0]}` : asked === who ? chatModel : asked };
}

type Said = { role: "user" | "assistant"; model?: string | null };
// Whether to ask before this AI gets the chat: when others wrote in it, and the user has not said yes to this AI since. A message
// of the user's that went to this AI counts as that yes. Going back to Claude never asks: it already had this chat.
export function needsOk(who: Who, messages: Said[]): boolean {
  const others = messages.findIndex((m) => m.role === "assistant" && whoIs(m.model) !== who);
  return others >= 0 && !messages.slice(who === "claude" ? 0 : others).some((m) => (m.role === "assistant" || m.model) && whoIs(m.model) === who);
}
export const okQuestion = (who: Who, messages: Said[]) =>
  `${NAMES[who]} will get the text of this chat${who !== "claude" && messages.some((m) => m.role === "assistant" && whoIs(m.model) === "claude") ? ", including anything Claude quoted from files you attached" : ""}.`;
