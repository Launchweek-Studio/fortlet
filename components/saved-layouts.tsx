"use client";

import { useEffect, useRef, useState } from "react";
import { deleteLayout, renameLayout, saveLayout, useSideBySide } from "@/components/side-by-side-state";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const kept = (worked: boolean) => { if (!worked) toast("This browser refused to keep that. Its storage may be full or switched off."); return worked; };

// Save the arrangement on screen under a name of the user's own, or rename and delete earlier ones.
export function SavedLayouts({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), saved = useSideBySide()?.saved ?? [];
  const [name, setName] = useState(""), [deleting, setDeleting] = useState<string | null>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const exists = saved.some((s) => s.name === name.trim());
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="layouts-title" className="m-auto w-96 max-w-[calc(100vw-2rem)] rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg backdrop:bg-black/50">
      <h2 id="layouts-title" className="text-base font-semibold">My layouts</h2>
      <p className="mt-1 text-muted-foreground">A layout remembers the panels and their sizes, not the chats in them. It is kept in this browser.</p>
      <form className="mt-3 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim() && kept(saveLayout(name.trim()))) { toast(`Saved as "${name.trim()}".`, "ok"); setName(""); } }}>
        <label className="flex-1">Name for the layout on screen<Input className="mt-1" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <Button type="submit" disabled={!name.trim()}>{exists ? "Replace" : "Save"}</Button>
      </form>
      {saved.length > 0 && (
        <ul className="mt-4 flex max-h-64 flex-col gap-2 overflow-y-auto p-1">
          {saved.map((s) => (
            <li key={s.name} className="flex items-center gap-2">
              {deleting === s.name ? (
                <>
                  <span className="min-w-0 flex-1 truncate">Delete &quot;{s.name}&quot;?</span>
                  <Button size="sm" variant="destructive" autoFocus onClick={() => { kept(deleteLayout(s.name)); setDeleting(null); }}>Delete</Button>
                  <Button size="sm" variant="ghost" onClick={() => setDeleting(null)}>Keep</Button>
                </>
              ) : (
                <>
                  <Input
                    aria-label={`Rename ${s.name}`}
                    maxLength={60}
                    defaultValue={s.name}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
                    onBlur={(e) => {
                      const to = e.target.value.trim();
                      if (to === s.name) return;
                      if (!to || saved.some((o) => o.name === to)) { e.target.value = s.name; if (to) toast(`There is already a layout called "${to}".`); return; }
                      if (!kept(renameLayout(s.name, to))) e.target.value = s.name;
                    }}
                  />
                  <Button size="sm" variant="ghost" aria-label={`Delete ${s.name}`} onClick={() => setDeleting(s.name)}>Delete</Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end"><Button variant="outline" onClick={() => dialog.current?.close()}>Done</Button></div>
    </dialog>
  );
}
