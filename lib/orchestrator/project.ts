import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Options, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { dataDir } from "@/lib/data-dir";
import { getDelegation } from "@/lib/db/queries";
import type { FileStep, Message, Project } from "@/lib/db/schema";
import { beforeCommandsFile, getProject, isMac, NEEDS_MAC, real, takeTurn, tempFolder, updateProject } from "@/lib/projects";
import { copyProject, finishStep, forgetStep, startStep, stepView, stepViews, tidyCopies, TooBig, type StepView } from "@/lib/undo";
import { asData } from "./prompt";
import type { Did } from "./helpers";
import { askOnCard, show, spelledOut, type CallContext, type TurnTools } from "./tools";

// Claude building in a project: the fence around it, and who decides about each step.
// The kit's own fence holds commands. Files are held twice: by the kit's two "outside" settings, and by the check in projectGate.

// Shown while Claude writes the step out. The gate below says more once it knows which file.
export const PROJECT_STATUS: Record<string, string> = { Read: "Reading a file…", Glob: "Looking through the files…", Grep: "Looking through the files…", Edit: "Writing a file…", Write: "Writing a file…", Bash: "Preparing a command…", AskUserQuestion: "Writing you a question…" };
const PROJECT_TOOLS = ["Read", "Edit", "Write", "Glob", "Grep", "Bash", "AskUserQuestion"];

