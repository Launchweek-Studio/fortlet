"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, GripVertical, MoreHorizontal, Plus, X } from "lucide-react";
import { BANNER_TONE, useFreshOnReturn } from "@/components/notices";
import { Chat, type ChatMessage } from "@/components/chat";
import { ChatMark } from "@/components/chat-mark";
import { useMarks } from "@/components/live";
import { ProviderDots } from "@/components/provider-dots";
import { SavedLayouts } from "@/components/saved-layouts";
import { activate, arrange, closePanel, DRAG_CHAT, DRAG_PANEL, drop, forgetChats, grow, nextTo, openNew, resizeBy, setPanelChat, setRoom, useSideBySide, type Target } from "@/components/side-by-side-state";
import { SideBySideSwitch } from "@/components/side-by-side-switch";
import { toast } from "@/components/toaster";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Banner } from "@/lib/budget/caps";
import type { HandoffCard } from "@/lib/db/queries";
import { dividerOf, GAP, panelsOf, place, READY_MADE, SMALLEST, type Divider, type Layout, type Panel, type Side } from "@/lib/layout";
import type { ModelLists } from "@/lib/mentions";
import type { ModelId } from "@/lib/models";
import type { ThinkingLevel } from "@/lib/thinking";
import type { StepView } from "@/lib/undo";
import { cn } from "@/lib/utils";

const SIDES: { side: Side; word: string; Icon: typeof ArrowLeft }[] = [
  { side: "left", word: "left", Icon: ArrowLeft }, { side: "right", word: "right", Icon: ArrowRight }, { side: "up", word: "up", Icon: ArrowUp }, { side: "down", word: "down", Icon: ArrowDown },
];
const titleOf = (p: Panel, titles: Record<string, string>) => (p.chat ? titles[p.chat] ?? "New chat" : "Empty panel");

function rearrangeAll(shape: Layout) {
  const lost = arrange(shape);
  if (lost === null) return toast("That layout has too few panels for the messages you have not sent yet. Send or clear one first.");
  if (lost) toast(`${lost === 1 ? "One chat no longer has" : `${lost} chats no longer have`} a panel. Nothing was stopped: you find ${lost === 1 ? "it" : "them"} in the sidebar.`, "ok");
}

