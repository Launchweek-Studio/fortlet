// Runs once per browser, shared by all its tabs and windows. Browsers allow about six connections to one address,
// so with a connection for every chat a few busy chats would freeze Fortlet.
import { applyLive, NOTHING_YET, snapshotOf, type LiveState } from "@/lib/live";
import { connectLive } from "@/lib/live-connection";

const pages = new Set<MessagePort>();
let state: LiveState = NOTHING_YET;

(globalThis as unknown as { onconnect: (e: MessageEvent) => void }).onconnect = (e) => {
  const page = e.ports[0];
  pages.add(page);
  page.onmessage = () => pages.delete(page); // the only thing a page says: it is leaving
  if (state.connected) page.postMessage(snapshotOf(state));
};

connectLive((m) => {
  state = applyLive(state, m);
  for (const page of pages) page.postMessage(m);
});
