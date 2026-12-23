# Friday and KRA eTIMS (OSCU): technology architecture

Document for KRA's eTIMS third-party vendor certification: "Technology
Architecture documentation of how integration between the Trader Invoicing
System (TIS) and eTIMS will take place."

| | |
|---|---|
| Trader Invoicing System | **Friday** (business suite with point of sale, invoicing, inventory, accounting) |
| Vendor | Friday Cloud Labs |
| eTIMS type | OSCU (Online Sales Control Unit), KRA OSCU Specification v2.0 |
| Document version | 1.0, 23 December 2026 |
| Source code | `packages/py-common/friday_common/etims/` (the OSCU library) and `apps/invoicing`, `apps/inventory` |

Placeholders the vendor fills before submission are marked **[vendor]**. What is built today and what is
completed before certification is listed in section 14; the rest of the document describes the system as it
will run for certification.

---

## 1. Purpose and scope

Friday issues sales receipts and invoices for small and medium businesses in
Kenya (shops, minimarts, pharmacies, restaurants, service businesses). Each
business is a taxpayer with its own KRA PIN and one or more branches.

This document describes how Friday, acting as the TIS, transmits every
invoice, credit note, purchase, item and stock movement of a taxpayer to KRA
through OSCU, how it handles keys, failures and duplicates, and how a
taxpayer is moved from the sandbox to production.

Out of scope: VSCU (Friday can point the same client at a VSCU address, see
section 11) and the eTIMS Client/Online options.

## 2. The system

Friday is a multi-tenant web application. Every row belongs to one business,
and PostgreSQL row-level security keeps each business's data apart; a
business on its own server has its own database.

| Component | Technology | Role in eTIMS |
|---|---|---|
| Web and point of sale | React in the browser; a Rust engine (WebAssembly) prices the cart and keeps an offline sale queue | Rings up sales, captures the buyer's KRA PIN, prints the receipt with KRA's data and QR code |
| Kernel | Go service | Users, roles, settings; holds each taxpayer's eTIMS configuration and sealed keys; hands them only to Friday's own apps |
| Invoicing app | Python (FastAPI) | Owns invoices, receipts and credit notes; **the only component that files sales with KRA** |
| Inventory app | Python (FastAPI) | Owns products, purchases and stock; registers items and sends stock movements |
| OSCU library | Python, shared by the apps | One client for every OSCU v2.0 call and the request builders (section 5) |
| Database | PostgreSQL 16 | Invoices with their eTIMS status, KRA's answers, attempt counts |

Where it runs:
- **Friday Cloud:** Friday Cloud Labs' managed servers (Linux containers,
  TLS-only edge, nightly encrypted off-site backups), shared by many small
  businesses, isolated by row-level security.
- **Own server:** the same software on a server dedicated to one business
  (larger businesses, several branches).

Both call the same KRA addresses over the internet; there is no device at the
counter that holds keys.

## 3. Integration overview

```
  Counter (browser)          Friday (server side)                          KRA
 +------------------+     +-------------------------------------+     +----------------+
 | Point of sale    |     |  Invoicing app                      |     |                |
 | - cart, payment  | --> |  - saves the sale (status: unfiled) |     |  eTIMS OSCU    |
 | - buyer KRA PIN  |     |  - sender: claims, numbers, sends   | --> |  API server    |
 | - offline queue  |     |  - stores KRA's answer              | <-- |  (HTTPS, JSON) |
 +------------------+     |                                     |     |                |
          ^               |  Inventory app                      | --> |                |
          |  receipt      |  - items, purchases, stock          |     |                |
          +---------------|                                     |     +----------------+
                          |  Kernel: eTIMS config + sealed      |
                          |  CMC key per taxpayer/branch        |
                          +-------------------------------------+
```

- Sales never wait on KRA at the counter. The sale is saved first; filing
  happens in the background within seconds (section 6). A refusal or an
  outage never stops trading.
- One OSCU configuration per taxpayer branch: KRA PIN (`tin`), branch ID
  (`bhfId`), device serial (`dvcSrlNo`) and the communication key (`cmcKey`).
- Every request is an HTTPS `POST` with JSON. `tin`, `bhfId` and `cmcKey` go
  in the headers, and `tin` and `bhfId` are repeated in the body, as the
  specification requires.

