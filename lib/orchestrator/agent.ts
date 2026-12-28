import { mkdirSync, rmSync } from "node:fs";
import { basename } from "node:path";
import { query, type HookCallback, type PermissionResult, type Query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { budgetUsedUp, claudeBudgetState, turnBlockedReason } from "@/lib/budget/caps";
import { addCost, addMessage, attachDelegationsToMessage, closeAbandonedWork, CUT_OFF, getConversation, getHandoffCards, getMessages, listUnseen, setMessageModel, updateConversation, type HandoffCard } from "@/lib/db/queries";
import type { Message, Project } from "@/lib/db/schema";
import { claudeEnv } from "@/lib/claude-key";
import { forgetRecord, ownClaude, ownClaudeEnv, PAYS_BY_USE, PLAN } from "@/lib/own-claude";
import { acceptedSignIn, claudeRunsOn } from "@/lib/settings";
import { handoffMarker, withoutHandoffs } from "@/lib/handoff-marker";
import type { LiveMessage, Mark, Running } from "@/lib/live";
import { findMentions, mentionInstruction, pickedModels } from "@/lib/mentions";
import { TITLE_MODEL } from "@/lib/models";
import type { StepView } from "@/lib/undo";
import { getProject, projectChats } from "@/lib/projects";
import { TIMEOUTS } from "@/lib/providers/types";
import { claudeBlocks, type ClaudeBlock, type Upload } from "@/lib/uploads";
import { NAMES, ONLY_CLAUDE_BUILDS, whoIs } from "@/lib/who-answers";
import { answerOver, didIn, helperBegan, helperTools, HELPER_STATUS, mainChatStart, roleOf, roleWords, type Did } from "./helpers";
import { askOther } from "./other-ai";
import { REMEMBER, rememberTool } from "./remember";
import { beginBuilding, neverStarted, projectGate, projectOptions, PROJECT_STATUS, putBackNote, type ProjectRun } from "./project";
import { asData, buildSystemPrompt, changedNote, changingParts, modelChoices, teammates, type Parts } from "./prompt";
import { missedByClaude, receivedLines, savedChat } from "./saved-chat";
import { approveHandoff, closeLeftoverCards, createTeamTools, TEAM_SERVER, type TurnTools } from "./tools";
import { dataDir } from "@/lib/data-dir";
import { memoryForClaude } from "@/lib/shared-memory";

export type TurnEvent =
  | { type: "start"; running: Running } // also when Claude's safety check took words back or another model goes on: the answer as it is now
  | { type: "text"; delta: string }
  | { type: "reset" } // the answer starts over (the finished answer of ChatGPT or Gemini replaces the live words)
  | { type: "notice"; text: string } // something the user should know, shown above the message box
  | { type: "status"; text: string } // what the AI is doing while no text is arriving
  | { type: "handoff"; card: HandoffCard } // a handoff card appeared or changed
  | { type: "progress"; id: string; line: string } // a live line from a running handoff
  | { type: "files"; step: StepView } // what an answer or an undo did to the project's files
  | { type: "message"; message: Message } // the report of a helper chat, in the main chat: no answer is over because of it
  | { type: "done"; message: Message; received?: string } // received: how much of the chat this AI was given
  | { type: "title"; title: string }
  | { type: "error"; message: string; carryOn?: boolean } // carryOn: ChatGPT can take over from here
  | { type: "end" }; // all of it is over, the title included

const OPEN_TOOLS = ["WebSearch", "WebFetch"]; // the only tools Claude may use without anyone deciding
const STATUS: Record<string, string> = { WebSearch: "Searching the web…", WebFetch: "Reading a web page…", ...PROJECT_STATUS, ...HELPER_STATUS, [`mcp__${TEAM_SERVER}__${REMEMBER}`]: "Saving a note…" };
const TEAM_PREFIX = `mcp__${TEAM_SERVER}__`;

const CHAT_GONE = "chat_gone"; // Claude Code deletes its own copy of a chat after a while (30 days unless told otherwise)
const NOT_THE_KEY = "not_the_key";
const A_KEY = "a_key";
const PLAN_LIMIT = "rate_limit"; // the SDK's name for it. With an API key it means "too fast"
const NO_FENCE = "sandbox_required_unavailable"; // the SDK's name for it
const SAFETY_STOP = "safety_stop"; // Claude's safety check stopped the answer, and no other model went on with it
const STOP_GRACE_MS = 3000; // how long a stopped answer gets to report what it cost before it is cut off
const LEAST_USD = 1; // what an answer may use even when less is left: the last cents of a month would otherwise stop every answer halfway
const OUT_OF_BUDGET = "error_max_budget_usd"; // the SDK's name for it

const FRIENDLY: Record<string, string> = {
  rate_limit: "Your Anthropic API key is being used too fast right now. Wait a minute, then try again.",
  authentication_failed: "The ANTHROPIC_API_KEY in .env.local was rejected. Check it at platform.claude.com, then restart Fortlet.",
  billing_error: "Your Anthropic API credits could not pay for this. Check the balance at platform.claude.com.",
  overloaded: "Claude is overloaded right now. Try again in a minute.",
  server_error: "Claude's service had a problem. Try again in a minute.",
  invalid_request: "Claude could not accept this message. It may be too long, or have a file it cannot read. Try a shorter message or a new chat.",
  model_not_found: "This Claude model is not available to your API key. Pick another one at the top of the chat.",
  max_output_tokens: "The answer reached its maximum length and stops here. Ask Claude to carry on.",
  account_on_hold: "Your Anthropic account is on hold. Sign in at platform.claude.com to see why.",
  verification_required: "Anthropic wants you to verify your account. Sign in at platform.claude.com and follow the steps there.",
  [OUT_OF_BUDGET]: "Stopped here: this answer, with any others that were being written, used up the rest of Claude's monthly budget. Raise it in Settings to carry on.",
  error_during_execution: "Claude ran into a problem partway through. Try again.",
  [SAFETY_STOP]: "Claude's safety check stopped this answer. Sending the same message again will most likely end the same way.",
  [CHAT_GONE]: "Claude no longer has its record of this chat. Try again, or start a new chat.",
  [NO_FENCE]: "The fence around your project could not start on this Mac, so Claude did not start either. Nothing was changed.",
  [NOT_THE_KEY]: "Stopped: Claude was about to use something else than the ANTHROPIC_API_KEY in .env.local. Run npm run doctor to check the key.",
};
// The same problems when Claude runs through the user's own Claude Code.
const FRIENDLY_OWN: Record<string, string> = {
  authentication_failed: "Your Claude Code is not signed in any more, or Anthropic did not accept the sign-in. Run this in Terminal: claude auth login",
  oauth_org_not_allowed: "Your organization does not allow this Claude Code sign-in. Ask whoever manages your Claude account.",
  billing_error: "Anthropic could not bill this to the account your Claude Code is signed in to. Run claude in Terminal to see why.",
  model_not_found: "This Claude model is not available to your Claude Code. Pick another one at the top of the chat.",
  account_on_hold: "Your Claude account is on hold. Sign in at claude.ai to see why.",
  verification_required: "Anthropic wants you to verify your account. Sign in at claude.ai and follow the steps there.",
  [A_KEY]: "Stopped: an Anthropic API key was about to pay for this answer, and you chose your own Claude Code. Run npm run doctor to check it.",
};
const when = (at: number) => new Date(at).toLocaleString("en-US", { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
const planLimit = (resetsAt: number) => `Your Claude plan's limit is reached${resetsAt ? `. It starts over on ${when(resetsAt)}` : " for now"}. Fortlet does not move to an API key by itself: wait, or choose how Claude runs in Settings.`;

function friendly(code: string, words: string, own?: { resetsAt: number }): string {
  if (!code) return "";
  if (own && code === PLAN_LIMIT) return planLimit(own.resetsAt);
  return (own && FRIENDLY_OWN[code]) || FRIENDLY[code] || words || `Claude could not finish this answer (${code.replaceAll("_", " ")}). Try again.`;
}

type ProjectGate = (...call: Parameters<Gate>) => Promise<PermissionResult | undefined>;
type Gate = (toolName: string, input: Record<string, unknown>, ctx: { signal: AbortSignal; toolUseID: string }) => Promise<PermissionResult>;

// Who decides about a tool call. Anything not named here is refused.
export async function decideTool(name: string, input: Record<string, unknown>, ctx: Parameters<Gate>[2], gates: { handoff?: Gate; project?: ProjectGate } = {}): Promise<PermissionResult> {
  const inProject = await gates.project?.(name, input, ctx); // first: opening a web page is free in a chat, and not in a project
  if (inProject) return inProject;
  if (OPEN_TOOLS.includes(name)) return { behavior: "allow", updatedInput: input };
  if (gates.handoff && name.startsWith(TEAM_PREFIX)) return gates.handoff(name.slice(TEAM_PREFIX.length), input, ctx);
  return { behavior: "deny", message: `${name} is not available in Fortlet.` };
}

// Some tools can mark themselves "always allow", and the SDK then skips decideTool (checked with a stand-in).
// Answering "ask" here sends any tool this app does not know to decideTool anyway, which refuses it.
const alwaysAskExcept = (open: string[]): HookCallback => async (e) =>
  e.hook_event_name === "PreToolUse" && !open.includes(e.tool_name) && !e.tool_name.startsWith(TEAM_PREFIX) ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } } : {};
export const alwaysAsk = alwaysAskExcept(OPEN_TOOLS);
export const alwaysAskInProject = alwaysAskExcept(["WebSearch"]);

// What Claude's program has counted for a chat up to now, earlier answers included.
// shortcut: the SDK calls this request experimental. The version is pinned, and tests/fence.test.ts asks the real program, so an update that drops it is noticed there.
export const costSoFar = async (claude: Query) => (await claude.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })).session.total_cost_usd;

