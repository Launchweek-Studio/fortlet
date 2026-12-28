"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Popover } from "@base-ui/react/popover";
import { Check, Plus, Search, Star } from "lucide-react";
import { AiMark } from "@/components/ai-mark";
import type { Choices } from "@/components/model-switcher";
import { Button } from "@/components/ui/button";
import type { ModelLists } from "@/lib/mentions";
import { MODELS } from "@/lib/models";
import type { ProviderStatus } from "@/lib/providers/status";
import { CLAUDE_LEVELS, LEVELS, type ModelLevels, type ThinkingLevel } from "@/lib/thinking";
import { authorLabel, modelLabel, NAMES, whoIs, type Who } from "@/lib/who-answers";
import { cn } from "@/lib/utils";

const AIS: Who[] = ["claude", "chatgpt", "gemini"];
const SEATS: Record<string, string> = { ...NAMES, grok: "Grok", open: "Open model" }; // everyone who can sit in the council, in this order
const STARS = "favourite-models";
const readStars = (): string[] => { try { const kept = JSON.parse(localStorage.getItem(STARS) ?? "[]"); return Array.isArray(kept) ? kept.filter((x) => typeof x === "string") : []; } catch { return []; } };
const shortLabel = (model: string, lists: ModelLists) => modelLabel(model, lists) || NAMES[whoIs(model)];

