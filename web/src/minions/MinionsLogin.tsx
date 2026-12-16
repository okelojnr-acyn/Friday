import { useEffect, useRef, useState } from "react";
import { useDemoRoles } from "../lib/demo";
import { Icon } from "../ui/Icon";
import { useLoginFlow, type LoginMode } from "../shell/useLoginFlow";

/** Minions' own way in. Two views, in the layout staff apps use: a welcome
 * (a full-bleed photo, a rounded sheet with three slides and two buttons)
 * and the sign-in sheet (Passkey | Email code). The steps are Friday's own
 * (useLoginFlow): passwordless, and no self-signup, because staff are
 * invited by their manager. The photos are illustrations, not customers. */

const SLIDES = [
  { img: "/minions/welcome-day.webp", plain: "Your day,", bold: "sorted", text: "Today's tasks and who's in, the moment you open the app." },
  { img: "/minions/welcome-claims.webp", plain: "Claims,", bold: "paid back", text: "Snap the receipt, send the claim and follow it from Sent to Paid." },
  { img: "/minions/welcome-pay.webp", plain: "Your pay,", bold: "in plain sight", text: "Your payslip and advances, without asking the office." },
] as const;

const SEEN = "minions-welcome-seen";
const seen = () => {
  try {
    return localStorage.getItem(SEEN) === "1";
  } catch {
    return false;
  }
};

export function MinionsLogin() {
  const flow = useLoginFlow();
  const [view, setView] = useState<"welcome" | "signin">(seen() ? "signin" : "welcome");

  const open = (mode: LoginMode) => {
    try {
      localStorage.setItem(SEEN, "1");
    } catch {
      /* private mode: the welcome shows again next time */
    }
    flow.setMode(mode);
    setView("signin");
  };

  return view === "welcome" ? (
    <Welcome onSignIn={() => open(flow.canPasskey ? "passkey" : "code-email")} onEmail={() => open("code-email")} />
  ) : (
    <SignIn flow={flow} onBack={() => setView("welcome")} />
  );
}

function Brand() {
  return (
    <span className="mw-brand">
      <img src="/minions-icon.svg" alt="" width={28} height={28} />
      Minions
    </span>
  );
}

function Welcome({ onSignIn, onEmail }: { onSignIn: () => void; onEmail: () => void }) {
  const [at, setAt] = useState(0);
  const touch = useRef<number | null>(null);
  const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Slides move on by themselves every 5 s, unless the person asked for less motion.
  useEffect(() => {
    if (reduced) return;
    const t = setTimeout(() => setAt((i) => (i + 1) % SLIDES.length), 5000);
    return () => clearTimeout(t);
  }, [at, reduced]);

  const go = (d: number) => setAt((i) => (i + d + SLIDES.length) % SLIDES.length);
  const s = SLIDES[at]!;

  return (
    <div
      className="mw"
      onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
      onTouchEnd={(e) => {
        const x = touch.current;
        const end = e.changedTouches[0]?.clientX;
        touch.current = null;
        if (x != null && end != null && Math.abs(end - x) > 40) go(end < x ? 1 : -1);
      }}
    >
      <div className="mw-photo" aria-hidden="true">
        {SLIDES.map((sl, i) => (
          <img key={sl.img} src={sl.img} alt="" className={i === at ? "on" : undefined} fetchPriority={i === 0 ? "high" : "low"} />
        ))}
      </div>
      <Brand />
      <section className="mw-sheet" aria-roledescription="carousel" aria-label="What Minions does">
        <div className="mw-dots" role="tablist" aria-label="Slides">
          {SLIDES.map((sl, i) => (
            <button
              key={sl.img}
              type="button"
              role="tab"
              aria-selected={i === at}
              aria-label={`Slide ${i + 1} of ${SLIDES.length}`}
              className={i === at ? "on" : undefined}
              onClick={() => setAt(i)}
            />
          ))}
        </div>
        <div className="mw-copy" aria-live="polite">
          <h1 className="mw-title">
            {s.plain} <em>{s.bold}</em>
          </h1>
          <p className="mw-text">{s.text}</p>
        </div>
        <div className="mw-buttons">
          <button type="button" className="mw-btn ghost" onClick={onEmail}>
            Email code
          </button>
          <button type="button" className="mw-btn" onClick={onSignIn}>
            Sign in
          </button>
        </div>
      </section>
    </div>
  );
}