export function SideBySide({ titles, defaultModel, banners, team, modelChoices }: { titles: Record<string, string>; defaultModel: ModelId; banners: Banner[]; team: string[]; modelChoices: ModelLists }) {
  const state = useSideBySide();
  const area = useRef<HTMLDivElement>(null), canvas = useRef<HTMLDivElement>(null);
  const [room, setSize] = useState<{ w: number; h: number } | null>(null);
  const [target, setTarget] = useState<Target | null>(null); // where a dragged chat would land
  const [managing, setManaging] = useState(false);
  useFreshOnReturn();

  const ready = !!state?.on;
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => { const size = { w: el.clientWidth, h: el.clientHeight }; setRoom(size); setSize(size); };
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [ready]);

  // A chat that was in the list and no longer is has been deleted, here or in another window.
  const known = useRef(titles);
  useEffect(() => {
    const deleted = Object.keys(known.current).filter((id) => !(id in titles));
    known.current = titles;
    if (deleted.length) forgetChats(deleted);
  }, [titles]);

  // Ctrl+Cmd+arrow goes to the panel on that side. macOS keeps Ctrl+arrow and Ctrl+Shift+arrow for itself, Chrome has Cmd+Option+arrow.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const side = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" } as const)[e.key];
      if (!side || !e.ctrlKey || !e.metaKey || e.shiftKey || e.altKey || !state) return;
      e.preventDefault();
      const next = nextTo(state.active, side);
      if (next) activate(next, true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state]);
  useEffect(() => {
    const over = () => setTarget(null); // also when it was let go somewhere else
    window.addEventListener("dragend", over);
    return () => window.removeEventListener("dragend", over);
  }, []);

  if (!state?.on) return null; // switched off: the sidebar is already on its way to the single chat
  const { layout } = state, panels = panelsOf(layout);
  const narrow = !!room && panels.length > 1 && room.w < 2 * SMALLEST.w + GAP; // no room for two: only the active one
  const placed = room && place(layout, room);

  const under = (e: React.DragEvent): Target | null => {
    const at = canvas.current?.getBoundingClientRect();
    if (!at || !placed) return null;
    const x = e.clientX - at.left, y = e.clientY - at.top;
    const p = narrow ? { panel: { id: state.active }, x: 0, y: 0, w: room.w, h: room.h } : placed.panels.find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h);
    if (!p) return null;
    const dx = (x - p.x) / p.w, dy = (y - p.y) / p.h, edges: [number, Side][] = [[dx, "left"], [1 - dx, "right"], [dy, "up"], [1 - dy, "down"]];
    const [near, side] = edges.sort((a, b) => a[0] - b[0])[0];
    return { panel: p.panel.id, at: near < 0.25 && !narrow ? side : "middle" };
  };
  const ours = (e: React.DragEvent) => e.dataTransfer.types.includes(DRAG_CHAT) || e.dataTransfer.types.includes(DRAG_PANEL);
  const spot = target && placed?.panels.find((p) => p.panel.id === target.panel);

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2 pl-12 md:pl-3">
        <SideBySideSwitch />
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" />}>Layouts <ChevronDown className="text-muted-foreground" /></DropdownMenuTrigger>
          <DropdownMenuContent className="w-56">
            {READY_MADE.map((r) => <DropdownMenuItem key={r.name} onClick={() => rearrangeAll(r.make())}>{r.name}</DropdownMenuItem>)}
            {state.saved.length > 0 && <DropdownMenuSeparator />}
            {state.saved.map((s) => <DropdownMenuItem key={s.name} onClick={() => rearrangeAll(s.layout)}><span className="truncate">{s.name}</span></DropdownMenuItem>)}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setManaging(true)}>Save or edit my layouts…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="ghost" size="sm" onClick={() => openNew("right")}><Plus /> Add a panel</Button>
        {narrow && <p className="text-xs text-muted-foreground">Showing 1 of {panels.length} panels. Make the window wider to see them all.</p>}
        <div className="ml-auto flex items-center gap-2"><ProviderDots /></div>
      </header>
      {banners.length > 0 && (
        <div className="flex flex-col gap-2 px-3 pt-2 text-sm" role="status">
          {banners.map((b) => <p key={b.text} className={`rounded-lg border px-3 py-2 ${BANNER_TONE[b.tone]}`}>{b.text}</p>)}
        </div>
      )}
      <div className="min-h-0 flex-1 p-2">
        <div ref={area} className="h-full overflow-auto">
          <div
            ref={canvas}
            className="relative overflow-hidden"
            style={narrow || !placed ? { width: "100%", height: "100%" } : { width: placed.w, height: placed.h }}
            // In the capture phase, or a message box would swallow a chat that is dropped on it.
            onDragOverCapture={(e) => {
              if (!ours(e)) return;
              e.preventDefault();
              e.stopPropagation();
              const next = under(e);
              setTarget((t) => (t?.panel === next?.panel && t?.at === next?.at ? t : next));
            }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTarget(null); }}
            onDropCapture={(e) => {
              if (!ours(e)) return;
              e.preventDefault();
              e.stopPropagation();
              const to = under(e), dragged = e.dataTransfer.getData(DRAG_PANEL);
              setTarget(null);
              if (to) drop(dragged ? { panel: dragged } : { chat: e.dataTransfer.getData(DRAG_CHAT) }, to);
            }}
          >
            {/* Always in the same order on the page, whatever the arrangement: an element that is moved loses its scroll position and the cursor. */}
            {placed && [...placed.panels].sort((a, b) => (a.panel.id < b.panel.id ? -1 : 1)).map(({ panel: p, x, y, w, h }) => (
              <div key={p.id} hidden={narrow && p.id !== state.active} className="absolute" style={narrow ? { inset: 0 } : { left: x, top: y, width: w, height: h }}>
                <ChatPanel id={p.id} chat={p.chat} active={p.id === state.active} narrow={narrow} layout={layout} titles={titles} defaultModel={defaultModel} team={team} modelChoices={modelChoices} />
              </div>
            ))}
            {placed && !narrow && placed.dividers.map((d) => <Handle key={`${d.split}-${d.index}`} divider={d} />)}
            {spot && target && (
              <div
                className="pointer-events-none absolute z-20 flex items-center justify-center rounded-xl border-2 border-sky-500 bg-sky-500/20 text-sm font-medium"
                style={narrow ? { inset: 0 } : {
                  left: spot.x + (target.at === "right" ? spot.w / 2 : 0), top: spot.y + (target.at === "down" ? spot.h / 2 : 0),
                  width: target.at === "left" || target.at === "right" ? spot.w / 2 : spot.w, height: target.at === "up" || target.at === "down" ? spot.h / 2 : spot.h,
                }}
              >
                <span className="rounded-md bg-popover px-2 py-1 text-popover-foreground shadow">{target.at === "middle" ? "Put it here" : "Put it on this side"}</span>
              </div>
            )}
          </div>
        </div>
      </div>
      {managing && <SavedLayouts onClose={() => setManaging(false)} />}
    </div>
  );
}

