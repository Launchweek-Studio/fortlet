import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import type Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { dataDir } from "../data-dir";

const FOLDER = "chat-backups"; // copies made by hand are outside it, so they are never cleaned up
const KEEP = 7;
const copies = () => readdirSync(dataDir(FOLDER)).filter((name) => /^chats-\d{4}-.+\.db$/.test(name)).sort();
const localTime = () => new Date().toLocaleString("sv"); // Swedish dates are written 2026-12-21 21:09:33, so names sort by age

function copyChats(sqlite: Database.Database, why = "") {
  mkdirSync(dataDir(FOLDER), { recursive: true });
  const unfinished = dataDir(FOLDER, "unfinished-copy");
  rmSync(unfinished, { force: true });
  // SQLite writes the copy itself: the newest chats can still be in the "-wal" file next to the database, which a plain file copy misses.
  sqlite.prepare("vacuum into ?").run(unfinished);
  renameSync(unfinished, dataDir(FOLDER, `chats-${localTime().replace(" ", "-at-").replaceAll(":", "-")}${why}.db`));
  for (const old of copies().slice(0, -KEEP)) rmSync(dataDir(FOLDER, old), { force: true });
}

function copyOncePerDay(sqlite: Database.Database) {
  try {
    mkdirSync(dataDir(FOLDER), { recursive: true });
    if (!copies().some((name) => name.startsWith(`chats-${localTime().slice(0, 10)}`))) copyChats(sqlite);
  } catch (e) {
    console.warn(`Fortlet could not make today's safety copy of your chats, and tries again in an hour. Your chats still work. Reason: ${(e as Error).message}`);
  }
}

// Runs before the database is updated. No copy, no update: the error stops Fortlet from opening the database.
export function copyBeforeUpdate(sqlite: Database.Database, migrationsFolder: string) {
  if (!sqlite.prepare("select 1 from sqlite_master").get()) return; // brand new, nothing to lose
  const lastUpdate = Number(sqlite.prepare("select max(created_at) from __drizzle_migrations").pluck().get());
  if (!readMigrationFiles({ migrationsFolder }).some((step) => step.folderMillis > lastUpdate)) return;
  try {
    copyChats(sqlite, "-before-update");
  } catch (e) {
    throw new Error(`Fortlet did not start. It has to update your chat database, and could not make a safety copy first, so it changed nothing. Your chats are safe. Check that this Mac has free disk space and that the folder "${dataDir(FOLDER)}" can be written to, then start Fortlet again. Reason: ${(e as Error).message}`);
  }
}

export function keepDailyCopies(sqlite: Database.Database) {
  copyOncePerDay(sqlite);
  setInterval(copyOncePerDay, 60 * 60 * 1000, sqlite).unref(); // hourly, because Fortlet can stay open for days
}