export default function ModelMenu({ open, setOpen, button, anchor, onDone, ...choices }: Choices & {
  open: boolean; setOpen: (open: boolean) => void; button: RefObject<HTMLButtonElement | null>; anchor: RefObject<HTMLElement | null>; onDone: () => void;
}) {
  const chosen = useRef(false);
  const close = () => { chosen.current = true; setOpen(false); };
  useEffect(() => { if (open) chosen.current = false; }, [open]);
  return (
    <Popover.Root
      open={open}
      // A press on the button that opened it closes it there.
      onOpenChange={(next, why) => {
        const on = why.event, itself = (x?: EventTarget | null) => !!x && button.current?.contains(x as Node);
        if (why.reason === "escape-key" || !(itself(on.target) || itself((on as FocusEvent).relatedTarget))) setOpen(next);
      }}
    >
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} side="top" align="end" sideOffset={8} collisionPadding={8} className="z-50">
          <Popover.Popup
            aria-label="Who answers"
            finalFocus={() => { if (chosen.current) onDone(); else button.current?.focus(); return false; }} // after a choice the user goes on writing
            className="@container flex h-96 max-h-(--available-height) w-[min(36rem,calc(100vw-1rem))] sm:h-78 overflow-hidden rounded-3xl border bg-popover text-sm text-popover-foreground shadow-2xl outline-none motion-safe:data-open:animate-in motion-safe:data-open:fade-in-0 motion-safe:data-open:slide-in-from-bottom-1 motion-safe:data-open:duration-150"
          >
            <Menu {...choices} close={close} onPick={(next) => { close(); choices.onPick(next); }} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

// Only there while the menu is open, so it costs nothing at rest.
function Menu({ model, onPick, level, onLevel, council, onCouncil, lists, team, onlyClaude, close }: Choices & { close: () => void }) {
  const id = useId();
  const [place, setPlace] = useState<Who | "stars" | "council">(council ? "council" : whoIs(model));
  const [query, setQuery] = useState("");
  const [stars, setStars] = useState(readStars);
  const [status, setStatus] = useState<ProviderStatus[]>([]);
  const [levels, setLevels] = useState<ModelLevels | null>(whoIs(model) === "claude" ? CLAUDE_LEVELS : null);
  const everyone = Object.keys(SEATS).filter((x) => x === "claude" || team.includes(x));
  const [members, setMembers] = useState(council ?? everyone);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    const controller = new AbortController();
    fetch("/api/providers/health", { signal: controller.signal }).then((r) => r.json()).then(setStatus).catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => { // only the tool itself knows which levels its model has
    if (whoIs(model) === "claude") return setLevels(CLAUDE_LEVELS);
    setLevels(null);
    const controller = new AbortController();
    fetch(`/api/thinking-levels?model=${encodeURIComponent(model)}`, { signal: controller.signal }).then((r) => r.json()).then(setLevels).catch(() => {});
    return () => controller.abort();
  }, [model]);

  const here = (who: Who) => who === "claude" || (!onlyClaude && !!lists[who]);
  const modelsOf = (who: Who): string[] => !here(who) ? [] : who === "claude" ? MODELS.map((m) => m.id) : [who, ...Object.values(lists[who] ?? {}).map((name) => `${who}:${name}`)];
  const trouble = (who: string) => { const s = status.find((x) => x.id === who); return s?.level === "fail" ? s : undefined; };
  const all = AIS.flatMap(modelsOf), words = query.trim().toLowerCase();
  const shown = words ? all.filter((m) => authorLabel(m, lists).toLowerCase().includes(words)) : place === "stars" ? all.filter((m) => stars.includes(m)) : place === "council" ? [] : modelsOf(place);
  const [index, setIndex] = useState(() => Math.max(0, shown.indexOf(model)));
  const at = Math.min(index, shown.length - 1);
  const go = (to: typeof place) => { setPlace(to); setQuery(""); setIndex(Math.max(0, (to === "stars" ? stars : to === "council" ? [] : modelsOf(to)).indexOf(model))); };
  const star = (m: string) => { const next = stars.includes(m) ? stars.filter((x) => x !== m) : [...stars, m]; setStars(next); try { localStorage.setItem(STARS, JSON.stringify(next)); } catch {} };

  function key(e: KeyboardEvent) {
    const quick = e.altKey && !e.metaKey && !e.ctrlKey && /^Digit([1-9])$/.exec(e.code)?.[1];
    if (quick) { e.preventDefault(); const m = shown[Number(quick) - 1]; if (m) onPick(m); }
  }
  function searchKey(e: KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (shown.length) setIndex((at + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length); }
    else if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); if (shown[at]) onPick(shown[at]); }
  }

  const sitting = !words && place === "council";
  // Two is the least there is to compare, so the last two cannot be taken out.
  const seat = (x: string) => { const next = everyone.filter((y) => (y === x ? !members.includes(y) : members.includes(y))); if (next.length < 2) return; setMembers(next); if (council) onCouncil(next); };
  const who = !words && place !== "stars" && place !== "council" ? place : null, wrong = who && trouble(who);
  const railItem = "relative flex size-10 cursor-pointer items-center justify-center rounded-xl text-muted-foreground hover:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring";
  return (
    <div className="flex min-w-0 flex-1" onKeyDown={key}>
      <div className="flex w-14 shrink-0 flex-col items-center gap-1 border-r pb-2">
        <fieldset className="contents">
          <legend className="sr-only">Which AI</legend>
          {(["stars", ...AIS, ...(council || (everyone.length > 1 && !trouble("claude")) ? ["council" as const] : [])] as const).map((x) => {
            const name = x === "stars" ? "Favourites" : x === "council" ? "Council" : NAMES[x], away = x !== "stars" && x !== "council" && (!here(x) || !!trouble(x));
            return (
              <label key={x} title={away ? `${name}, not ready` : name} className={cn(railItem, x === "stars" && "mb-1 h-12 w-full rounded-none border-b hover:bg-transparent hover:text-foreground has-focus-visible:ring-inset", x === "council" && "mt-3 before:absolute before:-top-2 before:h-px before:w-6 before:bg-border")}>
                <input type="radio" name={`${id}-ai`} className="peer sr-only" checked={place === x && !words} onChange={() => go(x)} aria-label={away ? `${name}, not ready` : name} />
                {x === "stars" ? <Star className="size-4.5 peer-checked:fill-current peer-checked:text-foreground" aria-hidden /> : <AiMark ai={x === "council" ? "all" : x} className="size-5" />}
                {away && <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full border border-muted-foreground" />}
                <span aria-hidden className="absolute inset-y-2.5 -right-[9px] w-0.5 rounded-full bg-foreground opacity-0 peer-checked:opacity-100" />
              </label>
            );
          })}
        </fieldset>
        <Link href="/models" aria-label="Add a model of your own" title="Add a model of your own" className="mt-auto flex size-10 items-center justify-center rounded-xl text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"><Plus className="size-4.5" /></Link>
      </div>

      <div className="flex min-w-0 flex-1 flex-col @lg:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <label className="flex h-12 shrink-0 items-center gap-2.5 border-b px-4">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={field}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
            onKeyDown={searchKey}
            placeholder="Search models"
            role="combobox"
            aria-label="Search models"
            aria-expanded
            aria-autocomplete="list"
            aria-controls={`${id}-models`}
            aria-activedescendant={shown[at] ? `${id}-${at}` : undefined}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {sitting ? (
            <fieldset>
              <legend className="sr-only">Who sits in the council</legend>
              {everyone.map((x) => (
                <label key={x} className="flex h-9 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 hover:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring">
                  <input type="checkbox" className="peer sr-only" checked={members.includes(x)} onChange={() => seat(x)} />
                  <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-[5px] border text-transparent peer-checked:border-foreground peer-checked:bg-foreground peer-checked:text-background"><Check className="size-3" strokeWidth={3} /></span>
                  <AiMark ai={x} />
                  <span className="shrink-0">{SEATS[x]}</span>
                  <span className="truncate text-muted-foreground">{trouble(x)?.detail ?? (x === "claude" ? "Sonnet 5.6" : x === "open" ? "" : "its usual model")}</span>
                </label>
              ))}
            </fieldset>
          ) : (
            <>
              {wrong && <Trouble status={wrong} />}
              <ul id={`${id}-models`} role="listbox" aria-label="Models">
                {shown.map((m, i) => (
                  <li
                    key={m}
                    id={`${id}-${i}`}
                    ref={i === at ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                    role="option"
                    aria-selected={m === model}
                    aria-label={`${authorLabel(m, lists)}${m === whoIs(m) ? ", its usual model" : ""}${m === model ? ", answers now" : ""}`}
                    className={cn("group flex h-9 cursor-default items-center gap-2.5 rounded-xl px-2.5", i === at && "bg-accent", wrong && "text-muted-foreground")}
                    onMouseMove={() => i !== at && setIndex(i)}
                    onClick={() => onPick(m)}
                  >
                    <AiMark ai={whoIs(m)} />
                    <span className="truncate">{shortLabel(m, lists)}</span>
                    {m === whoIs(m) && <span className="truncate text-muted-foreground">its usual model</span>}
                    {m === model && <Check className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                    {/* With the keyboard, the star is next to the name of the chosen model. */}
                    <span aria-hidden title={stars.includes(m) ? "Remove from favourites" : "Add to favourites"} className={cn("ml-auto p-1 text-muted-foreground hover:text-foreground", !stars.includes(m) && "opacity-0 group-hover:opacity-100")} onClick={(e) => { e.stopPropagation(); star(m); }}>
                      <Star className={cn("size-3.5", stars.includes(m) && "fill-current")} />
                    </span>
                    {i < 9 && <kbd aria-hidden className="shrink-0 rounded-md bg-foreground/8 px-1.5 font-sans text-xs leading-5 text-muted-foreground">⌥{i + 1}</kbd>}
                  </li>
                ))}
              </ul>
              {!shown.length && <p className="px-2.5 py-2 text-muted-foreground">{words ? "No model has this name." : place === "stars" ? "Nothing here yet. Point at a model and click its star." : onlyClaude ? `In a project only Claude answers. Write ${NAMES[place as Who]} in your message, and Claude hands it the job.` : wrong ? "" : `${NAMES[place as Who]} is not on this Mac yet, or it is turned off. The Providers page shows how to set it up.`}</p>}
              {!shown.length && who && !wrong && !onlyClaude && <Link href="/providers" className="mx-2.5 underline underline-offset-4">Set it up</Link>}
            </>
          )}
        </div>
        {who && who !== "claude" && shown.length > 0 && <p className="shrink-0 px-4.5 pt-2 pb-3 text-xs text-muted-foreground">Answers on its own. Only Claude has the team and approval cards.</p>}
        {/* The Claude account in use gets its line here, under the models of Claude, once Fortlet can hold more than one. */}
      </div>

      <div className="flex shrink-0 flex-col border-t @lg:w-44 @lg:border-t-0 @lg:border-l">
        {sitting ? (
          <>
            <p className="flex h-10 shrink-0 items-center px-4 font-medium @lg:h-12 @lg:border-b" aria-live="polite">Council of {members.length}</p>
            <div className="flex flex-col gap-2 px-4 pb-3 text-muted-foreground @lg:pt-3">
              <p>All get the same question. {whoIs(model) === "claude" ? authorLabel(model, lists) : "Claude"} compares the answers.</p>
              {members.length > 2 && <p>With 3 or more, it asks for your OK first.</p>}
              <Button type="button" size="sm" variant={council ? "outline" : "default"} className={cn("mt-1 self-start", council && "text-foreground")} onClick={() => { if (!council) onCouncil(members); close(); }}>{council ? "Done" : "Ask the council"}</Button>
            </div>
          </>
        ) : <Levels {...{ id, model, lists, levels, level, onLevel, close, starred: stars.includes(model), star: () => star(model) }} />}
      </div>
      </div>
    </div>
  );
}

const Trouble = ({ status }: { status: ProviderStatus }) => (
  <div role="status" className="mb-1.5 rounded-xl bg-muted/60 px-3 py-2.5 text-muted-foreground">
    <p>{status.name}: {status.detail}.</p>
    {status.fix && <p className="mt-0.5 break-words">To fix it: {status.fix}</p>}
    <Link href="/providers" className="mt-1 inline-block text-foreground underline underline-offset-4">Show me how</Link>
  </div>
);

function Levels({ id, model, lists, levels, level, onLevel, close, starred, star }: {
  id: string; model: string; lists: ModelLists; levels: ModelLevels | null; level?: ThinkingLevel; onLevel: Choices["onLevel"]; close: () => void; starred: boolean; star: () => void;
}) {
  const now = level && levels?.all.includes(level) ? level : levels?.usual;
  return (
    <>
      <div className="flex h-10 shrink-0 items-center pr-2 pl-4 @lg:h-12 @lg:border-b">
        <span className="truncate font-medium">{shortLabel(model, lists)}</span>
        <Button type="button" variant="ghost" size="icon-sm" className="ml-auto text-muted-foreground" aria-label={`${shortLabel(model, lists)} is a favourite`} aria-pressed={starred} onClick={star}><Star className={cn("size-3.5", starred && "fill-current")} /></Button>
      </div>
      {levels ? (
        <div role="radiogroup" aria-labelledby={`${id}-thinking`} className="flex flex-wrap gap-x-1 px-2 pb-2 @lg:block @lg:pt-3">
          <p id={`${id}-thinking`} className="px-2.5 pb-1.5 text-xs text-muted-foreground @max-lg:sr-only">Thinking level</p>
          {levels.all.map((l) => (
            <label key={l} className="flex h-8 cursor-pointer items-center rounded-xl px-2.5 hover:bg-accent has-checked:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring @lg:h-9 @lg:has-checked:not-hover:bg-transparent" onClick={(e) => { if (!(e.target instanceof HTMLInputElement)) setTimeout(close); }}>
              {/* The arrow keys move through the levels, so only a click or Enter closes the menu. */}
              <input type="radio" name={`${id}-level`} className="peer sr-only" checked={l === now} onChange={() => onLevel(l === levels.usual ? undefined : l)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); close(); } }} />
              <span className="text-muted-foreground peer-checked:text-foreground">{LEVELS[l]}</span>
              {l === levels.usual && <span className="ml-2 text-xs text-muted-foreground/70 @max-lg:hidden">usual</span>}
              <Check className="ml-auto size-4 opacity-0 peer-checked:opacity-100 @max-lg:hidden" aria-hidden />
            </label>
          ))}
        </div>
      ) : model === whoIs(model) && <p className="px-4 pb-3 text-muted-foreground @lg:pt-3">{NAMES[whoIs(model)]} decides itself which model answers, and how long it thinks.</p>}
    </>
  );
}
