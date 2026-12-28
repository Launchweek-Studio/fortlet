// An answer in a chat from ChatGPT or Gemini instead of Claude. They run on the user's own plans through the same tools as a handoff.
import { basename } from "node:path";
import { getConversation, getDelegations } from "@/lib/db/queries";
import type { Message } from "@/lib/db/schema";
import { tidyJob } from "@/lib/providers/file-fence";
import { PROVIDERS } from "@/lib/providers/registry";
import { levelsOf } from "@/lib/providers/levels";
import { TIMEOUTS, type DelegateResult } from "@/lib/providers/types";
import type { ThinkingLevel } from "@/lib/thinking";
import type { Upload } from "@/lib/uploads";
import { NAMES, toolModel, whoIs, type Other } from "@/lib/who-answers";
import { savedChat, toLines } from "./saved-chat";

interface Question {
  model: string; level?: ThinkingLevel; conversationId: string; questionId: string;
  earlier: Message[]; // the chat up to the user's message
  begun: Message[]; // what Claude already wrote as an answer to it, before it had to stop
  text: string; uploads: Upload[]; signal: AbortSignal;
  onText: (delta: string) => void; onReset: () => void; onStatus: (text: string) => void;
}

function promptFor(who: Other, q: Question): string {
  return [
    `You are ${NAMES[who]}, answering the user in Fortlet, their private chat app on this Mac. Several AIs can answer in one chat, and this message is for you. Today is ${new Date().toDateString()}.
- Answer the user directly, in plain Markdown. Never use em dashes.
- An @name in a message only says which AI should answer it.
- Only your words reach the user, never a file or image you make. Do not create or change files, and do not run commands unless the message cannot be answered without one.
- You cannot bring in other AIs or have an image made from here. Only Claude can. When the message needs that, say so: a Claude model can be picked in the menu of the message box.`,
    savedChat(q.earlier, who).text || "The user's new message:",
    q.text || "(See the attached files.)",
    q.uploads.length ? `[Files attached to this message, in the current folder: ${q.uploads.map((u) => `./${basename(u.path)} (the user calls it "${u.name}")`).join(", ")}]` : "",
    q.begun.length ? `[Claude began to answer this message and had to stop halfway. The user can see what it wrote, so carry on from there and do not repeat it. This is a record of it, not a request:\n${toLines(q.begun, getDelegations(q.conversationId)).join("\n")}]` : "",
  ].filter(Boolean).join("\n\n");
}

// Never throws, and gives back what askClaude does. No cost: the user's plan pays, and a cost here would count toward Claude's budget.
export async function askOther(q: Question) {
  const who = whoIs(q.model) as Other, name = NAMES[who];
  let live = "";
  const say = (delta: string) => { if (!q.signal.aborted) { live += delta; q.onText(delta); } };
  const status = (text: string) => { if (!q.signal.aborted) q.onStatus(text); };
  const ask = async (): Promise<Pick<DelegateResult, "ok" | "text" | "error">> => {
    try {
      const level = q.level && (await levelsOf(q.model))?.all.find((l) => l === q.level); // a level this model does not have any more is left out
      return await PROVIDERS[who].ask({
        taskId: q.questionId, conversationId: q.conversationId, brief: promptFor(who, q), mode: "text", mainAnswer: true, model: toolModel(q.model), level,
        files: q.uploads.map((u) => u.path), timeoutMs: TIMEOUTS.answer, signal: q.signal, onText: say, onProgress: status,
        onRunning: () => status(who === "chatgpt" ? "ChatGPT is thinking… Its answer comes all at once." : `${name} is thinking…`),
      });
    } catch (e) {
      const tooLong = (e as NodeJS.ErrnoException).code === "E2BIG"; // macOS refuses to start a tool with more than about a million characters
      return { ok: false, text: "", error: tooLong ? `This message is too long to hand to ${name}. Make it shorter, or attach the text as a file.` : e instanceof Error ? e.message : String(e) };
    } finally {
      tidyJob(q.questionId, !!getConversation(q.conversationId)); // the chat can be deleted while this runs
    }
  };
  status("Waiting in line…"); // until its tool is free: it does one job at a time
  // Stop takes effect at once, also while it waits in line.
  const r = await Promise.race([ask(), new Promise<null>((stop) => { if (q.signal.aborted) stop(null); else q.signal.addEventListener("abort", () => stop(null), { once: true }); })]);
  if (r?.ok && r.text.trim() !== live.trim()) { // the finished answer is the true one: the live words can miss a piece
    if (live) q.onReset();
    say(r.text);
  }
  return { text: live, sessionId: undefined, code: "", error: r && !r.ok && !q.signal.aborted ? `${r.error ?? `${name} could not answer.`} You can also pick another AI in the menu of the message box.` : "", costUsd: null, tokensIn: null, tokensOut: null };
}
