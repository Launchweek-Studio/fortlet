"use client";

import { useSyncExternalStore } from "react";
import { applyLive, NOTHING_YET, snapshotOf, type LiveMessage, type LiveState, type Mark } from "@/lib/live";
import { connectLive } from "@/lib/live-connection";

let state: LiveState = NOTHING_YET;
let started = false;
const listeners = new Set<(m: LiveMessage) => void>();

function receive(m: LiveMessage) {
  state = applyLive(state, m);
  for (const listener of [...listeners]) listener(m);
}

function start() {
  if (started) return;
  started = true;
  let worker: SharedWorker;
  try {
    worker = new SharedWorker(new URL("./live-worker.ts", import.meta.url), { name: "Fortlet live connection" });
  } catch {
    return connectLive(receive); // a browser that has none, or refuses: this tab gets its own connection
  }
  worker.port.onmessage = (e) => receive(e.data);
  worker.onerror = () => { // it could not be loaded
    worker.onerror = worker.port.onmessage = null;
    worker.port.close();
    connectLive(receive);
  };
  window.addEventListener("pagehide", (e) => { if (!e.persisted) worker.port.postMessage("leaving"); });
}

// Hears everything that happens in every chat. Starts with how things are now, as soon as that is known.
export function listenLive(listener: (m: LiveMessage) => void): () => void {
  start();
  listeners.add(listener);
  if (state.connected) listener(snapshotOf(state));
  return () => listeners.delete(listener);
}

// The answer being written in a chat right now, as far as this page knows.
export const runningIn = (conversationId: string) => state.running.get(conversationId);

// What another chat on this page is doing, and its cards. Each changes only when that does, not with every word.
export const useRunningStatus = (conversationId: string) => useSyncExternalStore(listenLive, () => state.running.get(conversationId)?.status, () => undefined);
export const useRunningCards = (conversationId: string) => useSyncExternalStore(listenLive, () => state.running.get(conversationId)?.cards, () => undefined);

const NO_MARKS: Record<string, Mark> = {};
export const useMarks = () => useSyncExternalStore(listenLive, () => state.marks, () => NO_MARKS);
