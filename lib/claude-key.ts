import { dataDir } from "./data-dir";
import { keyProblem } from "./providers/read-results";
import { childEnv } from "./providers/run-subprocess";

const NO_KEY = "Claude needs your own Anthropic API key. Make one at https://platform.claude.com, put it in the file .env.local as ANTHROPIC_API_KEY=..., then restart Fortlet.";
export const claudeKey = () => process.env.ANTHROPIC_API_KEY?.trim() || undefined;
// Why Claude cannot be asked anything, or null when there is a key to try.
export const claudeKeyProblem = (key = claudeKey()) => (key ? keyProblem("ANTHROPIC_API_KEY", key) : NO_KEY);

// In this way Claude runs on the user's own API key and on nothing else. The other way, through their own Claude Code, is in own-claude.ts.
// Without a key this must throw, because Claude's program would then quietly use any Claude sign-in it finds on this Mac.
// `folder` is where that program keeps its settings and its own record of the chat: one per chat, so both go when the chat is deleted.
export function claudeEnv(folder: string, key = claudeKey()): Record<string, string> {
  const problem = claudeKeyProblem(key);
  if (!key || problem) throw new Error(problem ?? NO_KEY);
  return childEnv({
    ANTHROPIC_API_KEY: key,
    CLAUDE_CONFIG_DIR: dataDir("claude", folder),
    CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1", // no extra paid call for a title that Fortlet never shows
  });
}
