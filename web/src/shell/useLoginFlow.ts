import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, WebAuthnAbortService } from "@simplewebauthn/browser";
import { markSignedInNow } from "../lib/session";
import { rememberPasskeyDeclined, shouldOfferPasskey } from "../lib/passkeyDevice";
import { useAuth } from "../lib/auth";
import { ApiError } from "../lib/api";

export type LoginMode = "passkey" | "code-email" | "code-entry" | "add-passkey";

/** The passwordless sign-in steps (passkey first, an emailed code as the
 * fallback, then the offer to add a passkey), shared by Friday's LoginPage
 * and Minions' own sign-in screen so both behave the same. */
export function useLoginFlow(initial?: LoginMode) {
  const { loginWithPasskey, requestLoginCode, verifyCode, addPasskey, loginToDemo } = useAuth();
  const navigate = useNavigate();
  const canPasskey = browserSupportsWebAuthn();

  const [mode, setMode] = useState<LoginMode>(initial ?? (canPasskey ? "passkey" : "code-email"));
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

  // Passkey autofill: while the email field shows, the browser offers this
  // device's passkeys in its suggestions; picking one signs straight in.
  // Leaving the step (or starting the passkey prompt) cancels the wait.
  useEffect(() => {
    if (mode !== "code-email" || !canPasskey) return;
    let live = true;
    void browserSupportsWebAuthnAutofill().then((ok) => {
      if (!ok || !live) return;
      loginWithPasskey({ autofill: true })
        .then(() => {
          if (!live) return;
          markSignedInNow();
          navigate("/");
        })
        .catch((err: unknown) => {
          // Cancelled or dismissed: the person carries on with the code.
          if (live && err instanceof ApiError) setError(err.message);
        });
    });
    return () => {
      live = false;
      WebAuthnAbortService.cancelCeremony();
    };
    // Restart only when the step changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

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

  // "Send a new code" on the code step: same address, stays on the step.
  const [resent, setResent] = useState(false);
  const onResendCode = () =>
    run(async () => {
      await requestLoginCode(email);
      setCode("");
      setResent(true);
    }, "Could not send a code");

  const onVerifyCode = (e: FormEvent) => {
    e.preventDefault();
    return run(async () => {
      await verifyCode(email, code);
      markSignedInNow();
      // Signed in with a code: offer a passkey, unless this device already
      // has one for this email or the person said "Not now" lately.
      if (canPasskey && shouldOfferPasskey(email)) setMode("add-passkey");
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
    setResent(false);
    setMode(m);
  };

  return {
    mode, setMode: choose, email, setEmail, code, setCode, error, submitting, canPasskey, resent,
    onDemo, onPasskeyLogin, onRequestCode, onResendCode, onVerifyCode, onAddPasskey,
    skip: () => {
      rememberPasskeyDeclined(email);
      navigate("/");
    },
  };
}
