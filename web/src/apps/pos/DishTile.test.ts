import { describe, expect, it } from "vitest";
import { dishLineText, dishPrice, portionsOf } from "./DishTile";
import type { MenuItem } from "../../lib/hospitality";

const pilau = {
  id: "m1",
  name: "Pilau",
  category: "Mains",
  price_cents: 35000,
  tax_code: "",
  station: "kitchen",
  description: "",
  available: true,
  listed: true,
  recipe: [{ product_id: "rice", name: "Rice", quantity: "0.25", unit_cost_cents: 16000 }],
  cost_cents: 4000,
  options: [
    { name: "Kachumbari", price_cents: 5000 },
    { name: "Extra beef", price_cents: 15000 },
  ],
} as unknown as MenuItem;

describe("restaurant till dishes", () => {
  it("names and prices a dish with its add-ons", () => {
    expect(dishLineText("Pilau", [])).toBe("Pilau");
    expect(dishLineText("Pilau", ["Kachumbari", "Extra beef"])).toBe("Pilau + Kachumbari, Extra beef");
    expect(dishPrice(pilau, [])).toBe(35000);
    expect(dishPrice(pilau, ["Extra beef"])).toBe(50000);
    expect(dishPrice(pilau, ["Not an option"])).toBe(35000);
  });

  it("counts portions from the ingredients the till already has", () => {
    // 3 kg of rice at 0.25 kg a plate: 12 plates; an uncounted ingredient: not counted.
    const left = portionsOf([pilau], [{ id: "rice", on_hand_qty: "3.000", track_inventory: true }]);
    expect(left.get("m1")).toBe(12);
    expect(portionsOf([pilau], [{ id: "rice", on_hand_qty: 3, track_inventory: false }]).get("m1")).toBeNull();
    expect(portionsOf([pilau], []).get("m1")).toBeNull();
  });
});
