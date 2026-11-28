import { useState } from "react";
import { api, ApiError } from "../../lib/api";
import { formatMoney } from "../../lib/orgSettings";
import type { RecordRow } from "../../lib/types";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";

interface Line {
  id: string;
  employee_name: string;
  gross_amount_cents: number;
  net_cents: number;
  status: string;
  /** Missing on a Minions without Paystack payouts. */
  payout_error?: string;
}

const BASE = "/api/minions/payroll_runs";

/** Each line's state in words. A fiat line back at "pending" with a reason
 * is a transfer that failed (or never went); it's paid again from here. */
function lineState(l: Line): [string, "neutral" | "success" | "danger" | "accent"] {
  if (l.status === "confirmed") return ["Paid", "success"];
  if (l.status === "sent") return ["Processing", "accent"];
  if (l.status === "failed" || l.payout_error) return ["Failed", "danger"];
  if (l.status === "blocked") return ["No wallet", "neutral"];
  return ["Not paid", "neutral"];
}

/** People > Payroll, one run: its lines and their payout state, approving
 * it, and paying a fiat run through the business's Paystack (Transfers,
 * the person's M-Pesa or bank from Pay details). A custom panel because
 * paying is an action on the run, not a field. */
export function PayrollRunPanel({ record, onChanged }: { record: RecordRow; onChanged: (r: RecordRow) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lines = (record.lines as unknown as Line[]) ?? [];
  const currency = String(record.currency || "") || undefined;
  const fiat = record.payout_method === "fiat";
  const status = String(record.status);
  const unpaid = lines.some((l) => l.status === "pending" || l.status === "blocked");
  const processing = lines.some((l) => l.status === "sent");

  async function act(path: string, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await api.post<RecordRow>(`${BASE}/${record.id}/${path}`));
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 501
          ? "Update Friday in Friday Host to pay with Paystack."
          : err instanceof ApiError
            ? err.message
            : fallback,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card card-padded" style={{ marginTop: 16, display: "grid", gap: 12 }}>
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}
      <table className="table" style={{ width: "100%" }}>
        <thead>
          <tr>
            <th scope="col">Person</th>
            <th scope="col" style={{ textAlign: "right" }}>
              Net pay
            </th>
            <th scope="col">Payout</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const [label, tone] = lineState(l);
            return (
              <tr key={l.id}>
                <td>{l.employee_name}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                  {formatMoney(l.net_cents || l.gross_amount_cents, { currency })}
                </td>
                <td>
                  <Badge tone={tone}>{label}</Badge>
                  {l.payout_error ? <div className="field-label">{l.payout_error}</div> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
        {status === "draft" ? (
          <Button variant="primary" disabled={busy} onClick={() => act("approve", "Could not approve the run")}>
            Approve
          </Button>
        ) : null}
        {fiat && processing ? (
          <Button disabled={busy} onClick={() => act("refresh-status", "Could not reach Paystack")}>
            Check with Paystack
          </Button>
        ) : null}
        {fiat && unpaid && (status === "approved" || status === "paying") ? (
          <Button variant="primary" disabled={busy} onClick={() => act("pay", "Could not pay the run")}>
            {busy ? "Paying..." : "Pay with Paystack"}
          </Button>
        ) : null}
      </div>
      {fiat && status !== "paid" ? (
        <p className="field-label">
          Paystack pays each person's net pay to the M-Pesa number or bank account in their Pay details, from your
          Paystack balance. A line shows paid once Paystack confirms it.
        </p>
      ) : null}
    </div>
  );
}
