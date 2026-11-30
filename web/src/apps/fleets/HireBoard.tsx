import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { formatMoney } from "../../lib/orgSettings";
import { fromLocalDatetimeInput, toLocalDatetimeInput } from "../../lib/localTime";
import type { RecordRow } from "../../lib/types";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { FieldWrap, Input, Select } from "../../ui/Field";
import { Modal } from "../../ui/Modal";
import { amountInputToCents } from "../../ui/resource/fieldFormat";
import "./fleets.css";

export interface Hire {
  id: string;
  vehicle_id: string;
  customer_name: string;
  customer_phone: string;
  product_id: string | null;
  out_at: string;
  due_back_at: string;
  returned_at: string | null;
  deposit_cents: number;
  deposit_returned: boolean;
  status: "out" | "booked" | "returned" | "cancelled";
  meter_out: number;
  meter_back: number | null;
  note: string;
}

/** Jetskis and boats count engine hours in the odometer; bicycles have none. */
export function meterLabel(kind: unknown): string | null {
  if (kind === "bicycle") return null;
  return kind === "jetski" || kind === "boat" ? "Engine hours" : "Odometer";
}

/** A booking asked for on the website: a kind of machine for a time. */
export interface HireRequest {
  id: string;
  number: string;
  kind: string;
  product_id: string | null;
  from_at: string;
  to_at: string;
  people: number | null;
  name: string;
  phone: string;
  email: string;
  note: string;
}

const HIRES = "/api/fleets/hires";
const REQUESTS = "/api/fleets/hire_requests";

/** "15:30" today, "Sat 15:30" another day. */
function when(iso: string): string {
  const d = new Date(iso);
  const today = d.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(undefined, today ? { timeStyle: "short" } : { weekday: "short", timeStyle: "short" }).format(d);
}

/** Available / Out / In repair, with the buttons a kiosk needs. Calls
 * `onUnavailable` when this Fleets has no hires yet (not updated), so the
 * page falls back to the table. */
