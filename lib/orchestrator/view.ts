import { closeAbandonedWork, getHandoffCards, getMessages } from "@/lib/db/queries";
import type { Conversation } from "@/lib/db/schema";
import { currentModel, DEFAULT_MODEL } from "@/lib/models";
import { stepViews } from "@/lib/undo";
import { canBePicked, whoIs } from "@/lib/who-answers";
import { explainLostAnswer, isActive, lastError } from "./agent";
import { closeLostHelpers } from "./helpers";
import { modelChoices } from "./prompt";
import { receivedLines } from "./saved-chat";

// Who answers in this chat, as far as that can still be picked. A model that left the list becomes that AI's own default.
export function chatModel(conversation: Pick<Conversation, "model">): string {
  const model = currentModel(conversation.model), lists = modelChoices(), who = whoIs(model);
  return canBePicked(model, lists) ? model : who !== "claude" && lists[who] ? who : DEFAULT_MODEL;
}

export interface Attachment { id: string; name: string; mime: string }

// Everything the chat page shows for one conversation.
export function conversationView(id: string) {
  // No answer is running, so a half-written answer or a card that still says "working" was left behind by a restart.
  if (!isActive(id)) closeAbandonedWork(id);
  closeLostHelpers(id);
  explainLostAnswer(id);
  const saved = getMessages(id), received = receivedLines(saved), problem = isActive(id) ? undefined : lastError(id);
  return {
    error: problem?.message, carryOn: problem?.carryOn, // why the last answer failed, for a page that was not listening when it did
    messages: saved.map(({ id, role, contentMd, model, attachmentsJson }) => ({
      id, role, contentMd, model, received: received[id], attachments: attachmentsJson ? (JSON.parse(attachmentsJson) as Attachment[]) : undefined,
    })),
    cards: getHandoffCards(id),
    steps: stepViews(id), // what each answer and undo changed in the project's files
  };
}
