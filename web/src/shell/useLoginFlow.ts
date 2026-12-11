import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { markSignedInNow } from "../lib/session";
import { useAuth } from "../lib/auth";
import { ApiError } from "../lib/api";

export type LoginMode = "passkey" | "code-email" | "code-entry" | "add-passkey";

/** The passwordless sign-in steps (passkey first, an emailed code as the
 * fallback, then the offer to add a passkey), shared by Friday's LoginPage
 * and Minions' own sign-in screen so both behave the same. */
export function useLoginFlow() {
  const { loginWithPasskey, requestLoginCode, verifyCode, addPasskey, loginToDemo } = useAuth();
  const navigate = useNavigate();
  const canPasskey = browserSupportsWebAuthn();

  const [mode, setMode] = useState<LoginMode>(canPasskey ? "passkey" : "code-email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Server errors show their message; a browser error (a cancelled
  // fingerprint prompt) shows the plain fallback, except where `anyError`.
  async function run(work: () => Promise<void>, fallback: string, anyError = false) {
    setError(null);
    setSubmitting(true);
    try {
      await work();
    } catch (err) {
      const shown = err instanceof ApiError || (anyError && err instanceof Error);
      setError(shown ? (err as Error).message : fallback);
    } finally {
      setSubmitting(false);
    }
  }

  const onDemo = (as: string) =>
    run(async () => {
      await loginToDemo(as);
      markSignedInNow(); // on the till, this was the clock-in
      navigate("/");
    }, "Couldn't open the demo; try again");

  const onPasskeyLogin = () =>
    run(async () => {
      await loginWithPasskey();
      markSignedInNow();
      navigate("/");
    }, "Could not sign in with that passkey");

  const onRequestCode = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      await requestLoginCode(email);
      setMode("code-entry");
    }, "Could not send a code");
  };

  const onVerifyCode = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      await verifyCode(email, code);
      markSignedInNow();
      // Signed in with a code: no passkey for this address on this device
      // (a new phone, or this Friday moved to a new domain). Offer one.
      if (canPasskey) setMode("add-passkey");
      else navigate("/");
    }, "Invalid or expired code");
  };

  const onAddPasskey = () =>
    run(async () => {
      await addPasskey();
      navigate("/");
    }, "Could not add a passkey", true);

  const choose = (m: LoginMode) => {
    setError(null);
    setMode(m);
  };

  return {
    mode, setMode: choose, email, setEmail, code, setCode, error, submitting, canPasskey,
    onDemo, onPasskeyLogin, onRequestCode, onVerifyCode, onAddPasskey, skip: () => navigate("/"),
  };
}
