import { modelChoices } from "@/lib/orchestrator/prompt";
import { levelsOf } from "@/lib/providers/levels";
import { canBePicked } from "@/lib/who-answers";

// The thinking levels of one model, for the menu that picks who answers. Asked only while that menu is open.
export async function GET(req: Request) {
  const model = new URL(req.url).searchParams.get("model") ?? "";
  return Response.json(canBePicked(model, modelChoices()) ? await levelsOf(model) : null);
}
