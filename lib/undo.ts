import { spawn } from "node:child_process";
import { access, chmod, constants, lstat, mkdir, readdir, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { and, asc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { db } from "./db/queries";
import { fileSteps, type FileStep, type Project } from "./db/schema";
import { getProject, isBusy, listProjects, real, takeTurn, undoFolder, updateProject } from "./projects";

// Undo works with copies of the project, kept in a Git folder of Fortlet's own (data/undo). The project's own Git history is never touched.

// Downloaded packages and build output: big, and made again by one command.
const SKIP = new Set(["node_modules", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache", ".venv", "venv", "__pycache__", ".pytest_cache", ".pnpm-store"]);
const GB = 1024 ** 3;
const BIG = GB;
const SMALLEST_LEFT_OUT = 1024 ** 2; // leaving out files smaller than this would leave out the app itself
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const KEEP_BYTES = 5 * GB; // for all projects together
const LISTED = 200; // changed files named in the chat. The count is always complete

export type FileChange = { path: string; change: "new" | "changed" | "deleted" };

const SETTINGS = [
  "core.fileMode=true", "core.symlinks=true", "core.ignoreCase=false", "core.precomposeUnicode=false", "core.protectHFS=false", "core.protectNTFS=false",
  "core.autocrlf=false", "core.safecrlf=false", "core.attributesFile=/dev/null", "core.hooksPath=/dev/null", "core.fsmonitor=false", "gc.autoDetach=false",
].flatMap((s) => ["-c", s]);

// Runs as a program of its own, so a big folder never freezes Fortlet. The project's name for a file is taken literally, never as a pattern.
function git(p: Pick<Project, "id" | "folder">, args: string[], paths?: string[]): Promise<string> {
  return new Promise((done, fail) => {
    const { PATH, HOME, TMPDIR, NODE_ENV } = process.env;
    const child = spawn("git", [...SETTINGS, ...args], {
      cwd: p.folder,
      env: { PATH, HOME, TMPDIR, NODE_ENV, LC_ALL: "C", GIT_DIR: resolve(undoFolder(p.id)), ...(args[0] !== "init" && { GIT_WORK_TREE: p.folder }), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_LITERAL_PATHSPECS: "1", GIT_DEFAULT_HASH: "sha1", GIT_DEFAULT_REF_FORMAT: "files" }, // the last two: a newer Git may start with other ones, and these are what was tested
    });
    const out: Buffer[] = [];
    let problem = "";
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d) => (problem += d));
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(Buffer.concat(out).toString("utf8")) : fail(new Error(problem.trim().slice(0, 500) || `git ${args[0]} stopped with code ${code}`))));
    child.stdin.on("error", () => {}); // it stopped early: "close" says why
    child.stdin.end(paths?.map((path) => `${path}\0`).join("") ?? "");
  });
}

// Asked before anything is copied, so undo never turns out to be impossible afterwards. A Mac without Apple's developer tools has only a stand-in for Git that offers to install them.
let gitWorks = false;
async function needGit(p: Project) {
  if (gitWorks) return;
  const version = /\d+\.\d+(\.\d+)?/.exec(await git(p, ["--version"]).catch(() => ""))?.[0];
  gitWorks = !!version && version.localeCompare("2.26", "en", { numeric: true }) >= 0; // the first that takes a list of files to put back
  if (!gitWorks) throw new Error(version ? `The Git on this Mac (${version}) is too old for undo. Update it, then send your message again.` : "Fortlet keeps these copies with Git, and this Mac does not have it yet. Open Terminal, run: xcode-select --install   Then send your message again.");
}

// The folder is too big to copy for undo as it is. Leaving out every file of this size or more would make it fit.
export class TooBig extends Error {
  constructor(public total: number, public leaveOutFrom: number, public files: string[]) { super("This project is too big to copy for undo."); }
}

