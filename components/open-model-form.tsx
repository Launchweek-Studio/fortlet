"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { saveOpenModel, type Saved } from "@/app/settings/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Result, SELECT } from "@/components/settings-form";
import type { ModelChoice } from "@/lib/providers/ollama";
import { CREDIT_LINK, LEAVES_THIS_MAC, MEMORY_GUARDS, TOKEN_LINK, type MemoryGuard } from "@/lib/providers/types";
import type { OpenPlace } from "@/lib/settings";

type Place = OpenPlace | "off";
const PLACES: { id: Place; label: string }[] = [
  { id: "off", label: "Off (Fortlet works without it)" },
  { id: "mac", label: "On this Mac, through Ollama (free)" },
  { id: "huggingface", label: "On Hugging Face's servers (costs real money, with your own token)" },
];

// It has its own Save button, so saving anything else on this page can never change the chosen model.
const LINK = "underline underline-offset-2";
export function OpenModelForm({ place: savedPlace, models: savedModels, cap: savedCap, guard: savedGuard, hasToken }: { place: Place; models: Record<OpenPlace, string>; cap: number; guard: MemoryGuard; hasToken: boolean }) {
  const [place, setPlace] = useState(savedPlace);
  const [chosen, setChosen] = useState(savedModels);
  const [cap, setCap] = useState(String(savedCap));
  const [guard, setGuard] = useState<string>(savedGuard);
  const [list, setList] = useState<ModelChoice[] | null>(null); // null while it loads, or when it could not
  const [problem, setProblem] = useState("");
  const [asked, setAsked] = useState(0); // goes up when the user asks for the list again
  const [saved, setSaved] = useState<Saved | null>(null);
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    if (place === "off") return;
    const controller = new AbortController();
    setList(null);
    setProblem("");
    fetch(`/api/open-models?place=${place}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((r: { models?: ModelChoice[]; error?: string }) => (r.models ? setList(r.models) : setProblem(r.error ?? "The list could not be loaded.")))
      .catch(() => { if (!controller.signal.aborted) setProblem("Could not reach Fortlet to load the list."); });
    return () => controller.abort();
  }, [place, asked]);

  const model = place === "off" ? "" : list?.find((m) => m.name.toLowerCase() === chosen[place].toLowerCase())?.name ?? chosen[place], hosted = place === "huggingface";
  const missing = model !== "" && !list?.some((m) => m.name === model); // the saved choice stays, whatever the list says
  return (
    <section aria-labelledby="open-model" className="flex flex-col gap-4">
      <div>
        <h2 id="open-model" className="text-lg font-medium">Open model</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Add one more teammate: an open AI model that you choose, such as Qwen or Gemma. Type @open to use it. Claude still runs the conversation and hands it work, so Claude sees everything it is given.
        </p>
      </div>
      <fieldset className="text-sm">
        <legend className="font-medium">Where it runs</legend>
        {PLACES.map((p) => (
          <label key={p.id} className="mt-1.5 flex items-center gap-2">
            <input type="radio" name="open_place" value={p.id} checked={place === p.id} onChange={() => { setPlace(p.id); setSaved(null); }} /> {p.label}
          </label>
        ))}
      </fieldset>

      {place !== "off" && (
        <div className="flex flex-col gap-2">
          {hosted && (
            <div className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              <p>{LEAVES_THIS_MAC} Each has its own rules about what it keeps.</p>
              <p>
                It costs real money. A free Hugging Face account has no credit, so you have to <a href={CREDIT_LINK} target="_blank" rel="noreferrer" className={LINK}>buy some there</a>.{" "}
                {hasToken ? "Your token (HF_TOKEN) is there." : <>You also need a token: <a href={TOKEN_LINK} target="_blank" rel="noreferrer" className={LINK}>make one on this page</a>, add it to the file .env.local as HF_TOKEN=..., then restart Fortlet.</>}
              </p>
            </div>
          )}
          <Field label="Model" hint={hosted ? "Prices are US dollars per million tokens (pieces of words) read and written, from the dearest company that runs the model." : "Every model in Ollama on this Mac that can chat. Models that run on other computers are left out."}>
            <select className={SELECT} value={model} onChange={(e) => { setChosen({ ...chosen, [place]: e.target.value }); setSaved(null); }}>
              {model === "" && <option value="">Choose a model…</option>}
              {missing && <option value={model}>{model}{list ? " (not in the list any more)" : ""}</option>}
              {list?.map((m) => <option key={m.name} value={m.name}>{m.name}{m.note && ` (${m.note})`}</option>)}
            </select>
          </Field>
          <div className="text-sm" role="status">
            {!list && !problem && <p className="animate-pulse text-muted-foreground">Looking for models…</p>}
            {list?.length === 0 && hosted && <p>Hugging Face offers no models right now. Try again later.</p>}
            {list?.length === 0 && !hosted && <p>Ollama has no chat models yet. Get one in the Model library below, or pick one at <a href="https://ollama.com/library" target="_blank" rel="noreferrer" className={LINK}>ollama.com/library</a> and download it with the command shown there.</p>}
            {problem && <p className="text-destructive">{problem}</p>}
          </div>
          {(list || problem) && <div className="flex items-center gap-3 text-sm"><Button type="button" variant="outline" size="sm" onClick={() => setAsked(asked + 1)}>Look again</Button>{!hosted && <Link href="/models" className={LINK}>Get more models in the Model library</Link>}</div>}
          {hosted && (
            <Field label="Open model monthly cap (USD)" hint="What this model may cost in one billing cycle. A call that could pass it asks you first. With a long text, a dear model or a council it can be blocked instead, and the card says so.">
              <Input type="number" min={0} step="any" value={cap} onChange={(e) => { setCap(e.target.value); setSaved(null); }} />
            </Field>
          )}
          {place === "mac" && (
            <Field label="Memory safeguard" hint="Big models can use up this Mac's memory and make everything slow. While one is working, Fortlet watches how much is free. When it gets too low, the job is stopped and the model is taken out of memory. A job does not start at all while there is already that little free.">
              <select className={SELECT} value={guard} onChange={(e) => { setGuard(e.target.value); setSaved(null); }}>
                {Object.entries(MEMORY_GUARDS).map(([id, g]) => <option key={id} value={id}>{g.name} ({g.free ? `stops when less than ${g.free}% is free for ${g.seconds} seconds` : "never stops a model"})</option>)}
              </select>
            </Field>
          )}
        </div>
      )}

      <div className="flex items-center gap-3">
        <Button type="button" disabled={saving} onClick={() => startSaving(async () => setSaved(await saveOpenModel(place, model, cap, guard).catch(() => ({ ok: false, text: "Not saved. Could not reach Fortlet." }))))}>
          {saving ? "Saving…" : "Save open model"}
        </Button>
        <Result saved={saved} />
      </div>
    </section>
  );
}
