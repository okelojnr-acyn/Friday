import { describe, expect, it } from "vitest";
import { withoutOrg } from "./businesses";

describe("withoutOrg", () => {
  it("drops only the business from a notice link", () => {
    expect(withoutOrg("/people/approvals", "?org=abc")).toBe("/people/approvals");
    expect(withoutOrg("/hospitality", "?tab=kitchen&org=abc")).toBe("/hospitality?tab=kitchen");
    expect(withoutOrg("/", "")).toBe("/");
  });
});
