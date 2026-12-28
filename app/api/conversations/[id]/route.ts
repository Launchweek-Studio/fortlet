import { getConversation } from "@/lib/db/queries";
import { chatModel, conversationView } from "@/lib/orchestrator/view";

// Everything one panel of the side by side page needs to show a chat. Not a server action: those wait for each other,
// and an Approve would then have to wait until every panel has loaded.
export async function GET(_req: Request, { params }: RouteContext<"/api/conversations/[id]">) {
  const conversation = getConversation((await params).id);
  if (!conversation) return Response.json({ error: "This chat was deleted." }, { status: 404 });
  return Response.json({ model: chatModel(conversation), level: conversation.level, council: conversation.council, ...conversationView(conversation.id) });
}
