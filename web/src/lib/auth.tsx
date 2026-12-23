import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { ApiError, keepSessionFresh } from "./api";
import { clearSession, fridayOwnerSession, loadSession, saveSession } from "./session";
import { pinLogin } from "./posPin";
import { rememberPasskeyOnDevice } from "./passkeyDevice";
import type { Session } from "./types";

import { KERNEL_URL } from "./runtimeConfig";

interface AuthResponse {
  token: string;
  org_id: string;
  role: Session["role"];
  email: string;
}

async function kernelFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${KERNEL_URL}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    throw new ApiError(res.status, payload.error ?? res.statusText, payload);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const kernelPost = <T,>(path: string, body?: unknown, headers?: Record<string, string>) =>
  kernelFetch<T>(path, {
    method: "POST",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

/** What an invite link offers, before joining (kernel GET /invites/{token}). */
export interface InvitePreview {
  org_name: string;
  email: string;
  full_name: string;
  role: string;
  role_words: string;
}

export const previewInvite = (token: string) => kernelFetch<InvitePreview>(`/invites/${encodeURIComponent(token)}`);

interface AuthContextValue {
  session: Session | null;
  ready: boolean;
  /** Starts a signup: stores the pending org/profile and emails a
   * verification code. No account exists yet -- call verifyCode next. */
  startSignup: (orgName: string, email: string, fullName: string) => Promise<void>;
  /** Emails a login code to an existing account. Same response whether
   * or not the email has one -- see kernel/internal/auth/handlers.go's
   * OtpRequest. */
  requestLoginCode: (email: string) => Promise<void>;
  /** Completes either flow: a pending signup, or a fallback login --
   * the server figures out which, the caller doesn't need to track it. */
  verifyCode: (email: string, code: string) => Promise<void>;
  /** Completes an invite someone else sent via Settings > Members --
   * joins their org with the role they were invited at, rather than
   * creating a brand new org (see kernel/internal/auth/invites.go's
   * AcceptInvite). */
  acceptInvite: (email: string, code: string, fullName: string) => Promise<void>;
  /** Joins through an invite link (plan section 12.6) and signs in. */
  acceptInviteLink: (token: string, fullName: string) => Promise<void>;
  /** Opens the till for the owner/admin signed in to Friday on this device. */
  openTillAsOwner: () => Promise<void>;
  /** POS clock-in's own "email me a code" -- unlike requestLoginCode,
   * this is honest about whether the email is actually known (an
   * existing account, or one an admin already invited), since the
   * silent-either-way response that's right for a public login page
   * just reads as "the email never arrived" at a shared register
   * device. See kernel/internal/auth/invites.go's PosRequestCode. */
  requestPosCode: (email: string) => Promise<void>;
  /** Completes requestPosCode -- logs in an existing account, or joins
   * the org an admin already invited this email into (never creates a
   * new org/business, unlike verifyCode's signup branch). fullName is
   * only used the first time, joining a brand new account. See
   * PosVerifyCode. */
  verifyPosCode: (email: string, code: string, fullName: string) => Promise<string>;
  /** Usernameless passkey login -- the browser's own passkey picker
   * decides which account, no email prompt at all. `autofill` waits for
   * the person to pick a passkey from the email field's suggestions
   * (WebAuthn conditional mediation) instead of opening a prompt. */
  loginWithPasskey: (opts?: { autofill?: boolean }) => Promise<void>;
  /** The demo Friday only: in as one of the demo business's people. */
  loginToDemo: (as: string) => Promise<void>;
  /** Adds a passkey to the *current* session's account (call right
   * after signup, or later from a settings screen). `platformOnly`
   * constrains the registration to a real fingerprint/Face ID (not a
   * security key) -- used by POS clock-in registration
   * (web/src/apps/pos/PosClockIn.tsx); omit for the general "add a
   * passkey to my account" flow, which stays unconstrained. */
  /** `token` overrides the current session's, for a caller that just
   * signed someone in and can't wait for React to re-render. */
  addPasskey: (opts?: { platformOnly?: boolean; token?: string; label?: string }) => Promise<void>;
  /** Cashier PIN on a trusted till (lib/posPin.ts): a POS-only session. */
  loginWithPin: (userId: string, pin: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const stored = loadSession();
    if (!stored) {
      setReady(true);
      return;
    }
    // Validate the stored token still works (it may have expired since
    // the last visit) before trusting it.
    fetch(`${KERNEL_URL}/auth/me`, { headers: { Authorization: `Bearer ${stored.token}` } })
      .then((res) => {
        if (res.ok) {
          setSession(stored);
        } else {
          clearSession();
        }
      })
      .catch(() => setSession(stored)) // network hiccup: don't log the user out for it
      .finally(() => setReady(true));
  }, []);

  // Keep a daily user signed in: refresh past half-life, on load, when the
  // tab comes back, and every half hour while it stays open.
  useEffect(() => {
    if (!session) return;
    const fresh = () =>
      void keepSessionFresh().then(() => {
        const now = loadSession();
        if (now && now.token !== session.token) setSession(now);
      });
    fresh();
    const onVisible = () => document.visibilityState === "visible" && fresh();
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(fresh, 30 * 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [session]);

  const applyAuthResponse = useCallback((resp: AuthResponse) => {
    const next: Session = { token: resp.token, orgId: resp.org_id, role: resp.role, email: resp.email };
    saveSession(next);
    setSession(next);
  }, []);

  const startSignup = useCallback(async (orgName: string, email: string, fullName: string) => {
    await kernelPost("/auth/register", { org_name: orgName, email, full_name: fullName });
  }, []);

  const requestLoginCode = useCallback(async (email: string) => {
    await kernelPost("/auth/otp/request", loginTarget(email));
  }, []);

  const verifyCode = useCallback(
    async (email: string, code: string) => {
      const resp = await kernelPost<AuthResponse>("/auth/otp/verify", { ...loginTarget(email), code });
      applyAuthResponse(resp);
    },
    [applyAuthResponse],
  );

  const acceptInvite = useCallback(
    async (email: string, code: string, fullName: string) => {
      const resp = await kernelPost<AuthResponse>("/auth/invites/accept", { email, code, full_name: fullName });
      applyAuthResponse(resp);
    },
    [applyAuthResponse],
  );

  const acceptInviteLink = useCallback(
    async (token: string, fullName: string) => {
      const resp = await kernelPost<AuthResponse>(`/invites/${encodeURIComponent(token)}/accept`, { full_name: fullName });
      applyAuthResponse(resp);
    },
    [applyAuthResponse],
  );

  // The till on the owner's own device: a separate session from their
  // Friday sign-in (kernel POST /auth/till-session), so clocking out at
  // the till doesn't sign them out of Friday.
  const openTillAsOwner = useCallback(async () => {
    const owner = fridayOwnerSession();
    if (!owner) throw new Error("Sign in to Friday first");
    applyAuthResponse(
      await kernelPost<AuthResponse>("/auth/till-session", undefined, { Authorization: `Bearer ${owner.token}` }),
    );
  }, [applyAuthResponse]);

  const requestPosCode = useCallback(async (email: string) => {
    await kernelPost("/auth/pos/code", { email });
  }, []);

  const verifyPosCode = useCallback(
    async (email: string, code: string, fullName: string) => {
      const resp = await kernelPost<AuthResponse>("/auth/pos/verify", { email, code, full_name: fullName });
      applyAuthResponse(resp);
      return resp.token;
    },
    [applyAuthResponse],
  );

  const loginToDemo = useCallback(
    async (as: string) => applyAuthResponse(await kernelPost<AuthResponse>("/auth/demo", { as })),
    [applyAuthResponse],
  );

  const loginWithPasskey = useCallback(async (opts?: { autofill?: boolean }) => {
    const { session_id, publicKey } = await kernelPost<{
      session_id: string;
      publicKey: PublicKeyCredentialRequestOptionsJSON;
    }>("/auth/passkey/login-options");
    const responseJSON = await startAuthentication({ optionsJSON: publicKey, useBrowserAutofill: opts?.autofill ?? false });
    let resp: AuthResponse;
    try {
      resp = await kernelFetch<AuthResponse>(`/auth/passkey/login-verify?session_id=${session_id}`, {
        method: "POST",
        body: JSON.stringify(responseJSON),
      });
    } catch (err) {
      // A passkey the server never stored (a set-up that failed half way):
      // ask the browser and OS to forget it, so the prompt stops offering
      // it. Chrome 132+; elsewhere this is skipped and the message explains.
      if (err instanceof ApiError && err.data.code === "unknown_credential") {
        const signal = (
          PublicKeyCredential as unknown as {
            signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void>;
          }
        ).signalUnknownCredential;
        await signal?.({ rpId: window.location.hostname, credentialId: String(err.data.credential_id) }).catch(() => {});
      }
      throw err;
    }
    rememberPasskeyOnDevice(resp.email);
    applyAuthResponse(resp);
  }, [applyAuthResponse]);

  const addPasskey = useCallback(
    async (opts?: { platformOnly?: boolean; token?: string; label?: string }) => {
      const token = opts?.token ?? session?.token;
      if (!token) throw new Error("addPasskey requires an active session");
      const authHeader = { Authorization: `Bearer ${token}` };
      const query = opts?.platformOnly ? "?purpose=pos" : "";
      const { session_id, publicKey } = await kernelPost<{
        session_id: string;
        publicKey: PublicKeyCredentialCreationOptionsJSON;
      }>(`/auth/passkey/register-options${query}`, undefined, authHeader);
      const responseJSON = await startRegistration({ optionsJSON: publicKey });
      const label = opts?.label ? `&device_label=${encodeURIComponent(opts.label.slice(0, 60))}` : "";
      await kernelFetch(`/auth/passkey/register-verify?session_id=${session_id}${label}`, {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify(responseJSON),
      });
      // Someone else's token (the till's clock-in) says nothing about the
      // person signed in on this device.
      if (!opts?.token && session?.email) rememberPasskeyOnDevice(session.email);
    },
    [session],
  );

  const loginWithPin = useCallback(
    async (userId: string, pin: string) => {
      applyAuthResponse(await pinLogin(userId, pin));
    },
    [applyAuthResponse],
  );

  const logout = useCallback(() => {
    // End this device's session too, so it leaves "Devices" (best effort).
    if (session?.token) {
      void fetch(`${KERNEL_URL}/auth/sessions/sign-out`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.token}` },
      }).catch(() => {});
    }
    clearSession();
    setSession(null);
  }, [session]);

  const value = useMemo(
    () => ({
      session,
      ready,
      startSignup,
      requestLoginCode,
      verifyCode,
      acceptInvite,
      acceptInviteLink,
      requestPosCode,
      verifyPosCode,
      openTillAsOwner,
      loginWithPasskey,
      loginToDemo,
      addPasskey,
      loginWithPin,
      logout,
    }),
    [
      session,
      ready,
      startSignup,
      requestLoginCode,
      verifyCode,
      acceptInvite,
      acceptInviteLink,
      requestPosCode,
      verifyPosCode,
      openTillAsOwner,
      loginWithPasskey,
      loginToDemo,
      addPasskey,
      loginWithPin,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

/** What someone typed to sign in: an email, or (no "@") a phone that
 * gets its code by SMS (kernel auth/phone.go). */
export function loginTarget(typed: string): { email: string } | { phone: string } {
  const t = typed.trim();
  return t.includes("@") ? { email: t } : { phone: t };
}
