import Link from "next/link";
import { usageHistory } from "@/lib/db/queries";
import { EARLIER_MODELS, MODELS } from "@/lib/models";
import { cn } from "@/lib/utils";

interface Series { key: string; label: string; color: string }

// Each keeps its own colour, whoever else is in the chart. Colours and order were checked for colour blindness, light and dark: check again when changing them.
export const WORK: Series[] = [
  { key: "answers", label: "Claude", color: "bg-[#257de0] dark:bg-[#338ced]" },
  { key: "chatgpt", label: "ChatGPT", color: "bg-[#f47230] dark:bg-[#e76624]" },
  { key: "gemini", label: "Gemini", color: "bg-[#00b894] dark:bg-[#00a888]" },
  { key: "grok", label: "Grok", color: "bg-[#f2a600] dark:bg-[#d28e05]" },
  { key: "open", label: "Open model", color: "bg-[#ee7fac] dark:bg-[#e24d8b]" },
  { key: "claude", label: "Claude (council seat)", color: "bg-[#008a17] dark:bg-[#0aac23]" },
];
const OTHER_MODEL = "other";
const CLAUDE_MODELS: Series[] = [
  ...[...MODELS, ...EARLIER_MODELS].map((m, i) => ({ key: m.id, label: m.label, color: WORK[i].color })),
  { key: OTHER_MODEL, label: "Other or not recorded", color: "bg-neutral-400 dark:bg-neutral-500" },
];

const dayKey = (d: Date) => d.toLocaleDateString("sv-SE"); // 2026-12-20, the way the database writes a day
const shortDay = (d: Date) => d.toLocaleDateString([], { month: "short", day: "numeric" });
// The top of the scale: the first round, even number that fits, so the line halfway is a whole number too.
export function scaleTop(most: number): number {
  for (let ten = 1; ; ten *= 10) for (const n of [2, 4, 6, 10]) if (n * ten >= most) return n * ten;
}
// Local midnights, one more than there are days: the last one is where the period ends. Built from dates, so a clock change cannot shift them.
export const periodDays = (days: number, back: number, now = new Date()) =>
  Array.from({ length: days + 1 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1 - days * (back + 1) + i));

