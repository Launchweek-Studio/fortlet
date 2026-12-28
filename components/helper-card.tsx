"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { helperCardButton } from "@/app/actions";
import { HandoffCardView } from "@/components/handoff-card";
import { useMarks, useRunningCards, useRunningStatus } from "@/components/live";
import { Markdown } from "@/components/markdown";
import { StepsAfter, UndoButton } from "@/components/project-files";
import { QuestionCard } from "@/components/question-card";
import { toast } from "@/components/toaster";
import { Button, buttonVariants } from "@/components/ui/button";
import type { HandoffCard } from "@/lib/db/queries";
import { cn } from "@/lib/utils";

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const LABEL: Record<string, string> = { queued: "Waits in line", running: "Working", done: "Done", needs_answer: "Needs you", failed: "Failed", cancelled: "Stopped" };

// A job that the main chat of a project gave to a helper chat: how it is going, what the helper asks, its report, and the way back.
export function HelperCard({ card: c, ahead, busy, onChange }: { card: HandoffCard; ahead?: string /* the job it waits for */; busy: boolean /* the main chat is answering */; onChange: (card: HandoffCard) => void }) {
  const chat = c.helperChatId ?? "", running = c.status === "running";
  const mark = useMarks()[chat], doing = useRunningStatus(chat), asks = (useRunningCards(chat) ?? []).filter((x) => x.status === "needs_approval");
  const steps = c.steps ?? [], answers = steps.filter((s) => s.kind === "answer"), undone = steps.at(-1)?.kind === "undo";
  const needsYou = c.status === "needs_answer" || (running && mark === "approval");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const press = (button: Parameters<typeof helperCardButton>[1]) => helperCardButton(c.id, button).then((problem) => { if (problem) toast(problem); }, () => toast("That did not get through. Check that Fortlet is running, then try again."));

  return (
    <section aria-label={`Helper: ${c.mode}`} className={`rounded-xl border bg-card p-3 text-sm ${needsYou ? "border-amber-500/40" : ""}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="size-2.5 rounded-full bg-orange-400" aria-hidden />
        <span className="min-w-0 font-medium break-words">{c.mode}</span>
        <span className="text-muted-foreground">helper chat</span>
        <span role="status" className={`ml-auto ${needsYou ? "font-medium text-amber-700 dark:text-amber-400" : c.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>
          {needsYou ? "Needs you" : c.status === "done" && undone ? "Done, then undone" : LABEL[c.status] ?? c.status}
        </span>
        {c.startedAt && <span className="text-muted-foreground tabular-nums">{clock(Math.max(0, (c.finishedAt ?? now) - c.startedAt))}</span>}
      </header>

      {c.status === "queued" && <p className="mt-2 text-muted-foreground">{ahead ? `Starts when "${ahead}" is over. One helper works at a time.` : "Starts as soon as the answers in this project are over."}</p>}
      {running && !asks.length && <p className="mt-2 truncate text-muted-foreground motion-safe:animate-pulse">{doing || "Writing…"}</p>}
      {running && asks.map((ask) => <div key={ask.id} className="mt-2">{ask.provider === "question" ? <QuestionCard card={ask} onChange={onChange} /> : <HandoffCardView card={ask} onChange={onChange} />}</div>)}
      {c.error && <p role={c.status === "failed" ? "alert" : undefined} className={`mt-2 break-words ${c.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{c.error}</p>}
      {c.note && <p className="mt-2 text-muted-foreground">{c.note}</p>}
      {c.resultText && !running && <div className="mt-2 break-words [&_li]:my-0 [&_p]:my-1.5 [&_ul]:my-1.5"><Markdown>{c.resultText}</Markdown></div>}
      {!running && answers.some((s) => s.fileCount || s.unfinished) && (
        <div className="mt-6 flex flex-col gap-6">{answers.map((s) => <StepsAfter key={s.id} steps={steps} question={s.messageId} disabled={busy} />)}</div>
      )}

      <details className="mt-2">
        <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">What the helper was asked</summary>
        <div className="mt-1 rounded-lg bg-muted/50 p-2 break-words"><Markdown>{c.brief}</Markdown></div>
      </details>

      <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
        {chat && <Link href={`/c/${chat}`} className={cn(buttonVariants({ size: "sm", variant: c.status === "needs_answer" ? "default" : "outline" }))}>{c.status === "needs_answer" ? "Open and answer" : "Open"} <ArrowUpRight /></Link>}
        {(c.status === "queued" || running) && <Button size="sm" variant="outline" disabled={busy} title={busy ? "Wait until Claude is done here" : "Stop the helper, and let the main chat do this itself"} onClick={() => press("here")}>Do it here</Button>}
        {(c.status === "queued" || running) && <Button size="sm" variant="outline" onClick={() => press("stop")}>Stop</Button>}
        {(c.status === "failed" || (c.status === "cancelled" && !c.note)) && <Button size="sm" variant="outline" onClick={() => press("carry on")}>{answers.length ? "Carry on" : "Try again"}</Button>}
        {!running && !undone && answers[0] && <UndoButton job steps={steps} question={answers[0].messageId} disabled={busy} />}
      </div>
    </section>
  );
}