Server addresses (specification section 1.2):

| Environment | Address |
|---|---|
| Sandbox | `https://etims-api-sbx.kra.go.ke/etims-api/` |
| Production | `https://etims-api.kra.go.ke/etims-api/` |

## 4. Device initialisation and key handling

1. KRA approves the taxpayer's OSCU service request and issues the device
   serial number.
2. A Friday administrator enters the KRA PIN, branch ID and device serial in
   Business settings > eTIMS, environment **sandbox** first.
3. Friday calls `/selectInitOsdcInfo` with `dvcSrlNo`. KRA returns the
   communication key and the taxpayer's details.
4. Friday checks that the PIN in KRA's answer is the business's own PIN, then
   stores the communication key. (Business settings > eTIMS > Initialise
   with KRA.)

Key protection:
- The communication key is **sealed at rest** with authenticated encryption
  under a server secret that is not stored in the database. It is unsealed
  only in memory when a request is made.
- Only Friday's own apps can read it, through an internal kernel endpoint
  authenticated with a service token (constant-time compared). No user screen
  and no API response ever shows the key.
- The key is resealed when a business moves between Friday Cloud and its own
  server.
- A taxpayer can only use its own configuration: every request is scoped to
  the business's database, enforced again by row-level security.

## 5. OSCU functions used

Friday's OSCU library implements every function in the OSCU Specification
v2.0. Each request builder is tested against the JSON sample in the
specification. The "when" column is the design; section 14 says which
triggers are live today.

| Function | When Friday calls it | Friday module |
|---|---|---|
| `/selectInitOsdcInfo` | Device initialisation (section 4) | settings |
| `/selectCodeList` | After initialisation, then daily: tax types, units, payment and other codes | settings |
| `/selectItemClsList` | After initialisation, then daily: item classification codes for products | Inventory |
| `/selectBhfList` | After initialisation: the taxpayer's branches as KRA knows them | settings |
| `/selectNoticeList` | Daily: KRA notices, shown to the business owner | Today / notices |
| `/selectCustomer` | At the counter, when a buyer gives a KRA PIN, to confirm the name | point of sale |
| `/saveBhfCustomer` | When a regular business customer is saved with a PIN | CRM / invoicing |
| `/saveBhfUser` | When a staff member who issues receipts is added (random password, never the person's Friday password) | People |
| `/saveBhfInsurance` | Pharmacies and clinics: insurers the branch bills | Invoicing |
| `/saveItem` | When a product is created or changed | Inventory |
| `/selectItemList` | Reconciliation: items registered with KRA vs. Friday's products | Inventory |
| `/selectImportItemList` | Daily: imported goods declared at customs | Inventory |
| `/updateImportItem` | When the business matches an import to a product and approves or cancels it | Inventory |
| `/saveTrnsSalesOsdc` | Every sale and every credit note (section 6) | Invoicing |
| `/selectTrnsPurchaseSalesList` | Daily: sales suppliers filed to this PIN, shown as purchases to confirm | Inventory |
| `/insertTrnsPurchase` | When a purchase (goods received) or a supplier credit note is confirmed | Inventory |
| `/insertStockIO` | Every stock movement: purchase in, sale out, return, adjustment, discard, transfer | Inventory |
| `/saveStockMaster` | After each stock movement: quantity left of each item | Inventory |
| `/selectStockMoveList` | Daily: stock sent to this branch by another branch | Inventory |

Result codes (specification 4.18): `000` is success; `001` "no search result"
is treated as an empty list for list functions; every other code is a refusal
and is stored with KRA's message (section 7).

## 6. A sale, step by step

```
Cashier            Point of sale         Invoicing app                 KRA OSCU
   |  ring up, pay      |                       |                          |
   |------------------->| save sale             |                          |
   |                    |---------------------->| status = unfiled         |
   |  receipt (pending) |<----------------------|                          |
   |                    |                       | sender (every 30 s):     |
   |                    |                       | claim the sale,          |
   |                    |                       | next invcNo for branch   |
   |                    |                       |---- /saveTrnsSalesOsdc ->|
   |                    |                       |<- rcptNo, intrlData,     |
   |                    |                       |   rcptSign, sdcDateTime -|
   |                    |                       | status = filed, store    |
   |  reprint: KRA data |<----------------------| answer                   |
   |  and QR code       |                       |                          |
```

1. **Capture.** The sale is saved with its lines, each line's tax type
   (A to E), quantity and unit, price, discount and VAT, the payment method,
   and the buyer's PIN and name when given. The PIN format is checked at the
   counter (A or P, nine digits, a letter).
2. **Offline.** If the counter is offline, the sale is kept in the browser's
   queue and saved when the connection returns. It then follows the same path.
3. **Claim.** A background sender picks unfiled sales oldest first. It claims
   each sale with a conditional database update before sending, so two
   senders can never file the same sale twice.
4. **Number.** Each branch has one `invcNo` sequence, assigned at claim time
   and stored with the sale. A sale keeps its number on every retry, so a
   retry can never create a second invoice.
5. **Send.** `/saveTrnsSalesOsdc` with the amounts per tax type (taxable
   amount, rate and VAT for A to E), totals, the buyer's PIN, payment type,
   confirmation, sale and stock-release dates in East Africa Time, and the
   receipt section.
6. **Store.** From KRA's answer Friday stores the receipt number (`curRcptNo`
   and `totRcptNo`), internal data (`intrlData`), receipt signature
   (`rcptSign`) and KRA's date-time (`sdcDateTime`), with the filing time.
