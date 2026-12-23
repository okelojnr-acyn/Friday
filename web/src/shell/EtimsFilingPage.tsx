import { fullDate } from "../ui/resource/fieldFormat";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  downloadTurnoverTax,
  downloadVatSales,
  etimsDetail,
  listEtims,
  listKraNotices,
  recordFiled,
  retryEtims,
  setBuyer,
  undoFiled,
  type EtimsLine,
  type EtimsRow,
  type KraNotice,
} from "../lib/etims";
import { formatMoney, useOrgSettings } from "../lib/orgSettings";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { FieldWrap, Input, Select } from "../ui/Field";

const STATUS_LABEL: Record<EtimsRow["status"], string> = {
  unfiled: "To file",
  pending: "Waiting for eTIMS",
  submitted: "Filed",
  failed: "Failed",
};

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** eTIMS filing (owner, 2026-11-16): the sales KRA needs an eTIMS invoice
 * for, laid out the way the eTIMS portal asks for them. By hand: the
 * invoice number eTIMS gives back is recorded against each. Through
 * DigiTax (automatic): Pending / Failed / Filed, with Retry. */
export function EtimsFilingPage() {
  const tax = useOrgSettings().tax;
  // An older kernel without the setting: treat as registered (the old default).
  const vatRegistered = tax ? tax.vat_registered : true;
  const { session } = useAuth();
  const canFile = session?.role === "owner" || session?.role === "admin";
  const [month, setMonth] = useState(thisMonth());
  const [scope, setScope] = useState<"pin" | "all">("pin");
  const [status, setStatus] = useState("unfiled");
  // DigiTax files by itself; an older kernel (or no access) means by hand.
  const [auto, setAuto] = useState(false);
  useEffect(() => {
    if (!canFile) return;
    api
      .get<{ mode: string; enabled: boolean; automation_available: boolean }>("/orgs/etims")
      .then((v) => {
        if (v.mode === "digitax" && v.enabled && v.automation_available) {
          setAuto(true);
          setStatus((s) => (s === "unfiled" ? "pending" : s));
        }
      })
      .catch(() => undefined);
  }, [canFile]);
  const [rows, setRows] = useState<EtimsRow[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load() {
    if (!canFile) return;
    setRows(null);
    setError(null);
    listEtims(scope, status, month)
      .then(setRows)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load the sales."));
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [scope, status, month, canFile]);

  function replaced(r: EtimsRow) {
    setRows((rs) => (rs ? rs.map((x) => (x.id === r.id ? r : x)) : rs));
  }

  if (!canFile) {
    return (
      <div className="page" style={{ maxWidth: 960 }}>
        <h1 className="page-title">eTIMS filing</h1>
        <p className="field-label">Only owners and admins file sales with KRA.</p>
      </div>
    );
  }

  return (
    <div className="page" style={{ maxWidth: 960 }}>
      <div className="page-header">
        <h1 className="page-title">eTIMS filing</h1>
      </div>
      <KraNotices />
      {auto ? (
        <p className="card card-padded" style={{ margin: "0 0 16px", maxWidth: "70ch" }}>
          DigiTax files every sale with KRA by itself. A sale waits here until KRA confirms it. If KRA refuses one, fix
          what it says (the buyer PIN, a product's tax type) and press Retry.
        </p>
      ) : (
      <ol className="card card-padded" style={{ margin: "0 0 16px", paddingLeft: 36, display: "grid", gap: 6, maxWidth: "70ch" }}>
        <li>Open a sale below. It shows the buyer's PIN, each item with its tax type, and the VAT.</li>
        <li>
          Enter it in KRA's eTIMS (the{" "}
          <a href="https://etims.kra.go.ke" target="_blank" rel="noopener noreferrer">
            eTIMS portal
          </a>{" "}
          or the eTIMS app) exactly as shown.
        </li>
        <li>Type the invoice number eTIMS gives back and save. The sale moves to Filed.</li>
      </ol>
      )}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 16 }}>
        <FieldWrap label="Month">
          <Input type="month" value={month} onChange={(e) => setMonth(e.target.value || thisMonth())} style={{ width: 170 }} />
        </FieldWrap>
        <FieldWrap label="Sales">
          <Select value={scope} onChange={(e) => setScope(e.target.value as "pin" | "all")}>
            <option value="pin">To businesses (buyer PIN)</option>
            <option value="all">All sales</option>
          </Select>
        </FieldWrap>
        <FieldWrap label="Status">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            {auto ? <option value="pending">Waiting for eTIMS</option> : <option value="unfiled">To file</option>}
            <option value="failed">Failed</option>
            <option value="submitted">Filed</option>
            <option value="any">All</option>
          </Select>
        </FieldWrap>
        <Button
          variant={vatRegistered ? "primary" : undefined}
          onClick={() => downloadVatSales(month).catch((err) => setError(err instanceof Error ? err.message : "Download failed."))}
        >
          Download VAT sales (CSV)
        </Button>
        <Button
          variant={vatRegistered ? undefined : "primary"}
          onClick={() => downloadTurnoverTax(month).catch((err) => setError(err instanceof Error ? err.message : "Download failed."))}
        >
          Download Turnover Tax (CSV)
        </Button>
        <Link to="/settings/business?tab=etims" className="btn btn-secondary">
          eTIMS settings
        </Link>
      </div>
      <p className="field-label" style={{ marginTop: -8, marginBottom: 16 }}>
        {vatRegistered
          ? "Registered for VAT: file the VAT return (VAT3); the VAT sales file is your copy to check iTax against."
          : "Not registered for VAT: if this business sells more than KES 1 million and up to KES 25 million a year, file the monthly Turnover Tax return on iTax (1.5% of gross sales); the Turnover Tax file has the total to enter. Under KES 1 million there is no Turnover Tax. Rent and professional, management or training fees are left out of it, and from KES 5 million of VAT-able sales a year the business must register for VAT."}
      </p>
      {error ? <div className="error-banner" style={{ marginBottom: 16 }}>{error}</div> : null}
      {rows === null ? (
        <div className="card card-padded field-label">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="card card-padded field-label">
          {status === "unfiled" || status === "pending" ? "Nothing waiting for this month." : "No sales here for this month."}
        </div>
      ) : (
        <div className="card" style={{ overflow: "hidden" }}>
          {rows.map((r) => (
            <div key={r.id} style={{ borderBottom: "1px solid var(--border)" }}>
              <button
                type="button"
                className="row-toggle"
                aria-expanded={open === r.id}
                onClick={() => setOpen(open === r.id ? null : r.id)}
                style={{
                  all: "unset",
                  cursor: "pointer",
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "4px 16px",
                  alignItems: "center",
                  padding: "12px 16px",
                  width: "100%",
                  boxSizing: "border-box",
                }}
              >
                <span style={{ flex: "1 1 220px", minWidth: 0 }}>
                  <strong>{r.number}</strong>
                  {r.credit_note ? <span className="field-label"> · credit note for {r.original_number}</span> : null}
                  <br />
                  <span className="field-label">
                    {r.issued_at ? fullDate(r.issued_at) : ""}
                    {r.buyer_pin ? ` · ${r.buyer_pin}${r.buyer_name ? ` ${r.buyer_name}` : ""}` : " · walk-in"}
                  </span>
                </span>
                <span style={{ fontVariantNumeric: "tabular-nums", textAlign: "right" }}>
                  {formatMoney(r.total_cents)}
                  <br />
                  <span className="field-label">VAT {formatMoney(r.vat_cents)}</span>
                </span>
                <Badge tone={r.status === "submitted" ? "success" : r.status === "failed" ? "danger" : "neutral"}>
                  {STATUS_LABEL[r.status]}
                </Badge>
              </button>
              {open === r.id ? <FilingSheet row={r} auto={auto || r.via === "digitax"} onChanged={replaced} /> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function FilingSheet({ row, auto, onChanged }: { row: EtimsRow; auto: boolean; onChanged: (r: EtimsRow) => void }) {
  const [lines, setLines] = useState<EtimsLine[] | null>(null);
  const [no, setNo] = useState("");
  const [pin, setPin] = useState(row.buyer_pin);
  const [name, setName] = useState(row.buyer_name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    etimsDetail(row.id)
      .then((d) => setLines(d.lines))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load the sale."));
  }, [row.id]);

  async function run(fn: () => Promise<EtimsRow>) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await fn());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  const filed = row.status === "submitted";
  return (
    <div style={{ padding: "0 16px 16px", display: "grid", gap: 12 }}>
      {error ? <div className="error-banner">{error}</div> : null}
      {row.credit_note ? (
        <p className="field-label" style={{ margin: 0 }}>
          A refund. In eTIMS, raise a credit note on invoice{" "}
          <strong>{row.original_etims_no || `${row.original_number} (file that sale first)`}</strong>.
        </p>
      ) : null}
      {!row.pin_ok ? <div className="error-banner">The buyer PIN doesn't look like a KRA PIN. Correct it before filing.</div> : null}
      {lines === null ? (
        <div className="field-label">Loading…</div>
      ) : (
        <div className="table-scroll">
          <table className="table" style={{ minWidth: 560 }}>
            <thead>
              <tr>
                <th>Item</th>
                <th>Qty</th>
                <th className="col-currency">Unit price</th>
                <th className="col-currency">Discount</th>
                <th>Tax type</th>
                <th className="col-currency">Amount</th>
                <th className="col-currency">VAT</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.name}</td>
                  <td>
                    {l.quantity} {l.quantity_unit}
                  </td>
                  <td className="cell-currency">{formatMoney(l.unit_price_cents)}</td>
                  <td className="cell-currency">{l.discount_cents ? formatMoney(l.discount_cents) : ""}</td>
                  <td>{l.tax_code}</td>
                  <td className="cell-currency">{formatMoney(l.gross_cents)}</td>
                  <td className="cell-currency">{formatMoney(l.vat_cents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              {Object.entries(row.by_code).map(([code, a]) => (
                <tr key={code}>
                  <td colSpan={5}>Tax type {code}</td>
                  <td className="cell-currency">{formatMoney(a.gross_cents)}</td>
                  <td className="cell-currency">{formatMoney(a.vat_cents)}</td>
                </tr>
              ))}
            </tfoot>
          </table>
          <p className="field-label" style={{ margin: "6px 0 0" }}>Amounts include VAT.</p>
        </div>
      )}

      {!filed && row.status !== "pending" ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <FieldWrap label="Buyer KRA PIN">
            <Input name="etims-buyer-pin" autoComplete="off" value={pin} maxLength={14} onChange={(e) => setPin(e.target.value.toUpperCase())} placeholder="Walk-in: leave empty" style={{ width: 180 }} />
          </FieldWrap>
          <FieldWrap label="Buyer name">
            <Input name="etims-buyer-name" autoComplete="off" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </FieldWrap>
          <Button disabled={busy || (pin === row.buyer_pin && name === row.buyer_name)} onClick={() => run(() => setBuyer(row.id, pin, name))}>
            Save buyer
          </Button>
        </div>
      ) : null}

      {filed ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <span>
            eTIMS invoice <strong style={{ fontFamily: "var(--font-mono, monospace)" }}>{row.etims_invoice_no}</strong>
            <span className="field-label">
              {" "}
              · {row.filed_by}
              {row.filed_at ? `, ${fullDate(row.filed_at)}` : ""}
            </span>
          </span>
          {row.receipt_check_url ? (
            <a href={row.receipt_check_url} target="_blank" rel="noopener noreferrer">
              Check on KRA
            </a>
          ) : null}
          {row.via === "manual" ? (
            <Button size="sm" disabled={busy} onClick={() => run(() => undoFiled(row.id))}>
              Undo
            </Button>
          ) : null}
        </div>
      ) : auto ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          {row.error ? (
            <div className="error-banner" style={{ flexBasis: "100%" }}>
              {row.status === "failed" ? "KRA said" : "Last try"}: {row.error}
            </div>
          ) : null}
          <span className="field-label">
            {row.status === "failed"
              ? "Fix the sale, then send it again."
              : row.credit_note && !row.original_etims_no
                ? "Goes once its sale is filed."
                : "With DigiTax, waiting for KRA."}
          </span>
          {row.receipt_check_url ? (
            <a href={row.receipt_check_url} target="_blank" rel="noopener noreferrer">
              Check status
            </a>
          ) : null}
          <Button variant={row.status === "failed" ? "primary" : "secondary"} disabled={busy || !row.pin_ok} onClick={() => run(() => retryEtims(row.id))}>
            {row.status === "failed" ? "Retry" : "Check now"}
          </Button>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          {row.error ? <div className="error-banner" style={{ flexBasis: "100%" }}>KRA said: {row.error}</div> : null}
          <FieldWrap label="Invoice number from eTIMS">
            <Input
              name="etims-invoice-no"
              autoComplete="off"
              value={no}
              maxLength={60}
              onChange={(e) => setNo(e.target.value)}
              style={{ width: 240, fontFamily: "var(--font-mono, monospace)" }}
            />
          </FieldWrap>
          <Button variant="primary" disabled={busy || !no.trim() || !row.pin_ok} onClick={() => run(() => recordFiled(row.id, no.trim()))}>
            Save as filed
          </Button>
        </div>
      )}
    </div>
  );
}

/** yyyyMMddHHmmss (KRA) as a short date; the text itself if it isn't one. */
function kraDate(s: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(s);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString() : s;
}

/** KRA's notices to this business (businesses sending straight to KRA).
 * Nothing shows when there are none, or on an Invoicing without them. */
export function KraNotices() {
  const [notices, setNotices] = useState<KraNotice[]>([]);
  useEffect(() => {
    listKraNotices()
      .then(setNotices)
      .catch(() => undefined);
  }, []);
  if (!notices.length) return null;
  return (
    <section className="card card-padded" aria-label="Notices from KRA" style={{ margin: "0 0 16px", maxWidth: "70ch", display: "grid", gap: 8 }}>
      <h2 style={{ fontSize: 16, margin: 0 }}>From KRA</h2>
      {notices.slice(0, 5).map((n) => (
        <details key={n.notice_no}>
          <summary>
            {n.title || `Notice ${n.notice_no}`} <span className="field-label">· {kraDate(n.registered_at)}</span>
          </summary>
          <p style={{ whiteSpace: "pre-wrap", margin: "6px 0" }}>{n.content}</p>
          {n.detail_url.startsWith("https://") ? (
            <a href={n.detail_url} target="_blank" rel="noreferrer noopener">
              Read it on eTIMS
            </a>
          ) : null}
        </details>
      ))}
    </section>
  );
}
