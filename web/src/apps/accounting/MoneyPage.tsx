import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { formatMoney } from "../../lib/orgSettings";
import { Button } from "../../ui/Button";
import { FieldWrap, Input, Select } from "../../ui/Field";
import { Modal } from "../../ui/Modal";
import { amountInputToCents } from "../../ui/resource/fieldFormat";

/** Accounting > Money: where the money is (each money account's balance),
 * and the money that isn't a sale or a purchase: paying a bill straight
 * away, money in, moving money between your accounts, the owner's own
 * money. Each is one entry in the books (apps/accounting/app/money.py). */

export interface MoneyAccount {
  account_id: string;
  code: string;
  name: string;
  balance_cents: number;
  bank: boolean;
}
export interface Account {
  id: string;
  code: string;
  name: string;
  type: "asset" | "liability" | "equity" | "income" | "expense";
}

const A = "/api/accounting";
const today = () => new Date().toISOString().slice(0, 10);
const msg = (err: unknown) => (err instanceof ApiError && err.status === 404 ? "Update Friday to use this." : err instanceof Error ? err.message : "That didn't work");

type Action = "spend" | "receive" | "transfer" | "owner";
const TITLE: Record<Action, string> = {
  spend: "Pay for something",
  receive: "Money in (not a sale)",
  transfer: "Move money between your accounts",
  owner: "Owner's own money",
};

export function MoneyPage() {
  const [money, setMoney] = useState<MoneyAccount[] | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([api.get<MoneyAccount[]>(`${A}/money/accounts`), api.get<Account[]>(`${A}/accounts`)])
      .then(([m, a]) => {
        setMoney(m);
        setAccounts(a);
      })
      .catch((err) => setError(msg(err)));
  }, []);
  useEffect(load, [load]);

  const total = (money ?? []).reduce((s, m) => s + m.balance_cents, 0);
  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">Money</h1>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      {done ? <div className="success-banner" role="status">{done}</div> : null}
      <div className="money-actions">
        {(Object.keys(TITLE) as Action[]).map((a) => (
          <Button key={a} variant={a === "spend" ? "primary" : "secondary"} onClick={() => (setDone(null), setAction(a))}>
            {TITLE[a]}
          </Button>
        ))}
      </div>
      {!money && !error ? <p className="field-label">Loading…</p> : null}
      {money ? (
        <table className="money-table">
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col" className="num">Balance</th>
            </tr>
          </thead>
          <tbody>
            {money.map((m) => (
              <tr key={m.account_id}>
                <td>
                  {m.name} <span className="field-label">{m.code}</span>
                </td>
                <td className="num">{formatMoney(m.balance_cents)}</td>
              </tr>
            ))}
            <tr className="money-total">
              <th scope="row">All your money</th>
              <td className="num">{formatMoney(total)}</td>
            </tr>
          </tbody>
        </table>
      ) : null}
      <p className="field-label">Add each bank account and M-Pesa till in Banking &gt; Bank accounts to see it here on its own.</p>
      {action && money ? (
        <MoneyForm
          action={action}
          money={money}
          accounts={accounts}
          onClose={() => setAction(null)}
          onDone={(text) => {
            setAction(null);
            setDone(text);
            load();
          }}
        />
      ) : null}
    </div>
  );
}

export function MoneySelect({ money, value, onChange, label }: { money: MoneyAccount[]; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <FieldWrap label={label} required>
      <Select required value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Pick an account…</option>
        {money.map((m) => (
          <option key={m.account_id} value={m.account_id}>{`${m.name} (${formatMoney(m.balance_cents)})`}</option>
        ))}
      </Select>
    </FieldWrap>
  );
}

export function AccountSelect({ accounts, types, value, onChange, label }: {
  accounts: Account[];
  types: Account["type"][];
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <FieldWrap label={label} required>
      <Select required value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Pick…</option>
        {accounts.filter((a) => types.includes(a.type)).map((a) => (
          <option key={a.id} value={a.id}>{`${a.code} ${a.name}`}</option>
        ))}
      </Select>
    </FieldWrap>
  );
}

