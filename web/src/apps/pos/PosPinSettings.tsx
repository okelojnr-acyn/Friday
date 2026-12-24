import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { TillSheet } from "./TillSheet";
import { useAuth } from "../../lib/auth";
import { ApiError } from "../../lib/api";
import { qrShape, type QrShape } from "../../lib/qr";
import {
  clearPosPin,
  forgetThisTill,
  listPosDevices,
  listPosPinEvents,
  listPosPins,
  myPosPin,
  posDeviceId,
  posDeviceToken,
  revokePosDevice,
  setMyPosPin,
  setPosPinFor,
  addPosCashier,
  cashierTelegramLink,
  isTillOnly,
  trustThisTill,
  unlockPosPin,
  type PosCashier,
  type PosDevice,
  type PosPinEvent,
} from "../../lib/posPin";

const EVENT_LABEL: Record<string, string> = {
  signin: "signed in with PIN",
  wrong_pin: "wrong PIN",
  locked: "PIN locked (5 wrong)",
  unlocked: "PIN unlocked",
  pin_set: "PIN set",
  pin_cleared: "PIN removed",
  device_enrolled: "till trusted",
  device_revoked: "till no longer trusted",
};

function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function errText(err: unknown, fallback: string) {
  // ApiError is an Error too; a plain Error is our own check ("type the name").
  return err instanceof Error && err.message ? err.message : fallback;
}

/** "Cashier PIN" sheet from the till menu. Everyone on a full session can
 * set their own PIN; owners and admins also trust this till, manage
 * people's PINs and see PIN activity. A PIN session sees an explanation
 * only: PIN changes need the fingerprint. */
export function PosPinSettings({ onClose }: { onClose: () => void }) {
  const { session } = useAuth();
  const viaPin = session ? tokenVia(session.token) === "pos" : false;
  const manager = !viaPin && (session?.role === "owner" || session?.role === "admin");

  return (
    <TillSheet label="Cashier PIN" onClose={onClose} className="till-pin-sheet">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: 22 }}>Cashier PIN</h2>
        <button type="button" className="till-chip glass" style={{ cursor: "pointer" }} onClick={onClose}>
          Done
        </button>
      </div>
      {viaPin ? (
        <p className="till-text">
          You signed in with your PIN. To change PINs or trust this till, clock in with your fingerprint.
        </p>
      ) : (
        <>
          <MyPin />
          {manager ? <ManagerPanel /> : null}
        </>
      )}
    </TillSheet>
  );
}

function tokenVia(token: string): string | undefined {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return (JSON.parse(atob(part)) as { via?: string }).via;
  } catch {
    return undefined;
  }
}

function PinInput({ onSubmit, label }: { onSubmit: (pin: string) => Promise<void>; label: string }) {
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(pin)) return setMsg({ ok: false, text: "A PIN is exactly 6 digits." });
    if (pin !== again) return setMsg({ ok: false, text: "The two PINs don't match." });
    setBusy(true);
    setMsg(null);
    try {
      await onSubmit(pin);
      setPin("");
      setAgain("");
      setMsg({ ok: true, text: "PIN saved." });
    } catch (err) {
      setMsg({ ok: false, text: errText(err, "Could not save the PIN") });
    } finally {
      setBusy(false);
    }
  }

  const field = (v: string, set: (s: string) => void, ph: string) => (
    <input
      aria-label={ph === "Again" ? "Type the PIN again" : "PIN, 6 digits"}
      className="till-pin-input"
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={6}
      placeholder={ph}
      value={v}
      onChange={(e) => set(e.target.value.replace(/\D/g, ""))}
    />
  );
  return (
    <form onSubmit={submit} className="till-pin-form">
      {field(pin, setPin, "6 digits")}
      {field(again, setAgain, "Again")}
      <button type="submit" className="till-btn primary" disabled={busy}>
        {busy ? "Saving…" : label}
      </button>
      {msg ? <span className={msg.ok ? "till-pin-ok" : "till-pin-err"}>{msg.text}</span> : null}
    </form>
  );
}

function MyPin() {
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    myPosPin().then((r) => setHas(r.has_pin)).catch(() => setHas(null));
  }, []);
  return (
    <section className="till-pin-section">
      <h3>My PIN</h3>
      <p className="till-text">
        {has ? "You have a PIN. Set a new one to change it." : "For when the fingerprint doesn't work, on a till a manager trusted."}
      </p>
      <PinInput label={has ? "Change my PIN" : "Set my PIN"} onSubmit={async (p) => (await setMyPosPin(p), setHas(true))} />
    </section>
  );
}

