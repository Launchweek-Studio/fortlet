import { claudeKeyProblem } from "@/lib/claude-key";
import { ownClaudeMissing } from "@/lib/own-claude";
import { claudeSpendSince, dearestAnswerSince, paidSpendSince } from "@/lib/db/queries";
import type { ModelId } from "@/lib/models";
import { claudeBudget, claudeRunsOn, cycleStart, grokCap, openCap, savedDefaultModel } from "@/lib/settings";

// Money spent since the billing cycle began.
export const claudeSpend = () => claudeSpendSince(cycleStart());
export const grokSpend = () => paidSpendSince("grok", cycleStart());
export const openSpend = () => paidSpendSince("open", cycleStart());

// shortcut: a flat guess for what one X search costs, the dearer of the two real ones seen on 2026-12-18 ($0.47 and $0.75); switch to the average of past calls once there is more history
export const EXPECTED_CALL_USD = 0.75;

// Returns why a paid Grok call may not run, or null when it fits under the cap.
export function grokCapProblem(): string | null {
  const cap = grokCap(), spent = grokSpend();
  if (spent + EXPECTED_CALL_USD <= cap) return null;
  return `this call could pass Grok's monthly cap ($${spent.toFixed(2)} spent of $${cap.toFixed(2)})`;
}
// The cap an "Approve" on a blocked Grok call raises it to: room for about six or seven more searches.
export const grokCapAfterRaise = () => Math.ceil(Math.max(grokCap(), grokSpend()) + 5);

// The same for the open model on Hugging Face. Once its price is known, the teammate asks again with the most this call can cost.
// shortcut: ten cents is about the most a job without long files costs on a dear model, look the price up here too if people often meet the second check
export function openCapProblem(expected = 0.1): string | null {
  const cap = openCap(), spent = openSpend();
  if (spent + expected <= cap) return null;
  return `this call could pass the open model's monthly cap ($${spent.toFixed(2)} spent of $${cap.toFixed(2)})`;
}
export const openCapAfterRaise = () => Math.ceil(Math.max(openCap(), openSpend()) + 5);

// Where Claude's monthly budget stands. `beingWritten`: what the answers that are not finished yet have cost so far.
export function claudeBudgetState(beingWritten = 0) {
  const spent = claudeSpend() + beingWritten, budget = claudeBudget();
  const used = budget > 0 ? spent / budget : 1;
  const level = used >= 1 ? "out" as const : used >= 0.8 ? "low" as const : "ok" as const;
  return { spent, budget, level };
}

// New chats start on this model. Past 80% of the budget that is Sonnet, to stretch what is left.
export function effectiveDefaultModel(): ModelId {
  const saved = savedDefaultModel();
  if (claudeRunsOn() === "own") return saved; // the budget is only for the API key
  return claudeBudgetState().level !== "ok" && (saved === "claude-fable-5-2" || saved === "claude-opus-5-6") ? "claude-sonnet-5-6" : saved;
}

// Set aside for each answer while it is being written: the dearest one of this billing cycle, and never less than a dollar.
// So a new answer does not start on money that the others most likely still need.
export const expectedAnswerUsd = () => Math.max(1, dearestAnswerSince(cycleStart()));

const sum = (costs: number[]) => costs.reduce((a, b) => a + b, 0);

export function budgetUsedUp(beingWritten = 0): string | null {
  const s = claudeBudgetState(beingWritten);
  return s.level === "out"
    ? `Claude's budget for this billing cycle is used up ($${s.spent.toFixed(2)} of $${s.budget.toFixed(2)}). Raise it in Settings. In a chat outside a project, ChatGPT or Gemini can still answer if you have them: pick one at the top.`
    : null;
}

// Why a new message may not be sent right now, or null. `costs`: what each answer that is being written at this moment has cost so far.
export function turnBlockedReason(costs: number[] = []): string | null {
  if (claudeRunsOn() === "own") return ownClaudeMissing();
  const noKey = claudeKeyProblem();
  if (noKey) return noKey;
  const s = claudeBudgetState(sum(costs)), others = costs.length, expected = expectedAnswerUsd();
  if (s.level !== "out" && others && s.spent + sum(costs.map((cost) => Math.max(0, expected - cost))) >= s.budget) {
    return `The ${others === 1 ? "answer" : `${others} answers`} being written in your other chats could use up the rest of Claude's monthly budget ($${s.spent.toFixed(2)} of $${s.budget.toFixed(2)} spent). Wait until one is finished, or raise the budget in Settings.`;
  }
  return budgetUsedUp(sum(costs));
}

export interface Banner { tone: "info" | "warn" | "stop"; text: string }

// The notices shown above the chat.
export function banners(): Banner[] {
  const out: Banner[] = [];
  const s = claudeBudgetState();
  const blocked = turnBlockedReason();
  if (blocked) out.push({ tone: "stop", text: blocked });
  else if (s.level === "low" && claudeRunsOn() === "key") out.push({ tone: "warn", text: `Claude has used $${s.spent.toFixed(2)} of this cycle's $${s.budget.toFixed(2)} budget. New chats now start on Sonnet to stretch what is left.` });
  return out;
}
