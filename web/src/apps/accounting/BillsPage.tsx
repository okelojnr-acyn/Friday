import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { formatMoney } from "../../lib/orgSettings";
import { Button } from "../../ui/Button";
import { FieldWrap, Input } from "../../ui/Field";
import { Modal } from "../../ui/Modal";
import { amountInputToCents, centsToAmountInput, fullDate } from "../../ui/resource/fieldFormat";
import { AccountSelect, MoneySelect, type Account, type MoneyAccount } from "./MoneyPage";

/** Accounting > Bills: suppliers' bills to pay later (rent, power,
 * internet, a repair), what's still owed on each, and paying them from a
 * money account, in part or in full. Stock orders stay in Inventory. */

interface Bill {
  id: string;
  supplier: string;
  reference: string;
  bill_date: string;
  due_date: string | null;
  amount_cents: number;
  paid_cents: number;
  owed_cents: number;
  status: "owed" | "paid";
  memo: string;
}

const A = "/api/accounting";
const today = () => new Date().toISOString().slice(0, 10);
const day = (d: string) => fullDate(`${d}T12:00:00`, false);
const msg = (err: unknown) => (err instanceof ApiError && err.status === 404 ? "Update Friday to use Bills." : err instanceof Error ? err.message : "That didn't work");

export function BillsPage() {
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [money, setMoney] = useState<MoneyAccount[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState<Bill | null>(null);
  const [showPaid, setShowPaid] = useState(false);

  const load = useCallback(() => {
    Promise.all([
      api.get<Bill[]>(`${A}/bills`),
      api.get<MoneyAccount[]>(`${A}/money/accounts`),
      api.get<Account[]>(`${A}/accounts`),
    ])
      .then(([b, m, a]) => {
        setBills(b);
        setMoney(m);
        setAccounts(a);
      })
      .catch((err) => setError(msg(err)));
  }, []);
  useEffect(load, [load]);

  const owed = (bills ?? []).filter((b) => b.status === "owed");
  const shown = showPaid ? bills ?? [] : owed;
  const now = today();
  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">Bills</h1>
        <Button variant="primary" onClick={() => setAdding(true)}>Add a bill</Button>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      {bills ? (
        <p className="field-label">
          {owed.length ? `You owe ${formatMoney(owed.reduce((s, b) => s + b.owed_cents, 0))} on ${owed.length} bill${owed.length > 1 ? "s" : ""}.` : "Nothing owed on bills."}{" "}
          <button type="button" className="link-button" onClick={() => setShowPaid(!showPaid)}>{showPaid ? "Hide paid bills" : "Show paid bills"}</button>
        </p>
      ) : null}
      <ul className="money-bills">
        {shown.map((b) => (
          <li key={b.id} className={b.status === "owed" && b.due_date && b.due_date < now ? "is-late" : ""}>
            <div>
              <strong>{b.supplier}</strong>
              {b.reference ? <span className="field-label"> · {b.reference}</span> : null}
              <p className="field-label">
                {day(b.bill_date)}
                {b.due_date ? ` · due ${day(b.due_date)}` : ""}
                {b.status === "owed" && b.due_date && b.due_date < now ? " · late" : ""}
                {b.memo ? ` · ${b.memo}` : ""}
              </p>
            </div>
            <div className="num">
              <strong>{formatMoney(b.status === "owed" ? b.owed_cents : b.amount_cents)}</strong>
              <p className="field-label">{b.status === "owed" ? (b.paid_cents ? `of ${formatMoney(b.amount_cents)}` : "owed") : "paid"}</p>
            </div>
            {b.status === "owed" ? <Button size="sm" onClick={() => setPaying(b)}>Pay</Button> : <span />}
          </li>
        ))}
      </ul>
      {adding ? <AddBill accounts={accounts} onClose={() => setAdding(false)} onDone={() => (setAdding(false), load())} /> : null}
      {paying ? <PayBill bill={paying} money={money} onClose={() => setPaying(null)} onDone={() => (setPaying(null), load())} /> : null}
    </div>
  );
}

function AddBill({ accounts, onClose, onDone }: { accounts: Account[]; onClose: () => void; onDone: () => void }) {
  const [supplier, setSupplier] = useState("");
  const [reference, setReference] = useState("");
  const [billDate, setBillDate] = useState(today());
  const [due, setDue] = useState("");
  const [account, setAccount] = useState("");
  const [amount, setAmount] = useState("");
  const [vat, setVat] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`${A}/bills`, {
        supplier, reference, bill_date: billDate, due_date: due || null, expense_account_id: account,
        amount_cents: amountInputToCents(amount), vat_cents: amountInputToCents(vat || "0"), memo,
      });
      onDone();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Add a bill" onClose={onClose}>
      <form className="form-grid" onSubmit={(e) => void submit(e)}>
        {error ? <div className="error-banner" role="alert">{error}</div> : null}
        <FieldWrap label="Supplier" required>
          <Input required autoFocus value={supplier} maxLength={120} placeholder="KPLC" onChange={(e) => setSupplier(e.target.value)} />
        </FieldWrap>
        <FieldWrap label="Their invoice number">
          <Input value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
        </FieldWrap>
        <FieldWrap label="Bill date" required>
          <Input type="date" required value={billDate} onChange={(e) => setBillDate(e.target.value)} />
        </FieldWrap>
        <FieldWrap label="Due">
          <Input type="date" min={billDate} value={due} onChange={(e) => setDue(e.target.value)} />
        </FieldWrap>
        <AccountSelect accounts={accounts} types={["expense", "asset"]} value={account} onChange={setAccount} label="What it's for" />
        <FieldWrap label="Amount" required>
          <Input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </FieldWrap>
        <FieldWrap label="VAT inside the amount" hint="From the supplier's eTIMS invoice; you claim it back.">
          <Input inputMode="decimal" value={vat} placeholder="0" onChange={(e) => setVat(e.target.value)} />
        </FieldWrap>
        <FieldWrap label="Note">
          <Input value={memo} maxLength={300} onChange={(e) => setMemo(e.target.value)} />
        </FieldWrap>
        <Button type="submit" variant="primary" busy={busy}>Add bill</Button>
      </form>
    </Modal>
  );
}

function PayBill({ bill, money, onClose, onDone }: { bill: Bill; money: MoneyAccount[]; onClose: () => void; onDone: () => void }) {
  const [from, setFrom] = useState("");
  const [amount, setAmount] = useState(centsToAmountInput(bill.owed_cents));
  const [paidOn, setPaidOn] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`${A}/bills/${bill.id}/pay`, { paid_on: paidOn, paid_from: from, amount_cents: amountInputToCents(amount) });
      onDone();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={`Pay ${bill.supplier}`} onClose={onClose}>
      <form className="form-grid" onSubmit={(e) => void submit(e)}>
        {error ? <div className="error-banner" role="alert">{error}</div> : null}
        <p className="field-label">{`${formatMoney(bill.owed_cents)} owed${bill.reference ? ` on ${bill.reference}` : ""}.`}</p>
        <MoneySelect money={money} value={from} onChange={setFrom} label="Paid from" />
        <FieldWrap label="Amount" required>
          <Input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </FieldWrap>
        <FieldWrap label="Paid on" required>
          <Input type="date" required value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </FieldWrap>
        <Button type="submit" variant="primary" busy={busy}>Pay</Button>
      </form>
    </Modal>
  );
}
