"use client";

import { useCallback, useEffect, useState } from "react";
import { loadPages, removePage, saveMemoryFolder, savePage, type Page } from "@/app/settings/memory-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const UNREACHABLE = "Could not reach Fortlet, so nothing was changed.";

// The memory folder in Settings: turn it on, say where it is, and read, correct or delete every page.
export function SharedMemory({ on, folder }: { on: boolean; folder: string }) {
  const [place, setPlace] = useState(folder), [enabled, setEnabled] = useState(on), [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [pages, setPages] = useState<Page[]>([]), [room, setRoom] = useState(0);
  const load = useCallback(() => loadPages().then((r) => { setPages(r.pages); setRoom(r.room); }, () => setMessage({ ok: false, text: UNREACHABLE })), []);
  useEffect(() => { if (on) void load(); }, [on, load]);

  async function choose(next: boolean) {
    try {
      const problem = await saveMemoryFolder(place, next);
      setMessage(problem ? { ok: false, text: problem } : { ok: true, text: next ? "The memory is on. New chats read it." : "The memory is off. Your notes stay where they are." });
      if (problem) return;
      setEnabled(next);
      if (next) await load(); else setPages([]);
    } catch { setMessage({ ok: false, text: UNREACHABLE }); }
  }

  return (
    <section aria-labelledby="memory-folder" className="flex flex-col gap-3 text-sm">
      <h2 id="memory-folder" className="text-lg font-medium">Memory</h2>
      <p className="text-muted-foreground">Plain notes about you and your projects that Claude reads when a chat starts, whichever Claude account you use. Say &quot;remember this&quot; in a chat to add one. Claude asks before it keeps anything you did not ask for. ChatGPT, Gemini, Grok and open models are not given these notes.</p>
      <label className="flex flex-col gap-1">
        <span className="font-medium">Folder for the notes</span>
        <Input value={place} onChange={(e) => setPlace(e.target.value)} />
        <span className="text-muted-foreground">A folder of its own, for example inside your Obsidian vault. Fortlet reads and writes nothing outside it.</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => choose(true)}>{enabled ? "Use this folder" : "Turn memory on"}</Button>
        {enabled && <Button variant="outline" onClick={() => choose(false)}>Turn off</Button>}
        {message && <p role="status" className={message.ok ? "text-muted-foreground" : "text-destructive"}>{message.text}</p>}
      </div>
      {pages.map((p) => <NotePage key={p.name} page={p} room={room} reload={load} />)}
    </section>
  );
}

function NotePage({ page, room, reload }: { page: Page; room: number; reload: () => Promise<void> }) {
  const [typed, setTyped] = useState<string>(), [problem, setProblem] = useState(""), [sure, setSure] = useState(false), [busy, setBusy] = useState(false);
  const text = typed ?? page.text, title = page.name.replace(/\.md$/, "");
  async function act(work: () => Promise<string | null>) {
    setBusy(true);
    try {
      const no = await work();
      setProblem(no ?? "");
      setSure(false);
      if (!no) setTyped(undefined);
      await reload(); // after a refusal the box keeps what was typed, and the note as it is now is shown under it
    } catch { setProblem(UNREACHABLE); } finally { setBusy(false); }
  }
  return (
    <details className="rounded-xl border p-3" open={page.name === "About me.md"}>
      <summary className="cursor-pointer font-medium">{title}</summary>
      {page.problem ? <p className="mt-2 text-destructive">{page.problem}</p> : (
        <>
          <Textarea aria-label={title} className="mt-2 max-h-72" value={text} onChange={(e) => setTyped(e.target.value)} />
          <p className={`mt-1 ${text.length > room ? "text-destructive" : "text-muted-foreground"}`}>{text.length} of {room} characters</p>
          {problem && <p role="alert" className="mt-1 text-destructive">{problem}</p>}
          {problem && typed !== undefined && typed !== page.text && <pre aria-label="The note as it is now" className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-2 text-xs">{page.text || "(empty)"}</pre>}
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={busy || typed === undefined || typed === page.text} onClick={() => act(() => savePage(page.name, text, page.version))}>Save</Button>
            {page.version && <Button size="sm" variant="outline" disabled={busy} onClick={() => (sure ? act(() => removePage(page.name, page.version)) : setSure(true))}>{sure ? "Really delete this note?" : "Delete"}</Button>}
          </div>
        </>
      )}
    </details>
  );
}
