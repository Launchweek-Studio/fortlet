import { readFileSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import { OpenModelForm } from "@/components/open-model-form";
import { SharedMemory } from "@/components/shared-memory";
import { ProvidersEditor, SettingsForm } from "@/components/settings-form";
import { getSetting } from "@/lib/db/queries";
import { loadProvidersConfig } from "@/lib/orchestrator/prompt";
import { providerStatus } from "@/lib/providers/status";
import { memoryFolder, memoryOn, suggestedFolder } from "@/lib/shared-memory";
import { askBeforeEveryHandoff, billingCycleStartDay, claudeBudget, claudeRunsOn, grokCap, grokPath, memoryGuard, openCap, openPlace, savedDefaultModel, savedOpenModel } from "@/lib/settings";

const DOT = { ok: "bg-emerald-500", warn: "bg-amber-500", fail: "bg-red-500" };
// Only whether a key is there. A key's value never leaves the server.
const KEYS = [
  { name: "ANTHROPIC_API_KEY", use: "Claude, unless you choose your own Claude Code below" },
  { name: "XAI_API_KEY", use: "Grok through xAI's paid API: X search, and any Grok job while the Grok tool is missing or signed out (optional)" },
  { name: "HF_TOKEN", use: "The open model on Hugging Face's servers (not needed for a model on this Mac)" },
  { name: "OPENAI_API_KEY", use: "Should not be set, so ChatGPT always runs on your ChatGPT plan" },
];

export default async function SettingsPage() {
  const status = await providerStatus();
  let lastReviewed = "unknown";
  try { lastReviewed = loadProvidersConfig().last_reviewed; } catch { /* the editor below shows the file so it can be fixed */ }
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-8 pl-14 md:pl-4">
        <h1 className="text-2xl font-semibold">Settings</h1>

        <section aria-labelledby="logins">
          <h2 id="logins" className="text-lg font-medium">Logins and keys</h2>
          <p className="mt-1 text-sm text-muted-foreground">You sign in to ChatGPT, Gemini, Grok and Claude Code yourself in Terminal. Keys live in the file .env.local and are never shown here.</p>
          <ul className="mt-3 divide-y rounded-xl border text-sm">
            {status.map((s) => (
              <li key={s.id} className="flex items-baseline gap-2 px-3 py-2">
                <span className={`size-2 shrink-0 translate-y-[-1px] rounded-full ${DOT[s.level]}`} aria-hidden />
                <span className="w-20 shrink-0 font-medium">{s.name}</span>
                <span className="min-w-0 text-muted-foreground">{s.detail}{s.fix && <> · Fix: <code className="rounded bg-muted px-1 py-0.5 text-foreground">{s.fix}</code></>}</span>
              </li>
            ))}
            {KEYS.map((k) => {
              const present = !!process.env[k.name]?.trim();
              return (
                <li key={k.name} className="flex items-baseline gap-2 px-3 py-2">
                  <code className="w-44 shrink-0">{k.name}</code>
                  <span className="w-16 shrink-0 font-medium">{present ? "Present" : "Not set"}</span>
                  <span className="min-w-0 text-muted-foreground">{k.use}</span>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-sm"><Link href="/providers" className="underline underline-offset-2">Run the full check on the Providers page</Link></p>
        </section>

        <SettingsForm
          values={{
            runsOn: claudeRunsOn(), budget: claudeBudget(), cap: grokCap(), cycleDay: billingCycleStartDay(),
            model: savedDefaultModel(), askFirst: askBeforeEveryHandoff(), grokPath: grokPath(),
            vault: getSetting("obsidian_vault_path") ?? process.env.OBSIDIAN_VAULT_PATH ?? "",
          }}
        />

        <SharedMemory on={memoryOn()} folder={memoryFolder() || suggestedFolder()} />

        <OpenModelForm place={openPlace()} models={{ mac: savedOpenModel("mac"), huggingface: savedOpenModel("huggingface") }} cap={openCap()} guard={memoryGuard()} hasToken={!!process.env.HF_TOKEN?.trim()} />

        <ProvidersEditor yaml={readFileSync(join(process.cwd(), "config", "providers.yaml"), "utf8")} lastReviewed={lastReviewed} />

      </div>
    </div>
  );
}
