import { describe, expect, it } from "vitest";
import { escposReceipt, escposText, parseWeight, row } from "./devices";
import type { Receipt } from "./receipt";

const receipt = {
  businessName: "Duka",
  registerName: "Main till",
  cashier: "Amina",
  number: "A1",
  at: new Date("2026-12-03T10:00:00Z"),
  lines: [{ description: "Rice 2KG", quantity: 2, totalCents: 96000 }],
  totalCents: 96000,
  taxCents: 13241,
  taxLabel: "VAT 16% (included)",
  payments: [{ method: "Cash", cents: 100000 }],
  changeCents: 4000,
  currency: "KES",
} as Receipt;

describe("till devices", () => {
  it("lays a line out to the paper width", () => {
    expect(row("Rice", "KES 1.00", 20)).toBe("Rice        KES 1.00");
    expect(row("A very long product name", "KES 9.00", 20)).toHaveLength(20);
  });
  it("reads weights the way scales send them", () => {
    expect(parseWeight("ST,GS,+  1.250kg")).toBe(1.25);
    expect(parseWeight("0,850 kg")).toBe(0.85);
    expect(parseWeight("  500 g")).toBe(0.5);
    expect(parseWeight("US,GS, ---- ")).toBeNull();
  });
  it("prints text, cuts, and kicks the drawer only for cash", () => {
    const text = (b: Uint8Array) => new TextDecoder().decode(b);
    const cash = escposReceipt(receipt, 32, true);
    expect(text(cash)).toContain("2 x Rice 2KG");
    expect(text(cash)).toContain("TOTAL");
    const tail = [...cash.slice(-9)];
    expect(tail.slice(0, 4)).toEqual([0x1d, 0x56, 0x42, 0x00]); // cut
    expect(tail.slice(4)).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa]); // drawer
    const card = escposReceipt(receipt, 32, false);
    expect([...card.slice(-4)]).toEqual([0x1d, 0x56, 0x42, 0x00]);
  });
});

describe("notes from Guss", () => {
  it("prints the note and cuts", () => {
    const b = escposText("Sugar 2kg for Juma");
    expect(new TextDecoder().decode(b)).toContain("Sugar 2kg for Juma");
    expect([...b.slice(-4)]).toEqual([0x1d, 0x56, 0x42, 0x00]);
  });
});