function MoneyForm({ action, money, accounts, onClose, onDone }: {
  action: Action;
  money: MoneyAccount[];
  accounts: Account[];
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [day, setDay] = useState(today());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [other, setOther] = useState("");
  const [amount, setAmount] = useState("");
  const [vat, setVat] = useState("");
  const [who, setWho] = useState("");
  const [memo, setMemo] = useState("");
  const [direction, setDirection] = useState<"in" | "out">("in");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const amount_cents = amountInputToCents(amount);
    try {
      let r: { status: string };
      if (action === "spend") {
        r = await api.post(`${A}/money/spend`, { entry_date: day, paid_from: from, expense_account_id: other, amount_cents, vat_cents: amountInputToCents(vat || "0"), payee: who, memo });
      } else if (action === "receive") {
        r = await api.post(`${A}/money/receive`, { entry_date: day, paid_into: to, account_id: other, amount_cents, payer: who, memo });
      } else if (action === "transfer") {
        r = await api.post(`${A}/money/transfer`, { entry_date: day, from_account: from, to_account: to, amount_cents, memo });
      } else {
        r = await api.post(`${A}/money/owner`, { entry_date: day, direction, account_id: direction === "in" ? to : from, amount_cents, memo });
      }
      onDone(r.status === "pending" ? "Saved. It's over your approval limit, so it waits for an owner in Journal entries." : "Saved in the books.");
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={TITLE[action]} onClose={onClose}>
      <form className="form-grid" onSubmit={(e) => void submit(e)}>
        {error ? <div className="error-banner" role="alert">{error}</div> : null}
        {action === "owner" ? (
          <FieldWrap label="Which way">
            <Select value={direction} onChange={(e) => setDirection(e.target.value as "in" | "out")}>
              <option value="in">The owner put money in</option>
              <option value="out">The owner took money out</option>
            </Select>
          </FieldWrap>
        ) : null}
        <FieldWrap label="Date" required>
          <Input type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
        </FieldWrap>
        {action === "spend" || action === "transfer" || (action === "owner" && direction === "out") ? (
          <MoneySelect money={money} value={from} onChange={setFrom} label={action === "transfer" ? "From" : "Paid from"} />
        ) : null}
        {action === "receive" || action === "transfer" || (action === "owner" && direction === "in") ? (
          <MoneySelect money={money} value={to} onChange={setTo} label={action === "transfer" ? "To" : "Paid into"} />
        ) : null}
        {action === "spend" ? (
          <AccountSelect accounts={accounts} types={["expense", "asset"]} value={other} onChange={setOther} label="What it was for" />
        ) : null}
        {action === "receive" ? (
          <AccountSelect accounts={accounts} types={["income", "liability", "asset"]} value={other} onChange={setOther} label="What it's for" />
        ) : null}
        <FieldWrap label="Amount" required>
          <Input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </FieldWrap>
        {action === "spend" ? (
          <FieldWrap label="VAT inside the amount" hint="From the supplier's eTIMS invoice; you claim it back.">
            <Input inputMode="decimal" value={vat} placeholder="0" onChange={(e) => setVat(e.target.value)} />
          </FieldWrap>
        ) : null}
        {action === "spend" || action === "receive" ? (
          <FieldWrap label={action === "spend" ? "Paid to" : "From whom"}>
            <Input value={who} maxLength={120} onChange={(e) => setWho(e.target.value)} />
          </FieldWrap>
        ) : null}
        <FieldWrap label="Note">
          <Input value={memo} maxLength={300} onChange={(e) => setMemo(e.target.value)} />
        </FieldWrap>
        <Button type="submit" variant="primary" busy={busy}>Save</Button>
      </form>
    </Modal>
  );
}