// Build tools look for these in every folder above the project, and stop when the fence says "not allowed" instead of "not there".
// So a name may be looked up where there is nothing. What does exist up there stays closed. Without this, Vite and Next.js cannot build.
const LOOKED_FOR = [
  ".git", ".hg", ".svn", ".jj", "package.json", "node_modules", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock", "bun.lock", "bun.lockb",
  ".pnp.cjs", ".pnp.js", ".pnp.loader.mjs", ".npmrc", ".yarnrc", ".yarnrc.yml", "lerna.json", "nx.json", "turbo.json", "tsconfig.json", "jsconfig.json", "deno.json", "deno.jsonc",
  ".browserslistrc", "browserslist", ".editorconfig", ".gitignore", ".ignore", ".env", ".nvmrc", ".node-version", ".python-version", "pyproject.toml", "setup.cfg", "setup.py", "tox.ini", "pytest.ini", "uv.toml", "poetry.lock", "Pipfile",
  ...["postcss.config", "tailwind.config", "babel.config", "eslint.config", "prettier.config", "vite.config", "vitest.config", "jest.config", ".postcssrc", ".babelrc", ".eslintrc", ".prettierrc", ".swcrc"]
    .flatMap((name) => ["", ".js", ".cjs", ".mjs", ".ts", ".cts", ".mts", ".json", ".yaml", ".yml"].map((ending) => name + ending)),
];
export function nothingThere(folder: string): string[] {
  const free: string[] = [];
  for (let dir = dirname(folder); ; dir = dirname(dir)) {
    for (const name of LOOKED_FOR) if (!isThere(join(dir, name))) free.push(join(dir, name));
    if (dir === dirname(dir)) return free;
  }
}
// The home folder is closed. When Node itself is in there (nvm and others put it there), commands need Node, npm and what npm itself is made of, and nothing around them: that can be anything.
export function nodeInHome(node = real(process.execPath), home = real(homedir())): string[] {
  if (!node.startsWith(home + sep)) return [];
  const bin = dirname(node);
  return [node, ...["node", "npm", "npx", "corepack"].map((name) => join(/* turbopackIgnore: true */ bin, name)), join(dirname(bin), "lib", "node_modules")];
}
function isThere(path: string) {
  try { lstatSync(path); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT"; }
}

// Everything that is different about Claude when it works in a project.
export function projectOptions(p: Project, system: string): Pick<Options, "cwd" | "systemPrompt" | "sandbox"> & { tools: string[]; settings: NonNullable<Exclude<Options["settings"], string>>; env: Record<string, string> } {
  // Commands get a folder of their own per project for temporary files, and a pretend home folder in it. Starter kits and package tools
  // keep settings and downloads in the home folder, and stop when that is closed. Claude Code itself still needs the real one, so it is swapped before each command.
  const own = tempFolder(p.id), home = join(own, "home"), beforeCommands = resolve(beforeCommandsFile(p.id));
  // Commands can put anything in that folder, also a link where the home folder was.
  if (!lstatSync(home, { throwIfNoEntry: false })?.isDirectory()) rmSync(home, { force: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // Fortlet writes this file and the kit reads it, both outside the fence. So it is where no command can swap it for a link to something else.
  mkdirSync(dirname(beforeCommands), { recursive: true });
  // Some installers (fnm, mise, Volta) find Node by way of a link or a small program in the home folder, which is closed. So commands get Node's real place first.
  const [node] = nodeInHome();
  writeFileSync(beforeCommands, `export HOME="${home}"\n${node ? `export PATH='${dirname(node).replaceAll("'", "'\\''")}':"$PATH"\n` : ""}`);
  return {
    cwd: p.folder,
    tools: PROJECT_TOOLS,
    systemPrompt: { type: "preset", preset: "claude_code", append: `${system}\n\n${readFileSync(join(process.cwd(), "prompts", "project.md"), "utf8").trim()}` },
    settings: {
      includeGitInstructions: false, autoMemoryEnabled: false,
      permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true },
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true, // no fence, no Claude
      allowUnsandboxedCommands: false,
      network: { allowedDomains: [], deniedDomains: ["localhost", "*.localhost", "127.0.0.1"], allowLocalBinding: false }, // each website comes to projectGate
      filesystem: {
        allowWrite: [own],
        // A Git folder can name a program that runs by itself when the user, or their code editor, only looks at that folder: outside the fence. So none can be made, also not in the
        // temporary folder to be moved in later.
        // shortcut: Git also takes a folder with another name for one when it holds a file HEAD and some others. Closing that name also closes every folder called "Head", which many
        // web apps have. So the README says that other programs which open the project are not fenced.
        denyWrite: [join(p.folder, ".git"), "/**/.git", "/**/.git/**"],
        // The kit closes the home folder for commands, and nothing else (checked with a real run). So other people's folders, disks, temporary files and local databases are closed here.
        denyRead: [process.cwd(), dataDir(), "/Users", "/Volumes", "/private/tmp", "/private/var/tmp", "/private/var/folders", "/opt/homebrew/var", "/usr/local/var", "/opt/local/var"],
        allowRead: [p.folder, own, ...nothingThere(p.folder), ...nodeInHome()],
      },
      credentials: { envVars: [{ name: "ANTHROPIC_API_KEY", mode: "deny" }] }, // Claude itself needs it, the commands it runs do not
    },
    env: {
      CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1", // says so when the fence could not start
      CLAUDE_CODE_TMPDIR: own, CLAUDE_ENV_FILE: beforeCommands,
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", // a command that passes its time limit is ended. Otherwise it goes on in the background, and the answer never ends
      PIP_CERT: "/etc/ssl/cert.pem", REQUESTS_CA_BUNDLE: "/etc/ssl/cert.pem", // Python asks the Mac's own certificate service, which the fence closes
      NODE_USE_ENV_PROXY: "1", // the fence lets websites through by way of a proxy, and Node looks for one only when told
      // Each of these would only make a card pop up for a website nobody asked for.
      NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1", PIP_DISABLE_PIP_VERSION_CHECK: "1", npm_config_update_notifier: "false", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    },
  };
}

// --- who decides

// Where a path really leads, also when the end of it does not exist yet. Null for a link that leads nowhere: nothing can be said about that.
function leadsTo(path: string): string | null {
  try { return real(path); } catch { /* not there, or a broken link */ }
  if (isThere(path)) return null;
  const parent = leadsTo(dirname(path));
  return parent && join(/* turbopackIgnore: true */ parent, basename(path));
}
export function insideProject(p: Project, path: unknown): boolean {
  if (typeof path !== "string" || !isAbsolute(path) || path.split("/").includes("..")) return false;
  const at = leadsTo(path);
  return at === p.folder || !!at?.startsWith(p.folder + sep);
}
const inGitFolder = (p: Project, path: string) => (leadsTo(path) ?? "").slice(p.folder.length).toLowerCase().split("/").includes(".git");

const USUAL = ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"]; // where npm and pip get building blocks
// This Mac and the network around it. A number as a name is always an address, and a name without a dot is a device nearby.
const isNearby = (host: string) => !host.includes(".") || /(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(host) || /^[\d.]+$/.test(host) || /(^|\.)0x/.test(host) || /[:[\]\s]/.test(host);
const siteOf = (host: string) => host.trim().toLowerCase().replace(/\.$/, "");

// Whether a command leaves a program running: a single "&" outside quotes, or one of the words for it. "&nbsp;" is text for a web page.
// shortcut: a program can still do this from inside a script. It stays in the fence, and undo treats what it changes later as the user's. Fortlet does not
// look for such programs to end them: the Mac cannot say for certain which ones they are, and a wrong guess ends a program of the user's.
const staysBehind = (command: string) => {
  const words = command.replace(/\\[^]|'[^']*'|"(?:\\[^]|[^"\\])*"|(?<![^\s;&|(])#[^\n]*/g, "_"); // quotes, and notes after a "#"
  return /(^|[^&>|<])&(?![&>]|(nbsp|amp|lt|gt|quot|copy|#x?[\da-f]+);)|(^|[\s;(|&])(nohup|setsid|disown)\s/.test(`${words} `);
};

const no = (message: string): PermissionResult => ({ behavior: "deny", message });
const DENIED = "The user denied this. Do not try it again this turn, and do not reach the same thing another way. Carry on without it, or ask what they would like instead.";

export interface ProjectRun {
  projectId: string;
  t: TurnTools;
  sites: Map<string, Promise<boolean>>; // what the user said about each website during this answer, apart from a yes that is on the project's list
  status: (text: string) => void;
  lookOnly?: boolean; // the main chat, while another chat of this project is at work: it answers at once, and changes nothing
  did?: Did[]; // of a helper chat: Fortlet's own record of what it ran and changed
}

const inWords = (p: Project, path: unknown) => String(path ?? "").replace(p.folder + sep, "").replace(p.folder, "the project");
const short = (p: Project, path: unknown) => inWords(p, path).slice(0, 80); // for the line that says what Claude is doing. A card shows all of it

// Decides about the tools of a project chat. Undefined: not one of those, so the usual rules hold.
export async function projectGate(run: ProjectRun, name: string, input: Record<string, unknown>, ctx: CallContext): Promise<PermissionResult | undefined> {
  if (![...PROJECT_TOOLS, "WebFetch", "SandboxNetworkAccess"].includes(name)) return undefined;
  const p = getProject(run.projectId); // read each time: the user can change how free Claude is while it works
  if (!p) return no("This project was removed from Fortlet. Stop here.");
  const yes: PermissionResult = { behavior: "allow", updatedInput: input };
  const ask = async (mode: string, brief: string, note: string): Promise<PermissionResult> => {
    const id = await askOnCard(run.t, { provider: "project", mode, brief: spelledOut(brief), note: spelledOut(note) }, ctx);
    if (!id) return no(DENIED);
    show(run.t, id, { status: "approved", finishedAt: Date.now() });
    return yes;
  };

  if (name === "Read" || name === "Glob" || name === "Grep") {
    const path = name === "Read" ? input.file_path : input.path ?? p.folder;
    const pattern = String(name === "Glob" ? input.pattern ?? "" : input.glob ?? "");
    if (!insideProject(p, path) || /^[/~]|(^|[/,{])\.\.([/,}]|$)/.test(pattern)) return no(`You can only read inside this project (${p.folder}). Use a full path in it.`);
    run.status(name === "Read" ? `Reading ${short(p, path)}…` : "Looking through the files…");
    return yes;
  }
  if (run.lookOnly && ["Edit", "Write", "Bash"].includes(name)) return no("Another chat of this project is at work right now, so here you can only read. Give this to a helper with start_helper: it waits in line.");
  if (name === "Edit" || name === "Write") {
    const path = input.file_path;
    if (!insideProject(p, path)) return no(`You can only change files inside this project (${p.folder}). Use a full path in it.`);
    if (inGitFolder(p, String(path))) return no("The project's Git folder is read-only here.");
    if (p.freedom === "ask") {
      const answer = await ask("change", `${inWords(p, path)}\n\n${name === "Write" ? String(input.content ?? "") : `Take out${input.replace_all ? ", everywhere in the file" : ""}:\n${String(input.old_string ?? "")}\n\nPut in:\n${String(input.new_string ?? "")}`}`, `Claude wants to ${name === "Write" && !existsSync(String(path)) ? "make" : "change"} the file ${inWords(p, path)}.`);
      if (answer.behavior === "deny") return answer;
      if (!insideProject(p, path) || inGitFolder(p, String(path))) return no("That path changed while it waited for an OK.");
    }
    run.did?.push({ id: ctx.toolUseID });
    run.status(`Writing ${short(p, path)}…`);
    return yes;
  }
  if (name === "Bash") {
    if (input.run_in_background || staysBehind(String(input.command ?? ""))) return no('Nothing may keep running after this answer. Run the command normally, so it finishes. If the "&" is only text, put that text in a file with Write.');
    if (input.dangerouslyDisableSandbox) return no("Commands cannot leave the fence. Find a way that works inside the project folder, or explain what is blocked.");
    if (p.freedom === "ask") {
      const answer = await ask("command", String(input.command ?? ""), `Claude wants to run this command inside the project's fence.${input.description ? ` It says: ${String(input.description).slice(0, 200)}` : ""}`);
      if (answer.behavior === "deny") return answer;
    }
    run.did?.push({ id: ctx.toolUseID, command: String(input.command ?? "") });
    run.status("Running a command…");
    return yes;
  }
  if (name === "AskUserQuestion") return askQuestions(run, input, ctx);

  // A website: a page Claude opens, or one that a command wants to reach.
  let host: string;
  try { host = siteOf(name === "WebFetch" ? new URL(String(input.url)).hostname : String(input.host)); } catch { return no("That is not a web address."); }
  // shortcut: goes by the name only. A website whose name leads to this Mac is stopped by the fence for commands, and for WebFetch only by the user's OK and by its rule to use https. Look the name up here when Fortlet itself speaks https.
  if (isNearby(host)) return no("Addresses on this Mac and its network are closed.");
  const always = p.freedom === "free" && (USUAL.includes(host) || (JSON.parse(p.sitesJson) as string[]).includes(host));
  if (!always) {
    // The fence asks again for each try, and commands try often: one answer holds for all of them.
    let said = run.sites.get(host);
    if (!said) {
      const free = p.freedom === "free";
      said = ask("website", name === "WebFetch" ? String(input.url) : host, `Claude wants to reach ${host} from this project. Whatever it reads in the project could be sent there.${free ? " Approve allows this website for this project from now on." : ""}`).then((a) => {
        const now = getProject(run.projectId);
        if (a.behavior === "allow" && free && now) {
          updateProject(now.id, { sitesJson: JSON.stringify([...new Set([...(JSON.parse(now.sitesJson) as string[]), host])]) });
          run.sites.delete(host); // from here on the project's list decides. Taking it back there counts at once for a page Claude opens. For commands it counts from the next answer on: Claude's own program remembers a yes until this one ends
        }
        return a.behavior === "allow";
      });
      run.sites.set(host, said);
    }
    if (!(await said)) return no(DENIED);
  }
  if (name === "WebFetch") run.status("Reading a web page…");
  return yes;
}

// --- Claude's own questions, with buttons

export interface Question { question: string; header?: string; options: { label: string; description?: string }[]; multiSelect?: boolean }

async function askQuestions(run: ProjectRun, input: Record<string, unknown>, ctx: CallContext): Promise<PermissionResult> {
  const id = await askOnCard(run.t, { provider: "question", mode: "", brief: JSON.stringify(input.questions ?? []), note: "" }, ctx);
  if (!id) return no("The user skipped this question. Pick what fits best yourself, and say in one line what you picked.");
  show(run.t, id, { status: "answered", finishedAt: Date.now() });
  return { behavior: "allow", updatedInput: { questions: input.questions, answers: JSON.parse(getDelegation(id)?.resultText ?? "{}") } };
}

// --- before and after an answer

const theFirst = (paths: string[], n = 50) => [...paths.slice(0, n), ...(paths.length > n ? [`and ${paths.length - n} more`] : [])].join("\n");
const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Building {
  project: Project;
  finish: (reached: boolean) => Promise<{ step?: StepView; problem?: string }>; // the copy after the answer. Works once. reached: Claude reported in, so it has the user's message
  leave: () => void; // lets the next chat in this project go
}
// Waits in line, then saves a copy of the project. An error here means that Claude may not start. It is empty when the user stopped it.
export async function beginBuilding(run: ProjectRun, o: { conversationId: string; messageId: string; signal: AbortSignal }): Promise<Building | { error: string }> {
  const looking = run.lookOnly && getProject(run.projectId);
  if (looking) return { project: looking, finish: async () => ({}), leave: () => {} }; // no copy: it changes nothing
  if (!isMac()) return { error: `Claude did not start. ${NEEDS_MAC} Nothing was changed.` };
  const leaveLine = await takeTurn(run.projectId, o.signal, () => run.status("Waiting in line. Another chat is working in this project…"));
  const quit = (error: string) => { leaveLine(); return { error }; };
  try {
    for (;;) {
      const p = getProject(run.projectId);
      if (o.signal.aborted) return quit("");
      if (!p) return quit("This project was removed from Fortlet, so Claude did not start.");
      run.status("Saving a copy for undo…");
      try {
        const copy = await copyProject(p);
        if (o.signal.aborted) return quit("");
        const step = await startStep(p, { conversationId: o.conversationId, messageId: o.messageId, kind: "answer" }, copy);
        run.status("Thinking…");
        return { project: p, ...afterwards(p, step, leaveLine) };
      } catch (e) {
        if (!(e instanceof TooBig)) throw e;
        const id = await askOnCard(run.t, {
          provider: "project", mode: "size", brief: theFirst(e.files),
          note: `This project holds ${(e.total / 1024 ** 3).toFixed(1)} GB, which is too much to copy for undo. Approve leaves ${e.files.length === 1 ? "the biggest file" : `the ${e.files.length} biggest files`} out: Claude can still change ${e.files.length === 1 ? "it" : "them"}, and undo cannot put ${e.files.length === 1 ? "it" : "them"} back. Deny stops here, and nothing is changed.`,
        }, { signal: o.signal, toolUseID: "" });
        if (!id) return quit(o.signal.aborted ? "" : "Claude did not start, because this project is too big to copy for undo. Nothing was changed.");
        show(run.t, id, { status: "approved", finishedAt: Date.now() });
        updateProject(p.id, { leaveOutFrom: e.leaveOutFrom });
      }
    }
  } catch (e) {
    return quit(`Claude did not start, because Fortlet could not save a copy for undo first. Nothing was changed. ${reasonOf(e)}`);
  }
}
function afterwards(p: Project, step: FileStep, leaveLine: () => void): Pick<Building, "finish" | "leave"> {
  let done: ReturnType<Building["finish"]> | undefined, left = false;
  return {
    finish: (reached) => (done ??= finishStep(p, step).then((s) => {
      if (!s || reached || s.fileCount) return { step: s && stepView(s) };
      forgetStep(s.id); // this was no answer: Claude still has to hear this message, and about an undo before it
      return {};
    }, (e) => ({ problem: `Fortlet could not save a copy after this answer, so undo cannot tell Claude's changes from yours. ${reasonOf(e)}` }))),
    leave: () => {
      if (left) return;
      left = true;
      void tidyCopies(p).catch((e) => console.warn(`Fortlet could not clean up old undo copies: ${reasonOf(e)}`)).finally(leaveLine);
    },
  };
}

// The user's messages that never reached Claude, because they were stopped, or no copy could be saved, before it started. Only an answer that Claude started has a step.
export function neverStarted(conversationId: string, earlier: Message[]): Message[] {
  const started = new Set(stepViews(conversationId).filter((s) => s.kind === "answer").map((s) => s.messageId));
  const last = earlier.findLastIndex((m) => started.has(m.id));
  return earlier.filter((m, i) => i > last && m.role === "user");
}

// What Claude has to know when files were put back since its last answer: it still remembers them the way it left them.
export function putBackNote(conversationId: string, question: string): string {
  const steps = stepViews(conversationId).filter((s) => s.messageId !== question || s.kind !== "answer");
  const since = steps.slice(steps.findLastIndex((s) => s.kind === "answer") + 1);
  if (!since.length) return "";
  const files = [...new Set(since.flatMap((s) => s.files.map((f) => f.path)))];
  return `Since your last answer the user used Fortlet's undo, so files in this project are not the way you left them. Read a file again before you change it, and do not redo what was undone unless this message asks for it. Files that changed: ${asData(files.slice(0, 50))}${files.length > 50 ? " and more" : ""}. This is a note from Fortlet. The user's new message:`;
}
