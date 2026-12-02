import { ApiError, api } from "./api";
import { fetchProductCatalog, type Product } from "./inventory";

/** The till's own copy of the catalogue (docs/PRODUCTS-AT-SCALE-PLAN.md,
 * step 3). It opens from the device at once (and offline), then asks the
 * server only for what changed (GET /products/changes), so a big catalogue
 * isn't downloaded on every open and searching costs the server nothing.
 * An older Friday without /changes gets the full list, as before. */

type Saved = { products: Product[]; since: string | null };
type Changes = {
  products: Product[];
  next: { since: string; after: string } | null;
  more: boolean;
  total: number;
};

const DB = "friday-pos";
const STORE = "catalog";
// Asked again from a little before the last change seen: a change written
// in a transaction that committed late is still picked up.
const OVERLAP_MS = 2 * 60 * 1000;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null); // private mode etc.: work from the server only
  });
}

async function read(org: string): Promise<Saved | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const req = db.transaction(STORE).objectStore(STORE).get(org);
    req.onsuccess = () => resolve((req.result as Saved | undefined) ?? null);
    req.onerror = () => resolve(null);
  });
}

async function write(org: string, saved: Saved): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(saved, org);
    tx.oncomplete = tx.onerror = () => resolve();
  });
}

/** Merges changed rows into the list by id (pure; tested). */
export function mergeProducts(cur: Product[], changed: Product[]): Product[] {
  if (!changed.length) return cur;
  const byId = new Map(cur.map((p) => [p.id, p]));
  for (const p of changed) byId.set(p.id, p);
  return [...byId.values()];
}

/** Where the next sync asks from: the last change seen, minus the overlap. */
export function nextSince(lastChange: string | null): string | null {
  if (!lastChange) return null;
  return new Date(Date.parse(lastChange) - OVERLAP_MS).toISOString();
}

async function changesSince(since: string | null): Promise<{ rows: Product[]; last: string | null; total: number }> {
  let rows: Product[] = [];
  let cursor: { since: string; after: string } | null = null;
  let last: string | null = null;
  let total = 0;
  for (let page = 0; page < 50; page++) {
    const params = new URLSearchParams();
    if (cursor) {
      params.set("since", cursor.since);
      params.set("after", cursor.after);
    } else if (since) {
      params.set("since", since);
    }
    const res = await api.get<Changes>(`/api/inventory/products/changes?${params}`);
    rows = rows.concat(res.products);
    total = res.total;
    if (res.next) last = res.next.since;
    if (!res.more || !res.next) break;
    cursor = res.next;
  }
  return { rows, last, total };
}

/** Brings `cur` up to date and saves it. Falls back to the full list when
 * the server is older, or when the count says products were removed. */
export async function syncCatalog(org: string, cur: Product[], since: string | null): Promise<Saved> {
  let saved: Saved;
  try {
    const { rows, last, total } = await changesSince(nextSince(since));
    let products = mergeProducts(since ? cur : [], rows);
    if (products.length !== total) {
      // Something was removed (an undone import): start again from the server.
      const fresh = await changesSince(null);
      products = fresh.rows;
      saved = { products, since: fresh.last };
    } else {
      saved = { products, since: last ?? since };
    }
  } catch (err) {
    if (!(err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 422))) throw err;
    saved = { products: await fetchProductCatalog(), since: null }; // a Friday before /changes
  }
  await write(org, saved);
  return saved;
}

/** The saved copy, for opening the till at once (null on first use). */
export const savedCatalog = read;

/** Asks the server for one scanned code the copy doesn't know. */
export async function lookupCode(code: string): Promise<Product | null> {
  try {
    return await api.get<Product>(`/api/inventory/products/by-code/${encodeURIComponent(code)}`);
  } catch {
    return null;
  }
}