7. **Receipt.** Every reprint carries KRA's receipt number, internal data,
   signature, date-time and a QR code linking to KRA's receipt check page.
8. **Stock.** The sale's goods go out with `/insertStockIO` (type 11, sale),
   then `/saveStockMaster` with the quantity left (section 8).

**Credit notes.** A return at the counter is a credit note (`rcptTyCd` R,
reason code from 4.17) that refers to the original sale's `invcNo`
(`orgInvcNo`). Friday sends a credit note only after the original sale is
filed. A filed sale is never edited: a change is a credit note plus a new sale.

## 7. Failures, retries and duplicates

| Situation | What Friday does |
|---|---|
| KRA unreachable, timeout, or HTTP error | The sale stays unfiled, attempts are counted, and it is retried with increasing delay. Trading continues. |
| KRA refuses (code other than 000/001) | Status "KRA refused" with KRA's code and message shown on the invoice and in the eTIMS filing list. Retried after correction; the owner is told. |
| KRA reports a duplicate (994) | If the previous try with that number got no answer, KRA most likely took it: the sale is not sent again, and a person checks the eTIMS portal and records KRA's receipt number. Otherwise the number clashes with one KRA holds from elsewhere: the sale never reached KRA, so it takes the next number and goes again (up to 20 times, then support is asked). |
| A credit note whose sale isn't filed | Held until the sale is filed. |
| The communication key is rejected | Sending stops for that branch and the owner is told to re-initialise; no sale is lost. |

Nothing is ever deleted to recover from a failure; every attempt and KRA's
answer are kept on the invoice.

## 8. Items, purchases, stock and imports

- **Items.** Every product is registered with `/saveItem` before its first
  sale. The item code follows specification 4.19: country (`KE`), product
  type, packaging unit, quantity unit and a seven-digit sequence, for example
  `KE2NTU0000012`. The classification code comes from KRA's list
  (`/selectItemClsList`), chosen from a list, never typed in.
- **Purchases.** Goods received from a supplier are sent with
  `/insertTrnsPurchase`: supplier PIN, branch, name and the supplier's eTIMS
  invoice number, amounts per tax type, and the warehousing date. A supplier's
  credit note is sent with `rcptTyCd` R and `orgInvcNo`. Sales that suppliers
  filed to the business's PIN (`/selectTrnsPurchaseSalesList`) are shown as
  purchases to confirm.
- **Stock.** Every movement goes to `/insertStockIO` with its type
  (specification 4.15): 01 import, 02 purchase, 03 return in, 04 transfer in,
  05 processing in, 06 adjustment in, 11 sale, 12 return out, 13 transfer out,
  14 processing out, 15 discarded, 16 adjustment out. Each movement has its own
  `sarNo` sequence per branch, and a reversal refers to the original
  (`orgSarNo`). The quantity left follows with `/saveStockMaster`.
- **Imports.** Items declared at customs (`/selectImportItemList`) are matched
  to Friday products and approved or cancelled with `/updateImportItem`.

