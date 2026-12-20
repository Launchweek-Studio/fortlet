"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { checkModelFile, downloadModel, lookUpModel, saveOpenModel, searchLibrary } from "@/app/settings/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, SELECT } from "@/components/settings-form";
import { toast } from "@/components/toaster";
import type { Download, FoundModel, ReadyModel, SearchResult } from "@/lib/providers/add-model";
import type { ModelChoice } from "@/lib/providers/ollama";
import { RECOMMENDED_LICENCE, type RecommendedModel } from "@/lib/providers/recommended-models";

const gb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
const memoryGb = (bytes: number) => Math.round(bytes / 1024 ** 3); // the way Apple counts memory
const OFFLINE = "Could not reach Fortlet. Try again.";
const LINK = "underline underline-offset-2";
const AMBER = "text-amber-700 dark:text-amber-400";
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase(); // Ollama does not care about capital letters in names
// Whether a file is this size. "x-UD-Q4_0.gguf" is UD-Q4_0 and not Q4_0, and "x-IQ4_XS.gguf" is not Q4_XS. The size can also be the whole file name.
const isSize = (file: string, size: string) => new RegExp(`(^|[-._/])(?<!(^|[-._/])UD-)${size.replaceAll(".", "\\.")}(\\.gguf)?$`, "i").test(file);
const repoOf = (name: string) => /^hf\.co\/(.+):/i.exec(name)?.[1] ?? "";
const DOWNLOAD = "/api/model-download";

type Asked<T> = { value: T } | { error: string };
// Asks Fortlet one thing at a time and keeps either its problem or what it is busy with. An answer that arrives after a newer question is thrown away.
function useSteps() {
  const [busy, setBusy] = useState(""), [problem, setProblem] = useState("");
  const latest = useRef(0);
  async function step<T>(doing: string, ask: () => Promise<Asked<T>>, then: (value: T) => void) {
    const mine = ++latest.current;
    setBusy(doing);
    setProblem("");
    const r = await ask().catch(() => ({ error: OFFLINE }));
    if (mine !== latest.current) return;
    setBusy("");
    if ("error" in r) setProblem(r.error);
    else then(r.value);
  }
  return { busy, problem, step };
}
// Always on the page, also when empty: screen readers only read out what changes in a place they already know.
function Steps({ busy, problem, note, again }: { busy: string; problem: string; note?: string; again?: () => void }) {
  return (
    <>
      <div role="status" className="text-sm empty:-mt-3">
        {busy && <p className="animate-pulse text-muted-foreground">{busy}</p>}
        {problem && <p className="text-destructive">{problem}</p>}
        {note && <p>{note}</p>}
      </div>
      {problem && again && <div><Button type="button" variant="outline" size="sm" onClick={again}>Try again</Button></div>}
    </>
  );
}

// Makes a model the one behind @open.
function UseModel({ name, inUse, main = false }: { name: string; inUse: string; main?: boolean }) {
  const [saving, startSaving] = useTransition();
  const pressed = useRef(false); // the button makes way for these words, so the focus moves to them
  if (same(name, inUse)) return <span tabIndex={-1} ref={(words) => { if (words && pressed.current) { pressed.current = false; words.focus(); } }} className="inline-flex items-center gap-1 text-sm font-medium text-emerald-700 dark:text-emerald-400"><CircleCheck className="size-4" aria-hidden /> In use as @open</span>;
  return (
    <Button type="button" size="sm" variant={main ? "default" : "outline"} disabled={saving} onClick={() => startSaving(async () => {
      pressed.current = true;
      const r = await saveOpenModel("mac", name).catch(() => ({ ok: false, text: OFFLINE }));
      toast(r.text, r.ok ? "ok" : "error");
    })}>
      {saving ? "Saving…" : "Use this model"}<span className="sr-only"> {name}</span>
    </Button>
  );
}

// A model that is too big can still be downloaded, but nobody should find out afterwards.
function Memory({ ready: r }: { ready: ReadyModel }) {
  if (r.memory === "fits") return <p>It should fit in this Mac&apos;s memory. This is an estimate.</p>;
  if (r.memory === "tight") return <p className={AMBER}>It may be a tight fit in this Mac&apos;s memory, and slow while other apps are open. This is an estimate.</p>;
  return (
    <div role="alert" className="flex gap-3 rounded-xl border-2 border-destructive bg-destructive/10 p-4">
      <TriangleAlert className="size-8 shrink-0 text-destructive" aria-hidden />
      <div className="min-w-0">
        <p className="text-lg font-semibold text-destructive">{r.needs > r.has ? "This model will not fit on this Mac" : "This model is probably too big for this Mac"}</p>
        <p className="mt-1">It needs about <strong>{memoryGb(r.needs)} GB of memory</strong>, and this Mac has <strong>{memoryGb(r.has)} GB</strong> for everything. That is an estimate.</p>
        <p className="mt-1">{r.enoughDisk && !r.installed ? "You can still download it. But expect" : "Expect"} it to fail, to be stopped by the memory safeguard, or to make the whole Mac very slow.</p>
      </div>
    </div>
  );
}

