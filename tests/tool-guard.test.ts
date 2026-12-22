// Which tools Claude may use: two open ones, the app's own handoff tools after the user's rules, and nothing else.
import { expect, test, vi } from "vitest";
import { alwaysAsk, decideTool } from "@/lib/orchestrator/agent";

test("the guard asks about every tool it does not know, whatever that tool allows itself", async () => {
  const guard = async (tool_name: string) => JSON.stringify(await alwaysAsk({ hook_event_name: "PreToolUse", tool_name } as Parameters<typeof alwaysAsk>[0], undefined, { signal: new AbortController().signal }));
  for (const name of ["mcp__claude_ai_Gmail__send_message", "ReadMcpResourceTool", "ToolSearch", "Bash"]) expect(await guard(name)).toContain('"ask"');
  for (const name of ["WebSearch", "WebFetch", "mcp__fortlet__ask_grok"]) expect(await guard(name)).toBe("{}");
});

test("a handoff goes to its gate, and anything else is refused", async () => {
  const ctx = { signal: new AbortController().signal, toolUseID: "x" };
  const handoff = vi.fn(async () => ({ behavior: "deny" as const, message: "asked" }));
  await decideTool("mcp__fortlet__ask_grok", {}, ctx, { handoff });
  expect(handoff).toHaveBeenCalledWith("ask_grok", {}, ctx);
  expect((await decideTool("WebSearch", {}, ctx, { handoff })).behavior).toBe("allow");
  for (const name of ["Bash", "mcp__claude_ai_Gmail__send_message"]) expect((await decideTool(name, {}, ctx, { handoff })).behavior).toBe("deny");
  expect((await decideTool("mcp__fortlet__ask_grok", {}, ctx)).behavior).toBe("deny"); // titles, council seats and @claude have no handoffs
  expect(handoff).toHaveBeenCalledTimes(1);
});
