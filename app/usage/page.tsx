import { UsageHistory, WORK } from "@/components/usage-history";
import { claudeBudgetState, grokSpend, openSpend } from "@/lib/budget/caps";
import { usageSince } from "@/lib/db/queries";
import { claudeRunsOn, cycleStart, grokCap, openCap, openPlace } from "@/lib/settings";

const NAMES: Record<string, string> = Object.fromEntries(WORK.map((w) => [w.key, w.label]));
const money = (n: number) => `$${n.toFixed(2)}`;
const duration = (seconds: number | null) => (seconds == null ? "n/a" : seconds < 60 ? `${Math.round(seconds)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`);

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {note && <p className="mt-1 text-sm text-muted-foreground">{note}</p>}
    </div>
  );
}

// Spend against a limit. The fill colour says how close it is, the words say it too.
function Meter({ label, spent, limit, note }: { label: string; spent: number; limit: number; note: string }) {
  const share = limit > 0 ? spent / limit : spent > 0 ? 1 : 0;
  const tone = share >= 1 ? ["bg-red-500", "bg-red-500/20", "At the limit"] : share >= 0.8 ? ["bg-amber-500", "bg-amber-500/20", "Close to the limit"] : ["bg-emerald-500", "bg-emerald-500/20", "Within the limit"];
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-sm">{tone[2]}</p>
      </div>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{money(spent)} <span className="text-base font-normal text-muted-foreground">of {money(limit)}</span></p>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(spent, limit)} aria-valuetext={`${money(spent)} of ${money(limit)}`} className={`mt-3 h-2 overflow-hidden rounded-full ${tone[1]}`}>
        <div className={`h-full rounded-full ${tone[0]}`} style={{ width: `${Math.min(100, share * 100)}%` }} />
      </div>
      <p className="mt-2 text-sm text-muted-foreground">{note}</p>
    </div>
  );
}

export default async function UsagePage({ searchParams }: PageProps<"/usage">) {
  const { days, back } = await searchParams;
  const since = cycleStart();
  const usage = usageSince(since);
  const claude = claudeBudgetState(), own = claudeRunsOn() === "own";
  const handoffs = usage.handoffs.filter((h) => !["council", "project", "question", "memory"].includes(h.provider)); // these rows are only an approval, a question or a saved note
  const finished = handoffs.filter((h) => h.averageSeconds != null);
  const done = finished.reduce((n, h) => n + h.done, 0);
  const average = done ? finished.reduce((n, h) => n + h.averageSeconds! * h.done, 0) / done : null;
  const started = new Date(since).toLocaleDateString([], { month: "long", day: "numeric" });

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-8 pl-14 md:pl-4">
        <h1 className="text-2xl font-semibold">Usage</h1>

        <UsageHistory days={days === "7" ? 7 : 30} back={Math.min(1000, Math.max(0, Math.floor(Number(back)) || 0))} />

        <div className="border-t pt-8">
          <h2 className="text-xl font-semibold">This billing cycle</h2>
          <p className="mt-1 text-sm text-muted-foreground">Since {started}. Change the start day in Settings.</p>
        </div>

        <section aria-labelledby="claude-usage" className="flex flex-col gap-3">
          <h2 id="claude-usage" className="text-lg font-medium">Claude</h2>
          <Tile label="Answers" value={String(usage.answers)} note={own ? "Claude now runs through your own Claude Code. That has no price per answer: your plan's limits are what counts." : "Billed to your own Anthropic API key."} />
          {(!own || claude.spent > 0) && <Meter label="Claude spend" spent={claude.spent} limit={claude.budget} note="At 80% new chats start on Sonnet. At 100% new messages to Claude are blocked until you raise the budget." />}
        </section>

        <section aria-labelledby="handoff-usage" className="flex flex-col gap-3">
          <h2 id="handoff-usage" className="text-lg font-medium">Handoffs</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Meter label="Grok paid API spend" spent={grokSpend()} limit={grokCap()} note="Only Grok jobs that go through the paid xAI API. A call that would pass the cap asks you first or is blocked. A stopped call counts as a high estimate." />
            {(openPlace() === "huggingface" || openSpend() > 0) && <Meter label="Open model spend on Hugging Face" spent={openSpend()} limit={openCap()} note="A call that could pass the cap asks you first, or is blocked. A stopped call counts as a high estimate." />}
            <Tile label="Average handoff time" value={duration(average)} note={done ? `Across ${done} finished handoff${done === 1 ? "" : "s"}.` : "No finished handoffs yet this cycle."} />
          </div>
          {handoffs.length === 0 ? (
            <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No handoffs yet this cycle. They show up here once Claude brings in ChatGPT, Gemini or Grok.</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr className="border-b">
                    <th scope="col" className="px-3 py-2 font-medium">Provider</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Handoffs</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Done</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Failed</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Out of quota</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Average time</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Paid API</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {handoffs.map((h) => (
                    <tr key={h.provider} className="border-b last:border-0">
                      <th scope="row" className="px-3 py-2 text-left font-medium">{NAMES[h.provider] ?? h.provider}</th>
                      <td className="px-3 py-2 text-right">{h.total}</td>
                      <td className="px-3 py-2 text-right">{h.done}</td>
                      <td className="px-3 py-2 text-right">{h.failed}</td>
                      <td className="px-3 py-2 text-right">{h.quotaHits}</td>
                      <td className="px-3 py-2 text-right">{duration(h.averageSeconds)}</td>
                      <td className="px-3 py-2 text-right">{money(h.apiSpend)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-labelledby="quota-events" className="flex flex-col gap-3">
          <h2 id="quota-events" className="text-lg font-medium">Times a provider ran out of quota</h2>
          {usage.quotaEvents.length === 0 ? (
            <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">None this cycle.</p>
          ) : (
            <ul className="divide-y rounded-xl border text-sm">
              {usage.quotaEvents.map((e, i) => (
                <li key={i} className="px-3 py-2">
                  <span className="font-medium">{NAMES[e.provider] ?? e.provider}</span>{" "}
                  <span className="text-muted-foreground">{e.at ? new Date(e.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}</span>
                  {e.error && <p className="mt-0.5 break-words text-muted-foreground">{e.error}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
