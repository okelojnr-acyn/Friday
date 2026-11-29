import { describe, expect, it } from "vitest";
import { collectedInMonth, rentRows, splitPayment, type Bill, type Lease } from "./properties";

const lease = (id: string, extra: Partial<Lease> = {}): Lease => ({
  id,
  unit_id: `u-${id}`,
  tenant_name: id,
  tenant_phone: "",
  tenant_email: "",
  start_on: "2026-10-01",
  end_on: null,
  rent_cents: 1000,
  deposit_cents: 0,
  due_day: 1,
  ended_at: null,
  ...extra,
});
const bill = (ref: string, due: string, balance: number, extra: Partial<Bill> = {}): Bill => ({
  id: `${ref}-${due}`,
  number: "INV",
  status: "sent",
  source: "properties",
  source_ref: ref,
  due_at: due,
  balance_cents: balance,
  total_cents: 1000,
  currency: "KES",
  payments: [],
  ...extra,
});

describe("rentRows (the Owes list)", () => {
  const now = new Date("2026-11-11T12:00:00Z");

  it("counts a lease's unpaid bills, oldest first, and how late", () => {
    const rows = rentRows(
      [lease("a"), lease("b")],
      [],
      [
        bill("a", "2026-11-01T00:00:00Z", 1000),
        bill("a", "2026-10-01T00:00:00Z", 400),
        bill("b", "2026-11-01T00:00:00Z", 0, { status: "paid", payments: [{ received_at: "2026-11-02T00:00:00Z", amount_cents: 1000 }] }),
        bill("a", "2026-09-01T00:00:00Z", 1000, { status: "void" }),
        bill("x", "2026-09-01T00:00:00Z", 1000, { source: "manual" }),
      ],
      now,
    );
    const a = rows.find((r) => r.lease.id === "a")!;
    expect(a.owed_cents).toBe(1400);
    expect(a.days_late).toBe(41);
    expect(a.unpaid.map((b) => b.balance_cents)).toEqual([400, 1000]);
    const b = rows.find((r) => r.lease.id === "b")!;
    expect(b.owed_cents).toBe(0);
    expect(b.paid_this_month).toBe(true);
    expect(rows[0].lease.id).toBe("a");
  });

  it("keeps a moved-out tenant only while they still owe", () => {
    const gone = lease("c", { ended_at: "2026-11-05T00:00:00Z" });
    expect(rentRows([gone], [], [], now)).toEqual([]);
    expect(rentRows([gone], [], [bill("c", "2026-11-01T00:00:00Z", 500)], now)[0].owed_cents).toBe(500);
  });

  it("is not late before the due day", () => {
    expect(rentRows([lease("d")], [], [bill("d", "2026-12-01T00:00:00Z", 1000)], now)[0].days_late).toBe(0);
  });
});

describe("splitPayment", () => {
  it("pays the oldest bills first and stops at what was paid", () => {
    const unpaid = [bill("a", "1", 400), bill("a", "2", 1000)];
    expect(splitPayment(unpaid, 900)).toEqual([
      { id: "a-1", amount_cents: 400 },
      { id: "a-2", amount_cents: 500 },
    ]);
  });
});

describe("collectedInMonth (Statements)", () => {
  it("adds each lease's payments received in the month, in local time", () => {
    const paid = (at: string, cents: number) => ({ received_at: new Date(at).toISOString(), amount_cents: cents });
    const bills = [
      bill("a", "2026-11-05", 0, { payments: [paid("2026-11-01T00:00:00", 600), paid("2026-11-20T10:00:00", 400)] }),
      bill("a", "2026-12-05", 0, { payments: [paid("2026-12-01T00:00:00", 1000)] }),
      bill("b", "2026-11-05", 0, { payments: [paid("2026-10-31T23:59:00", 1000)] }),
      bill("c", "2026-11-05", 0, { source: "shop", payments: [paid("2026-11-02T10:00:00", 9)] }),
    ];
    expect(collectedInMonth(bills, "2026-11")).toEqual([{ lease_id: "a", cents: 1000 }]);
    expect(collectedInMonth(bills, "2026-10")).toEqual([{ lease_id: "b", cents: 1000 }]);
  });
});
