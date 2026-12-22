import { SideBySide } from "@/components/side-by-side";
import { banners, effectiveDefaultModel } from "@/lib/budget/caps";
import { listConversations } from "@/lib/db/queries";
import { activeOpenModel, modelChoices } from "@/lib/orchestrator/prompt";

// Which chats are open is only known in the browser, so each panel fetches its own.
export default function SideBySidePage() {
  return <SideBySide titles={Object.fromEntries(listConversations().map((c) => [c.id, c.title]))} defaultModel={effectiveDefaultModel()} banners={banners()} openModelOn={!!activeOpenModel()} modelChoices={modelChoices()} />;
}
