// The second way to run Claude: the Claude Code program that the user installed and signed in to themselves. Fortlet starts it as it is, and never
// reads, keeps or passes on a sign-in. Nothing here touches the database, so the doctor can use it too.
import { homedir } from "node:os";
import { join } from "node:path";
import { deleteSession } from "@anthropic-ai/claude-agent-sdk";
import { childEnv, findProgram, runSubprocess } from "./providers/run-subprocess";

// The oldest version whose fence was tried: FORTLET_FENCE_PROGRAM=<path to claude> npx vitest run tests/fence.test.ts
// An older one may not know a setting, and could then simply run without that limit.
const OLDEST = "2.1.345";
const SIGN_IN = "claude auth login";

export const ownClaudeProgram = () => findProgram("claude", [join(/* turbopackIgnore: true */ homedir(), ".local", "bin")]);

const MISSING = { problem: "Claude Code is not installed on this Mac", fix: `Install it from https://code.claude.com/docs/en/setup   then run: ${SIGN_IN}` };
const inWords = ({ problem, fix }: { problem: string; fix: string }) => `Claude did not start: ${problem}. To fix it in Terminal: ${fix}`;
// Only looks for the file, so it can be asked before every message.
export const ownClaudeMissing = () => (ownClaudeProgram() ? null : inWords(MISSING));

// No key or token of Fortlet's goes along, or Anthropic would bill that. The user's own choice of a settings folder does: their sign-in belongs to it.
export function ownClaudeEnv(): Record<string, string> {
  const folder = process.env.CLAUDE_CONFIG_DIR;
  return childEnv({
    ...(folder && { CLAUDE_CONFIG_DIR: folder }),
    CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", // the notes Claude Code keeps for itself are not Fortlet's to read or add to
    DISABLE_AUTOUPDATER: "1", // the program is the user's: Fortlet never changes it
  });
}

export const PLAN = "claude.ai"; // Claude Code's name for a sign-in with a Claude plan. Anything else may be billed by use
export type OwnClaude = { program: string; signIn: string } | { problem: string; fix: string; words: string };

// Whether the program is there, new enough and signed in. Two short commands that ask no AI anything, about a tenth of a second together.
export async function ownClaude(): Promise<OwnClaude> {
  const no = (problem: string, fix: string) => ({ problem, fix, words: inWords({ problem, fix }) });
  const program = ownClaudeProgram();
  if (!program) return no(MISSING.problem, MISSING.fix);
  const ask = (args: string[]) => runSubprocess({ cmd: program, args, timeoutMs: 15_000, env: ownClaudeEnv() });
  const [v, s] = await Promise.all([ask(["--version"]), ask(["auth", "status", "--json"])]);
  const version = /\d+\.\d+\.\d+/.exec(v.stdout)?.[0];
  if (!version || version.localeCompare(OLDEST, "en", { numeric: true }) < 0) return no(`your Claude Code ${version ? `is version ${version}, and Fortlet needs ${OLDEST} or newer` : "did not say which version it is"}`, "claude update");
  // The answer also has an email address in it. Only these two are looked at.
  let status: { loggedIn?: unknown; authMethod?: unknown } = {};
  try { status = JSON.parse(s.stdout); } catch { /* the same as not signed in */ }
  if (status.loggedIn !== true) return no("your Claude Code is not signed in", SIGN_IN);
  return { program, signIn: String(status.authMethod) };
}

// Claude Code can also be signed in to an account that pays by use, and moves to such a sign-in by itself when the one of the plan has ended.
export const PAYS_BY_USE = "Your Claude Code is not signed in with a Claude plan but in another way, and Anthropic may bill that by use. Fortlet's budget does not count it.";

// In this way Claude Code keeps its record of a chat in its own folder, and not in Fortlet's. Nothing to do when there is none.
export const forgetRecord = async (session?: string | null) => { if (session) await deleteSession(session).catch(() => {}); };
