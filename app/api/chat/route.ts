import { z } from "zod";
import { effectiveDefaultModel } from "@/lib/budget/caps";
import { createConversation, deleteConversation, getConversation, updateConversation } from "@/lib/db/queries";
import { MODEL_IDS } from "@/lib/models";
import { isActive, newAnswerProblem, startTurn, stopTurn } from "@/lib/orchestrator/agent";
import { providersProblem } from "@/lib/orchestrator/prompt";
import { saveUploads, uploadProblem } from "@/lib/uploads";

const Body = z.object({
  conversationId: z.string().optional(),
  messageId: z.uuid().optional(), // the page names its own message, so it recognises it when the answer starts
  text: z.string().trim().max(200_000),
  model: z.enum(MODEL_IDS).optional(),
});
const problem = (error: string, status = 400) => Response.json({ error }, { status });

// Send a message, with or without attached files. Starts a new conversation when no id is given.
// The answer itself arrives over the live connection (app/api/live).
export async function POST(req: Request) {
  let fields: unknown = null, files: File[] = [];
  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return problem("The message did not arrive whole. If you attached large files, try fewer or smaller ones.");
    fields = { conversationId: form.get("conversationId") || undefined, messageId: form.get("messageId") || undefined, text: form.get("text") ?? "", model: form.get("model") || undefined };
    files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  } else fields = await req.json().catch(() => null);

  const parsed = Body.safeParse(fields);
  if (!parsed.success || (!parsed.data.text && files.length === 0)) return problem("Bad request");
  const { conversationId, messageId, text, model } = parsed.data;
  const blocked = newAnswerProblem() ?? uploadProblem(files);
  if (blocked) return problem(blocked);
  const mistake = providersProblem();
  if (mistake) return problem(`Not sent. config/providers.yaml has a mistake: ${mistake}. Fix it in Settings, then send again.`);

  const conversation = conversationId ? getConversation(conversationId) : createConversation(model ?? effectiveDefaultModel());
  if (!conversation) return problem("Conversation not found", 404);
  if (isActive(conversation.id)) return problem("Still answering the last message", 409);
  if (model && model !== conversation.model) updateConversation(conversation.id, { model });
  try { startTurn(conversation.id, text, await saveUploads(conversation.id, files), messageId); } catch (e) {
    if (!conversationId) deleteConversation(conversation.id); // do not leave an empty chat behind
    return problem(e instanceof Error ? e.message : "Could not send the message.");
  }
  return Response.json({ conversationId: conversation.id });
}

// A page asks this to find out whether Fortlet is running.
export async function GET() {
  return new Response(null, { status: 204 });
}

// Stop button.
export async function DELETE(req: Request) {
  stopTurn(new URL(req.url).searchParams.get("conversationId") ?? "");
  return new Response(null, { status: 204 });
}
