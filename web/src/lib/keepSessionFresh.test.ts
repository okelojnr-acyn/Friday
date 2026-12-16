import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const jwt = (iat: number, exp: number) => `h.${b64({ iat, exp, sub: "u" })}.s`;
const T0 = 1_800_000_000; // seconds
const DAY = 86_400;

async function load() {
  vi.resetModules();
  return import("./api");
}

describe("keeping a daily user signed in", () => {
  it("reads when a token is half way through its life", async () => {
    const { tokenHalfLife } = await load();
    expect(tokenHalfLife(jwt(T0, T0 + DAY))).toBe((T0 + DAY / 2) * 1000);
    expect(tokenHalfLife("not-a-token")).toBeNull();
  });

  it("leaves a young token alone", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    store.set("friday.session", JSON.stringify({ token: jwt(T0, T0 + DAY), orgId: "o", role: "owner", email: "a@b.c" }));
    const { keepSessionFresh } = await load();
    await keepSessionFresh((T0 + DAY / 4) * 1000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("trades a token past half its life for a new one", async () => {
    const next = jwt(T0 + DAY, T0 + 2 * DAY);
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ token: next, org_id: "o", role: "owner", email: "a@b.c" })));
    vi.stubGlobal("fetch", fetch);
    store.set("friday.session", JSON.stringify({ token: jwt(T0, T0 + DAY), orgId: "o", role: "owner", email: "a@b.c" }));
    const { keepSessionFresh } = await load();
    await keepSessionFresh((T0 + DAY * 0.6) * 1000);
    expect(String(fetch.mock.calls[0]?.[0])).toMatch(/\/auth\/refresh$/);
    expect(JSON.parse(store.get("friday.session")!).token).toBe(next);
  });

  it("keeps the session when the kernel refuses (the next call signs out)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    const old = jwt(T0, T0 + DAY);
    store.set("friday.session", JSON.stringify({ token: old, orgId: "o", role: "owner", email: "a@b.c" }));
    const { keepSessionFresh } = await load();
    await keepSessionFresh((T0 + DAY * 0.9) * 1000);
    expect(JSON.parse(store.get("friday.session")!).token).toBe(old);
  });
});