// The line between two panels. Drag it, or go to it with Tab and use the arrow keys.
function Handle({ divider: d }: { divider: Divider }) {
  const from = useRef<{ at: number; divider: Divider } | null>(null), [before, after] = d.given.slice(d.index);
  const beside = d.dir === "row", at = (e: PointerEvent) => (beside ? e.clientX : e.clientY);
  const least = Math.round((100 * d.least) / (before + after)), most = Math.round(100 - (100 * d.leastAfter) / (before + after));
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="Resize the panels on both sides"
      aria-orientation={beside ? "vertical" : "horizontal"}
      aria-valuenow={Math.round((100 * before) / (before + after))}
      aria-valuemin={least}
      aria-valuemax={most}
      className={cn("group absolute z-10 flex touch-none items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-sky-500", beside ? "cursor-col-resize" : "cursor-row-resize")}
      style={{ left: d.x, top: d.y, width: d.w, height: d.h }}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = { at: at(e), divider: d }; }}
      onPointerMove={(e) => { const start = from.current; if (start) resizeBy(start.divider, at(e) - start.at); }}
      onLostPointerCapture={() => { from.current = null; }}
      onKeyDown={(e) => {
        const way = { ArrowLeft: beside ? -1 : 0, ArrowRight: beside ? 1 : 0, ArrowUp: beside ? 0 : -1, ArrowDown: beside ? 0 : 1 }[e.key];
        if (!way || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        resizeBy(d, way * 40);
      }}
    >
      <span className={cn("rounded-full bg-border transition-colors group-hover:bg-sky-500 group-focus-visible:bg-sky-500", beside ? "h-10 w-1" : "h-1 w-10")} />
    </div>
  );
}

interface Loaded { key: string; chat: string | null; model?: string; level?: ThinkingLevel | null; council?: string | null; messages: ChatMessage[]; cards: HandoffCard[]; steps: StepView[]; error?: string; carryOn?: boolean }
const empty = (): Loaded => ({ key: crypto.randomUUID(), chat: null, messages: [], cards: [], steps: [] });

