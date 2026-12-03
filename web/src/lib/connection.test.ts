import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Friday unreachable: retry, say so plainly, heal", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    vi.stubGlobal("navigator", { onLine: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("a read retries quietly; a short outage is invisible", async () => {
    const ok = new Response(JSON.stringify({ a: 1 }), { status: 200 });
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(ok);
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("./api");
    const { connection } = await import("./connection");
    const p = api.get<{ a: number }>("/orgs/integrations");
    await vi.advanceTimersByTimeAsync(700);
    expect(await p).toEqual({ a: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(connection().status).toBe("ok");
  });

  it("gives up with a plain message, never 'CORS', then heals and bumps the page generation", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const { api, ApiError } = await import("./api");
    const { connection, checkNow } = await import("./connection");
    const p = api.get("/orgs/integrations").catch((e) => e);
    await vi.advanceTimersByTimeAsync(3000);
    const err = (await p) as InstanceType<typeof ApiError>;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0);
    expect(err.message).not.toMatch(/CORS/);
    expect(err.message).toMatch(/reloads by itself/);
    expect(connection().status).not.toBe("ok");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
    await checkNow();
    expect(connection().status).toBe("ok");
    expect(connection().generation).toBe(1);
  });

  it("never retries a write (no double sale)", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);
    const { api } = await import("./api");
    await expect(api.post("/api/invoicing/pos/sales", {})).rejects.toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
