"use client";

import { useEffect, useRef, useState } from "react";
import { NotebookText } from "lucide-react";
import { loadMemory, saveMemory } from "@/app/actions";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { Memory, MemoryPart } from "@/lib/memory-page";

const PARTS: { part: MemoryPart; name: string; hint: string }[] = [
  { part: "goal", name: "Goal", hint: "What you are making, and for whom" },
  { part: "plan", name: "Plan", hint: "The steps from here on" },
  { part: "decisions", name: "Decisions", hint: "What you decided, and later work must respect" },
  { part: "done", name: "Done", hint: "Helpers add what they finished" },
];
type Loaded = Memory & { planIsFile: boolean };

// The memory page of a project: what Claude is told at the start of every answer in the main chat. The user can correct all of it.
export function MemoryButton({ projectId, small }: { projectId: string; small?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size={small ? "icon" : "default"} aria-label="Memory page" title="What Claude remembers about this project" onClick={() => setOpen(true)}><NotebookText className="text-muted-foreground" /> {!small && <span className="hidden lg:inline">Memory</span>}</Button>
      {open && <MemoryPage projectId={projectId} onClose={() => setOpen(false)} />}
    </>
  );
}

function MemoryPage({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [was, setWas] = useState<Loaded>(), [now, setNow] = useState<Partial<Memory>>({}), [problem, setProblem] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
    loadMemory(projectId).then((m) => (m ? setWas(m) : setProblem("This project is no longer in Fortlet.")), () => setProblem("Could not reach Fortlet. Check that it is running."));
  }, [projectId]);
  const changes = was ? PARTS.flatMap(({ part }) => (now[part] !== undefined && now[part] !== was[part] ? [{ part, was: was[part], now: now[part] }] : [])) : [];
  async function save() {
    setBusy(true);
    setProblem("");
    try {
      if (await saveMemory(projectId, changes)) { toast("Saved. Claude knows it from its next answer on.", "ok"); return dialog.current?.close(); }
      // What the user typed stays in its box. The parts they did not touch show what is there now.
      const newer = await loadMemory(projectId);
      if (newer) setWas(newer);
      setProblem("Claude wrote on this page in the meantime, so nothing was saved yet. Your text is still here. Saving again puts it in place of what Claude wrote in the same box.");
    } catch { setProblem("Could not reach Fortlet, so nothing was saved. Your text is still here."); } finally { setBusy(false); }
  }
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="memory-title" className="m-auto w-[44rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg backdrop:bg-black/50">
      <h2 id="memory-title" className="text-base font-semibold">Memory page</h2>
      <p className="mt-1 text-muted-foreground">The main chat reads this before every answer, so it is not lost when the chat gets long. Claude keeps it up to date. Correct what is wrong.</p>
      {!was && !problem && <p className="mt-3 animate-pulse text-muted-foreground">Loading…</p>}
      {was && (
        <div className="mt-3 flex max-h-[60vh] flex-col gap-3 overflow-y-auto p-1">
          {PARTS.map(({ part, name, hint }) => (
            <label key={part} className="block">
              <span className="font-medium">{name}</span> <span className="text-muted-foreground">{part === "plan" && was.planIsFile ? "This is the file \"The plan.md\" in your project folder. Change it there." : hint}</span>
              <Textarea className="mt-1 max-h-60" maxLength={200_000} readOnly={part === "plan" && was.planIsFile} value={now[part] ?? was[part]} onChange={(e) => setNow({ ...now, [part]: e.target.value })} />
            </label>
          ))}
        </div>
      )}
      {problem && <p role="alert" className="mt-2 text-destructive">{problem}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" onClick={() => dialog.current?.close()}>{changes.length ? "Cancel" : "Close"}</Button>
        <Button disabled={!changes.length || busy} onClick={save}>Save</Button>
      </div>
    </dialog>
  );
}