async function listFiles(p: Project, limit: number, force: boolean) {
  const files: { path: string; size: number }[] = [], notCovered: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(join(p.folder, dir), { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
      if (!dir || !["EACCES", "ENOENT"].includes(e.code!)) throw e;
      if (e.code === "EACCES") notCovered.push(`${dir}/`); // closed, also to Fortlet. Otherwise it is gone again by now
    });
    if (!entries) return;
    // A project inside the project, with a history of its own. Putting single files back there could break it.
    if (dir && entries.some((e) => e.name.toLowerCase() === ".git")) { notCovered.push(`${dir}/`); return; }
    await Promise.all(entries.map(async (e) => {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.name === ".DS_Store" || e.name.toLowerCase() === ".git" || (SKIP.has(e.name) && !e.isFile())) return;
      if (e.isDirectory()) return visit(path);
      if (!e.isFile() && !e.isSymbolicLink()) return;
      // It can be gone again by now. Any other reason means that it is there: a folder can be open to list and closed to enter. Left out in silence, it would look like Claude's own later on.
      const there = await lstat(join(p.folder, path)).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") notCovered.push(path); });
      if (!there) return;
      const { size } = there;
      if ((p.leaveOutFrom && size >= p.leaveOutFrom) || (there.isFile() && await access(join(p.folder, path), constants.R_OK).then(() => false, () => true))) notCovered.push(path); // too big, or closed also to Fortlet
      else files.push({ path, size });
    }));
  };
  await visit("");
  let total = files.reduce((sum, f) => sum + f.size, 0);
  if (total <= limit) return { files, notCovered };
  const all = total;
  files.sort((a, b) => a.size - b.size);
  const big: typeof files = [];
  while (total > limit) { const f = files.pop()!; total -= f.size; big.push(f); }
  while (files.at(-1)?.size === big.at(-1)!.size) big.push(files.pop()!); // the limit is a size, so files of the same size go together
  if (!force && big.at(-1)!.size < SMALLEST_LEFT_OUT) throw new Error(`This folder holds ${(all / GB).toFixed(1)} GB in small files, which is too much to copy for undo. Open the folder of one app inside it instead.`);
  if (!force) throw new TooBig(all, big.at(-1)!.size, big.map((f) => f.path));
  return { files, notCovered: [...notCovered, ...big.map((f) => f.path)] };
}

export interface Copy { tree: string; notCovered: string[] }

// Copies the whole project as it is now. Unchanged files are not read again, so the second copy is quick.
// force: do not stop when the folder grew too big, but leave the biggest files out of this one copy.
export async function copyProject(p: Project, { force = false, limit = BIG } = {}): Promise<Copy> {
  if (await lstat(p.folder).then((s) => !s.isDirectory(), () => true) || real(p.folder) !== p.folder) throw new Error(`The folder of "${p.name}" is not where it was: ${p.folder}. Put it back, or open it again as a new project.`);
  await needGit(p);
  const undo = resolve(undoFolder(p.id));
  const { files, notCovered } = await listFiles(p, limit, force);
  await mkdir(undo, { recursive: true, mode: 0o700 }); // it holds whatever the project holds, passwords included
  for (const lock of ["index.lock", "config.lock", "packed-refs.lock"]) await rm(join(/* turbopackIgnore: true */ undo, lock), { force: true }); // left by a crash: only one of these runs at a time
  await git(p, ["init", "--bare", "--template=", "--quiet"]);
  await mkdir(join(undo, "info"), { recursive: true });
  // A project can ask Git to change files on the way in or out. Copies must be exact.
  await writeFile(join(undo, "info", "attributes"), "* -text -ident -filter !eol !working-tree-encoding\n");
  const now = new Set(files.map((f) => f.path));
  const gone = (await git(p, ["ls-files", "-z"])).split("\0").filter((path) => path && !now.has(path));
  if (gone.length) await git(p, ["update-index", "--force-remove", "-z", "--stdin"], gone);
  await git(p, ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], [...now]);
  return { tree: (await git(p, ["write-tree"])).trim(), notCovered };
}

