import { describe, expect, it } from "vitest";
import { contrast } from "./contrast";

describe("contrast", () => {
  it("matches WCAG's known pairs", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 1);
  });
  it("is 0 for a half-typed colour", () => {
    expect(contrast("#12", "#ffffff")).toBe(0);
  });
});
