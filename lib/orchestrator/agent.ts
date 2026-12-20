import { mkdirSync, rmSync } from "node:fs";
import { basename } from "node:path";
import { query, type HookCallback, type PermissionResult, type Query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeBudgetState, turnBlockedReason } from "@/lib/budget/caps";
import { addCost, addMessage, attachDelegationsToMessage, closeAbandonedWork, CUT_OFF, getConversation, getHandoffCards, getMessages, listUnseen, updateConversation, type HandoffCard } from "@/lib/db/queries";
import type { Message } from "@/lib/db/schema";
import { claudeEnv } from "@/lib/claude-key";
import { handoffMarker, withoutHandoffs } from "@/lib/handoff-marker";
import type { LiveMessage, Mark, Running } from "@/lib/live";
import { findMentions, mentionInstruction } from "@/lib/mentions";
import { TITLE_MODEL } from "@/lib/models";
import { TIMEOUTS } from "@/lib/providers/types";
import { claudeBlocks, type ClaudeBlock, type Upload } from "@/lib/uploads";
import { asData, buildSystemPrompt, savedChat, teammates } from "./prompt";
import { approveHandoff, closeLeftoverCards, createTeamTools, TEAM_SERVER, type TurnTools } from "./tools";
import { dataDir } from "@/lib/data-dir";

export type TurnEvent =
  | { type: "start"; running: Running }
  | { type: "text"; delta: string }
  | { type: "notice"; text: string } // something the user should know, shown above the message box
  | { type: "status"; text: string } // what Claude is doing while no text is arriving
  | { type: "handoff"; card: HandoffCard } // a handoff card appeared or changed
  | { type: "progress"; id: string; line: string } // a live line from a running handoff
  | { type: "done"; message: Message }
  | { type: "title"; title: string }
  | { type: "error"; message: string }
  | { type: "end" }; // all of it is over, the title included

const OPEN_TOOLS = ["WebSearch", "WebFetch"]; // the only tools Claude may use without anyone deciding
const STATUS: Record<string, string> = { WebSearch: "Searching the web…", WebFetch: "Reading a web page…" };
const TEAM_PREFIX = `mcp__${TEAM_SERVER}__`;

const CHAT_GONE = "chat_gone"; // Claude Code deletes its own copy of a chat after a while (30 days unless told otherwise)
const NOT_THE_KEY = "not_the_key";
const STOP_GRACE_MS = 3000; // how long a stopped answer gets to report what it cost before it is cut off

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
  error_max_budget_usd: "Stopped here: this answer used up the rest of Claude's monthly budget. Raise it in Settings to carry on.",
  error_during_execution: "Claude ran into a problem partway through. Try again.",
  [CHAT_GONE]: "Claude no longer has its record of this chat. Try again, or start a new chat.",
  [NOT_THE_KEY]: "Stopped: Claude was about to use something else than the ANTHROPIC_API_KEY in .env.local. Run npm run doctor to check the key.",
};
function friendly(code: string, words: string): string {
  if (!code) return "";
  return FRIENDLY[code] || words || `Claude could not finish this answer (${code.replaceAll("_", " ")}). Try again.`;
}

type Gate = (toolName: string, input: Record<string, unknown>, ctx: { signal: AbortSignal; toolUseID: string }) => Promise<PermissionResult>;

// Who decides about a tool call. Anything not named here is refused.
export async function decideTool(name: string, input: Record<string, unknown>, ctx: Parameters<Gate>[2], handoff?: Gate): Promise<PermissionResult> {
  if (OPEN_TOOLS.includes(name)) return { behavior: "allow", updatedInput: input };
  if (handoff && name.startsWith(TEAM_PREFIX)) return handoff(name.slice(TEAM_PREFIX.length), input, ctx);
  return { behavior: "deny", message: `${name} is not available in Fortlet.` };
}

// Some tools can mark themselves "always allow", and the SDK then skips decideTool (checked with a stand-in).
// Answering "ask" here sends any tool this app does not know to decideTool anyway, which refuses it.
export const alwaysAsk: HookCallback = async (e) =>
  e.hook_event_name === "PreToolUse" && !OPEN_TOOLS.includes(e.tool_name) && !e.tool_name.startsWith(TEAM_PREFIX) ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } } : {};