// Words of an answer as they arrive. `id`: the SDK's message they belong to, known a moment later. Words that are taken back become empty.
interface Piece { text: string; id?: string }

// Where the user's own Claude Code runs for a chat outside a project. One folder for all of them, because Claude Code remembers each folder it was started in.
const ownFolder = () => { const folder = dataDir("scratch", "claude-code"); mkdirSync(folder, { recursive: true }); return folder; };

// One call to Claude through the Agent SDK. Never throws: problems come back in `error`.
async function askClaude(o: {
  prompt: string | ClaudeBlock[]; // plain text, or text plus attached images and documents
  model: string; system: string; cwd: string;
  own: boolean; // through the user's own Claude Code, instead of on their API key
  onNotice?: (text: string) => void;
  abort: AbortController; resume?: string | null; chat: boolean; onText?: (piece: Piece) => void; onStatus?: (text: string) => void;
  team?: ReturnType<typeof createTeamTools>; // the handoff tools, for chat turns
  gate?: Gate; // asks the user before a handoff when one needs their OK
  building?: { project: Project; gate: ProjectGate; did?: Did[] }; // only for a chat in a project: without it Claude has no file tools at all
  forget?: boolean; // the main chat of a project never goes on from Claude's own record, so none is kept
  onSession?: (id: string) => void;
  onSafetyStop?: (model?: string) => void; // words were taken back, or this other model goes on, or both
  outOfMoney?: (total: number) => boolean; // asked after each step, with what the chat has cost so far
}) {
  let sessionId: string | undefined, code = "", sdkWords = "", resetsAt = 0, paidExtra = false;
  let costUsd: number | null = null, tokensIn: number | null = null, tokensOut: number | null = null;
  const pieces: Piece[] = [], said = () => pieces.map((p) => p.text).join("");
  const emit = (text: string) => { if (!o.abort.signal.aborted) { const piece = { text }; pieces.push(piece); o.onText?.(piece); } }; // Stop takes effect at once
  const takeBack = (ids: (string | undefined)[], model?: string) => {
    const gone = pieces.filter((p) => p.text && ids.includes(p.id));
    for (const p of gone) p.text = "";
    if (gone.length || model) o.onSafetyStop?.(model);
  };
  // The line to Claude stays open until the answer is complete. Only then can Stop ask it to stop, and only a stop
  // that was asked for reports what the answer cost so far. If that takes too long, it is cut off.
  let hangUp = () => {};
  const complete = new Promise<void>((resolve) => (hangUp = resolve));
  async function* oneMessage(): AsyncGenerator<SDKUserMessage> {
    yield { type: "user", message: { role: "user", content: o.prompt as SDKUserMessage["message"]["content"] }, parent_tool_use_id: null };
    await complete;
  }
  const cutOff = new AbortController();
  let claude: Query | undefined, grace: NodeJS.Timeout | undefined;
  const stop = () => {
    grace = setTimeout(() => cutOff.abort(), STOP_GRACE_MS);
    claude?.interrupt().catch(() => cutOff.abort());
  };
  // Runs when a step and its tools are done, before the next step is paid.
  const betweenSteps: HookCallback = async () => {
    try {
      if (!claude || !o.outOfMoney?.(await costSoFar(claude))) return {};
    } catch (e) { // this answer still has the limit it started with
      console.warn(`Fortlet could not see what an answer has cost so far: ${e instanceof Error ? e.message : String(e)}`);
      return {};
    }
    code ||= OUT_OF_BUDGET;
    return { continue: false };
  };
  if (o.abort.signal.aborted) cutOff.abort();
  else o.abort.signal.addEventListener("abort", stop, { once: true });
  try {
    mkdirSync(o.cwd, { recursive: true });
    const own = o.building && projectOptions(o.building.project, o.system);
    const mine = o.own ? await ownClaude() : undefined; // asked each time: the user can update it or sign out while Fortlet runs
    if (mine && "problem" in mine) throw new Error(mine.words);
    if (mine && mine.signIn !== PLAN && mine.signIn !== acceptedSignIn()) throw new Error(`${PAYS_BY_USE} So nothing was sent. To use your plan, run this in Terminal: claude auth login. To go on like this, press "Save settings" in Settings.`);
    if (o.abort.signal.aborted) cutOff.abort(); // stopped while it was being asked
    claude = query({
      prompt: oneMessage(),
      options: {
        model: o.model,
        cwd: own?.cwd ?? (mine ? ownFolder() : o.cwd),
        env: { ...(mine ? ownClaudeEnv() : claudeEnv(basename(o.cwd))), ...own?.env }, // both folders are named after the chat
        settingSources: [], // none of the Claude Code settings or CLAUDE.md files on this Mac, and nothing that came with a project
        skills: [], // and no skills, built-in ones included
        systemPrompt: own?.systemPrompt ?? o.system,
        sandbox: own?.sandbox,
        settings: { ...own?.settings, disableClaudeAiConnectors: true }, // none of the services connected to a Claude account
        tools: o.chat ? [...OPEN_TOOLS, ...(own?.tools ?? [])] : [], // no Bash and no file tools, except in a project
        mcpServers: o.team ? { [TEAM_SERVER]: o.team } : undefined,
        ...(mine && { strictMcpConfig: true, settingsDelivery: "initialize" as const }), // no connected services from anywhere else, and what Claude may do is not on a command line that others can read
        maxBudgetUsd: mine ? undefined : Math.max(LEAST_USD, budgetLeft()), // checked between steps, so the last step can still pass it. betweenSteps also looks at what other answers use meanwhile
        permissionMode: "default",
        hooks: { PreToolUse: [{ hooks: [own ? alwaysAskInProject : alwaysAsk], onFailure: "block" }], PostToolBatch: [{ hooks: [betweenSteps] }] },
        canUseTool: (name, input, ctx) => decideTool(name, input, ctx, { handoff: o.team && o.gate, project: o.building?.gate }),
        includePartialMessages: true,
        resume: o.resume ?? undefined,
        persistSession: o.chat && !o.forget, // chats must be resumable, one-off calls (titles) leave nothing behind
        abortController: cutOff,
        pathToClaudeCodeExecutable: mine ? mine.program : process.env.FORTLET_PRETEND_CLAUDE || undefined, // the browser tests put a stand-in here
      },
    });
    for await (const m of claude) {
      if (m.type === "system" && m.subtype === "init") {
        // Only the user's own key may pay. This is the first thing Claude reports, so anything else is stopped as early as possible.
        if (!o.own && m.apiKeySource !== "ANTHROPIC_API_KEY") { code = NOT_THE_KEY; break; }
        if (o.own && m.apiKeySource === "ANTHROPIC_API_KEY") { code = A_KEY; break; }
        sessionId = m.session_id;
        o.onSession?.(sessionId);
      }
      if (o.own && m.type === "rate_limit_event") {
        const { status, resetsAt: at = 0, isUsingOverage } = m.rate_limit_info;
        if (status === "rejected") resetsAt = at < 1e12 ? at * 1000 : at; // seconds or milliseconds, depending on the version
        else if (isUsingOverage && !paidExtra) { paidExtra = true; o.onNotice?.("Your Claude plan's limit is reached, so this answer runs on the paid extra usage that is switched on in your Claude account."); }
      }
      if (m.type === "stream_event" && m.parent_tool_use_id === null) {
        const e = m.event;
        if (e.type === "message_start" && said() && !said().endsWith("\n\n")) emit("\n\n"); // a new step after a web search or handoff
        if (e.type === "content_block_delta" && e.delta.type === "text_delta") emit(e.delta.text);
        if (e.type === "content_block_start" && e.content_block.type === "tool_use") o.onStatus?.(STATUS[e.content_block.name] ?? (e.content_block.name.startsWith(TEAM_PREFIX) ? "Handing work to the team…" : "Working…"));
        if (e.type === "message_delta" && e.delta.stop_reason === "refusal") takeBack([undefined]); // stopped in the middle of a sentence: the SDK keeps no message of that
      }
      if (o.building?.did && m.type === "user" && Array.isArray(m.message.content)) for (const b of m.message.content) {
        const did = b.type === "tool_result" && o.building.did.find((d) => d.id === b.tool_use_id);
        if (did && b.type === "tool_result") did.ended = b.is_error ? "failed" : "ok";
      }
      if (o.building && m.type === "user" && Array.isArray(m.message.content) && !o.abort.signal.aborted && m.message.content.some((b) => b.type === "tool_result")) o.onStatus?.("Thinking…"); // a step is done
      // Claude's safety check stopped one model and another one goes on. The SDK names what it takes back here, in the first new message, or in both.
      // The next message starts on the picked model again, because each one names its model (checked on 2026-12-22 with SDK 0.3.354).
      if (m.type === "system" && m.subtype === "model_refusal_fallback" && m.scope !== "local") takeBack(m.retracted_message_uuids ?? [], m.fallback_model);
      if (m.type === "system" && m.subtype === "model_refusal_no_fallback") code = SAFETY_STOP;
      if (m.type === "assistant" && m.parent_tool_use_id === null) {
        if (m.supersedes) takeBack(m.supersedes);
        for (const p of pieces) p.id ??= m.uuid;
      }
      if (m.type === "assistant" && m.error && code !== SAFETY_STOP) code = m.error; // after a safety stop this only says "invalid_request"
      if (m.type === "result") {
        if (!o.own) costUsd = m.total_cost_usd; // on a plan this is a sum that nobody pays
        tokensIn = m.usage.input_tokens + m.usage.cache_read_input_tokens + m.usage.cache_creation_input_tokens;
        tokensOut = m.usage.output_tokens;
        hangUp();
        if (m.subtype !== "success") code ||= m.errors.some((e) => e.includes("No conversation found")) ? CHAT_GONE : m.startup_failure_reason === NO_FENCE ? NO_FENCE : m.subtype;
        else if (m.is_error && !said()) { code ||= "error"; sdkWords = m.result; } // the "answer" is then the SDK's own error line, not Claude's words
        else if (!said() && !code) emit(m.result);
      }
    }
  } catch (e) {
    if (!code) { code = "error"; sdkWords = e instanceof Error ? e.message : String(e); }
  } finally {
    hangUp();
    clearTimeout(grace);
    o.abort.signal.removeEventListener("abort", stop);
  }
  if (o.abort.signal.aborted) code = ""; // the user stopped it: whatever it complained about on the way out is not a problem
  return { text: said(), sessionId, code, error: friendly(code, sdkWords, o.own ? { resetsAt } : undefined), costUsd, tokensIn, tokensOut };
}

