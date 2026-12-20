import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import { addArtifact } from "@/lib/db/queries";
import type { CliResult } from "./run-subprocess";
import type { DelegateResult, ImageArtifact, ProviderId } from "./types";
import { dataDir } from "../data-dir";

// Every run gets a fresh, empty folder. A CLI never runs in the repo or the home folder.
export function scratchDir(taskId: string) {
  const dir = dataDir("scratch", taskId);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

// Moves every new image the CLI left in its scratch folder into data/artifacts/<conversation>/ and records it.
export function collectImages(dir: string, conversationId: string, delegationId: string, skipNames: Set<string>): ImageArtifact[] {
  const out: ImageArtifact[] = [];
  const target = dataDir("artifacts", conversationId);
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const mime = IMAGE_MIME[extname(entry.name).toLowerCase()];
    // Reference images were copied into the top of the folder: skip those, but keep a result saved elsewhere under the same name.
    if (!entry.isFile() || !mime || (entry.parentPath === dir && skipNames.has(entry.name))) continue;
    mkdirSync(target, { recursive: true });
    const artifactId = crypto.randomUUID();
    const path = join(target, artifactId + extname(entry.name).toLowerCase());
    renameSync(join(entry.parentPath, entry.name), path);
    addArtifact({ id: artifactId, conversationId, delegationId, kind: "image", path, mime });
    out.push({ artifactId, path, mime });
  }
  return out;
}

export const firstLine = (s: string) => s.trim().split("\n")[0]?.slice(0, 200) ?? "";

// Turns a failed CLI run into a plain-English result. Returns null when the run succeeded.
export function failure(provider: ProviderId, name: string, loginFix: string, r: CliResult, started: number): DelegateResult | null {
  const base = { provider, ok: false, text: "", images: [], citations: [], durationMs: Date.now() - started, path: "plan" as const };
  if (r.cancelled) return { ...base, error: "Cancelled." };
  if (r.missing) return { ...base, needsLogin: true, error: `${name} is not installed. The Providers page shows how to set it up.` };
  if (r.needsLogin) return { ...base, needsLogin: true, error: `${name} is signed out. Fix: run "${loginFix}" in Terminal.` };
  if (r.quotaHit) return { ...base, quotaHit: true, error: `${name} is out of quota or rate-limited right now. Not retried.${r.quotaNote ? ` It said: "${r.quotaNote}"` : ""}` };
  if (r.timedOut) return { ...base, error: `${name} took too long and was stopped.` };
  if (r.code !== 0) return { ...base, error: `${name} failed: ${firstLine(r.stderr || r.stdout) || `exit code ${r.code}`}` };
  return null;
}
