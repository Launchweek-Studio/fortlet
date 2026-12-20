"use client";

import { Columns2 } from "lucide-react";
import { turnOff, turnOn, useSideBySide } from "@/components/side-by-side-state";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function SideBySideSwitch({ chat = null, className }: { chat?: string | null; className?: string }) {
  const on = useSideBySide()?.on ?? false;
  return (
    <Button variant="outline" size="sm" role="switch" aria-checked={on} title={on ? "Show one chat at a time" : "Show several chats next to each other"} className={cn("rounded-full", className)} onClick={() => (on ? turnOff() : turnOn(chat))}>
      <Columns2 /> Side by side
      <span aria-hidden className={cn("relative ml-0.5 h-3.5 w-6 rounded-full transition-colors", on ? "bg-emerald-600" : "bg-muted-foreground/40")}>
        <span className={cn("absolute left-0.5 top-0.5 size-2.5 rounded-full bg-white transition-transform", on && "translate-x-2.5")} />
      </span>
    </Button>
  );
}
