import { useEffect, useState } from "react";
import { api, ApiError } from "../../lib/api";
import { appOn, useMyPermissions } from "../../lib/permissions";
import type { RecordRow } from "../../lib/types";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Select } from "../../ui/Field";

interface Member {
  user_id: string;
  email: string;
  full_name: string;
  role: string;
  perms: string[];
}

const errText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);

/** Fleets > a parcel: "Assign to a driver" (plan 2026-12-23 §6.3). The
 * driver gets a notice and the parcel on their Minions Work page. Drivers
 * are the people with the logistics job. */
export function AssignDriverPanel({ parcel, onChanged }: { parcel: RecordRow; onChanged: (p: RecordRow) => void }) {
  const [drivers, setDrivers] = useState<Member[] | null>(null);
  const [pick, setPick] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<Member[]>("/orgs/members").then(
      (ms) => setDrivers(ms.filter((m) => m.perms?.includes("logistics"))),
      () => setDrivers([]),
    );
  }, []);
  if (parcel.status === "delivered" || drivers === null) return null;
  const holder = String(parcel.holder_email ?? "");
  return (
    <Card style={{ marginTop: 12 }}>
      <div className="field-label" style={{ marginBottom: 8 }}>
        {holder ? `With ${holder}` : "Not with anyone yet"}
      </div>
      {drivers.length === 0 ? (
        <p className="field-label">Nobody has the logistics job yet. Give it to your drivers in People.</p>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <Select aria-label="Driver" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose a driver</option>
            {drivers.map((d) => (
              <option key={d.user_id} value={d.user_id}>
                {d.full_name || d.email}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            disabled={!pick || busy}
            onClick={async () => {
              const d = drivers.find((x) => x.user_id === pick)!;
              setBusy(true);
              setNote(null);
              try {
                const updated = await api.post<RecordRow>(`/api/fleets/parcels/${parcel.id}/assign`, { user_id: d.user_id, email: d.email, name: d.full_name });
                setNote({ ok: true, text: `Assigned to ${d.full_name || d.email}; they've been told.` });
                onChanged(updated);
              } catch (err) {
                setNote({ ok: false, text: errText(err, "Couldn't assign it") });
              } finally {
                setBusy(false);
              }
            }}
          >
            Assign to driver
          </Button>
        </div>
      )}
      {note ? (
        <p className="field-label" role="status" style={{ color: note.ok ? undefined : "var(--danger-text)" }}>
          {note.text}
        </p>
      ) : null}
    </Card>
  );
}

/** Invoicing > an invoice: "Send for delivery" (plan §6.4) books it into
 * Fleets as a parcel: the invoice number is the tracking code, the
 * customer the receiver. Only when Fleets is on. */
export function SendForDeliveryPanel({ invoice }: { invoice: RecordRow }) {
  const me = useMyPermissions();
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!me || !appOn(me, "fleets") || !me.rules["deliveries.write"]) return null;
  const number = String(invoice.number ?? "");
  if (!number || invoice.status === "draft" || invoice.status === "void") return null;
  return (
    <Card style={{ marginTop: 12 }}>
      <div className="field-label" style={{ marginBottom: 8 }}>
        Delivering this order? Book it in for a driver.
      </div>
      <Button
        type="button"
        disabled={busy || state?.ok}
        onClick={async () => {
          setBusy(true);
          setState(null);
          try {
            const customer = invoice.customer_id
              ? await api.get<{ name?: string; phone?: string }>(`/api/invoicing/customers/${invoice.customer_id}`).catch(() => ({}) as { name?: string; phone?: string })
              : {};
            await api.post("/api/fleets/parcels", {
              tracking_code: number,
              description: `Invoice ${number}`,
              recipient_name: customer.name ?? "",
              recipient_phone: customer.phone ?? "",
            });
            setState({ ok: true, text: `Booked in as parcel ${number}. Assign a driver in Fleets, Parcels.` });
          } catch (err) {
            setState({ ok: false, text: errText(err, "Couldn't book it in") });
          } finally {
            setBusy(false);
          }
        }}
      >
        Send for delivery
      </Button>
      {state ? (
        <p className="field-label" role="status" style={{ color: state.ok ? undefined : "var(--danger-text)" }}>
          {state.text}
        </p>
      ) : null}
    </Card>
  );
}
