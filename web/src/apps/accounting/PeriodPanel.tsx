import { useState } from "react";
import { api, ApiError } from "../../lib/api";
import type { RecordRow } from "../../lib/types";
import { Button } from "../../ui/Button";

/** Accounting > Fiscal periods, one period: close it (its books stop
 * changing: no new or posted entries dated in it) or, for an owner, reopen it. */
export function PeriodPanel({ record, onChanged }: { record: RecordRow; onChanged: (r: RecordRow) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closed = record.status === "closed";
  async function flip() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.patch<{ status: string }>(`/api/accounting/fiscal_periods/${String(record.id)}/status`, { status: closed ? "open" : "closed" });
      onChanged({ ...record, status: r.status });
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? "Update Friday to close periods." : err instanceof Error ? err.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card card-padded" style={{ marginTop: 16 }}>
      <p className="field-label">
        {closed ? "Closed: nothing dated in this period can be added or posted." : "Open: entries dated in this period can still change the books."}
      </p>
      {error ? <p className="field-label" role="alert" style={{ color: "var(--danger)" }}>{error}</p> : null}
      <Button variant={closed ? "secondary" : "primary"} busy={busy} onClick={() => void flip()}>
        {closed ? "Reopen (owners only)" : "Close this period"}
      </Button>
    </div>
  );
}
