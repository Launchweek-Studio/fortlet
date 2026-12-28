"use client";

import { useEffect, useRef, useState } from "react";
import { FolderClock, Undo2 } from "lucide-react";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui/button";
import type { FileChange, StepView, UndoPlan } from "@/lib/undo";
import { cn } from "@/lib/utils";

// What Claude changed in the project's files, under each answer, and the way back.

const count = (n: number) => (n === 1 ? "1 file" : `${n} files`);
const WORD = { new: "new", changed: "changed", deleted: "deleted" };
const BACK = { new: "comes back", changed: "goes back to how it was", deleted: "goes away" }; // the same three, for an undo that still has to happen
async function ask<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init).catch(() => { throw new Error("Could not reach Fortlet. Check that it is running."); });
  const reply = await res.json().catch(() => null);
  if (!res.ok || !reply) throw new Error(reply?.error ?? `Something went wrong (${res.status}).`);
  return reply as T;
}

// Undo can be clicked where there is something to put back: in this answer, or in one after it.
// job: on the card of a helper chat, where it covers the whole job.
export function UndoButton({ steps, question, disabled, job }: { steps: StepView[]; question: string; disabled: boolean; job?: boolean }) {
  const [open, setOpen] = useState(false);
  const at = steps.findIndex((s) => s.messageId === question && s.kind === "answer");
  if (at < 0 || !steps[at].canUndo || !steps.slice(at).some((s) => s.fileCount > 0 || s.unfinished)) return null;
  return (
    <>
      <Button {...(job ? { variant: "outline", size: "sm" } : { variant: "ghost", size: "xs", className: "-mt-4 self-end text-muted-foreground" })} disabled={disabled} title={disabled ? "Wait until Claude is done" : `Put the files back to how they were before this ${job ? "job" : "message"}`} onClick={() => setOpen(true)}><Undo2 /> {job ? "Undo this job" : "Undo from here"}</Button>
      {open && <UndoDialog step={steps[at]} job={job} onClose={() => setOpen(false)} />}
    </>
  );
}

// What came of one message: the files its answer changed, and any undo after it.
export function StepsAfter({ steps, question, disabled }: { steps: StepView[]; question?: string; disabled: boolean }) {
  const at = steps.findIndex((s) => s.messageId === question && s.kind === "answer");
  if (at < 0) return null;
  const next = steps.findIndex((s, i) => i > at && s.kind === "answer"), before = steps.slice(0, at).findLast((s) => s.kind === "answer");
  const undone: StepView[] = []; // the undos that can still be brought back, the last one first
  for (const s of steps) {
    if (s.kind === "undo") undone.push(s);
    else if (s.kind === "back") undone.pop();
    else if (s.fileCount > 0 || s.unfinished) undone.length = 0;
  }
  const news = steps[at].notCovered.filter((path) => !before?.notCovered.includes(path)); // said once, not under every answer
  return (
    <>
      {steps.slice(at, next < 0 ? undefined : next).map((s) => <Step key={s.id} step={s} last={s === undone.at(-1)} disabled={disabled} />)}
      {news.length > 0 && <p className="-mt-3 text-sm break-words text-muted-foreground">Undo does not cover {names(news)}. <NotCoveredWhy paths={news} /></p>}
    </>
  );
}
const names = (paths: string[]) => paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");
const NotCoveredWhy = ({ paths }: { paths: string[] }) => <>{paths.some((p) => p.endsWith("/")) && "A folder with a project of its own in it, or one that Fortlet has no permission to open, is left alone. "}{paths.some((p) => !p.endsWith("/")) && "Very big files, and files that Fortlet has no permission to open, are left out."}</>;

