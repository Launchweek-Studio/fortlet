"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";

type Tone = "error" | "ok";
interface Toast { id: number; text: string; tone: Tone }
const EVENT = "fortlet-toast";

// Shows a short message in the corner of the window. Can be called from any button or handler in the browser.
export function toast(text: string, tone: Tone = "error") {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { text, tone } }));
}

export function Toaster() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = (id: number) => setToasts((all) => all.filter((t) => t.id !== id));
  useEffect(() => {
    let next = 1;
    const show = (e: Event) => {
      const t: Toast = { id: next++, ...(e as CustomEvent<{ text: string; tone: Tone }>).detail };
      setToasts((all) => [...all.slice(-2), t]); // three at most
      setTimeout(() => dismiss(t.id), t.tone === "error" ? 12_000 : 6_000); // errors stay long enough to read
    };
    window.addEventListener(EVENT, show);
    return () => window.removeEventListener(EVENT, show);
  }, []);
  return (
    <div className="pointer-events-none fixed right-4 top-14 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.tone === "error" ? "alert" : "status"}
          className={`pointer-events-auto flex items-start gap-2 rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-lg ${t.tone === "error" ? "border-destructive/50" : "border-emerald-500/40"}`}
        >
          <span className={`mt-1.5 size-2 shrink-0 rounded-full ${t.tone === "error" ? "bg-destructive" : "bg-emerald-500"}`} aria-hidden />
          <p className="min-w-0 flex-1 break-words"><span className="sr-only">{t.tone === "error" ? "Problem: " : "Done: "}</span>{t.text}</p>
          <button type="button" aria-label="Dismiss" className="rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={() => dismiss(t.id)}>
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
