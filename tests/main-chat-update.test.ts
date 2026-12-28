// The database update that brings the main chat: tried on a filled copy of the database as Fortlet 1.1 leaves it.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";

test("projects and chats from before keep everything, and deleting a chat still works", () => {
  const folder = mkdtempSync(join(tmpdir(), "fortlet-test-update-")), old = join(folder, "drizzle");
  cpSync(join(process.cwd(), "drizzle"), old, { recursive: true });
  const journal = join(old, "meta", "_journal.json"), all = JSON.parse(readFileSync(journal, "utf8"));
  writeFileSync(journal, JSON.stringify({ ...all, entries: all.entries.slice(0, 10) }));
  const db = new Database(join(folder, "copy.db"));
  db.pragma("foreign_keys = ON");
  migrate(drizzle(db), { migrationsFolder: old });
  db.exec(`
    insert into projects (id, name, folder, created_at) values ('p', 'Shop', '/shop', 1);
    insert into conversations (id, title, model, project_id, sdk_session_id, created_at, updated_at) values ('c', 'Old chat', 'claude-opus-5-6', 'p', 's', 1, 2), ('d', 'Loose', 'claude-opus-5-6', null, null, 1, 2);
    insert into messages (id, conversation_id, role, content_md, created_at) values ('m', 'c', 'user', 'Make a page', 3);
    insert into delegations (id, conversation_id, provider, mode, brief, status, created_at) values ('h', 'c', 'gemini', 'research', 'Find it', 'done', 4);
    insert into file_steps (id, project_id, conversation_id, message_id, kind, before, after, created_at) values ('f', 'p', 'c', 'm', 'answer', 'x', 'y', 5);`);
  const tables = ["projects", "conversations", "messages", "delegations", "file_steps"];
  const rows = () => tables.map((t) => db.prepare(`select * from ${t}`).all() as object[]);
  const before = rows();
  migrate(drizzle(db), { migrationsFolder: join(process.cwd(), "drizzle") });
  for (const [i, table] of rows().entries()) expect(table, tables[i]).toMatchObject(before[i]);
  expect(db.prepare("select main_chat_id, memory_json from projects").get()).toEqual({ main_chat_id: null, memory_json: "{}" });
  expect(db.pragma("integrity_check", { simple: true })).toBe("ok");

  db.exec("update projects set main_chat_id = 'c'; update delegations set conversation_id = 'd', helper_chat_id = 'c'; delete from conversations where id = 'c'");
  expect(db.prepare("select main_chat_id from projects").pluck().get()).toBeNull();
  expect(db.prepare("select helper_chat_id from delegations").pluck().get()).toBeNull();
  db.close();
  rmSync(folder, { recursive: true });
});