function Step({ step: s, last, disabled }: { step: StepView; last: boolean; disabled: boolean }) {
  const [undoing, setUndoing] = useState(false);
  if (s.kind === "answer" && s.unfinished) return <p className="-mt-3 text-sm text-muted-foreground">Fortlet closed during this answer, so it does not know which files changed.{s.canUndo && " Undo from here still works, and shows the list first."}</p>;
  if (s.kind === "answer" && !s.fileCount) return null;
  const said = s.kind === "answer" ? `${count(s.fileCount)} changed` : s.kind === "undo" ? `You put ${count(s.fileCount)} back` : `You brought the changes to ${count(s.fileCount)} back`;
  return (
    <div className="-mt-3 text-sm">
      <div className="flex flex-wrap items-start gap-x-2">
        <details className="min-w-0 flex-1">
          <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">{s.kind !== "answer" && <FolderClock className="mr-1 inline size-4" aria-hidden />}{said}</summary>
          <ul className="mt-1 flex flex-col rounded-lg border bg-card p-1">
            {s.files.map((f) => <ChangedFile key={f.path} step={s} file={f} />)}
            {s.fileCount > s.files.length && <li className="px-2 py-1 text-muted-foreground">and {s.fileCount - s.files.length} more</li>}
          </ul>
          {!s.canUndo && <p className="mt-1 text-muted-foreground">Fortlet no longer has the copies from then, so this cannot be undone any more.</p>}
        </details>
        {s.kind === "undo" && last && s.canUndo && <Button variant="outline" size="xs" disabled={disabled} onClick={() => setUndoing(true)}>Bring it back</Button>}
      </div>
      {undoing && <UndoDialog step={s} onClose={() => setUndoing(false)} />}
    </div>
  );
}

function ChangedFile({ step, file }: { step: StepView; file: FileChange }) {
  const [lines, setLines] = useState<string | null | undefined>(undefined), [problem, setProblem] = useState("");
  const load = () => { setProblem(""); ask<{ lines: string | null }>(`/api/steps/${step.id}?path=${encodeURIComponent(file.path)}`).then((r) => setLines(r.lines), (e: Error) => setProblem(e.message)); };
  return (
    <li>
      <details onToggle={(e) => { if (e.currentTarget.open && lines === undefined) load(); }}>
        <summary className="cursor-pointer rounded px-2 py-1 hover:bg-muted"><span className="break-all">{file.path}</span> <span className="text-muted-foreground">{WORD[file.change]}</span></summary>
        {problem ? <p role="alert" className="px-2 py-1 text-destructive">{problem}</p>
          : lines === undefined ? <p className="px-2 py-1 text-muted-foreground">Loading…</p>
          : lines === null ? <p className="px-2 py-1 text-muted-foreground">{step.canUndo ? "There is no text to show for this file." : "Fortlet no longer has the copies from then."}</p>
          : (
            <pre className="max-h-80 overflow-auto rounded bg-muted/50 py-1 font-mono text-xs" tabIndex={0} aria-label={`What changed in ${file.path}`}>
              {lines.split("\n").filter((l) => !l.startsWith("\\")).map((l, i) => l.startsWith("@@")
                ? i > 0 && <div key={i} className="px-2 text-muted-foreground">…</div>
                : <div key={i} className={cn("w-fit min-w-full px-2", l[0] === "+" && "bg-emerald-500/15", l[0] === "-" && "bg-red-500/15")}>{l || " "}</div>)}
            </pre>
          )}
      </details>
    </li>
  );
}

