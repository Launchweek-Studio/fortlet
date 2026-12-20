import { BEAT_MS } from "@/lib/live-connection";
import { watch } from "@/lib/orchestrator/agent";

// Everything that happens in every chat, as Server-Sent Events: first a snapshot, then each change.
// One of these serves a whole browser (components/live-worker.ts). Closing it stops nothing: answers keep going.
export async function GET() {
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (data: string) => { try { controller.enqueue(encoder.encode(`data: ${data}\n\n`)); } catch { stop(); } };
      const unwatch = watch((m) => send(JSON.stringify(m)));
      const beat = setInterval(() => send("beat"), BEAT_MS);
      stop = () => { unwatch(); clearInterval(beat); };
    },
    cancel() { stop(); },
  });
  return new Response(body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
}
