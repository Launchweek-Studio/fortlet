"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cancelHandoff } from "@/app/actions";
import { AiMark } from "@/components/ai-mark";
import { TEAM } from "@/components/handoff-card";
import { Markdown } from "@/components/markdown";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui/button";
import type { HandoffCard } from "@/lib/db/queries";
import type { splitAtHandoffs } from "@/lib/handoff-marker";
import type { ModelLists } from "@/lib/mentions";
import { LEAVES_THIS_MAC } from "@/lib/providers/types";
import { modelLabel } from "@/lib/who-answers";

type Parts = ReturnType<typeof splitAtHandoffs>;
const answering = (c: HandoffCard) => c.status === "queued" || c.status === "running";

// An answer in which a council sat, taken apart: what came before, the seats, and Claude's verdict. Null for any other answer.
// The card that asked for the user's OK stays where it is until they said yes. Then the seats take its place.
export function councilIn(parts: Parts, cards: Record<string, HandoffCard>) {
  const cardOf = (p: Parts[number]) => ("cardId" in p ? cards[p.cardId] : undefined);
  const seats = parts.flatMap((p) => { const c = cardOf(p); return c?.mode === "council" && c.provider in TEAM ? [c] : []; }); // the card with the question has the names of the members as its mode
  if (!seats.length) return null;
  const ofCouncil = (p: Parts[number]) => { const c = cardOf(p); return !!c && (seats.includes(c) || (c.provider === "council" && c.status === "approved")); };
  const last = parts.findLastIndex(ofCouncil), verdict = parts.slice(last + 1);
  return { seats, before: parts.slice(0, last).filter((p) => !ofCouncil(p)), verdict: verdict.some((p) => "cardId" in p || p.text.trim()) ? verdict : [] };
}

export function CouncilTitle({ seats, author, verdict }: { seats: HandoffCard[]; author: string; verdict: boolean }) {
  const done = seats.filter((c) => c.status === "done").length;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
      <AiMark ai="all" /> Council
      <span className="font-normal text-muted-foreground">{seats.some(answering) ? `${done} of ${seats.length} have answered` : `${done === 1 ? "1 answer" : `${done} answers`}${verdict ? `, ${author} sums up` : ""}`}</span>
    </p>
  );
}

// Claude's verdict on top, and under it everyone who answered, one line each until it is opened.
export function CouncilAnswer({ seats, lists, progress, children }: { seats: HandoffCard[]; lists: ModelLists; progress: Record<string, string>; children?: ReactNode }) {
  return (
    <>
      {children && <div className="flex flex-col gap-3 rounded-2xl border bg-card px-4 py-3">{children}</div>}
      <div className="text-sm">
        {seats.map((c) => <Seat key={c.id} card={c} lists={lists} progress={progress[c.id]} />)}
        <section aria-label="What everyone was asked">
          <details className="px-2 py-2.5 text-muted-foreground">
            <summary className="w-fit cursor-pointer hover:text-foreground">What everyone was asked</summary>
            <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-2">{seats[0].brief}</p>
          </details>
        </section>
      </div>
    </>
  );
}

// The start of an answer as plain words.
export const inOneLine = (md: string) => md.replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, "").split("\n").map((l) => l.replace(/^\s*([#>*+-]+|\d+\.)\s+/, "").trim()).find(Boolean) ?? "";
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function Seat({ card: c, lists, progress }: { card: HandoffCard; lists: ModelLists; progress?: string }) {
  const [open, setOpen] = useState(false), [now, setNow] = useState(() => Date.now());
  const busy = answering(c), name = TEAM[c.provider]?.name ?? c.provider, model = c.model ? (c.provider === "open" ? c.model : modelLabel(`${c.provider}:${c.model}`, lists)) : "";
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const time = c.startedAt ? clock(Math.max(0, (c.finishedAt ?? now) - c.startedAt)) : "";
  const line = c.status === "queued" ? "Waiting in line" : c.status === "running" ? progress || "Thinking…" : c.status === "cancelled" ? "Cancelled" : c.status === "done" ? inOneLine(c.resultText ?? "") : c.error || "Did not answer";
  const paid = c.costUsd ? `${c.costEstimated ? "about " : ""}${c.costUsd < 0.0001 ? "less than $0.0001" : `$${c.costUsd.toFixed(c.costUsd < 0.1 ? 4 : 2)}`}` : "";
  const about = [time && `in ${time}`, c.accessPath === "plan" ? "on its plan" : c.accessPath === "local" ? "on this Mac" : c.accessPath === "api" ? (c.provider === "open" ? "on Hugging Face" : "paid API") : "", paid].filter(Boolean).join(", ");
  const head = <><AiMark ai={c.provider} /><span className="max-w-[45%] min-w-18 shrink-0 truncate font-medium">{name}{model && <span className="font-normal text-muted-foreground"> {model}</span>}</span></>;
  if (busy) return (
    <section aria-label={`${name}, in the council`} className="flex min-h-11 items-center gap-2.5 border-b px-2">
      {head}
      <span className="min-w-0 flex-1 truncate text-muted-foreground motion-safe:animate-pulse">{line}</span>
      <span className="text-muted-foreground tabular-nums">{time}</span>
      <Button variant="ghost" size="sm" aria-label={`Cancel ${name}`} onClick={() => cancelHandoff(c.id).catch(() => toast("Could not cancel that. Try again."))}>Cancel</Button>
    </section>
  );
  return (
    <section aria-label={`${name}, in the council`} className="border-b">
      <button type="button" aria-expanded={open} className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpen(!open)}>
        {head}
        <span className={`min-w-0 flex-1 truncate ${c.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{!open && line}</span>
        <ChevronRight aria-hidden className={`size-4 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <div className="flex flex-col gap-2 px-2 pb-4 pt-1">
          {c.resultText && <Markdown>{c.resultText}</Markdown>}
          {c.error && c.status !== "cancelled" && <p className="break-words text-destructive">{c.error}</p>}
          {c.citations.length > 0 && (
            <ul aria-label="Sources" className="flex flex-wrap gap-x-3 gap-y-1">{c.citations.map((s) => <li key={s.url} className="max-w-full truncate"><a href={s.url} target="_blank" rel="noreferrer" title={s.url} className="underline underline-offset-2">{s.title || s.url}</a></li>)}</ul>
          )}
          {about && <p className="text-xs text-muted-foreground">Answered {about}</p>}
          {c.provider === "open" && c.accessPath === "api" && <p className="text-xs text-muted-foreground">{LEAVES_THIS_MAC}</p>}
        </div>
      )}
    </section>
  );
}
