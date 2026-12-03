import { api, resourceBasePath, SHORT } from "./api";
import type { RecordRow } from "./types";
import { invalidateReferenceOptions } from "./referenceCache";

// Every resource's update route is PATCH {base}/{id} *except* invoicing's
// invoice, which deliberately keeps status transitions separate from a
// general-purpose PATCH (apps/invoicing/app/main.py has no plain
// PATCH /invoices/{id}, only PATCH /invoices/{id}/status). The generic
// FormView still works for it -- it only needs to know the path shape.
const UPDATE_PATH_OVERRIDES: Record<string, (base: string, id: string) => string> = {
  "invoicing.invoice": (base, id) => `${base}/${id}/status`,
  "invoicing.quote": (base, id) => `${base}/${id}/status`,
  "inventory.purchase_order": (base, id) => `${base}/${id}/status`,
};

export function listRecords(app: string, resourceName: string, query = ""): Promise<RecordRow[]> {
  return api.cached<RecordRow[]>(resourceBasePath(app, resourceName) + (query ? `?${query}` : ""), SHORT);
}

/** Lists that grow with every sale come a page at a time (R2), newest first. */
export const PAGE_SIZE = 200;
const PAGED = new Set(["invoicing.invoice", "accounting.journal_entry", "inventory.stock_move"]);

export function isPaged(app: string, resourceName: string): boolean {
  return PAGED.has(`${app}.${resourceName}`);
}

/** The query for the page after the row `after` (none: the first page). */
export function pageQuery(after?: string): string {
  return `limit=${PAGE_SIZE}` + (after ? `&after=${encodeURIComponent(after)}` : "");
}

/** Adds a page to the rows shown. More may follow a full page. An older
 * API ignores the paging and sends everything: more than a page, or on
 * "Load more" the same rows again, so it stops there with no repeats. */
export function appendPage(shown: RecordRow[], page: RecordRow[]): { rows: RecordRow[]; more: boolean } {
  const have = new Set(shown.map((r) => r.id));
  const fresh = page.filter((r) => !have.has(r.id));
  return { rows: [...shown, ...fresh], more: page.length === PAGE_SIZE && fresh.length > 0 };
}

export async function createRecord(
  app: string,
  resourceName: string,
  body: Record<string, unknown>,
): Promise<RecordRow> {
  const created = await api.post<RecordRow>(resourceBasePath(app, resourceName), body);
  invalidateReferenceOptions(app, resourceName);
  return created;
}

export async function updateRecord(
  app: string,
  resourceName: string,
  id: string,
  body: Record<string, unknown>,
): Promise<RecordRow> {
  const base = resourceBasePath(app, resourceName);
  const override = UPDATE_PATH_OVERRIDES[`${app}.${resourceName}`];
  const path = override ? override(base, id) : `${base}/${id}`;
  const updated = await api.patch<RecordRow>(path, body);
  invalidateReferenceOptions(app, resourceName);
  return updated;
}
