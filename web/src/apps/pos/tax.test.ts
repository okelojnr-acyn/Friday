import { describe, expect, it } from "vitest";
import { tillTotals } from "./tax";

const settings = {
  prices_include_tax: true,
  tax_rate_bp: 1600,
  tax: { vat_registered: true, default_code: "B", rates: [{ code: "B", name: "Standard", rate_bp: 1600 }, { code: "C", name: "Zero", rate_bp: 0 }] },
} as never;

describe("a line's own tax type", () => {
  it("lets a bill line without a product be zero-rated", () => {
    const own = new Map([["Bottled water", "C"]]);
    const t = tillTotals(
      [
        { description: "Chapati", quantity: 1, unit_price_cents: 11_600, discount_bp: 0, product_id: null },
        { description: "Bottled water", quantity: 1, unit_price_cents: 5_000, discount_bp: 0, product_id: null },
      ],
      (l) => own.get(l.description ?? "") ?? "",
      settings,
    );
    expect(t.lines.map((l) => [l.code, l.vat_cents])).toEqual([["B", 1_600], ["C", 0]]);
    expect(t.tax).toBe(1_600);
  });
});
