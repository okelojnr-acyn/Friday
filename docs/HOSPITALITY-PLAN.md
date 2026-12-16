# Hospitality: restaurants, bars and places to stay (2026-12-16)

From the owner's ask (Friday Host `docs/HANDOFF-BUSINESS-TYPES-AND-GROUPS.md`,
2026-12-11): restaurants get their own Friday app, the way landlords got
Properties, so Inventory stops being stretched to run a restaurant.
Accommodation joins it: a hotel's restaurant, bar and rooms share one
guest bill. The users are small restaurants, bars, guesthouses and hotels
in Kenya who have never used an ERP. Every screen uses their words.

## 1. What real systems do (research, 2026-12-16)

| System | How it works | Checked |
|---|---|---|
| Odoo POS, restaurant mode | A mode of the same POS on the same products: floors and tables, kitchen printers or a Preparation Display per product category, bill splitting, tips. ([docs 18.0](https://www.odoo.com/documentation/18.0/applications/sales/point_of_sale/restaurant.html), [preparation display](https://www.odoo.com/documentation/18.0/applications/sales/point_of_sale/preparation.html)) | official docs |
| Odoo stock for dishes | A dish is a product with a Kit bill of materials; selling it takes the ingredients off stock. Separate kitchen/bar stock needs extra routes. ([forum](https://www.odoo.com/forum/help-1/odoo-for-restaurant-265931), [POS Stock BOM app](https://apps.odoo.com/apps/modules/18.0/pos_stock_bom)) | forum and app store, not official docs |
| Cloudbeds and restaurant POS (Toast, Lightspeed, Loyverse) | "Charge to room": the restaurant bill posts to the guest's folio, only while they're checked in; paid at check-out. ([Cloudbeds POS](https://www.cloudbeds.com/point-of-sale/), [Toast](https://support.toasttab.com/en/article/Getting-Started-with-the-Cloudbeds-Integration)) | vendor docs |
| Kenya | A 2% Tourism Levy on regulated hotels, restaurants and bars is charged on the establishment, not the bill; it isn't VAT. Service charge is a line on the bill. ([guide](https://businessradar.co.ke/vat-and-tourism-levy-restaurant-bills/)) | secondary source: check with the Tourism Fund before filing |

## 2. Decisions

1. **A new app, `apps/hospitality`**, not a mode of Inventory. Tables,
   bills, the kitchen, the menu and rooms are not stock.
2. **One stock ledger (Odoo's answer).** Ingredients and drinks stay
   products in Inventory, which keeps buying, suppliers and counts. A
   dish's recipe lists Inventory products and quantities (base units:
   0.25 kg, 0.025 l for a tot). When a bill is paid, or charged to a room,
   Hospitality publishes `hospitality.ingredients.used` in the shape of a
   till sale, and Inventory (`/internal/webhooks/pos-sale`) and Accounting
   (`/pos-sale-cogs`) handle it with the code they already have.
3. **Payment is the till's.** "Take payment" loads the bill into the POS
   (`localStorage friday.pos.bill`, then `/pos.html`). The till sends the
   sale with `bill_ref`; Invoicing keeps it on the sale (`invoices.bill_ref`)
   and publishes `invoicing.bill.paid` once the sale is paid, by any
   method: cash, M-Pesa, split, card or an M-Pesa prompt confirmed later.
   So receipts, eTIMS, shifts, the drawer, cashier credit and the books
   all work as for any till sale.
4. **Accommodation lives in Hospitality, not Properties.** Nights by date
   with a booking calendar are a different thing from leases. Properties
   stays for monthly lets and sales. The realty template's "short stays"
   wording points here.
5. **One business with stations, not outlets, for now.** A dish's ticket
   goes to the kitchen, the bar, or nowhere. Separate menus and prices per
   outlet wait for a real customer who needs them.

## 3. The flow, end to end

**Restaurant or bar.** Menu (dish, section, price, station, recipe, "Show
on website") > Tables: tap a table, the bill opens > tap dishes (a note
like "no onions" rides along) > "Send to kitchen": the new lines become a
ticket > Kitchen screen (by station, oldest first, late tickets in red) >
Ready > "Take payment": the till opens with the bill and the service
charge as lines > the cashier takes cash, M-Pesa, card or a split > the
sale is recorded (receipt, eTIMS) > `invoicing.bill.paid` closes the bill
> the ingredients leave Inventory from the till's store and their cost is
booked. Taking a dish off after the kitchen saw it needs a reason, and it
stays on the bill crossed out. A bill nobody pays is voided with a reason.

**Hotel or guesthouse.** Rooms (rate a night, sleeps, housekeeping,
"Show on website") > bookings at the desk, or asked on the website (the
room is held as "requested" until the desk confirms or declines; CRM gets
a deal) > Check in > meals and drinks: "Charge to room" from any table
bill (only for a guest who is checked in; ingredients leave at once) >
"Bill and check out": the folio (nights plus every charged bill) > "Take
payment" at the till > Check out: the room needs cleaning > Cleaned. No
night can be booked twice: each booking takes the room's row lock and
checks for overlap.

**Website.** The kernel serves `GET /public/menu`, `GET /public/rooms`,
`GET /public/rooms/availability?check_in&check_out` and `POST
/public/stays` for shop keys, like `/public/listings`.

## 4. Added on 2026-12-16 (second pass), and still not done

Added:
- A bill line's own tax type at the till (the dish's, set in Menu).
- Split a bill by dish: the chosen dishes move to a new bill at the same
  table, paid and receipted on its own.
- Priced add-ons per dish ("Extra cheese +100"), chosen when the dish is
  tapped; the line's name and price carry them.
- Kitchen tickets on the till's receipt printer (connected in that
  browser), printed by themselves when ticked, or Print per ticket.
- Outlets: a table belongs to an outlet (Restaurant, Bar, Pool bar); a
  dish has its usual price, its own price there, or isn't sold there.
- A stay's deposit, taken at the till as its own sale; check-out charges
  only what's left of the room (no negative lines: eTIMS takes none).
- Photos of dishes and rooms, on the website when they're listed.

Still not done:
- Menu times and courses; rate plans and seasons; online deposits for a
  website request (Flow fit log); OTA channel sync.
- An add-on's own stock (an add-on has no recipe yet).
- A deposit above the room charge isn't carried to meals.
- The 2% Tourism Levy return (on the establishment, from Accounting).

## 5. Wiring (a new app's checklist)

Friday Host first: `fridayBuildSpecs` (`friday-hospitality`, port 8010)
and the backup schema list (FCL #281), deployed before this merges.
Friday: registry, `rules.json` (both copies), events, kernel shop routes,
trade presets (restaurant, bar, hotel, guesthouse), compose (deploy and
dev), CI matrix, `scripts/setup.sh`, the load test and demo reset.
