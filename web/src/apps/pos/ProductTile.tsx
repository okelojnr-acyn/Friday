import type { Product } from "../../lib/inventory";
import { TillSheet } from "./TillSheet";
import { unitLabel, useUnits } from "../../lib/units";
import { formatMoney } from "../../lib/orgSettings";
import { categoryTint, useProductImage } from "../../lib/productImages";
import { Icon, type IconName } from "../../ui/Icon";

const LOW_STOCK = 5;

/** What a tile without a photo shows above its name: a service is time, airtime
 * and bundles are a phone, anything else a box. */
export function tileIcon(product: Pick<Product, "kind" | "name">, category: string): IconName {
  if (product.kind === "service") return "clock";
  const words = `${product.name} ${category}`.toLowerCase();
  if (/\b(airtime|bundle|bundles|data|voucher|scratch card|top ?up)\b/.test(words)) return "phone";
  return "box";
}

/** A shelf tile (owner's reference, 2026-11-16): the photo fills the tile,
 * the name and price sit in a strip under it, a stripe in the category's
 * colour along the bottom, and a count when it's in the order. Without a
 * photo the name sits on a soft wash of the category colour. A product
 * with variants shows "N options" and its lowest price. */
export function ProductTile({
  product,
  category,
  categories,
  count,
  variants,
  onPick,
  photoOf,
}: {
  product: Product;
  /** Whose photo to show when the product has none (a lone option shows its main product's). */
  photoOf?: Product;
  category: string;
  categories: string[];
  count: number;
  variants: Product[];
  onPick: () => void;
}) {
  const photo = useProductImage(photoOf ?? product);
  const { byId: unitById } = useUnits();
  const per = unitLabel(unitById.get(product.sales_uom_id ?? ""));
  const tint = categoryTint(category, categories);
  const priced = variants.length ? variants : [product];
  const from = Math.min(...priced.map((v) => v.price_cents));
  // "from" only when the options really differ in price.
  const varies = priced.some((v) => v.price_cents !== from);
  const stock = variants.length
    ? variants.filter((v) => v.track_inventory).reduce((s, v) => s + v.on_hand_qty, 0)
    : product.on_hand_qty;
  const tracked = variants.length ? variants.some((v) => v.track_inventory) : product.track_inventory;
  const low = tracked && stock <= LOW_STOCK;

  return (
    <button
      type="button"
      className={`till-tile${photo ? " has-photo" : ""}`}
      style={{ ["--tile-bar" as string]: tint.bar, ["--tile-soft" as string]: tint.soft }}
      onClick={onPick}
    >
      {photo ? (
        <span className="till-tile-photo">
          <img src={photo} alt="" loading="lazy" draggable={false} />
        </span>
      ) : (
        <span className="till-tile-blank">
          <span className="till-tile-icon" aria-hidden="true">
            <Icon name={tileIcon(product, category)} size={26} />
          </span>
          {product.name}
        </span>
      )}
      {count ? <span className="till-tile-count">{count}</span> : null}
      {variants.length ? (
        <span className="till-tile-options">
          {variants.length} {variants.length === 1 ? "option" : "options"}
        </span>
      ) : null}
      <span className="till-tile-strip">
        {photo ? <span className="till-tile-name">{product.name}</span> : null}
        <span className="till-tile-meta">
          <span className="till-tile-price">
            {variants.length && varies ? <span className="till-tile-from">from </span> : null}
            {formatMoney(from)}
            {per && per !== "pc" ? <span className="till-tile-from"> /{per}</span> : null}
          </span>
          {product.kind === "service" ? (
            <span className="till-tile-stock">Service</span>
          ) : tracked && !variants.length ? (
            <span className={`till-tile-stock${low ? " low" : ""}`}>{stock} left</span>
          ) : null}
        </span>
      </span>
    </button>
  );
}

/** Choosing a variant: one large button per size or colour. */
export function VariantPicker({
  product,
  variants,
  onPick,
  onClose,
}: {
  product: Product;
  variants: Product[];
  onPick: (v: Product) => void;
  onClose: () => void;
}) {
  return (
    <TillSheet label={product.name} onClose={onClose}>
      <h2>{product.name}</h2>
      <div className="till-variant-grid">
        {variants.map((v) => (
          <VariantOption key={v.id} variant={v} main={product} onPick={() => onPick(v)} />
        ))}
      </div>
      <button type="button" className="till-btn" onClick={onClose}>
        Cancel
      </button>
    </TillSheet>
  );
}

/** One option in the picker, with its photo (or the main product's). */
function VariantOption({ variant: v, main, onPick }: { variant: Product; main: Product; onPick: () => void }) {
  const photo = useProductImage(v.image_sha ? v : main);
  const low = v.track_inventory && v.on_hand_qty <= LOW_STOCK;
  return (
    <button type="button" className="till-variant glass" onClick={onPick}>
      {photo ? <img className="till-variant-photo" src={photo} alt="" loading="lazy" draggable={false} /> : null}
      <span className="till-variant-name">{v.variant_name || v.name}</span>
      <span className="till-tile-price">{formatMoney(v.price_cents)}</span>
      {v.track_inventory ? <span className={`till-tile-stock${low ? " low" : ""}`}>{v.on_hand_qty} left</span> : null}
    </button>
  );
}
