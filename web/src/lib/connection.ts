import { KERNEL_URL } from "./runtimeConfig";

/** Is Friday's server reachable? (2026-12-03: after an Update the routing
 * pointed at a removed container and every page showed "network or CORS
 * problem" with no way back but a manual reload.) A failed request reports
 * here; this then checks the kernel's /healthz on its own, 3 s apart at
 * first and backing off to 30 s, and says so the moment it answers, so
 * pages reload their data by themselves. */
export type Connection = { status: "ok" | "offline" | "down"; nextCheckAt: number | null; generation: number };

let state: Connection = { status: "ok", nextCheckAt: null, generation: 0 };
const listeners = new Set<(c: Connection) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;

function set(next: Partial<Connection>) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn(state));
}

export function connection(): Connection {
  return state;
}

export function onConnection(fn: (c: Connection) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** A request got no answer at all. Starts the checks (once). */
export function reportUnreachable(): void {
  if (state.status !== "ok") return;
  attempt = 0;
  set({ status: navigator.onLine === false ? "offline" : "down" });
  schedule(3000);
}

/** A request got an answer: if Friday was unreachable, it's back. */
export function reportReachable(): void {
  if (state.status === "ok") return;
  if (timer) clearTimeout(timer);
  timer = null;
  set({ status: "ok", nextCheckAt: null, generation: state.generation + 1 });
}

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  set({ nextCheckAt: Date.now() + ms });
  timer = setTimeout(() => void checkNow(), ms);
}

/** Ask the kernel now (the banner's "Try now", and the timer). */
export async function checkNow(): Promise<void> {
  if (state.status === "ok") return;
  try {
    const res = await fetch(`${KERNEL_URL}/healthz`, { cache: "no-store" });
    if (res.ok) return reportReachable();
  } catch {
    // still unreachable
  }
  attempt += 1;
  set({ status: navigator.onLine === false ? "offline" : "down" });
  schedule(Math.min(30_000, 3000 * 2 ** Math.min(attempt, 4)));
}

if (typeof window !== "undefined") {
  // Back on the network: check at once instead of waiting for the timer.
  window.addEventListener("online", () => void checkNow());
}
