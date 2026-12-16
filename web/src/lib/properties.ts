import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { shrinkPhoto } from "./productImages";
import { KERNEL_URL } from "./runtimeConfig";
import { loadSession } from "./session";

/** The Properties app (apps/properties): buildings, units, leases and
 * requests. Rent bills are Invoicing's invoices with source "properties"
 * and the lease's id as source_ref. */

export interface Lease {
  id: string;
  unit_id: string;
  tenant_name: string;
  tenant_phone: string;
  tenant_email: string;
  start_on: string;
  end_on: string | null;
  rent_cents: number;
  deposit_cents: number;
  due_day: number;
  ended_at: string | null;
}
export interface Photo {
  n: number;
  is_360: boolean;
  sha: string;
}
export interface Unit {
  id: string;
  property_id: string;
  property_name: string;
  area: string;
  label: string;
  kind: "rent" | "sale";
  bedrooms: number;
  bathrooms: number;
  size_m2: number | null;
  rent_cents: number;
  deposit_cents: number;
  status: "vacant" | "let" | "notice";
  listed: boolean;
  tags: string[];
  description: string;
  landlord_name: string;
  /** Older Properties don't send these. */
  landlord_email?: string;
  commission_bp?: number;
  /** A 360 tour elsewhere (https); older Properties don't send it. */
  tour_url?: string;
  photos: Photo[];
  lease: Lease | null;
}
export interface Building {
  id: string;
  name: string;
  area: string;
}
export interface RentRequest {
  id: string;
  unit_id: string | null;
  kind: "viewing" | "repair";
  name: string;
  phone: string;
  email: string;
  wanted_at: string | null;
  note: string;
  status: "new" | "booked" | "done";
  /** A repair's cost (older Properties don't send it). */
  cost_cents?: number;
  created_at: string;
}
/** The parts of Invoicing's invoice the Rent screen reads. */
export interface Bill {
  id: string;
  number: string;
  status: string;
  source: string;
  source_ref: string | null;
  due_at: string | null;
  balance_cents: number;
  total_cents: number;
  currency: string;
  payments: { received_at: string; amount_cents: number }[];
}

export const P = "/api/properties";

/** One line on the Rent screen per lease that is running or still owes. */
export interface RentRow {
  lease: Lease;
  unit: Unit | undefined;
  owed_cents: number;
  /** Days since the oldest unpaid bill fell due (0 when not late yet). */
  days_late: number;
  /** Unpaid bills, oldest first: a payment settles them in that order. */
  unpaid: Bill[];
  /** Something was paid this calendar month. */
  paid_this_month: boolean;
}

const DAY = 86_400_000;

export function rentRows(leases: Lease[], units: Unit[], bills: Bill[], now = new Date()): RentRow[] {
  const byLease = new Map<string, Bill[]>();
  for (const b of bills) {
    if (b.source !== "properties" || !b.source_ref) continue;
    byLease.set(b.source_ref, [...(byLease.get(b.source_ref) ?? []), b]);
  }
  const unitById = new Map(units.map((u) => [u.id, u]));
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const rows: RentRow[] = [];
  for (const lease of leases) {
    const mine = byLease.get(lease.id) ?? [];
    const unpaid = mine
      .filter((b) => b.status === "sent" && b.balance_cents > 0)
      .sort((a, b) => (a.due_at ?? "").localeCompare(b.due_at ?? ""));
    if (lease.ended_at && unpaid.length === 0) continue;
    const oldest = unpaid[0]?.due_at ? new Date(unpaid[0].due_at).getTime() : now.getTime();
    rows.push({
      lease,
      unit: unitById.get(lease.unit_id),
      owed_cents: unpaid.reduce((s, b) => s + b.balance_cents, 0),
      days_late: Math.max(0, Math.floor((now.getTime() - oldest) / DAY)),
      unpaid,
      paid_this_month: mine.some((b) => b.payments.some((p) => new Date(p.received_at).getTime() >= monthStart)),
    });
  }
  // Who owes most lately first, then everyone else by unit.
  return rows.sort((a, b) => b.days_late - a.days_late || b.owed_cents - a.owed_cents || a.lease.tenant_name.localeCompare(b.lease.tenant_name));
}

