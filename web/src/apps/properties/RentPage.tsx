import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../../lib/api";
import { formatMoney } from "../../lib/orgSettings";
import { localDay } from "../../lib/localTime";
import {
  collectedInMonth,
  P,
  rentRows,
  sendReminder,
  splitPayment,
  type Bill,
  type Lease,
  type RentRow,
  type Statement,
  type Unit,
} from "../../lib/properties";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { FieldWrap, Input, Select } from "../../ui/Field";
import { amountInputToCents, centsToAmountInput, fullDate } from "../../ui/resource/fieldFormat";
import "./properties.css";

const msg = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : "That didn't work");

/** Properties > Rent: who owes and who has paid. The bills are
 * Invoicing's (a monthly invoice per lease), so a payment, a pay link
 * or a reminder here is the same as one made in Invoicing. */
export function RentPage() {
  const [rows, setRows] = useState<RentRow[] | null>(null);
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([
      api.get<Lease[]>(`${P}/leases`),
      api.get<Unit[]>(`${P}/units`),
      // An older Invoicing ignores ?source and sends every invoice; rentRows keeps the lease bills.
      api.get<Bill[]>("/api/invoicing/invoices?source=properties"),
    ])
      .then(([leases, units, bills]) => {
        setRows(rentRows(leases, units, bills));
        setBills(bills);
      })
      .catch((err) =>
        setError(
          err instanceof ApiError && err.status === 403
            ? "Seeing rent needs access to Invoicing; ask an admin."
            : err instanceof ApiError && err.status === 404
              ? "Update Friday to use Properties."
              : msg(err),
        ),
      );
  }, []);
  useEffect(load, [load]);

  const owes = rows?.filter((r) => r.owed_cents > 0) ?? [];
  const paid = rows?.filter((r) => r.owed_cents === 0) ?? [];
  const total = owes.reduce((s, r) => s + r.owed_cents, 0);

  return (
    <div className="page props-page">
      <div className="page-header">
        <h1 className="page-title">Rent</h1>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      {!rows && !error ? <p className="field-label">Loading…</p> : null}
      {rows && rows.length === 0 ? <div className="empty-state">No tenants yet. Let a unit from Units and its rent shows here.</div> : null}
      {owes.length ? (
        <section aria-labelledby="owes">
          <h2 id="owes" className="props-h2">
            Owes <span className="props-num">{formatMoney(total)}</span>
          </h2>
          <ul className="props-rent">
            {owes.map((r) => (
              <RentLine key={r.lease.id} row={r} onChange={load} />
            ))}
          </ul>
        </section>
      ) : null}
      {paid.length ? (
        <section aria-labelledby="paid">
          <h2 id="paid" className="props-h2">Paid up</h2>
          <ul className="props-rent">
            {paid.map((r) => (
              <li key={r.lease.id} className="props-rent-line">
                <div className="props-rent-who">
                  <strong>{r.lease.tenant_name}</strong>
                  <span className="field-label">{r.unit ? `${r.unit.label}, ${r.unit.property_name}` : ""}</span>
                </div>
                <Badge tone="success">{r.paid_this_month ? "Paid this month" : "Nothing owed"}</Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {bills ? <Statements bills={bills} /> : null}
    </div>
  );
}

/** Statements for agents: per landlord per month, what was collected, the
 * commission, repairs, and what's owed; send it, then mark it paid. Hidden
 * when no unit names a landlord, or on a Properties without statements. */
function Statements({ bills }: { bills: Bill[] }) {
  const [month, setMonth] = useState(() => localDay().slice(0, 7));
  const [list, setList] = useState<Statement[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api
      .post<Statement[]>(`${P}/statements`, { month, collected: collectedInMonth(bills, month) })
      .then(setList)
      .catch((err) => {
        if (err instanceof ApiError && (err.status === 404 || err.status === 405)) setList([]);
        else setError(msg(err));
      });
  }, [bills, month]);
  useEffect(load, [load]);

  if (!error && (!list || list.length === 0)) return null;
  return (
    <section aria-labelledby="statements">
      <div className="props-inline" style={{ alignItems: "flex-end" }}>
        <h2 id="statements" className="props-h2">
          Statements
        </h2>
        <FieldWrap label="Month">
          <Input type="month" name="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </FieldWrap>
      </div>
      {error ? <p role="alert" className="props-error">{error}</p> : null}
      <ul className="props-rent">
        {(list ?? []).map((s) => (
          <StatementLine key={s.landlord_name} s={s} month={month} bills={bills} onChange={load} />
        ))}
      </ul>
    </section>
  );
}

function StatementLine({ s, month, bills, onChange }: { s: Statement; month: string; bills: Bill[]; onChange: () => void }) {
  const [email, setEmail] = useState(s.email);
  const [method, setMethod] = useState("bank_transfer");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const body = { month, collected: collectedInMonth(bills, month), landlord_name: s.landlord_name };

  async function run(what: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNote("");
    try {
      setNote(await what());
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  const send = () =>
    run(async () => {
      if (!email.trim()) throw new Error("Type the landlord's email.");
      const r = await api.post<{ sent_to: string }>(`${P}/statements/send`, { ...body, email: email.trim() });
      return `Sent to ${r.sent_to}.`;
    });
  const pay = () =>
    run(async () => {
      if (!window.confirm(`Mark ${formatMoney(s.owed_cents)} paid to ${s.landlord_name} for ${month}?`)) return "";
      await api.post(`${P}/payouts`, { ...body, method });
      onChange();
      return "Marked paid.";
    });

  return (
    <li className="props-rent-line">
      <div className="props-rent-who">
        <strong>{s.landlord_name}</strong>
        <span className="field-label">
          Collected {formatMoney(s.collected_cents)} · commission {formatMoney(s.commission_cents)} · repairs {formatMoney(s.repairs_cents)}
        </span>
      </div>
      <div className="props-rent-owed">
        <strong className="props-num">{formatMoney(s.owed_cents)}</strong>
        {s.paid ? <Badge tone="success">{`Paid ${fullDate(s.paid.paid_at, false)}`}</Badge> : <span className="field-label">Owed to them</span>}
      </div>
      <div className="props-inline">
        <FieldWrap label="Landlord's email">
          <Input
            type="email"
            name="email"
            autoComplete="off"
            spellCheck={false}
            placeholder="landlord@example.com…"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </FieldWrap>
        <Button size="sm" disabled={busy} onClick={() => void send()}>
          Send statement
        </Button>
        {!s.paid && s.owed_cents > 0 ? (
          <>
            <FieldWrap label="Paid by">
              <Select name="method" value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="bank_transfer">Bank</option>
                <option value="mpesa">M-Pesa</option>
                <option value="cash">Cash</option>
              </Select>
            </FieldWrap>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void pay()}>
              Mark paid to landlord
            </Button>
          </>
        ) : null}
      </div>
      <p role="status" aria-live="polite" className="field-label">
        {busy ? "Working…" : note}
      </p>
      {error ? <p role="alert" className="props-error">{error}</p> : null}
    </li>
  );
}

function RentLine({ row, onChange }: { row: RentRow; onChange: () => void }) {
  const [paying, setPaying] = useState(false);
  const [amount, setAmount] = useState(centsToAmountInput(row.owed_cents));
  const [method, setMethod] = useState("cash");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const oldest = row.unpaid[0];
  const late = row.days_late > 0;

  async function remind() {
    setBusy(true);
    setError(null);
    setNote("");
    try {
      setNote(await sendReminder(oldest));
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }

  async function record() {
    const cents = Math.min(amountInputToCents(amount), row.owed_cents);
    if (cents <= 0) {
      setError("Type the amount paid.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      for (const part of splitPayment(row.unpaid, cents)) {
        await api.post(`/api/invoicing/invoices/${part.id}/payments`, { amount_cents: part.amount_cents, method });
      }
      setPaying(false);
      onChange();
    } catch (err) {
      setError(msg(err));
      onChange();
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="props-rent-line">
      <div className="props-rent-who">
        <strong>{row.lease.tenant_name}</strong>
        <span className="field-label">
          {row.unit ? `${row.unit.label}, ${row.unit.property_name}` : ""}
          {row.lease.ended_at ? " · moved out" : ""}
        </span>
      </div>
      <div className="props-rent-owed">
        <strong className="props-num">{formatMoney(row.owed_cents)}</strong>
        {late ? (
          <Badge tone="danger">{`${row.days_late} day${row.days_late === 1 ? "" : "s"} late`}</Badge>
        ) : oldest?.due_at ? (
          <span className="field-label">Due {fullDate(oldest.due_at, false)}</span>
        ) : null}
      </div>
      <div className="props-inline">
        <Button size="sm" disabled={busy} onClick={() => void remind()}>
          {busy && !paying ? "Sending…" : "Send reminder"}
        </Button>
        <Button size="sm" variant={paying ? "ghost" : "primary"} disabled={busy} onClick={() => setPaying((p) => !p)} aria-expanded={paying}>
          {paying ? "Cancel" : "Record payment"}
        </Button>
      </div>
      {paying ? (
        <form
          className="props-inline props-pay"
          onSubmit={(e) => {
            e.preventDefault();
            void record();
          }}
        >
          <FieldWrap label="Amount paid">
            <Input name="amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="How">
            <Select name="method" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank</option>
            </Select>
          </FieldWrap>
          <Button type="submit" variant="primary" size="sm" disabled={busy}>
            {busy ? "Saving…" : "Save payment"}
          </Button>
        </form>
      ) : null}
      <p role="status" aria-live="polite" className="field-label">
        {note}
      </p>
      {error ? <p role="alert" className="props-error">{error}</p> : null}
    </li>
  );
}
