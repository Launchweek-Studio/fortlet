"use client";

import { startTransition, useActionState } from "react";
import { saveProvidersConfig, saveSettings, type Saved } from "@/app/settings/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MODELS, type ModelId } from "@/lib/models";

export const SELECT = "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export function Result({ saved }: { saved: Saved | null }) {
  if (!saved) return null;
  return <p role="status" className={`text-sm ${saved.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}>{saved.text}</p>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      {hint && <span className="mt-0.5 block text-muted-foreground">{hint}</span>}
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}

// Sent by hand instead of through the form's own action: React resets a form after its action runs, also when nothing was saved.
// That wipes what was typed, and puts a <select> back on the option it had when the page loaded.
const byHand = (action: (data: FormData) => void) => (e: React.FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  const data = new FormData(e.currentTarget);
  startTransition(() => action(data));
};

export function SettingsForm({ values: v }: {
  values: { runsOn: "key" | "own"; budget: number; cap: number; cycleDay: number; model: ModelId; askFirst: boolean; grokPath: "auto" | "api"; vault: string };
}) {
  const [saved, action, saving] = useActionState(saveSettings, null);
  return (
    <form onSubmit={byHand(action)} className="flex flex-col gap-8">
      <section aria-labelledby="claude-settings" className="flex flex-col gap-4">
        <h2 id="claude-settings" className="text-lg font-medium">Claude</h2>
        <Field label="How Claude runs" hint="Fortlet never changes this by itself. Your own Claude Code is the program you installed and signed in to in Terminal. This uses your own Claude plan, and Anthropic could change its rules on this.">
          <select name="claude_runs_on" defaultValue={v.runsOn} className={SELECT}>
            <option value="key">Anthropic API key</option>
            <option value="own">My own Claude Code</option>
          </select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Default model" hint="For new chats. Each chat can still pick its own.">
            <select name="default_model" defaultValue={v.model} className={SELECT}>
              {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </Field>
          <Field label="Monthly budget (USD)" hint="Only for the Anthropic API key, where Claude is paid per message. At 80% new chats start on Sonnet. At 100% new messages are blocked.">
            <Input name="claude_monthly_budget_usd" type="number" min={0} step="any" defaultValue={v.budget} required />
          </Field>
          <Field label="Billing cycle starts on day" hint="Day of the month (1 to 28) when spend counts start over.">
            <Input name="billing_cycle_start_day" type="number" min={1} max={28} step={1} defaultValue={v.cycleDay} required />
          </Field>
        </div>
      </section>

      <section aria-labelledby="handoff-settings" className="flex flex-col gap-4">
        <h2 id="handoff-settings" className="text-lg font-medium">Handoffs</h2>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="ask_before_every_handoff" defaultChecked={v.askFirst} className="mt-1" />
          <span><span className="font-medium">Ask before every handoff</span><span className="block text-muted-foreground">Every handoff waits for your Approve or Deny. When off, you are only asked before a council of three or more, or a paid call that could pass its cap (Grok, or an open model on Hugging Face).</span></span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Grok X search runs on" hint="Automatic tries your Grok plan first and uses the paid API only when the plan cannot do it.">
            <select name="grok_path" defaultValue={v.grokPath} className={SELECT}>
              <option value="auto">Automatic (plan first)</option>
              <option value="api">Paid xAI API only</option>
            </select>
          </Field>
          <Field label="Grok monthly cap (USD)" hint="Paid xAI API spend. A call that would pass it asks you first, or is blocked.">
            <Input name="grok_monthly_cap_usd" type="number" min={0} step="any" defaultValue={v.cap} required />
          </Field>
        </div>
      </section>

      <section aria-labelledby="obsidian-settings" className="flex flex-col gap-4">
        <h2 id="obsidian-settings" className="text-lg font-medium">Obsidian</h2>
        <Field label="Vault folder" hint='"Save to Obsidian" writes notes into a folder named "Fortlet" inside this vault. Empty if you do not use Obsidian.'>
          <Input name="obsidian_vault_path" defaultValue={v.vault} placeholder="~/Documents/My vault" />
        </Field>
      </section>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save settings"}</Button>
        <Result saved={saved} />
      </div>
    </form>
  );
}

export function ProvidersEditor({ yaml, lastReviewed }: { yaml: string; lastReviewed: string }) {
  const [saved, action, saving] = useActionState(saveProvidersConfig, null);
  return (
    <form onSubmit={byHand(action)} className="flex flex-col gap-3" aria-labelledby="providers-file">
      <h2 id="providers-file" className="text-lg font-medium">Who is good at what</h2>
      <p className="text-sm text-muted-foreground">
        This is the file config/providers.yaml. Claude reads it before every message to decide who gets which work. Last reviewed: <span className="text-foreground">{lastReviewed}</span>.
      </p>
      {/* The key shows the saved file after saving: its date may have changed. */}
      <Textarea key={yaml} name="yaml" aria-label="config/providers.yaml" defaultValue={yaml} spellCheck={false} className="min-h-80 font-mono text-xs" />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="reviewed" defaultChecked /> I reviewed it: set &quot;last reviewed&quot; to today</label>
      <div className="flex items-center gap-3">
        <Button type="submit" variant="outline" disabled={saving}>{saving ? "Checking…" : "Check and save"}</Button>
        <Result saved={saved} />
      </div>
    </form>
  );
}
