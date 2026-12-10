import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import { deleteIntegration, getIntegration, setIntegration, startGoogleCalendarOAuth } from "../lib/integrations";
import { Button } from "../ui/Button";
import { ActionStatus } from "../ui/feedback";
import { FieldWrap, Input, Select } from "../ui/Field";
import type { IconName } from "../ui/Icon";

export interface ProviderField {
  key: string;
  label: string;
  secret?: boolean;
  placeholder?: string;
  /** A choice instead of free text; the first option is the default. */
  options?: { value: string; label: string }[];
}

/** Sections on Apps & integrations, by the job a provider does. */
export type ProviderGroup = "Get paid" | "Pay out" | "Tell customers" | "Tell the team" | "Schedule" | "Money & web3" | "Tax";

/** One real job a provider does in a Friday app once it's connected. */
export interface ProviderPower {
  app: string;
  does: string;
}

export interface ProviderDescriptor {
  key: string;
  label: string;
  /** The provider's own mark in /integrations/ (Simple Icons or its site icon). */
  logo?: string;
  icon: IconName;
  group: ProviderGroup;
  blurb: string;
  /** What it does in Friday, app by app; the card shows the apps. */
  powers: ProviderPower[];
  docAnchor: string;
  /** Payment events: "paste" shows this Friday's webhook URL to paste into
   * the provider; "automatic" means Friday registers it itself (Pesapal). */
  webhook?: "paste" | "automatic";
  fields: ProviderField[];
  // google_calendar only: "Connect with Google" turns a saved client
  // id/secret into a refresh_token (kernel google_oauth.go).
  oauth?: boolean;
  /** Shown only to a business that already has it connected. */
  legacy?: boolean;
  /** An app route only an up-to-date Friday answers. Connecting checks it
   * first: the web goes live before the owner presses Update. */
  needsApi?: string;
  /** Kept in Business settings > eTIMS (kernel /orgs/etims), not as an
   * integration key: the card shows that form (DigiTax). */
  etims?: boolean;
}

