import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { collectImages, failure, firstLine, scratchDir } from "./artifacts";
import { runCli, runSubprocess, withLimit } from "./run-subprocess";
import type { DelegateRequest, DelegateResult } from "./types";

const NAME = "ChatGPT (Codex CLI)";
const LOGIN_FIX = "codex login";

// ChatGPT through the official Codex CLI in headless mode, on the user's ChatGPT plan.
// Flags verified against `codex exec --help` (codex-cli 0.164.0).
export async function askChatGPT(req: DelegateRequest): Promise<DelegateResult> {
  const started = Date.now();
  const dir = scratchDir(req.taskId);
  const isImage = req.mode !== "text";
  const count = Number(req.options?.count) || 1;
  const size = String(req.options?.size ?? "1024x1024");

  const references: string[] = [];
  if (req.mode === "image_edit") {
    for (const file of req.files ?? []) {
      copyFileSync(file, join(dir, basename(file)));
      references.push(basename(file));
    }
  }

  const prompt = !isImage
    ? `Answer the task below directly. Do not create or modify files or run commands unless the task requires it.\n\nTask: ${req.brief}`
    : `Use your built-in image generation (the $imagegen skill) to produce exactly ${count} image${count > 1 ? "s" : ""} at size ${size}. ` +
      `Do not write code to draw the image. Save the final image${count > 1 ? "s" : ""} as PNG file${count > 1 ? "s" : ""} in ./out/ inside the current working directory (create the folder). ` +
      (references.length ? `Edit or build on these reference images in the current folder: ${references.map((r) => `./${r}`).join(", ")}. ` : "") +
      `When done, reply with one short line describing what you made.\n\nImage brief: ${req.brief}`;

  let lastMessage = "";
  const r = await withLimit("chatgpt", 1, async () => {
    req.onRunning?.();
    // Asking the CLI itself is the reliable way to know it is signed in.
    const status = await runSubprocess({ cmd: "codex", args: ["login", "status"], timeoutMs: 15_000 });
    const said = status.stdout + status.stderr;
    if (!status.missing && (!/logged in/i.test(said) || /not logged in/i.test(said))) { // "Not logged in" also contains "logged in"
      return { ...status, code: 1, needsLogin: true, quotaHit: false, cancelled: false };
    }
    return runCli({
      taskId: req.taskId,
      cmd: "codex",
      args: ["exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write", "--cd", dir, "--output-last-message", join(dir, "answer.md"), prompt],
      cwd: dir,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
      onLine: (line) => {
        try {
          const event = JSON.parse(line);
          if (event.type === "item.completed" && event.item?.type === "agent_message") {
            lastMessage = event.item.text;
            req.onProgress?.(firstLine(lastMessage));
          } else if (event.type === "item.started" && event.item?.type === "command_execution") {
            req.onProgress?.(isImage ? "Saving the image…" : "Running a command…");
          }
        } catch { /* not a JSON line */ }
      },
    });
  });

  const failed = failure("chatgpt", NAME, LOGIN_FIX, r, started);
  if (failed) return failed;

  const answerFile = join(dir, "answer.md");
  // Codex links the files it made by their full path on this Mac. Keep the label, drop the path.
  const text = (lastMessage || (existsSync(answerFile) ? readFileSync(answerFile, "utf8").trim() : "")).replace(/\[([^\]]+)\]\(<?\/[^)]*\)/g, "$1");
  const images = isImage ? collectImages(dir, req.conversationId, req.taskId, new Set(references)) : [];
  const base = { provider: "chatgpt" as const, text, images, citations: [], durationMs: Date.now() - started, path: "plan" as const };
  if (isImage && images.length === 0) return { ...base, ok: false, error: "ChatGPT finished but did not save an image." };
  if (!isImage && !text) return { ...base, ok: false, error: "ChatGPT returned an empty answer." };
  return { ...base, ok: true };
}
