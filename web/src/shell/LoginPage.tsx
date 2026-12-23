import { Link } from "react-router-dom";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { useDemoRoles } from "../lib/demo";
import { Button } from "../ui/Button";
import { FieldWrap, Input } from "../ui/Field";
import { AuthShell } from "../ui/AuthShell";
import { waitingTillBill } from "../lib/hospitality";
import { Icon } from "../ui/Icon";
import { useLoginFlow } from "./useLoginFlow";

/** Passwordless throughout. One screen, like Google's, GitHub's and
 * Stripe's sign-in (owner 2026-12-24: the login page needed a better
 * design): the email first, with this device's passkeys offered in the
 * field's own suggestions, "Email me a code", and "Sign in with a passkey"
 * under an "or". No password field anywhere. The steps live in
 * useLoginFlow, shared with Minions' own sign-in screen. */
export function LoginPage() {
  const demo = useDemoRoles();
  const {
    mode, setMode, email, setEmail, code, setCode, error, submitting, resent,
    onDemo, onPasskeyLogin, onRequestCode, onResendCode, onVerifyCode, onAddPasskey, skip,
  } = useLoginFlow("code-email");

  // No "@": a phone saved on the account, whose code comes by SMS.
  const byPhone = !!email.trim() && !email.includes("@");
  // The till (pos.html) signs in on its own; say so, and which bill is waiting.
  const till = typeof window !== "undefined" && window.location.pathname.startsWith("/pos");
  const waiting = till ? waitingTillBill() : null;
  return (
    <AuthShell
      title={demo ? "Try Friday" : till ? "Sign in to the till" : "Log in to Friday"}
      lead={demo ? undefined : till ? "The till keeps its own sign-in, so a cashier never takes over your Friday." : "No password: a code by email or SMS, or your fingerprint or face with a passkey."}
      note={waiting ? `Waiting to be paid: ${waiting}` : undefined}
    >
        {error ? <div className="error-banner">{error}</div> : null}
        {demo ? (
          <div className="form-grid" style={{ marginBottom: 12 }}>
            <p className="field-label" style={{ margin: 0 }}>
              A sample shop with its sales, stock, books and staff. Try anything: it all goes back to the start every night.
            </p>
            {/* Owner first: what the shop looks like to the person who runs it. */}
            {[...demo].sort((a, b) => (a === "owner" ? -1 : b === "owner" ? 1 : a.localeCompare(b))).map((as) => (
              <Button key={as} type="button" variant={as === "owner" ? "primary" : "secondary"} disabled={submitting} onClick={() => void onDemo(as)}>
                Try as {as.charAt(0).toUpperCase() + as.slice(1)}
              </Button>
            ))}
          </div>
        ) : null}

        {/* The demo has only its own people: no sign-in or sign-up of a real account. */}
        {demo ? null : (
        <>
        {mode === "passkey" || mode === "code-email" ? (
          <form onSubmit={onRequestCode} className="form-grid">
            <FieldWrap label="Email or phone" required>
              <Input
                type="text"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="username webauthn"
                placeholder="you@yourbusiness.com or 0712 345 678"
                required
                autoFocus
              />
            </FieldWrap>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Sending..." : byPhone ? "Text me a code" : "Email me a code"}
            </Button>
            {browserSupportsWebAuthn() ? (
              <>
                <div className="auth-or" aria-hidden="true">
                  <span>or</span>
                </div>
                <Button type="button" onClick={onPasskeyLogin} disabled={submitting}>
                  <Icon name="key" size={14} /> Sign in with a passkey
                </Button>
              </>
            ) : null}
          </form>
        ) : mode === "add-passkey" ? (
          <div className="form-grid">
            <p style={{ margin: 0 }}>
              Signed in. Next time, use your fingerprint or face instead of an email code: add a passkey on this device.
            </p>
            <Button type="button" variant="primary" onClick={onAddPasskey} disabled={submitting} autoFocus>
              <Icon name="key" size={14} /> {submitting ? "Adding..." : "Add a passkey"}
            </Button>
            <Button type="button" onClick={skip}>
              Not now
            </Button>
          </div>
        ) : (
          <form onSubmit={onVerifyCode} className="form-grid">
            <p className="field-label" role="status">
              {resent ? "A new code is on its way to " : byPhone ? "We texted a 6-digit code to " : "We sent a 6-digit code to "}
              <strong>{email}</strong>. It works for 10 minutes.
            </p>
            <FieldWrap label="6-digit code" required>
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                autoFocus
              />
            </FieldWrap>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Verifying..." : "Verify and log in"}
            </Button>
            <p className="field-label auth-links">
              <button type="button" className="link-button" onClick={() => void onResendCode()} disabled={submitting}>
                Send a new code
              </button>
              <button type="button" className="link-button" onClick={() => (setCode(""), setMode("code-email"))}>
                {byPhone ? "Use a different number" : "Use a different email"}
              </button>
            </p>
          </form>
        )}

        <p className="field-label" style={{ marginTop: 16 }}>
          New here? <a href="https://fridayhost.dev/signup">Set up your business</a> or{" "}
          <Link to="/join">join with an invite</Link>
        </p>
        </>
        )}
    </AuthShell>
  );
}