// One entry per provider INTEGRATIONS.md documents; each has a real
// adapter in friday_common.integrations (Guss: kernel/internal/guss).
export const PROVIDERS: ProviderDescriptor[] = [
  {
    key: "paystack",
    label: "Paystack",
    logo: "/integrations/paystack.png",
    icon: "credit-card",
    group: "Get paid",
    blurb:
      "Card, M-Pesa and bank payments at the till and as invoice pay links, in your own Paystack account. Paystack signs its webhooks with this same secret key, so there's no separate webhook secret. Add the webhook URL below in Paystack (Settings, API Keys & Webhooks) so payments show at once. Paystack allows one webhook URL per account: if your website uses the same account, put its webhook under \"Also send these events to\" and Friday passes its payments on. Paystack emails a receipt for every payment: to the customer when their email is known, else to the receipt email below, else to whoever is at the till.",
    powers: [
      { app: "Till", does: "Card and M-Pesa payments, and refunds when a sale is returned" },
      { app: "Invoices", does: "Pay links, and pay requests emailed to the customer" },
      { app: "Guss", does: "Debt pay links (/paylink) that mark the debt paid" },
      { app: "Online shop", does: "Checkout" },
      { app: "People", does: "Payroll and pay-back claims paid to staff M-Pesa or bank (Transfers)" },
    ],
    docAnchor: "paystack",
    webhook: "paste",
    fields: [
      { key: "secret_key", label: "Secret key", secret: true, placeholder: "sk_live_…" },
      { key: "receipt_email", label: "Receipt email (optional)", placeholder: "sales@yourshop.co.ke" },
      { key: "forward_to", label: "Also send these events to (optional)", placeholder: "https://your-website.example/paystack-webhook" },
    ],
  },
  {
    key: "pesapal",
    label: "Pesapal",
    logo: "/integrations/pesapal.ico",
    icon: "credit-card",
    group: "Get paid",
    blurb: "M-Pesa, Airtel and card checkout through your own Pesapal account.",
    powers: [
      { app: "Till", does: "M-Pesa, Airtel and card checkout" },
      { app: "Invoices", does: "Pay requests sent to the customer" },
    ],
    docAnchor: "pesapal",
    webhook: "automatic",
    fields: [
      { key: "consumer_key", label: "Consumer key" },
      { key: "consumer_secret", label: "Consumer secret", secret: true },
    ],
  },
  {
    key: "stripe",
    label: "Stripe",
    logo: "/integrations/stripe.svg",
    icon: "credit-card",
    group: "Get paid",
    blurb: "Card payments on invoices, for businesses outside Kenya. Stripe doesn't take Kenyan merchants: in Kenya, use Paystack.",
    powers: [
      { app: "Invoices", does: "Card payment on an invoice" },
      { app: "Invoices", does: "Stripe invoices emailed to the customer" },
    ],
    docAnchor: "stripe",
    webhook: "paste",
    fields: [
      { key: "publishable_key", label: "Publishable key", placeholder: "pk_live_…" },
      { key: "secret_key", label: "Secret key", secret: true, placeholder: "sk_live_…" },
      { key: "webhook_secret", label: "Webhook secret", secret: true, placeholder: "whsec_…" },
    ],
  },
  {
    key: "resend",
    label: "Resend",
    logo: "/integrations/resend.svg",
    icon: "mail",
    group: "Tell customers",
    blurb:
      "Emails invoices and payment reminders to your customers. Verify your domain in Resend and set the From address on it: without one, Resend only delivers to your own Resend login, never to customers.",
    powers: [
      { app: "Invoices", does: "Emails the invoice when it's sent" },
      { app: "Invoices", does: "Reminders 1, 7 and 14 days after the due date" },
    ],
    docAnchor: "resend",
    fields: [
      { key: "api_key", label: "API key", secret: true, placeholder: "re_…" },
      { key: "from_email", label: "From address (on your verified domain)", placeholder: "Acme <billing@acme.co.ke>" },
    ],
  },
  {
    key: "guss",
    label: "Guss",
    logo: "/integrations/guss.svg",
    icon: "sparkle",
    group: "Tell the team",
    blurb: "Your shop assistant on WhatsApp and Telegram: sales, stock and expenses straight into Friday, and alerts to the team.",
    powers: [
      { app: "Guss", does: "Records sales, stock, expenses and debts from chat into Friday" },
      { app: "Approvals", does: "Telegram alerts for approvals, expense claims, tasks and meetings" },
      { app: "Till", does: "The owner approves void requests from chat" },
    ],
    docAnchor: "guss",
    fields: [
      { key: "url", label: "Guss address", placeholder: "https://shop-guss.tenants.fridayhost.dev" },
      { key: "token", label: "Web API token", secret: true, placeholder: "From Friday Host: Servers, Guss, Settings" },
    ],
  },
  {
    key: "slack",
    label: "Slack",
    logo: "/integrations/slack.svg",
    icon: "message-circle",
    group: "Tell the team",
    blurb: "Posts to a Slack channel when a deal is won or lost.",
    powers: [{ app: "CRM", does: "A message when a deal is won or lost" }],
    docAnchor: "slack",
    fields: [{ key: "webhook_url", label: "Incoming webhook URL", placeholder: "https://hooks.slack.com/…" }],
  },
  {
    key: "africastalking",
    label: "SMS (Africa's Talking)",
    logo: "/integrations/africastalking.png",
    icon: "message-circle",
    group: "Tell customers",
    blurb:
      "Texts customers from your own Africa's Talking account: online shop orders when they're placed, paid, ready and cancelled (if the shopper gave a phone), an invoice's pay link when you choose Text it, and a till receipt when the cashier types a number. One text per event, at most the daily limit below (200 if empty). Username \"sandbox\" uses Africa's Talking's free test sandbox. For delivery reports, paste the URL below as the SMS delivery reports callback in Africa's Talking.",
    powers: [
      { app: "Online shop", does: "Order placed, paid, ready and cancelled texts to the shopper" },
      { app: "Invoices", does: "Text an invoice's balance and pay link" },
      { app: "Till", does: "SMS receipt with the KRA check link" },
    ],
    docAnchor: "sms-africas-talking",
    webhook: "paste",
    fields: [
      { key: "username", label: "Username", placeholder: "sandbox" },
      { key: "api_key", label: "API key", secret: true },
      { key: "sender_id", label: "Sender ID (optional, once approved)", placeholder: "MYSHOP" },
      { key: "daily_cap", label: "Most texts a day (optional)", placeholder: "200" },
    ],
  },
  {
    key: "talksasa",
    label: "SMS (Talk Sasa)",
    logo: "/integrations/talksasa.png",
    icon: "message-circle",
    group: "Tell customers",
    blurb:
      "Texts customers from your own Talk Sasa account: online shop orders when they're placed, paid, ready and cancelled (if the shopper gave a phone), an invoice's pay link when you choose Text it, and a till receipt when the cashier types a number. One text per event, at most the daily limit below (200 if empty). Copy the API token and sender ID from the Talk Sasa SMS dashboard. If Africa's Talking is connected too, texts go through Talk Sasa.",
    powers: [
      { app: "Online shop", does: "Order placed, paid, ready and cancelled texts to the shopper" },
      { app: "Invoices", does: "Text an invoice's balance and pay link" },
      { app: "Till", does: "SMS receipt with the KRA check link" },
    ],
    docAnchor: "sms-talk-sasa",
    fields: [
      { key: "api_token", label: "API token", secret: true },
      { key: "sender_id", label: "Sender ID", placeholder: "TALKSASA" },
      { key: "daily_cap", label: "Most texts a day (optional)", placeholder: "200" },
    ],
  },
  {
    key: "google_calendar",
    label: "Google Calendar",
    logo: "/integrations/google_calendar.svg",
    icon: "calendar",
    group: "Schedule",
    blurb: "Meetings from Friday land on everyone's calendar.",
    powers: [{ app: "People", does: "Meetings go on attendees' calendars; edits and cancellations follow" }],
    docAnchor: "google-calendar",
    oauth: true,
    fields: [
      { key: "client_id", label: "Client ID" },
      { key: "client_secret", label: "Client secret", secret: true },
    ],
  },
  {
    key: "digitax",
    label: "DigiTax (KRA eTIMS)",
    logo: "/integrations/digitax.png",
    icon: "receipt",
    group: "Tax",
    blurb:
      "Files every sale, invoice and credit note with KRA's eTIMS for you, through DigiTax, a KRA-approved integrator. Paste your own DigiTax API key and webhook secret, or ask Friday Host to set it up for you. The till never waits: sales go out in the background and receipts carry a check QR from the first print.",
    powers: [
      { app: "Till", does: "Each paid sale filed with KRA; the receipt's QR checks it" },
      { app: "Invoices", does: "Each invoice filed with KRA when it's sent" },
      { app: "Returns", does: "Credit notes filed against the original sale" },
      { app: "eTIMS filing", does: "Pending, failed and filed sales, with Retry" },
    ],
    docAnchor: "digitax",
    etims: true,
    fields: [],
  },
  {
    key: "flow",
    label: "Flow",
    logo: "/integrations/flow.svg",
    icon: "wallet",
    group: "Money & web3",
    blurb:
      "Your business's digital dollar wallet (USDC). Friday shows its balances, takes USDC at the till and on request links, and sends payouts from it, straight away within the limits your owner sets in Flow Business. Paste the Business API key you claim in Flow Business (API keys). Flow holds the funds; Friday never holds wallet keys.",
    powers: [
      { app: "Treasury", does: "Balances on every network, Receive (address or an exact amount), Send and Pay many" },
      { app: "Till", does: "USDC (Flow): the customer scans a QR; the sale confirms itself" },
      { app: "People", does: "Staff payouts in USDC: payroll, expense claims, salary advances" },
    ],
    docAnchor: "flow",
    needsApi: "/api/web3/wallets/provider",
    fields: [
      { key: "api_key", label: "Business API key", secret: true, placeholder: "pk_live_…" },
      { key: "base_url", label: "API address (optional)", placeholder: "https://wallet-api.fridayhost.dev" },
    ],
  },
  {
    key: "acyn_wallet",
    label: "Acyn Wallet (being replaced by Flow)",
    logo: "/integrations/acyn_wallet.svg",
    icon: "wallet",
    group: "Money & web3",
    blurb: "The old business wallet. Friday uses it only while Flow isn't connected; connect Flow to move over.",
    powers: [
      { app: "Treasury", does: "Balances and payouts, until Flow is connected" },
      { app: "People", does: "Staff crypto payouts, until Flow is connected" },
    ],
    docAnchor: "acyn-wallet",
    legacy: true,
    fields: [{ key: "api_key", label: "Partner API key", secret: true, placeholder: "pk_live_…" }],
  },
  {
    key: "coingecko",
    label: "CoinGecko",
    logo: "/integrations/coingecko.png",
    icon: "trend-up",
    group: "Money & web3",
    blurb:
      "Crypto prices for the Web3 Market page, refreshed every 5 minutes. Works without a key; a free Demo key or a paid Pro key gives Friday its own CoinGecko limit.",
    powers: [{ app: "Market", does: "Prices for your watchlist, and trending coins" }],
    docAnchor: "coingecko",
    // The watchlist is edited from the Web3 Market page, not here.
    fields: [
      { key: "api_key", label: "API key (optional)", secret: true },
      {
        key: "plan",
        label: "Key plan",
        options: [
          { value: "demo", label: "Demo (free)" },
          { value: "pro", label: "Pro (paid)" },
        ],
      },
    ],
  },
];