// Turns run on the server, independent of the browser. Pages only watch.
interface Turn {
  question: string; // the id of the message it answers
  model: string; // who is writing it: another Claude model than was picked when the safety check stopped that one
  status: string; text: string; notices: string[]; abort: AbortController; handoffIds: string[];
  asking: Set<string>; // cards that wait for the user's OK
  cost: () => number; // of Claude's part so far, which is saved with the answer only at the end
  own: boolean; // Claude runs through the user's own Claude Code for the whole of this answer, also when the choice in Settings changes meanwhile
}
interface Problem { message: string; carryOn?: boolean }
const g = globalThis as { __fortletTurns?: Map<string, Turn>; __fortletErrors?: Map<string, Problem>; __fortletWatchers?: Set<(m: LiveMessage) => void> };
const turns = (g.__fortletTurns ??= new Map<string, Turn>());
const errors = (g.__fortletErrors ??= new Map<string, Problem>());
const watchers = (g.__fortletWatchers ??= new Set<(m: LiveMessage) => void>());
const tell = (m: LiveMessage) => { for (const watcher of [...watchers]) watcher(m); };

export const isActive = (conversationId: string) => turns.has(conversationId);
// Why the last answer in a chat failed, until the next message there. A page that was still loading can ask.
export const lastError = (conversationId: string) => errors.get(conversationId);
export const stopTurn = (conversationId: string) => turns.get(conversationId)?.abort.abort();

