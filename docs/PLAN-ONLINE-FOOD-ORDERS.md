# Plan: online food orders from a restaurant's website

Owner, 2026-12-18: "online food now". A restaurant site's Order page shows
the Hospitality menu (Friday Host #322); customers can now order from it.

## How it works (everything reuses what exists)

- **An online order is a Hospitality takeaway order.** The website sends the
  dishes (menu item ids, quantities, add-ons), the customer's name and phone,
  pickup or delivery (with an address), and how they pay. Hospitality prices
  every line exactly as a waiter's (`_new_line`: today's menu price, add-ons
  from the dish's own list, dishes off the menu refused); the page's prices
  are never used. The order's label carries "Online · name · phone · pickup /
  delivery: address" so staff can call.
- **Pay at collection:** the order goes to the kitchen screen at once and
  stays open; the till charges it with "Take payment" (bill_ref), as today.
- **Pay online:** Invoicing's shop checkout (the business's own Paystack:
  M-Pesa or card) gets the order as `bill_ref`; once Paystack confirms,
  `invoicing.bill.paid` closes it in Hospitality and sends it to the kitchen.
  Nothing reaches the kitchen unpaid.
- **Tracking:** the customer gets a token once; `GET /public/food-orders/{id}`
  answers placed / paid / ready / collected.
- Kernel routes (shop token, capped like shop orders):
  `POST /public/food-orders`, `GET /public/food-orders/{id}`,
  `POST /public/food-orders/{id}/pay`.

## Order of work

1. Friday PR: Hospitality endpoints + `_new_line` shared with staff orders,
   kernel routes, Invoicing checkout with `bill_ref`. Needs the owner's Update.
2. Friday Host PR: the menu section gets "Add" buttons, a basket and a
   checkout form (pickup/delivery, pay now/at collection); hides itself on a
   Friday without the routes (404).

## Not now
- A bell/Guss notice to the owner for each new order (needs the owners' user
  ids in Hospitality). The kitchen screen and Orders list show it at once.
- Delivery fees and delivery zones: the business says them on the page.

## Done when
- [ ] A dish ordered on friday-host.fridayhost.dev with "pay at collection"
      shows on the kitchen screen and is charged at the till.
- [ ] One paid online (Paystack test or a small real M-Pesa) reaches the
      kitchen only after payment, and the books show one sale.
- [ ] Prices or add-ons edited in the page are refused or re-priced.
