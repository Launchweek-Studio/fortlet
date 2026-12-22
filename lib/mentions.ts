// Safe to import from the browser: no server code here.
// Typing one of these in a message tells Claude who should do the work.
export const MENTIONS = [
  { tag: "chatgpt", hint: "Hand this to ChatGPT" },
  { tag: "gemini", hint: "Hand this to Gemini" },
  { tag: "grok", hint: "Hand this to Grok" },
  { tag: "open", hint: "Hand this to your open model" },
  { tag: "all", hint: "Ask everyone and compare (council)" },
  { tag: "claude", hint: "Claude answers alone, no handoffs" },
] as const;
export type MentionTag = (typeof MENTIONS)[number]["tag"];

const MENTION = /(^|[\s(])@(chatgpt|gemini|grok|open(?!-)|all|claude)\b(?::([\w.-]*\w))?/gi;
export const findMentions = (text: string) => new Set([...text.matchAll(MENTION)].map((m) => m[2].toLowerCase() as MentionTag));

export type ModelLists = Partial<Record<string, Record<string, string>>>; // teammate -> short name -> the tool's own name
export type Pins = Partial<Record<string, string[]>>; // teammate -> the exact models this message asks for

// Reads "@gemini:neon" (or the tool's own name after the colon). Names that are not on the list come back in `unknown`.
export function pickedModels(text: string, lists: ModelLists): { pins: Pins; unknown: string[] } {
  const pins: Pins = {}, unknown: string[] = [];
  for (const [, , tag, name] of text.matchAll(MENTION)) {
    if (!name) continue;
    const who = tag.toLowerCase(), list = Object.entries(lists[who] ?? {});
    const model = list.find((entry) => entry.some((x) => x.toLowerCase() === name.toLowerCase()))?.[1];
    if (!model) unknown.push(`@${who}:${name}`);
    else if (!pins[who]?.includes(model)) (pins[who] ??= []).push(model);
  }
  return { pins, unknown };
}

// The mention being typed just before the cursor ("@ge"), for the autocomplete menu. Null when there is none.
export function mentionBeingTyped(text: string, cursor: number): { start: number; typed: string } | null {
  const m = /(^|[\s(])@([\w:.-]*)$/.exec(text.slice(0, cursor));
  return m ? { start: cursor - m[2].length - 1, typed: m[2].toLowerCase() } : null;
}

// What Claude is told when a message carries mentions. `enabled` lists the teammates that can be handed work, `missing` the ones that are switched on but not installed.
export function mentionInstruction(tags: Set<MentionTag>, enabled: string[], missing: string[] = [], pins: Pins = {}): string {
  if (tags.size === 0) return "";
  if (tags.has("claude") && tags.size === 1) return "[The user wrote @claude: answer this yourself. No handoffs this turn.]";
  const lines: string[] = [];
  if (tags.has("all")) {
    lines.push(enabled.length
      ? `The user wrote @all: run the council tool once with these providers: ${["claude", ...enabled].join(", ")}. Then give your verdict and say where they disagree.`
      : "The user wrote @all, but there is no other AI to ask. Do not run the council tool: answer this yourself, and tell the user.");
    if (missing.length) lines.push(`Not installed on this Mac, so left out: ${missing.join(", ")}. Say so in one line. The Providers page shows how to set them up.`);
  }
  for (const tag of ["chatgpt", "gemini", "grok"] as const) {
    if (!tags.has(tag) || tags.has("all")) continue;
    const models = pins[tag] ?? [];
    lines.push(enabled.includes(tag) && models.length > 1
      ? `The user picked ${models.length} ${tag} models: call ask_${tag} once for each of ${models.join(", ")} (required), passing it as model, then compare and merge the results.`
      : enabled.includes(tag)
      ? `The user wrote @${tag}: hand this to ${tag} with ask_${tag} this turn (required)${models.length ? `, which the app runs on ${models[0]}` : ""}, then check its result and merge it into your answer.`
      : `The user wrote @${tag}, but ${tag} is ${missing.includes(tag) ? "not installed on this Mac (the Providers page shows how to set it up)" : "turned off in config/providers.yaml"}. Tell the user, and do the work another way.`);
  }
  if (tags.has("open") && !enabled.includes("open")) {
    lines.push("The user wrote @open, but no open model is switched on. Tell the user to pick one in Settings, under Open model (if one is picked there already, config/providers.yaml turns it off), and do the work another way.");
  } else if (tags.has("open") && !tags.has("all")) {
    lines.push("The user wrote @open: hand this to the open model with ask_open this turn (required), then check its result and merge it into your answer.");
  }
  return lines.length ? `[${lines.join(" ")}]` : "";
}