// Everything about one model, and its sizes to choose from. Nothing downloads before Download is pressed.
function Details({ repo, file: first, download, inUse, onDownload }: {
  repo: string; file?: string; download: Download | null; inUse: string; onDownload: (started?: Download) => void;
}) {
  const [found, setFound] = useState<FoundModel | null>(null);
  const [file, setFile] = useState("");
  const [ready, setReady] = useState<ReadyModel | null>(null);
  const { busy, problem, step } = useSteps();

  const choose = (name: string) => {
    setFile(name);
    setReady(null);
    if (name) void step("Checking that file…", () => checkModelFile(repo, name), setReady);
  };
  const look = (wanted = first) => {
    void step("Looking it up on Hugging Face…", () => lookUpModel(`https://huggingface.co/${repo}`), (model) => {
      setFound(model);
      const only = model.files.find((f) => f.file === wanted) ?? (model.files.length === 1 ? model.files[0] : undefined);
      choose(only?.file ?? "");
    });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => look(), [repo, first]);
  // The download that has just finished may be this very size: checked again, it can be used right here. Another size stays as it is.
  const done = download?.state === "finished" ? download.name : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready && same(done, ready.name)) choose(file); }, [done]);
  const box = useRef<HTMLDivElement>(null);
  const stay = () => box.current?.focus({ preventScroll: true }); // for a button that goes away or is switched off once pressed
  // Told to the page even when another size was picked meanwhile: the download runs, so it needs its Cancel button.
  const start = () => step("Starting the download…", async () => {
    const r = await downloadModel(repo, file, ready!.size, ready!.sha256);
    onDownload("value" in r ? r.value : undefined); // refused: perhaps another tab is downloading, and then its progress belongs here too
    return r;
  }, () => {});

  const tooBig = ready?.memory === "too big", running = download?.state === "downloading";
  return (
    <div ref={box} tabIndex={-1} className="mt-3 flex flex-col gap-3 border-t pt-3 outline-none">
      {found && (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted-foreground">Page</dt><dd className="break-all"><a href={found.page} target="_blank" rel="noreferrer" className={LINK}>{found.repo}</a></dd>
            <dt className="text-muted-foreground">Uploaded by</dt><dd className="break-all">{found.owner}</dd>
            <dt className="text-muted-foreground">Licence</dt><dd><a href={found.licenceUrl} target="_blank" rel="noreferrer" className={LINK}>{found.licence}</a></dd>
          </dl>
          <Field label="Size" hint={found.files.length > 1 ? "Bigger is more precise, and needs more disk space and memory." : undefined}>
            <select className={SELECT} value={file} onChange={(e) => choose(e.target.value)}>
              {file === "" && <option value="">Choose a size…</option>}
              {found.files.map((f) => <option key={f.file} value={f.file}>{f.label} ({gb(f.size)})</option>)}
            </select>
          </Field>
        </>
      )}
      {ready && (
        <>
          <p>Download: {gb(ready.size)}. Free disk space: {gb(ready.free)}.</p>
          <Memory ready={ready} />
          {ready.installed ? (
            <div className="flex flex-wrap items-center gap-3"><p>It is already on this Mac.</p><UseModel name={ready.name} inUse={inUse} /></div>
          ) : (
            <div className="flex flex-col items-start gap-2">
              {!ready.enoughDisk && <p className="text-destructive">This Mac&apos;s disk has no room for it. Free up some space, then open this again.</p>}
              {running && <p>{same(download.name, ready.name) ? "It is downloading now. The progress is at the top of this page." : "Another model is still downloading. Wait for it, or cancel it first."}</p>}
              <Button type="button" variant={tooBig ? "destructive" : "default"} disabled={!ready.enoughDisk || running || busy !== ""} onClick={() => { stay(); void start(); }}>{tooBig ? "Download anyway" : "Download"} ({gb(ready.size)})</Button>
            </div>
          )}
        </>
      )}
      <Steps busy={busy} problem={problem} again={() => { stay(); look(file || first); }} />
    </div>
  );
}

