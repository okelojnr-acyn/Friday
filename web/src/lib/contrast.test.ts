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

// The text tokens in ui/tokens.css (copied here: vitest loads CSS as empty).
const TOKENS: Record<string, string> = {
  "accent-text": "#a8501a",
  "success-text": "#1e7a48",
  "danger-text": "#b3342c",
  "text-muted": "#5f5d54",
  "accent-strong": "#b4561c",
  bg: "#f1efe8",
};

describe("text colour tokens", () => {
  it.each(["accent-text", "success-text", "danger-text", "text-muted"])("%s is at least 4.5:1 on white and --bg", (name) => {
    expect(contrast(TOKENS[name], "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(TOKENS[name], TOKENS.bg)).toBeGreaterThanOrEqual(4.5);
  });
  it("primary buttons' white label is at least 4.5:1", () => {
    expect(contrast("#ffffff", TOKENS["accent-strong"])).toBeGreaterThanOrEqual(4.5);
  });
});
