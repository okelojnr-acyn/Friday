# KRA eTIMS in Friday

eTIMS is KRA's electronic tax invoice system. Every sale a business
makes is meant to be reported there. When a buyer is a business, the
eTIMS invoice carries the buyer's KRA PIN.

Source for everything below: KRA's *OSCU Specification Document v2.0*
(kra.go.ke) and DigiTax's API (ke.docs.digitax.tech). The code is in
`packages/py-common/friday_common/etims/`.

Three ways a business files (Business settings > eTIMS):

- **By hand** (the default): the eTIMS filing list below.
- **DigiTax** (automatic): a KRA-approved integrator files for Friday.
  The business needs no device, CMC key or KRA integrator approval.
- **OSCU / VSCU** (automatic, straight to KRA): needs Friday's own KRA
  integrator approval and a device per business. Kept as the way out.

## What happens when a business buys

1. At the till, the cashier taps **Business customer? Add KRA PIN** on
   the payment screen. The cashier types the PIN (A or P, nine digits, a
   letter) and the business name. The format is checked on the spot.
   With automation on, KRA confirms whose PIN it is (`/selectCustomer`).
2. The receipt prints the buyer's PIN, and the sale is stored with it.
3. The sale must then reach eTIMS as an invoice naming that PIN:
   - **Today (by hand):** Friday → *eTIMS filing* lists the sales that
     need filing. Each one is laid out the way the eTIMS portal asks:
     items, quantity and unit, tax type A–E, VAT. Someone enters it in
     the eTIMS portal or app, then types the invoice number eTIMS gives
     back into Friday. The sale then shows as *Filed*.
   - **Later (automated):** Friday sends the sale to KRA
     (`/saveTrnsSalesOsdc`). KRA answers with the receipt numbers, the
     internal data and a signature. Friday stores them and links the
     receipt to KRA's checker.
4. Once the invoice is in eTIMS:
   - it appears in the buyer's iTax records, so the buyer can claim the
     input VAT and deduct the expense. Expenses without an eTIMS invoice
     are disallowed;
   - the seller's VAT return is pre-filled from eTIMS.
   *eTIMS filing → Download VAT sales (CSV)* gives the business its own
   copy, in the columns of the VAT3 sales schedule, to check against.
5. A return at the till becomes a credit note. In eTIMS it refers to the
   original invoice (`rcptTyCd` R, `orgInvcNo`), so the original sale is
   filed first.

A customer who comes back later for an invoice with their PIN can have
it added in *eTIMS filing*, as long as the sale isn't filed yet. Once a
sale is filed, changing the buyer means a credit note and a new
invoice.

## Tax types

Each product has a tax type (Inventory → product → *Tax type*). A
product without one uses the business default (Business settings →
Tax).

| Code | Meaning     | Rate |
|------|-------------|------|
| A    | Exempt      | 0%   |
| B    | Standard    | 16%  |
| C    | Zero-rated  | 0%   |
| D    | Non-VAT     | 0%   |
| E    | Reduced     | 8%   |

A business that isn't VAT-registered sells everything as D and charges
no VAT.

## DigiTax

How it works is in `INTEGRATIONS.md#digitax`. In short: sales, invoices
and credit notes go out in the background, never at the till; a sale
shows **Waiting for eTIMS** until KRA confirms it, then **Filed** with
KRA's receipt number, signature and check QR; a refused one shows
**Failed** with KRA's reason and a **Retry** button. A credit note goes
only after its sale is filed.

The receipt's QR works from the first print the till gets back from
Friday (*Print again*, and every reprint): DigiTax's offline page shows
the status, then KRA's own check page.

### Owner steps

1. Sign up at digitax.tech. Create a **TEST** business with the
   business's KRA PIN.
2. In the DigiTax Dashboard, *Integrations*: **Add API key** (shown
   once) and generate the **webhook secret** (`whsec_...`). Without the
   secret DigiTax doesn't sign callbacks, and Friday ignores them and
   asks DigiTax itself instead.
3. In Friday: Business settings > eTIMS (or Apps & integrations > Tax >
   DigiTax). Choose **DigiTax**, paste the key and the secret, save.
   Friday asks DigiTax which business the key is for and shows its id;
   a key for another KRA PIN than Tax settings is refused.
4. The callback URL is set by Friday with each sale:
   `<this Friday's address>/external/webhooks/digitax/<business id in
   Friday>`. Nothing to paste. A Friday without a public https address
   (some own servers) works on polling alone.
5. Tick **Send sales to KRA automatically** (needs `ETIMS_AUTOMATION=1`
   on the server). Run the production checks below against the TEST
   business.
6. For **LIVE**: agree terms with DigiTax (Namiri Technology), create
   the LIVE business, make its key and secret, and paste them in place
   of the TEST ones.

Or ask Friday Host to do steps 1-6: staff run `kernel etims-digitax`
with the key and secret, and the settings show *Managed by Friday Host*.

## Automated sending to KRA directly (OSCU): built, switched off

- **Shared library** (`friday_common/etims`):
  - the OSCU client: `selectInitOsdcInfo`, `selectCustomer`,
    `selectCodeList`, `saveItem`, `saveTrnsSalesOsdc`;
  - the PIN, branch and CMC key go in the headers;
  - result codes are handled (`000` ok, `001` no result, others raise);
  - payload builders, tested against the specification's own sample.
- **Invoicing:**
  - `POST /etims/send` sends unfiled sales oldest first, credit notes
    after their sale;
  - one `invcNo` sequence per organisation;
  - a refused sale is kept as *KRA refused* with KRA's message and
    retried on the next run.
- **Inventory:** `POST /products/{id}/etims/register` registers a product
  (`/saveItem`). The item code follows the specification:
  `KE` + product type + packaging + unit + 7-digit sequence.
- **Kernel:** `GET /internal/etims/{org}` hands the config, CMC and
  DigiTax keys included, to Friday's apps only. The keys are sealed at
  rest with `FRIDAY_SECRETS_KEY` (plain rows are sealed 10 minutes after
  start, like integration keys) and resealed on `move-out`/`move-in`.

Everything automated is refused unless the server sets
`ETIMS_AUTOMATION=1`.

### Production checks before turning it on

1. DigiTax: a TEST business and key (owner steps above). OSCU/VSCU:
   KRA approves the application; run device initialisation on the
   **sandbox** and store the CMC key in Business settings → eTIMS.
2. On the sandbox:
   - register a few real products, then send a cash sale, an M-Pesa
     sale, a sale with a buyer PIN, a discounted line, a mixed A/B/E
     sale and a return;
   - compare each reply and the portal's view with Friday's;
   - DigiTax: confirm a resend of the same number answers 409, and that
     `sales-with-items` takes items Friday never registered.
3. Confirm the receipt QR/check link format
   (`friday_common/etims/codes.py`, `RECEIPT_CHECK`) against a sandbox
   receipt.
4. Decide when sending runs:
   - after each sale, plus a sweep every few minutes for failed ones;
   - a scheduler that calls `send_unfiled` per org.
5. Item classification codes: pull KRA's list (`/selectItemClsList`)
   so products pick a valid code rather than typing one.
6. Set `ETIMS_AUTOMATION=1` on one customer's own server first.
7. Optional: GavaConnect's PIN checker (developer.go.ke) for PIN lookup
   without an eTIMS device.
