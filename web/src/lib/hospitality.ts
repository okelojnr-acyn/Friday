/** The Hospitality app (apps/hospitality): tables and their open bills,
 * kitchen tickets, the menu with recipes, rooms and bookings. Payment is
 * the till's: "Take payment" hands the bill to the POS with a bill_ref,
 * and the bill closes when the till's sale is recorded. */

import { useEffect, useState } from "react";
import { ApiError } from "./api";
import { shrinkPhoto } from "./productImages";
import { KERNEL_URL } from "./runtimeConfig";
import { loadSession } from "./session";

export const H = "/api/hospitality";

export interface Table {
  id: string;
  name: string;
  area: string;
  seats: number;
  /** Older Hospitality doesn't send it. */
  outlet?: string;
}
export interface Ingredient {
  product_id: string;
  name: string;
  /** In the product's base unit, as a decimal string ("0.25"). */
  quantity: string;
  unit_cost_cents: number | null;
}
export interface MenuItem {
  id: string;
  name: string;
  category: string;
  price_cents: number;
  tax_code: string;
  station: "kitchen" | "bar" | "none";
  description: string;
  available: boolean;
  listed: boolean;
  recipe: Ingredient[];
  cost_cents: number | null;
  outlet_prices?: Record<string, number | null>;
  options?: { name: string; price_cents: number }[];
  photos?: Photo[];
}
export interface OrderLine {
  id: string;
  menu_item_id: string | null;
  name: string;
  quantity: number;
  price_cents: number;
  station: string;
  note: string;
  sent_at: string | null;
  ready_at: string | null;
  /** Older Hospitality doesn't send it. */
  served_at?: string | null;
  voided_at: string | null;
  void_reason: string;
}
export interface Order {
  id: string;
  kind: "table" | "takeaway";
  table_id: string | null;
  table_name: string;
  guests: number;
  label: string;
  outlet?: string;
  status: "open" | "paid" | "charged" | "void";
  service_bp: number;
  booking_id: string | null;
  opened_by: string;
  opened_at: string;
  subtotal_cents: number;
  service_cents: number;
  total_cents: number;
  lines: OrderLine[];
}
export interface Ticket {
  order_id: string;
  sent_at: string;
  where: string;
  lines: OrderLine[];
}
export interface Room {
  id: string;
  name: string;
  room_type: string;
  rate_cents: number;
  sleeps: number;
  housekeeping: "clean" | "dirty" | "out_of_order";
  description: string;
  listed: boolean;
  photos?: Photo[];
}
export interface Booking {
  id: string;
  room_id: string;
  room_name: string;
  guest_name: string;
  phone: string;
  email: string;
  guests: number;
  check_in: string;
  check_out: string;
  nights: number;
  rate_cents: number;
  status: "requested" | "booked" | "in_house" | "checked_out" | "cancelled";
  source: "desk" | "website";
  note: string;
  invoice_number: string;
  paid_at: string | null;
  deposit_paid_cents?: number;
}
export interface TillBill {
  bill_ref: string;
  title: string;
  lines: { description: string; quantity: number; unit_price_cents: number; tax_code: string }[];
}

/** Where a bill waits for the till (the POS is its own page, /pos.html). */
export const TILL_BILL_KEY = "friday.pos.bill";

/** "Take payment": the till opens with this bill in its order. */
export function payAtTill(bill: TillBill): void {
  try {
    localStorage.setItem(TILL_BILL_KEY, JSON.stringify({ ...bill, at: Date.now() }));
  } catch {
    // Private mode: the till opens empty and the bill can be rung up by hand.
  }
  window.location.assign("/pos.html");
}

const BILL_FRESH_MS = 30 * 60_000;

/** The bill waiting for the till, without taking it ("Table B1, 3 items"),
 * for the till's sign-in page; null when there's none or it's stale. */
export function waitingTillBill(now = Date.now()): string | null {
  try {
    const b = JSON.parse(localStorage.getItem(TILL_BILL_KEY) || "null") as (TillBill & { at?: number }) | null;
    if (!b || typeof b.at !== "number" || now - b.at >= BILL_FRESH_MS || !Array.isArray(b.lines)) return null;
    const n = b.lines.length;
    return `${b.title || "a bill"}, ${n} item${n === 1 ? "" : "s"}`;
  } catch {
    return null;
  }
}

/** The till's side: the bill waiting for it, once (it's removed), if it's
 * well formed and fresh (a bill left from yesterday isn't loaded). */
