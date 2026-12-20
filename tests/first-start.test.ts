// A brand-new copy of Fortlet: "next build" starts several helpers at once, and each of them creates or updates the same database.
import { spawn } from "node:child_process";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, test } from "vitest";

const folders = Array.from({ length: 6 }, (_, i) => join(process.env.FORTLET_DATA_DIR!, "..", `new-${i}`));
// One program: it opens every folder's database, each at the same moment as the other programs.
const program = (at: number) => new Promise<string>((done) => {
  const code = `for (const [i, folder] of ${JSON.stringify(folders)}.entries()) {
    process.env.FORTLET_DATA_DIR = folder; delete globalThis.__fortletDb;
    while (Date.now() < ${at} + i * 400);
    await import("./lib/db/queries.ts?" + i);
  }`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code]);
  let said = "";
  child.stderr.on("data", (d) => (said += d));
  child.on("close", (exit) => done(exit ? /\w*Error: .+/.exec(said)?.[0] ?? said : "fine"));
});

test("six programs that create the same new database at the same moment all get it", async () => {
  const at = Date.now() + 2500;
  expect(await Promise.all(Array.from({ length: 6 }, () => program(at)))).toEqual(Array(6).fill("fine"));
  for (const folder of folders) {
    const db = new Database(join(folder, "fortlet.db"), { readonly: true });
    const { all, different } = db.prepare("select count(*) as 'all', count(distinct hash) as different from __drizzle_migrations").get() as { all: number; different: number };
    db.close();
    expect(all).toBeGreaterThan(0);
    expect(all).toBe(different); // no step of the set-up ran twice
  }
});