function DailyChart({ title, unit, series, rows, days }: { title: string; unit: string; series: Series[]; rows: { day: string; key: string; count: number }[]; days: Date[] }) {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(`${r.day} ${r.key}`, (counts.get(`${r.day} ${r.key}`) ?? 0) + r.count);
  const totals = series.map((s) => ({ ...s, count: rows.reduce((n, r) => n + (r.key === s.key ? r.count : 0), 0) })).filter((s) => s.count > 0);
  const total = totals.reduce((n, s) => n + s.count, 0);
  const columns = days.map((d) => {
    const parts = totals.map((s) => ({ ...s, count: counts.get(`${dayKey(d)} ${s.key}`) ?? 0 }));
    return { day: dayKey(d), label: shortDay(d), parts, total: parts.reduce((n, p) => n + p.count, 0) };
  });
  const top = scaleTop(Math.max(...columns.map((c) => c.total)));

  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-sm text-muted-foreground">{total.toLocaleString()} {unit}</p>
      </div>
      {total === 0 ? <p className="mt-3 text-sm text-muted-foreground">Nothing in these {days.length} days.</p> : (
        <>
          <div role="img" aria-label={`${title}: ${totals.map((s) => `${s.label} ${s.count}`).join(", ")}. The numbers for each day are in the table below.`} className="mt-5 flex gap-2 text-xs text-muted-foreground">
            <div className="flex h-40 flex-col justify-between text-right tabular-nums">
              {[top, top / 2, 0].map((n) => <span key={n} className="-my-2 leading-4">{n.toLocaleString()}</span>)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="relative h-40">
                <div className="absolute inset-0 flex flex-col justify-between">{[0, 1, 2].map((n) => <div key={n} className="border-t" />)}</div>
                <div className="absolute inset-0 flex">
                  {columns.map((c, i) => (
                    <div key={c.day} className="group relative flex min-w-0 flex-1 items-end justify-center px-px hover:bg-muted/60">
                      <div className="flex w-full max-w-6 flex-col-reverse gap-0.5 overflow-hidden rounded-t" style={{ height: `${(c.total / top) * 100}%` }}>
                        {c.parts.map((p) => p.count > 0 && <div key={p.key} className={p.color} style={{ flex: `${p.count} 0 0` }} />)}
                      </div>
                      <div className={cn("pointer-events-none absolute top-0 z-10 hidden w-max rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-md group-hover:block", i < columns.length / 2 ? "left-full" : "right-full")}>
                        <p className="mb-1 text-muted-foreground">{c.label}</p>
                        {c.total === 0 && <p>Nothing</p>}
                        {c.parts.map((p) => p.count > 0 && (
                          <p key={p.key} className="flex items-center gap-2"><span className={cn("h-0.5 w-3", p.color)} /><span className="font-semibold">{p.count}</span><span className="text-muted-foreground">{p.label}</span></p>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="mt-2 flex justify-between">{[0, Math.floor((columns.length - 1) / 2), columns.length - 1].map((i) => <span key={i}>{columns[i].label}</span>)}</div>
            </div>
          </div>
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {totals.map((s) => (
              <li key={s.key} className="flex gap-3">
                <span className={cn("w-1 shrink-0 rounded-full", s.color)} />
                <span className="text-sm"><span className="block text-muted-foreground">{s.label}</span><span className="font-semibold">{s.count.toLocaleString()}</span> <span className="text-muted-foreground">({s.count / total < 0.01 ? "<1" : Math.round((s.count / total) * 100)}%)</span></span>
              </li>
            ))}
          </ul>
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full tabular-nums">
                <thead className="text-muted-foreground"><tr className="border-b"><th scope="col" className="py-1 pr-3 text-left font-medium">Day</th>{totals.map((s) => <th key={s.key} scope="col" className="px-3 py-1 text-right font-medium">{s.label}</th>)}</tr></thead>
                <tbody>{columns.filter((c) => c.total > 0).map((c) => <tr key={c.day} className="border-b last:border-0"><th scope="row" className="whitespace-nowrap py-1 pr-3 text-left font-normal">{c.label}</th>{c.parts.map((p) => <td key={p.key} className="px-3 py-1 text-right">{p.count}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

export function UsageHistory({ days, back }: { days: 7 | 30; back: number }) {
  const edges = periodDays(days, back), period = edges.slice(0, -1);
  const { work, models, topChats, hasEarlier } = usageHistory(edges[0].getTime(), edges[days].getTime());
  const byModel = models.map((m) => ({ ...m, key: CLAUDE_MODELS.some((c) => c.key === m.key) ? m.key! : OTHER_MODEL }));
  const href = (d: number, b: number) => `/usage?days=${d}&back=${b}`;
  const step = "rounded-lg border px-3 py-1.5";

  return (
    <section aria-labelledby="usage-history" className="flex flex-col gap-3">
      <div>
        <h2 id="usage-history" className="text-xl font-semibold">History</h2>
        <p className="mt-1 text-sm text-muted-foreground">{period[0].toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })} to {period[days - 1].toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}. A deleted chat is no longer counted.</p>
      </div>
      <nav aria-label="Period" className="flex flex-wrap items-center gap-2 text-sm">
        {[7, 30].map((d) => <Link key={d} href={href(d, 0)} scroll={false} aria-current={d === days ? "true" : undefined} className={cn(step, d === days ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent")}>{d} days</Link>)}
        <span className="ml-auto flex gap-2">
          {hasEarlier ? <Link href={href(days, back + 1)} scroll={false} className={cn(step, "hover:bg-accent")}>Earlier</Link> : <span aria-disabled="true" className={cn(step, "opacity-50")}>Earlier</span>}
          {back > 0 ? <Link href={href(days, back - 1)} scroll={false} className={cn(step, "hover:bg-accent")}>Later</Link> : <span aria-disabled="true" className={cn(step, "opacity-50")}>Later</span>}
        </span>
      </nav>

      <DailyChart title="Who did the work" unit="answers and handoffs" series={WORK} rows={work} days={period} />
      <DailyChart title="Claude's answers by model" unit="answers" series={CLAUDE_MODELS} rows={byModel} days={period} />

      {topChats.length > 0 && (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <caption className="px-3 pt-3 text-left"><span className="font-medium">Top chats</span> <span className="text-muted-foreground">by Claude tokens, most first. A long chat is read again for every answer, and that counts too.</span></caption>
            <thead className="text-left text-muted-foreground">
              <tr className="border-b">
                <th scope="col" className="px-3 py-2 font-medium">Chat</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Answers</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Handoffs</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Claude tokens</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Paid API</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {topChats.map((c) => (
                <tr key={c.id} className="border-b last:border-0">
                  <th scope="row" className="max-w-64 truncate px-3 py-2 text-left font-medium"><Link href={`/c/${c.id}`} className="hover:underline">{c.title}</Link></th>
                  <td className="px-3 py-2 text-right">{c.answers}</td>
                  <td className="px-3 py-2 text-right">{c.handoffs}</td>
                  <td className="px-3 py-2 text-right">{c.tokens.toLocaleString([], { notation: "compact", maximumFractionDigits: 1 })}</td>
                  <td className="px-3 py-2 text-right">${c.paid.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
