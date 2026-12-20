import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDelegation, createConversation } from "@/lib/db/queries";
import { createTeamTools, type TurnTools } from "@/lib/orchestrator/tools";
import type { DelegateRequest } from "@/lib/providers/types";

// Picks how the stand-in CLIs behave from here on (see tests/fake-clis for the choices).
export const play = (scenario: string) => writeFileSync(join(process.env.FORTLET_TEST_CLIS!, "scenario"), scenario);

// A handoff request the way the app builds one: a saved chat, a saved card, a time limit.
export function request(provider: string, mode: string, extra: Partial<DelegateRequest> = {}): DelegateRequest & { progress: string[] } {
  const conversationId = createConversation("claude-haiku-5-5").id;
  const taskId = crypto.randomUUID();
  addDelegation({ id: taskId, conversationId, provider, mode, brief: "Test brief" });
  const progress: string[] = [];
  return { taskId, conversationId, brief: "Test brief", mode, timeoutMs: 20_000, signal: new AbortController().signal, onProgress: (line) => progress.push(line), progress, ...extra };
}

export const until = async (ready: () => boolean) => { while (!ready()) await new Promise((r) => setTimeout(r, 5)); };

// One turn of Claude's, with its team tools ready to be called the way Claude calls them.
export function turn() {
  const conversationId = createConversation("claude-haiku-5-5").id;
  const t: TurnTools = {
    conversationId, signal: new AbortController().signal, handoffIds: [], pending: new Set(), approved: new Map(),
    mark: () => {}, push: () => {}, progress: () => {}, secondOpinion: async () => ({ text: "Claude's own view", error: "", costUsd: null }),
  };
  const tools = (createTeamTools(t).instance as unknown as { _registeredTools: Record<string, { description: string; handler: (a: object, extra: object) => Promise<{ content: { text: string }[] }> }> })._registeredTools;
  return { t, tools, call: async (name: string, args: object) => JSON.parse((await tools[name].handler(args, {})).content[0].text) };
}
