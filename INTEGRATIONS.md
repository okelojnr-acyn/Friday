# Integrations

Every integration on **Apps & integrations** does a real job in a Friday
app once it's connected. There are no stubs and no "coming soon" cards:
a provider is added here when its adapter works, and removed when it
stops earning its place.

How it fits together:

1. An org admin pastes a provider's key (or webhook URL, or key pair)
   into **Apps & integrations** (`web/src/shell/AppsIntegrationsPage.tsx`,
   cards from `PROVIDERS` in `web/src/shell/integrations.tsx`). It is
   stored, sealed, as a JSON blob per `(org, provider)` in the kernel's
   `core.integration_credentials` (`kernel/internal/integrations`).
2. An app fetches it with `friday_common.get_integration_config(org_id,
   provider)`, which returns `{}` if the org never connected it: "this
   feature isn't available for this org". If the kernel can't be reached
   it raises `IntegrationConfigUnavailable`, which the app factory turns
   into a 503 (best-effort callers catch it and skip). A connected config
   is kept 60 s per process; "not connected" isn't kept.
3. An **adapter** (`packages/py-common/friday_common/integrations/*.py`)
   wraps the provider's API behind a small interface in `base.py`:
   `PaymentProvider`, `ChatProvider`, `EmailProvider`, `SmsProvider`,
   `CalendarProvider`, `WalletProvider`, `MarketDataProvider`.

Each card shows the apps it works in; its settings list "What it does in
Friday" (`powers` on each `ProviderDescriptor`). Keep those, this file
and the adapter in step.

The web goes live on merge, the apps only when the owner presses Update.
A provider that needs a new app route sets `needsApi` on its descriptor:
connecting checks that route first and, on an older Friday, says "Press
Update in Friday Host to use …" instead of saving a key nothing reads.

## Get paid

### Paystack

- Adapter: `paystack.py`. Config: `secret_key` (the business's own
  `sk_live_...`), optional `receipt_email`, `forward_to`.
- What it does in Friday:
  - **Till**: card and M-Pesa payments (`POST /pos/sales/pay-with-paystack`),
    refunds when a sale is returned;
  - **Invoices**: pay links (`POST /invoices/{id}/paystack-link`) and
    pay requests emailed to the customer;
  - **Guss**: debt pay links (`/paylink`) that mark the debt paid;
  - **Online shop**: checkout.
- Paid only when `GET /transaction/verify/:reference` says so in the
  invoice's currency (exact amount for a till sale). The till's status
  poll verifies by itself, so the webhook is optional but faster:
  `POST /external/webhooks/paystack`, signed `x-paystack-signature`.
  Mobile money is booked as M-Pesa (1020), card as card, the rest as
  bank transfer (1030). Code: `apps/invoicing/app/paystack_pay.py`.
- `paymentrequest.success` settles an invoice's pay request at once (the
  scheduled checks stay as the fallback). An event for a business that
  disconnected Paystack gets a 200, so Paystack doesn't retry for 72 h.
- Guss pay links: Friday asks Paystack at most once a minute in a link's
  first hour of checks and every 15 minutes after (`paystack_link_checks`).