function ManagerPanel() {
  const [devices, setDevices] = useState<PosDevice[]>([]);
  const [people, setPeople] = useState<PosCashier[]>([]);
  const [events, setEvents] = useState<PosPinEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tillName, setTillName] = useState("Till");
  const [settingFor, setSettingFor] = useState<string | null>(null);
  const [telegram, setTelegram] = useState<{ userId: string; link: string; qr: QrShape | null } | null>(null);
  const [trusted, setTrusted] = useState(!!posDeviceToken());
  const thisId = posDeviceId();
  // The banner sits at the top of a long sheet: bring each new error into view.
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [error]);

  const load = useCallback(async () => {
    try {
      const [d, p, e] = await Promise.all([listPosDevices(), listPosPins(), listPosPinEvents()]);
      setDevices(d);
      setPeople(p);
      setEvents(e);
    } catch (err) {
      setError(errText(err, "Could not load PIN settings"));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const act = (fn: () => Promise<unknown>) => async () => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(errText(err, "That didn't work"));
    }
  };

  return (
    <>
      {error ? (
        <div className="error-banner" role="alert" ref={errorRef}>
          {error}
        </div>
      ) : null}
      <section className="till-pin-section">
        <h3>This till</h3>
        {trusted ? (
          <p className="till-text">Trusted: cashiers can sign in here with their PIN.</p>
        ) : (
          <div className="till-pin-form">
            <input className="till-pin-input wide" value={tillName} onChange={(e) => setTillName(e.target.value)} placeholder="Till name" />
            <button
              type="button"
              className="till-btn primary"
              onClick={act(async () => (await trustThisTill(tillName), setTrusted(true)))}
            >
              Trust this till for PIN sign-in
            </button>
          </div>
        )}
        {devices.length ? (
          <ul className="till-pin-list">
            {devices.map((d) => (
              <li key={d.id}>
                <span>
                  <b>{d.name}</b>
                  {d.id === thisId ? " (this till)" : ""}
                  <small>
                    {d.revoked_at ? ` · removed ${when(d.revoked_at)}` : d.last_used_at ? ` · last PIN sign-in ${when(d.last_used_at)}` : " · no PIN sign-in yet"}
                  </small>
                </span>
                {!d.revoked_at ? (
                  <button
                    type="button"
                    className="till-chip glass"
                    onClick={act(async () => {
                      await revokePosDevice(d.id);
                      if (d.id === thisId) {
                        forgetThisTill();
                        setTrusted(false);
                      }
                    })}
                  >
                    Stop trusting
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="till-pin-section">
        <h3>People</h3>
        <ul className="till-pin-list">
          {people.map((p) => (
            <li key={p.user_id}>
              <span>
                <b>{p.name || p.email}</b>
                <small>
                  {isTillOnly(p.email) ? " · till only" : ""}
                  {" "}
                  · {p.has_pin ? (p.locked_until ? `locked until ${new Date(p.locked_until).toLocaleTimeString([], { timeStyle: "short" })}` : "has a PIN") : "no PIN"}
                </small>
              </span>
              <span style={{ display: "flex", gap: 6 }}>
                {p.locked_until ? (
                  <button type="button" className="till-chip glass" onClick={act(() => unlockPosPin(p.user_id))}>
                    Unlock
                  </button>
                ) : null}
                <button type="button" className="till-chip glass" onClick={() => setSettingFor(settingFor === p.user_id ? null : p.user_id)}>
                  {p.has_pin ? "Reset PIN" : "Set PIN"}
                </button>
                {p.has_pin ? (
                  <button type="button" className="till-chip glass" onClick={act(() => clearPosPin(p.user_id))}>
                    Remove PIN
                  </button>
                ) : null}
                {isTillOnly(p.email) ? (
                  <button
                    type="button"
                    className="till-chip glass"
                    onClick={act(async () => {
                      try {
                        const { link } = await cashierTelegramLink(p.user_id);
                        // No QR (encoder didn't load): the link and Copy/Share still work.
                        setTelegram({ userId: p.user_id, link, qr: await qrShape(link).catch(() => null) });
                      } catch (err) {
                        // A kernel from before cashier links: say so plainly.
                        if (err instanceof ApiError && err.status === 404 && !err.message.includes("person")) {
                          throw new Error("Update Friday (Friday Host, Update) to link a cashier's Telegram.");
                        }
                        if (err instanceof ApiError && err.status === 409 && err.message.includes("bot")) {
                          throw new Error("Guss isn't connected to this business yet. Set Guss up in Friday Host first, then link the cashier.");
                        }
                        throw err;
                      }
                    })}
                  >
                    Link Telegram
                  </button>
                ) : null}
              </span>
              {telegram?.userId === p.user_id ? (
                <div style={{ flexBasis: "100%" }} className="till-text">
                  <p>
                    {telegram.qr ? "Have " + (p.name || "the cashier") + " scan this with their phone camera, or send them the link. " : "Send this to " + (p.name || "the cashier") + " and have them open it on their phone in Telegram. "}
                    It works once, for 15 minutes, and links their Telegram to Guss as this cashier.
                  </p>
                  {telegram.qr ? (
                    // Dark on white in either theme: phone cameras need the contrast.
                    <svg
                      role="img"
                      aria-label={`QR code: Telegram link for ${p.name || "the cashier"}`}
                      width={220}
                      height={220}
                      viewBox={`-4 -4 ${telegram.qr.size + 8} ${telegram.qr.size + 8}`}
                      shapeRendering="crispEdges"
                      style={{ display: "block", background: "#fff", borderRadius: 8, margin: "8px 0" }}
                    >
                      <rect x={-4} y={-4} width={telegram.qr.size + 8} height={telegram.qr.size + 8} fill="#fff" />
                      <path d={telegram.qr.d} fill="#000" />
                    </svg>
                  ) : null}
                  <p style={{ wordBreak: "break-all" }}>
                    <a href={telegram.link} target="_blank" rel="noreferrer">
                      {telegram.link}
                    </a>
                  </p>
                  <span style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="till-chip glass"
                      onClick={() => navigator.clipboard?.writeText(telegram.link).catch(() => undefined)}
                    >
                      Copy link
                    </button>
                    {typeof navigator.share === "function" ? (
                      <button
                        type="button"
                        className="till-chip glass"
                        onClick={() => navigator.share({ title: "Guss", url: telegram.link }).catch(() => undefined)}
                      >
                        Share
                      </button>
                    ) : null}
                    <button type="button" className="till-chip glass" onClick={() => setTelegram(null)}>
                      Done
                    </button>
                  </span>
                </div>
              ) : null}
              {settingFor === p.user_id ? (
                <div style={{ flexBasis: "100%" }}>
                  <PinInput
                    label="Save PIN"
                    onSubmit={async (pin) => {
                      await setPosPinFor(p.user_id, pin);
                      setSettingFor(null);
                      await load();
                    }}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <AddCashier onAdded={load} />

      <section className="till-pin-section">
        <h3>Recent PIN activity</h3>
        {events.length === 0 ? <p className="till-text">Nothing yet.</p> : null}
        <ul className="till-pin-list compact">
          {events.slice(0, 30).map((e, i) => (
            <li key={i}>
              <span>
                {e.name ? <b>{e.name}</b> : null} {EVENT_LABEL[e.kind] ?? e.kind}
                {e.device ? <small> · {e.device}</small> : null}
              </span>
              <small>{when(e.created_at)}</small>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/** A cashier with no email (many shop staff have none): a name and a PIN.
 * They sign in only with that PIN, on a till trusted above. */
function AddCashier({ onAdded }: { onAdded: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  return (
    <section className="till-pin-section">
      <h3>Add a cashier without email</h3>
      <p className="till-text">For staff who only use the till: a name and a PIN. They can't open Friday anywhere else.</p>
      {!open ? (
        <button type="button" className="till-btn" onClick={() => (setOpen(true), setNote(null))}>
          Add a cashier
        </button>
      ) : (
        <>
          <input
            className="till-pin-input wide"
            value={name}
            maxLength={80}
            placeholder="Name, e.g. Juma"
            aria-label="Cashier's name"
            onChange={(e) => setName(e.target.value)}
          />
          <PinInput
            label="Add cashier"
            onSubmit={async (pin) => {
              if (!name.trim()) throw new Error("Type the cashier's name first.");
              await addPosCashier(name.trim(), pin);
              setNote(`${name.trim()} can sign in on a trusted till with that PIN.`);
              setName("");
              setOpen(false);
              await onAdded();
            }}
          />
        </>
      )}
      {note ? <p className="till-pin-ok">{note}</p> : null}
    </section>
  );
}
