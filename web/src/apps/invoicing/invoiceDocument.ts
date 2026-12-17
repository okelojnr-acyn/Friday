// The invoice or quote as the customer receives it: an A4 page in the
// business's own look (logo, colours, name), with who sells (address,
// phone, KRA PIN), who buys, the lines with VAT, the totals, the KRA eTIMS
// block once filed, and how to pay. Printed through a hidden frame, so the
// browser's "Save as PDF" makes the file to send.
import { formatMoney, type OrgSettings } from "../../lib/orgSettings";
import type { ReceiptEtims } from "../pos/receipt";

export interface DocLine {
  description: string;
  quantity: number | string;
  unit_price_cents: number;
  tax_rate_bp: number;
  discount_bp?: number;
  total_cents: number;
  tax_cents: number;
}

export interface DocInvoice {
  number: string;
  kind?: string;
  status: string;
  currency: string;
  created_at: string;
  due_at?: string | null;
  valid_until?: string | null;
  lines: DocLine[];
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
  pay_request_url?: string;
  etims_receipt?: ReceiptEtims | null;
}

export interface DocCustomer {
  name?: string;
  email?: string;
  phone?: string;
  tax_pin?: string;
  address?: string;
}

function esc(s: unknown): string {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

// Only a plain hex colour reaches the page's CSS.
function colour(c: string | undefined, fallback: string): string {
  return c && /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : fallback;
}

// Only a web or same-site address is used as the logo or the pay link.
function safeUrl(u: string | undefined): string {
  if (!u) return "";
  return /^(https:\/\/|\/)[^\s"'<>]*$/.test(u) ? u : "";
}

function day(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}

export function invoiceHtml(inv: DocInvoice, s: OrgSettings, buyer: DocCustomer = {}): string {
  const sf = s.storefront;
  const brand = colour(sf?.primary_color, "#111111");
  const name = sf?.store_name || s.name;
  const logo = safeUrl(sf?.logo_url);
  const pin = s.tax?.tax_pin ?? "";
  const money = (c: number) => formatMoney(c, { currency: inv.currency });
  const quote = inv.kind === "quote";
  const title = quote ? "Quote" : inv.status === "paid" ? "Receipt" : "Invoice";
  const rows = inv.lines
    .map(
      (l) => `<tr><td>${esc(l.description)}</td><td class="n">${esc(Number(l.quantity))}</td>
<td class="n">${money(l.unit_price_cents)}</td><td class="n">${(l.tax_rate_bp / 100).toFixed(l.tax_rate_bp % 100 ? 1 : 0)}%</td>
<td class="n">${money(l.total_cents + l.tax_cents)}</td></tr>`,
    )
    .join("");
  const meta = [
    ["Number", inv.number],
    ["Date", day(inv.created_at)],
    [quote ? "Valid until" : "Due", day(quote ? inv.valid_until : inv.due_at)],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `<div><span>${k}</span> ${esc(v)}</div>`)
    .join("");
  const seller = [s.tax?.receipt_address, s.tax?.receipt_phone, pin ? `KRA PIN ${pin}` : ""]
    .filter(Boolean)
    .map((v) => `<div>${esc(v)}</div>`)
    .join("");
  const to = [buyer.name, buyer.address, buyer.phone, buyer.email, buyer.tax_pin ? `KRA PIN ${buyer.tax_pin}` : ""]
    .filter(Boolean)
    .map((v, i) => (i === 0 ? `<div class="b">${esc(v)}</div>` : `<div>${esc(v)}</div>`))
    .join("");
  const e = inv.etims_receipt;
  const etims = e?.invoice_no
    ? `<section class="etims"><div><b>KRA eTIMS</b><div>CU invoice no ${esc(e.invoice_no)}</div>
${e.internal_data ? `<div>Internal data ${esc(e.internal_data)}</div>` : ""}
${e.receipt_sign ? `<div>Signature ${esc(e.receipt_sign)}</div>` : ""}</div>
${e.qr_svg?.startsWith("<svg") ? `<div class="qr">${e.qr_svg}</div>` : ""}</section>`
    : "";
  const pay = safeUrl(inv.pay_request_url);
  const due = !quote && inv.balance_cents > 0;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} ${esc(inv.number)} · ${esc(name)}</title>
<style>
@page{size:A4;margin:16mm}
*{box-sizing:border-box}
body{font:13px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1a1a1a;margin:0}
header{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;border-bottom:3px solid ${brand};padding-bottom:16px}
header img{max-height:64px;max-width:200px;object-fit:contain}
h1{margin:0;font-size:26px;color:${brand};letter-spacing:.02em}
.biz{font-size:16px;font-weight:600}
.meta{text-align:right}.meta span{color:#666;margin-right:6px}
.parties{display:flex;justify-content:space-between;gap:24px;margin:20px 0}
.parties h2{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#666;margin:0 0 4px}
.b{font-weight:600}
table{width:100%;border-collapse:collapse}
th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#666;border-bottom:1px solid #ddd;padding:6px 4px}
td{border-bottom:1px solid #eee;padding:8px 4px;vertical-align:top}
.n{text-align:right;white-space:nowrap}
.totals{margin-left:auto;width:280px;margin-top:12px}
.totals div{display:flex;justify-content:space-between;padding:3px 0}
.totals .grand{border-top:2px solid ${brand};font-weight:700;font-size:15px;margin-top:4px;padding-top:6px}
.etims{display:flex;justify-content:space-between;align-items:center;gap:16px;border:1px solid #ddd;border-radius:6px;padding:10px 12px;margin-top:20px;font-size:11px;word-break:break-all}
.qr svg{width:96px;height:96px}
.pay{margin-top:20px;padding:10px 12px;border-radius:6px;background:${brand}14}
.pay a{color:${brand};font-weight:600}
footer{margin-top:28px;color:#666;font-size:11px;text-align:center}
</style></head><body>
<header><div>${logo ? `<img src="${esc(logo)}" alt="">` : ""}<div class="biz">${esc(name)}</div>${seller}</div>
<div class="meta"><h1>${esc(title)}</h1>${meta}</div></header>
${to ? `<div class="parties"><div><h2>${quote ? "For" : "Bill to"}</h2>${to}</div></div>` : ""}
<table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th><th class="n">VAT</th><th class="n">Amount</th></tr></thead>
<tbody>${rows}</tbody></table>
<div class="totals"><div><span>Before VAT</span><span>${money(inv.subtotal_cents)}</span></div>
<div><span>VAT</span><span>${money(inv.tax_cents)}</span></div>
<div class="grand"><span>Total</span><span>${money(inv.total_cents)}</span></div>
${inv.paid_cents > 0 ? `<div><span>Paid</span><span>${money(inv.paid_cents)}</span></div><div class="b"><span>Balance</span><span>${money(inv.balance_cents)}</span></div>` : ""}</div>
${etims}
${due && pay ? `<div class="pay">Pay online: <a href="${esc(pay)}">${esc(pay)}</a></div>` : ""}
<footer>${esc(s.tax?.receipt_footer || `Thank you for your business, from ${name}.`)}</footer>
</body></html>`;
}

/** Opens the print dialog for the document ("Save as PDF" to send it). */
export function printInvoice(inv: DocInvoice, s: OrgSettings, buyer?: DocCustomer): void {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) return;
  doc.open();
  doc.write(invoiceHtml(inv, s, buyer));
  doc.close();
  frame.contentWindow?.focus();
  // A logo needs a moment to load before the page is printed.
  setTimeout(() => {
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 2000);
  }, 400);
}
