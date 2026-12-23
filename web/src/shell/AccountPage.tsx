import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { forgetPasskeyOnDevice } from "../lib/passkeyDevice";
import { Button } from "../ui/Button";
import { FieldWrap, Input } from "../ui/Field";

interface Passkey {
  id: string;
  device_label: string;
  created_at: string;
}

interface Device {
  id: string;
  label: string;
  ip: string;
  signed_in_at: string;
  last_seen_at: string;
  current: boolean;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const row = { display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "8px 0" } as const;

/** Your sign-in: passkeys (add, remove) and the devices you're signed in
 * on (sign one out, or all the others). */
export function AccountPage() {
  const { session, addPasskey, logout } = useAuth();
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, d] = await Promise.all([api.get<Passkey[]>("/auth/passkeys"), api.get<Device[]>("/auth/sessions")]);
      setPasskeys(p);
      setDevices(d);
      // No passkeys left: the next code sign-in may offer one again here.
      if (p.length === 0 && session?.email) forgetPasskeyOnDevice(session.email);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load your sign-in settings");
    }
  }, [session?.email]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const others = (devices ?? []).filter((d) => !d.current);

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">Your account</h1>
        <span className="field-label">{session?.email}</span>
      </div>
      {error ? <div className="error-banner">{error}</div> : null}

      <div className="card card-padded" style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: 16, marginTop: 0 }}>Passkeys</h2>
        <p className="field-label" style={{ marginTop: 0 }}>
          Sign in with your fingerprint or face. Add one on each phone or computer you use; without one, you sign in
          with an email code.
        </p>
        {passkeys === null ? (
          <div className="spinner">Loading…</div>
        ) : passkeys.length === 0 ? (
          <p>No passkeys yet.</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {passkeys.map((p) => (
              <li key={p.id} style={row}>
                <span>
                  {p.device_label || "Passkey"}
                  <span className="field-label" style={{ display: "block" }}>
                    Added {when(p.created_at)}
                  </span>
                </span>
                <Button disabled={busy} onClick={() => run(() => api.del(`/auth/passkeys/${encodeURIComponent(p.id)}`))}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="form-grid" style={{ marginTop: 12 }}>
          <FieldWrap label="Name this device (optional)">
            <Input value={label} maxLength={60} placeholder="e.g. Work laptop" onChange={(e) => setLabel(e.target.value)} />
          </FieldWrap>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await addPasskey({ label });
                setLabel("");
              })
            }
          >
            Add a passkey on this device
          </Button>
        </div>
      </div>

      <PhoneCard />

      <div className="card card-padded" style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: 16, marginTop: 0 }}>Devices</h2>
        <p className="field-label" style={{ marginTop: 0 }}>
          Where you're signed in. Sign out any you don't recognise; it stops working within a minute.
        </p>
        {devices === null ? (
          <div className="spinner">Loading…</div>
        ) : devices.length === 0 ? (
          <p>Devices show here from your next sign-in.</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {devices.map((d) => (
              <li key={d.id} style={row}>
                <span>
                  {d.label}
                  {d.current ? <span className="field-label"> · this device</span> : null}
                  <span className="field-label" style={{ display: "block" }}>
                    Signed in {when(d.signed_in_at)} · last active {when(d.last_seen_at)}
                    {d.ip ? ` · ${d.ip}` : ""}
                  </span>
                </span>
                <Button
                  disabled={busy}
                  onClick={() => (d.current ? logout() : run(() => api.del(`/auth/sessions/${encodeURIComponent(d.id)}`)))}
                >
                  Sign out
                </Button>
              </li>
            ))}
          </ul>
        )}
        {others.length > 1 ? (
          <Button disabled={busy} onClick={() => run(() => api.post("/auth/sessions/sign-out-others", {}))}>
            Sign out all other devices
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** A phone for sign-in codes by SMS (kernel auth/phone.go): saved only
 * once the code texted to it is typed here. Hidden on a kernel without it. */
function PhoneCard() {
  const [saved, setSaved] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api.get<{ phone: string }>("/auth/phone").then((r) => setSaved(r.phone), () => setSaved(null));
  }, []);
  if (saved === null) return null;

  async function go(fn: () => Promise<void>) {
    setBusy(true);
    setNote(null);
    try {
      await fn();
    } catch (err) {
      setNote({ ok: false, text: err instanceof ApiError ? err.message : "That didn't work; try again." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card card-padded" style={{ marginTop: 16 }}>
      <h2 style={{ fontSize: 16, marginTop: 0 }}>Phone for sign-in codes</h2>
      <p className="field-label" style={{ marginTop: 0 }}>
        Get your sign-in code by SMS instead of email, through your business's SMS. We text a code to check the number is yours.
      </p>
      {saved && !sentTo ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <strong>{saved}</strong>
          <Button size="sm" disabled={busy} onClick={() => go(async () => (await api.del("/auth/phone"), setSaved("")))}>
            Remove
          </Button>
        </div>
      ) : sentTo ? (
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void go(async () => {
              const r = await api.post<{ phone: string }>("/auth/phone/confirm", { phone: sentTo, code });
              setSaved(r.phone);
              setSentTo(null);
              setCode("");
              setNote({ ok: true, text: "Saved. You can now sign in with this number." });
            });
          }}
        >
          <FieldWrap label={`Code texted to ${sentTo}`} required>
            <Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus />
          </FieldWrap>
          <Button type="submit" variant="primary" disabled={busy}>
            Save this number
          </Button>
        </form>
      ) : (
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void go(async () => {
              const r = await api.post<{ phone: string }>("/auth/phone", { phone });
              setSentTo(r.phone);
            });
          }}
        >
          <FieldWrap label="Mobile number" required>
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0712 345 678" required />
          </FieldWrap>
          <Button type="submit" disabled={busy}>
            Text me a code
          </Button>
        </form>
      )}
      {note ? (
        <p className="field-label" role="status" style={{ color: note.ok ? undefined : "var(--danger-text)" }}>
          {note.text}
        </p>
      ) : null}
    </div>
  );
}
