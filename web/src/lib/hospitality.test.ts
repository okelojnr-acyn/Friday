import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, minutesSince, takeTillBill, ticketText, TILL_BILL_KEY } from "./hospitality";

const bill = {
  bill_ref: "hospitality:order:1",
  title: "Table 4",
  lines: [{ description: "Chapati", quantity: 2, unit_price_cents: 5000, tax_code: "" }],
};

describe("the bill handed to the till", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  it("is taken once", () => {
    localStorage.setItem(TILL_BILL_KEY, JSON.stringify({ ...bill, at: 1_000 }));
    expect(takeTillBill(2_000)).toEqual(bill);
    expect(takeTillBill(2_000)).toBeNull();
  });

  it("is ignored when stale, foreign or malformed", () => {
    localStorage.setItem(TILL_BILL_KEY, JSON.stringify({ ...bill, at: 0 }));
    expect(takeTillBill(31 * 60_000)).toBeNull();
    localStorage.setItem(TILL_BILL_KEY, JSON.stringify({ ...bill, bill_ref: "other:1", at: 1 }));
    expect(takeTillBill(2)).toBeNull();
    localStorage.setItem(TILL_BILL_KEY, JSON.stringify({ ...bill, lines: [{ description: "x", quantity: -1, unit_price_cents: 1 }], at: 1 }));
    expect(takeTillBill(2)).toBeNull();
    localStorage.setItem(TILL_BILL_KEY, "{not json");
    expect(takeTillBill(2)).toBeNull();
  });
});

describe("dates and waits", () => {
  it("adds days across a month end", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("counts whole minutes, never negative", () => {
    expect(minutesSince("2026-12-16T10:00:00Z", Date.parse("2026-12-16T10:12:30Z"))).toBe(12);
    expect(minutesSince("2026-12-16T10:00:00Z", Date.parse("2026-12-16T09:00:00Z"))).toBe(0);
  });
});

describe("a kitchen ticket on paper", () => {
  it("names the table, then each dish with its note", () => {
    const t = { order_id: "o", sent_at: "", where: "Table 4", lines: [
      { id: "1", menu_item_id: null, name: "Burger + Extra cheese", quantity: 2, price_cents: 0, station: "kitchen", note: "well done", sent_at: null, ready_at: null, voided_at: null, void_reason: "" },
    ] };
    const text = ticketText(t, 32, new Date(2026, 11, 16, 13, 5));
    expect(text.split("\n").slice(0, 1)).toEqual(["TABLE 4"]);
    expect(text).toContain("2 x Burger + Extra cheese\n    well done");
  });
});
