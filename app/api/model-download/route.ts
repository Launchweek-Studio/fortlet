import { downloadProgress, stopDownload } from "@/lib/providers/add-model";

// The download that runs now, and stopping it. Not server actions: those wait in line, and Cancel must never wait behind a slow search.
export const GET = () => Response.json(downloadProgress());
export function DELETE() {
  stopDownload();
  return new Response(null, { status: 204 });
}
