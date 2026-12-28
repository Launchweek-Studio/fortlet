"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { answerHandoffApproval, cancelHandoff } from "@/app/actions";
import { Markdown } from "@/components/markdown";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui/button";
import type { HandoffCard } from "@/lib/db/queries";
import { LEAVES_THIS_MAC } from "@/lib/providers/types";

export const TEAM: Record<string, { name: string; dot: string }> = {
  chatgpt: { name: "ChatGPT", dot: "bg-emerald-500" },
  gemini: { name: "Gemini", dot: "bg-blue-500" },
  grok: { name: "Grok", dot: "bg-foreground" },
  open: { name: "Open model", dot: "bg-teal-500" },
  claude: { name: "Claude", dot: "bg-orange-400" },
  council: { name: "Council", dot: "bg-violet-500" },
  project: { name: "This project", dot: "bg-orange-400" },
  memory: { name: "Memory", dot: "bg-violet-400" },
};
const MODES: Record<string, string> = {
  text: "second opinion", image: "image", image_edit: "image edit", research: "web research",
  long_context: "long documents", x_search: "X search", chat: "chat", council: "council", text_job: "text job",
  change: "change a file", command: "run a command", website: "reach a website", size: "too big for undo",
};

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const dollars = (usd: number) => (usd < 0.0001 ? "less than $0.0001" : `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`); // $0.0000 would look free

function statusLabel(c: HandoffCard) {
  if (c.provider === "memory" && (c.status === "done" || c.status === "denied")) return c.status === "done" ? "Saved" : "Not kept";
  if (c.status === "queued") return "Waiting in line";
  if (c.status === "running") return "Working";
  if (c.status === "done") return "Done";
  if (c.status === "cancelled") return "Cancelled";
  if (c.status === "needs_approval") return "Needs your OK";
  if (c.status === "approved") return "Approved";
  if (c.status === "denied") return "Denied";
  return c.needsLogin ? (c.error?.includes("is not installed") ? "Not installed" : "Signed out") : c.quotaHit ? "Out of quota" : "Failed";
}

export function HandoffCardView({ card, progress, onChange }: { card: HandoffCard; progress?: string; onChange?: (card: HandoffCard) => void }) {
  const active = card.status === "queued" || card.status === "running";
  const asking = card.status === "needs_approval";
  const noted = card.provider === "memory"; // a short note: always shown as it is
  const exact = noted || card.provider === "project"; // the user approves exactly what is shown
  const timed = !noted && (active || card.status === "done" || card.status === "failed" || card.status === "cancelled");
  const answer = async (approve: boolean) => {
    try {
      const next = await answerHandoffApproval(card.id, approve);
      if (next) onChange?.(next);
    } catch {
      toast("Your answer did not get through. Try the button again.");
    }
  };
  const [now, setNow] = useState(() => Date.now());
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  const who = TEAM[card.provider] ?? { name: card.provider, dot: "bg-muted-foreground" };
  const from = card.startedAt ?? card.createdAt;
  const elapsed = clock(Math.max(0, (card.finishedAt ?? now) - from));
  const cost = card.accessPath === "api"
    ? `${card.model ? "on Hugging Face" : "paid API"}${card.costUsd ? `, ${card.costEstimated && card.costUsd >= 0.0001 ? "about " : ""}${dollars(card.costUsd)}${card.costEstimated ? " (estimate)" : ""}` : ""}`
    : card.accessPath === "plan" && card.status === "done" ? "plan quota" : card.accessPath === "local" ? "on this Mac" : "";
  const result = card.resultText ?? "";
  const long = result.length > 320;

  return (
    <section aria-label={`Handoff to ${who.name}`} className="rounded-xl border bg-card p-3 text-sm">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`size-2.5 rounded-full ${who.dot}`} aria-hidden />
        <span className="font-medium">{who.name}</span>
        {card.model && <span className="min-w-0 break-all">{card.model}</span>}
        <span className="text-muted-foreground">{MODES[card.mode] ?? card.mode}</span>
        <span className={`ml-auto ${card.status === "failed" ? "text-destructive" : asking ? "font-medium text-amber-500" : "text-muted-foreground"} ${active ? "animate-pulse" : ""}`}>
          {statusLabel(card)}{timed && <span className="tabular-nums"> {elapsed}</span>}{cost && ` · ${cost}`}
        </span>
        {active && <Button variant="outline" size="sm" onClick={() => cancelHandoff(card.id).catch(() => toast("Could not cancel that handoff. Try again."))}>Cancel</Button>}
      </header>

      {asking && (
        <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2">
          <p>{card.note}</p>
          {exact && <pre aria-label="What Claude asks for" className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-2 font-mono text-xs">{card.brief}</pre>}
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => answer(true)}>{noted ? "Keep" : "Approve"}</Button>
            <Button size="sm" variant="outline" onClick={() => answer(false)}>{noted ? "Don't keep" : "Deny"}</Button>
          </div>
        </div>
      )}

      {noted && !asking && <p className="mt-2 break-words">{card.brief}</p>}

      {!noted && !(exact && asking) && (
        <details className="mt-2">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">What Claude asked for</summary>
          <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-2">{card.brief}</p>
        </details>
      )}

      {card.model && card.accessPath === "api" && <p className="mt-2 text-muted-foreground">{LEAVES_THIS_MAC}</p>}
      {active && progress && <p className="mt-2 truncate text-muted-foreground">{progress}</p>}
      {card.error && card.status !== "cancelled" && <p role="alert" className="mt-2 break-words text-destructive">{card.error}</p>}

      {card.imageIds.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-3">
          {card.imageIds.map((id) => (
            <figure key={id} className="w-64 max-w-full">
              <a href={`/api/artifacts/${id}`} target="_blank" rel="noreferrer" title="Open full size">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/artifacts/${id}`} alt={`Image by ${who.name}`} className="w-full rounded-lg border" />
              </a>
              <a href={`/api/artifacts/${id}?download=1`} download className="mt-1 inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                <Download className="size-3.5" /> Download
              </a>
            </figure>
          ))}
        </div>
      )}

      {result && (
        <div className="mt-2">
          {full ? <Markdown>{result}</Markdown> : <p className="whitespace-pre-wrap break-words text-muted-foreground">{long ? `${result.slice(0, 320)}…` : result}</p>}
          {long && (
            <button type="button" aria-expanded={full} className="mt-1 underline underline-offset-2 hover:text-foreground" onClick={() => setFull(!full)}>
              {full ? "Show less" : "View full result"}
            </button>
          )}
        </div>
      )}

      {card.citations.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Sources">
          {card.citations.map((s) => (
            <li key={s.url}>
              <a href={s.url} target="_blank" rel="noreferrer" title={s.url} className="inline-block max-w-64 truncate rounded-full border px-2 py-0.5 text-xs hover:bg-muted">
                {s.title || host(s.url)}{s.date && <span className="text-muted-foreground"> · {s.date}</span>}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
