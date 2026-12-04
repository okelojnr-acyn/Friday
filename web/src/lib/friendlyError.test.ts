import { describe, expect, it, vi } from "vitest";
import * as fb from "../ui/feedback";
import { friendlyError, notifyFailure } from "./friendlyError";

describe("friendlyError", () => {
  it("words server faults plainly and leaves fixable ones alone", () => {
    expect(friendlyError(500)?.title).toBe("Something went wrong");
    expect(friendlyError(503)?.tone).toBe("warn");
    expect(friendlyError(403)?.title).toBe("Not allowed");
    expect(friendlyError(409)).toBeNull();
    expect(friendlyError(422)).toBeNull();
  });
  it("shows one popup per kind in a burst", () => {
    const spy = vi.spyOn(fb, "toast").mockReturnValue(1);
    notifyFailure(500, 100_000);
    notifyFailure(500, 101_000);
    notifyFailure(500, 120_000);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
