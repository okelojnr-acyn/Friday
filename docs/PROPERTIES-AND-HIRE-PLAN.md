# Properties (landlords and agents) and Fleets hire (plan, 2026-11-29)

From the owner's ask during phase 2b (website templates). Both feed
Friday Host's `realty` and `voyage` templates
(`friday-cloud-labs/docs/WEBSITE-TEMPLATES.md`). The users are small
landlords, letting agents and beach hire kiosks who have never used an
ERP, so every screen uses their words and there's nothing to set up
first.

## 1. Properties: a new app, `apps/properties`

**Why a new app and not existing ones:** a house as an Inventory
"product" has stock semantics, and a tenancy as a CRM "deal" ends when
it's won. Either way the owner would have to translate every day. One
small app in landlord words is the smaller learning curve. Money,
people and messages still go through the existing apps.

**Three screens, nothing else:**
1. **Units**: grouped by building. Each unit shows Vacant, Let or On
   notice, the rent, and who lives there. Tap a unit to open a drawer
   with its details, photos, 360 photo, lease and history. Buttons: "Add
   building", "Add unit", "Let this unit".
2. **Rent**: who's paid this month and who owes, with the amount and
   days late. Buttons: "Send reminder" (SMS/email through Invoicing) and
   "Record payment" (cash or bank).
3. **Requests**: viewings and repairs from the website, a call or a
   tenant. Statuses: new, booked, done.

**How it uses what's there:**
- **"Let this unit"** asks for the tenant (name, phone, email), the
  start date, rent, deposit and due day. That's all.
  - The tenant is created or found as a CRM contact.
  - A monthly recurring invoice is made in Invoicing
    (`recurring_interval = "monthly"`, which already exists), so every
    bill, pay link (Paystack/M-Pesa) and receipt comes from Invoicing.
    "Owes" means that lease's unpaid invoices.
  - A deposit invoice is sent once.
- **Website:** vacant units marked "Show on website" are served to the
  site by the kernel (`GET /public/listings` for shop keys: title,
  rent, bedrooms, bathrooms, area, photos, 360 photo, tags). Friday
  Host's `realty` template shows them as listings by itself. Once a unit
  is let, it drops off the site.
- **Viewing requests** from the site land in Requests, with a CRM deal
  so the agent's pipeline still works.
- **Agents:** the same app. A unit can name its landlord (a CRM
  contact). Rent > Statements (2026-11-29): per landlord per month,
  rent collected, the agent's commission (% per unit), done repairs'
  costs and what's owed; emailed, and "Mark paid to landlord" books
  the money out in Accounting.

**Not in v1 (pushed back):**
- Short stays, because a nightly calendar is a booking engine. Those
  businesses use `voyage` booking requests for now.
- E-signing.
- Valuation requests: a form on the site instead.
- Landlord tax profiles.
- Service charge splitting.

**Data:** `properties` (name, area), `units` (property, label, kind
rent|sale, bedrooms, bathrooms, size_m2, rent_cents, deposit_cents,
status, listed, media refs), `leases` (unit, crm_contact_id, start, end,
rent_cents, due_day, invoice template id, ended_at), `requests` (unit,
kind viewing|repair, contact, when, note, status). Migrations follow the
other apps (RLS, `friday_app` role in CI).

## 2. Fleets: types, hours, and Hire out / Returned

**The owner's idea, adjusted:** jetskis and bikes go in Fleets (yes).
Packages go in Inventory as **service** items (yes, for selling at the
till, the shop and invoices). But time slots aren't stock, so
availability lives with the machine in Fleets, not in Inventory.

**Changes:**
- `Vehicle.kind`: car, van, truck, motorbike, bicycle, jetski, boat or
  other. For jetskis and boats, `odometer` is shown as **engine hours**.
  It's the same column, with the label set by kind, so servicing by
  hours just works.
- **Hire**: vehicle, customer (name, phone; CRM contact optional), the
  package (an Inventory service item), out at, due back at, returned
  at, deposit, a "safety terms accepted" tick, status out, returned or
  cancelled, and a sale/invoice reference.
- **Hire out** on a machine checks that it isn't out, booked or in
  repair for that time (an overlap check per machine; this is the whole
  slot logic). **Returned** records the meter reading and whether the
  deposit was given back.
- **Board**: Available / Out (overdue in red) / In repair, with big
  buttons. That's the whole screen a kiosk needs.
- **Bookings ahead**: the site's booking-request form lands as a
  request. "Confirm" makes a future Hire with the same overlap check, so
  nothing can be double booked.

**Not in v1:** a slot grid on the website ("pick 3:15pm"), online
deposits, an arrivals scanner, and agent ("beach boy") commission, which
could later go through Minions payouts.

## 3. Order (after the 2b engine lands)

1. Fleets kind, hours and Hire (small, one PR).
2. Properties app, kernel `/public/listings`, Friday Host `realty`
   reading it (two PRs, Friday then Friday Host).

Both are kernel/app changes, so they reach a business only after Update
in Friday Host.
