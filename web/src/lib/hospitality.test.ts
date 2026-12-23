import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, minutesSince, portionsLeft, promisedIngredients, takeTillBill, ticketText, TILL_BILL_KEY, type MenuItem, type Order } from "./hospitality";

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

describe("portions left", () => {
  const rice = { product_id: "rice", name: "Rice", quantity: "0.25", unit_cost_cents: 100 };
  const beef = { product_id: "beef", name: "Beef", quantity: "0.2", unit_cost_cents: 500 };
  const stock = new Map([
    ["rice", { on_hand_qty: "3", track_inventory: true }],
    ["beef", { on_hand_qty: 1, track_inventory: true }],
    ["salt", { on_hand_qty: 0, track_inventory: false }],
  ]);
  it("is the fewest any counted ingredient allows", () => {
    expect(portionsLeft([rice, beef], stock)).toBe(5); // rice 12, beef 5
    expect(portionsLeft([rice], stock)).toBe(12);
  });
  it("is null when nothing in the recipe is counted, so the dish stays on", () => {
    expect(portionsLeft([], stock)).toBeNull();
    expect(portionsLeft([{ ...rice, product_id: "salt" }], stock)).toBeNull();
    expect(portionsLeft([{ ...rice, product_id: "gone" }], stock)).toBeNull();
  });
  it("never goes below zero, and 0.2 x 5 = 1 kg is five servings, not four", () => {
    expect(portionsLeft([beef], new Map([["beef", { on_hand_qty: -2, track_inventory: true }]]))).toBe(0);
    expect(portionsLeft([beef], stock)).toBe(5);
  });
  it("takes off what open bills already promised", () => {
    const pilau = { id: "pilau", recipe: [rice, beef] } as unknown as MenuItem;
    const line = { menu_item_id: "pilau", quantity: 2, voided_at: null };
    const orders = [{ lines: [line, { ...line, voided_at: "2026-12-24T10:00:00Z" }] }] as unknown as Order[];
    const promised = promisedIngredients(orders, [pilau]);
    expect(promised.get("beef")).toBeCloseTo(0.4);
    expect(portionsLeft(pilau.recipe, stock, promised)).toBe(3);
  });
});
