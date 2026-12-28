import { announceStep, isActive } from "@/lib/orchestrator/agent";
import { afterUndo } from "@/lib/orchestrator/helpers";
import type { FileStep, Project } from "@/lib/db/schema";
import { getProject, projectChats, takeTurn } from "@/lib/projects";
import { fileChange, getStep, planUndo, stepView, undo } from "@/lib/undo";

const problem = (error: string, status: number) => Response.json({ error }, { status });
const reason = (e: unknown) => problem(e instanceof Error ? e.message : String(e), 500);

// Undo and an answer never touch the files at the same moment.
async function alone(id: string, work: (p: Project, step: FileStep) => Promise<unknown>) {
  const step = getStep(id), p = step && getProject(step.projectId);
  if (!step || !p) return problem("This is no longer in Fortlet. Reload the page.", 404);
  if (projectChats(p.id).some(isActive)) return problem("Claude is working in this project. Wait until it is done, or stop it first.", 409);
  const leaveLine = await takeTurn(p.id);
  try {
    const now = getProject(p.id); // it can be removed while this waited in line
    return now ? Response.json(await work(now, step)) : problem("This project was removed from Fortlet. Reload the page.", 404);
  } catch (e) { return reason(e); } finally { leaveLine(); }
}

// What undoing this step and everything after it would do. With ?path=: what this step changed in that one file.
export async function GET(req: Request, { params }: RouteContext<"/api/steps/[id]">) {
  const { id } = await params, path = new URL(req.url).searchParams.get("path");
  if (path === null) return alone(id, planUndo);
  const step = getStep(id), p = step && getProject(step.projectId);
  if (!step || !p) return problem("This is no longer in Fortlet. Reload the page.", 404);
  try { return Response.json({ lines: await fileChange(p, step, path) }); } catch (e) { return reason(e); }
}

// Undo. "seen" names the list the user agreed to: when the project changed since, nothing happens and the new list comes back.
export async function POST(req: Request, { params }: RouteContext<"/api/steps/[id]">) {
  const { seen } = (await req.json().catch(() => null)) ?? {};
  return alone((await params).id, async (p, step) => {
    const { step: done, plan, stuck } = await undo(p, step, String(seen));
    if (done) { announceStep(stepView(done), done.conversationId); afterUndo(done); }
    return { done: !!done, plan, stuck };
  });
}
