import type { LiveMessage } from "./live";

const TRY_AGAIN_MS = 1000;
export const BEAT_MS = 15_000; // how often the server says it is still there
const SILENT_MS = 3 * BEAT_MS; // a Mac that slept can leave a dead connection that never reports an error

// Keeps one connection to Fortlet open for good. Each new one starts with a snapshot, so nothing is missed.
export function connectLive(receive: (m: LiveMessage) => void) {
  const source = new EventSource("/api/live");
  let silence: ReturnType<typeof setTimeout>;
  const again = () => {
    source.close();
    clearTimeout(silence);
    receive({ type: "lost" });
    setTimeout(() => connectLive(receive), TRY_AGAIN_MS);
  };
  const heard = () => { clearTimeout(silence); silence = setTimeout(again, SILENT_MS); };
  source.onerror = again;
  source.onmessage = (e) => {
    heard();
    if (e.data !== "beat") receive(JSON.parse(e.data));
  };
  heard();
}