const runningNow = (conversationId: string, turn: Turn): Running =>
  ({ conversationId, question: turn.question, model: turn.model, status: turn.status, text: turn.text, notices: turn.notices, cards: getHandoffCards(conversationId).filter((c) => turn.handoffIds.includes(c.id)) });
const markOfTurn = (turn: Turn): Mark => (turn.asking.size ? "approval" : "working");

// Everything that happens in every chat from here on, after one snapshot of how things are now.
export function watch(watcher: (m: LiveMessage) => void): () => void {
  const marks: Record<string, Mark> = Object.fromEntries(listUnseen().map((c) => [c.id, c.unseen]));
  for (const [id, turn] of turns) if (getConversation(id)) marks[id] = markOfTurn(turn);
  watcher({ type: "snapshot", marks, running: [...turns].map(([id, turn]) => runningNow(id, turn)) });
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

// Tells every page how a chat is doing now.
export function announceMark(conversationId: string) {
  const turn = turns.get(conversationId), conversation = getConversation(conversationId); // a deleted chat can still be winding down
  tell({ type: "mark", conversationId, mark: !conversation ? null : turn ? markOfTurn(turn) : conversation.unseen });
}

// Something in a chat that is not part of an answer there, such as the card of a helper chat that goes on after it.
export const announce = (conversationId: string, event: TurnEvent) => tell({ type: "event", conversationId, question: turns.get(conversationId)?.question ?? "", event });

// An undo changed files: every page that shows this chat says so.
export const announceStep = (step: StepView, conversationId: string) => tell({ type: "event", conversationId, question: step.messageId, event: { type: "files", step } });

// An answer failed before its first word and Fortlet has been restarted since. Whether the restart was the reason is not known any more.
export function explainLostAnswer(conversationId: string) {
  const c = getConversation(conversationId);
  if (c?.unseen !== "failed" || c.draftMd || turns.has(conversationId) || errors.has(conversationId) || getMessages(conversationId).at(-1)?.role !== "user") return;
  errors.set(conversationId, { message: "This answer stopped before its first word. Fortlet was restarted since then, so the reason is no longer known. Send your message again." });
}

// The chat is on screen, so how its last answer ended is no longer news.
export function markSeen(conversationId: string) {
  if (turns.has(conversationId) || !getConversation(conversationId)?.unseen) return;
  explainLostAnswer(conversationId); // the page may ask for the reason only after this
  updateConversation(conversationId, { unseen: null });
  announceMark(conversationId);
}

// The answers that Claude is writing right now all draw on what is left of the monthly budget.
const costsNow = () => [...turns.values()].filter((t) => whoIs(t.model) === "claude" && !t.own).map((t) => t.cost());
const beingSpent = () => costsNow().reduce((a, b) => a + b, 0);
function budgetLeft() {
  const { budget, spent } = claudeBudgetState(beingSpent());
  return budget - spent;
}
export const newAnswerProblem = () => turnBlockedReason(costsNow());

// `model`: who answers this one message. `carryOn`: another AI answers a message that is already in the chat, after Claude could not finish.
// `here`: the brief of a job that the main chat of a project does itself after all.
export function startTurn(conversationId: string, userText: string, uploads: Upload[] = [], questionId: string = crypto.randomUUID(), o: { model?: string; carryOn?: boolean; here?: string } = {}) {
  const conversation = getConversation(conversationId);
  if (!conversation || turns.has(conversationId)) throw new Error("Conversation is missing or already answering.");
  // Nothing from here to the moment this answer is registered waits for anything, so two chats can never both take the last of the budget.
  const model = o.model ?? conversation.model, who = whoIs(model), claude = who === "claude";
  if (!claude && conversation.projectId) throw new Error(ONLY_CLAUDE_BUILDS);
  const overBudget = claude ? newAnswerProblem() : null; // the budget is Claude's
  if (overBudget) throw new Error(overBudget);
  closeAbandonedWork(conversationId); // the app was closed mid-answer and this page was never reloaded: keep that answer first
  const saved = getMessages(conversationId), at = o.carryOn ? saved.findIndex((m) => m.id === questionId) : saved.length;
  const earlier = saved.slice(0, at), begun = saved.slice(at + 1); // begun: what Claude wrote before it had to stop
  const own = claude && claudeRunsOn() === "own";
  const turn: Turn = { own, question: questionId, model, status: "", text: "", notices: [], abort: new AbortController(), handoffIds: [], asking: new Set(), cost: () => answerCost + councilCost };
  const emit = (event: TurnEvent) => {
    if (event.type === "status") turn.status = event.text;
    else if (event.type === "text") turn.status = "";
    tell({ type: "event", conversationId, question: questionId, event });
  };
  const release = () => {
    if (turns.get(conversationId) !== turn) return;
    turns.delete(conversationId);
    announceMark(conversationId);
  };
  const fail = (message: string, carryOn?: boolean) => { errors.set(conversationId, { message, carryOn }); emit({ type: "error", message, carryOn }); };
  const status = (text: string) => emit({ type: "status", text });
  const notice = (text: string) => { turn.notices.push(text); emit({ type: "notice", text }); };
  const cwd = dataDir("scratch", conversationId);
  const role = roleOf(conversation), lookOnly = role === "main" && !o.here && projectChats(conversation.projectId!).some(isActive);
  const show = () => emit({ type: "start", running: runningNow(conversationId, turn) });
  let pieces: Piece[] = []; // turn.text, with the markers of the handoff cards as pieces of their own: a handoff that ran is never taken back
  const write = (piece: Piece) => { pieces.push(piece); turn.text += piece.text; emit({ type: "text", delta: piece.text }); };

  // What Claude reads: what is different from its instructions by now, what it may have missed, any @mention turned into a plain instruction, the user's words, then the attached files.
  const mentions = findMentions(userText);
  const team = teammates();
  const { pins } = pickedModels(userText, modelChoices()); // names that are not on the list were refused before this
  const attached = claude && uploads.length ? claudeBlocks(uploads, team.ready.includes("open")) : [];
  const last = earlier.at(-1)?.contentMd ?? "", missing = conversation.projectId ? neverStarted(conversationId, earlier) : missedByClaude(earlier);
  const why = conversation.projectId ? "These messages of the user's never reached you: they pressed Stop, or you could not start. Nothing was done about them, and if the new message wants something else instead, follow the new message" : "Other AIs answered in this chat since your last answer. Here is what you missed";
  const unfinished = missing.length ? savedChat(missing, "claude", why).text : last.endsWith(CUT_OFF) ? `Your last answer was cut off when the app closed, and you have no record of it. The user can see this much of it: ${asData(withoutHandoffs(last))}\n\nTheir new message:` : "";
  const promptFor = (session: string | null, now: Parts): string | ClaudeBlock[] => {
    const missed = role === "main" ? mainChatStart(conversation, earlier, { lookOnly, here: o.here }) : session ? unfinished : savedChat(earlier, "claude").text;
    // The memory is read once, when Claude starts on a chat. Its own record has it from then on.
    const words = [session && changedNote(told, now), !session && memoryForClaude(conversation.projectId ? getProject(conversation.projectId) : null), missed, conversation.projectId && putBackNote(conversationId, questionId), mentionInstruction(mentions, team.ready, team.missing, pins), userText || "(See the attached files.)"].filter(Boolean).join("\n\n");
    return attached.length ? [{ type: "text", text: words }, ...attached] : words;
  };
  const claudeAlone = mentions.has("claude") && mentions.size === 1 && role !== "helper"; // a helper needs its report tool, and the brief quotes the user. Otherwise @claude: no handoff tools this turn

  // Handoffs stop on Stop, and any stragglers stop when the turn is over.
  const handoffStop = new AbortController();
  turn.abort.signal.addEventListener("abort", () => handoffStop.abort(), { once: true });
  const pending = new Set<Promise<unknown>>();
  let answerCost = 0, councilCost = 0;
  // The answer is saved while it is being written, so closing the app keeps what was there.
  let draft = "";
  const saveDraft = () => { if (turn.text !== draft) updateConversation(conversationId, { draftMd: (draft = turn.text) }); };
  const forTools: TurnTools = {
    conversationId, inProject: !!conversation.projectId, pins, signal: handoffStop.signal, handoffIds: turn.handoffIds, pending, approved: new Map(),
    mark: (id) => {
      if (turn.abort.signal.aborted) return;
      write({ text: `\n\n${handoffMarker(id)}\n\n` });
      saveDraft();
    },
    push: (card) => {
      emit({ type: "handoff", card });
      const before = markOfTurn(turn);
      if (card.status === "needs_approval") turn.asking.add(card.id);
      else turn.asking.delete(card.id);
      if (markOfTurn(turn) !== before) announceMark(conversationId);
    },
    progress: (id, line) => emit({ type: "progress", id, line }),
    // Claude's own seat in a council: a separate, independent Sonnet call.
    secondOpinion: (question, signal) => {
      const seat = (async () => {
        const abort = new AbortController();
        const stop = () => abort.abort();
        signal.addEventListener("abort", stop, { once: true });
        const timer = setTimeout(stop, TIMEOUTS.text);
        const r = await askClaude({
          prompt: question, model: "claude-sonnet-5-6", own, cwd, abort, chat: false,
          system: "You are one member of a panel of AIs that each answer the same question independently. Give your own best answer, direct and complete. Never use em dashes.",
        });
        clearTimeout(timer);
        councilCost += r.costUsd ?? 0;
        return { text: r.text, error: r.error, costUsd: r.costUsd, path: own ? "plan" as const : "api" as const };
      })();
      pending.add(seat); // its card closes at once on Stop, but what it cost comes a moment later
      return seat;
    },
  };
  const building: ProjectRun | undefined = conversation.projectId ? { projectId: conversation.projectId, t: forTools, sites: new Map(), status, lookOnly } : undefined;
  let copies: Awaited<ReturnType<typeof beginBuilding>> | undefined, reached = false;
  if (role) forTools.own = helperTools(forTools, conversation, role, !!o.here);
  const memory = claude ? rememberTool(forTools, conversation, role === "helper" || o.here ? "" : userText) : undefined; // a brief is Claude's words, not the user's
  if (memory) { forTools.own = [...(forTools.own ?? []), memory.tool]; forTools.gates = { [REMEMBER]: memory.gate }; }
  const teamTools = claudeAlone ? memory && createTeamTools(forTools, [memory.tool]) : createTeamTools(forTools);
  let sessionId = role === "main" ? null : conversation.sdkSessionId;
  let told: Parts = JSON.parse(conversation.toldJson ?? "{}");
  let carried = sessionId ? conversation.sessionCostUsd ?? 0 : 0; // a continued chat reports its cost so far, earlier answers included
  const newPart = (total: number) => total - (total >= carried ? carried : 0);
  const attempt = async () => {
    if (!claude) return askOther({ model, conversationId, questionId, earlier, begun, text: userText, uploads, signal: turn.abort.signal, onText: (text) => write({ text }), onStatus: status, onReset: () => { turn.text = ""; emit({ type: "reset" }); } });
    const now = changingParts();
    const r = await askClaude({
      prompt: promptFor(sessionId, now), model, system: [buildSystemPrompt(now), roleWords(role)].filter(Boolean).join("\n\n"), own, cwd, onNotice: notice, forget: role === "main",
      abort: turn.abort, resume: sessionId, chat: true, team: teamTools,
      building: building && copies && "project" in copies ? { project: copies.project, did: building.did, gate: (toolName, input, ctx) => projectGate(building, toolName, input, ctx) } : undefined,
      // From here on Claude's record has the message with its note, also when the user stops it or the service refuses it (seen with SDK 0.3.354).
      onSession: (id) => { reached = true; updateConversation(conversationId, { sdkSessionId: (sessionId = id), sessionCostUsd: carried, toldJson: JSON.stringify((told = now)) }); },
      gate: (toolName, input, ctx) => approveHandoff(forTools, toolName, input, ctx),
      onText: write, onStatus: status,
      outOfMoney: (total) => (answerCost = newPart(total)) >= LEAST_USD && budgetLeft() <= 0,
      onSafetyStop: (other) => {
        turn.model = other ?? turn.model;
        turn.text = pieces.map((p) => p.text).join("");
        turn.status = "";
        show();
      },
    });
    if (!r.costUsd) return r; // nothing reported, or a crash that reports zero: the running total stands
    answerCost = newPart(r.costUsd);
    carried = r.costUsd;
    return { ...r, costUsd: answerCost };
  };

  if (o.carryOn) setMessageModel(questionId, model);
  else addMessage({
    id: questionId, conversationId, role: "user", contentMd: userText, model,
    attachmentsJson: uploads.length ? JSON.stringify(uploads.map(({ id, name, mime }) => ({ id, name, mime }))) : null,
  });
  errors.delete(conversationId);
  updateConversation(conversationId, { unseen: "failed" }); // until it ends in another way, so a crash counts as failed
  turns.set(conversationId, turn); // last, so that nothing above can fail and leave the chat marked as answering
  show();
  announceMark(conversationId);
  helperBegan(conversationId);
  if (building) building.did = didIn(conversationId);
  const drafts = setInterval(saveDraft, 1000);

  void (async () => {
    try {
      // In a project: first wait in line and save a copy. When that fails, Claude does not start.
      copies = building && await beginBuilding(building, { conversationId, messageId: questionId, signal: turn.abort.signal });
      // While it waited, other answers may have used up the budget. An empty reason: the user pressed Stop.
      const reason = copies && ("error" in copies ? copies.error : own ? null : budgetUsedUp(beingSpent()));
      let r: Awaited<ReturnType<typeof attempt>> = reason != null
        ? { text: "", sessionId: undefined, code: "", error: reason, costUsd: null, tokensIn: null, tokensOut: null }
        : await attempt();

      // Claude's own record of this chat is gone: start a new one from the text saved here.
      if (r.code === CHAT_GONE && sessionId && !turn.abort.signal.aborted) {
        await forgetRecord(sessionId); // it can still be in the folder of the other way to run Claude
        sessionId = null;
        carried = 0;
        const { left } = savedChat(earlier, "claude");
        notice(`Claude's own record of this chat is gone, or was made before you changed how Claude runs, so it is carrying on from the saved text${left ? `, without ${left} of the older messages because they did not all fit` : ""}. If it needs a file you attached earlier, attach it again.`);
        r = await attempt();
      }

      handoffStop.abort();
      await Promise.allSettled([...pending]); // every card has its final state before the answer is saved
      closeLeftoverCards(forTools);
      if (copies && "finish" in copies) {
        const { step, problem } = await copies.finish(reached); // also after a stop or a failure
        if (step) emit({ type: "files", step });
        if (problem) notice(problem);
      }
      clearInterval(drafts); // before the answer is saved, or a late draft would bring it back a second time
      if (!getConversation(conversationId)) return; // deleted while it was answering
      const content = turn.text.trim(); // the AI's words plus the markers that place the handoff cards
      let answer: Message | undefined;
      if (content) {
        const message = (answer = addMessage({ conversationId, role: "assistant", contentMd: content, model: turn.model, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd }));
        attachDelegationsToMessage(turn.handoffIds, message.id);
        if (councilCost) addCost(message.id, councilCost);
        emit({ type: "done", message, received: receivedLines(getMessages(conversationId))[message.id] });
      } else if (r.costUsd || councilCost) addCost(questionId, (r.costUsd ?? 0) + councilCost); // stopped or failed before the first word, but not free
      const stopped = turn.abort.signal.aborted;
      const problem = r.error || (!content && !stopped ? `${NAMES[who]} returned an empty answer. Try again.` : "");
      // After the answer: if saving that fails, the draft is still there.
      updateConversation(conversationId, { sdkSessionId: sessionId, sessionCostUsd: carried, draftMd: null, unseen: problem ? "failed" : stopped ? null : "finished" });
      // The key has no credit left, this month's budget is used up, or the plan's limit is reached: ChatGPT can take over, on a plan of its own.
      const out = r.code === "billing_error" || r.code === OUT_OF_BUDGET || (own && r.code === PLAN_LIMIT);
      if (problem) fail(problem, (out && !conversation.projectId && !!modelChoices().chatgpt) || undefined);

      release(); // the answer is saved: the next message may start while the title is still being written
      if (copies && "finish" in copies) copies.leave();
      const untitled = () => getConversation(conversationId)?.title === "New chat"; // asked twice: the user may rename the chat while its title is being written
      if (content && !r.error && untitled()) { // after an error the next answer brings the title
        const about = userText || uploads.map((u) => u.name).join(", ");
        let title = about.trim().split(/\s+/).slice(0, 8).join(" "); // only Claude writes titles, and it may be out of money
        if (claude) {
          const t = await askClaude({
            prompt: `Write a title of 3 to 6 words for a conversation that starts like this. No quotes, no ending punctuation.\n\nUser: ${about.slice(0, 1000)}\n\nAssistant: ${withoutHandoffs(content).slice(0, 1000)}`,
            model: TITLE_MODEL, system: "You write short conversation titles. Reply with the title only.", own, cwd,
            abort: new AbortController(), chat: false,
          });
          title = t.text.trim().replace(/^["']+|["'.]+$/g, "");
          if (answer && t.costUsd) addCost(answer.id, t.costUsd); // the title call is part of what this answer cost
        }
        title = title.slice(0, 80);
        if (title && untitled()) { updateConversation(conversationId, { title }); emit({ type: "title", title }); }
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      clearInterval(drafts);
      if (copies && "finish" in copies) { await copies.finish(reached); copies.leave(); } // it did both already, unless something above failed
      release();
      emit({ type: "end" });
      answerOver(conversation, questionId, turn.abort.signal.aborted);
      // Deleted during the answer or its title: Claude's program may have written on after that.
      if (!getConversation(conversationId)) {
        rmSync(dataDir("claude", conversationId), { recursive: true, force: true, maxRetries: 5 });
        await forgetRecord(sessionId);
      }
    }
  })();
}
