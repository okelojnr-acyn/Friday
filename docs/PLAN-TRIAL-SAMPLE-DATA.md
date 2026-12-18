# Plan: sample data inside the 14-day trial (replaces the public demo)

Owner, 2026-12-17: no public demo; the 14-day trial is the way to try Friday,
and it has to work properly, without the last demo's problems.

## Why the last demo failed, and what this plan does differently

| Last demo (removed 2026-12-02) | This plan |
|---|---|
| A second Friday stack on the box, its own containers and database | No new stack: sample data lives in the trial business on the shared Friday |
| Crash-looped, and nobody noticed until it was down | Nothing new runs: a one-off seed through Friday's own API, like a real shop typing it in |
| Nightly reset by a cron job (another moving part) | No reset: the business owns its data; "Remove sample data" when they're done |
| Demo mode switched off integrations, invites and the shop for the whole instance | No demo mode: the trial is a real Friday with every feature |
| Anyone could sign in, so it was a public target | Only the signed-up trial owner sees it (their own org, RLS as for every business) |

## What the owner of a trial sees

1. Setup ends on an empty Friday. A card on Home: **"See Friday with sample
   data"**, with a short line saying it adds a few products, customers,
   sales and a month of books, all marked as samples, and that they can be
   removed in one click.
2. Clicking it fills the business in about 10 seconds, in their trade:
   - shop and supermarket: products, stock, sales;
   - restaurant: menu and tables;
   - landlord: units and tenants.
   A banner stays on every screen while samples exist: "Sample data is on.
   Remove it". It disappears when they're removed.
3. **"Remove sample data"** deletes exactly the rows the seed made. Their own
   records stay untouched.
4. The card is offered only while the business has no real sales. Samples
   are never mixed into books a business already uses.

## How (Friday, the kernel and apps)

- `POST /orgs/sample-data` (owner only): runs the seed through the same API
  calls `deploy/demo/seed.py` makes, using the caller's session. Each created
  row's id goes into `core.sample_rows (org_id, app, table_name, row_id)`.
  It refuses with 409 when the org already has sales or samples.
- `DELETE /orgs/sample-data`: each app deletes its listed rows in
  dependency order (sales and journal entries before products and
  customers), inside one transaction per app, then clears the list.
  Reports recompute from what's left.
- Money stays safe: sample sales are recorded as cash (never M-Pesa, cards
  or eTIMS). eTIMS, SMS, email and the online shop skip any row in
  `sample_rows`, so a sample can't reach KRA, a phone or a customer.
- Tests: seed, then remove, on a fresh org, leaves every app's tables as
  they were (row counts per table); seeding twice refuses; seeding a
  business that already has a real sale refuses; a sample sale is never
  filed with eTIMS or texted.

## How (Friday Host)

- Nothing new to run. The trial already exists (14 days, `cloudTrialDays`,
  one per verified phone).
- Trial emails (FCL #253) mention the sample data once: "Not sure where to
  start? Fill it with sample data from Home."

## Done when

- [ ] A fresh trial sign-up in Chrome (390 and 1280 px) fills the business
      with sample data for its trade, sees the banner, uses the till,
      invoices and reports, then removes the samples. Every table is back
      to its counts from before the seed.
- [ ] A sample sale never reaches eTIMS, SMS or email (test plus a live
      check that the logs stay quiet).
- [ ] Growth gets screenshots from a trial business, not from a real one.
- [ ] `deploy/demo/` is archived (README line), since the public demo is
      retired.

## Order

1. Friday PR: `core.sample_rows`, seed and remove for shops (the old seed's
   data), and the guards on eTIMS, SMS and email. This needs the owner's
   Update.
   **Built 2026-12-18** (kernel `internal/sampledata`): rows are found generically
   (every app table with an org_id, before the seed and after its events are
   delivered), so no app needed a delete endpoint. Guards: refuses while eTIMS
   is on or any invoice exists; sample invoices get `etims_status = 'sample'`,
   which no eTIMS path files; sales are cash and customers have no email or phone.
2. Friday PR: restaurant and landlord seeds. **Built 2026-12-18, same PR (#277):** the seed follows
   `core.orgs.trade`: restaurant/bar/hotel/guesthouse get 6 tables and 9 listed
   dishes; rentals/property get a building, 2 let units (rent follows) and 2
   listed vacant ones; everyone else the shop. A sample rent template never
   bills again (invoicing leases), so nothing untracked is made later.
3. Friday web PR: the Home card and the banner. It hides when the API
   answers 404, so it works on an older kernel.
4. FCL PR: the trial email line.
