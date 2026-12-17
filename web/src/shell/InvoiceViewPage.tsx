import { useEffect, useRef, useState } from "react";
import { invoiceHtml, type DocInvoice } from "../apps/invoicing/invoiceDocument";
import type { OrgSettings } from "../lib/orgSettings";
import { KERNEL_URL } from "../lib/runtimeConfig";
import { Button } from "../ui/Button";

type Shared = {
  invoice: DocInvoice;
  buyer: { name: string };
  seller: {
    name: string;
    store_name: string;
    logo_url: string;
    logo_sha?: string;
    primary_color: string;
    tax_pin: string;
    address: string;
    phone: string;
    footer: string;
  };
};

/** The page behind an invoice's customer link (invoicing doc_share.py):
 * the invoice or quote in the business's own look, with Print / Save as
 * PDF and, while it's unpaid, Pay. No sign-in; a withdrawn link says so. */
export function InvoiceViewPage() {
  const params = new URLSearchParams(window.location.search);
  const org = params.get("o") ?? "";
  const token = params.get("t") ?? "";
  const [doc, setDoc] = useState<Shared | null>(null);
  const [missing, setMissing] = useState(!org || !token);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!org || !token) return;
    fetch(`${KERNEL_URL}/external/webhooks/invoice-doc?o=${encodeURIComponent(org)}&t=${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (!res.ok) return setMissing(true);
        setDoc((await res.json()) as Shared);
      })
      .catch(() => setMissing(true));
  }, [org, token]);

  if (missing) {
    return (
      <div style={{ display: "flex", minHeight: "100vh", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <div style={{ maxWidth: 420, textAlign: "center" }}>
          <h1 className="page-title">This link isn&apos;t open</h1>
          <p>Ask the business to send it again.</p>
        </div>
      </div>
    );
  }
  if (!doc) return <p style={{ padding: 24 }}>Loading…</p>;

  const s = doc.seller;
  const logo = s.logo_sha
    ? `${KERNEL_URL}/public/logos/${encodeURIComponent(org)}?v=${encodeURIComponent(s.logo_sha)}`
    : s.logo_url;
  const settings: OrgSettings = {
    name: s.name,
    currency: doc.invoice.currency,
    tax_rate_bp: 0,
    prices_include_tax: false,
    tax: {
      vat_registered: true,
      tax_pin: s.tax_pin,
      default_code: "",
      rates: [],
      receipt_show_pin: true,
      receipt_show_breakdown: true,
      receipt_footer: s.footer,
      receipt_address: s.address,
      receipt_phone: s.phone,
    },
    storefront: {
      store_name: s.store_name,
      tagline: "",
      logo_url: logo,
      primary_color: s.primary_color,
      accent_color: "",
      background_color: "",
      text_color: "",
      heading_font: "",
      body_font: "",
      corners: "soft",
    },
  };
  const html = invoiceHtml(doc.invoice, settings, doc.buyer);
  const pay = doc.invoice.kind !== "quote" && doc.invoice.balance_cents > 0 && /^https:\/\//.test(doc.invoice.pay_request_url ?? "");
  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: 16 }}>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap", marginBottom: 12 }}>
        {pay ? (
          <a className="btn btn-primary" href={doc.invoice.pay_request_url} rel="noopener noreferrer">
            Pay now
          </a>
        ) : null}
        <Button type="button" onClick={() => frame.current?.contentWindow?.print()}>
          Print or save as PDF
        </Button>
      </div>
      {/* Same-origin so Print reaches it; no scripts run inside. */}
      <iframe
        ref={frame}
        title={`${doc.invoice.kind === "quote" ? "Quote" : "Invoice"} ${doc.invoice.number}`}
        sandbox="allow-same-origin allow-modals"
        srcDoc={html}
        style={{ width: "100%", height: "calc(100vh - 96px)", border: "1px solid var(--border, #ddd)", borderRadius: 8, background: "#fff" }}
      />
    </div>
  );
}