// Git's name for what is in a file. The same contents have the same name, wherever the file is.
type Contents = string;
const EMPTY: Contents = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"; // every empty file. There is nothing in it to lose
async function contents(p: Project, tree: string): Promise<Map<string, Contents>> {
  return new Map((await git(p, ["ls-tree", "-r", "-z", tree])).split("\0").filter(Boolean).map((line) => [line.slice(line.indexOf("\t") + 1), line.split(/[ \t]/, 3)[2]]));
}

async function changes(p: Project, from: string, to: string): Promise<FileChange[]> {
  if (from === to) return [];
  const parts = (await git(p, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to])).split("\0");
  const list: FileChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) list.push({ path: parts[i + 1], change: parts[i] === "A" ? "new" : parts[i] === "D" ? "deleted" : "changed" });
  return list;
}
// A SQLite database keeps its newest changes in files next to it. They are one thing: half of it from another moment is a broken database.
const whole = (path: string) => path.replace(/-(wal|shm|journal)$/, "");
const isCovered = (path: string, notCovered: string[]) => !notCovered.some((n) => (n.endsWith("/") ? path.startsWith(n) : whole(path) === whole(n)));

const saveRef = (p: Project, stepId: string, when: "before" | "after", tree: string) => git(p, ["update-ref", `refs/steps/${stepId}/${when}`, tree]);

// Call this before anything may change a file. When it fails, nothing may.
export async function startStep(p: Project, step: Pick<FileStep, "conversationId" | "messageId" | "kind">, copy: Copy): Promise<FileStep> {
  const id = crypto.randomUUID();
  await saveRef(p, id, "before", copy.tree);
  return db.insert(fileSteps).values({ ...step, id, projectId: p.id, before: copy.tree, notCoveredJson: JSON.stringify(copy.notCovered), createdAt: Date.now() }).returning().get();
}

// The copy after an answer or an undo, also when it was stopped or failed halfway.
export async function finishStep(p: Project, step: FileStep, limit?: number): Promise<FileStep | undefined> {
  const { tree, notCovered: leftOut } = await copyProject(p, { force: true, limit });
  await saveRef(p, step.id, "after", tree);
  const notCovered = [...new Set([...(JSON.parse(step.notCoveredJson) as string[]), ...leftOut])];
  const files = (await changes(p, step.before!, tree)).filter((f) => isCovered(f.path, notCovered));
  return db.update(fileSteps).set({ after: tree, filesJson: JSON.stringify(files.slice(0, LISTED)), fileCount: files.length, notCoveredJson: JSON.stringify(notCovered) })
    .where(eq(fileSteps.id, step.id)).returning().get(); // nothing when the chat was deleted meanwhile
}

export const forgetStep = (id: string) => db.delete(fileSteps).where(eq(fileSteps.id, id)).run(); // its copies go with the next clean-up
export const getStep = (id: string) => db.select().from(fileSteps).where(eq(fileSteps.id, id)).get();
const inOrder = [asc(fileSteps.createdAt), asc(sql`rowid`)];
const stepsOf = (conversationId: string) => db.select().from(fileSteps).where(eq(fileSteps.conversationId, conversationId)).orderBy(...inOrder).all();

export interface UndoPlan {
  now: string; // the copy this was worked out from. A different one means something changed since
  files: FileChange[]; // what happens to each file
  kept: string[]; // files in Claude's answers that the user changed too, or that hold something of theirs
  lost: string[]; // files of the user's that a later answer changed or deleted. This undo does not bring their version back
  notCovered: string[];
  unsure: boolean; // Fortlet closed halfway, so Claude's changes and the user's cannot be told apart
}

