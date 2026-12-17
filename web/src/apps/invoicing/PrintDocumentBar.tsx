import { useState } from "react";
import { api } from "../../lib/api";
import { useOrgSettings } from "../../lib/orgSettings";
import type { RecordRow } from "../../lib/types";
import { Button } from "../../ui/Button";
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
  return (
    <div className="card card-padded" style={{ marginTop: 12, display: "flex", gap: 12, alignItems: "center" }}>
      <div className="field-label" style={{ flex: 1 }}>
        Your logo, colours, KRA PIN and the lines with VAT, ready to print or save as PDF and send.
      </div>
      <Button type="button" busy={busy} onClick={() => void print()}>
        Print or save as PDF
      </Button>
    </div>
  );
}
