"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { Banner } from "@/lib/budget/caps";

// Coming back to this tab: the budget may have changed in another one, and with it the notices on this page.
export function useFreshOnReturn(wanted = true) {
  const router = useRouter();
  useEffect(() => {
    if (!wanted) return;
    // Asked first, because refreshing while Fortlet is closed would replace this page, and what was typed, with the browser's error page.
    const refresh = () => { fetch("/api/chat").then(() => router.refresh(), () => {}); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [router, wanted]);
}

export const BANNER_TONE: Record<Banner["tone"], string> = {
  info: "border-sky-500/40 bg-sky-500/10",
  warn: "border-amber-500/40 bg-amber-500/10",
  stop: "border-destructive/40 bg-destructive/10 text-destructive",
};