const emailOk = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

function SignIn({ flow, onBack }: { flow: ReturnType<typeof useLoginFlow>; onBack: () => void }) {
  const demo = useDemoRoles();
  const { mode, setMode, email, setEmail, code, setCode, error, submitting } = flow;
  const tab: "passkey" | "email" = mode === "passkey" ? "passkey" : "email";

  return (
    <div className="mw mw-signin">
      <div className="mw-photo short" aria-hidden="true">
        <img src="/minions/welcome-pay.webp" alt="" className="on" />
      </div>
      <button type="button" className="mw-back" onClick={onBack} aria-label="Back">
        <Icon name="chevron-down" size={22} />
      </button>
      <Brand />
      <section className="mw-sheet">
        <h1 className="mw-title center">
          Hi, <em>welcome</em>
        </h1>
        <p className="mw-text center">Sign in to your team's Minions.</p>

        {error ? (
          <p className="mw-error" role="alert">
            {error}
          </p>
        ) : null}

        {demo ? (
          <div className="mw-form">
            <p className="mw-text">A sample shop and its staff. Everything goes back to the start every night.</p>
            {[...demo].sort().map((as) => (
              <button key={as} type="button" className="mw-btn wide" disabled={submitting} onClick={() => void flow.onDemo(as)}>
                Try as {as.charAt(0).toUpperCase() + as.slice(1)}
              </button>
            ))}
          </div>
        ) : mode === "add-passkey" ? (
          <div className="mw-form">
            <p className="mw-text">Signed in. Next time, use your fingerprint or face instead of a code: add a passkey on this phone.</p>
            <button type="button" className="mw-btn wide" disabled={submitting} onClick={() => void flow.onAddPasskey()} autoFocus>
              {submitting ? "Adding..." : "Add a passkey"}
            </button>
            <button type="button" className="mw-btn ghost wide" onClick={flow.skip}>
              Not now
            </button>
          </div>
        ) : (
          <>
            {flow.canPasskey ? (
              <div className="mw-switch" role="tablist" aria-label="How to sign in">
                <button type="button" role="tab" aria-selected={tab === "passkey"} onClick={() => setMode("passkey")}>
                  Passkey
                </button>
                <button type="button" role="tab" aria-selected={tab === "email"} onClick={() => setMode("code-email")}>
                  Email code
                </button>
              </div>
            ) : null}

            {mode === "passkey" ? (
              <div className="mw-form">
                <p className="mw-label">Sign in with your fingerprint or face</p>
                <button type="button" className="mw-btn wide" disabled={submitting} onClick={() => void flow.onPasskeyLogin()}>
                  <Icon name="key" size={18} /> {submitting ? "Signing in..." : "Continue with a passkey"}
                </button>
              </div>
            ) : mode === "code-email" ? (
              <form className="mw-form" onSubmit={(e) => void flow.onRequestCode(e)}>
                <label className="mw-label" htmlFor="mw-email">
                  Your work email
                </label>
                <input
                  id="mw-email"
                  className="mw-input"
                  type="email"
                  name="email"
                  autoComplete="username webauthn"
                  inputMode="email"
                  placeholder="you@yourbusiness.co.ke"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
                <button type="submit" className="mw-btn wide" disabled={submitting || !emailOk(email)}>
                  {submitting ? "Sending..." : "Continue"}
                </button>
              </form>
            ) : (
              <form className="mw-form" onSubmit={(e) => void flow.onVerifyCode(e)}>
                <label className="mw-label" htmlFor="mw-code">
                  The 6-digit code sent to {email}
                </label>
                <input
                  id="mw-code"
                  className="mw-input code"
                  name="one-time-code"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  required
                  autoFocus
                />
                <button type="submit" className="mw-btn wide" disabled={submitting || code.length !== 6}>
                  {submitting ? "Checking..." : "Sign in"}
                </button>
                <button type="button" className="mw-link" onClick={() => setMode("code-email")}>
                  Use another email
                </button>
              </form>
            )}
          </>
        )}

        <p className="mw-foot">New to the team? Your manager adds you in Friday; open the invite they send.</p>
      </section>
    </div>
  );
}
