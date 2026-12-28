import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { banners } from "@/lib/budget/caps";
import { getConversation } from "@/lib/db/queries";
import { modelChoices, readyTeam } from "@/lib/orchestrator/prompt";
import { chatModel, conversationView } from "@/lib/orchestrator/view";

export default async function ConversationPage({ params }: PageProps<"/c/[id]">) {
  const { id } = await params;
  const conversation = getConversation(id);
  if (!conversation) notFound();
  const view = conversationView(id);
  return <Chat key={id} conversationId={id} initialModel={chatModel(conversation)} initialLevel={conversation.level} initialCouncil={conversation.council} initialMessages={view.messages} initialCards={view.cards} initialSteps={view.steps} initialError={view.error} initialCarryOn={view.carryOn} banners={banners()} team={readyTeam()} modelChoices={modelChoices()} />;
}