// What putting the files back to just before this step would do. It looks at this step and everything after it in the same chat.
async function plan(p: Project, step: FileStep): Promise<UndoPlan & { copy: Copy; is: Map<string, Contents>; was: Map<string, Contents> }> {
  const all = stepsOf(step.conversationId);
  const at = all.findIndex((s) => s.id === step.id), steps = all.slice(at);
  if (steps.some((s) => !s.before)) throw new Error("The copies from then were cleaned up, so this cannot be undone any more. Fortlet keeps them for 30 days, or less when they take up too much space.");
  const copy = await copyProject(p, { force: true });
  const is = await contents(p, copy.tree), was = await contents(p, step.before!); // now, and before this message
  const notClaudes = new Set(was.values());
  const claudes = new Set<string>(), mine = new Map<string, string>(); // mine: the user's, with the copy that holds their last version
  for (const [i, s] of steps.entries()) {
    const next = steps[i + 1]?.before ?? copy.tree;
    const after = s.after ?? next;
    const did = await changes(p, s.before!, after);
    for (const f of did) claudes.add(f.path);
    // An undo that went back further than this message brought back what the user had before that one: that is theirs too. Not for "Bring it back", which has to be able to take it away again.
    if (step.kind === "answer" && s.kind === "undo" && all.slice(0, at).some((e) => e.messageId === s.messageId)) {
      const then = await contents(p, after);
      for (const f of did) if (then.has(f.path)) notClaudes.add(then.get(f.path)!);
    }
    const byMe = await changes(p, after, next); // between two answers, or after the last one
    if (!byMe.length) continue;
    const then = await contents(p, next);
    for (const f of byMe) { mine.set(f.path, next); if (then.has(f.path)) notClaudes.add(then.get(f.path)!); }
  }
  const notCovered = [...new Set([...steps.flatMap((s) => JSON.parse(s.notCoveredJson) as string[]), ...copy.notCovered])];
  const different = (await changes(p, copy.tree, step.before!)).filter((f) => claudes.has(f.path) && isCovered(f.path, notCovered));
  const lost: string[] = [];
  for (const tree of new Set(mine.values())) for (const f of await changes(p, tree, copy.tree)) if (mine.get(f.path) === tree && isCovered(f.path, notCovered)) lost.push(f.path);
  const alsoMine = new Set([...mine.keys()].map(whole)), isMine = (f: FileChange) => alsoMine.has(whole(f.path));
  // Claude may have moved something of the user's, so names are not enough: what is not Claude's own work and is in the folder now, is still in it afterwards.
  // shortcut: two are not recognised: a file that Claude moved and also edited, and one that Claude copied out of a place without copies before removing it there. The window names them, and "Bring it back" has them.
  notClaudes.delete(EMPTY);
  const older = new Set<Contents>(); // files that came out of a folder without copies keep the date on which they were made
  if (notCovered.length) for (const f of different) if (f.change === "deleted" && ((await lstat(join(p.folder, f.path)).catch(() => null))?.birthtimeMs ?? Infinity) < step.createdAt) older.add(is.get(f.path)!);
  for (let more = true; more; ) { // a file that stays is also one that does not go back, and what would have been in it can be somewhere else
    const goes = new Map(different.filter((f) => !isMine(f)).map((f) => [f.path, f.change]));
    const left = new Set([...is].filter(([path]) => !goes.has(path)).map(([, held]) => held));
    for (const [path, change] of goes) if (change !== "deleted") left.add(was.get(path)!);
    more = false;
    for (const [path, change] of goes) {
      const held = is.get(path)!;
      if (change !== "new" && !left.has(held) && (notClaudes.has(held) || older.has(held))) { alsoMine.add(whole(path)); more = true; }
    }
  }
  return {
    copy, is, was, now: copy.tree, notCovered, unsure: steps.some((s) => !s.after), lost: lost.sort(),
    files: different.filter((f) => !isMine(f)), kept: different.filter((f) => isMine(f) && !lost.includes(f.path)).map((f) => f.path),
  };
}
export async function planUndo(p: Project, step: FileStep): Promise<UndoPlan> {
  const { copy: _copy, is: _is, was: _was, ...shown } = await plan(p, step);
  return shown;
}