/** "Till · Invoices · Guss": the apps a provider works in, once each. */
export function poweredApps(provider: ProviderDescriptor): string {
  return [...new Set(provider.powers.map((p) => p.app))].join(" · ");
}

/** False when this Friday's apps are older than the web (404/405 on a
 * route only the new ones have). True otherwise, so a passing error
 * never blocks connecting. */
export async function apiReady(path: string): Promise<boolean> {
  try {
    await api.get(path);
    return true;
  } catch (err) {
    return !(err instanceof ApiError && (err.status === 404 || err.status === 405));
  }
}

/** An integration's settings: its fields, Save, Disconnect, and Google's
 * connect button. The stored config is fetched only here (admin-only
 * kernel route), and saving merges into it so keys this form doesn't
 * show (CoinGecko's watchlist) survive. */
export function ProviderEditor({
  provider,
  connected,
  canManage,
  onChanged,
}: {
  provider: ProviderDescriptor;
  connected: boolean;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [rawConfig, setRawConfig] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(connected && canManage);
  const [saving, setSaving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // What "Try again" repeats: the last button pressed.
  const retry = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!connected || !canManage) return;
    getIntegration(provider.key)
      .then((cred) => {
        const config = cred.config ?? {};
        setRawConfig(config);
        setValues(Object.fromEntries(provider.fields.map((f) => [f.key, String(config[f.key] ?? "")])));
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load the settings"))
      .finally(() => setLoading(false));
  }, [provider, connected, canManage]);

  async function save() {
    retry.current = save;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (provider.needsApi && !connected && !(await apiReady(provider.needsApi))) {
        setError(`Press Update in Friday Host to use ${provider.label}.`);
        return;
      }
      await setIntegration(provider.key, { ...rawConfig, ...values });
      setNotice("Saved.");
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  async function disconnect() {
    retry.current = disconnect;
    setSaving(true);
    setError(null);
    try {
      await deleteIntegration(provider.key);
      setValues({});
      setRawConfig({});
      setNotice("Disconnected.");
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not disconnect");
    } finally {
      setSaving(false);
    }
  }

  const canConnectGoogle = Boolean(values.client_id?.trim() && values.client_secret?.trim());
  const googleConnected = Boolean(rawConfig.refresh_token);

  async function connectGoogle() {
    retry.current = connectGoogle;
    setConnecting(true);
    setError(null);
    try {
      await setIntegration(provider.key, { ...rawConfig, ...values });
      const { authorize_url } = await startGoogleCalendarOAuth();
      window.location.href = authorize_url;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not start Google connect");
      setConnecting(false);
    }
  }

  if (!canManage) return <p className="field-label">Only owners and admins change integrations.</p>;
  if (loading) return <div className="spinner">Loading…</div>;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {provider.fields.map((f) => (
        <FieldWrap key={f.key} label={f.label}>
          {f.options ? (
            <Select
              name={f.key}
              value={values[f.key] || f.options[0].value}
              onChange={(e) => setValues((cur) => ({ ...cur, [f.key]: e.target.value }))}
            >
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          ) : (
            <Input
              name={f.key}
              type={f.secret ? "password" : "text"}
              autoComplete="off"
              spellCheck={false}
              placeholder={f.placeholder}
              value={values[f.key] ?? ""}
              onChange={(e) => setValues((cur) => ({ ...cur, [f.key]: e.target.value }))}
            />
          )}
        </FieldWrap>
      ))}
      {provider.oauth ? (
        <div className="field-label">
          {googleConnected
            ? "Connected to a Google Calendar account."
            : "Save the client ID and secret, then connect to get a refresh token."}
        </div>
      ) : null}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button size="sm" variant="primary" onClick={save} busy={saving}>
          {saving ? "Saving…" : connected ? "Save" : "Connect"}
        </Button>
        {provider.oauth ? (
          <Button size="sm" variant="primary" onClick={connectGoogle} busy={connecting} disabled={saving || !canConnectGoogle}>
            {connecting ? "Connecting…" : googleConnected ? "Reconnect with Google" : "Connect with Google"}
          </Button>
        ) : null}
        {connected ? (
          <Button size="sm" variant="danger" onClick={disconnect} disabled={saving || connecting}>
            Disconnect
          </Button>
        ) : null}
        {/* Beside the buttons: the top of this dialog may be scrolled away. */}
        <ActionStatus ok={notice} error={error} onRetry={retry.current ?? undefined} />
      </div>
    </div>
  );
}
