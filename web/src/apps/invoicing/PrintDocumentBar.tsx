import { useState } from "react";
import { api } from "../../lib/api";
import { useOrgSettings } from "../../lib/orgSettings";
import type { RecordRow } from "../../lib/types";
import { Button } from "../../ui/Button";
import { copyText } from "../../ui/feedback";
import { type DocCustomer, type DocInvoice, printInvoice } from "./invoiceDocument";

/** "Print or save as PDF": the invoice or quote in the business's own look
 * (invoiceDocument.ts), to print or send as a file. */
export function PrintDocumentBar({ record }: { record: RecordRow }) {
  const settings = useOrgSettings();
  const [busy, setBusy] = useState(false);
  async function print() {
    setBusy(true);
    let buyer: DocCustomer = {};
    if (record.customer_id) {
      buyer = await api
        .get<{ name: string; company: string; email: string; phone: string }>(
          `/api/invoicing/customers/${record.customer_id}`,
        )
        .then((c) => ({ name: c.company || c.name, email: c.email, phone: c.phone }))
        .catch(() => ({}));
    }
    printInvoice(record as unknown as DocInvoice, settings, buyer);
    setBusy(false);
  }
  // The customer link (invoicing doc_share.py): opens the same document,
  // no sign-in. Withdrawing it stops every copy sent.
  const [link, setLink] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  async function share() {
    setLinkError(null);
    try {
      const r = await api.post<{ org: string; token: string }>(`/api/invoicing/invoices/${record.id}/share`);
      const url = `${window.location.origin}/invoice?o=${encodeURIComponent(r.org)}&t=${encodeURIComponent(r.token)}`;
      setLink(url);
      copyText(url);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : "Couldn't make the link");
    }
  }
  async function unshare() {
    await api.del(`/api/invoicing/invoices/${record.id}/share`).catch(() => {});
    setLink(null);
  }
  const shareable = record.status !== "draft";
  return (
    <div className="card card-padded" style={{ marginTop: 12 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <div className="field-label" style={{ flex: 1, minWidth: 220 }}>
          Your logo, colours, KRA PIN and the lines with VAT, ready to print, save as PDF or send as a link.
        </div>
        <Button type="button" busy={busy} onClick={() => void print()}>
          Print or save as PDF
        </Button>
        {shareable ? (
          <Button type="button" onClick={() => void share()}>
            Copy customer link
          </Button>
        ) : null}
      </div>
      {link ? (
        <div className="field-label" role="status" style={{ marginTop: 8, wordBreak: "break-all" }}>
          Copied: {link}{" "}
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => void unshare()}>
            Stop this link
          </button>
        </div>
      ) : null}
      {linkError ? <div className="error-banner" role="alert">{linkError}</div> : null}
    </div>
  );
}
