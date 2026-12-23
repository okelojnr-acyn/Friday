import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import type { RecordRow } from "./types";

export interface Product {
  id: string;
  name: string;
  kind: "product" | "service";
  sku: string;
  barcode: string;
  category?: string;
  image_sha?: string;
  variant_of?: string | null;
  variant_name?: string;
  price_cents: number;
  cost_cents: number;
  on_hand_qty: number;
  track_inventory: boolean;
  /** Shown in the online shop (Business settings > Online shop). */
  sell_online?: boolean;
  reorder_point?: number;
  /** Stock is kept in the base unit; one purchase/sales unit holds
   * purchase_factor/sales_factor base units. Price is per sales unit,
   * cost per base unit. */
  base_uom_id?: string | null;
  purchase_uom_id?: string | null;
  purchase_factor?: number;
  sales_uom_id?: string | null;
  sales_factor?: number;
  /** eTIMS tax type A-E; "" = the business's default rate. */
  tax_code?: string;
  etims_item_class?: string;
  etims_packaging_unit?: string;
  etims_item_code?: string;
}

/** Best-effort: the inventory app may not be installed for this org, in
 * which case the POS register just falls back to freeform-only entry
 * (no product catalog, no barcode scanning) rather than erroring. */
/** The shelf. Throws when it can't be read, so the till can say why
 * instead of "no products yet" (a refused PIN sign-in looked like an
 * empty shop, 2026-11-22). */
export const fetchProductCatalog = () => api.get<Product[]>("/api/inventory/products");

export interface ProductBulkRow {
  name: string;
  kind: "product" | "service";
  sku: string;
  barcode: string;
  price_cents: number;
  cost_cents: number;
  on_hand_qty: number;
  track_inventory: boolean;
}

/** apps/inventory/app/main.py's bulk_create_products -- one request for
 * every row the bulk-add-products panel collected, instead of one round
 * trip per row. */
export const bulkCreateProducts = (products: ProductBulkRow[]) =>
  api.post<RecordRow[]>("/api/inventory/products/bulk", { products });

/** The till's warning when an order asks for more than the shelf should
 * have (plan 20.2 #3): the sale still goes through (the shelf is the
 * truth), the cashier is told, and the count goes negative for a recount.
 * Null when there's enough, or the product isn't counted. */
export function shortWarning(
  p: { name: string; on_hand_qty: number; track_inventory: boolean; sales_factor?: number },
  qtyInOrder: number,
): string | null {
  if (!p.track_inventory) return null;
  const onHand = Number(p.on_hand_qty);
  const factor = p.sales_factor ?? 1;
  if (qtyInOrder * factor <= onHand) return null;
  const left = Math.max(0, Math.floor(onHand / factor));
  return `Only ${left} ${p.name} on record. Selling anyway; count it when you can.`;
}

/** One line of Inventory's restock list (GET /api/inventory/restock):
 * a product to buy now or soon, from its sales rate and supplier lead
 * time. Quantities are in base units; order_units in purchase units. */
export interface RestockRow {
  product_id: string;
  name: string;
  on_hand_qty: number | string;
  flag: "now" | "soon";
  daily: number | string;
  days_left: number | string | null;
  lead_days: number | string;
  reorder_at: number | string;
  order_qty: number | string;
  order_units: number;
}

/** The restock list, or null when this business's Inventory predates it
 * (its kernel/apps change only at the owner's Update): callers then keep
 * the old "at or under the reorder point" rule. */
export async function fetchRestock(): Promise<RestockRow[] | null> {
  try {
    return await api.get<RestockRow[]>("/api/inventory/restock");
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** fetchRestock as state: undefined while loading or unreadable, null on the old API. */
export function useRestock(): RestockRow[] | null | undefined {
  const [rows, setRows] = useState<RestockRow[] | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    fetchRestock()
      .then((r) => live && setRows(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return rows;
}

/** "About 3 days left" for a restock line, or "" when it isn't selling. */
export function daysLeftText(r: RestockRow): string {
  if (r.days_left === null) return "";
  const d = Number(r.days_left);
  if (d < 1) return "Runs out today";
  const n = Math.round(d);
  return `About ${n} ${n === 1 ? "day" : "days"} left`;
}

/** Count against sales over a few days (GET /api/inventory/variance). */
export interface Variance {
  days: number;
  rows: {
    product_id: string;
    name: string;
    sold: number | string;
    wasted: number | string;
    count_gap: number | string;
    wasted_value_cents: number;
    gap_value_cents: number;
  }[];
  wasted_value_cents: number;
  gap_value_cents: number;
}

/** The variance report, or null on an Inventory that predates it (404). */
export async function fetchVariance(days = 7): Promise<Variance | null> {
  try {
    return await api.get<Variance>(`/api/inventory/variance?days=${days}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}