- **Transfers (staff payouts, Minions)**: a fiat payroll run (People >
  Payroll, "Pay with Paystack") and an approved pay-back claim (method
  "Pay with Paystack") send money from the business's Paystack balance
  to the person's M-Pesa or bank account, set under People > Pay
  details (`payout_kind`, `payout_number`, `payout_bank_code`).
  - Recipient: `POST /transferrecipient` on the first payout, Kenya's
    types: M-Pesa `mobile_money` with bank code `MPESA` (number as
    `07...`), bank `kepss` with the bank's code from `GET
    /bank?country=kenya&currency=KES`. The `recipient_code` is kept on
    the employee and made again only when the details change.
  - Transfer: `POST /transfer` with reference `<org hex>-<16 hex>`
    (sha256 of the line or claim id and its try number): the same item
    always sends the same reference and Paystack refuses a repeat, so a
    retry, double click or crash never pays twice (a refused repeat
    takes the status of the transfer Paystack already has). A failed
    transfer moves the item to its next try, a new reference.
  - States: a line is `sent` / a claim `processing` until Paystack's
    `transfer.success` (paid), or `transfer.failed` / `transfer.reversed`
    (unpaid again, with Paystack's reason). The webhook above takes them:
    a reference in this shape is checked against that org's key and
    passed on as `invoicing.paystack.transfer` to Minions'
    `/internal/webhooks/paystack-transfer`, which asks `GET
    /transfer/verify/:reference` (the body is never trusted). "Check
    with Paystack" (a run's `refresh-status`, or paying a processing
    claim again) asks the same, for a missed webhook.
  - OTP: if the business still has OTP on for transfers, Paystack
    answers `otp`; Friday shows how to turn it off (Paystack dashboard >
    Settings > Preferences) and doesn't enter OTPs.
  - A low balance stops the run with a clear message; those lines stay
    unpaid.
  - Books: paid out of 1030 Card and bank (`method: "paystack"` on
    `minions.payroll_run.paid` / `minions.expense_claim.paid`).
    Paystack's transfer fee (KES 20-60 per transfer) isn't booked yet:
    there's no bank-charges account.
  - Owner setup: Transfers enabled on the Paystack account (Kenya), the
    webhook URL set, OTP for transfers off, and a funded balance.

### Pesapal

- Adapter: `pesapal.py`. Config: `consumer_key`, `consumer_secret`.
- What it does in Friday:
  - **Till**: M-Pesa, Airtel and card checkout
    (`POST /pos/sales/pay-with-pesapal`), paid once the IPN lands *and*
    `GetTransactionStatus` confirms it;
  - **Invoices**: pay requests sent to the customer.
- Friday registers its own IPN URL (`RegisterIPN`), so the invoicing
  service needs `APP_PUBLIC_URL` and `/external/webhooks/pesapal`
  routed to it (see `INSTALL.md`). Online only: no offline-queue path.
- The IPN gets Pesapal's documented acknowledgement, the sale row is
  locked before recording (one payment however many IPNs), the till's
  status poll asks `GetTransactionStatus` itself so a lost IPN still
  settles, and the IPN id is stored per business (`pesapal_ipns`).

### Stripe

- Adapter: `stripe.py`. Config: `publishable_key` (for Stripe.js),
  `secret_key`, `webhook_secret`. `pay_with_card` refuses (400) without
  the publishable key. Webhook signatures older than 5 minutes are
  rejected; `payment_intent.succeeded` is recorded once per
  PaymentIntent (`client_ref = "stripe:<pi id>"`).
- **Not available to Kenyan merchants** (Stripe sends Kenya to
  Paystack); kept for businesses outside Kenya.
- What it does in Friday:
  - **Invoices**: card payment on an invoice (`pay_with_card`, Stripe.js
    in `web/src/apps/invoicing/PayWithCardPanel.tsx`), settled by
    `stripe_webhook` at `/external/webhooks/stripe`;
  - **Invoices**: Stripe invoices emailed to the customer (pay requests).

## Tell customers

### Resend

- Adapter: `resend.py`. Config: `api_key` (`re_...`) and `from_email`.
- **A From address on a domain verified in Resend is required to email
  customers.** Without one Friday sends from `onboarding@resend.dev`,
  which Resend only delivers to the Resend account owner; Resend's 403
  is logged as "verify your domain in Resend and set the From address".
- What it does in Friday:
  - **Invoices**: emails the invoice when it moves to "sent"
    (`_email_invoice`);
  - **Invoices**: reminders 1, 7 and 14 days after the due date
    (`statements.py`).
- Best effort: no Resend, or no customer email, means no email; it never
  fails the request. Separate from the kernel's own SMTP mail (login
  codes only).

### SMS (Africa's Talking)

The "SMS provider decision" for shopper notifications (2026-11-28):
Africa's Talking, bring-your-own account like Resend.

- Adapter: `friday_common/integrations/africastalking.py`
  (`AfricasTalkingProvider`, implementing `SmsProvider`), plus `e164()`
  (phone numbers to `+254...`, rejects non-numbers and Kenyan
  non-mobiles) and `fit_sms()` (one 160-character part).
- Request: `POST https://api.africastalking.com/version1/messaging`,
  form-encoded `username`, `to`, `message`, optional `from`, header
  `apiKey`, `Accept: application/json` (as AT's own SDKs send it).
  Username `sandbox` goes to `api.sandbox.africastalking.com`. Recipient
  status codes 100/101/102 are sent; anything else raises.
- Config: `username`, `api_key` (secret), `sender_id` (optional: an
  approved alphanumeric sender ID; empty uses AT's shared one),
  `daily_cap` (optional, default 200 texts per rolling day).
- Call sites (`apps/invoicing/app/sms.py`), each a no-op when SMS isn't
  connected:
  - online shop orders: the kernel sends `inventory.shop_order.updated`
    to `/internal/webhooks/shop-order-sms` as well as the shopper's email;
    placed, paid, ready (collect or on its way) and cancelled are texted
    to the phone the shopper gave;
  - invoices: `POST /invoices/{id}/sms` texts a sent invoice's balance
    and pay link (the pay request's page, else a new Paystack page) to a
    typed number or the customer's saved phone (customers have a phone
    now). The invoice's "sent" screen and its pay-request panel offer it;
  - till receipts: `POST /pos/sales/{number}/sms` from the till's Paid
    screen: shop, receipt number, total and KRA's check link once filed.
- Cost control: one text per event (`sms_messages`, unique `key` per
  business: order and state, invoice and number, sale and number), the
  daily cap, one part where it fits (links are never cut), and one retry
  on a 5xx only. A failed send frees its key so staff can try again; the
  shop webhook always answers 200, so the kernel never retries a text.
- Delivery reports (optional): paste the URL shown in Apps & integrations
  (`<kernel>/external/webhooks/africastalking?org=<business id>`) as the
  SMS delivery reports callback in AT's dashboard; it sets `status` on
  that business's message by AT's message id, nothing else.
- Texts are signed with the business's name and use its currency, from
  the kernel's `GET /internal/orgs/{id}/time-zone` (now also returns
  `name` and `currency`); an older kernel just leaves the name off.

### SMS (Talk Sasa)

A second SMS provider (Kenya, talksasa.com, 2026-11-28), bring-your-own
account. Everything in "SMS (Africa's Talking)" above (the three uses,
one text per event, the daily cap, one part, one 5xx retry) works the
same; only the adapter differs.

- Adapter: `friday_common/integrations/talksasa.py` (`TalkSasaProvider`,
  implementing `SmsProvider`; reuses `e164()` and `fit_sms()`).
- Request: `POST https://bulksms.talksasa.com/api/v3/sms/send`, header
  `Authorization: Bearer <api_token>`, JSON `recipient` (`2547...`, the
  E.164 number without its plus), `sender_id`, `type: "plain"`,
  `message`. Talk Sasa answers HTTP 200 even when it refuses
  (`{"status": "error", "message": ...}`), so only `status: "success"`
  counts as sent; the message id is `data.uid`.
- Sources: Talk Sasa's full API reference is behind its SMS dashboard
  login. Its public guide confirms Bearer auth, JSON and `sender_id`;
  the route was checked live (unknown v3 routes answer "could not be
  found", `/api/v3/sms/send` answers "Unauthenticated"); the body fields
  follow the platform's v3 API as used by the community
  `talksasa-sms-client`. Check them against the dashboard's docs page
  when the account is set up.
- Config: `api_token` (secret), `sender_id` (required by Talk Sasa: its
  free generic one or the business's registered one), `daily_cap`
  (optional, default 200).
- Which provider sends: if both are connected, Talk Sasa. To go back to
  Africa's Talking, disconnect Talk Sasa. One fixed rule, no setting.
- Delivery reports: none. Talk Sasa documents no callback publicly, so a
  Talk Sasa text keeps the status it got when sent. The dashboard shows
  delivery.
- Pricing (talksasa.com/bulk-sms, 2026-11): KES 0.35 per SMS up to a
  KES 10,000 top-up, 0.30 up to 30,000, 0.25 above. A registered sender
  ID costs a one-time KES 6,950 (Safaricom), 7,300 (Telkom) or 7,500
  (Airtel). No sandbox.

## Tell the team

### Guss

- Kernel package `kernel/internal/guss`, not a py-common adapter.
  Config: `url`, `token` (from Friday Host: Servers, Guss, Settings).
- What it does in Friday:
  - **Guss**: records sales, stock, expenses and debts from WhatsApp and
    Telegram into Friday (its sync loop, every 30 s);
  - **Approvals**: Telegram alerts for approvals, expense claims, tasks
    and meetings (`notify.go`);
  - **Till**: the owner approves void requests from chat.

### Slack

- Adapter: `slack.py`. Config: `webhook_url` (an Incoming Webhook URL).
- What it does in Friday:
  - **CRM**: a message when a deal is won or lost (`_notify_slack`).
- A new notification follows the same three lines: fetch the org's
  `slack` config, skip if unconfigured, `SlackProvider(config).notify(text)`
  inside a `try/except`.

## Schedule

### Google Calendar

- Adapter: `google_calendar.py`. Config: `client_id`, `client_secret`,
  `refresh_token` (from the OAuth consent, never pasted).
- What it does in Friday:
  - **People**: meetings go on attendees' calendars; editing or deleting
    the meeting updates or cancels the event (`_sync_meeting_to_calendar`).
- To connect: create an OAuth client in Google Cloud Console, enable the
  Calendar API, add
  `{KERNEL_PUBLIC_URL}/orgs/integrations/google_calendar/oauth/callback`
  as a redirect URI, paste the client id and secret, Save, then
  **Connect with Google** (`kernel/internal/integrations/google_oauth.go`).
- The access token is cached per process until a minute before it
  expires, so a calendar change costs one Google call.

## Money & web3

Friday never holds wallet keys. Custody (Turnkey), chain reads (Alchemy)
and fiat rails (Bridge) live inside Flow; Friday holds one partner API
key per business. That is why there are no Turnkey, Alchemy or Bridge
cards: a business bringing its own Turnkey key would make Friday a hot
wallet.

### Flow

- Adapter: `flow.py` (`FlowProvider`, a `WalletProvider`). Flow's
  **Business API** (`/api/v1/business`, `x-api-key` = the key the
  business claims in Flow Business). Not the Partner API
  (`/api/v1/partners`): that is for treasury Sender keys. Calls:
  `wallet-info`, `balance` (`walletBalance` = the wallet's real balance),
  `send`, `send/:id`, `payment-requests` (+ `/:id`, `/:id/cancel`),
  `prices` (USD; KES derived from CoinGecko's exchange rates).
- Config: `api_key` (`pk_live_...`), optional `base_url` (default
  `https://wallet-api.fridayhost.dev`).
- What it does in Friday:
  - **Treasury** (`apps/web3`): balances on every Flow network (Ethereum
    first); **Receive**: the address with a QR (`GET /wallets/receive`),
    or an exact amount (`POST /wallets/requests`: Flow tags the amount,
    e.g. 25.000417, and returns an EIP-681 link shown as a QR);
    **Send** (steps: to, amount, review, done) and **Pay many**
    (`POST /transactions/payouts/bulk`, up to 50 rows, each its own
    payout, one refusal never stops the rest); select payouts to check
    their status or export them as CSV; cash out to M-Pesa or a bank is
    shown as coming soon.
  - **Till** (`apps/invoicing/app/flow_pay.py`): the "USDC (Flow)"
    method. `POST /pos/sales/pay-with-flow` makes a pending sale, prices
    it in USDC at Flow's rate (rounded up to the cent), opens a payment
    request (reference `flow:{sale id}`, 15 minutes) and returns the QR.
    The till's status poll asks Flow; paid only when Flow says the exact
    amount arrived. Cancel checks Flow first, then cancels the request.
    The receipt stays in KES; `flow_amount`/`flow_rate` keep the coins.
  - **Invoices**: "USDC pay link" (`POST /invoices/{id}/flow-link`, KES or
    USD invoices) opens a 24 h Flow request through `pay_requests.py`
    (Flow is a pay-request provider like Paystack, Stripe and Pesapal:
    `FlowPayRequests`, last in the default order, so a business with a
    card/M-Pesa provider keeps it for emailed invoices). The link is the
    public web page `/pay/usdc?o=&i=` (QR, exact amount, Open in wallet),
    fed by `GET /external/webhooks/flow-pay`, which asks Flow at most every
    4 s, settles a paid request and renews an expired one. Scheduled
    checks settle it too; the payment books as `flow`.
  - **Books**: payment method `flow` books to 1050 "USDC wallet (Flow)"
    (accounting `MONEY_ACCOUNT`); eTIMS payment type 07 (other).
  - **People** (Minions): staff payouts in USDC.
- Payouts go out at once within the limits the owner sets in Flow
  Business (Automatic payouts); over them Flow refuses with its reason.
- Apps use Flow when `flow` is connected and fall back to the legacy
  `acyn_wallet` only when that is the one connected (`_provider`). Flow's
  refusals come back as its message, not a 500 (`FlowError`).
- `GET /api/web3/wallets/provider` says which wallet is in use; an older
  Web3 app answers 404, which is how the web knows to ask for Update.

### Acyn Wallet (legacy, being replaced by Flow)

- Adapter: `acyn_wallet.py`, untouched. Config: `api_key`, optional
  `base_url`.
- Shown on Apps & integrations only to a business that already has it
  connected. Used only while Flow isn't connected.

### CoinGecko

- Adapter: `coingecko.py`. Config, all optional: `watchlist` (coin ids,
  edited on the Market page), `api_key`, `plan` (`demo`, the default, or
  `pro`). Demo keys use `api.coingecko.com` with `x-cg-demo-api-key`;
  Pro keys `pro-api.coingecko.com` with `x-cg-pro-api-key`.
- What it does in Friday:
  - **Market** (`apps/web3`): prices for the watchlist and trending coins
    (`/market/prices`, `/market/trending`).
- One in-process cache for every business on the server, 5 minutes per
  (coins, currency) and for trending: a Market view costs about 0 calls.
  On a 429 or 5xx the last good prices are served (each coin carries
  `last_updated_at`, and the page shows "prices from HH:MM"); with
  nothing cached it is a 503, not a 500. Prices are in USD.

## Tax

### DigiTax

- Client: `friday_common/etims/digitax.py` (`DigitaxClient`), next to the
  OSCU client, which stays. DigiTax (Namiri Technology) is a KRA-approved
  eTIMS integrator: it runs the control unit and files with KRA. API
  `https://api.digitax.tech/ke/v2`, header `X-API-Key`, one key per
  business (the key decides the business; TEST and LIVE keys use the
  same address).
- Not stored as an integration key: the card opens the eTIMS settings
  (kernel `core.org_etims`, `PUT /orgs/etims`): mode **DigiTax**, the API
  key and webhook secret (write-only, sealed at rest with
  `FRIDAY_SECRETS_KEY` like integration credentials, the CMC key too;
  opened only for `/internal/etims/{org}`), the DigiTax business id (asked
  from `GET /etims-info` when the key is saved: a key DigiTax refuses, or
  one for another KRA PIN than Tax settings, is not saved), and who
  manages it (`managed_by`).
- Three ways in, one pipeline:
  - **The business pastes its own key** (`managed_by = business`).
  - **Friday Host sets it up** (`managed_by = platform`): staff run
    `kernel etims-digitax <org id> <staff name>` with the key and webhook
    secret on stdin (one per line, never on the command line);
    `... <staff name> off` hands it back. The business sees "Managed by
    Friday Host" and can't change it. Every change, by an owner or by
    staff, is in `core.org_etims_log` (who, when, what; never a key).
  - `managed_by = partner` is reserved for onboarding through a DigiTax
    partner account. DigiTax has no API to create a business or a key
    yet, so nothing writes it and there is no screen for it.
- What it does in Friday:
  - **Till**: each paid sale filed with KRA; the receipt's QR checks it
    (DigiTax's offline link `https://receipt.dg.tax/r/<business>/<number>`
    until KRA confirms it, then KRA's own page);
  - **Invoices**: each invoice filed when it's sent;
  - **Returns**: credit notes (`/credit-notes-with-barcode`) against
    DigiTax's id of the original sale, once that sale is filed;
  - **eTIMS filing**: Pending, Failed and Filed, with Retry.
- How it sends (`apps/invoicing/app/etims_digitax.py`): never inside a
  request. A background loop every 30 s takes the businesses the kernel
  lists (`GET /internal/etims-digitax`) and sends their due documents
  oldest first (`POST /sales-with-items`, items inline, the barcode is
  the Friday product id). `trader_invoice_number` is Friday's own number:
  a resend after a lost answer gets 409 and is found through `GET
  /sales`, never filed twice. DigiTax down: again after 1 min, 5 min,
  30 min, 2 h, then every 6 h. A document is **Filed** only when DigiTax
  says COMPLETED; until then it is pending.
- Callback: `POST /external/webhooks/digitax/<org id>` (Friday sends it
  as `callback_url` with each sale when it has a public https address).
  Signed per Standard Webhooks with the business's webhook secret,
  checked on the raw body (5 minutes' leeway), then confirmed with `GET
  /sales/{id}`: the body is never trusted. A document still pending
  after 10 minutes is asked about anyway.
- Only with `ETIMS_AUTOMATION=1` on the server. See `docs/ETIMS.md` for
  the owner's steps.

## Adding a provider

1. Use (or add) an interface in `base.py`, and add `<provider>.py` with
   real calls and tests. No stubs: if it can't do a job yet, it isn't
   added.
2. Export it from `integrations/__init__.py`.
3. Add a `ProviderDescriptor` to `PROVIDERS` in
   `web/src/shell/integrations.tsx`: group, blurb, `powers` (every app
   and operation it does), fields, and `needsApi` if older apps can't
   use it.
4. Add its section here, with "What it does in Friday".