function Progress({ download: d, inUse }: { download: Download; inUse: string }) {
  const share = d.size ? Math.min(100, Math.floor((d.received / d.size) * 100)) : 0;
  return (
    <section aria-label="Download" tabIndex={-1} className="sticky top-2 z-10 rounded-xl border bg-background p-3 text-sm shadow-lg">
      <p className="break-all font-medium">{d.name || "Starting…"}</p>
      {d.state === "downloading" && (
        <>
          <div role="progressbar" aria-label="Download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share} className="mt-2 h-2 overflow-hidden rounded-full bg-emerald-500/20"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${share}%` }} /></div>
          <div className="mt-2 flex items-center gap-3">
            <p className="tabular-nums text-muted-foreground">{share === 100 ? "Checking the file…" : `${gb(d.received)} of ${gb(d.size)} (${share}%)`}</p>
            <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={(e) => {
              e.currentTarget.closest("section")?.focus(); // this button is about to go away
              void fetch(DOWNLOAD, { method: "DELETE" }).then((r) => { if (!r.ok) throw r; }).catch(() => toast(OFFLINE));
            }}>Cancel</Button>
          </div>
          <p className="mt-1 text-muted-foreground">You can leave this page. The download goes on while Fortlet and Ollama are open.</p>
        </>
      )}
      <div role="status">
        {d.state === "finished" && <p className="mt-1">Downloaded. It is on this Mac now.</p>}
        {d.state === "stopped" && <p className="mt-1">Stopped. The part that arrived stays on the disk for now, so trying again carries on from there.</p>}
        {d.state === "failed" && <p className="mt-1 text-destructive">{d.error}</p>}
      </div>
      {d.state === "finished" && <div className="mt-2"><UseModel name={d.name} inUse={inUse} main /></div>}
    </section>
  );
}

const FIT = {
  fits: <p className="text-muted-foreground">Should fit on this Mac</p>,
  tight: <p className={AMBER}>Tight fit on this Mac</p>,
  "too big": <p className="inline-flex items-center gap-1 font-medium text-destructive"><TriangleAlert className="size-4" aria-hidden /> Too big for this Mac</p>,
};

