import { Chat } from "@/components/chat";
import { banners, effectiveDefaultModel } from "@/lib/budget/caps";
import { modelChoices, readyTeam } from "@/lib/orchestrator/prompt";

export default function NewChatPage() {
  return <Chat initialModel={effectiveDefaultModel()} initialMessages={[]} banners={banners()} team={readyTeam()} modelChoices={modelChoices()} />;
}