/** A landlord's month (Properties' POST /statements). */
export interface Statement {
  landlord_name: string;
  email: string;
  month: string;
  units: { unit_id: string; title: string; collected_cents: number; commission_bp: number; commission_cents: number }[];
  repairs: { title: string; note: string; cost_cents: number }[];
  collected_cents: number;
  commission_cents: number;
  repairs_cents: number;
  owed_cents: number;
  paid: { amount_cents: number; method: string; paid_at: string } | null;
}

/** Rent collected per lease in a month ("2026-11", the viewer's calendar):
 * the payments on its bills, which is what Statements sends Properties. */
export function collectedInMonth(bills: Bill[], month: string): { lease_id: string; cents: number }[] {
  const [y, m] = month.split("-").map(Number);
  const start = new Date(y, m - 1, 1).getTime();
  const end = new Date(y, m, 1).getTime();
  const by = new Map<string, number>();
  for (const b of bills) {
    if (b.source !== "properties" || !b.source_ref) continue;
    for (const p of b.payments) {
      const t = new Date(p.received_at).getTime();
      if (t >= start && t < end) by.set(b.source_ref, (by.get(b.source_ref) ?? 0) + p.amount_cents);
    }
  }
  return [...by].map(([lease_id, cents]) => ({ lease_id, cents }));
}

/** Splits a payment over the unpaid bills, oldest first. */
export function splitPayment(unpaid: Bill[], cents: number): { id: string; amount_cents: number }[] {
  const out: { id: string; amount_cents: number }[] = [];
  let left = cents;
  for (const b of unpaid) {
    if (left <= 0) break;
    const amount = Math.min(left, b.balance_cents);
    out.push({ id: b.id, amount_cents: amount });
    left -= amount;
  }
  return out;
}

/** A unit photo, fetched with the sign-in token (like product photos). */
export function useUnitPhoto(unitId: string, photo: Photo | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!photo) return;
    let live = true;
    let made: string | null = null;
    const token = loadSession()?.token;
    fetch(`${KERNEL_URL}${P}/units/${unitId}/photos/${photo.n}?v=${photo.sha}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (b && live) setUrl((made = URL.createObjectURL(b)));
      })
      .catch(() => undefined);
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [unitId, photo?.n, photo?.sha]);
  return url;
}

/** Resizes and adds a photo; a 360 photo keeps its full width. */
export async function addUnitPhoto(unitId: string, file: File, panorama: boolean): Promise<Photo> {
  const body = await shrinkPhoto(file, panorama ? 4096 : 1600);
  const token = loadSession()?.token;
  const res = await fetch(`${KERNEL_URL}${P}/units/${unitId}/photos${panorama ? "?panorama=true" : ""}`, {
    method: "PUT",
    body,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": body.type },
  });
  if (!res.ok) {
    const msg = await res
      .json()
      .then((b) => b.detail ?? b.error)
      .catch(() => res.statusText);
    throw new ApiError(res.status, String(msg));
  }
  return res.json();
}

/** "Send reminder": a text with the pay link when SMS is connected, else
 * the payment provider's email asking again. Returns what happened. */
export async function sendReminder(bill: Bill): Promise<string> {
  try {
    const r = await api.post<{ sent_to: string }>(`/api/invoicing/invoices/${bill.id}/sms`, {});
    return `Texted to ${r.sent_to}.`;
  } catch (err) {
    try {
      await api.post(`/api/invoicing/invoices/${bill.id}/pay-request`);
      return "Emailed a pay link.";
    } catch (err2) {
      throw err2 instanceof ApiError && err instanceof ApiError ? new ApiError(err2.status, `${err.message}. ${err2.message}`) : err2;
    }
  }
}
