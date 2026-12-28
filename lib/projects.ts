import { execFile } from "node:child_process";
import { mkdirSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { and, asc, eq, isNull, ne, notExists } from "drizzle-orm";
import { dataDir } from "./data-dir";
import { createConversation, db } from "./db/queries";
import { conversations, messages, projects, type Project } from "./db/schema";
import { forgetRecord } from "./own-claude";

// Tests point FORTLET_PROJECTS_DIR at a throwaway folder.
export const projectsHome = () => process.env.FORTLET_PROJECTS_DIR || join(homedir(), "Fortlet projects");
// Where commands in a project may put temporary files and downloads. Short: with the Mac's usual long path, Claude Code goes back to one folder for everything it does on this Mac.
export const tempFolder = (projectId: string) => `/private/tmp/fortlet-${projectId.slice(0, 8)}`;
export const undoFolder = (projectId: string) => dataDir("undo", `${projectId}.git`);
export const beforeCommandsFile = (projectId: string) => dataDir("undo", `${projectId}-before-each-command.sh`);

export const listProjects = () => db.select().from(projects).orderBy(asc(projects.name)).all();
export const getProject = (id: string) => db.select().from(projects).where(eq(projects.id, id)).get();
export function updateProject(id: string, patch: Partial<Pick<Project, "freedom" | "sitesJson" | "leaveOutFrom" | "undoBytes" | "memoryJson" | "mainChatId">>) {
  db.update(projects).set(patch).where(eq(projects.id, id)).run();
}
export const projectChats = (id: string) => db.select({ id: conversations.id }).from(conversations).where(eq(conversations.projectId, id)).all().map((c) => c.id);

export const real = (path: string) => realpathSync.native(path); // follows links and corrects capital letters
const isIn = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
const overlaps = (a: string, b: string) => isIn(a, b) || isIn(b, a);

// The fence is made of what macOS offers and of the places a Mac has. Without it Claude does not build.
export const NEEDS_MAC = "Building in a project works only on a Mac: Fortlet cannot put its fence around a folder here.";
export const isMac = () => process.platform === "darwin";

const PERSONAL = ["Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures", "Public", "Applications", "Library/Mobile Documents/com~apple~CloudDocs", "Dropbox", "Google Drive", "My Drive", "OneDrive", "Box"];
// Why Claude may not build in this folder, in words for the user. Null when it may. The folder must be a real path.
export function folderProblem(folder: string): string | null {
  const home = real(homedir());
  if (!statSync(folder).isDirectory()) return "That is a file. Pick a folder.";
  if (folder === home || isIn(home, folder)) return "That folder holds everything on your account. Pick one folder with one project in it.";
  if (dirname(folder) === "/Volumes") return "That is a whole disk. Pick one folder on it.";
  if ([process.cwd(), dataDir()].some((own) => overlaps(folder, realOrSame(own)))) return "That is Fortlet's own folder. Claude may not change Fortlet, or read your chats and keys. Pick another folder.";
  const inHome = isIn(folder, home) ? folder.slice(home.length + 1) : null;
  if (inHome !== null && (PERSONAL.includes(inHome) || /^Library\/CloudStorage\/([^/]+|GoogleDrive-[^/]+\/[^/]+)$/.test(inHome))) return `"${inHome.split("/").at(-1)!.replace("com~apple~CloudDocs", "iCloud Drive")}" holds more than one project. Pick or make a folder inside it.`;
  if (folder === realOrSame(projectsHome())) return "That folder holds all your projects. Pick one of the folders in it.";
  const cloud = inHome !== null && /^Library\/(CloudStorage\/[^/]+|Mobile Documents\/com~apple~CloudDocs)\/./.test(inHome);
  const allowed = inHome !== null ? cloud || !/^(\.|Library(\/|$))/.test(inHome) : folder.startsWith("/Volumes/") || isIn(folder, realOrSame(projectsHome()));
  if (!allowed) return "That folder belongs to your Mac or to another app. Pick a folder with your own files.";
  // The fence reads these characters as "any name", so it would close off the wrong folders.
  if (/[*?[\]{}\\"\p{Cc}]|\s($|\/)/u.test(folder)) return 'Fortlet cannot put a fence around a folder with one of these in its name, or in the name of a folder around it: * ? [ ] { } \\ " or a space at the end. Rename it first.';
  const other = listProjects().find((p) => overlaps(folder.toLowerCase(), p.folder.toLowerCase()));
  if (other) return other.folder === folder ? `That folder is already your project "${other.name}".` : `That folder is inside or around your project "${other.name}". Two projects cannot share files.`;
  return null;
}
function realOrSame(path: string) {
  try { return real(path); } catch { return path; } // not made yet
}

function save(name: string, folder: string): Project {
  return db.insert(projects).values({ id: crypto.randomUUID(), name, folder, createdAt: Date.now() }).returning().get();
}

// Makes a folder in "Fortlet projects". Never reuses one that is there: it can have files in it that were forgotten.
export function createProject(typed: string): Project {
  if (!isMac()) throw new Error(NEEDS_MAC);
  const name = typed.replace(/\s+/g, " ").trim().slice(0, 60).trim();
  const plain = name.replace(/[/:*?[\]{}\\"\p{C}]/gu, " ").replace(/\s+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "");
  if (!plain) throw new Error("Give the project a name with letters or numbers in it.");
  mkdirSync(projectsHome(), { recursive: true });
  for (let n = 1; ; n++) {
    const folder = join(projectsHome(), n === 1 ? plain : `${plain} ${n}`);
    try { mkdirSync(folder); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST" && n < 100) continue;
      throw e;
    }
    const problem = folderProblem(real(folder));
    if (problem) { rmdirSync(folder); throw new Error(problem); }
    return save(name, real(folder));
  }
}

// The normal Mac window for choosing a folder. Null when it was closed.
let picking: Promise<string | null> | undefined; // one window at a time, however often the button is clicked
export function pickFolder(): Promise<string | null> {
  if (!isMac()) return Promise.reject(new Error(NEEDS_MAC));
  return (picking ??= new Promise<string | null>((resolve, reject) => {
    // "activate" brings the window to the front, or it could open behind the browser.
    execFile("osascript", ["-e", "activate", "-e", 'POSIX path of (choose folder with prompt "Pick the folder of one project. Claude can then read and change everything in it.")'], (e, out, problem) => {
      if (!e) resolve(out.replace(/\n$/, ""));
      else if (problem.includes("-128")) resolve(null); // the Mac's code for "Cancel"
      else reject(new Error(`The Mac's folder window did not open. ${problem.trim()}`));
    });
  }).finally(() => { picking = undefined; }));
}

export function openFolder(picked: string): Project {
  const folder = real(picked);
  const known = listProjects().find((p) => p.folder === folder);
  if (known) return known;
  const problem = folderProblem(folder);
  if (problem) throw new Error(problem);
  return save(folder.split(sep).at(-1)!, folder);
}

// The chats stay, as ordinary chats. The user's files stay too: only the copies for undo go.
export async function removeProject(id: string) {
  const leaveLine = await takeTurn(id); // Fortlet may still be cleaning up its copies after the last answer
  try {
    const records = db.select({ session: conversations.sdkSessionId }).from(conversations).where(eq(conversations.projectId, id)).all();
    db.transaction((tx) => {
      // Claude keeps its own record of a chat per folder, so the next message starts from the text saved here.
      tx.update(conversations).set({ projectId: null, sdkSessionId: null, sessionCostUsd: null }).where(eq(conversations.projectId, id)).run();
      tx.delete(projects).where(eq(projects.id, id)).run();
    });
    for (const { session } of records) await forgetRecord(session);
    for (const path of [undoFolder(id), beforeCommandsFile(id), tempFolder(id)]) rmSync(path, { recursive: true, force: true });
  } finally { leaveLine(); }
}

// The one chat that sends out helper chats. A project from before there was one gets it here, and its other chats stay as they are.
export function mainChat(projectId: string, model: string): string {
  const p = getProject(projectId)!;
  if (p.mainChatId) return p.mainChatId;
  const { id } = createConversation(model, p.id, `Main chat: ${p.name}`);
  updateProject(p.id, { mainChatId: id });
  return id;
}

// A new chat in a project is saved right away, so it can be opened anywhere. An unused one is used first.
export function newProjectChat(projectId: string, model: string): string {
  const unused = db.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.projectId, projectId), isNull(conversations.sdkSessionId), ne(conversations.id, getProject(projectId)?.mainChatId ?? ""), notExists(db.select().from(messages).where(eq(messages.conversationId, conversations.id))))).get();
  return unused?.id ?? createConversation(model, projectId).id;
}

// One at a time in a project: an answer that builds, or an undo. The next one waits until the one before it calls the function this returns.
const g = globalThis as { __fortletLines?: Map<string, Promise<unknown>> };
const lines = (g.__fortletLines ??= new Map<string, Promise<unknown>>());
export const isBusy = (projectId: string) => lines.has(projectId);
export async function takeTurn(projectId: string, signal?: AbortSignal, onWait?: () => void): Promise<() => void> {
  const before = lines.get(projectId);
  let done = () => {};
  const line = Promise.all([before, new Promise<void>((resolve) => (done = resolve))]).then(() => { if (lines.get(projectId) === line) lines.delete(projectId); });
  lines.set(projectId, line);
  if (before) {
    onWait?.();
    await Promise.race([before, new Promise<void>((resolve) => { if (signal?.aborted) resolve(); else signal?.addEventListener("abort", () => resolve(), { once: true }); })]);
  }
  return done;
}
