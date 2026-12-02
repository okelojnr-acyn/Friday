import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { api, ApiError } from "../../lib/api";
import { P, type RentRequest, type Unit } from "../../lib/properties";
import { Button } from "../../ui/Button";
import { FieldWrap, Input, Select, Textarea } from "../../ui/Field";
import { Modal } from "../../ui/Modal";
import { useOrgSettings } from "../../lib/orgSettings";
import { amountInputToCents, centsToAmountInput, fullDate } from "../../ui/resource/fieldFormat";
import "./properties.css";

const TABS: [RentRequest["status"], string][] = [
  ["new", "New"],
  ["booked", "Booked"],
  ["done", "Done"],
];
const msg = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : "That didn't work");

/** Properties > Requests: viewings and repairs, from the website, a call
 * or a tenant. New, booked, done. A viewing is a CRM deal too. */
export function RequestsPage() {
  const [items, setItems] = useState<RentRequest[] | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find(([s]) => s === params.get("show"))?.[0] ?? "new") as RentRequest["status"];

  const load = useCallback(() => {
    Promise.all([api.get<RentRequest[]>(`${P}/requests`), api.get<Unit[]>(`${P}/units`)])
      .then(([r, u]) => {
        setItems(r);
        setUnits(u);
      })
      .catch((err) => setError(err instanceof ApiError && err.status === 404 ? "Update Friday to use Properties." : msg(err)));
  }, []);
  useEffect(load, [load]);

  async function move(r: RentRequest, status: RentRequest["status"]) {
    setBusy(r.id);
    setError(null);
    try {
      await api.patch(`${P}/requests/${r.id}`, { status });
      load();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(null);
    }
  }

  const unitName = (id: string | null) => {
    const u = units.find((x) => x.id === id);
    return u ? `${u.label}, ${u.property_name}` : "";
  };
  const shown = items?.filter((r) => r.status === tab) ?? [];

  return (
    <div className="page props-page">
      <div className="page-header">
        <h1 className="page-title">Requests</h1>
        <Button variant="primary" onClick={() => setAdding(true)}>
          Add request
        </Button>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      <div className="props-inline" role="group" aria-label="Show">
        {TABS.map(([s, label]) => (
          <Button
            key={s}
            size="sm"
            className="btn-pill"
            variant={tab === s ? "primary" : "secondary"}
            aria-pressed={tab === s}
            onClick={() => setParams(s === "new" ? {} : { show: s }, { replace: true })}
          >
            {`${label} ${items?.filter((r) => r.status === s).length ?? ""}`}
          </Button>
        ))}
      </div>
      {!items && !error ? <p className="field-label">Loading…</p> : null}
      {items && shown.length === 0 ? (
        <p className="field-label">
          {tab === "new" ? "Nothing new. Viewing requests from your website land here by themselves." : "Nothing here yet."}
        </p>
      ) : null}
      <ul className="props-requests">
        {shown.map((r) => (
          <li key={r.id} className="props-request">
            <div>
              <strong>{r.kind === "viewing" ? "Viewing" : "Repair"}</strong>
              {unitName(r.unit_id) ? ` · ${unitName(r.unit_id)}` : ""}
            </div>
            <p className="field-label">
              {[r.name, r.phone, r.email].filter(Boolean).join(" · ")}
              {r.wanted_at ? ` · wants ${fullDate(r.wanted_at)}` : ""}
            </p>
            {r.note ? <p className="props-note">{r.note}</p> : null}
            {r.kind === "repair" && r.cost_cents !== undefined ? <RepairCost request={r} /> : null}
            <div className="props-inline">
              {r.phone ? (
                <a className="btn btn-secondary btn-sm" href={`tel:${r.phone}`}>
                  Call
                </a>
              ) : null}
              {r.status === "new" ? (
                <Button size="sm" variant="primary" disabled={busy === r.id} onClick={() => void move(r, "booked")}>
                  Booked
                </Button>
              ) : null}
              {r.status !== "done" ? (
                <Button size="sm" disabled={busy === r.id} onClick={() => void move(r, "done")}>
                  Done
                </Button>
              ) : (
                <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => void move(r, "new")}>
                  Open again
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {adding ? <AddRequest units={units} onClose={() => setAdding(false)} onDone={load} /> : null}
    </div>
  );
}

function AddRequest({ units, onClose, onDone }: { units: Unit[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ kind: "viewing", unit_id: "", name: "", phone: "", wanted_at: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = (k: keyof typeof f) => ({ name: k, value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`${P}/requests`, {
        ...f,
        unit_id: f.unit_id || null,
        wanted_at: f.wanted_at ? new Date(f.wanted_at).toISOString() : null,
      });
      onDone();
      onClose();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Add request"
      onClose={onClose}
      footer={
        <Button variant="primary" type="submit" form="add-request" disabled={busy}>
          {busy ? "Saving…" : "Add request"}
        </Button>
      }
    >
      <form id="add-request" className="props-form" onSubmit={save}>
        <div className="props-row">
          <FieldWrap label="What">
            <Select {...field("kind")}>
              <option value="viewing">Viewing</option>
              <option value="repair">Repair</option>
            </Select>
          </FieldWrap>
          <FieldWrap label="Unit">
            <Select {...field("unit_id")}>
              <option value="">Not one unit</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label}, {u.property_name}
                </option>
              ))}
            </Select>
          </FieldWrap>
        </div>
        <div className="props-row">
          <FieldWrap label="Who" required>
            <Input required autoComplete="off" {...field("name")} />
          </FieldWrap>
          <FieldWrap label="Phone">
            <Input type="tel" inputMode="tel" autoComplete="off" placeholder="0712 345 678…" {...field("phone")} />
          </FieldWrap>
        </div>
        <FieldWrap label="When">
          <Input type="datetime-local" {...field("wanted_at")} />
        </FieldWrap>
        <FieldWrap label="Note">
          <Textarea rows={3} {...field("note")} />
        </FieldWrap>
        {error ? <p role="alert" className="props-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

/** What a repair cost; once it's done, it comes off the landlord's statement. */
function RepairCost({ request }: { request: RentRequest }) {
  const { currency } = useOrgSettings();
  const [value, setValue] = useState(request.cost_cents ? centsToAmountInput(request.cost_cents) : "");
  const [saved, setSaved] = useState(request.cost_cents ?? 0);
  const [note, setNote] = useState("");
  async function save() {
    const cents = amountInputToCents(value);
    if (cents === saved) return;
    try {
      await api.patch(`${P}/requests/${request.id}`, { cost_cents: cents });
      setSaved(cents);
      setNote("Saved.");
    } catch (err) {
      setNote(msg(err));
    }
  }
  return (
    <div className="props-inline">
      <FieldWrap label={`Repair cost (${currency})`}>
        <Input
          name="cost"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0…"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => void save()}
        />
      </FieldWrap>
      <span role="status" aria-live="polite" className="field-label">
        {note}
      </span>
    </div>
  );
}