// Shows what an undo will do before it does anything.
function UndoDialog({ step, job, onClose }: { step: StepView; job?: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<UndoPlan>(), [problem, setProblem] = useState(""), [moved, setMoved] = useState(false), [busy, setBusy] = useState(false);
  const again = step.kind === "undo", url = `/api/steps/${step.id}`;
  useEffect(() => {
    dialog.current?.showModal();
    ask<UndoPlan>(url).then(setPlan, (e: Error) => setProblem(e.message));
  }, [url]);
  async function go() {
    setBusy(true);
    setProblem("");
    try {
      const r = await ask<{ done: boolean; plan: UndoPlan; stuck: string[] }>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ seen: plan!.now }) });
      if (!r.done) { setPlan(r.plan); setMoved(true); return; }
      if (r.stuck.length) toast(`Could not put back ${names(r.stuck)}. It may be locked, or something else is in that place now.`);
      dialog.current?.close(); // the chat shows what happened by itself
    } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
  }
  const nothing = plan && plan.files.length === 0;
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby={`undo-${step.id}`} className="m-auto w-[30rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg backdrop:bg-black/50">
      <h2 id={`undo-${step.id}`} className="text-base font-semibold">{again ? "Bring it back" : job ? "Undo this job" : "Undo from here"}</h2>
      {!plan && !problem && <p className="mt-2 animate-pulse text-muted-foreground">Looking at the files…</p>}
      {plan && (
        <div className="mt-2 flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
          {moved && <p role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">Something in the folder changed in the meantime, so nothing was done yet. This is the new list.</p>}
          {plan.files.some((f) => /-(wal|shm)$/.test(f.path) && f.change !== "new") && <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">This changes your app&apos;s database. If the app is running, stop it first. Otherwise what you enter in it afterwards can be lost.</p>}
          {plan.unsure && <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">Fortlet closed during an answer, so it cannot tell Claude&apos;s changes from yours here. Look for files you changed yourself: this would undo those too.</p>}
          {nothing && plan.notCovered.length > 0 ? <p>There is nothing that undo can put back.</p> : nothing ? <p>There is nothing to put back. The files Claude changed are already {again ? "the way they were" :  `how they were before this ${job ? "job" : "message"}`}{plan.kept.length + plan.lost.length > 0 && ", or you changed them yourself"}.</p> : (
            <div>
              <p>{again ? `This brings back what you undid. ${count(plan.files.length)}:` : `Files go back to how they were before this ${job ? "job. This undoes everything its helper chat did" : "message. This undoes what Claude did here and in every answer after it in this chat"}. What you or your app changed in the folder while Claude was working is undone too. ${count(plan.files.length)}:`}</p>
              <ul className="mt-1 max-h-48 overflow-y-auto rounded-lg border p-2" aria-label="Files that change">
                {plan.files.map((f) => <li key={f.path}><span className="break-all">{f.path}</span> <span className="text-muted-foreground">{BACK[f.change]}</span></li>)}
              </ul>
              {plan.notCovered.length > 0 && plan.files.some((f) => f.change !== "new") && <p className="mt-1 text-muted-foreground">Undo does not cover everything in this project. If Claude copied a file of yours out of such a place, it can be among the ones that go away or are replaced. Look at the list first.</p>}
            </div>
          )}
          {plan.kept.length > 0 && (
            <div>
              <p>{plan.kept.length === 1 ? "This file is" : "These files are"} not only the work of this chat&apos;s answers, so {plan.kept.length === 1 ? "it stays as it is" : "they stay as they are"} now:</p>
              <ul className="mt-1 max-h-32 overflow-y-auto rounded-lg border p-2" aria-label="Files that stay">{plan.kept.map((path) => <li key={path} className="break-all">{path}</li>)}</ul>
            </div>
          )}
          {plan.lost.length > 0 && (
            <div>
              <p>A later answer changed or deleted your own version of {plan.lost.length === 1 ? "this file" : "these files"}. This undo does not bring {plan.lost.length === 1 ? "it" : "them"} back. To get your version, use &ldquo;Undo from here&rdquo; on that answer instead:</p>
              <ul className="mt-1 max-h-32 overflow-y-auto rounded-lg border p-2" aria-label="Files of yours that a later answer changed">{plan.lost.map((path) => <li key={path} className="break-all">{path}</li>)}</ul>
            </div>
          )}
          {plan.notCovered.length > 0 && <p className="break-words text-muted-foreground">Not covered by undo: {names(plan.notCovered)}. <NotCoveredWhy paths={plan.notCovered} /></p>}
          {!nothing && <p className="text-muted-foreground">Only files in the project change. The chat stays, and Claude is told. Undo cannot take back things outside the folder, such as an email that was sent or an online database that was changed.</p>}
        </div>
      )}
      {problem && <p role="alert" className="mt-2 break-words text-destructive">{problem}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" onClick={() => dialog.current?.close()}>{nothing ? "Close" : "Cancel"}</Button>
        {!nothing && <Button disabled={!plan || busy} onClick={go}>{busy ? "Working…" : again ? "Bring it back" : "Undo"}</Button>}
      </div>
    </dialog>
  );
}