Line amounts are computed once, by the same code, for sales, purchases and
stock movements, so a sale and its stock-out always agree.

## 9. Data held and retention

Per invoice, Friday keeps: the eTIMS status (unfiled, pending, filed,
refused), the `invcNo`, KRA's receipt number, internal data, signature,
date-time, the filing time and who filed it, the number of attempts, the next
attempt time and the last error.

Retention: invoices and KRA's answers are kept while the business uses Friday,
and the business must keep its records for at least five years under the Tax
Procedures Act. A business that leaves Friday exports them first; data under
legal hold is never deleted.

Personal data (buyer names and PINs, staff) is handled under the Kenya Data
Protection Act 2019: used only to file with KRA and serve the business.

## 10. Security

- **Transport:** HTTPS only, to KRA and between the browser and Friday.
- **Authentication:** staff sign in to Friday with passkeys or one-time email
  codes. Roles decide who may sell, issue credit notes, change eTIMS settings
  or re-initialise a device. Service-to-service calls use service tokens.
- **Isolation:** one database per business on Friday Cloud plus row-level
  security; one business can never see or send another's data or keys.
- **Keys:** see section 4. Server secrets live in the server's environment,
  never in the code or the database.
- **Audit:** each filing records when and by whom it was filed; changes to
  eTIMS settings are restricted to owners and admins.
- **Backups:** nightly encrypted, off-site, with point-in-time recovery for
  seven days; a restore is tested.
- **Changes:** every code change passes automated tests (including the
  specification samples) before release; a business's server
  is updated only when its owner approves the update.

## 11. Environments, testing and go-live

- Each branch's configuration carries its environment: **sandbox** or
  **production**. A new taxpayer always starts in the sandbox.
- Automated filing is switched off unless the server explicitly enables it, so
  a misconfigured install can never file by accident.
- Test cases run on the sandbox before production: registration of items;
  cash, M-Pesa and card sales; a sale with a buyer PIN; a discounted line; a
  sale mixing tax types A, B and E; a credit note; a purchase and a supplier
  credit note; every stock movement type; an import match; and every list
  function.
- The same client works with a VSCU: the branch is given its VSCU's local
  address instead of KRA's, and every call is the same.

## 12. Monitoring and support

- Each business sees, per invoice, whether it is filed, waiting or refused,
  with KRA's message, and can retry a refused one after fixing it.
- Friday Cloud Labs monitors automatic sending: after each pass Invoicing
  records, per business, the sales not with KRA an hour after they were made,
  the refused ones and those waiting for a person. The totals (counts only)
  reach the support monitor, which alerts when a sale has waited over two
  hours or when one needs a person.
- Support: **[vendor: support email, phone and hours]**.

## 13. Change control and re-certification

The OSCU library is versioned with Friday. A change that alters what is sent
to KRA is tested against the specification samples and the sandbox before
release, and KRA is informed where its certification rules require it.

## 14. Build status (23 December 2026)

Built and tested:
- The OSCU library: every v2.0 function, request builders checked against the
  specification's samples, result-code handling, sandbox and production
  addresses, VSCU address support.
- Sales and credit notes: a scheduled background sender (every 30 seconds,
  for businesses with automatic sending on and a device key) with claim,
  per-business `invcNo` sequence, attempts and a growing retry delay (1 min,
  5 min, 30 min, 2 h, then every 6 h), duplicate (994) handling as in
  section 7, credit notes held until their sale is filed, KRA's answer stored
  and printed with the QR code.
- Device initialisation from Business settings (section 4): KRA's answer
  checked against the business's PIN and branch, the CMC key sealed.
- KRA's code lists, item classes and branches, refreshed daily from the first
  pass after initialisation, and KRA's notices (shown on the eTIMS filing page);
  products pick their item class from KRA's list.
- Item registration (`/saveItem`) from Inventory; buyer PIN capture and check
  at the counter; the offline sale queue; sealed key storage and service-token
  access in the kernel; the switch that keeps automated filing off by default.

Completed before certification:
- Wiring purchases, stock movements, imports, branch customers, users and
  insurers into the Inventory, CRM and People screens.
- The full sandbox test run (section 11), with its results attached to the
  application.

---

**[vendor]** Company details, directors, the three technical staff and their
roles, and the support contact are given in the Bio Data Form.
