import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, like, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { artifacts, conversations, delegations, fileSteps, messages, settings, type Artifact, type Conversation, type Delegation, type FileStep, type Message } from "./schema";
import { copyBeforeUpdate, keepDailyCopies } from "./chat-backups";
import { dataDir } from "../data-dir";
import { splitAtHandoffs } from "../handoff-marker";
import { whoIs } from "../who-answers";

// One connection for the whole server, kept across dev reloads.
const g = globalThis as { __fortletDb?: BetterSQLite3Database };
function open() {
  mkdirSync(dataDir(), { recursive: true });
  try { chmodSync(dataDir(), 0o700); } catch { /* a disk without such rights */ } // it holds the chats, and a home folder can be open to the other accounts on a Mac
  // "next build" starts several programs at once, and two that create or update the database together get "database is locked".
  // So they take turns, with a lock that also ends when a program crashes.
  const turn = new Database(dataDir("opening.lock"), { timeout: 60_000 });
  try {
    turn.exec("begin exclusive");
    const sqlite = new Database(dataDir("fortlet.db"));
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite);
    const migrationsFolder = join(process.cwd(), "drizzle");
    copyBeforeUpdate(sqlite, migrationsFolder);
    migrate(db, { migrationsFolder });
    keepDailyCopies(sqlite);
    return db;
  } finally {
    turn.close();
  }
}
export const db = (g.__fortletDb ??= open());

export const listConversations = () => db.select().from(conversations).orderBy(desc(conversations.updatedAt)).all();
export const listUnseen = () => db.select({ id: conversations.id, unseen: conversations.unseen }).from(conversations).where(isNotNull(conversations.unseen)).all() as { id: string; unseen: "finished" | "failed" }[];
export const getConversation = (id: string) => db.select().from(conversations).where(eq(conversations.id, id)).get();
export const getMessages = (conversationId: string) =>
  db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(asc(messages.createdAt)).all();

export function createConversation(model: string, projectId: string | null = null, title = "New chat") {
  const now = Date.now();
  const row = { id: crypto.randomUUID(), title, model, projectId, sdkSessionId: null, createdAt: now, updatedAt: now };
  db.insert(conversations).values(row).run();
  return row;
}

export function updateConversation(id: string, patch: Partial<Pick<Conversation, "title" | "model" | "level" | "council" | "sdkSessionId" | "sessionCostUsd" | "toldJson" | "draftMd" | "unseen">>) {
  db.update(conversations).set(patch).where(eq(conversations.id, id)).run();
}

export function deleteConversation(id: string) {
  db.delete(conversations).where(eq(conversations.id, id)).run();
}

export function addMessage(m: Pick<Message, "conversationId" | "role" | "contentMd"> & Partial<Message>): Message {
  const row: Message = { id: crypto.randomUUID(), model: null, tokensIn: null, tokensOut: null, costUsd: null, attachmentsJson: null, createdAt: Date.now(), ...m };
  db.transaction((tx) => {
    tx.insert(messages).values(row).run();
    // A saved answer replaces the copy kept while it was being written, in one step, so it can never show twice.
    tx.update(conversations).set({ updatedAt: row.createdAt, ...(row.role === "assistant" && { draftMd: null }) }).where(eq(conversations.id, m.conversationId)).run();
  });
  return row;
}

export function setMessageModel(id: string, model: string) {
  db.update(messages).set({ model }).where(eq(messages.id, id)).run();
}
export function addCost(messageId: string, usd: number) {
  db.update(messages).set({ costUsd: sql`coalesce(${messages.costUsd}, 0) + ${usd}` }).where(eq(messages.id, messageId)).run();
}

// --- handoffs (delegations) and the files they produce (artifacts)

export function addDelegation(d: Pick<Delegation, "id" | "conversationId" | "provider" | "mode" | "brief"> & Partial<Pick<Delegation, "model">>): Delegation {
  const row: Delegation = {
    messageId: null, accessPath: null, model: null, status: "queued", resultText: null, truncated: null, error: null, quotaHit: null,
    needsLogin: null, costUsd: null, costEstimated: null, citationsJson: null, note: null, helperChatId: null, createdAt: Date.now(), startedAt: null, finishedAt: null, ...d,
  };
  db.insert(delegations).values(row).run();
  return row;
}
export function updateDelegation(id: string, patch: Partial<Delegation>) {
  db.update(delegations).set(patch).where(eq(delegations.id, id)).run();
}
export const getDelegation = (id: string) => db.select().from(delegations).where(eq(delegations.id, id)).get();
export const getDelegations = (conversationId: string) =>
  db.select().from(delegations).where(eq(delegations.conversationId, conversationId)).orderBy(asc(delegations.createdAt)).all();
