"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { Check } from "@/lib/providers/health";
import type { ProviderStatus } from "@/lib/providers/status";

const DOT = { ok: "bg-emerald-500", warn: "bg-amber-500", fail: "bg-red-500" };
const WORD = { ok: "Ready", warn: "Needs a look", fail: "Not working" };
const MARK = { ok: "✓", warn: "!", fail: "✗" };
const MARK_TONE = { ok: "text-emerald-600 dark:text-emerald-400", warn: "text-amber-600 dark:text-amber-400", fail: "text-destructive" };

const Fix = ({ text }: { text: string }) => (
  <p className="mt-1">Fix: <code className="break-words rounded bg-muted px-1 py-0.5">{text}</code></p>
);

export function ProvidersPanel({ initial }: { initial: ProviderStatus[] }) {
  const [status, setStatus] = useState(initial);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [busy, setBusy] = useState<"" | "quick" | "full">("");
  const [error, setError] = useState("");

  async function run(kind: "quick" | "full") {
    setBusy(kind);
    setError("");
    try {
      const res = await fetch(kind === "quick" ? "/api/providers/health?fresh=1" : "/api/providers/health", { method: kind === "quick" ? "GET" : "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Something went wrong (${res.status}).`);
      if (kind === "quick") setStatus(data);
      else { setStatus(data.status); setChecks(data.checks); }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy("");
  }

  return (
    <>
      <ul className="flex flex-col gap-3">
        {status.map((s) => (
          <li key={s.id} className="rounded-xl border bg-card p-4 text-sm">
            <div className="flex items-center gap-2">
              <span className={`size-2.5 rounded-full ${DOT[s.level]}`} aria-hidden />
              <h2 className="text-base font-medium">{s.name}</h2>
              <span className="ml-auto text-muted-foreground">{WORD[s.level]}</span>
            </div>
            <p className="mt-2">{s.detail}</p>
            <p className="mt-1 text-muted-foreground">Runs on: {s.path}</p>
            {s.fix && <Fix text={s.fix} />}
          </li>
        ))}
      </ul>

      <section aria-labelledby="checks" className="flex flex-col gap-3">
        <h2 id="checks" className="text-lg font-medium">Check them</h2>
        <p className="text-sm text-muted-foreground">
          The quick check only asks each tool whether you are signed in, and uses none of your allowances. The full check also sends one tiny real question to Claude, Gemini and Grok. It takes about a minute, costs a fraction of a cent on your Anthropic key (your own Claude Code is only checked for sign-in), and uses a sliver of the Google and Grok plans&apos; allowance. ChatGPT is only checked for sign-in, and an open model of your own is never asked anything.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={busy !== ""} onClick={() => run("quick")}>{busy === "quick" ? "Checking…" : "Quick check"}</Button>
          <Button variant="outline" disabled={busy !== ""} onClick={() => run("full")}>{busy === "full" ? "Running, about a minute…" : "Run full check"}</Button>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {checks && (
          <ul className="divide-y rounded-xl border text-sm" aria-label="Full check results" aria-live="polite">
            {checks.map((c) => (
              <li key={c.name} className="flex gap-3 px-3 py-2">
                <span className={`w-4 shrink-0 text-center font-semibold ${MARK_TONE[c.status]}`} aria-label={WORD[c.status]}>{MARK[c.status]}</span>
                <div className="min-w-0">
                  <p><span className="font-medium">{c.name}</span> <span className="text-muted-foreground">{c.detail}</span></p>
                  {c.fix && <Fix text={c.fix} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
