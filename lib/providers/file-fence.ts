// What ChatGPT's, Gemini's and Grok's programs may reach on this Mac: the folder of their own run, and no other files of the user's.
// Every start of one of them that asks an AI something takes its limits from here, also the full check on the Providers page.
// The flags are in the --help of the versions in TRIED below. After an update of one of them, try it again with a made-up file.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dataDir } from "../data-dir";
import { findProgram, runSubprocess } from "./run-subprocess";

// The versions whose limits were tried with a made-up file. An older one may not know a setting, and could then simply run without that limit.
const TRIED = { codex: ["ChatGPT's tool (Codex CLI)", "0.179.0"], agy: ["Gemini's tool (Antigravity CLI)", "1.6.2"], grok: ["Grok's tool (Grok CLI)", "2.0.21"] } as const;
// Why this tool may not be started, or null. Asked before every start: no limits, no start.
export async function limitsProblem(cmd: keyof typeof TRIED): Promise<{ problem: string; fix: string } | null> {
  if (!findProgram(cmd)) return null; // "not installed" is said elsewhere
  const [name, tried] = TRIED[cmd];
  if (process.platform !== "darwin") return { problem: `${name} was not started: Fortlet can only limit which files it opens on a Mac`, fix: "Use Fortlet on a Mac for this teammate" };
  const version = /\d+\.\d+\.\d+/.exec((await runSubprocess({ cmd, args: ["--version"], timeoutMs: 15_000 })).stdout)?.[0];
  if (version && version.localeCompare(tried, "en", { numeric: true }) >= 0) return null;
  return { problem: `${name} was not started: ${version ? `version ${version} is older than ${tried}` : "it did not say which version it is"}, and Fortlet cannot be sure that it keeps to the limits on which files it may open`, fix: `${cmd} update` };
}

// These programs look upwards for the Git folder they are in, and take that as "the project". Without this it would be Fortlet's own folder.
export function asOwnProject(dir: string) {
  for (const part of ["objects", "refs"]) mkdirSync(join(dir, ".git", part), { recursive: true });
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  return dir;
}

// Every run gets a fresh, empty folder. A CLI never runs in the repo or the home folder.
export function scratchDir(taskId: string) {
  const dir = dataDir("scratch", taskId);
  rmSync(dir, { recursive: true, force: true });
  return asOwnProject(dir);
}

// After a job: its folder goes, because it held copies of the attached files. The log of what the tool answered stays for as long as the chat does.
export function tidyJob(taskId: string, keepLog: boolean) {
  try {
    rmSync(dataDir("scratch", taskId), { recursive: true, force: true, maxRetries: 5 });
    if (!keepLog) rmSync(dataDir("logs", `${taskId}.log`), { force: true });
  } catch (e) { console.warn(`Fortlet could not clean up after a job: ${e instanceof Error ? e.message : String(e)}`); } // no reason to lose its answer
}

