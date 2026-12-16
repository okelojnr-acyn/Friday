# Books, roles and several businesses (2026-12-16)

The owner asked three things after the Hospitality click-through: does
money in Friday's books follow what really happens (who paid, from which
account, who owes what); do roles fit each trade Friday serves; and how
does one person run two different businesses (a supermarket and a
restaurant) without mixing their books, staff, websites and servers.
This is what the code does today, what tested systems do, and the path.

## 1. The books

**What Friday books today (checked in `apps/accounting/app/webhooks.py`):**

| Event | Entry |
|---|---|
| A sale or invoice is paid | Dr the money account by payment method (cash 1010, M-Pesa 1020, card and bank 1030, Flow 1050) / Cr Sales 4000 / Cr VAT output 2200 |
| Till sale cost | Dr Cost of goods 5000 / Cr Inventory 1400 |
| Goods received from a supplier | Dr Inventory 1400, VAT input 1500 / Cr Accounts payable 2000 |
| Supplier paid | Dr Accounts payable 2000 / Cr the money account |
| Stock counted up or down | Inventory 1400 against Owner's equity 3000 (opening) or Stock losses 5100 |
| Claims, advances, trips, petty cash, payroll, landlords, Flow payouts | Each to its own expense, liability or asset, out of the money account it was paid from |

**What tested systems do** (Xero, QuickBooks, Odoo): every place money
sits is its own account (each bank account, each M-Pesa till, the cash
drawer); money in and out that isn't a sale or a purchase is entered
directly ("spend money", "receive money"); moving money between your own
accounts is a transfer; a supplier's bill that isn't stock (rent, power,
internet) is a bill, owed until paid; the owner's money in and out is
capital and drawings; the bank statement is matched line by line.
([transfers](https://sites.google.com/wessexcommercial.com/help/banking-payments/transfers-between-bank-accounts),
[spend and receive money](https://productideas.xero.com/forums/967136-banking-chart-of-accounts/suggestions/51725628-in-bank-reconciliation-include-spend-transfer-and);
forum and partner pages, not Xero's own help: unchecked against it.)

**Gaps found:**
1. No way to record money out that isn't a claim, a purchase order or
   payroll: rent, power, internet, a repair paid from the bank.
2. No bills: a supplier's bill to pay later, so "what we owe" misses
   everything but stock.
3. No transfer between your own money accounts (banking the day's cash,
   loading M-Pesa from the bank): only a hand-written journal entry.
4. No owner's money in or out (capital, drawings).
5. Money accounts are fixed by payment method (one "Card and bank" for
   every bank). Named bank and M-Pesa accounts exist in Banking but sales
   can't land in one of them.
6. Bank reconciliation is a "matched" tick, with no statement import and
   no link to the entry it matches.
7. Sales are booked when paid (cash basis): an unpaid invoice isn't in
   the books, so Accounts receivable 1200 stays empty. Kenya's VAT is due
   from the invoice date, so a VAT-registered business that sells on
   credit should book invoices when issued (accrual).

**Path:** build 1-4 now in Accounting (Money: spend, receive, transfer,
owner's money; Bills: owed and paid), each one posted entry, from and to
named money accounts. Then 5 (sales and payouts choose the named
account), 6 (statement import and matching), and 7 (accrual from a
cut-off date, for VAT-registered businesses: it changes the books, so it
waits for the owner's yes).

## 2. Roles and chain of command

**Today:** a role is a level of authority (Owner, Admin, Branch manager,
Team leader, Staff, Viewer), plus jobs that open work (cashier,
warehouse, driver, purchasing, sales, accounting, HR, service), plus
"reports to", which approvals follow up the line. That's the model of
Odoo (access groups plus a manager) and Square (permission sets plus
job titles), and it fits every trade: the chain of command is the
reporting line, not the role's name.

**Gaps found:**
1. Every job shows for every business: a landlord sees "Driver" and
   "Service" though they have no Fleets or Hospitality.
2. No job title: a restaurant has a head chef, waiters and a cashier; a
   hotel a front desk and housekeeping; a landlord a caretaker. Today all
   are "Staff".

**Path:** show only the jobs whose apps the business uses; add a job
title per person (free text, with suggestions for the trade), shown in
People, the staff app and payslips. Levels and reporting lines stay.

## 3. Several businesses under one account

**Today:** one Friday Host account (org) has one Friday business, up to
5 websites, its own servers and billing. A person can belong to several
Friday Host orgs and several Friday businesses, and both have a
switcher, but **nothing lets an owner add a second business**: only
signing up again or being invited.

**What tested systems do:** Xero, QuickBooks and Odoo-online keep each
business as its own organisation (own books, tax number, invoice
numbers, staff list and subscription) under one login with a switcher
([Xero](https://docs.hirepos.com/en/articles/3679105)). Odoo's
multi-company in one database is for groups of companies that share
products and staff, and it touches every record.

**Path (no new account, no mixing):**
- A business is a Friday Host org with its own Friday business: books,
  tax PIN, invoice numbers, apps for its trade (a restaurant gets
  Hospitality, a supermarket Inventory), its own websites (so a site
  never sits under the wrong business) and its own billing.
- **Add another business** from the account menu: the same login, the
  same setup questions (trade, country, size), then Friday Cloud or a
  server. The owner switches between businesses at the top of Friday Host
  and Friday.
- Staff who work in both are invited to both; their pay sits with the
  business that pays them.
- Servers: on Friday Cloud both businesses share the platform like any
  two customers. On an own server, one Friday can hold several businesses
  (Friday is built for many businesses per install): "put this business on
  my server" comes after "Add another business".
- Later: one overview across the owner's businesses (sales and cash per
  business), and one invoice for all of them.