export function ModelLibrary({ recommended, inUse }: { recommended: (RecommendedModel & Pick<ReadyModel, "memory">)[]; inUse: string }) {
  const [here, setHere] = useState<ModelChoice[] | null>(null); // the models in Ollama
  const [trouble, setTrouble] = useState(""); // with Ollama
  const [open, setOpen] = useState(""); // the one model whose details are shown
  const [text, setText] = useState("");
  const [found, setFound] = useState<{ results: SearchResult[]; wanted?: string } | null>(null);
  const [download, setDownload] = useState<Download | null>(null);
  const { busy, problem, step } = useSteps();

  // Answers can come late, so only the one to the newest question counts.
  const looked = useRef(0);
  const look = () => {
    const turn = ++looked.current, late = () => turn < looked.current;
    return fetch("/api/open-models").then((r) => r.json())
      .then((r: { models?: ModelChoice[]; error?: string }) => { if (late()) return; setHere(r.models ?? null); setTrouble(r.models ? "" : r.error ?? "The list could not be loaded."); })
      .catch(() => { if (!late()) setTrouble("Could not reach Fortlet to load the list."); });
  };

  // A download goes on when this page is closed, so it is asked about when the page opens, and then every second.
  // Here too an answer that is older than what the page shows already is left out.
  const asked = useRef(0), newest = useRef(0);
  const ask = () => {
    const turn = ++asked.current;
    return fetch(DOWNLOAD).then((r) => r.json()).then((now: Download | null) => {
      if (turn < newest.current) return;
      newest.current = turn;
      setDownload((before) => (now?.state === "finished" && !before?.name ? null : now)); // one that finished earlier is in the list by now
    }).then(() => true, () => false);
  };
  const running = download?.state === "downloading";
  useEffect(() => {
    if (!running) return void look(); // when the page opens, and after every download
    const timer = setInterval(ask, 1000);
    return () => clearInterval(timer);
  }, [running]);
  // Coming back to this tab looks again too: Ollama may have been started meanwhile, or another tab may be downloading or may have chosen another model.
  const router = useRouter();
  useEffect(() => {
    void ask();
    const back = async () => { void look(); if (await ask()) router.refresh(); }; // only when Fortlet answers: a failed refresh replaces the page
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [router]);

  const names = here?.map((m) => m.name) ?? [];
  const row = (key: string, m: { title: string; repo: string; file?: string; facts: string; fit?: React.ReactNode; problem?: string }) => {
    const copies = names.filter((n) => same(repoOf(n), m.repo)), sizes = copies.map((n) => n.split(":")[1]);
    // With several sizes here and none of them in use, only the one this row is about may have the button. The others are in the list above.
    const copy = copies.find((n) => same(n, inUse)) ?? (copies.length === 1 ? copies[0] : copies.find((_, i) => m.file && isSize(m.file, sizes[i])));
    const shown = open === key;
    return (
      <li key={key} className="rounded-xl border p-3 text-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-60">
            <h3 className="break-words font-medium">{m.title}</h3>
            <p className="break-words text-muted-foreground">{m.facts}</p>
            {m.fit}
            {m.problem && <p>{m.problem}</p>}
            {copies.length > 0 && <p className="break-words">On this Mac: {sizes.join(", ")}</p>}
          </div>
          {copy && <UseModel name={copy} inUse={inUse} />}
          {!m.problem && (
            <Button type="button" size="sm" variant="outline" aria-expanded={shown} onClick={() => setOpen(shown ? "" : key)}>
              {shown ? "Close" : copies.length ? "Other sizes" : "Get it"}<span className="sr-only"> {m.title}</span>
            </Button>
          )}
        </div>
        {shown && <Details repo={m.repo} file={m.file} download={download} inUse={inUse} onDownload={(started) => { if (!started) return void ask(); newest.current = ++asked.current; setDownload(started); }} />}
      </li>
    );
  };

  return (
    <>
      {download && <Progress download={download} inUse={inUse} />}

      <section aria-labelledby="here" className="flex flex-col gap-3">
        <h2 id="here" className="text-lg font-medium">On this Mac</h2>
        {trouble && <div role="status" className="flex flex-wrap items-center gap-3 text-sm"><p className="text-destructive">{trouble}</p><Button type="button" size="sm" variant="outline" onClick={() => void look()}>Look again</Button></div>}
        {here?.length === 0 && <p className="text-sm text-muted-foreground">No models yet. Get one below.</p>}
        {!!here?.length && (
          <ul className="divide-y rounded-xl border text-sm">
            {here.map((m) => <li key={m.name} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2"><span className="min-w-0 flex-1 basis-60 break-all">{m.name} <span className="text-muted-foreground">{m.note}</span></span><UseModel name={m.name} inUse={inUse} /></li>)}
          </ul>
        )}
      </section>

      <section aria-labelledby="recommended" className="flex flex-col gap-3">
        <div>
          <h2 id="recommended" className="text-lg font-medium">Recommended</h2>
          <p className="mt-1 text-sm text-muted-foreground">Models from well-known makers. Small ones are quick and need little memory. Bigger ones usually give better answers.</p>
        </div>
        <ul className="flex flex-col gap-2">
          {recommended.map((m) => row(`recommended ${m.repo}`, {
            title: m.name, repo: m.repo, file: m.file, fit: FIT[m.memory],
            facts: `Made by ${m.maker} · ${gb(m.size)} · ${RECOMMENDED_LICENCE} licence · ${m.tried ? "Tried in Fortlet" : "Not tried in Fortlet yet"}`,
          }))}
        </ul>
      </section>

      <section aria-labelledby="search" className="flex flex-col gap-3">
        <h2 id="search" className="text-lg font-medium">Search Hugging Face</h2>
        <form role="search" onSubmit={(e) => { e.preventDefault(); if (!text.trim() || busy) return; setFound(null); setOpen(""); void step("Searching…", () => searchLibrary(text), (r) => { setFound(r); if (r.results.length === 1) setOpen(`found ${r.results[0].repo}`); }); }}>
          <Field label="Name or link" hint="Type a name, such as gemma, or paste the address of a model's page. What you type here goes to Hugging Face.">
            <span className="flex gap-2">
              <Input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="gemma" />
              <Button type="submit" variant="outline" disabled={!text.trim() || busy !== ""}>Search</Button>
            </span>
          </Field>
        </form>
        <p className="text-sm text-muted-foreground">Anyone can upload to Hugging Face, and Fortlet does not check these models. Look at who uploaded one before you download it.</p>
        <Steps busy={busy} problem={problem} note={found ? (found.results.length === 0 ? "Nothing found that can chat. Try fewer words." : found.results.length === 1 ? "1 model found." : `${found.results.length} models, most downloaded first.`) : ""} />
        {!!found?.results.length && (
          <ul className="flex flex-col gap-2">
            {found.results.map((m) => row(`found ${m.repo}`, {
              title: m.repo.split("/")[1], repo: m.repo, file: found.wanted, problem: m.problem, fit: m.tooBig ? FIT["too big"] : undefined,
              facts: `Uploaded by ${m.repo.split("/")[0]} · Licence: ${m.licence}${m.downloads === undefined ? "" : ` · ${new Intl.NumberFormat("en-US", { notation: "compact" }).format(m.downloads)} downloads`}`,
            }))}
          </ul>
        )}
      </section>
    </>
  );
}