// The user's own Codex settings are left out below, because they connect tools that work outside the fence. These lines are kept: which model answers, and where the sign-in is.
export function keptCodexSettings(model?: string, level?: string): string[] {
  const file = join(homedir(), ".codex", "config.toml");
  const top = existsSync(file) ? readFileSync(file, "utf8").split(/^\s*\[/m)[0] : "";
  const kept = top.match(/^(model|model_reasoning_effort|service_tier|cli_auth_credentials_store)\s*=.+$/gm) ?? [];
  return kept.filter((line) => !(model && /^model\s*=/.test(line)) && !(level && line.startsWith("model_reasoning_effort")));
}

// Codex starts its own picture and file tools from where it is installed, so that place has to be readable for them: Homebrew's folders, npm's folder for it,
// or else the program file alone. Never the folder around a lone program: that can be the home folder. Started from its real place, no link to it has to be readable.
// shortcut: with an installer that spreads it over other folders (pnpm does), ChatGPT still answers, but its pictures and file tools fail. Add that place then.
export function codexProgram(): { cmd: string; places: string[] } {
  const found = findProgram("codex");
  if (!found) return { cmd: "codex", places: [] };
  const real = realpathSync(found), brew = /^(.+)\/Caskroom\/codex\//.exec(real)?.[1];
  if (brew) return { cmd: "codex", places: [`${brew}/bin`, `${brew}/Caskroom/codex`] };
  return { cmd: real, places: [/^.+\/node_modules\/@openai(?=\/)/.exec(real)?.[0] ?? real] };
}

// ChatGPT: macOS itself holds this fence, around every command and file tool. Never add --sandbox: it switches the fence off.
export function codexFence(folder: string, o: { pictures: boolean; model?: string; level?: string }): string[] {
  const dir = resolve(folder), text = JSON.stringify; // a JSON string is a TOML string too
  const closed = [":root", ":tmpdir", ":slash_tmp", "/private/var/tmp"];
  const readable = [
    ":minimal", "/System/Library/OpenSSL",
    ...codexProgram().places,
    ...(o.pictures ? ["~/.codex/generated_images", "~/.codex/skills/.system"] : []), // where its image tool leaves a picture, and how to use it
  ];
  const files = [...closed.map((path) => `${text(path)}="deny"`), ...readable.map((path) => `${text(path)}="read"`)].join(",");
  const settings = [
    ...keptCodexSettings(o.model, o.level),
    ...(o.level ? [`model_reasoning_effort=${text(o.level)}`] : []),
    'approval_policy="never"',
    'shell_environment_policy.inherit="core"',
    `shell_environment_policy.set={TMPPREFIX=${text(join(dir, ".zsh"))}}`, // zsh needs a place for its temporary files
    'default_permissions="fortlet-folder-only"',
    'permissions.fortlet-folder-only.extends=":workspace"',
    `permissions.fortlet-folder-only.filesystem={${files}}`,
  ];
  return ["--ignore-user-config", "--ignore-rules", "--disable", "apps", "--disable", "plugins", ...settings.flatMap((s) => ["-c", s]), "--cd", dir];
}

// Gemini: its own permission check, not a fence held by macOS. No commands and no connected tools, because those work outside that check.
// --no-server: otherwise a server that is already running answers, with the settings it was started with.
// Anything its rules would have to ask about ends the whole job without an answer (seen in a real call). What is refused by name here only gives Gemini an error, and it carries on.
export function agyFence(folder: string): string[] {
  const dir = resolve(folder), temp = tmpdir();
  const temps = [...new Set(["/tmp", "/private/tmp", temp, realpathSync(temp)])]; // open to its file tools unless refused by name
  const settings = {
    toolPermission: "request-review", allowNonWorkspaceAccess: false,
    // No writing in its own folder either: a hooks.json there can start commands.
    permissions: { deny: ["command(*)", "mcp(*)", "read_url(*)", "execute_url(*)", `write_file(${dir})`, ...temps.flatMap((t) => [`read_file(${t})`, `write_file(${t})`])] },
  };
  return ["--mode", "accept-edits", "--sandbox", "--no-server", "--settings", JSON.stringify(settings), "--disable-slash-commands", "--add-dir", dir];
}

// Grok never gets a file from Fortlet, so it has no use for file tools. macOS holds the fence ("minimal"), and what is left inside it, Grok's own folder with the sign-in, is refused by rule.
// The tools go by two sets of names, depending on which of its two engines runs. A name that does not apply only gives a warning.
export const GROK_FENCE = [
  "--sandbox", "minimal", "--no-memory", "--no-subagents",
  "--disallowed-tools", "run_terminal_cmd,write,search_replace,Execute,read_file,list_dir,grep,read_tool_call,grep_tool_call,glob_tool_call,ls_tool_call,CallMcpTool,GetMcpTools,FetchMcpResource,ListMcpResources",
  "--deny", "Read,Grep,Bash,Edit,Write,MCPTool,WebFetch(domain:localhost),WebFetch(domain:127.0.0.1)", // the last two: Fortlet's own address
];

// Inside its fence Grok can only start its helper from its real place, not through the link in ~/.local/bin.
export function grokProgram(): string {
  const real = join(homedir(), ".grok", "bin", "grok");
  const found = findProgram("grok");
  return found && existsSync(real) && realpathSync(found) === realpathSync(real) ? real : "grok";
}
