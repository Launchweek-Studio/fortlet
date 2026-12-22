import { Chat } from "@/components/chat";
import { banners, effectiveDefaultModel } from "@/lib/budget/caps";
import { activeOpenModel, modelChoices } from "@/lib/orchestrator/prompt";

export default function NewChatPage() {
  return <Chat initialModel={effectiveDefaultModel()} initialMessages={[]} banners={banners()} openModelOn={!!activeOpenModel()} modelChoices={modelChoices()} />;
}
