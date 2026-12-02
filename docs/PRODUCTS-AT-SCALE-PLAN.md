# Products at scale: cards, search, variants and store managers (plan, 2026-12-02)

The owner asked whether POS and Inventory hold up when a shop has many
products: card size, search by name or barcode, load on the database, how
variants show, and whether a store manager sees only their own store. This
plan starts from facts in the code (section 1), then sets out what large
retail systems do (Square, Shopify POS, Odoo) and the order of work.

## 1. Facts today

| Area | What the code does | Problem at scale |
|---|---|---|
| Loading | `GET /api/inventory/products` returns **every** product of the org, all columns, ordered by name (`apps/inventory/app/main.py` list_products). POS and Inventory both load the full list. | With 3,000 products, every till open and every Inventory visit downloads everything. |
| Search | POS filters in the browser: `name.includes(q) \|\| sku.includes(q) \|\| barcode === q` (`PosPage.tsx` ~l.732). Inventory has no server search either. | Fine for hundreds of products. With thousands, the till re-renders thousands of tiles on every keystroke. |
| Barcode | POS: `products.find(p => p.barcode === code)`, a linear scan. A scanner is told apart from typing by keys under 60 ms apart (#203). Index `idx_products_org_barcode` exists. | A linear scan per scan; a product added since the till opened isn't found. |
| DB indexes | org, org+barcode, org+category, org+variant_of, external id. **No index for name search.** | A server-side name search would scan the whole table. |
| Photos | Up to 400 KB each, resized in the browser before upload. Tiles and cards load the **full** photo. | 200 tiles can mean up to 80 MB of images. |
| Card size | POS tiles are at least 150 px wide and 160-210 px tall. Inventory cards are at least 200 px wide with a 4:3 photo. No list view, no virtualisation. | Few products fit on a screen, and thousands of DOM nodes. |
| Variants | POS shows one tile ("N options", "from" price) and a picker with photos (#202). The website matches this (#129, #141, #142). Inventory edits variants inside the product. | Works. Small gaps in section 3. |
| Stock per store | `Product.on_hand_qty` is **one number for the whole org**. Stock moves carry a warehouse; warehouses carry a kernel `location_id`. No per-store stock level exists. | A store manager or a till sees the org total, not their store's. |
| Store manager scope | The rules have `branch_manager: "loc"` for stock.read/write, staff.read, people.read/write, sales and invoices (`kernel/internal/access/rules.json`). Inventory enforces location on warehouses, receiving and stock moves (`require_place`); Minions scopes staff. | Products are org-wide (that's right), but stock shown is org-wide, and the product list isn't narrowed to what their store carries. |

## 2. How big systems do it (what we copy)

- **Shared catalogue, stock per location.** Square, Shopify and Odoo keep
  one product list per business. Stock, availability (whether a store sells
  it) and sometimes price are **per location**. A store manager manages
  their store's stock, receiving, transfers, counts and staff. Product
  master data (name, base price, barcode) belongs to admins, or to managers
  when the owner allows it.
- **POS works from a local catalogue.** A till keeps the catalogue in the
  device (IndexedDB) and syncs only what changed since last time (by
  `updated_at` and a cursor). Search and barcode lookups are instant and
  cost the server nothing, and the till still sells when the network drops.
- **Back office searches on the server**, with pages. Search starts after
  2 characters with a ~250 ms pause; the request before is cancelled; 50
  rows per page with a cursor. Name search uses a trigram index, barcode
  and SKU an exact index.
- **Thumbnails for grids, full photo on open.** One small (~256 px WebP)
  image per product for tiles and lists.
- **Density options.** Big tiles for a 30-item cafe, a compact list for a
  3,000-item supermarket. Lists are virtualised (only the visible rows are
  drawn).

## 3. The plan, in order (each step is one PR, shippable alone)

1. **Server search and pages (Inventory API, DB).**
   - `GET /products?q=&category=&location=&limit=50&cursor=`:
     - `q` matches name, variant and SKU through a `pg_trgm` GIN index on `lower(name || ' ' || variant_name || ' ' || sku)`, ranked so a prefix match comes before a contains match;
     - keyset pages on `(name, id)`;
     - only card fields come back: id, name, variant, price, category, image_sha, variant_of, stock.
   - `GET /products/by-code/{code}` does an exact barcode or SKU lookup, using the existing index.
   - The old unpaged list stays for older clients, behind a `?all=1` flag. *Tests:* ranking, pages, other orgs isolated, `EXPLAIN` shows the index.
2. **Thumbnails.** Store a 256 px WebP thumbnail beside each photo, made in the browser when the photo is uploaded. Existing photos get theirs on a one-off backfill. Tiles, cards, the picker and the website use the thumbnail; the product view uses the full photo. Served with `ETag` set to `image_sha`, cached as immutable.
3. **POS local catalogue.** On open, the till loads the catalogue from IndexedDB, then syncs changes with `GET /products/changes?since=<cursor>`, which returns rows changed or deleted since then.
   - Search runs on a local index built once (lower-cased words for name, variant and SKU, plus a barcode → product map), so a scan is an O(1) lookup.
   - A scan with no match asks the server once (`by-code`). If there's still no match: "No product with barcode … · Add it" for managers.
   - The tile grid is virtualised, and a search result shows the top 60 with "Show more".
4. **Stock per store, and store-manager scope.**
   - A `stock_levels (org_id, location_id, product_id, qty)` table is updated in the same transaction as each stock move. A migration backfills it from existing moves.
   - `on_hand_qty` stays as the org total, kept equal to the sum.
   - Optional `product_locations` (whether a store sells a product) defaults to every store. A store sells a product unless an admin limits it.
   - **A store manager** (`branch_manager`):
     - their Inventory opens on their store with its stock column and only products their store carries;
     - receiving, transfers, counts and adjustments only at their store (already enforced);
     - staff and shifts only for their store (already enforced in Minions).
     - Editing product names and base prices stays admin-only, with a per-org switch "Store managers can change prices", which leads later to per-store prices.
   - **POS** shows the till's own store stock and only products that store sells.
   - *Tests:* a manager of store A can't read or move store B's stock and sees store A's numbers; totals always equal the sum per store; cashier scope.
5. **Density and cards.**
   - **POS:**
     - a "Photos / List" switch per till, saved on the device;
     - List mode is a dense row (name, variant count, price, stock, Add), and suits more than ~300 products;
     - tiles get a smaller minimum (≈128 px) and a square thumbnail.
   - **Inventory:**
     - a table view by default once the org has more than 100 products, cards for small catalogues;
     - cards shrink to a ≈160 px minimum with a 1:1 thumbnail;
     - the sticky-header lists from #210.
   - **Variants:**
     - the picker sorts options by size or name;
     - the tile shows the price without "from" when every option costs the same;
     - stock per option at the till's store (after step 4).
6. **Docs.** Update `Friday-Cloud-Labs/docs/FRIDAY-ORG-MODEL.md`, which still says "no route checks a role", and write the results into `LESSONS.md`.

## 3b. What was built (2026-12-03)

- Step 1 (#212): search, pages, `by-code`, `changes`. **No pg_trgm**: an app login may not create extensions, and a failed migration rolls the whole Friday update back. Searching within one org is fast enough through the org index.
- **Step 2 dropped after measuring.** Photos are already shrunk to 512 px in the browser (on the box they average 22 KB, the largest 48 KB) and are cached on each device by version. Thumbnails would save ~15 KB per photo for a new column, a second upload and new routes.
- Step 3 (#213): the till keeps an IndexedDB copy, syncs `changes` every minute, has a barcode table, draws 120 tiles at a time, uses `content-visibility`, and has a Photos / List switch. Tiles show no "from" when every option costs the same.
- Step 4 (#214): **a sum over the ledger, not a `stock_levels` table.** A trigger-kept table's backfill can't see rows through FORCE RLS as the app login, and a sum can't drift. A covering index makes it an index-only scan. Store-limited people see their store's stock; `?location=` is checked against scope; `?carried=1` lists what moved through the store.
- Step 5 (#215, #213): store managers' Inventory lists their store's goods (an "All products" switch), the table is the default above 100 products, and cards are smaller.

## 4. Load on the database (why this order)

- Step 1 replaces "everything, every time" with indexed queries of 50 rows.
- Step 3 removes per-keystroke and per-scan queries from the till entirely. After the first sync, a till only asks what changed.
- Step 2 cuts image bandwidth by ~10-20x. That's the largest byte saving.
- Step 4 adds one row write per stock move and makes "stock at my store" a single indexed read instead of summing moves.