// Whether every folder on the way to a file is a real one, so that nothing here follows a link out of the project.
async function noLinkOnTheWay(p: Project, path: string): Promise<boolean> {
  let at = p.folder;
  for (const part of path.split("/").slice(0, -1)) {
    const found = await lstat((at = join(at, part))).catch(() => null);
    if (!found) return true;
    if (!found.isDirectory()) return false;
  }
  return true;
}

// Puts the files back. seen: the "now" of the plan the user agreed to. When the project changed since, nothing happens and the new plan comes back.
export async function undo(p: Project, step: FileStep, seen: string): Promise<{ step?: FileStep; plan: UndoPlan; stuck: string[] }> {
  const { copy, is, was, ...agreed } = await plan(p, step);
  if (agreed.now !== seen) return { plan: agreed, stuck: [] };
  const started = await startStep(p, { conversationId: step.conversationId, messageId: step.messageId, kind: step.kind === "undo" ? "back" : "undo" }, copy);
  const stuck: string[] = [];
  let finished: FileStep | undefined;
  try {
    // What was saved in the moment since the copy was made is in no copy, so it stays.
    // shortcut: a save in the instant between this look and the change itself is still lost. Look again before each file if that is ever seen.
    const since = new Set((await git(p, ["diff-files", "--name-only", "-z"])).split("\0").filter(Boolean).map(whole));
    for (const { path } of agreed.files.filter((f) => f.change === "deleted")) {
      const full = join(p.folder, path);
      if (since.has(whole(path)) || !(await noLinkOnTheWay(p, path)) || (await lstat(full).catch(() => null))?.isDirectory()) { stuck.push(path); continue; }
      await unlink(full).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") stuck.push(path); });
      // The folders this file was in go too, once they are empty.
      for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) if (!(await rmdir(join(p.folder, dir)).then(() => true, () => false))) break;
    }
    const back: string[] = [], onlyForMe: string[] = [];
    for (const { path, change } of agreed.files.filter((f) => f.change !== "deleted")) {
      const there = await lstat(join(p.folder, path)).catch(() => null);
      // Something of the user's is in the way. For a file that is gone, that is one whose name differs only in capital letters: to a Mac it is the same place.
      if (since.has(whole(path)) || !(await noLinkOnTheWay(p, path)) || (there && (change === "new" || there.isDirectory()))) { stuck.push(path); continue; }
      back.push(path);
      if (there ? there.isFile() && !(there.mode & 0o077) : /(^|\/)\.env[^/]*$|\.(pem|key)$/.test(path)) onlyForMe.push(path); // Git does not remember that nobody else on this Mac may read it. For a file that is gone, go by its name
    }
    const putThere = (tree: string, paths: string[]) => git(p, ["checkout", "--quiet", "--pathspec-from-file=-", "--pathspec-file-nul", tree], paths);
    if (back.length) await putThere(step.before!, back).catch(async () => { // it does the others, also when one is locked
      const there = await contents(p, (await copyProject(p, { force: true })).tree);
      stuck.push(...back.filter((path) => there.get(path) !== was.get(path)));
    });
    // What could not go back may have been moved by Claude. Then the file it was moved to is the only one, so that stays after all.
    const homeless = new Set(stuck.map((path) => was.get(path))), stays = agreed.files.filter((f) => f.change === "deleted" && !stuck.includes(f.path) && homeless.has(is.get(f.path))).map((f) => f.path);
    if (stays.length) await putThere(copy.tree, stays);
    for (const path of onlyForMe) {
      const now = await lstat(join(p.folder, path)).catch(() => null);
      if (now?.isFile()) await chmod(join(p.folder, path), now.mode & 0o700).catch(() => {}); // locked, so it did not change either
    }
  } finally {
    finished = await finishStep(p, started); // also when it failed halfway: what did change can then be brought back
  }
  return { step: finished, plan: agreed, stuck };
}

