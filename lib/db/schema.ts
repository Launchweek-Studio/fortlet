import { integer, real, sqliteTable, text, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { LEVEL_IDS } from "../thinking";

// All times are milliseconds since 1970.

// A folder where Claude builds an app. Fortlet never deletes the folder itself.
export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  folder: text("folder").notNull().unique(), // the real path, with no links in it
  freedom: text("freedom", { enum: ["free", "ask"] }).notNull().default("free"),
  sitesJson: text("sites_json").notNull().default("[]"), // websites the user lets Claude reach from this project
  leaveOutFrom: integer("leave_out_from"), // files of this many bytes or more are left out of undo: the user's answer when the folder was too big
  undoBytes: integer("undo_bytes").notNull().default(0), // disk space the copies for undo take up
  mainChatId: text("main_chat_id").references((): AnySQLiteColumn => conversations.id, { onDelete: "set null" }), // the one chat that sends out helper chats. Empty in a project from before there was one, until the user opens it
  memoryJson: text("memory_json").notNull().default("{}"), // the memory page: { goal, plan, decisions, done } (lib/memory-page.ts)
  createdAt: integer("created_at").notNull(),
});

export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  model: text("model").notNull(),
  level: text("level", { enum: LEVEL_IDS }), // how hard that model thinks here (lib/thinking.ts). Empty: as hard as it usually does
  council: text("council"), // who sits in the council that every message here goes to, like "claude,chatgpt,gemini". Empty: no council
  projectId: text("project_id").references(() => projects.id), // empty for an ordinary chat, which has no access to files
  sdkSessionId: text("sdk_session_id"),
  sessionCostUsd: real("session_cost_usd"), // the running total Claude last reported for that session, earlier answers included
  toldJson: text("told_json"), // what Claude was last told in that session about things that can change (Parts in lib/orchestrator/prompt.ts). Empty for a session from before Fortlet kept this
  draftMd: text("draft_md"), // the answer being written right now, so closing the app does not lose it
  unseen: text("unseen", { enum: ["finished", "failed"] }), // how the last answer ended, until the chat has been on screen
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["user", "assistant"] }).notNull(),
  contentMd: text("content_md").notNull(),
  model: text("model"), // who wrote this answer, or who the user's message was sent to: a Claude model, "chatgpt", "gemini" or "chatgpt:<model>" (lib/who-answers.ts). Empty in chats from before Fortlet 1.1: that was always Claude
  tokensIn: integer("tokens_in"),
  tokensOut: integer("tokens_out"),
  costUsd: real("cost_usd"),
  attachmentsJson: text("attachments_json"), // files attached to this message: [{ id, name, mime }]
  createdAt: integer("created_at").notNull(),
});

export const delegations = sqliteTable("delegations", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  messageId: text("message_id"),
  provider: text("provider").notNull(),
  mode: text("mode").notNull(),
  accessPath: text("access_path"), // "plan" (a teammate's own plan), "api" (paid) or "local" (a model on this Mac)
  model: text("model"), // the open model that did this, or the one picked with @chatgpt:name or @gemini:name
  brief: text("brief").notNull(),
  status: text("status").notNull(),
  resultText: text("result_text"),
  truncated: integer("truncated", { mode: "boolean" }),
  error: text("error"),
  quotaHit: integer("quota_hit", { mode: "boolean" }),
  needsLogin: integer("needs_login", { mode: "boolean" }),
  costUsd: real("cost_usd"),
  costEstimated: integer("cost_estimated", { mode: "boolean" }), // true when the real cost is not known: it was not reported, or the call was stopped
  citationsJson: text("citations_json"), // sources the teammate returned, kept so cards survive a reload
  note: text("note"), // why this handoff is waiting for the user's OK
  helperChatId: text("helper_chat_id").references((): AnySQLiteColumn => conversations.id, { onDelete: "set null" }), // provider "helper" only: the chat that does this job. Empty until it starts
  createdAt: integer("created_at").notNull().default(0),
  startedAt: integer("started_at"),
  finishedAt: integer("finished_at"),
});

export const artifacts = sqliteTable("artifacts", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  delegationId: text("delegation_id"),
  kind: text("kind").notNull(), // "image" (made by a teammate) or "upload" (attached by the user)
  name: text("name"), // an upload's original file name
  path: text("path").notNull(),
  mime: text("mime").notNull(),
  createdAt: integer("created_at").notNull(),
});

// What one answer, or one undo, did to a project's files: a copy of the folder before it and one after it.
// The copies are "trees" in the project's own undo folder (lib/undo.ts).
export const fileSteps = sqliteTable("file_steps", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  messageId: text("message_id").notNull(), // the user's message that was answered, or the one next to the "Undo from here" that was clicked
  kind: text("kind", { enum: ["answer", "undo", "back"] }).notNull(),
  before: text("before"), // empty once the copies were cleaned up
  after: text("after"), // empty when Fortlet closed before it could make this copy
  filesJson: text("files_json").notNull().default("[]"), // the first changed files, for the list in the chat: [{ path, change }]
  fileCount: integer("file_count").notNull().default(0),
  notCoveredJson: text("not_covered_json").notNull().default("[]"), // files and folders that are not in the copies, so undo leaves them alone
  createdAt: integer("created_at").notNull(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export type Project = typeof projects.$inferSelect;
export type FileStep = typeof fileSteps.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Delegation = typeof delegations.$inferSelect;
export type Artifact = typeof artifacts.$inferSelect;
