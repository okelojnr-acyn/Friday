import { Link } from "react-router-dom";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { useDemoRoles } from "../lib/demo";
import { Button } from "../ui/Button";
import { FieldWrap, Input } from "../ui/Field";
import { AuthShell } from "../ui/AuthShell";
import { waitingTillBill } from "../lib/hospitality";
import { Icon } from "../ui/Icon";
import { useLoginFlow } from "./useLoginFlow";

/** Passwordless throughout, matching Acyn Wallet's model: a passkey is
 * the primary path (usernameless -- the browser's own picker decides
 * which account, no email prompt), an emailed one-time code is the only
 * fallback. No password field anywhere. The steps live in useLoginFlow,
 * shared with Minions' own sign-in screen. */
export function LoginPage() {
  const demo = useDemoRoles();
  const {
    mode, setMode, email, setEmail, code, setCode, error, submitting,
    onDemo, onPasskeyLogin, onRequestCode, onVerifyCode, onAddPasskey, skip,
  } = useLoginFlow();

  // The till (pos.html) signs in on its own; say so, and which bill is waiting.
  const till = typeof window !== "undefined" && window.location.pathname.startsWith("/pos");
  const waiting = till ? waitingTillBill() : null;
  return (
    <AuthShell
      title={demo ? "Try Friday" : till ? "Sign in to the till" : "Log in to Friday"}
      lead={demo ? undefined : till ? "The till keeps its own sign-in, so a cashier never takes over your Friday." : "With a passkey (your fingerprint, face or PIN), or a code we email you."}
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
        {mode === "passkey" ? (
          <div className="form-grid">
            <Button type="button" variant="primary" onClick={onPasskeyLogin} disabled={submitting}>
              <Icon name="key" size={14} /> {submitting ? "Signing in..." : "Continue with a passkey"}
            </Button>
            <p className="field-label" style={{ textAlign: "center", marginTop: 4 }}>
              <a href="#" onClick={(e) => (e.preventDefault(), setMode("code-email"))}>
                Use an email code instead
              </a>
            </p>
          </div>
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
        ) : mode === "code-email" ? (
          <form onSubmit={onRequestCode} className="form-grid">
            <FieldWrap label="Email" required>
              <Input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="username webauthn"
                required
                autoFocus
              />
            </FieldWrap>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Sending..." : "Email me a code"}
            </Button>
            {browserSupportsWebAuthn() ? (
              <p className="field-label" style={{ textAlign: "center" }}>
                <a href="#" onClick={(e) => (e.preventDefault(), setMode("passkey"))}>
                  Use a passkey instead
                </a>
              </p>
            ) : null}
          </form>
        ) : (
          <form onSubmit={onVerifyCode} className="form-grid">
            <p className="field-label">Code sent to {email}.</p>
            <FieldWrap label="6-digit code" required>
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                maxLength={6}
                required
                autoFocus
              />
            </FieldWrap>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Verifying..." : "Verify and log in"}
            </Button>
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
