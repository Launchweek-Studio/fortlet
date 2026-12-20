"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { ProviderStatus } from "@/lib/providers/status";

const DOT = { ok: "bg-emerald-500", warn: "bg-amber-500", fail: "bg-red-500" };
const WORD = { ok: "ready", warn: "needs a look", fail: "not working" };

// One small dot per provider in the header: green ready, yellow degraded, red down or signed out.
export function ProviderDots() {
  const [status, setStatus] = useState<ProviderStatus[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/providers/health", { signal: controller.signal }).then((r) => r.json()).then(setStatus).catch(() => {});
    return () => controller.abort();
  }, []);
  if (!status) return <span className="h-2 w-14 animate-pulse rounded-full bg-muted" aria-label="Checking providers" />;
  return (
    <Link href="/providers" className="flex items-center gap-1.5 rounded-full px-1.5 py-2" aria-label={`Provider status: ${status.map((s) => `${s.name} ${WORD[s.level]}`).join(", ")}. Open the Providers page.`}>
      {status.map((s) => <span key={s.id} title={`${s.name}: ${s.detail}`} className={`size-2 rounded-full ${DOT[s.level]}`} />)}
    </Link>
  );
}
