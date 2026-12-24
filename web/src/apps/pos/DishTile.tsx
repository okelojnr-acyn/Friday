import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { formatMoney } from "../../lib/orgSettings";
import { categoryTint } from "../../lib/productImages";
import { H, portionsLeft, usePhoto, type MenuItem } from "../../lib/hospitality";
import { Icon } from "../../ui/Icon";
import { TillSheet } from "./TillSheet";

/** A restaurant till sells dishes from the menu, not Inventory's ingredients
 * (Toast and Square for Restaurants work the same way: stock lives on the
 * ingredients, a dish's recipe uses them when it sells). The menu when
 * Hospitality is on and has dishes; null otherwise (a shop's till). */
const MENU_KEY = "friday.till.menu";

export function useTillMenu(): MenuItem[] | null {
  const [menu, setMenu] = useState<MenuItem[] | null>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(MENU_KEY) || "null") as MenuItem[] | null;
      return Array.isArray(saved) && saved.length ? saved : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    api
      .get<MenuItem[]>(`${H}/menu`)
      .then((m) => {
        const list = Array.isArray(m) && m.length ? m : null;
        setMenu(list);
        try {
          if (list) localStorage.setItem(MENU_KEY, JSON.stringify(list));
          else localStorage.removeItem(MENU_KEY);
        } catch {
          // a private window: read again next time
        }
      })
      // No Hospitality (404/403): a shop's till. Offline: the last copy stays.
      .catch((err) => {
        if (err?.status === 404 || err?.status === 403) setMenu(null);
      });
  }, []);
  return menu;
}

/** "Pilau + Extra kachumbari": the order line's text for a dish and its add-ons. */
export function dishLineText(name: string, options: string[]): string {
  return options.length ? `${name} + ${options.join(", ")}` : name;
}

/** A dish's price with its add-ons. */
export function dishPrice(m: Pick<MenuItem, "price_cents" | "options">, chosen: string[]): number {
  return m.price_cents + (m.options ?? []).filter((o) => chosen.includes(o.name)).reduce((s, o) => s + o.price_cents, 0);
}

export function DishTile({
  dish,
  categories,
  count,
  left,
  onPick,
}: {
  dish: MenuItem;
  categories: string[];
  count: number;
  /** Portions the stock allows (null: not counted). */
  left: number | null;
  onPick: () => void;
}) {
  const photo = usePhoto("menu", dish.id, dish.photos?.[0]);
  const tint = categoryTint(dish.category || "Menu", categories);
  const out = !dish.available || left === 0;
  return (
    <button
      type="button"
      className={`till-tile${photo ? " has-photo" : ""}${out ? " is-out" : ""}`}
      style={{ ["--tile-bar" as string]: tint.bar, ["--tile-soft" as string]: tint.soft }}
      onClick={onPick}
      disabled={out}
      aria-label={`${dish.name}, ${formatMoney(dish.price_cents)}${out ? ", sold out" : ""}`}
    >
      {photo ? (
        <span className="till-tile-photo">
          <img src={photo} alt="" loading="lazy" draggable={false} />
        </span>
      ) : (
        <span className="till-tile-blank">
          <span className="till-tile-icon" aria-hidden="true">
            <Icon name="utensils" size={26} />
          </span>
          {dish.name}
        </span>
      )}
      {count ? <span className="till-tile-count">{count}</span> : null}
      {dish.options?.length ? <span className="till-tile-options">+ add-ons</span> : null}
      <span className="till-tile-strip">
        {photo ? <span className="till-tile-name">{dish.name}</span> : null}
        <span className="till-tile-meta">
          <span className="till-tile-price">{formatMoney(dish.price_cents)}</span>
          {out ? (
            <span className="till-tile-stock low">Sold out</span>
          ) : left !== null && left <= 5 ? (
            <span className="till-tile-stock low">{left} left</span>
          ) : null}
        </span>
      </span>
    </button>
  );
}

/** Portions per dish from the till's own product list (no extra request). */
export function portionsOf(menu: MenuItem[], products: { id: string; on_hand_qty: number | string; track_inventory: boolean }[]) {
  const stock = new Map(products.map((p) => [p.id, p]));
  return new Map(menu.map((m) => [m.id, portionsLeft(m.recipe, stock)]));
}

/** A dish's add-ons, chosen before it goes on the order (Square's "item
 * details" step: the kitchen gets the whole order). */
export function DishOptions({ dish, onAdd, onClose }: { dish: MenuItem; onAdd: (chosen: string[]) => void; onClose: () => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const toggle = (n: string) => setChosen((c) => (c.includes(n) ? c.filter((x) => x !== n) : [...c, n]));
  return (
    <TillSheet label={dish.name} onClose={onClose}>
      <h2>{dish.name}</h2>
      <div className="till-variant-grid">
        {(dish.options ?? []).map((o) => (
          <button
            key={o.name}
            type="button"
            className={`till-variant glass${chosen.includes(o.name) ? " active" : ""}`}
            aria-pressed={chosen.includes(o.name)}
            onClick={() => toggle(o.name)}
          >
            <span className="till-variant-name">{o.name}</span>
            <span className="till-tile-price">{o.price_cents ? `+ ${formatMoney(o.price_cents)}` : "Free"}</span>
          </button>
        ))}
      </div>
      <button type="button" className="till-btn primary" style={{ marginTop: 16, width: "100%" }} onClick={() => onAdd(chosen)}>
        Add · {formatMoney(dishPrice(dish, chosen))}
      </button>
    </TillSheet>
  );
}
