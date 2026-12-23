import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";
import { daysLeftText, fetchRestock, shortWarning, type RestockRow } from "./inventory";

describe("shortWarning", () => {
  const rice = { name: "Rice 2KG", on_hand_qty: 3, track_inventory: true };
  it("is quiet while there's enough, or when stock isn't counted", () => {
    expect(shortWarning(rice, 3)).toBeNull();
    expect(shortWarning({ ...rice, track_inventory: false }, 10)).toBeNull();
  });
  it("warns past the shelf, in sales units", () => {
    expect(shortWarning(rice, 4)).toMatch(/Only 3 Rice 2KG/);
    // A crate of 12 with 20 bottles on record: one crate fits, two don't.
    const crate = { name: "Soda crate", on_hand_qty: 20, track_inventory: true, sales_factor: 12 };
    expect(shortWarning(crate, 1)).toBeNull();
    expect(shortWarning(crate, 2)).toMatch(/Only 1 Soda crate/);
  });
});

describe("restock list", () => {
  afterEach(() => vi.restoreAllMocks());
  it("is null on an Inventory without /restock, so screens keep the reorder-point rule", async () => {
    vi.spyOn(api, "get").mockRejectedValue(new ApiError(404, "Not Found"));
    await expect(fetchRestock()).resolves.toBeNull();
  });
  it("still fails on other errors", async () => {
    vi.spyOn(api, "get").mockRejectedValue(new ApiError(500, "boom"));
    await expect(fetchRestock()).rejects.toThrow("boom");
  });
  it("says how long stock lasts", () => {
    const row = { days_left: "2.5" } as RestockRow;
    expect(daysLeftText(row)).toBe("About 3 days left");
    expect(daysLeftText({ ...row, days_left: 0.4 })).toBe("Runs out today");
    expect(daysLeftText({ ...row, days_left: 1.2 })).toBe("About 1 day left");
    expect(daysLeftText({ ...row, days_left: null })).toBe("");
  });
});
