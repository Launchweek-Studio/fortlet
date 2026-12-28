"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Activity, BarChart3, ChevronRight, Columns2, FolderOpen, FolderPlus, Library, Menu, MessagesSquare, Moon, MoreHorizontal, Pencil, Plus, Rows2, Search, Settings, Sun, Trash2, X } from "lucide-react";
import { conversationCost, forgetProject, newChatInProject, openMainChat, removeConversation, renameConversation } from "@/app/actions";
import { ChatMark } from "@/components/chat-mark";
import { listenLive, useMarks } from "@/components/live";
import { NewProject, type ProjectItem } from "@/components/projects";
import { DRAG_CHAT, openBeside, openChat, openNew, SIDE_BY_SIDE, useSideBySide } from "@/components/side-by-side-state";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/toaster";
import { Input } from "@/components/ui/input";
import { panelsOf } from "@/lib/layout";
import { cn } from "@/lib/utils";

export interface SidebarItem { id: string; title: string; updatedAt: number; projectId: string | null; helper: boolean /* made by the main chat of its project */ }

const PAGES = [
  { href: "/models", label: "Model library", Icon: Library },
  { href: "/usage", label: "Usage", Icon: BarChart3 },
  { href: "/providers", label: "Providers", Icon: Activity },
  { href: "/settings", label: "Settings", Icon: Settings },
];
const DAY = 86_400_000;
const GROUPS = ["Today", "Yesterday", "Last 7 days", "Older"] as const;
function groupOf(time: number, startOfToday: number) {
  if (time >= startOfToday) return "Today";
  if (time >= startOfToday - DAY) return "Yesterday";
  if (time >= startOfToday - 7 * DAY) return "Last 7 days";
  return "Older";
}

// The helper chats of a project, folded away unless one of them is at work or open: their reports are in the main chat.
function Helpers({ chats, shown, row }: { chats: SidebarItem[]; shown: (c: SidebarItem) => boolean; row: (c: SidebarItem) => React.ReactNode }) {
  const [all, setAll] = useState(false);
  if (!chats.length) return null;
  return (
    <>
      <li><button type="button" aria-expanded={all} className="flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-xs text-muted-foreground hover:bg-sidebar-accent" onClick={() => setAll(!all)}><ChevronRight className={cn("size-3.5 shrink-0", all && "rotate-90")} aria-hidden /> Helper chats ({chats.length})</button></li>
      {chats.filter((c) => all || shown(c)).map(row)}
    </>
  );
}