// One call to Claude through the Agent SDK. Never throws: problems come back in `error`.
async function askClaude(o: {
  prompt: string | ClaudeBlock[]; // plain text, or text plus attached images and documents
  model: string; system: string; cwd: string;
  abort: AbortController; resume?: string | null; chat: boolean; onText?: (delta: string) => void; onStatus?: (text: string) => void;
  team?: ReturnType<typeof createTeamTools>; // the handoff tools, for chat turns
  gate?: Gate; // asks the user before a handoff when one needs their OK
  onSession?: (id: string) => void;
}) {
  let text = "", sessionId: string | undefined, code = "", sdkWords = "";
  let costUsd: number | null = null, tokensIn: number | null = null, tokensOut: number | null = null;
  const emit = (d: string) => { if (!o.abort.signal.aborted) { text += d; o.onText?.(d); } }; // Stop takes effect at once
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
  const { budget, spent } = claudeBudgetState();
  if (o.abort.signal.aborted) cutOff.abort();
  else o.abort.signal.addEventListener("abort", stop, { once: true });
  try {
    mkdirSync(o.cwd, { recursive: true });
    claude = query({
      prompt: oneMessage(),
      options: {
        model: o.model,
        cwd: o.cwd,
        env: claudeEnv(basename(o.cwd)), // both folders are named after the chat
        settingSources: [], // none of the Claude Code settings or CLAUDE.md files on this Mac
        skills: [], // and no skills, built-in ones included
        systemPrompt: o.system,
        settings: { disableClaudeAiConnectors: true }, // none of the services connected to a Claude account
        tools: o.chat ? OPEN_TOOLS : [], // no Bash, no file tools
        mcpServers: o.team ? { [TEAM_SERVER]: o.team } : undefined,
        maxBudgetUsd: Math.max(1, budget - spent), // checked between steps, so the last step can still pass it. Never under a dollar: that could stop every answer halfway.
        permissionMode: "default",
        hooks: { PreToolUse: [{ hooks: [alwaysAsk], onFailure: "block" }] },
        canUseTool: (name, input, ctx) => decideTool(name, input, ctx, o.team && o.gate),
        includePartialMessages: true,
        resume: o.resume ?? undefined,
        persistSession: o.chat, // chats must be resumable, one-off calls (titles) leave nothing behind
        abortController: cutOff,
        pathToClaudeCodeExecutable: process.env.FORTLET_PRETEND_CLAUDE || undefined, // the browser tests put a stand-in here
      },
    });
    for await (const m of claude) {
      if (m.type === "system" && m.subtype === "init") {
        // Only the user's own key may pay. This is the first thing Claude reports, so anything else is stopped as early as possible.
        if (m.apiKeySource !== "ANTHROPIC_API_KEY") { code = NOT_THE_KEY; break; }
        sessionId = m.session_id;
        o.onSession?.(sessionId);
      }
      if (m.type === "stream_event" && m.parent_tool_use_id === null) {
        const e = m.event;
        if (e.type === "message_start" && text && !text.endsWith("\n\n")) emit("\n\n"); // a new step after a web search or handoff
        if (e.type === "content_block_delta" && e.delta.type === "text_delta") emit(e.delta.text);
        if (e.type === "content_block_start" && e.content_block.type === "tool_use") o.onStatus?.(STATUS[e.content_block.name] ?? (e.content_block.name.startsWith(TEAM_PREFIX) ? "Handing work to the team…" : "Working…"));
      }
      if (m.type === "assistant" && m.error) code = m.error;
      if (m.type === "result") {
        costUsd = m.total_cost_usd;
        tokensIn = m.usage.input_tokens + m.usage.cache_read_input_tokens + m.usage.cache_creation_input_tokens;
        tokensOut = m.usage.output_tokens;
        hangUp();
        if (m.subtype !== "success") code ||= m.errors.some((e) => e.includes("No conversation found")) ? CHAT_GONE : m.subtype;
        else if (m.is_error && !text) { code ||= "error"; sdkWords = m.result; } // the "answer" is then the SDK's own error line, not Claude's words
        else if (!text && !code) emit(m.result);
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
  return { text, sessionId, code, error: friendly(code, sdkWords), costUsd, tokensIn, tokensOut };
}

// Turns run on the server, independent of the browser. Pages only watch.
interface Turn {
  question: string; // the id of the message it answers
  text: string; notices: string[]; abort: AbortController; handoffIds: string[];
  asking: Set<string>; // cards that wait for the user's OK
}
const g = globalThis as { __fortletTurns?: Map<string, Turn>; __fortletErrors?: Map<string, string>; __fortletWatchers?: Set<(m: LiveMessage) => void> };
const turns = (g.__fortletTurns ??= new Map<string, Turn>());
const errors = (g.__fortletErrors ??= new Map<string, string>());
const watchers = (g.__fortletWatchers ??= new Set<(m: LiveMessage) => void>());
const tell = (m: LiveMessage) => { for (const watcher of [...watchers]) watcher(m); };

export const isActive = (conversationId: string) => turns.has(conversationId);
// Why the last answer in a chat failed, until the next message there. A page that was still loading can ask.
export const lastError = (conversationId: string) => errors.get(conversationId);
export const stopTurn = (conversationId: string) => turns.get(conversationId)?.abort.abort();

const runningNow = (conversationId: string, turn: Turn): Running =>
  ({ conversationId, question: turn.question, text: turn.text, notices: turn.notices, cards: getHandoffCards(conversationId).filter((c) => turn.handoffIds.includes(c.id)) });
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

// An answer failed before its first word and Fortlet has been restarted since. Whether the restart was the reason is not known any more.
export function explainLostAnswer(conversationId: string) {
  const c = getConversation(conversationId);
  if (c?.unseen !== "failed" || c.draftMd || turns.has(conversationId) || errors.has(conversationId) || getMessages(conversationId).at(-1)?.role !== "user") return;
  errors.set(conversationId, "This answer stopped before its first word. Fortlet was restarted since then, so the reason is no longer known. Send your message again.");
}

// The chat is on screen, so how its last answer ended is no longer news.
export function markSeen(conversationId: string) {
  if (turns.has(conversationId) || !getConversation(conversationId)?.unseen) return;
  explainLostAnswer(conversationId); // the page may ask for the reason only after this
  updateConversation(conversationId, { unseen: null });
  announceMark(conversationId);
}

// What the answers being written right now cost is only known at the end, so the budget sets something aside for each.
export const newAnswerProblem = () => turnBlockedReason(turns.size);

export function startTurn(conversationId: string, userText: string, uploads: Upload[] = [], questionId: string = crypto.randomUUID()) {
  const conversation = getConversation(conversationId);
  if (!conversation || turns.has(conversationId)) throw new Error("Conversation is missing or already answering.");
  // Nothing from here to the moment this answer is registered waits for anything, so two chats can never both take the last of the budget.
  const overBudget = newAnswerProblem();
  if (overBudget) throw new Error(overBudget);
  closeAbandonedWork(conversationId); // the app was closed mid-answer and this page was never reloaded: keep that answer first
  const earlier = getMessages(conversationId);
  const turn: Turn = { question: questionId, text: "", notices: [], abort: new AbortController(), handoffIds: [], asking: new Set() };
  const emit = (event: TurnEvent) => tell({ type: "event", conversationId, question: questionId, event });
  const release = () => {
    if (turns.get(conversationId) !== turn) return;
    turns.delete(conversationId);
    announceMark(conversationId);
  };
  const fail = (message: string) => { errors.set(conversationId, message); emit({ type: "error", message }); };
  const notice = (text: string) => { turn.notices.push(text); emit({ type: "notice", text }); };
  const cwd = dataDir("scratch", conversationId);

  // What Claude reads: what it may have missed, any @mention turned into a plain instruction, the user's words, then the attached files.
  const mentions = findMentions(userText);
  const team = teammates();
  const attached = uploads.length ? claudeBlocks(uploads, team.ready.includes("open")) : [];
  const last = earlier.at(-1)?.contentMd ?? "";
  const unfinished = last.endsWith(CUT_OFF) ? `Your last answer was cut off when the app closed, and you have no record of it. The user can see this much of it: ${asData(withoutHandoffs(last))}\n\nTheir new message:` : "";
  const promptFor = (session: string | null): string | ClaudeBlock[] => {
    const missed = session ? unfinished : savedChat(earlier);
    const words = [missed, mentionInstruction(mentions, team.ready, team.missing), userText || "(See the attached files.)"].filter(Boolean).join("\n\n");
    return attached.length ? [{ type: "text", text: words }, ...attached] : words;
  };
  const claudeAlone = mentions.has("claude") && mentions.size === 1; // @claude: no handoff tools this turn

  // Handoffs stop on Stop, and any stragglers stop when the turn is over.
  const handoffStop = new AbortController();
  turn.abort.signal.addEventListener("abort", () => handoffStop.abort(), { once: true });
  const pending = new Set<Promise<unknown>>();
  let councilCost = 0;
  // The answer is saved while it is being written, so closing the app keeps what was there.
  let draft = "";
  const saveDraft = () => { if (turn.text !== draft) updateConversation(conversationId, { draftMd: (draft = turn.text) }); };
  const forTools: TurnTools = {
    conversationId, signal: handoffStop.signal, handoffIds: turn.handoffIds, pending, approved: new Map(),
    mark: (id) => {
      if (turn.abort.signal.aborted) return;
      const delta = `\n\n${handoffMarker(id)}\n\n`;
      turn.text += delta;
      emit({ type: "text", delta });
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
          prompt: question, model: "claude-sonnet-5-5", cwd, abort, chat: false,
          system: "You are one member of a panel of AIs that each answer the same question independently. Give your own best answer, direct and complete. Never use em dashes.",
        });
        clearTimeout(timer);
        councilCost += r.costUsd ?? 0;
        return { text: r.text, error: r.error, costUsd: r.costUsd };
      })();
      pending.add(seat); // its card closes at once on Stop, but what it cost comes a moment later
      return seat;
    },
  };
  const teamTools = claudeAlone ? undefined : createTeamTools(forTools);
  let sessionId = conversation.sdkSessionId;
  let carried = conversation.sessionCostUsd ?? 0; // a continued chat reports its cost so far, earlier answers included
  const attempt = async () => {
    const r = await askClaude({
      prompt: promptFor(sessionId), model: conversation.model, system: buildSystemPrompt(), cwd,
      abort: turn.abort, resume: sessionId, chat: true, team: teamTools,
      onSession: (id) => updateConversation(conversationId, { sdkSessionId: (sessionId = id), sessionCostUsd: carried }),
      gate: (toolName, input, ctx) => approveHandoff(forTools, toolName, input, ctx),
      onText: (delta) => { turn.text += delta; emit({ type: "text", delta }); },
      onStatus: (text) => emit({ type: "status", text }),
    });
    if (!r.costUsd) return r; // nothing reported, or a crash that reports zero: the running total stands
    const total = r.costUsd, before = total >= carried ? carried : 0;
    carried = total;
    return { ...r, costUsd: total - before };
  };

  const question = addMessage({
    id: questionId, conversationId, role: "user", contentMd: userText,
    attachmentsJson: uploads.length ? JSON.stringify(uploads.map(({ id, name, mime }) => ({ id, name, mime }))) : null,
  });
  errors.delete(conversationId);
  updateConversation(conversationId, { unseen: "failed" }); // until it ends in another way, so a crash counts as failed
  turns.set(conversationId, turn); // last, so that nothing above can fail and leave the chat marked as answering
  emit({ type: "start", running: runningNow(conversationId, turn) });
  announceMark(conversationId);
  const drafts = setInterval(saveDraft, 1000);

  void (async () => {
    try {
      let r = await attempt();

      // Claude's own record of this chat is gone: start a new one from the text saved here.
      if (r.code === CHAT_GONE && sessionId && !turn.abort.signal.aborted) {
        sessionId = null;
        carried = 0;
        notice("Claude's own record of this chat was deleted, so it is carrying on from the saved text. If it needs a file you attached earlier, attach it again.");
        r = await attempt();
      }

      handoffStop.abort();
      await Promise.allSettled([...pending]); // every card has its final state before the answer is saved
      closeLeftoverCards(forTools);
      clearInterval(drafts); // before the answer is saved, or a late draft would bring it back a second time
      if (!getConversation(conversationId)) return; // deleted while it was answering
      const content = turn.text.trim(); // Claude's words plus the markers that place the handoff cards
      let saved: Message | undefined;
      if (content) {
        const message = (saved = addMessage({ conversationId, role: "assistant", contentMd: content, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd }));
        attachDelegationsToMessage(turn.handoffIds, message.id);
        if (councilCost) addCost(message.id, councilCost);
        emit({ type: "done", message });
      } else if (r.costUsd || councilCost) addCost(question.id, (r.costUsd ?? 0) + councilCost); // stopped or failed before the first word, but not free
      const stopped = turn.abort.signal.aborted;
      const problem = r.error || (!content && !stopped ? "Claude returned an empty answer. Try again." : "");
      // After the answer: if saving that fails, the draft is still there.
      updateConversation(conversationId, { sdkSessionId: sessionId, sessionCostUsd: carried, draftMd: null, unseen: problem ? "failed" : stopped ? null : "finished" });
      if (problem) fail(problem);

      release(); // the answer is saved: the next message may start while the title is still being written
      const untitled = () => getConversation(conversationId)?.title === "New chat"; // asked twice: the user may rename the chat while its title is being written
      if (content && !r.error && untitled()) { // after an error the next answer brings the title
        const t = await askClaude({
          prompt: `Write a title of 3 to 6 words for a conversation that starts like this. No quotes, no ending punctuation.\n\nUser: ${(userText || uploads.map((u) => u.name).join(", ")).slice(0, 1000)}\n\nAssistant: ${withoutHandoffs(content).slice(0, 1000)}`,
          model: TITLE_MODEL, system: "You write short conversation titles. Reply with the title only.", cwd,
          abort: new AbortController(), chat: false,
        });
        const title = t.text.trim().replace(/^["']+|["'.]+$/g, "").slice(0, 80);
        if (saved && t.costUsd) addCost(saved.id, t.costUsd); // the title call is part of what this answer cost
        if (title && untitled()) { updateConversation(conversationId, { title }); emit({ type: "title", title }); }
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      clearInterval(drafts);
      release();
      emit({ type: "end" });
      // Deleted during the answer or its title: Claude's program may have written on after that.
      if (!getConversation(conversationId)) rmSync(dataDir("claude", conversationId), { recursive: true, force: true, maxRetries: 5 });
    }
  })();
}