export function HireBoard({
  records: vehicles,
  onOpen,
  onUnavailable,
}: {
  records: RecordRow[];
  onOpen: (v: RecordRow) => void;
  onUnavailable: () => void;
}) {
  const [hires, setHires] = useState<Hire[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requests, setRequests] = useState<HireRequest[]>([]);
  const [form, setForm] = useState<{ vehicle: RecordRow; book: boolean; request?: HireRequest } | null>(null);
  const [returning, setReturning] = useState<{ vehicle: RecordRow; hire: Hire } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  function load() {
    api
      .get<Hire[]>(`${HIRES}?open=true`)
      .then(setHires)
      .catch((err) => {
        if (err instanceof ApiError && (err.status === 404 || err.status === 405)) onUnavailable();
        else setError(err instanceof ApiError ? err.message : "Could not load hires");
      });
    // A Fleets from before website requests has none to show.
    api
      .get<HireRequest[]>(REQUESTS)
      .then(setRequests)
      .catch(() => setRequests([]));
  }
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Overdue turns red on its own.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  async function act(path: string, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setError(null);
    try {
      await api.post(path);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't work; try again");
    }
  }

  if (error && !hires) return <div className="error-banner">{error}</div>;
  if (!hires) return <div className="spinner">Loading…</div>;

  const outBy = new Map(hires.filter((h) => h.status === "out").map((h) => [h.vehicle_id, h]));
  const bookings = (id: string) => hires.filter((h) => h.status === "booked" && h.vehicle_id === id);
  const columns: [string, RecordRow[]][] = [
    ["Available", vehicles.filter((v) => v.status === "active" && !outBy.has(String(v.id)))],
    ["Out now", vehicles.filter((v) => v.status === "active" && outBy.has(String(v.id)))],
    ["In repair", vehicles.filter((v) => v.status === "maintenance")],
  ];

  // Confirm opens Book on a machine of that kind, free one first; the overlap check decides.
  function confirmRequest(req: HireRequest) {
    const ofKind = vehicles.filter((v) => v.kind === req.kind && v.status === "active");
    const vehicle = ofKind.find((v) => !outBy.has(String(v.id))) ?? ofKind[0];
    if (!vehicle) return setError(`No ${req.kind} is available to book; add one or take one out of repair.`);
    setForm({ vehicle, book: true, request: req });
  }

  return (
    <>
      {error ? (
        <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>
          {error}
        </div>
      ) : null}
      {requests.length > 0 ? (
        <Card style={{ marginBottom: 12 }}>
          <h2 className="kanban-column-title-row">
            Requests from the website <span className="kanban-column-count">{requests.length}</span>
          </h2>
          {requests.map((q) => (
            <div key={q.id} className="hire-line hire-booking">
              <span>
                {q.name} · {q.kind} · {when(q.from_at)}–{when(q.to_at)}
                {q.people ? ` · ${q.people} people` : ""}
                {q.phone || q.email ? ` · ${q.phone || q.email}` : ""}
                {q.note ? ` · ${q.note}` : ""}
              </span>
              <Button size="sm" variant="primary" onClick={() => confirmRequest(q)}>
                Confirm
              </Button>
              <Button size="sm" variant="ghost" onClick={() => act(`${REQUESTS}/${q.id}/decline`, `Decline ${q.name}'s request?`)}>
                Decline
              </Button>
            </div>
          ))}
        </Card>
      ) : null}
      <div className="kanban-board hire-board">
        {columns.map(([title, list]) => (
          <section className="kanban-column" key={title} aria-label={title}>
            <h2 className="kanban-column-title-row">
              {title} <span className="kanban-column-count">{list.length}</span>
            </h2>
            <div className="kanban-dropzone">
              {list.length === 0 ? <p className="kanban-card-sub">None</p> : null}
              {list.map((v) => {
                const out = outBy.get(String(v.id));
                const overdue = out ? new Date(out.due_back_at).getTime() < now : false;
                return (
                  <article key={String(v.id)} className={`kanban-card hire-card${overdue ? " hire-overdue" : ""}`}>
                    <button type="button" className="link-button hire-name" onClick={() => onOpen(v)}>
                      {String(v.name)}
                    </button>
                    {out ? (
                      <div className="hire-line">
                        {out.customer_name} · {overdue ? <strong>Overdue, due back {when(out.due_back_at)}</strong> : `due back ${when(out.due_back_at)}`}
                      </div>
                    ) : null}
                    {bookings(String(v.id)).map((b) => (
                      <div key={b.id} className="hire-line hire-booking">
                        <span>
                          Booked {when(b.out_at)}–{when(b.due_back_at)} · {b.customer_name}
                        </span>
                        {!out && v.status === "active" ? (
                          <Button size="sm" onClick={() => act(`${HIRES}/${b.id}/out`)}>
                            Hire out now
                          </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => act(`${HIRES}/${b.id}/cancel`, `Cancel ${b.customer_name}'s booking?`)}>
                          Cancel
                        </Button>
                      </div>
                    ))}
                    {v.status === "active" ? (
                      <div className="hire-actions">
                        {out ? (
                          <Button variant="primary" onClick={() => setReturning({ vehicle: v, hire: out })}>
                            Back
                          </Button>
                        ) : (
                          <Button variant="primary" onClick={() => setForm({ vehicle: v, book: false })}>
                            Hire out
                          </Button>
                        )}
                        <Button onClick={() => setForm({ vehicle: v, book: true })}>Book</Button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      {form ? (
        <HireForm
          vehicle={form.vehicle}
          book={form.book}
          request={form.request}
          choices={form.request ? vehicles.filter((v) => v.kind === form.request?.kind && v.status === "active") : []}
          onClose={() => setForm(null)}
          onDone={load}
        />
      ) : null}
      {returning ? (
        <ReturnForm vehicle={returning.vehicle} hire={returning.hire} onClose={() => setReturning(null)} onDone={load} />
      ) : null}
    </>
  );
}

const DURATIONS: [string, number][] = [
  ["30 min", 30],
  ["1 h", 60],
  ["2 h", 120],
];

interface Service {
  id: string;
  name: string;
  kind: string;
  price_cents: number;
}

function HireForm({
  vehicle: first,
  book,
  request,
  choices,
  onClose,
  onDone,
}: {
  vehicle: RecordRow;
  book: boolean;
  /** Confirming a website request: its details filled in, a machine of its kind to pick. */
  request?: HireRequest;
  choices: RecordRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [vehicleId, setVehicleId] = useState(String(first.id));
  const vehicle = choices.find((v) => String(v.id) === vehicleId) ?? first;
  const [name, setName] = useState(request?.name ?? "");
  const [phone, setPhone] = useState(request?.phone ?? "");
  const [productId, setProductId] = useState(request?.product_id ?? "");
  const [minutes, setMinutes] = useState<number | null>(request ? null : 60);
  const [outAt, setOutAt] = useState(request ? toLocalDatetimeInput(request.from_at) : "");
  const [customDue, setCustomDue] = useState(request ? toLocalDatetimeInput(request.to_at) : "");
  const [deposit, setDeposit] = useState("");
  const [terms, setTerms] = useState(Boolean(request)); // accepted on the website
  const [services, setServices] = useState<Service[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Packages are Inventory service items; no Inventory, no picker.
  useEffect(() => {
    api
      .get<Service[]>("/api/inventory/products")
      .then((all) => setServices(all.filter((p) => p.kind === "service")))
      .catch(() => setServices([]));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const start = book ? fromLocalDatetimeInput(outAt) : new Date().toISOString();
    if (!start) return setError("Pick when it goes out.");
    const due = minutes === null ? fromLocalDatetimeInput(customDue) : new Date(new Date(start).getTime() + minutes * 60_000).toISOString();
    if (!due) return setError("Pick when it's due back.");
    if (!terms) return setError("The customer must accept the safety terms first.");
    setSaving(true);
    try {
      await api.post(HIRES, {
        vehicle_id: vehicle.id,
        customer_name: name.trim(),
        customer_phone: phone.trim(),
        product_id: productId || null,
        out_at: book ? start : null,
        due_back_at: due,
        deposit_cents: amountInputToCents(deposit),
        terms_accepted: true,
        ...(request ? { request_id: request.id } : {}),
      });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save; try again");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={`${book ? "Book" : "Hire out"} ${String(vehicle.name)}`} onClose={onClose}>
      <form onSubmit={submit} className="form-grid">
        {choices.length > 1 ? (
          <FieldWrap label="Machine">
            <Select name="vehicle_id" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
              {choices.map((v) => (
                <option key={String(v.id)} value={String(v.id)}>
                  {String(v.name)}
                </option>
              ))}
            </Select>
          </FieldWrap>
        ) : null}
        <FieldWrap label="Customer" required>
          <Input name="customer_name" autoComplete="off" required value={name} onChange={(e) => setName(e.target.value)} />
        </FieldWrap>
        <FieldWrap label="Phone">
          <Input name="customer_phone" type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </FieldWrap>
        {services.length > 0 ? (
          <FieldWrap label="Package">
            <Select name="product_id" value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">No package</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {formatMoney(s.price_cents)}
                </option>
              ))}
            </Select>
          </FieldWrap>
        ) : null}
        {book ? (
          <FieldWrap label="Goes out at" required>
            <Input name="out_at" type="datetime-local" required value={outAt} onChange={(e) => setOutAt(e.target.value)} />
          </FieldWrap>
        ) : null}
        <div className="field">
          <span className="field-label" id="due-label">
            Due back
          </span>
          <div className="segmented hire-chips" role="radiogroup" aria-labelledby="due-label">
            {[...DURATIONS, ["Custom", null] as [string, null]].map(([label, m]) => (
              <button type="button" role="radio" key={label} aria-checked={minutes === m} className={minutes === m ? "active" : ""} onClick={() => setMinutes(m)}>
                {label}
              </button>
            ))}
          </div>
          {minutes === null ? (
            <Input aria-label="Due back at" type="datetime-local" required value={customDue} onChange={(e) => setCustomDue(e.target.value)} />
          ) : null}
        </div>
        <FieldWrap label="Deposit">
          <Input name="deposit" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
        </FieldWrap>
        <label className="hire-terms">
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          The customer has read and accepted the safety terms
        </label>
        {error ? (
          <div className="error-banner" role="alert">
            {error}
          </div>
        ) : null}
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? "Saving…" : book ? "Book" : "Hire out"}
        </Button>
      </form>
    </Modal>
  );
}

function ReturnForm({ vehicle, hire, onClose, onDone }: { vehicle: RecordRow; hire: Hire; onClose: () => void; onDone: () => void }) {
  const label = meterLabel(vehicle.kind);
  const [meter, setMeter] = useState("");
  const [depositBack, setDepositBack] = useState(hire.deposit_cents > 0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.post(`${HIRES}/${hire.id}/return`, {
        meter_back: meter === "" ? null : Number(meter),
        deposit_returned: hire.deposit_cents > 0 && depositBack,
      });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save; try again");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={`${String(vehicle.name)} is back`} onClose={onClose}>
      <form onSubmit={submit} className="form-grid">
        <p className="field-label">
          {hire.customer_name}, out {when(hire.out_at)}
        </p>
        {label ? (
          <FieldWrap label={`${label} now`} hint={`It went out at ${hire.meter_out}.`}>
            <Input name="meter_back" type="number" inputMode="numeric" min={hire.meter_out} value={meter} onChange={(e) => setMeter(e.target.value)} />
          </FieldWrap>
        ) : null}
        {hire.deposit_cents > 0 ? (
          <label className="hire-terms">
            <input type="checkbox" checked={depositBack} onChange={(e) => setDepositBack(e.target.checked)} />
            Deposit of {formatMoney(hire.deposit_cents)} given back
          </label>
        ) : null}
        {error ? (
          <div className="error-banner" role="alert">
            {error}
          </div>
        ) : null}
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? "Saving…" : "Back"}
        </Button>
      </form>
    </Modal>
  );
}

/** A machine's hires, newest first; hidden on a Fleets without hires. */
export function HireHistoryPanel({ vehicle }: { vehicle: RecordRow }) {
  const [hires, setHires] = useState<Hire[] | null>(null);
  useEffect(() => {
    api
      .get<Hire[]>(`${HIRES}?vehicle_id=${encodeURIComponent(String(vehicle.id))}`)
      .then(setHires)
      .catch(() => setHires(null));
  }, [vehicle.id]);
  if (!hires || hires.length === 0) return null;
  const label = meterLabel(vehicle.kind);
  const STATUS = { out: "Out now", booked: "Booked", returned: "Back", cancelled: "Cancelled" } as const;
  return (
    <Card style={{ marginTop: 12 }}>
      <div className="field-label" style={{ marginBottom: 8 }}>
        Hires
      </div>
      <table className="table" style={{ width: "100%" }}>
        <tbody>
          {hires.map((h) => (
            <tr key={h.id}>
              <td>{new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(h.out_at))}</td>
              <td>{h.customer_name}</td>
              <td>{STATUS[h.status]}</td>
              {label ? <td className="hire-num">{h.meter_back !== null ? `${label}: ${h.meter_out}→${h.meter_back}` : ""}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
