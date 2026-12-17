import { describe, expect, it } from "vitest";
import type { OrgSettings } from "../../lib/orgSettings";
import { invoiceHtml, type DocInvoice } from "./invoiceDocument";

const settings: OrgSettings = {
  name: "Mama Mboga",
  currency: "KES",
  tax_rate_bp: 1600,
  prices_include_tax: false,
  tax: {
    vat_registered: true,
    tax_pin: "P051234567Q",
    default_code: "B",
    rates: [],
    receipt_show_pin: true,
    receipt_show_breakdown: true,
    receipt_footer: "Asante!",
    receipt_address: "Moi Avenue 12, Nairobi",
    receipt_phone: "+254 700 000 000",
  },
  storefront: {
    store_name: "Mama Mboga Fresh",
    tagline: "",
    logo_url: "https://shop.test/m/logo.webp",
    primary_color: "#0a7d3b",
    accent_color: "",
    background_color: "",
    text_color: "",
    heading_font: "",
    body_font: "",
    corners: "soft",
  },
};

const inv: DocInvoice = {
  number: "INV-0042",
  status: "sent",
  currency: "KES",
  created_at: "2026-12-17T09:00:00Z",
  due_at: "2026-12-24T09:00:00Z",
  lines: [
    { description: "Sukuma <b>wiki</b>", quantity: "3", unit_price_cents: 5000, tax_rate_bp: 1600, total_cents: 15000, tax_cents: 2400 },
  ],
  subtotal_cents: 15000,
  tax_cents: 2400,
  total_cents: 17400,
  paid_cents: 5000,
  balance_cents: 12400,
  pay_request_url: "https://paystack.test/pay/abc",
  etims_receipt: {
    invoice_no: "KRACU0100000042",
    internal_data: "ABCD",
    receipt_sign: "SIGN",
    sdc_time: "20261217090000",
    check_url: "https://etims.test",
    qr_svg: "<svg></svg>",
  } as never,
};

describe("invoiceHtml", () => {
  it("carries the business's look, both parties, the lines, totals, eTIMS and the pay link", () => {
    const html = invoiceHtml(inv, settings, { name: "Duka Ltd", tax_pin: "P000000001A" });
    for (const want of [
      "Mama Mboga Fresh",
      '<img src="https://shop.test/m/logo.webp"',
      "#0a7d3b",
      "KRA PIN P051234567Q",
      "Moi Avenue 12, Nairobi",
      "Duka Ltd",
      "KRA PIN P000000001A",
      "INV-0042",
      "Sukuma &lt;b&gt;wiki&lt;/b&gt;",
      "16%",
      "Balance",
      "KRACU0100000042",
      "https://paystack.test/pay/abc",
      "Asante!",
    ]) {
      expect(html).toContain(want);
    }
    expect(html).not.toContain("<b>wiki</b>");
  });

  it("never lets a stored colour or link inject anything", () => {
    const bad = {
      ...settings,
      storefront: { ...settings.storefront!, primary_color: "red;}</style><script>x()</script>", logo_url: "javascript:alert(1)" },
    };
    const html = invoiceHtml({ ...inv, pay_request_url: "javascript:pay()" }, bad);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("#111111");
  });

  it("says Quote for a quote and has no pay link on it", () => {
    const html = invoiceHtml({ ...inv, kind: "quote", valid_until: "2026-12-31T00:00:00Z" }, settings);
    expect(html).toContain(">Quote<");
    expect(html).toContain("Valid until");
    expect(html).not.toContain("Pay online");
  });
});

describe("till receipt logo", () => {
  it("prints the business's logo, and only a web address", async () => {
    const { receiptHtml } = await import("../pos/receipt");
    const base = {
      businessName: "Mama Mboga",
      registerName: "Till 1",
      cashier: "Ann",
      number: "R-1",
      at: new Date("2026-12-17T09:00:00Z"),
      lines: [{ description: "Rice", quantity: 1, totalCents: 10000 }],
      totalCents: 10000,
      taxCents: 0,
      taxLabel: "VAT",
      payments: [{ method: "cash", cents: 10000 }],
      changeCents: 0,
      currency: "KES",
    };
    expect(receiptHtml({ ...base, logoUrl: "https://shop.test/logo.webp" })).toContain('<img src="https://shop.test/logo.webp"');
    expect(receiptHtml({ ...base, logoUrl: "javascript:alert(1)" })).not.toContain("<img");
    expect(receiptHtml(base)).not.toContain("<img");
  });
});
