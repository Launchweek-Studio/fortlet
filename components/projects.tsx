"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Folder } from "lucide-react";
import { forgetWebsites, newProject, setFreedom } from "@/app/actions";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";

export interface ProjectItem { id: string; name: string; folder: string; freedom: "free" | "ask"; sites: string[]; undoBytes: number; mainChatId: string | null }

// Which chat belongs to which project, for every chat on the page. The layout keeps this up to date.
const Projects = createContext<{ projects: ProjectItem[]; chats: Record<string, string> }>({ projects: [], chats: {} });
export const ProjectsOnPage = ({ projects, chats, children }: { projects: ProjectItem[]; chats: Record<string, string>; children: ReactNode }) => <Projects value={{ projects, chats }}>{children}</Projects>;
export function useProjectOf(chat?: string) {
  const { projects, chats } = useContext(Projects);
  return chat ? projects.find((p) => p.id === chats[chat]) : undefined;
}

const LEVELS = [
  { id: "free", name: "Build freely in this folder", note: "Claude changes files and runs commands without asking. A new website still asks once." },
  { id: "ask", name: "Ask me first", note: "Claude asks before each change, command and website." },
] as const;
const size = (bytes: number) => (bytes < 1024 ** 2 ? "less than 1 MB" : bytes < 1024 ** 3 ? `${Math.round(bytes / 1024 ** 2)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`);
const failed = () => toast("That did not get through. Check that Fortlet is running, then try again.");

// At the top of a chat in a project: which project, and how much Claude may do alone.
export function ProjectMenu({ project: p }: { project: ProjectItem }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" className="min-w-0 shrink" aria-label={`Project ${p.name}`} title={p.folder} />}>
        <Folder className="text-muted-foreground" /> <span className="max-w-40 truncate">{p.name}</span>
        <span className="hidden text-muted-foreground sm:inline">{p.freedom === "free" ? "Builds freely" : "Asks first"}</span> <ChevronDown className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-80 max-w-[calc(100vw-1rem)]">
        <DropdownMenuGroup>
          <DropdownMenuLabel>How much Claude may do alone</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={p.freedom} onValueChange={(v) => setFreedom(p.id, v as ProjectItem["freedom"]).catch(failed)}>
            {LEVELS.map((l) => (
              <DropdownMenuRadioItem key={l.id} value={l.id} closeOnClick>
                <span>{l.name}<span className="block text-xs text-muted-foreground">{l.note}</span></span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {p.sites.length > 0 && (
          <DropdownMenuItem onClick={() => forgetWebsites(p.id).then(() => toast("Claude asks again from its next answer on. To cut off this one now, press Stop.", "ok"), failed)}>
            <span>Ask again about websites<span className="block text-xs break-words text-muted-foreground">Allowed now: {p.sites.join(", ")}</span></span>
          </DropdownMenuItem>
        )}
        <p className="px-1.5 py-1 text-xs break-words text-muted-foreground">Folder: {p.folder}<br />Copies for undo take up {size(p.undoBytes)}. Those older than 30 days go after the next answer in this project.</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function NewProject({ onClose, onMade }: { onClose: () => void; onMade: (chat: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(""), [problem, setProblem] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  async function make() {
    setBusy(true);
    const made = await newProject(name).catch(() => ({ error: "Could not reach Fortlet. Check that it is running." }));
    setBusy(false);
    if ("error" in made) return setProblem(made.error);
    dialog.current?.close();
    onMade(made.chat);
  }
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="new-project-title" className="m-auto w-96 max-w-[calc(100vw-2rem)] rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg backdrop:bg-black/50">
      <h2 id="new-project-title" className="text-base font-semibold">New project</h2>
      <p className="mt-1 text-muted-foreground">Fortlet makes a folder for it in &quot;Fortlet projects&quot; in your home folder. Claude can build there, and nowhere else.</p>
      <form className="mt-3" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) void make(); }}>
        <label>What do you want to call it?<Input autoFocus className="mt-1" maxLength={60} placeholder="Plant shop" value={name} onChange={(e) => { setName(e.target.value); setProblem(""); }} /></label>
        {problem && <p role="alert" className="mt-2 text-destructive">{problem}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button type="submit" disabled={!name.trim() || busy}>Make project</Button>
        </div>
      </form>
    </dialog>
  );
}
