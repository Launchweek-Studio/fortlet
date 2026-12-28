"use server";

import { rmSync } from "node:fs";
import { revalidatePath } from "next/cache";
import { effectiveDefaultModel } from "@/lib/budget/caps";
import { dataDir } from "@/lib/data-dir";
import { chatSpend, deleteConversation, getConversation, getDelegation, getDelegations, getHandoffCard, getMessages, updateConversation, updateDelegation } from "@/lib/db/queries";
import { changeMemory, readMemory, type MemoryPart } from "@/lib/memory-page";
import { exportToObsidian } from "@/lib/export/obsidian";
import { announceMark, isActive, markSeen, stopTurn } from "@/lib/orchestrator/agent";
import { answerApproval, cancelHandoff as cancelRunningHandoff } from "@/lib/orchestrator/tools";
import { carryOnHelper, doItHere, stopHelper } from "@/lib/orchestrator/helpers";
import { conversationView } from "@/lib/orchestrator/view";
import { createProject, getProject, mainChat, newProjectChat, projectChats, removeProject, updateProject } from "@/lib/projects";
import { forgetRecord } from "@/lib/own-claude";
import { tidyJob } from "@/lib/providers/file-fence";

export async function renameConversation(id: string, title: string) {
  updateConversation(String(id), { title: String(title).trim().slice(0, 120) || "New chat" });
  revalidatePath("/", "layout");
}

// Asked right before deleting, so the warning shows what the chat has spent up to now.
export async function conversationCost(id: string): Promise<number> {
  return chatSpend(String(id));
}

export async function removeConversation(id: string) {
  const conversation = getConversation(String(id));
  // Only a saved conversation's own id may name the folders that are deleted with it.
  if (!conversation || !/^[0-9a-f-]{36}$/.test(conversation.id)) return;
  stopTurn(conversation.id);
  const jobs = [...getDelegations(conversation.id), ...getMessages(conversation.id)].map((row) => row.id); // a handoff's own, or the message that ChatGPT or Gemini answered
  deleteConversation(conversation.id);
  announceMark(conversation.id); // a deleted chat no longer needs the user
  for (const folder of ["artifacts", "claude", "scratch", "uploads"]) rmSync(dataDir(folder, conversation.id), { recursive: true, force: true, maxRetries: 5 }); // again when Claude's program saves something at that very moment
  await forgetRecord(conversation.sdkSessionId); // Claude's record, when it is in the folder of the user's own Claude Code
  for (const id of jobs) tidyJob(id, false);
  revalidatePath("/", "layout");
}

// Everything the chat page shows for one conversation.
export async function loadConversation(id: string) {
  return conversationView(String(id));
}

// The page shows this chat, and the page itself can be seen.
export async function conversationSeen(id: string) {
  markSeen(String(id));
}

// The "Save to Obsidian" button: the one place Fortlet writes outside its own folder.
export async function saveToObsidian(conversationId: string) {
  try {
    return exportToObsidian(String(conversationId));
  } catch (e) {
    return { ok: false as const, error: `Could not save to Obsidian: ${e instanceof Error ? e.message : String(e)}` };
  }
}

// Approve or Deny on a handoff card. While the answer is running, the card's new state arrives over the
// live stream, so nothing is returned (a copy read here would be a moment out of date and could overwrite it).
export async function answerHandoffApproval(id: string, approve: boolean) {
  const cardId = String(id);
  if (answerApproval(cardId, approve === true)) return null;
  // Nothing is waiting for the answer any more (the turn ended or the app restarted): close the card.
  if (getDelegation(cardId)?.status === "needs_approval") updateDelegation(cardId, { status: "cancelled", finishedAt: Date.now() });
  return getHandoffCard(cardId) ?? null;
}

// The Cancel button on a handoff card.
export async function cancelHandoff(id: string) {
  cancelRunningHandoff(String(id));
}

// What the user picked on a card with Claude's own questions: one line of text for each question.
export async function answerQuestions(id: string, answers: Record<string, string>) {
  const card = getDelegation(String(id));
  if (card?.provider !== "question" || card.status !== "needs_approval") return getHandoffCard(String(id)) ?? null;
  updateDelegation(card.id, { resultText: JSON.stringify(Object.fromEntries(Object.entries(answers).map(([question, answer]) => [question, String(answer).slice(0, 5000)]))) });
  return answerHandoffApproval(card.id, true);
}

// --- projects

// Makes the folder and its main chat.
export async function newProject(name: string): Promise<{ chat: string } | { error: string }> {
  try {
    const chat = mainChat(createProject(String(name)).id, effectiveDefaultModel());
    revalidatePath("/", "layout");
    return { chat };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function newChatInProject(projectId: string): Promise<string | null> {
  const chat = getProject(String(projectId)) ? newProjectChat(String(projectId), effectiveDefaultModel()) : null;
  revalidatePath("/", "layout");
  return chat;
}

export async function openMainChat(projectId: string): Promise<string | null> {
  const chat = getProject(String(projectId)) ? mainChat(String(projectId), effectiveDefaultModel()) : null;
  revalidatePath("/", "layout");
  return chat;
}

// The buttons on the card of a helper chat. What happens then arrives over the live connection. "here" says why when it cannot be done now.
export async function helperCardButton(id: string, button: "stop" | "carry on" | "here"): Promise<string | null> {
  if (button === "here") return doItHere(String(id));
  if (button === "stop") stopHelper(String(id));
  else carryOnHelper(String(id));
  return null;
}

export async function loadMemory(projectId: string) {
  const p = getProject(String(projectId));
  return p ? readMemory(p) : null;
}

// Saves what the user changed on the memory page. `was`: what they started from. When Claude changed the same part meanwhile, nothing is saved and false comes back.
export async function saveMemory(projectId: string, changes: { part: MemoryPart; was: string; now: string }[]): Promise<boolean> {
  const p = getProject(String(projectId));
  if (!p) return false;
  const saved = readMemory(p), parts = ["goal", "decisions", "done", ...(saved.planIsFile ? [] : ["plan"])];
  if (changes.some((c) => !parts.includes(c.part) || saved[c.part] !== c.was)) return false;
  changeMemory(p.id, () => Object.fromEntries(changes.map((c) => [c.part, String(c.now).slice(0, 200_000)])));
  return true;
}

export async function setFreedom(projectId: string, freedom: "free" | "ask") {
  updateProject(String(projectId), { freedom: freedom === "free" ? "free" : "ask" });
  revalidatePath("/", "layout");
}

export async function forgetWebsites(projectId: string) {
  updateProject(String(projectId), { sitesJson: "[]" });
  revalidatePath("/", "layout");
}

// Returns why it cannot be removed now, or null when it is gone from Fortlet. The files always stay.
export async function forgetProject(projectId: string): Promise<string | null> {
  const id = String(projectId);
  if (projectChats(id).some(isActive)) return "Claude is working in this project. Wait until it is done, or stop it first.";
  if (getProject(id)) await removeProject(id);
  revalidatePath("/", "layout");
  return null;
}
