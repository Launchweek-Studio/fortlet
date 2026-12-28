import { activeOpenModel } from "@/lib/orchestrator/prompt";
import { xSearchWorksInCli } from "@/lib/providers/grok";
import { envKey, fullChecks } from "@/lib/providers/health";
import { providerStatus } from "@/lib/providers/status";
import { claudeRunsOn } from "@/lib/settings";

// Quick status for the header dots and the Providers page. Free: no model is called.
export async function GET(req: Request) {
  return Response.json(await providerStatus(new URL(req.url).searchParams.has("fresh")));
}

const g = globalThis as { __fortletDoctorRunning?: boolean };

// The full check, on demand (the "Run full check" button). It makes one tiny real call per provider.
export async function POST() {
  if (g.__fortletDoctorRunning) return Response.json({ error: "A full check is already running." }, { status: 409 });
  g.__fortletDoctorRunning = true;
  try {
    const checks = await fullChecks(envKey, activeOpenModel(), claudeRunsOn());
    if (checks.some((c) => c.name === "Grok X search" && c.status === "ok" && c.detail.includes("Grok CLI (plan"))) xSearchWorksInCli();
    return Response.json({ checks, status: await providerStatus(true) });
  } finally {
    g.__fortletDoctorRunning = false;
  }
}
