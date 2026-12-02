import { describe, expect, it } from "vitest";
import type { Product } from "./inventory";
import { mergeProducts, nextSince } from "./posCatalog";

const p = (id: string, price: number) => ({ id, name: id, price_cents: price }) as unknown as Product;

describe("posCatalog", () => {
  it("merges changed products by id and keeps the rest", () => {
    const out = mergeProducts([p("a", 100), p("b", 200)], [p("b", 250), p("c", 300)]);
    expect(out.map((x) => [x.id, x.price_cents])).toEqual([["a", 100], ["b", 250], ["c", 300]]);
  });
  it("asks again from two minutes before the last change seen", () => {
    expect(nextSince(null)).toBeNull();
    expect(nextSince("2026-12-03T10:05:00.000Z")).toBe("2026-12-03T10:03:00.000Z");
  });
});