// The change one step made to one file, as lines that start with "+", "-" or a space. Null when it is not text.
export async function fileChange(p: Project, step: FileStep, path: string): Promise<string | null> {
  if (!step.before || !step.after) return null;
  const text = await git(p, ["diff-tree", "-p", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", step.before, step.after, "--", path]);
  const start = text.indexOf("\n@@");
  return start < 0 ? null : text.slice(start + 1, start + 100_000);
}

const savedSteps = (projectId: string) => and(eq(fileSteps.projectId, projectId), isNotNull(fileSteps.before));
// The caller has the project's line: a copy that is being made is not finished, so cleaning up would break it.
async function forgetAllBut(p: Project, keep: string[]) {
  const wanted = new Set(keep);
  const refs = (await git(p, ["for-each-ref", "--format=%(refname)"])).split("\n").filter((ref) => ref && !wanted.has(ref.split("/")[2]));
  for (const { id } of db.select({ id: fileSteps.id }).from(fileSteps).where(savedSteps(p.id)).all()) if (!wanted.has(id)) db.update(fileSteps).set({ before: null, after: null }).where(eq(fileSteps.id, id)).run();
  for (const ref of refs) await git(p, ["update-ref", "-d", ref]);
  await git(p, refs.length ? ["gc", "--quiet", "--prune=now"] : ["gc", "--quiet", "--auto"]);
  const counted = await git(p, ["count-objects", "-v"]);
  if (getProject(p.id)) updateProject(p.id, { undoBytes: 1024 * [/^size: (\d+)/m, /^size-pack: (\d+)/m].reduce((sum, r) => sum + Number(counted.match(r)?.[1] ?? 0), 0) });
}

// After each answer: forget this project's copies older than 30 days. When the copies of all projects together take up too much space,
// the oldest ones go first, whichever project they are from. Each project keeps its newest.
export async function tidyCopies(p: Project, keepBytes = KEEP_BYTES) {
  const recent = db.select({ id: fileSteps.id }).from(fileSteps).where(and(savedSteps(p.id), gte(fileSteps.createdAt, Date.now() - KEEP_MS))).all();
  await forgetAllBut(p, recent.map((s) => s.id));
  const failed = new Set<string>();
  for (;;) {
    const all = listProjects();
    if (all.reduce((sum, q) => sum + q.undoBytes, 0) <= keepBytes) return;
    const oldest = all.filter((q) => !failed.has(q.id) && (q.id === p.id || !isBusy(q.id))) // one where Claude is working cleans up after its own answer
      .map((project) => ({ project, steps: db.select({ id: fileSteps.id, at: fileSteps.createdAt }).from(fileSteps).where(savedSteps(project.id)).orderBy(...inOrder).all() }))
      .filter((q) => q.steps.length > 1).sort((a, b) => a.steps[0].at - b.steps[0].at)[0];
    if (!oldest) return;
    const leaveLine = oldest.project.id === p.id ? () => {} : await takeTurn(oldest.project.id);
    try { await forgetAllBut(oldest.project, oldest.steps.slice(Math.ceil(oldest.steps.length / 2)).map((s) => s.id)); }
    catch { failed.add(oldest.project.id); } // its folder is on a disk that is not connected, for example
    finally { leaveLine(); }
  }
}

// What the chat page shows of a step.
export interface StepView { id: string; messageId: string; kind: FileStep["kind"]; files: FileChange[]; fileCount: number; notCovered: string[]; createdAt: number; canUndo: boolean; unfinished: boolean }
export const stepView = (s: FileStep): StepView => ({
  id: s.id, messageId: s.messageId, kind: s.kind, files: JSON.parse(s.filesJson), fileCount: s.fileCount, notCovered: (JSON.parse(s.notCoveredJson) as string[]).slice(0, LISTED), createdAt: s.createdAt, canUndo: !!s.before, unfinished: !s.after,
});
export const stepViews = (conversationId: string) => stepsOf(conversationId).map(stepView);
