// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { ActionStatus, Toaster, copyText, toast } from "./feedback";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ActionStatus", () => {
  it("says it worked, then clears itself", () => {
    vi.useFakeTimers();
    render(<ActionStatus ok="Saved" clearAfterMs={1000} />);
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toContain("Saved");
    act(() => void vi.advanceTimersByTime(1001));
    expect(region.textContent).toBe("");
  });

  it("keeps a failure with Try again until the next attempt", () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    render(<ActionStatus error="Could not save." onRetry={retry} />);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByRole("status").textContent).toContain("Could not save.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});

describe("Button busy", () => {
  it("is disabled and read out as busy while working", () => {
    const click = vi.fn();
    render(
      <Button busy onClick={click}>
        Saving…
      </Button>,
    );
    const b = screen.getByRole("button", { name: "Saving…" }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(b);
    expect(click).not.toHaveBeenCalled();
  });
});

describe("toast", () => {
  it("shows successes briefly and keeps errors until closed", () => {
    vi.useFakeTimers();
    render(<Toaster />);
    act(() => {
      toast("Saved invoice");
      toast("Could not revoke", "error");
    });
    expect(screen.getByText(/Saved invoice/)).toBeTruthy();
    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.queryByText(/Saved invoice/)).toBeNull();
    expect(screen.getByText("Could not revoke")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Could not revoke")).toBeNull();
  });

  it("copyText says whether the copy worked", async () => {
    render(<Toaster />);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) }, configurable: true });
    await act(() => copyText("x"));
    expect(screen.getByText(/Could not copy/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  });
});
