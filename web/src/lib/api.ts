import { loadSession, clearSession, saveSession } from "./session";
import type { Session } from "./types";

// Everything goes through the kernel (ARCHITECTURE.md: "web/ ... talks
// only to the kernel"). /api/{app}/* is reverse-proxied by
// kernel/internal/gateway/proxy.go, which strips the "/api/{app}" prefix
// and forwards the bearer token through unchanged.
import { KERNEL_URL } from "./runtimeConfig";
import { reportReachable, reportUnreachable } from "./connection";
import { friendlyError, notifyFailure } from "./friendlyError";

// Reads that get no answer try again quietly, so a short restart (an
// Update, a deploy) is invisible. Writes never retry: no double sale.
const READ_RETRY_MS = [600, 1800];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What people see when Friday can't be reached: what happened and that it heals itself. */
export function unreachableMessage(): string {
  // Short: the connection banner at the top explains; the page only says it heals.
  return navigator.onLine === false
    ? "Not loaded: you're offline. This page reloads by itself when you're back online."
    : "Not loaded yet: Friday isn't answering. This page reloads by itself when it's back.";
}

export class ApiError extends Error {
  status: number;
  /** The error body's other fields (e.g. a machine-readable `code`). */
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** Swaps the token for a fresh one with the person's access as it is now
 * (kernel POST /auth/refresh); false when the kernel says sign in again. */
async function refreshSession(token: string): Promise<boolean> {
  try {
    const res = await fetch(`${KERNEL_URL}/auth/refresh`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return false;
    const r = (await res.json()) as { token: string; org_id: string; role: Session["role"]; email: string };
    saveSession({ token: r.token, orgId: r.org_id, role: r.role, email: r.email });
    return true;
  } catch {
    return false;
  }
}

/** When a token is half way through its life, as a ms timestamp (null if
 * it can't be read). */
export function tokenHalfLife(token: string): number | null {
  try {
    const part = token.split(".")[1] ?? "";
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    const { iat, exp } = JSON.parse(json) as { iat?: number; exp?: number };
    if (typeof iat !== "number" || typeof exp !== "number") return null;
    return ((iat + exp) / 2) * 1000;
  } catch {
    return null;
  }
}

/** Sign-ins last 24 hours. Past half of that, trade the token for a new
 * one, so someone who opens Friday every day stays signed in instead of
 * being sent to sign in daily (owner, 2026-12-16). Signing out a device
 * still ends it: the kernel refuses a revoked session. Till PIN tokens
 * can't be refreshed and keep their own lifetime. */
export async function keepSessionFresh(now = Date.now()): Promise<void> {
  const session = loadSession();
  if (!session) return;
  const half = tokenHalfLife(session.token);
  if (half !== null && now >= half) await refreshSession(session.token);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const session = loadSession();
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  if (session) headers.set("Authorization", `Bearer ${session.token}`);

  // fetch() only rejects when the browser got no usable response at all:
  // offline, DNS, the server down or mid-restart, or a CORS rejection
  // (2026-11-10: a stale Access-Control-Allow-Origin; 2026-12-03: routing
  // pointed at a removed container after an Update). Status 0 so callers'
  // `instanceof ApiError` paths show it; the connection banner retries.
  const method = (init?.method ?? "GET").toUpperCase();
  const retries = method === "GET" ? READ_RETRY_MS : [];
  let res!: Response;
  for (let i = 0; ; i++) {
    try {
      res = await fetch(`${KERNEL_URL}${path}`, { ...init, headers });
      break;
    } catch {
      if (i >= retries.length) {
        reportUnreachable();
        // Reads have the banner; a write that was lost deserves a word.
        if (method !== "GET") notifyFailure(0);
        throw new ApiError(0, unreachableMessage(), { unreachable: true, path: path.split("?")[0] });
      }
      await wait(retries[i]!);
    }
  }
  reportReachable();

  if (res.status === 401 && session && path !== "/auth/refresh") {
    const body = await res.clone().json().catch(() => ({}));
    if (body?.code === "access_changed" && (await refreshSession(session.token))) {
      // Their role or jobs changed: every screen reads them once, so reload.
      window.location.reload();
      return new Promise<T>(() => {}); // the page is going away
    }
  }
  if (res.status === 401) {
    clearSession();
  }

  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = await res.json();
      message = body.error ?? body.detail ?? message;
    } catch {
      // body wasn't JSON (or was empty) -- fall back to statusText
    }
    // Server faults get plain words; the raw text stays in data.raw.
    const friendly = friendlyError(res.status);
    notifyFailure(res.status);
    throw new ApiError(res.status, friendly?.text ?? message, friendly ? { raw: message } : {});
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// A short memory for GETs (owner, 2026-11-22: every move between pages
// re-read everything). Same path in flight = one request; a fresh answer
// is reused for `ttlMs`; any change (POST/PATCH/PUT/DELETE) forgets it
// all, so your own edits show at once. Keyed by org and person, so
// switching business or account never shows someone else's data.
// shortcut: another person's edit can take up to ttlMs to show; lower
// the TTLs (or add a "refresh") if that bites.
const memory = new Map<string, { at: number; value: Promise<unknown> }>();

function cachedGet<T>(path: string, ttlMs: number): Promise<T> {
  const session = loadSession();
  const key = `${session?.orgId ?? ""} ${session?.email ?? ""} ${path}`;
  const hit = memory.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = request<T>(path).catch((err) => {
    memory.delete(key);
    throw err;
  });
  memory.set(key, { at: Date.now(), value });
  return value;
}

async function change<T>(path: string, init: RequestInit): Promise<T> {
  memory.clear();
  try {
    return await request<T>(path, init);
  } finally {
    // A read that started during the change may hold the old answer.
    memory.clear();
  }
}

/** How long a read may be reused: settings-like reads for minutes, lists briefly. */
export const LONG = 10 * 60_000;
export const SHORT = 30_000;

export const api = {
  /** Always asks the server (polling, payment status, anything live). */
  get: <T>(path: string) => request<T>(path),
  /** Reuses a recent answer; see cachedGet. */
  cached: <T>(path: string, ttlMs: number) => cachedGet<T>(path, ttlMs),
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
    change<T>(path, { method: "POST", body: body !== undefined ? JSON.stringify(body) : undefined, headers }),
  patch: <T>(path: string, body?: unknown) =>
    change<T>(path, { method: "PATCH", body: body !== undefined ? JSON.stringify(body) : undefined }),
  put: <T>(path: string, body?: unknown) =>
    change<T>(path, { method: "PUT", body: body !== undefined ? JSON.stringify(body) : undefined }),
  del: <T>(path: string) => change<T>(path, { method: "DELETE" }),
};

/** Naive but exhaustive against the current registry: every resource
 * name pluralizes with a trailing "s" (opportunity -> opportunities,
 * customer -> customers, invoice -> invoices, project -> projects,
 * task -> tasks, ticket -> tickets). Revisit if an irregular plural
 * shows up. */
export function pluralize(name: string): string {
  if (name.endsWith("y") && !/[aeiou]y$/i.test(name)) {
    return name.slice(0, -1) + "ies";
  }
  return name + "s";
}

// Routes whose path isn't the resource name + "s". Found 2026-11-16: the
// Units of Measure page answered "Not Found" (unit_of_measures). Every
// other registered resource was checked against its app's routes.
const PATH_OVERRIDES: Record<string, string> = {
  "inventory.unit_of_measure": "units_of_measure",
  "invoicing.pos_shift": "pos/shifts",
  // People > Time off answered "Not Found" (time_offs), 27 Nov.
  "minions.time_off": "time_off",
};

export function resourceBasePath(app: string, resourceName: string): string {
  return `/api/${app}/${PATH_OVERRIDES[`${app}.${resourceName}`] ?? pluralize(resourceName)}`;
}
