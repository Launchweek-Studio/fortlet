// The automatic copies of the chat database: before an update, once a day, and only the newest seven.
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const updates = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries.length as number;
const root = join(process.env.FORTLET_DATA_DIR!, "..");
let data = "", number = 0;
const copies = () => readdirSync(join(data, "chat-backups")).sort();
const startFortlet = async () => {
  vi.resetModules();
  delete (globalThis as { __fortletDb?: unknown }).__fortletDb;
  return import("@/lib/db/queries");
};
const read = (file: string, question: string) => {
  const db = new Database(join(data, file), { readonly: true });
  try { return db.prepare(question).pluck().all(); } finally { db.close(); }
};
const updatesIn = (file: string) => read(file, "select count(*) from __drizzle_migrations")[0];

// A database from before the last update (or one with only the first few), with one chat that is still only in the "-wal" file.
function oldDatabase(have = updates - 1) {
  const steps = join(data, "older-updates");
  cpSync("drizzle", steps, { recursive: true });
  const journal = JSON.parse(readFileSync(join(steps, "meta", "_journal.json"), "utf8"));
  writeFileSync(join(steps, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, have) }));
  const db = new Database(join(data, "fortlet.db"));
  db.pragma("journal_mode = WAL");
  migrate(drizzle(db), { migrationsFolder: steps });
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.exec("insert into conversations (id, title, model, created_at, updated_at) values ('one', 'My plant shop', 'x', 1, 1)");
  return db; // left open: closing it would move the chat out of the "-wal" file
}

beforeEach(() => {
  data = join(root, `backups-${number++}`);
  mkdirSync(data, { recursive: true });
  process.env.FORTLET_DATA_DIR = data;
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date(2026, 11, 21, 9, 30) });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

test("an update first makes a copy that opens and has every chat, also the newest", async () => {
  const old = oldDatabase();
  const { listConversations } = await startFortlet();
  expect(copies()).toEqual(["chats-2026-12-21-at-09-30-00-before-update.db"]);
  expect(read(`chat-backups/${copies()[0]}`, "select title from conversations")).toEqual(["My plant shop"]);
  expect(updatesIn(`chat-backups/${copies()[0]}`)).toBe(updates - 1);
  expect(updatesIn("fortlet.db")).toBe(updates);
  expect(listConversations().map((c) => c.title)).toEqual(["My plant shop"]);
  expect(statSync(data).mode & 0o777).toBe(0o700); // closed to other accounts on this Mac, also a folder from before
  old.close();
});

test("no copy, no update: Fortlet does not start and says why", async () => {
  const old = oldDatabase();
  writeFileSync(join(data, "chat-backups"), "a file where the folder should be");
  await expect(startFortlet()).rejects.toThrow(/did not start.+safety copy.+changed nothing/);
  expect(updatesIn("fortlet.db")).toBe(updates - 1);
  old.close();
});

test("one copy a day while Fortlet stays open, the newest seven stay, and nothing else is deleted", async () => {
  writeFileSync(join(data, "fortlet.db.before-move"), "made by hand");
  await startFortlet();
  writeFileSync(join(data, "chat-backups", "my own copy.db"), "made by hand");
  await startFortlet(); // a second start on the same day adds nothing
  expect(copies()).toEqual(["chats-2026-12-21-at-09-30-00.db", "my own copy.db"]);
  vi.advanceTimersByTime(9 * 24 * 60 * 60 * 1000);
  expect(copies().map((name) => name.slice(0, 16))).toEqual([...[24, 25, 26, 27, 28, 29, 30].map((day) => `chats-2026-12-${day}`), "my own copy.db"]);
  expect(readdirSync(data)).toContain("fortlet.db.before-move");
});

test("a daily copy that fails is reported, and the chats still open", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  writeFileSync(join(data, "chat-backups"), "a file where the folder should be");
  const { listConversations } = await startFortlet();
  expect(listConversations()).toEqual([]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("could not make today's safety copy"));
});

test("the database of Fortlet 1.0.0 opens with every row of it unchanged, and a copy from before", async () => {
  const old = oldDatabase(8); // its updates, 0000 to 0007
  const tables = ["conversations", "messages", "delegations", "artifacts", "settings"];
  const columns = Object.fromEntries(tables.map((t) => [t, old.pragma(`table_info(${t})`) as { name: string; type: string }[]]));
  // Something in every column of every table, for two chats.
  for (const n of [1, 2]) for (const t of tables) {
    const values = columns[t].map((c) => (c.name === "conversation_id" ? `conversations-${n}` : c.name === "id" ? `${t}-${n}` : c.type === "text" ? `${c.name} ${n} é "'` : c.type === "real" ? n / 3 : n));
    old.prepare(`insert into ${t} (${columns[t].map((c) => c.name)}) values (${values.map(() => "?")})`).run(...values);
  }
  const rows = (db: Database.Database) => tables.map((t) => db.prepare(`select ${columns[t].map((c) => c.name)} from ${t} order by rowid`).all());
  const before = rows(old);
  expect(before.map((r) => r.length)).toEqual([3, 2, 2, 2, 2]);
  old.close();

  const { getConversation, getMessages } = await startFortlet();
  const now = new Database(join(data, "fortlet.db"), { readonly: true }), copy = new Database(join(data, "chat-backups", copies()[0]), { readonly: true });
  expect(rows(now)).toEqual(before);
  expect(rows(copy)).toEqual(before);
  expect(now.pragma("foreign_key_check")).toEqual([]);
  now.close(); copy.close();
  expect(updatesIn("fortlet.db")).toBe(updates);
  expect(getConversation("conversations-1")).toMatchObject({ projectId: null });
  expect(getMessages("conversations-1")).toMatchObject([{ model: null }]); // written before Fortlet saved who answered
});
