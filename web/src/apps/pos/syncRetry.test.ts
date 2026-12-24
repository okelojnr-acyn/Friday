import { describe, expect, it } from "vitest";
import { syncRetryMs } from "./syncRetry";
import { tileIcon } from "./ProductTile";

describe("syncRetryMs", () => {
  it("tries again soon, then settles at 30 s", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(syncRetryMs)).toEqual([2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });
});

describe("tileIcon", () => {
  it("picks a phone for airtime, a clock for services, a box otherwise", () => {
    expect(tileIcon({ kind: "product", name: "Airtime 100" }, "Airtime")).toBe("phone");
    expect(tileIcon({ kind: "product", name: "Safaricom bundle 1GB" }, "")).toBe("phone");
    expect(tileIcon({ kind: "service", name: "Haircut" }, "Salon")).toBe("clock");
    expect(tileIcon({ kind: "product", name: "Candles" }, "Household")).toBe("box");
    expect(tileIcon({ kind: "product", name: "Database book" }, "Stationery")).toBe("box");
  });
});
