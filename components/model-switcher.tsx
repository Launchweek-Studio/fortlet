"use client";

import { lazy, Suspense, useRef, useState, type RefObject } from "react";
import { AiMark } from "@/components/ai-mark";
import { Button } from "@/components/ui/button";
import type { ModelLists } from "@/lib/mentions";
import { CLAUDE_LEVELS, LEVELS, type ThinkingLevel } from "@/lib/thinking";
import { authorLabel, modelLabel, NAMES, whoIs } from "@/lib/who-answers";

export interface Choices {
  model: string; onPick: (model: string) => void;
  level?: ThinkingLevel; onLevel: (level?: ThinkingLevel) => void; // without one it is the model's usual one
  council: string[] | null; onCouncil: (members: string[]) => void; // who sits in the council that every message goes to
  lists: ModelLists; team: string[]; // who Claude can hand work to right now
  onlyClaude: boolean; // in a project
}

// The menu itself is loaded when someone reaches for it, so a chat that is only read or written in does not carry it.
const load = () => import("@/components/model-menu");
const ModelMenu = lazy(load);

// Who answers, in the message box: a small button, and a menu with the AIs, their models, the council and how hard the chosen one thinks.
export function ModelSwitcher({ anchor, onDone, ...choices }: Choices & { anchor: RefObject<HTMLElement | null>; onDone: () => void }) {
  const { model, level, council, lists } = choices;
  const [open, setOpen] = useState(false), [used, setUsed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const author = authorLabel(model, lists), names = council?.map((x) => NAMES[x as keyof typeof NAMES] ?? (x === "grok" ? "Grok" : "Open model")).join(", ");
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="ghost"
        className="min-w-0 gap-2 rounded-full px-3 font-normal aria-expanded:bg-muted"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={council ? `The council answers: ${names}. ${author} compares. Click to change` : `${author} answers. Click to change`}
        onPointerEnter={load}
        onFocus={load}
        onClick={() => { setUsed(true); setOpen(!open); }}
      >
        {council ? <span className="flex shrink-0 gap-1">{council.map((x) => <AiMark key={x} ai={x} />)}</span> : <AiMark ai={whoIs(model)} />}
        <span className="truncate">{council ? "Council" : modelLabel(model, lists) || NAMES[whoIs(model)]}</span>
        {!council && level && level !== (whoIs(model) === "claude" ? CLAUDE_LEVELS.usual : undefined) && <span className="shrink-0 text-muted-foreground">{LEVELS[level]}</span>}
      </Button>
      {used && <Suspense fallback={null}><ModelMenu {...choices} open={open} setOpen={setOpen} button={button} anchor={anchor} onDone={onDone} /></Suspense>}
    </>
  );
}
