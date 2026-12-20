import { hostedModels } from "@/lib/providers/hugging-face";
import { localModels, PlainProblem } from "@/lib/providers/ollama";

// The models Settings offers for the open model, here or on Hugging Face. Free: no model is asked anything, and no token is used.
export async function GET(request: Request) {
  const hosted = new URL(request.url).searchParams.get("place") === "huggingface";
  try {
    return Response.json({ models: await (hosted ? hostedModels : localModels)() });
  } catch (e) {
    return Response.json({ error: e instanceof PlainProblem ? e.message : hosted ? "Hugging Face did not answer. Try again later." : "Ollama did not answer. Restarting it may help." });
  }
}