export function attachDelegationsToMessage(ids: string[], messageId: string) {
  if (ids.length) db.update(delegations).set({ messageId }).where(inArray(delegations.id, ids)).run();
}

export function addArtifact(a: Omit<Artifact, "createdAt" | "name"> & { name?: string | null }) {
  db.insert(artifacts).values({ name: null, ...a, createdAt: Date.now() }).run();
}
export const getArtifacts = (conversationId: string) => db.select().from(artifacts).where(eq(artifacts.conversationId, conversationId)).all();

// What a closed or crashed app left behind: a half-written answer, and handoffs still marked as waiting or working.
// Nothing is running them any more, so the answer is kept as far as it got and the handoffs are closed.
// Not a helper chat: that goes on working after the answer that started it (closeLostHelpers in lib/orchestrator/helpers.ts).
export const CUT_OFF = "*This answer was cut off before it was finished.*";
// shortcut: the half answer gets the name of the model that was asked, also when a safety stop had already brought in another one. Save the writer with the draft if that ever matters.
export function closeAbandonedWork(conversationId: string) {
  const draft = getConversation(conversationId)?.draftMd?.trim() ?? "";
  if (draft) {
    const placed = splitAtHandoffs(draft).flatMap((part) => ("cardId" in part ? [part.cardId] : []));
    const openCode = (draft.match(/^```/gm) ?? []).length % 2 ? "```" : ""; // cut off inside a code block: close it, or the note below would land in it
    const contentMd = `${[draft, openCode].filter(Boolean).join("\n")}\n\n${CUT_OFF}`;
    attachDelegationsToMessage(placed, addMessage({ conversationId, role: "assistant", contentMd, model: getMessages(conversationId).findLast((m) => m.role === "user")?.model }).id);
  }
  db.update(delegations).set({ status: "cancelled", error: "Fortlet was restarted before this finished.", finishedAt: Date.now() })
    .where(and(eq(delegations.conversationId, conversationId), ne(delegations.provider, "helper"), inArray(delegations.status, ["queued", "running", "needs_approval"]))).run();
}
export const getArtifact = (id: string) => db.select().from(artifacts).where(eq(artifacts.id, id)).get();

// --- what an answer or an undo did to a project's files (made in lib/undo.ts), as the chat page shows it

export type FileChange = { path: string; change: "new" | "changed" | "deleted" };
export const LISTED = 200; // changed files named in the chat. The count is always complete
export const inOrder = [asc(fileSteps.createdAt), asc(sql`rowid`)];
export const stepsOf = (conversationId: string) => db.select().from(fileSteps).where(eq(fileSteps.conversationId, conversationId)).orderBy(...inOrder).all();
export interface StepView { id: string; messageId: string; kind: FileStep["kind"]; files: FileChange[]; fileCount: number; notCovered: string[]; createdAt: number; canUndo: boolean; unfinished: boolean }
export const stepView = (s: FileStep): StepView => ({
  id: s.id, messageId: s.messageId, kind: s.kind, files: JSON.parse(s.filesJson), fileCount: s.fileCount, notCovered: (JSON.parse(s.notCoveredJson) as string[]).slice(0, LISTED), createdAt: s.createdAt, canUndo: !!s.before, unfinished: !s.after,
});
export const stepViews = (conversationId: string) => stepsOf(conversationId).map(stepView);

// A handoff as the chat page shows it: the saved row plus its images and sources.
export interface HandoffCard extends Omit<Delegation, "citationsJson" | "conversationId"> {
  citations: { title?: string; url: string; date?: string }[];
  imageIds: string[];
  steps?: StepView[]; // of a helper chat: what it changed in the project's files
}
function toCards(rows: Delegation[], files: Artifact[]): HandoffCard[] {
  return rows.map(({ citationsJson, conversationId: _conversation, ...d }) => ({
    ...d,
    citations: citationsJson ? JSON.parse(citationsJson) : [],
    imageIds: files.filter((f) => f.delegationId === d.id && f.kind === "image").map((f) => f.id),
    ...(d.helperChatId && { steps: stepViews(d.helperChatId) }),
  }));
}
// The job a helper chat was made for.
export const getHelperJob = (chatId: string) => db.select().from(delegations).where(eq(delegations.helperChatId, chatId)).get();
export const helperChatIds = () => db.select({ id: delegations.helperChatId }).from(delegations).where(isNotNull(delegations.helperChatId)).all().map((d) => d.id!);
export const getHandoffCards = (conversationId: string) =>
  toCards(getDelegations(conversationId), db.select().from(artifacts).where(eq(artifacts.conversationId, conversationId)).all());
export function getHandoffCard(id: string): HandoffCard | undefined {
  const row = getDelegation(id);
  return row && toCards([row], db.select().from(artifacts).where(eq(artifacts.delegationId, id)).all())[0];
}

// Teammates whose latest handoff in the past hour ran out of quota or was signed out. Claude is told, so it does not keep trying.
export function recentProviderTrouble(): { provider: string; problem: string }[] {
  const rows = db.select().from(delegations).where(gte(delegations.finishedAt, Date.now() - 60 * 60 * 1000)).orderBy(asc(delegations.finishedAt)).all();
  const latest = new Map(rows.map((r) => [r.provider, r]));
  return [...latest.values()].filter((r) => r.quotaHit || r.needsLogin)
    .filter((r) => r.provider !== "open" || getSetting("open_place") === "huggingface") // trouble at Hugging Face says nothing about a model on this Mac
    .map((r) => ({ provider: r.provider, problem: r.quotaHit ? "out of quota or rate-limited" : "signed out or not set up" }));
}

// Money spent on one teammate's paid path since a moment in time (the start of the billing cycle), estimates included.
// Claude's council seat is not counted here: what it costs is already on the message.
const ranAt = sql<number>`coalesce(${delegations.startedAt}, ${delegations.createdAt})`; // a card can wait for an OK, or in line, until after a new billing cycle began
export function paidSpendSince(provider: "grok" | "open", since: number, conversationId?: string): number {
  const row = db.select({ total: sql<number>`coalesce(sum(${delegations.costUsd}), 0)` }).from(delegations)
    .where(and(eq(delegations.provider, provider), eq(delegations.accessPath, "api"), gte(ranAt, since), conversationId === undefined ? undefined : eq(delegations.conversationId, conversationId))).get();
  return row?.total ?? 0;
}

export const getSetting = (key: string) => db.select().from(settings).where(eq(settings.key, key)).get()?.value;
export function setSetting(key: string, value: string) {
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

// What Claude cost since a moment in time (the start of the billing cycle).
export function claudeSpendSince(since: number, conversationId?: string): number {
  const row = db.select({ total: sql<number>`coalesce(sum(${messages.costUsd}), 0)` }).from(messages)
    .where(and(gte(messages.createdAt, since), conversationId === undefined ? undefined : eq(messages.conversationId, conversationId))).get();
  return row?.total ?? 0;
}
export function dearestAnswerSince(since: number): number {
  return db.select({ most: sql<number>`coalesce(max(${messages.costUsd}), 0)` }).from(messages).where(gte(messages.createdAt, since)).get()?.most ?? 0;
}
// Real money one chat has spent: Claude, Grok and the open model together. What runs on a ChatGPT, Google or Grok plan costs nothing here.
export const chatSpend = (conversationId: string) => claudeSpendSince(0, conversationId) + paidSpendSince("grok", 0, conversationId) + paidSpendSince("open", 0, conversationId);

// --- numbers for the Usage page

export function usageSince(since: number) {
  const answers = db.select({ count: sql<number>`count(*)` }).from(messages).where(and(eq(messages.role, "assistant"), gte(messages.createdAt, since), or(isNull(messages.model), like(messages.model, "claude%")))).get()!.count; // Claude's own: the others run on a plan
  const handoffs = db.select({
    provider: delegations.provider,
    total: sql<number>`count(*)`,
    done: sql<number>`sum(${delegations.status} = 'done')`,
    failed: sql<number>`sum(${delegations.status} = 'failed')`,
    quotaHits: sql<number>`sum(coalesce(${delegations.quotaHit}, 0))`,
    averageSeconds: sql<number | null>`avg(case when ${delegations.status} = 'done' then (${delegations.finishedAt} - ${delegations.startedAt}) / 1000.0 end)`,
    apiSpend: sql<number>`coalesce(sum(case when ${delegations.accessPath} = 'api' then ${delegations.costUsd} end), 0)`,
  }).from(delegations).where(and(gte(ranAt, since), ne(delegations.provider, "helper"))).groupBy(delegations.provider).all(); // a helper chat is Claude itself: its answers count as answers
  const quotaEvents = db.select({ provider: delegations.provider, at: delegations.finishedAt, error: delegations.error }).from(delegations)
    .where(and(eq(delegations.quotaHit, true), gte(ranAt, since))).orderBy(desc(delegations.finishedAt)).limit(20).all();
  return { answers, handoffs, quotaEvents };
}

// The history at the top of the Usage page: what was done on each day, and which chats used the most. Days are this Mac's own, not UTC.
// A handoff counts once it ran, so a denied one does not. "council" rows are only the approval step, and a helper chat is a chat of its own here.
export function usageHistory(from: number, to: number) {
  const answered = and(gte(messages.createdAt, from), lt(messages.createdAt, to));
  const ran = and(gte(delegations.startedAt, from), lt(delegations.startedAt, to), notInArray(delegations.provider, ["council", "helper"]));
  const answerDay = sql<string>`date(${messages.createdAt} / 1000, 'unixepoch', 'localtime')`;
  const handoffDay = sql<string>`date(${delegations.startedAt} / 1000, 'unixepoch', 'localtime')`;
  const count = sql<number>`count(*)`;
  const answers = db.select({ day: answerDay, key: messages.model, count }).from(messages).where(and(answered, eq(messages.role, "assistant"))).groupBy(answerDay, messages.model).all();
  const handoffs = db.select({ day: handoffDay, key: delegations.provider, count }).from(delegations).where(ran).groupBy(handoffDay, delegations.provider).all();

  // The user's own messages are read too: an answer stopped before its first word has its cost there.
  const spent = db.select({
    id: conversations.id, title: conversations.title,
    answers: sql<number>`sum(${messages.role} = 'assistant')`,
    tokens: sql<number>`coalesce(sum(${messages.tokensIn} + ${messages.tokensOut}), 0)`,
    paid: sql<number>`coalesce(sum(${messages.costUsd}), 0)`,
  }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).where(answered).groupBy(conversations.id).all();
  const handedOff = db.select({
    id: conversations.id, title: conversations.title, handoffs: count,
    // Not Claude's council seat: what it costs is already on the message.
    paid: sql<number>`coalesce(sum(case when ${delegations.accessPath} = 'api' and ${delegations.provider} != 'claude' then ${delegations.costUsd} end), 0)`,
  }).from(delegations).innerJoin(conversations, eq(conversations.id, delegations.conversationId)).where(ran).groupBy(conversations.id).all();
  const chats = new Map(spent.map((c) => [c.id, { ...c, handoffs: 0 }]));
  for (const h of handedOff) {
    const c = chats.get(h.id) ?? { id: h.id, title: h.title, answers: 0, tokens: 0, paid: 0, handoffs: 0 };
    chats.set(h.id, { ...c, handoffs: h.handoffs, paid: c.paid + h.paid });
  }
  const topChats = [...chats.values()].filter((c) => c.answers + c.handoffs + c.paid > 0)
    .sort((a, b) => b.tokens - a.tokens || b.answers + b.handoffs - (a.answers + a.handoffs)).slice(0, 10);

  const first = db.select({ at: sql<number | null>`min(${messages.createdAt})` }).from(messages).get()?.at ?? null;
  // ChatGPT's and Gemini's own answers count with their handoffs. "claude" is its council seat, so its answers have a name of their own.
  const byClaude = (a: { key: string | null }) => whoIs(a.key) === "claude";
  return { work: [...answers.map((a) => ({ ...a, key: byClaude(a) ? "answers" : whoIs(a.key) })), ...handoffs], models: answers.filter(byClaude), topChats, hasEarlier: first != null && first < from };
}