const ChatPanel = memo(function ChatPanel({ id, chat, active, narrow, layout, titles, defaultModel, team, modelChoices }: {
  id: string; chat: string | null; active: boolean; narrow: boolean; layout: Layout; titles: Record<string, string>; defaultModel: ModelId; team: string[]; modelChoices: ModelLists;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(() => (chat ? null : empty()));
  const [problem, setProblem] = useState(false);
  const [again, setAgain] = useState(0);
  const here = loaded?.chat ?? null, waiting = !loaded || here !== chat;
  useEffect(() => {
    setProblem(false);
    if (!waiting) return;
    if (!chat) return setLoaded(empty());
    setLoaded(null); // the chat that was here: an old copy of it must not come back
    const controller = new AbortController();
    (async () => {
      const res = await fetch(`/api/conversations/${chat}`, { signal: controller.signal });
      if (res.status === 404) return setPanelChat(id, null); // it was deleted
      if (!res.ok) throw new Error();
      setLoaded({ key: crypto.randomUUID(), chat, ...(await res.json()) });
    })().catch(() => { if (!controller.signal.aborted) setProblem(true); });
    return () => controller.abort();
  }, [id, chat, waiting, again]);

  const mark = useMarks()[chat ?? ""];
  const self = panelsOf(layout).find((p) => p.id === id)!, title = titleOf(self, titles), others = panelsOf(layout).filter((p) => p.id !== id);
  // Closing a panel that is not active leaves the cursor where it was.
  const enter = (e: React.SyntheticEvent) => { if (!(e.target as Element).closest("[data-close]")) activate(id); };
  const start = (
    <div
      draggable
      title="Drag to move this chat"
      className="flex min-w-44 flex-1 cursor-grab items-center gap-1.5 py-1 active:cursor-grabbing"
      onDragStart={(e) => { e.dataTransfer.setData(DRAG_PANEL, id); e.dataTransfer.effectAllowed = "move"; }}
    >
      <GripVertical className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <h2 className={cn("truncate text-sm", active ? "font-semibold" : "font-medium text-muted-foreground")}>{title}</h2>
      <ChatMark mark={mark} />
    </div>
  );
  const end = (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`Panel menu for ${title}`} title="Move, resize, add" />}><MoreHorizontal /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {SIDES.map(({ side, word, Icon }) => { const other = nextTo(id, side); return <DropdownMenuItem key={side} disabled={!other} onClick={() => other && drop({ panel: id }, { panel: other, at: "middle" })}><Icon /> Swap {word}</DropdownMenuItem>; })}
          {others.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Put next to…</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-w-72">
                {others.flatMap((p) => ([["right", "Right of"], ["down", "Below"]] as const).map(([at, word]) => (
                  <DropdownMenuItem key={`${p.id}-${at}`} onClick={() => drop({ panel: id }, { panel: p.id, at })}><span className="truncate">{word} {titleOf(p, titles)}</span></DropdownMenuItem>
                )))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuSeparator />
          {([["Wider", "row", 1], ["Narrower", "row", -1], ["Taller", "column", 1], ["Shorter", "column", -1]] as const).map(([word, dir, way]) => (
            <DropdownMenuItem key={word} closeOnClick={false} disabled={narrow || !dividerOf(layout, id, dir)} onClick={() => grow(id, dir, way)}>{word}</DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => { activate(id); openNew("right"); }}>New chat to the right</DropdownMenuItem>
          <DropdownMenuItem onClick={() => { activate(id); openNew("down"); }}>New chat below</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button data-close variant="ghost" size="icon" aria-label={`Close panel ${title}`} title="Close this panel. The chat carries on and stays in the sidebar." onClick={() => closePanel(id)}><X /></Button>
    </>
  );

  return (
    <section
      data-panel={id}
      aria-label={title}
      aria-current={active || undefined}
      className={cn("h-full overflow-hidden rounded-xl border bg-background [container-type:size]", active ? "border-sky-500 ring-1 ring-sky-500" : "")}
      onFocusCapture={enter}
      onPointerDownCapture={enter}
    >
      {waiting ? (
        <div className="flex h-full flex-col">
          <header className="flex items-center gap-1 border-b px-2 py-1">{start}{end}</header>
          {problem
            ? <div role="alert" className="m-auto p-4 text-center text-sm"><p>This chat could not be loaded. Check that Fortlet is running.</p><Button className="mt-2" size="sm" variant="outline" onClick={() => setAgain(again + 1)}>Try again</Button></div>
            : <p className="m-auto animate-pulse text-sm text-muted-foreground">Loading…</p>}
        </div>
      ) : (
        <Chat
          key={loaded.key}
          conversationId={here ?? undefined}
          initialModel={loaded.model ?? defaultModel}
          initialLevel={loaded.level}
          initialCouncil={loaded.council}
          initialMessages={loaded.messages}
          initialCards={loaded.cards}
          initialSteps={loaded.steps}
          initialError={loaded.error}
          initialCarryOn={loaded.carryOn}
          banners={[]}
          team={team}
          modelChoices={modelChoices}
          panel={{ id, active, start, end, onStarted: (chat) => flushSync(() => { setLoaded((l) => l && { ...l, chat }); setPanelChat(id, chat); }) /* both at once, or the panel would load the chat again */ }}
        />
      )}
    </section>
  );
});
