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

import rulesFile from "../../../kernel/internal/access/rules.json";
import { APP_NAV, NAV_RULES, navFor } from "./appNav";

describe("least privilege in the app rails", () => {
  const entries = Object.values(APP_NAV).flatMap((n) => n.sections.flatMap(([, items]) => items.map((i) => i.to)));
  it("names only real rail entries and real rules", () => {
    for (const [to, need] of Object.entries(NAV_RULES)) {
      expect(entries).toContain(to);
      for (const r of need.split("|")) expect(Object.keys(rulesFile)).toContain(r);
    }
  });
  it("shows an HR officer pay and people, not the books", () => {
    const hr = { "people.read": "all", "staff.read": "all", "pay.read": "all", "pay.write": "all", "claims.read": "all" };
    const people = navFor(APP_NAV.people, hr).sections.flatMap(([, i]) => i.map((x) => x.label));
    expect(people).toContain("Payroll");
    expect(people).not.toContain("Approvals");
    expect(people).not.toContain("Locations");
    expect(navFor(APP_NAV.accounting, hr).sections).toEqual([]);
  });
  it("shows a cashier their own claims, not payroll", () => {
    const cashier = { "claims.read": "own", "sales.read": "own", "pos.sell": "loc" };
    const people = navFor(APP_NAV.people, cashier).sections.flatMap(([, i]) => i.map((x) => x.label));
    expect(people).toEqual(expect.arrayContaining(["Expense claims", "Time off", "Staff sales"]));
    expect(people).not.toContain("Payroll");
    expect(people).not.toContain("Everyone");
  });
});
