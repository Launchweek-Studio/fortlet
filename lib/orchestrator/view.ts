import { closeAbandonedWork, getHandoffCards, getMessages } from "@/lib/db/queries";
import type { Conversation } from "@/lib/db/schema";
import { DEFAULT_MODEL, MODEL_IDS, type ModelId } from "@/lib/models";
import { explainLostAnswer, isActive, lastError } from "./agent";

export const chatModel = (c: Conversation): ModelId => (MODEL_IDS.includes(c.model as ModelId) ? (c.model as ModelId) : DEFAULT_MODEL);

export interface Attachment { id: string; name: string; mime: string }

// Everything the chat page shows for one conversation.
export function conversationView(id: string) {
  // No answer is running, so a half-written answer or a card that still says "working" was left behind by a restart.
  if (!isActive(id)) closeAbandonedWork(id);
  explainLostAnswer(id);
  return {
    error: isActive(id) ? undefined : lastError(id), // why the last answer failed, for a page that was not listening when it did
    messages: getMessages(id).map(({ id, role, contentMd, attachmentsJson }) => ({
      id, role, contentMd, attachments: attachmentsJson ? (JSON.parse(attachmentsJson) as Attachment[]) : undefined,
    })),
    cards: getHandoffCards(id),
  };
}
