import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { fetchCatalog } from "../lib/catalog";
import { isoDay, readyToServe, type Booking, type Order } from "../lib/hospitality";

interface Item {
  key: string;
  label: string;
  to: string;
}

type Row = { status?: string; [k: string]: unknown };

/** A list an app may not have (not installed, older, or not this person's to
 * see): an empty list, never an error on the page. */
const ask = <T = Row,>(path: string): Promise<T[]> =>
  api.get<T[]>(path).then((r) => (Array.isArray(r) ? r : []), () => []);

/** Asks only apps the business has on ("/api/<app>/..."); all of them when
 * the catalog can't be read. */
const askOn = (on: Set<string> | null) => <T = Row,>(path: string): Promise<T[]> =>
  on && !on.has(path.split("/")[2]) ? Promise.resolve([]) : ask<T>(path);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Needs you: what's waiting for this person to act on, across the apps,
 * each a link to where it's done. Only what this person can see (each
 * app answers for its own rights); nothing shows when nothing waits. */
export function NeedsYou() {
  const [items, setItems] = useState<Item[] | null>(null);

  useEffect(() => {
    let live = true;
    const today = isoDay();
    const on = fetchCatalog().then((c) => new Set(c.filter((a) => a.installed).map((a) => a.name)), () => null);
    const rows = <T = Row,>(path: string): Promise<T[]> => on.then((set) => askOn(set)<T>(path));
    void Promise.all([
      rows("/api/minions/expense_claims?waiting=true"),
      rows("/api/minions/salary_advances?waiting=true"),
      rows("/api/minions/spend_requests?waiting=true"),
      rows("/api/minions/time_off?waiting=true"),
      rows("/api/inventory/shop_orders"),
      rows("/api/inventory/purchase_orders"),
      rows("/api/properties/requests?status=new"),
      rows<Booking>("/api/hospitality/bookings"),
      rows<Order>("/api/hospitality/orders"),
      rows<{ due_date: string | null }>("/api/accounting/bills?owed=true"),
    ]).then(([claims, advances, spends, timeOff, shop, purchases, requests, bookings, bills, owedBills]) => {
      if (!live) return;
      const out: Item[] = [];
      const approvals = claims.length + advances.length + spends.length + timeOff.filter((t) => t.status === "submitted").length;
      if (approvals) out.push({ key: "approvals", label: `${plural(approvals, "request")} to approve`, to: "/people/approvals" });
      const toPack = shop.filter((o) => o.status === "placed" || o.status === "paid").length;
      if (toPack) out.push({ key: "shop", label: `${plural(toPack, "online order")} to prepare`, to: "/inventory/online-orders" });
      const toBuy = purchases.filter((p) => p.status === "requested").length;
      if (toBuy) out.push({ key: "buy", label: `${plural(toBuy, "purchase request")} to decide`, to: "/inventory/purchase_order" });
      if (requests.length) out.push({ key: "viewings", label: `${plural(requests.length, "new viewing or repair request")}`, to: "/properties/requests" });
      const asked = bookings.filter((b) => b.status === "requested").length;
      if (asked) out.push({ key: "stays", label: `${plural(asked, "stay")} asked for on your website`, to: "/hospitality/rooms" });
      const arriving = bookings.filter((b) => b.status === "booked" && b.check_in <= today).length;
      if (arriving) out.push({ key: "arrivals", label: `${plural(arriving, "guest")} to check in`, to: "/hospitality/rooms" });
      const leaving = bookings.filter((b) => b.status === "in_house" && b.check_out <= today).length;
      if (leaving) out.push({ key: "departures", label: `${plural(leaving, "guest")} to check out`, to: "/hospitality/rooms" });
      const ready = bills.reduce((n, o) => n + readyToServe(o.lines ?? []), 0);
      if (ready) out.push({ key: "ready", label: `${plural(ready, "dish", "dishes")} ready to serve`, to: "/hospitality" });
      const due = owedBills.filter((b) => b.due_date && b.due_date <= today).length;
      if (due) out.push({ key: "bills", label: `${plural(due, "bill")} due to pay`, to: "/accounting/bills" });
      setItems(out);
    });
    return () => {
      live = false;
    };
  }, []);

  if (!items?.length) return null;
  return (
    <section className="needs-you" aria-label="Needs you">
      <div className="dashboard-section-title">Needs you</div>
      <ul>
        {items.map((i) => (
          <li key={i.key}>
            <Link to={i.to}>{i.label}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
