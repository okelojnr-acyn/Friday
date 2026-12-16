import { beforeEach, describe, expect, it } from "vitest";
import { forgetPasskeyOnDevice, rememberPasskeyDeclined, rememberPasskeyOnDevice, shouldOfferPasskey } from "./passkeyDevice";

// A minimal localStorage, so the test runs in any environment.
beforeEach(() => {
  const m = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    },
  });
});

describe("the add-a-passkey offer after a code sign-in", () => {
  it("shows on a device that has no passkey for this email", () => {
    expect(shouldOfferPasskey("amina@duka.test")).toBe(true);
  });

  it("stops once this device has a passkey, whatever the email's case", () => {
    rememberPasskeyOnDevice("Amina@Duka.test");
    expect(shouldOfferPasskey(" amina@duka.test")).toBe(false);
    expect(shouldOfferPasskey("other@duka.test")).toBe(true);
  });

  it("waits 30 days after Not now", () => {
    const now = Date.UTC(2026, 11, 16);
    rememberPasskeyDeclined("amina@duka.test", now);
    expect(shouldOfferPasskey("amina@duka.test", now + 29 * 86_400_000)).toBe(false);
    expect(shouldOfferPasskey("amina@duka.test", now + 31 * 86_400_000)).toBe(true);
  });

  it("comes back when the account has no passkeys left", () => {
    rememberPasskeyOnDevice("amina@duka.test");
    forgetPasskeyOnDevice("amina@duka.test");
    expect(shouldOfferPasskey("amina@duka.test")).toBe(true);
  });

  it("still shows when storage is blocked", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    rememberPasskeyOnDevice("amina@duka.test");
    expect(shouldOfferPasskey("amina@duka.test")).toBe(true);
  });
});
