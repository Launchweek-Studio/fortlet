import { closeSync, constants, openSync, readSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "./db/schema";
import { getProject, updateProject } from "./projects";

// The memory page of a project: what must not get lost when a chat gets long. The user can read and correct all of it.
export interface Memory { goal: string; plan: string; decisions: string; done: string }
export type MemoryPart = keyof Memory;
const EMPTY: Memory = { goal: "", plan: "", decisions: "", done: "" };

// A project can bring its own plan. Then that file is the plan, and nothing of it is copied.
export const PLAN_FILE = "The plan.md";
const PLAN_READ = 40_000; // bytes
function planFile(p: Project): string | null {
  let file: number | undefined;
  try {
    file = openSync(join(p.folder, PLAN_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); // never by way of a link out of the project
    const start = Buffer.alloc(PLAN_READ);
    return start.subarray(0, readSync(file, start, 0, PLAN_READ, 0)).toString("utf8");
  } catch { return null; } finally { if (file !== undefined) closeSync(file); } // none, or a folder with that name
}

export function readMemory(p: Project): Memory & { planIsFile: boolean } {
  const saved = { ...EMPTY, ...(JSON.parse(p.memoryJson) as Partial<Memory>) }, plan = planFile(p);
  return { ...saved, plan: plan ?? saved.plan, planIsFile: plan !== null };
}

export function changeMemory(projectId: string, change: (now: Memory) => Partial<Memory>) {
  const p = getProject(projectId); // read again: a helper chat, the main chat and the user can all change it
  if (!p) return;
  const now: Memory = { ...EMPTY, ...JSON.parse(p.memoryJson) };
  updateProject(p.id, { memoryJson: JSON.stringify({ ...now, ...change(now) }) });
}
const today = () => new Date().toLocaleDateString("sv"); // Swedish dates are written 2026-12-28
export const addLine = (projectId: string, part: "decisions" | "done", text: string) =>
  changeMemory(projectId, (now) => ({ [part]: `${now[part].trimEnd()}\n- ${today()}: ${text.replace(/\s+/g, " ").trim()}`.trimStart() }));

// What Claude is given of it. When a part is very long: the start of it, and of what is done the end.
const ROOM = 10_000; // characters for each part
const start = (text: string, where: string) => (text.length > ROOM ? `${text.slice(0, ROOM)}\n(Only the start is here. The rest is in ${where}.)` : text);
export function memoryForClaude(p: Project): Memory {
  const m = readMemory(p), page = "the memory page, which the user can open";
  return {
    goal: start(m.goal, page), plan: start(m.plan, m.planIsFile ? `the file ${PLAN_FILE}: read it there` : page), decisions: start(m.decisions, page),
    done: m.done.length > ROOM ? `(Older work is left out here. It is in ${page}.)\n${m.done.slice(-ROOM).replace(/^[^\n]*\n/, "")}` : m.done,
  };
}