export function Sidebar({ conversations, projects }: { conversations: SidebarItem[]; projects: ProjectItem[] }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false); // phones only
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; cost: number } | null>(null); // row asking "Delete?", and what that chat spent
  const [dark, setDark] = useState(true);

  useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);
  useEffect(() => setOpen(false), [pathname]);

  // While "Side by side" is on, a chat opens in a panel instead of on a page of its own.
  const panels = useSideBySide(), sideBySide = panels?.on ?? false;
  const activeChat = panels && panelsOf(panels.layout).find((p) => p.id === panels.active)?.chat;
  const current = pathname === SIDE_BY_SIDE ? activeChat : pathname.startsWith("/c/") ? pathname.slice(3) : null;
  const known = panels !== null;
  useEffect(() => { // the switch was flipped, or an old link, a bookmark, the Back button or Fortlet's own address leads to the other way of showing chats
    if (known && !sideBySide && pathname === SIDE_BY_SIDE) router.replace(activeChat ? `/c/${activeChat}` : "/");
    if (!sideBySide || (pathname !== "/" && !pathname.startsWith("/c/"))) return;
    if (pathname !== "/") openChat(pathname.slice(3));
    router.replace(SIDE_BY_SIDE);
  }, [known, sideBySide, pathname, activeChat, router]);
  const toPanels = () => { setOpen(false); if (pathname !== SIDE_BY_SIDE) router.push(SIDE_BY_SIDE); };
  const go = (id: string) => { if (sideBySide) { openChat(id); toPanels(); } else router.push(`/c/${id}`); };
  const goNew = () => { if (sideBySide) { openNew(); toPanels(); } else router.push("/"); };
  // A plain click. With Cmd or the middle button the browser opens a new tab, as everywhere.
  const instead = (act: () => void) => (e: React.MouseEvent) => { if (!sideBySide || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); act(); };

  const marks = useMarks();
  const needMe = Object.values(marks).filter((m) => m !== "working").length;
  // Any chat that starts, ends or gets its name changes this list, and perhaps who pays and the notices above the chat.
  useEffect(() => {
    let wait: ReturnType<typeof setTimeout>, wasLost = false;
    const stop = listenLive((m) => {
      const changed = m.type === "event" ? ["start", "done", "title", "notice", "error"].includes(m.event.type) : m.type === "snapshot" && wasLost;
      if (m.type === "lost") wasLost = true;
      if (m.type === "snapshot") wasLost = false;
      if (!changed) return;
      clearTimeout(wait);
      wait = setTimeout(() => router.refresh(), 100); // several chats at once need one refresh, not one each
    });
    return () => { clearTimeout(wait); stop(); };
  }, [router]);
  // A chat that began between loading this page and connecting is not in the list yet.
  const missing = Object.keys(marks).some((id) => !conversations.some((c) => c.id === id));
  useEffect(() => { if (missing) router.refresh(); }, [missing, router]);

  // Cmd+K (Ctrl+K) jumps to the search box. Cmd+Shift+O starts a new chat.
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "k" && !e.shiftKey) {
        e.preventDefault();
        setOpen(true);
        requestAnimationFrame(() => { searchBox.current?.focus(); searchBox.current?.select(); });
      } else if (key === "o" && e.shiftKey) {
        e.preventDefault();
        goNew();
        if (!sideBySide) document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')?.focus(); // already on a new chat
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, sideBySide, pathname]);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.theme = next ? "dark" : "light";
  }

  async function saveTitle(id: string, title: string) {
    setEditing(null);
    await renameConversation(id, title).catch(() => toast("Could not rename that conversation. Try again."));
  }

  async function askToDelete(id: string) {
    try {
      setDeleting({ id, cost: await conversationCost(id) });
    } catch {
      toast("Could not check what that conversation cost. Try again.");
    }
  }

  async function remove(id: string) {
    setDeleting(null);
    try {
      await removeConversation(id);
      if (pathname === `/c/${id}`) router.push("/");
    } catch {
      toast("Could not delete that conversation. Try again.");
    }
  }

  // --- projects
  const [naming, setNaming] = useState(false); // the New project window is open
  const [closed, setClosed] = useState<string[]>([]); // projects whose chats are folded away
  const [removing, setRemoving] = useState<string | null>(null); // project asking "Remove?"
  const [picking, setPicking] = useState(false); // the Mac's folder window is open
  const goMade = (chat: string) => { router.refresh(); go(chat); };
  async function openAFolder() {
    setPicking(true);
    try {
      const reply = await fetch("/api/open-folder", { method: "POST" }).then((r) => r.json()) as { chat?: string; error?: string };
      if (reply.error) toast(reply.error);
      if (reply.chat) goMade(reply.chat);
    } catch { toast("Could not reach Fortlet. Check that it is running."); } finally { setPicking(false); }
  }
  async function newChatIn(p: ProjectItem) {
    const chat = await newChatInProject(p.id).catch(() => null);
    if (!chat) return toast(`Could not start a chat in ${p.name}. Try again.`);
    setClosed((all) => all.filter((id) => id !== p.id));
    goMade(chat);
  }
  async function mainChatOf(p: ProjectItem) {
    const chat = await openMainChat(p.id).catch(() => null);
    if (chat) goMade(chat);
    else toast(`Could not open the main chat of ${p.name}. Try again.`);
  }
  async function removeFromFortlet(p: ProjectItem) {
    setRemoving(null);
    const problem = await forgetProject(p.id).catch(() => "Could not reach Fortlet. Try again.");
    if (problem) toast(problem);
    else toast(`${p.name} is gone from Fortlet. Its files are still in ${p.folder}`, "ok");
  }

  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const wanted = search.trim().toLowerCase(), fits = (text: string) => text.toLowerCase().includes(wanted);
  const inProjects = projects.map((p) => ({ p, chats: conversations.filter((c) => c.projectId === p.id && (fits(c.title) || fits(p.name))) })).filter((g) => !wanted || g.chats.length || fits(g.p.name));
  const isMain = (c: SidebarItem) => projects.some((p) => p.mainChatId === c.id);
  const loose = conversations.filter((c) => !c.projectId && fits(c.title));
  const shown = [...inProjects.flatMap((g) => g.chats), ...loose]; // in the order of the list

  // One chat in the list, in a project or not.
  const row = (c: SidebarItem) => (
    <li key={c.id} className={cn("group flex items-center rounded-md hover:bg-sidebar-accent", current === c.id && "bg-sidebar-accent")}>
      {editing === c.id ? (
        <Input
          autoFocus
          aria-label="Conversation title"
          defaultValue={c.title}
          className="h-8"
          onFocus={(e) => e.target.select()}
          onBlur={(e) => saveTitle(c.id, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setEditing(null);
          }}
        />
      ) : deleting?.id === c.id && deleting.cost > 0 ? (
        <div className="w-full rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm">
          <p id="delete-cost">
            This chat spent <strong>{deleting.cost < 0.01 ? "less than $0.01" : `$${deleting.cost.toFixed(2)}`}</strong> on API credits. Are you sure you want to delete it?
          </p>
          <p className="mt-1 text-xs text-muted-foreground">You can&apos;t undo this. Anything it spent this month stops counting toward your limit.</p>
          <div className="mt-2 flex gap-1">
            <Button size="xs" variant="destructive" onClick={() => remove(c.id)}>Delete anyway</Button>
            <Button size="xs" variant="ghost" autoFocus aria-describedby="delete-cost" onClick={() => setDeleting(null)}>Keep</Button>
          </div>
        </div>
      ) : deleting?.id === c.id ? (
        <div className="flex w-full items-center gap-1 py-0.5 pl-2 pr-1 text-sm">
          <span className="flex-1">Delete this chat?</span>
          <Button size="xs" variant="destructive" autoFocus onClick={() => remove(c.id)}>Delete</Button>
          <Button size="xs" variant="ghost" onClick={() => setDeleting(null)}>Keep</Button>
        </div>
      ) : (
        <>
          <Link href={`/c/${c.id}`} aria-current={current === c.id ? "true" : undefined} onClick={instead(() => go(c.id))} onDragStart={(e) => e.dataTransfer.setData(DRAG_CHAT, c.id)} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-sm">
            {isMain(c) && <MessagesSquare className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="min-w-0 flex-1 truncate">{c.title}</span>
            <ChatMark mark={marks[c.id]} />
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Options for ${c.title}`}
              className="mr-1 rounded p-1 text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-popup-open:opacity-100"
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent className={sideBySide ? "w-44" : "w-36"}>
              {sideBySide && <DropdownMenuItem onClick={() => { openBeside(c.id, "right"); toPanels(); }}><Columns2 /> Open on the right</DropdownMenuItem>}
              {sideBySide && <DropdownMenuItem onClick={() => { openBeside(c.id, "down"); toPanels(); }}><Rows2 /> Open below</DropdownMenuItem>}
              <DropdownMenuItem onClick={() => setEditing(c.id)}><Pencil /> Rename</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => askToDelete(c.id)}><Trash2 /> Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </li>
  );

  return (
    <>
      <title>{needMe ? `(${needMe}) Fortlet` : "Fortlet"}</title>
      <Button variant="ghost" size="icon" aria-label="Open sidebar" className="fixed left-2 top-2 z-30 md:hidden" onClick={() => setOpen(true)}>
        <Menu />
      </Button>
      {open && <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setOpen(false)} />}
      <aside className={cn(
        "fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r bg-sidebar text-sidebar-foreground transition-transform md:static md:translate-x-0",
        open ? "translate-x-0" : "-translate-x-full",
      )}>
        <div className="flex items-center justify-between p-3">
          <Link href={sideBySide ? SIDE_BY_SIDE : "/"} className="px-1 font-semibold">Fortlet</Link>
          <Button variant="ghost" size="icon" aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} onClick={toggleTheme}>
            {dark ? <Sun /> : <Moon />}
          </Button>
        </div>
        <div className="space-y-2 px-3 pb-2">
          <Button variant="outline" className="w-full justify-start" nativeButton={false} render={<Link href="/" onClick={instead(goNew)} />}>
            <Plus /> New chat <kbd className="ml-auto font-sans text-xs text-muted-foreground">⌘⇧O</kbd>
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="flex-1 justify-start" onClick={() => setNaming(true)}><FolderPlus /> New project</Button>
            <Button variant="outline" size="sm" className="flex-1 justify-start" disabled={picking} title="Work on something you already have on this Mac" onClick={openAFolder}><FolderOpen /> Open a folder</Button>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchBox}
              aria-label="Search conversations"
              placeholder="Search"
              className="pl-8 pr-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && shown[0]) { go(shown[0].id); setSearch(""); } // open the top match
                if (e.key === "Escape") setSearch("");
              }}
            />
            <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-sans text-xs text-muted-foreground">⌘K</kbd>
          </div>
        </div>
        <nav aria-label="Conversations" className="flex-1 overflow-y-auto px-2 pb-3">
          {inProjects.map(({ p, chats }) => {
            const open = !!wanted || !closed.includes(p.id);
            return (
              <section key={p.id} aria-label={`Project ${p.name}`} className="mt-3">
                <div className="group flex items-center">
                  <h2 className="min-w-0 flex-1">
                    <button type="button" aria-expanded={open} title={p.folder} className="flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-sm font-medium hover:bg-sidebar-accent" onClick={() => setClosed((all) => (open ? [...all, p.id] : all.filter((id) => id !== p.id)))}>
                      <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground", open && "rotate-90")} aria-hidden /> <span className="truncate">{p.name}</span>
                    </button>
                  </h2>
                  <button type="button" aria-label={`New chat in ${p.name}`} title="New chat in this project" className="rounded p-1 text-muted-foreground hover:text-foreground" onClick={() => newChatIn(p)}><Plus className="size-4" /></button>
                  <DropdownMenu>
                    <DropdownMenuTrigger aria-label={`Options for project ${p.name}`} className="mr-1 rounded p-1 text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-popup-open:opacity-100"><MoreHorizontal className="size-4" /></DropdownMenuTrigger>
                    <DropdownMenuContent className="w-48"><DropdownMenuItem onClick={() => setRemoving(p.id)}><X /> Remove from Fortlet…</DropdownMenuItem></DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {removing === p.id && (
                  <div className="my-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm">
                    <p id="remove-project">Remove {p.name} from Fortlet? Your files stay in the folder and its chats stay in this list. The copies for undo are deleted, so nothing in it can be undone any more.</p>
                    <div className="mt-2 flex gap-1">
                      <Button size="xs" variant="destructive" onClick={() => removeFromFortlet(p)}>Remove</Button>
                      <Button size="xs" variant="ghost" autoFocus aria-describedby="remove-project" onClick={() => setRemoving(null)}>Keep</Button>
                    </div>
                  </div>
                )}
                {open && (
                  <ul className="pl-3">
                    {chats.filter(isMain).map(row)}
                    {!p.mainChatId && !wanted && <li><button type="button" title="One chat for the whole project. It sends out helper chats to do the work" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-sidebar-accent" onClick={() => mainChatOf(p)}><MessagesSquare className="size-4 shrink-0 text-muted-foreground" aria-hidden /> Start a main chat</button></li>}
                    {chats.filter((c) => !isMain(c) && !c.helper).map(row)}
                    {wanted ? chats.filter((c) => c.helper).map(row) : <Helpers chats={chats.filter((c) => c.helper)} shown={(c) => !!marks[c.id] || c.id === current} row={row} />}
                  </ul>
                )}
              </section>
            );
          })}
          {shown.length === 0 && inProjects.length === 0 && (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">{conversations.length ? "No matches" : "No conversations yet"}</p>
          )}
          {GROUPS.map((group) => {
            const items = loose.filter((c) => groupOf(c.updatedAt, startOfToday) === group);
            if (!items.length) return null;
            return (
              <section key={group} className="mt-3">
                <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group}</h2>
                <ul>
                  {items.map(row)}
                </ul>
              </section>
            );
          })}
        </nav>
        <nav aria-label="App pages" className="border-t p-2">
          {PAGES.map(({ href, label, Icon }) => (
            <Link key={href} href={href} aria-current={pathname === href ? "page" : undefined} className={cn("flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent", pathname === href && "bg-sidebar-accent")}>
              <Icon className="size-4 text-muted-foreground" /> {label}
            </Link>
          ))}
        </nav>
      </aside>
      {naming && <NewProject onClose={() => setNaming(false)} onMade={goMade} />}
    </>
  );
}
