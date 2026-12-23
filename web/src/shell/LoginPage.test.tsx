// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@simplewebauthn/browser", () => ({
  browserSupportsWebAuthn: () => true,
  browserSupportsWebAuthnAutofill: () => Promise.resolve(false),
  WebAuthnAbortService: { cancelCeremony: () => {} },
}));
const requestLoginCode = vi.fn(() => Promise.resolve());
const loginWithPasskey = vi.fn(() => Promise.resolve());
vi.mock("../lib/auth", () => ({
  useAuth: () => ({ loginWithPasskey, requestLoginCode, verifyCode: vi.fn(), addPasskey: vi.fn(), loginToDemo: vi.fn() }),
}));
vi.mock("../lib/demo", () => ({ useDemoRoles: () => null }));

import { LoginPage } from "./LoginPage";

const show = () =>
  render(
    <MemoryRouter>
      <LoginPage />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("log in", () => {
  it("is one screen: email first, a code, or a passkey", () => {
    show();
    expect(screen.getByLabelText(/Email or phone/).getAttribute("autocomplete")).toBe("username webauthn");
    expect(screen.getByRole("button", { name: "Email me a code" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Sign in with a passkey/ }));
    expect(loginWithPasskey).toHaveBeenCalled();
  });

  it("asks for the code with the phone's autofill, and can send a new one or start again", async () => {
    show();
    fireEvent.change(screen.getByLabelText(/Email or phone/), { target: { value: "juma@duka.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    const code = await screen.findByLabelText(/6-digit code/);
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    fireEvent.change(code, { target: { value: "12a34" } });
    expect((code as HTMLInputElement).value).toBe("1234");
    fireEvent.click(screen.getByRole("button", { name: "Send a new code" }));
    expect(await screen.findByText(/A new code is on its way/)).toBeTruthy();
    expect(requestLoginCode).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Use a different email" }));
    expect(screen.getByRole("button", { name: "Email me a code" })).toBeTruthy();
  });

  it("texts the code when a phone is typed", async () => {
    show();
    fireEvent.change(screen.getByLabelText(/Email or phone/), { target: { value: "0712 345 678" } });
    fireEvent.click(screen.getByRole("button", { name: "Text me a code" }));
    expect(await screen.findByText(/We texted a 6-digit code to/)).toBeTruthy();
    expect(requestLoginCode).toHaveBeenCalledWith("0712 345 678");
    expect(screen.getByRole("button", { name: "Use a different number" })).toBeTruthy();
  });
});
