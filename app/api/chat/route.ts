import { z } from "zod";
import { effectiveDefaultModel } from "@/lib/budget/caps";
import { createConversation, deleteConversation, getConversation, getMessages, updateConversation } from "@/lib/db/queries";
import { pickedModels } from "@/lib/mentions";
import { currentModel, MODEL_IDS } from "@/lib/models";
import { isActive, newAnswerProblem, startTurn, stopTurn } from "@/lib/orchestrator/agent";
import { LEVEL_IDS } from "@/lib/thinking";
import { modelChoices, providersProblem } from "@/lib/orchestrator/prompt";
import { chatModel } from "@/lib/orchestrator/view";
import { saveUploads, uploadProblem, uploadsOf } from "@/lib/uploads";
import { canBePicked, NAMES, needsOk, ONLY_CLAUDE_BUILDS, whoAnswers, whoIs } from "@/lib/who-answers";

const Body = z.object({
  conversationId: z.string().optional(),
  messageId: z.uuid().optional(), // the page names its own message, so it recognises it when the answer starts
  text: z.string().trim().max(200_000),
  model: z.string().max(200).optional(), // the choice in the menu of the message box, and the two below too
  level: z.enum(["", ...LEVEL_IDS]).optional(), // empty: the model's usual one
  council: z.string().regex(/^((claude|chatgpt|gemini|grok|open)(,(?=.)|$))*$/).optional(), // who sits in it, like "claude,gemini". Empty: no council
  agreed: z.string().optional(), // the AI that the user just said may get the text of this chat
  carryOn: z.boolean().optional(), // no new message: `model` answers the last one, which Claude could not finish
});
const problem = (error: string, status = 400) => Response.json({ error }, { status });

// Send a message, with or without attached files. Starts a new conversation when no id is given.
// The answer itself arrives over the live connection (app/api/live).
export async function POST(req: Request) {
  let fields: unknown = null, files: File[] = [];
  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return problem("The message did not arrive whole. If you attached large files, try fewer or smaller ones.");
    fields = { conversationId: form.get("conversationId") || undefined, messageId: form.get("messageId") || undefined, text: form.get("text") ?? "", model: form.get("model") || undefined, level: form.get("level") ?? undefined, council: form.get("council") ?? undefined, agreed: form.get("agreed") || undefined };
    files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  } else fields = await req.json().catch(() => null);

  const parsed = Body.safeParse(fields);
  if (!parsed.success || (!parsed.data.text && files.length === 0 && !parsed.data.carryOn)) return problem("Bad request");
  const { conversationId, messageId, text, level, council, agreed, carryOn } = parsed.data;
  const model = parsed.data.model && currentModel(parsed.data.model); // a page from before an update can still name an earlier one
  const mistake = providersProblem();
  if (mistake) return problem(`Not sent. config/providers.yaml has a mistake: ${mistake}. Fix it in Settings, then send again.`);

  const lists = modelChoices();
  if (model && !canBePicked(model, lists)) return problem("Not sent. That model cannot be picked any more. Pick another one in the menu of the message box.");
  const { unknown } = pickedModels(text, lists); // never quietly run another model than the one asked for
  if (unknown.length) return problem(`Not sent. There is no model called ${unknown.join(" or ")}. Type @ to see the ones you can pick (the list is in config/providers.yaml). Only ChatGPT and Gemini have a choice, and only once they are installed on this Mac.`);

  const existing = conversationId ? getConversation(conversationId) : undefined;
  if (conversationId && !existing) return problem("Conversation not found", 404);
  if (existing && isActive(existing.id)) return problem("Still answering the last message", 409);
  const earlier = existing ? getMessages(existing.id) : [], question = carryOn ? earlier.findLast((m) => m.role === "user") : undefined;
  if (carryOn && (!question || !model || whoIs(model) === "claude")) return problem("There is nothing to carry on with here. Send your message again.");
  const choice = model ?? (existing ? chatModel(existing) : effectiveDefaultModel());
  const answers = carryOn ? { model: choice } : whoAnswers(text, choice, lists);
  if ("problem" in answers) return problem(answers.problem);
  // "@claude" in a chat of another AI: the Claude that was here last, or the one new chats start on.
  const lastClaude = earlier.map((m) => currentModel(m.model ?? "")).findLast((id) => (MODEL_IDS as string[]).includes(id));
  const by = answers.model === "claude" ? lastClaude ?? effectiveDefaultModel() : answers.model, who = whoIs(by);
  if (existing?.projectId && who !== "claude") return problem(ONLY_CLAUDE_BUILDS);
  const blocked = (who === "claude" ? newAnswerProblem() : null) ?? uploadProblem(files);
  if (blocked) return problem(blocked);
  // The page asks this before it sends. This is for a page that did not know the chat had changed.
  if (agreed !== who && needsOk(who, earlier)) return problem(`Not sent yet. ${NAMES[who]} would get the text of this chat, and you have not said yes to that. Send it again to answer that question.`, 409);

  const conversation = existing ?? createConversation(choice);
  updateConversation(conversation.id, {
    model: model ?? conversation.model,
    ...(level !== undefined ? { level: level || null } : model && model !== conversation.model && { level: null }), // a level belongs to a model
    ...(council !== undefined && { council: council || null }),
  });
  try {
    if (question) startTurn(conversation.id, question.contentMd, uploadsOf(question.attachmentsJson), question.id, { model: by, carryOn });
    else startTurn(conversation.id, text, await saveUploads(conversation.id, files), messageId, { model: by });
  } catch (e) {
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
