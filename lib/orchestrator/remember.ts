import { tool, type PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { addDelegation } from "@/lib/db/queries";
import type { Conversation } from "@/lib/db/schema";
import { getProject } from "@/lib/projects";
import { ABOUT_ME, addNote, looksSecret, memoryOn, noteName } from "@/lib/shared-memory";
import { askOnCard, reply, safe, show, spelledOut, type CallContext, type TurnTools } from "./tools";

export const REMEMBER = "remember";

// Whether the person asked for it in words, so no Keep is needed. Narrow on purpose: when in doubt, they are asked.
export const userAsked = (text: string) =>
  /(^|[.!?:\n]\s*|\b(please|and|also|ok|okay|claude|can you|could you),?\s+)(remember|don['’]?t forget|keep in mind|make a note)\b(?!\s+when\b)/i.test(text);

// The one tool that writes to the memory, only while it is on. `typed`: the words the person wrote themself, empty for a brief that Claude wrote.
export function rememberTool(t: TurnTools, c: Conversation, typed: string) {
  if (!memoryOn()) return undefined;
  const project = c.projectId ? getProject(c.projectId) : undefined;
  let asked = userAsked(typed); // good for one note: whatever else turns up in this answer is asked about
  const card = (input: Record<string, unknown>) => ({
    provider: "memory", mode: input.about === "project" ? "This project" : "About you",
    brief: spelledOut(String(input.note ?? "").replace(/\s+/g, " ").trim()),
  });
  const deny = (message: string): PermissionResult => ({ behavior: "deny", message });

  // Before the tool runs: the person says Keep or Don't keep, unless they asked for it.
  const gate = async (input: Record<string, unknown>, ctx: CallContext): Promise<PermissionResult> => {
    const allow: PermissionResult = { behavior: "allow", updatedInput: input };
    if (looksSecret(String(input.note ?? ""))) return deny("That looks like a password, key or token. It was not saved. Tell the user to keep it in a password manager.");
    if (asked) return allow;
    const id = await askOnCard(t, { ...card(input), note: "Claude would like to remember this. It is saved only when you press Keep." }, ctx);
    if (!id) return deny("The user did not keep this. Do not save it again, and carry on.");
    show(t, id, { status: "queued", note: null });
    t.approved.set(ctx.toolUseID, id);
    return allow;
  };

  const remember = tool(
    REMEMBER,
    "Keep one lasting fact for later chats, in the user's own memory folder. Use it when the user says to remember something, and now and then for a lasting preference or decision that will clearly matter again (the user then chooses whether to keep it). One short sentence that stands on its own. Never passwords, keys or tokens, nothing about other people's private lives, and no small talk. Say that it was saved only when the result says so.",
    { about: z.enum(project ? ["me", "project"] : ["me"]).describe(project ? "\"me\" for the person, \"project\" for this project only." : "The person."), note: z.string().trim().min(1).max(500) },
    safe(async (input: { about: string; note: string }, callId) => {
      let id = callId ? t.approved.get(callId) : undefined;
      if (!id && !asked) throw new Error("The user has not said yes to this, so it was not saved.");
      const { provider, mode, brief } = card(input);
      if (!id) {
        asked = false;
        id = crypto.randomUUID();
        addDelegation({ id, conversationId: t.conversationId, provider, mode, brief });
        t.handoffIds.push(id);
        t.mark(id);
      }
      const problem = addNote(input.about === "project" && project ? noteName(project) : ABOUT_ME, input.note);
      show(t, id, { status: problem ? "failed" : "done", error: problem, finishedAt: Date.now() });
      return reply(problem ? { ok: false, error: problem } : { ok: true, note: "Saved. The user sees a card for it, so one short sentence is enough." });
    }),
  );
  return { tool: remember, gate };
}
