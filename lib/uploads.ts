import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { addArtifact, getArtifact } from "@/lib/db/queries";
import { dataDir } from "@/lib/data-dir";

// Files attached to a message. They are saved under data/uploads/<conversation>/ with generated names.
export interface Upload { id: string; name: string; mime: string; path: string; size: number }
// The content blocks Claude's Messages API takes, limited to the three kinds used here.
export type ClaudeBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string }; title: string };

const MB = 1024 * 1024;
export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 20 * MB;
export const MAX_TOTAL_BYTES = 50 * MB; // next.config.ts allows a little more than this per request
const CLAUDE_IMAGE_BYTES = 5 * MB; // the largest image Claude accepts
const CLAUDE_TEXT_CHARS = 150_000;

const IMAGE: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const TEXT = new Set((
  ".txt .md .markdown .csv .tsv .json .jsonl .yaml .yml .toml .xml .html .htm .css .js .jsx .ts .tsx .mjs .cjs .py .rb .go .rs .java .kt .swift " +
  ".c .h .cpp .hpp .cs .php .sh .zsh .bash .sql .r .lua .pl .scala .dart .vue .svelte .ini .cfg .conf .log .tex .srt .vtt .svg"
).split(" "));

// What kind of file this is, or null when Fortlet does not take it.
function kindOf(file: File): { mime: string; ext: string } | null {
  const ext = extname(file.name).toLowerCase().replace(/[^.a-z0-9]/g, "");
  if (IMAGE[ext]) return { mime: IMAGE[ext], ext };
  if (ext === ".pdf") return { mime: "application/pdf", ext };
  if (TEXT.has(ext) || file.type.startsWith("text/")) return { mime: "text/plain", ext: ext || ".txt" };
  return null;
}

// Why these files cannot be attached, or null when they are fine. Checked before anything is saved.
export function uploadProblem(files: File[]): string | null {
  if (files.length > MAX_FILES) return `Attach at most ${MAX_FILES} files per message.`;
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_TOTAL_BYTES) return "Those files are too large together (the limit is 50 MB per message).";
  for (const f of files) {
    if (!kindOf(f)) return `"${f.name}" cannot be attached. Fortlet takes images (PNG, JPG, GIF, WebP), PDFs, and text or code files.`;
    if (f.size > MAX_FILE_BYTES) return `"${f.name}" is too large (the limit is 20 MB per file).`;
  }
  return null;
}

export async function saveUploads(conversationId: string, files: File[]): Promise<Upload[]> {
  const dir = dataDir("uploads", conversationId);
  const out: Upload[] = [];
  for (const file of files) {
    const kind = kindOf(file)!;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (kind.mime === "text/plain" && bytes.subarray(0, 8000).includes(0)) throw new Error(`"${file.name}" does not look like a text file.`);
    if (kind.mime === "application/pdf" && bytes.subarray(0, 5).toString() !== "%PDF-") throw new Error(`"${file.name}" is not a real PDF.`);
    mkdirSync(dir, { recursive: true });
    const id = crypto.randomUUID();
    const path = join(dir, id + kind.ext); // never the name the browser sent
    writeFileSync(path, bytes);
    const name = file.name.replace(/[\u0000-\u001f"\\/]/g, "_").slice(0, 120) || "file";
    addArtifact({ id, conversationId, delegationId: null, kind: "upload", name, path, mime: kind.mime });
    out.push({ id, name, mime: kind.mime, path, size: bytes.length });
  }
  return out;
}

// The files of a message that was sent before, as far as they are still there.
export const uploadsOf = (attachmentsJson: string | null): Upload[] =>
  (JSON.parse(attachmentsJson ?? "[]") as { id: string }[]).flatMap(({ id }) => {
    const file = getArtifact(id);
    return file && existsSync(file.path) ? [{ id, name: file.name ?? "file", mime: file.mime, path: file.path, size: statSync(file.path).size }] : [];
  });

// The attached files as Claude reads them: a list with their ids (for handoffs), then each file's content.
export function claudeBlocks(uploads: Upload[], openModelOn = false): ClaudeBlock[] {
  const notes: string[] = [];
  const blocks: ClaudeBlock[] = [];
  for (const u of uploads) {
    let note = `- id ${u.id}: ${u.name} (${u.mime})`;
    if (u.mime.startsWith("image/")) {
      if (u.size <= CLAUDE_IMAGE_BYTES) blocks.push({ type: "image", source: { type: "base64", media_type: u.mime, data: readFileSync(u.path).toString("base64") } });
      else note += ". Too large to show you directly, but a teammate can still be given it by id.";
    } else if (u.mime === "application/pdf") {
      blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: readFileSync(u.path).toString("base64") }, title: u.name });
    } else {
      const text = readFileSync(u.path, "utf8");
      blocks.push({ type: "text", text: `<file name="${u.name}">\n${text.slice(0, CLAUDE_TEXT_CHARS)}\n</file>${text.length > CLAUDE_TEXT_CHARS ? `\n(Only the first ${CLAUDE_TEXT_CHARS} characters of ${u.name} are shown. Hand the file to Gemini by id to read all of it.)` : ""}` });
    }
    notes.push(note);
  }
  const list = `The user attached these files. To give one to a teammate, pass its id in reference_images (ask_chatgpt)${openModelOn ? ", files (ask_gemini) or, for text and code only, files (ask_open)" : " or files (ask_gemini)"}:\n${notes.join("\n")}`;
  return [{ type: "text", text: list }, ...blocks];
}
