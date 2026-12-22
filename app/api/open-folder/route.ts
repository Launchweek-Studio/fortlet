import { effectiveDefaultModel } from "@/lib/budget/caps";
import { newProjectChat, openFolder, pickFolder } from "@/lib/projects";

// Shows the Mac's own folder window and waits until one is picked. Not a server action: those wait for each other, and this can take minutes.
export async function POST() {
  try {
    const folder = await pickFolder();
    return Response.json(folder ? { chat: newProjectChat(openFolder(folder).id, effectiveDefaultModel()) } : {}); // nothing: the window was closed
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
