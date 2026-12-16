// Whether to offer "Add a passkey" after an emailed-code sign-in.
// The offer used to appear after every code sign-in, even on a device
// that already had a passkey (owner, 2026-12-16). This device now
// remembers, per email, that it has one or that the person said "Not
// now". Per-device convenience only: storage may be missing (private
// mode), and then the offer simply shows, as before.

const KEY = (email: string) => `friday.passkey.${email.trim().toLowerCase()}`;
const DECLINE_FOR_MS = 30 * 24 * 60 * 60 * 1000;

function read(email: string): string | null {
  try {
    return localStorage.getItem(KEY(email));
  } catch {
    return null;
  }
}

function write(email: string, value: string): void {
  if (!email) return;
  try {
    localStorage.setItem(KEY(email), value);
  } catch {
    /* private mode: nothing remembered */
  }
}

/** A passkey for this email was added or used on this device. */
export function rememberPasskeyOnDevice(email: string): void {
  write(email, "added");
}

/** The person chose "Not now": don't ask again on this device for 30 days. */
export function rememberPasskeyDeclined(email: string, now = Date.now()): void {
  write(email, `declined:${now}`);
}

/** Forget this device's passkey, e.g. after the server says it doesn't know it. */
export function forgetPasskeyOnDevice(email: string): void {
  try {
    localStorage.removeItem(KEY(email));
  } catch {
    /* nothing stored */
  }
}

export function shouldOfferPasskey(email: string, now = Date.now()): boolean {
  const v = read(email);
  if (v === "added") return false;
  if (v?.startsWith("declined:")) return now - Number(v.slice("declined:".length)) > DECLINE_FOR_MS;
  return true;
}
