import { existsSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { getArtifact } from "@/lib/db/queries";
import { dataDir } from "@/lib/data-dir";

// Serves an image a handoff produced, or a file the user attached. Add ?download=1 to save it instead of showing it.
export async function GET(req: Request, ctx: RouteContext<"/api/artifacts/[id]">) {
  const { id } = await ctx.params;
  const file = getArtifact(id);
  // Only files inside this app's data folder are ever served.
  if (!file || !resolve(file.path).startsWith(dataDir() + sep) || !existsSync(file.path)) {
    return new Response("Not found", { status: 404 });
  }
  const headers: Record<string, string> = {
    "Content-Type": file.mime,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=31536000, immutable", // a saved file never changes
  };
  // Only plain pictures are ever shown in the page. Anything else (an attached web page or script, say)
  // is handed over as a download, so it can never run with this app's access.
  const picture = ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.mime);
  if (!picture || new URL(req.url).searchParams.has("download")) {
    const name = file.name?.replace(/[^\w .()-]/g, "_") || `fortlet-${file.kind}-${id.slice(0, 8)}${extname(file.path)}`;
    headers["Content-Disposition"] = `attachment; filename="${name}"`;
  }
  return new Response(readFileSync(file.path), { headers });
}
