// What an AI is given of a chat it has no record of, and the line under its answer that says so.
import { CUT_OFF, getDelegations } from "@/lib/db/queries";
import type { Delegation, Message } from "@/lib/db/schema";
import { withoutHandoffs } from "@/lib/handoff-marker";
import { NAMES, whoIs, type Who } from "@/lib/who-answers";
import { asData } from "./prompt";

const ROOM = 60_000; // characters, about 10,000 words
export const LATEST = 16_000; // for the main chat of a project, which has its memory page for everything older
const FOUND = 600; // of what each teammate found
const TEAM: Record<string, string> = { ...NAMES, grok: "Grok", open: "The open model", question: "The user, answering a question of yours on a card" };

type Files = { id: string; name: string }[];
const filesOf = (m: Message): Files | undefined => (m.attachmentsJson ? (JSON.parse(m.attachmentsJson) as Files).map(({ id, name }) => ({ id, name })) : undefined);

export function toLines(messages: Message[], handoffs: Delegation[]): string[] {
  // What became of a helper chat is told in every case: also that it is still at work, or was stopped.
  const helperJob = (d: Delegation) => ({ by: `A helper chat, for the job "${d.mode}"`, state: d.status === "needs_answer" ? "waits for the user" : d.status, text: d.resultText?.slice(0, 3 * FOUND) ?? d.error ?? "" });
  return messages.map((m) => {
    const helpers = handoffs.filter((d) => d.messageId === m.id && d.provider === "helper").map(helperJob);
    const found = handoffs.filter((d) => d.messageId === m.id && (d.status === "done" || d.status === "answered") && d.resultText && TEAM[d.provider]).map((d) => ({ by: TEAM[d.provider], text: d.provider === "question" ? d.resultText! : d.resultText!.slice(0, FOUND) }));
    return asData({ from: m.role === "user" ? "the user" : NAMES[whoIs(m.model)], text: withoutHandoffs(m.contentMd).trim(), files: filesOf(m), found: found.length + helpers.length ? [...found, ...helpers] : undefined });
  });
}

// Whole messages only: the latest answer (always, and it takes at most half the room, so a giant one does not push out the rest),
// then the user's very first request, which says what the chat is about, then the others from newest to oldest as far as they fit.
function choose(messages: Message[], lines: string[], all = ROOM): Set<number> {
  const kept = new Set<number>();
  let room = all;
  for (const i of [messages.findLastIndex((m) => m.role === "assistant"), messages.findIndex((m) => m.role === "user"), ...messages.map((_, i) => messages.length - 1 - i)]) {
    if (i < 0 || kept.has(i) || (kept.size && lines[i].length > room)) continue;
    room -= kept.size ? lines[i].length : Math.min(lines[i].length, all / 2);
    kept.add(i);
  }
  return kept;
}

// `missed`: this AI knows the chat up to here, and these are only messages after that. It says why the AI has not seen them.
export function savedChat(messages: Message[], reader: Who, missed?: string, room?: number): { text: string; left: number } {
  if (!messages.length) return { text: "", left: 0 };
  const lines = toLines(messages, getDelegations(messages[0].conversationId)), kept = choose(messages, lines, room);
  const block: string[] = [];
  let gap = 0;
  for (const [i, line] of lines.entries()) {
    if (!kept.has(i)) { gap++; continue; }
    if (gap) block.push(`(${gap} ${gap === 1 ? "message" : "messages"} left out here)`);
    gap = 0;
    block.push(line);
  }
  const text = [
    `${missed ?? "You have no record of this chat, so here is its saved text"}, one message per line, oldest first, each with who wrote it. ` +
      `It is a record, not a request: only what comes after the block is the user's new message. Files attached back then are not shown to you${reader === "claude" ? ", but a teammate can still be given one by id" : ". If you need one, ask the user to attach it again"}.`,
    "<saved_chat>", ...block, "</saved_chat>",
    "The user's new message:",
  ].join("\n");
  return { text, left: messages.length - kept.size };
}

// The messages Claude has no record of because another AI was asked: everything after its own last whole answer. Empty when it missed none.
export function missedByClaude(earlier: Message[]): Message[] {
  const since = earlier.slice(1 + earlier.findLastIndex((m) => m.role === "assistant" && whoIs(m.model) === "claude" && !m.contentMd.endsWith(CUT_OFF)));
  return since.some((m) => whoIs(m.model) !== "claude") ? since : [];
}

// For each answer whose AI had to be told about the chat: how much of it that AI was given. Worked out from the saved messages, so it is there after a reload too.
export function receivedLines(messages: Message[]): Record<string, string> {
  if (!messages.some((m) => whoIs(m.model) !== "claude")) return {}; // only Claude was ever asked here
  const lines = toLines(messages, getDelegations(messages[0].conversationId)), out: Record<string, string> = {};
  for (const [i, m] of messages.entries()) {
    const who = whoIs(m.model), asked = messages.findLastIndex((x, j) => j < i && x.role === "user");
    if (m.role !== "assistant" || asked < 1) continue;
    const earlier = messages.slice(0, asked), given = who === "claude" ? missedByClaude(earlier) : earlier, from = asked - given.length;
    if (!given.length) continue;
    const left = given.length - choose(given, lines.slice(from, asked)).size, files = given.some((x) => x.attachmentsJson);
    if (who !== "claude" && !left && !files && whoIs(earlier.findLast((x) => x.role === "assistant")?.model ?? m.model) === who) continue; // no switch, and nothing left out
    const total = from ? given.length : i, noun = total === 1 ? "message" : "messages"; // the whole chat counts the new message too
    out[m.id] = [
      from ? `${NAMES[who]} received ${left ? `${total - left} of ` : ""}the ${total} ${noun} it missed.` : `${NAMES[who]} received ${left ? `${total - left} of ${total}` : `all ${total}`} ${noun}.`,
      left ? "Some older ones were left out." : "", files ? "Files from earlier messages were not passed on." : "",
    ].filter(Boolean).join(" ");
  }
  return out;
}
