import { useEffect, useState } from "react";
import { Card } from "../ui/Card";
import { KERNEL_URL } from "../lib/runtimeConfig";
import { NetworkIcon, networkName } from "../apps/web3/NetworkIcon";

type View = {
  status: "pending" | "paid";
  number: string;
  currency: string;
  balance_cents: number;
  amount?: string;
  network?: string;
  address?: string;
  expires_at?: string;
  payment_uri?: string;
  qr_svg?: string;
};

/** The public page behind an invoice's USDC pay link (Flow). The customer
 * scans the QR (or taps Open in wallet on a phone) and sends exactly the
 * amount shown; the page turns to "Paid" by itself once Flow sees it.
 * It never claims a payment on its own: it asks invoicing, which asks
 * Flow (GET /external/webhooks/flow-pay). */
export function PayUsdcPage() {
  const params = new URLSearchParams(window.location.search);
  const org = params.get("o") ?? "";
  const invoice = params.get("i") ?? "";
  const [view, setView] = useState<View | null>(null);
  const [missing, setMissing] = useState(!org || !invoice);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!org || !invoice) return;
    let stop = false;
    const url = `${KERNEL_URL}/external/webhooks/flow-pay?o=${encodeURIComponent(org)}&i=${encodeURIComponent(invoice)}`;
    const ask = async () => {
      try {
        const res = await fetch(url);
        if (res.status === 404) return setMissing(true);
        if (res.ok && !stop) setView((await res.json()) as View);
      } catch {
        // offline for a moment: ask again
      }
      if (!stop) setTimeout(() => void ask(), 5000);
    };
    void ask();
    return () => {
      stop = true;
    };
  }, [org, invoice]);

  const due = view ? `${view.currency} ${(view.balance_cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}` : "";

  return (
    <div className="web3-flow" style={{ display: "flex", minHeight: "100vh", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <Card className="pay-usdc" style={{ width: "100%", maxWidth: 400, padding: 24, textAlign: "center" }}>
        {missing ? (
          <>
            <h1 className="page-title">This link isn&apos;t open</h1>
            <p>Ask the business for a new payment link.</p>
          </>
        ) : !view ? (
          <p aria-live="polite">Loading the payment…</p>
        ) : view.status === "paid" ? (
          <>
            <h1 className="page-title" aria-live="polite">
              Payment received
            </h1>
            <p>Thank you. Invoice {view.number} is paid. You can close this page.</p>
          </>
        ) : (
          <>
            <p className="field-label" style={{ margin: 0 }}>
              Invoice {view.number} · {due}
            </p>
            <h1 className="page-title" style={{ margin: "6px 0 12px" }}>
              Pay {view.amount} USDC
            </h1>
            {view.qr_svg ? (
              <div
                className="flow-qr"
                style={{ margin: "0 auto 12px", width: "fit-content" }}
                role="img"
                aria-label={`QR code: pay ${view.amount} USDC`}
                // segno's SVG from Friday's own API, never user input.
                dangerouslySetInnerHTML={{ __html: view.qr_svg }}
              />
            ) : null}
            <div style={{ display: "inline-flex", gap: 6, alignItems: "center", marginBottom: 10 }}>
              {view.network ? <NetworkIcon network={view.network} size={18} /> : null} on {networkName(view.network ?? "")}
            </div>
            {view.payment_uri ? (
              <a className="btn btn-primary" href={view.payment_uri} style={{ display: "block", marginBottom: 10 }}>
                Open in wallet
              </a>
            ) : null}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                void navigator.clipboard?.writeText(view.address ?? "");
                setCopied(true);
              }}
            >
              {copied ? "Address copied" : `Copy address ${view.address?.slice(0, 6)}…${view.address?.slice(-4)}`}
            </button>
            <p className="field-label" style={{ marginTop: 14 }}>
              Send exactly {view.amount} USDC on {networkName(view.network ?? "")}. The last digits tell us the payment is
              yours. This page updates by itself.
            </p>
          </>
        )}
      </Card>
    </div>
  );
}
