// The memory safeguard: stops a model on this Mac before it uses up the memory. It only looks while a model works. How soon it stops is chosen in Settings.
import { runSubprocess } from "./run-subprocess";
import { MEMORY_GUARDS, type MemoryGuard } from "./types";

// How much of this Mac's memory is free, in percent, as macOS itself counts it. NaN when it does not say, and that never stops a job.
export const memory = {
  free: async () => parseInt((await runSubprocess({ cmd: "/usr/sbin/sysctl", args: ["-n", "kern.memorystatus_level"], timeoutMs: 2000 })).stdout, 10),
};

// Looks once a second, and calls back when too little has been free for long enough. A short dip is fine: macOS often makes room by itself.
export function watchMemory(level: MemoryGuard, onLow: () => void): () => void {
  if (level === "off") return () => {};
  const { free, seconds } = MEMORY_GUARDS[level];
  let low = 0;
  const timer = setInterval(async () => {
    const now = await memory.free();
    if (Number.isNaN(now)) return; // a Mac that is short of memory may answer late: that must not start the count again
    low = now < free ? low + 1 : 0;
    if (low === seconds) onLow();
  }, 1000);
  return () => clearInterval(timer);
}
