"use client";

import { useState } from "react";
import { answerHandoffApproval, answerQuestions } from "@/app/actions";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { HandoffCard } from "@/lib/db/queries";
import type { Question } from "@/lib/orchestrator/project";

// A question Claude asks while it builds, with buttons to answer it.
export function QuestionCard({ card, onChange }: { card: HandoffCard; onChange: (card: HandoffCard) => void }) {
  const questions = JSON.parse(card.brief) as Question[];
  const [picked, setPicked] = useState<Record<string, string[]>>({}), [typed, setTyped] = useState<Record<string, string>>({});
  const asking = card.status === "needs_approval", answers = JSON.parse(card.resultText ?? "{}") as Record<string, string>;
  const mine = (q: Question) => [...(picked[q.question] ?? []), ...(typed[q.question]?.trim() ? [typed[q.question].trim()] : [])].join(", ");
  const send = async (answer: Promise<HandoffCard | null>) => {
    try { const next = await answer; if (next) onChange(next); } catch { toast("Your answer did not get through. Try the button again."); }
  };
  return (
    <section aria-label="Question from Claude" className={`rounded-xl border p-3 text-sm ${asking ? "border-amber-500/40 bg-amber-500/10" : "bg-card"}`}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void send(answerQuestions(card.id, Object.fromEntries(questions.map((q) => [q.question, mine(q)])))); }}>
        {questions.map((q) => asking ? (
          <fieldset key={q.question}>
            <legend className="font-medium">{q.question}{q.multiSelect && <span className="font-normal text-muted-foreground"> You can pick more than one.</span>}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {q.options.map((o) => {
                const now = picked[q.question] ?? [], on = now.includes(o.label);
                const next = q.multiSelect ? (on ? now.filter((l) => l !== o.label) : [...now, o.label]) : on ? [] : [o.label];
                return (
                  <button key={o.label} type="button" aria-pressed={on} onClick={() => { setPicked({ ...picked, [q.question]: next }); if (!q.multiSelect) setTyped({ ...typed, [q.question]: "" }); }} className={`max-w-full rounded-lg border px-3 py-2 text-left ${on ? "border-sky-500 bg-sky-500/15" : "bg-card hover:bg-muted"}`}>
                    <span className="block font-medium break-words">{o.label}</span>
                    {o.description && <span className="block break-words text-muted-foreground">{o.description}</span>}
                  </button>
                );
              })}
            </div>
            <Input className="mt-2 bg-card" aria-label={`Something else: ${q.question}`} placeholder="Something else" value={typed[q.question] ?? ""} onChange={(e) => { setTyped({ ...typed, [q.question]: e.target.value }); if (!q.multiSelect) setPicked({ ...picked, [q.question]: [] }); }} />
          </fieldset>
        ) : (
          <p key={q.question} className="break-words"><span className="font-medium">{q.question}</span> <span className="text-muted-foreground">{answers[q.question] ?? (card.status === "denied" ? "Skipped: Claude picks" : "Not answered")}</span></p>
        ))}
        {asking && (
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={questions.some((q) => !mine(q))}>Answer</Button>
            <Button size="sm" type="button" variant="outline" onClick={() => send(answerHandoffApproval(card.id, false))}>Skip, you pick</Button>
          </div>
        )}
      </form>
    </section>
  );
}
