"use server";

import { rmSync } from "node:fs";
import { revalidatePath } from "next/cache";
import { dataDir } from "@/lib/data-dir";
import { chatSpend, deleteConversation, getConversation, getDelegation, getHandoffCard, updateConversation, updateDelegation } from "@/lib/db/queries";
import { exportToObsidian } from "@/lib/export/obsidian";
import { announceMark, markSeen, stopTurn } from "@/lib/orchestrator/agent";
import { answerApproval, cancelHandoff as cancelRunningHandoff } from "@/lib/orchestrator/tools";
import { conversationView } from "@/lib/orchestrator/view";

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
  deleteConversation(conversation.id);
  announceMark(conversation.id); // a deleted chat no longer needs the user
  for (const folder of ["artifacts", "claude", "scratch", "uploads"]) rmSync(dataDir(folder, conversation.id), { recursive: true, force: true, maxRetries: 5 }); // again when Claude's program saves something at that very moment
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
