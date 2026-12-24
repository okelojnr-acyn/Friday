import { describe, expect, it } from "vitest";
import { placeBubble, TILL_STEPS } from "./TillTour";

const view = { width: 1310, height: 680 };
const bubble = { width: 300, height: 140 };

describe("placeBubble", () => {
  it("sits under the control when there's room, inside the window", () => {
    // The search box at the top.
    expect(placeBubble({ left: 760, top: 10, width: 360, height: 44 }, view, bubble)).toEqual({ left: 790, top: 66 });
    // The menu button at the top-right corner: pulled back inside the window.
    expect(placeBubble({ left: 1230, top: 12, width: 70, height: 40 }, view, bubble)).toEqual({ left: 998, top: 64 });
  });

  it("goes above a control at the bottom, and beside a tall one", () => {
    // The Payment button at the bottom-left.
    expect(placeBubble({ left: 12, top: 560, width: 415, height: 52 }, view, bubble)).toEqual({ left: 69.5, top: 408 });
    // The whole shelf (nearly full height): beside it on the left, clamped.
    expect(placeBubble({ left: 440, top: 60, width: 870, height: 610 }, view, bubble)).toEqual({ left: 128, top: 60 });
  });

  it("goes beside the order column's controls, not over the Total", () => {
    // The numpad (bottom-left): beside it on the right, bottom-aligned.
    expect(placeBubble({ left: 12, top: 352, width: 415, height: 200 }, view, bubble, 12, "side")).toEqual({ left: 439, top: 412 });
    // No room on the right: the usual rules.
    expect(placeBubble({ left: 1000, top: 352, width: 300, height: 200 }, view, bubble, 12, "side")).toEqual({ left: 998, top: 200 });
  });

  it("docks to the bottom edge on a phone", () => {
    expect(placeBubble({ left: 10, top: 10, width: 100, height: 40 }, { width: 400, height: 800 }, bubble)).toBeNull();
  });
});

describe("TILL_STEPS", () => {
  it("is short, and each step says one thing", () => {
    expect(TILL_STEPS.length).toBeLessThanOrEqual(7);
    for (const s of TILL_STEPS) expect(s.text.length).toBeLessThanOrEqual(110);
  });
});
