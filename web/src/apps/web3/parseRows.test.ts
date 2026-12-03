import { describe, expect, it } from "vitest";
import { parseRows } from "./TreasuryActions";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);

describe("Pay many: parseRows", () => {
  it("reads address, amount, note lines and a CSV header, with tabs or semicolons", () => {
    const rows = parseRows(`address,amount,note\n${A}, 120, Supplier invoice 1042\n${B}\t45.50\tNovember wages`);
    expect(rows).toEqual([
      { to_address: A, amount: "120", reason: "Supplier invoice 1042" },
      { to_address: B, amount: "45.50", reason: "November wages" },
    ]);
  });

  it("flags rows it would refuse instead of dropping them", () => {
    const rows = parseRows(`0x123, 5\n${A}, 0\n${A}, abc`);
    expect(rows.map((r) => r.problem)).toEqual(["Not a wallet address", "Amount must be above 0", "Amount must be above 0"]);
  });
});
