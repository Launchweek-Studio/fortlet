import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// All times are milliseconds since 1970.
export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  model: text("model").notNull(),
  sdkSessionId: text("sdk_session_id"),
  sessionCostUsd: real("session_cost_usd"), // the running total Claude last reported for that session, earlier answers included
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
  model: text("model"), // the open model that did this, kept here because the choice in Settings can change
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

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Delegation = typeof delegations.$inferSelect;
export type Artifact = typeof artifacts.$inferSelect;