export function takeTillBill(now = Date.now()): TillBill | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(TILL_BILL_KEY);
    localStorage.removeItem(TILL_BILL_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const b = JSON.parse(raw) as TillBill & { at?: number };
    // Long enough to sign in to the till first; a bill left from earlier isn't loaded.
    const fresh = typeof b.at === "number" && now - b.at < BILL_FRESH_MS;
    const ok =
      typeof b.bill_ref === "string" &&
      b.bill_ref.startsWith("hospitality:") &&
      Array.isArray(b.lines) &&
      b.lines.every((l) => typeof l.description === "string" && Number.isInteger(l.quantity) && l.quantity > 0 && Number.isInteger(l.unit_price_cents) && l.unit_price_cents >= 0);
    return fresh && ok && b.lines.length ? { bill_ref: b.bill_ref, title: String(b.title ?? ""), lines: b.lines } : null;
  } catch {
    return null;
  }
}

/** Dishes the kitchen has made that nobody has taken to the table yet. */
export function readyToServe(lines: OrderLine[]): number {
  return lines.filter((l) => l.ready_at && !l.served_at && !l.voided_at && l.station !== "none").reduce((n, l) => n + l.quantity, 0);
}

/** Minutes since a time, for "waiting 12 min" on the kitchen screen. */
export function minutesSince(iso: string, now = Date.now()): number {
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
}

/** Today in the browser's calendar, as the API's dates (YYYY-MM-DD). */
export function isoDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return isoDay(new Date(y, m - 1, d + n));
}

export const msg = (err: unknown) => (err instanceof Error ? err.message : "That didn't work");

// --- photos of dishes and rooms ------------------------------------------

export interface Photo {
  n: number;
  sha: string;
}

/** A dish's or room's photo, fetched with the sign-in token. */
export function usePhoto(what: "menu" | "rooms", id: string, photo: Photo | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!photo) return;
    let live = true;
    let made: string | null = null;
    const token = loadSession()?.token;
    fetch(`${KERNEL_URL}${H}/${what}/${id}/photos/${photo.n}?v=${photo.sha}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (b && live) setUrl((made = URL.createObjectURL(b)));
      })
      .catch(() => undefined);
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [what, id, photo?.n, photo?.sha]);
  return url;
}

/** Resizes a photo to 1600 px and adds it after the others. */
export async function addPhoto(what: "menu" | "rooms", id: string, file: File): Promise<Photo> {
  const body = await shrinkPhoto(file, 1600);
  const token = loadSession()?.token;
  const res = await fetch(`${KERNEL_URL}${H}/${what}/${id}/photos`, {
    method: "PUT",
    body,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": body.type },
  });
  if (!res.ok) {
    const text = await res.json().then((b) => b.detail ?? b.error).catch(() => res.statusText);
    throw new ApiError(res.status, String(text));
  }
  return res.json();
}

/** A kitchen ticket as printer text (32 or 48 columns). */
export function ticketText(t: Ticket, cols: number, now = new Date()): string {
  const rule = "-".repeat(cols);
  const time = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const lines = t.lines.map((l) => `${l.quantity} x ${l.name}${l.note ? `\n    ${l.note}` : ""}`);
  return [t.where.toUpperCase(), time, rule, ...lines, rule, "", ""].join("\n");
}

/** Under this many servings left, the bill's menu says "N left". */
export const FEW_PORTIONS = 5;

interface StockFacts {
  on_hand_qty: number | string;
  track_inventory: boolean;
}

/** Ingredient quantities (base units) already promised to dishes on open
 * bills: stock leaves Inventory only when a bill is paid, so without this
 * two tables could order the last plate. */
export function promisedIngredients(orders: Order[], menu: MenuItem[]): Map<string, number> {
  const recipeOf = new Map(menu.map((m) => [m.id, m.recipe]));
  const out = new Map<string, number>();
  for (const o of orders)
    for (const l of o.lines) {
      if (l.voided_at || !l.menu_item_id) continue;
      for (const i of recipeOf.get(l.menu_item_id) ?? []) out.set(i.product_id, (out.get(i.product_id) ?? 0) + Number(i.quantity) * l.quantity);
    }
  return out;
}

/** Servings the stock still allows: the fewest any counted ingredient
 * allows (on hand, less what open bills promised, over one serving's
 * quantity). null when nothing in the recipe is counted (no recipe,
 * untracked or unknown products), so the dish is never wrongly sold out. */
export function portionsLeft(recipe: Ingredient[], stock: Map<string, StockFacts>, promised: Map<string, number> = new Map()): number | null {
  let least: number | null = null;
  for (const i of recipe) {
    const p = stock.get(i.product_id);
    const per = Number(i.quantity);
    if (!p || !p.track_inventory || !(per > 0)) continue;
    const n = Math.max(0, Math.floor((Number(p.on_hand_qty) - (promised.get(i.product_id) ?? 0)) / per + 1e-9));
    least = least === null ? n : Math.min(least, n);
  }
  return least;
}
