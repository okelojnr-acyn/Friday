import { describe, expect, it } from "vitest";
import { countWaiting, waitingUrl } from "./appNav";

describe("waiting badge", () => {
  it("asks the API for the waiting statuses only", () => {
    expect(waitingUrl("/api/inventory/shop_orders", ["paid", "ready"])).toBe("/api/inventory/shop_orders?status=paid&status=ready");
  });

  it("counts right when an older API sends every row", () => {
    const rows = [{ status: "pending" }, { status: "posted" }, { status: "pending" }, { status: "draft" }];
    expect(countWaiting(rows, ["pending"])).toBe(2);
    expect(countWaiting({ detail: "no" }, ["pending"])).toBe(0);
  });
});
