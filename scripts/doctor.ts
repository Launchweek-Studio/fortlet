// Doctor: checks every login and tool Fortlet needs, and prints the exact fix for anything missing.
// Run with: npm run doctor   (or: pnpm run doctor. Plain "pnpm doctor" is pnpm's own built-in command.)
// The same checks run from the Providers page in the app (lib/providers/health.ts).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import Database from "better-sqlite3";
import { parse } from "yaml";
import { dataDir } from "../lib/data-dir";
import { fullChecks, type OpenChoice } from "../lib/providers/health";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root); // the checks keep their scratch files under this project's data folder
const envFile = join(root, ".env.local");
// Keys are read into this object only. They are never put in process.env, so no CLI can inherit them.
const fileKeys = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
// Not a key, only an address on this Mac. The checks read it the way the app does.
if (fileKeys.OLLAMA_URL) process.env.OLLAMA_URL ??= fileKeys.OLLAMA_URL;

// What was chosen in Settings. Only read, never changed, and a missing or broken database is no reason to stop.
function saved(key: string): string | undefined {
  const db = new Database(dataDir("fortlet.db"), { readonly: true, fileMustExist: true });
  return (db.prepare("select value from settings where key = ?").get(key) as { value: string } | undefined)?.value;
}
function claudeRunsOn(): "key" | "own" {
  try { return saved("claude_runs_on") === "own" ? "own" : "key"; } catch { return "key"; }
}
// The open model the user switched on, if any.
function chosenOpenModel(): OpenChoice | undefined {
  try {
    if (parse(readFileSync(join(root, "config", "providers.yaml"), "utf8")).providers.open?.enabled === false) return;
    const place = saved("open_place") ?? "off", model = saved(`open_model_${place}`);
    return model ? { place, model } : undefined;
  } catch { /* the app was never started, or the file has a mistake the app itself explains */ }
}

console.log("Fortlet doctor: checking logins and tools (about a minute)...\n");
const checks = await fullChecks((name) => (fileKeys[name] ?? process.env[name])?.trim() || undefined, chosenOpenModel(), claudeRunsOn());

const icon = { ok: "✓", warn: "!", fail: "✗" };
for (const c of checks) {
  console.log(`${icon[c.status]} ${c.name}: ${c.detail}`);
  if (c.fix) console.log(`    fix: ${c.fix}`);
}
const fails = checks.filter((c) => c.status === "fail").length;
const warns = checks.filter((c) => c.status === "warn").length;
console.log(fails + warns === 0 ? "\nAll green." : `\n${fails} to fix, ${warns} optional warning${warns === 1 ? "" : "s"}.`);
process.exitCode = fails ? 1 : 0;
