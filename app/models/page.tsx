import Link from "next/link";
import { ModelLibrary } from "@/components/model-library";
import { activeOpenModel } from "@/lib/orchestrator/prompt";
import { memoryFit } from "@/lib/providers/add-model";
import { RECOMMENDED } from "@/lib/providers/recommended-models";
import { openModel } from "@/lib/settings";

export default function ModelsPage() {
  const now = activeOpenModel(), off = !now && !!openModel(); // off: chosen, but the teammate list turns it off
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-8 pl-14 md:pl-4">
        <div>
          <h1 className="text-2xl font-semibold">Model library</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Open AI models to download to this Mac, for free. They run through Ollama. Pick one to use, then type @open in a chat. Claude still runs the conversation and hands the model its work.
          </p>
        </div>
        {off && <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">@open is off, because the teammate list turns it off or has a mistake. You can change that in <Link href="/settings" className="underline underline-offset-2">Settings</Link>, under Who is good at what.</p>}
        <ModelLibrary recommended={RECOMMENDED.map((m) => ({ ...m, memory: memoryFit(m.size) }))} inUse={now?.place === "mac" ? now.model : ""} />
      </div>
    </div>
  );
}
