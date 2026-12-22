// What travels over the one live connection, and what a page remembers of it. Used by the server, the shared worker and the pages.
import type { HandoffCard } from "@/lib/db/queries";
import type { TurnEvent } from "@/lib/orchestrator/agent";

// How a chat is doing. Finished and failed stay until that chat has been on screen.
export type Mark = "working" | "approval" | "finished" | "failed";
export const isAnswering = (mark: Mark | null | undefined) => mark === "working" || mark === "approval";

// An answer that is being written, as far as it got.
export interface Running { conversationId: string; question: string /* the id of the message it answers */; model: string /* who is writing it */; status: string; text: string; notices: string[]; cards: HandoffCard[] }

export type LiveMessage =
  | { type: "snapshot"; marks: Record<string, Mark>; running: Running[] } // everything as it is now: replaces what was known
  | { type: "mark"; conversationId: string; mark: Mark | null }
  | { type: "event"; conversationId: string; question: string; event: TurnEvent }
  | { type: "lost" }; // never sent by the server: the connection broke

export interface LiveState { connected: boolean; marks: Record<string, Mark>; running: Map<string, Running> }
export const NOTHING_YET: LiveState = { connected: false, marks: {}, running: new Map() };
export const snapshotOf = (s: LiveState): LiveMessage => ({ type: "snapshot", marks: s.marks, running: [...s.running.values()] });

export function applyLive(s: LiveState, m: LiveMessage): LiveState {
  if (m.type === "lost") return { ...s, connected: false };
  if (m.type === "snapshot") return { connected: true, marks: m.marks, running: new Map(m.running.map((r) => [r.conversationId, r])) };
  if (m.type === "mark") {
    const marks = { ...s.marks };
    if (m.mark) marks[m.conversationId] = m.mark;
    else delete marks[m.conversationId];
    if (!isAnswering(m.mark)) s.running.delete(m.conversationId);
    return { ...s, marks };
  }
  const { event: e } = m;
  if (e.type === "start") { s.running.set(m.conversationId, e.running); return s; }
  const r = s.running.get(m.conversationId);
  if (!r || r.question !== m.question) return s; // the title of an earlier answer, which comes after that answer is over
  if (e.type === "text") s.running.set(m.conversationId, { ...r, text: r.text + e.delta, status: "" });
  else if (e.type === "reset") s.running.set(m.conversationId, { ...r, text: "", status: "" });
  else if (e.type === "status") s.running.set(m.conversationId, { ...r, status: e.text });
  else if (e.type === "notice") s.running.set(m.conversationId, { ...r, notices: [...r.notices, e.text] });
  else if (e.type === "handoff") s.running.set(m.conversationId, { ...r, cards: [...r.cards.filter((c) => c.id !== e.card.id), e.card] });
  return s;
}
