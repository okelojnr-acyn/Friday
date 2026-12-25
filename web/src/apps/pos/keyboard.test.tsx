// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const resumeTill = vi.fn();
const loginWithPin = vi.fn();
vi.mock("../../lib/posPin", () => ({
  resumeTill: (pin: string) => resumeTill(pin),
  listPosCashiers: () => Promise.resolve([{ user_id: "u1", name: "Amina", has_pin: true, locked_until: null }]),
  posDeviceToken: () => "t",
}));
vi.mock("../../lib/auth", () => ({ useAuth: () => ({ loginWithPin }) }));

import { IdleLock } from "./IdleLock";
import { PinSignIn } from "./PosClockIn";
import { PosNumpad } from "./PosNumpad";

const type = (keys: string[]) => keys.forEach((key) => fireEvent.keyDown(window, { key }));
const dots = () => screen.getByLabelText(/of 6 digits/).getAttribute("aria-label");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("till lock", () => {
  it("unlocks from the keyboard: digits start the PIN, Backspace and Escape edit it", async () => {
    resumeTill.mockResolvedValue(undefined);
    const onResume = vi.fn();
    render(<IdleLock email="a@b.co" onResume={onResume} onClockOut={() => {}} />);
    type(["1", "2"]);
    expect(dots()).toBe("2 of 6 digits");
    type(["Backspace"]);
    expect(dots()).toBe("1 of 6 digits");
    type(["Escape"]);
    expect(dots()).toBe("0 of 6 digits");
    await act(async () => type(["1", "2", "3", "4", "5", "6"]));
    expect(resumeTill).toHaveBeenCalledWith("123456");
    expect(onResume).toHaveBeenCalled();
  });

  it("lets Tab through and keeps other keys off the till behind it", () => {
    render(<IdleLock email="a@b.co" onResume={() => {}} onClockOut={() => {}} />);
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    expect(fireEvent.keyDown(window, { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "a" })).toBe(false);
    window.removeEventListener("keydown", behind);
    expect(behind).not.toHaveBeenCalled();
  });
});

describe("PIN sign-in", () => {
  it("signs in from the keyboard with the sixth digit", async () => {
    loginWithPin.mockResolvedValue(undefined);
    const onClockedIn = vi.fn();
    render(<PinSignIn onClockedIn={onClockedIn} onBack={() => {}} />);
    await screen.findByText("Amina");
    // The keypad listens from an effect: let it attach before typing (CI is slower).
    await act(async () => {});
    await act(async () => type(["9", "8", "7"]));
    await waitFor(() => expect(dots()).toBe("3 of 6 digits"));
    await act(async () => type(["Escape"]));
    await waitFor(() => expect(dots()).toBe("0 of 6 digits"));
    await act(async () => type(["1", "2", "3", "4", "5", "6"]));
    expect(loginWithPin).toHaveBeenCalledWith("u1", "123456");
    expect(onClockedIn).toHaveBeenCalled();
  });
});

describe("till keypad", () => {
  it("takes typed keys but drops a barcode scanner's burst", () => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const onKey = vi.fn();
    const onEnter = vi.fn();
    render(<PosNumpad onKey={onKey} onBackspace={() => {}} keyboard={{ onEnter }} />);
    type(["5"]);
    vi.advanceTimersByTime(100);
    now = 200;
    type(["7"]);
    vi.advanceTimersByTime(100);
    expect(onKey.mock.calls).toEqual([["5"], ["7"]]);
    // A scan: keys 5 ms apart, then Enter.
    onKey.mockClear();
    now = 1000;
    for (const key of ["4", "0", "0", "6", "Enter"]) {
      now += 5;
      type([key]);
    }
    vi.advanceTimersByTime(100);
    expect(onKey).not.toHaveBeenCalled();
    expect(onEnter).not.toHaveBeenCalled();
  });
});
