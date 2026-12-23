import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { formatMoney, useOrgSettings } from "../../lib/orgSettings";
import { H, msg, portionsLeft, type Ingredient, type MenuItem, type Table } from "../../lib/hospitality";
import { ListThumb, Photos } from "./Photos";
import { fetchProductCatalog, type Product } from "../../lib/inventory";
import { unitLabel, useUnits } from "../../lib/units";
import { Button } from "../../ui/Button";
import { Checkbox, FieldWrap, Input, Select, Textarea } from "../../ui/Field";
import { Modal } from "../../ui/Modal";
import { amountInputToCents, centsToAmountInput } from "../../ui/resource/fieldFormat";
import "./hospitality.css";

/** Hospitality > Menu: dishes and drinks, their price, where the ticket
 * goes, and what one serving uses from Inventory (so stock and cost follow
 * every sale). The stock itself (flour, oil, bottles) stays in Inventory. */
export function MenuPage() {
  const [items, setItems] = useState<MenuItem[] | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [outlets, setOutlets] = useState<string[]>([]);
  const [editing, setEditing] = useState<MenuItem | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<MenuItem[]>(`${H}/menu`)
      .then(setItems)
      .catch((err) => setError(err instanceof ApiError && err.status === 404 ? "Update Friday to use Hospitality." : msg(err)));
  }, []);
  useEffect(() => {
    load();
    // No Inventory (or no right to see it): dishes work, recipes can't be set.
    fetchProductCatalog().then((p) => setProducts(p.filter((x) => x.kind === "product")), () => setProducts([]));
    api.get<Table[]>(`${H}/tables`).then((t) => setOutlets([...new Set(t.map((x) => x.outlet ?? "").filter(Boolean))]), () => setOutlets([]));
  }, [load]);

  const stock = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const groups = useMemo(() => {
    const by = new Map<string, MenuItem[]>();
    for (const m of items ?? []) by.set(m.category || "Other", [...(by.get(m.category || "Other") ?? []), m]);
    return [...by];
  }, [items]);

  async function toggle(m: MenuItem) {
    try {
      const saved = await api.put<MenuItem>(`${H}/menu/${m.id}`, { ...m, available: !m.available });
      setItems((cur) => cur?.map((x) => (x.id === saved.id ? saved : x)) ?? null);
    } catch (err) {
      setError(msg(err));
    }
  }

  return (
    <div className="page hosp-page">
      <div className="page-header">
        <h1 className="page-title">Menu</h1>
        <Button variant="primary" onClick={() => setEditing("new")}>
          Add dish or drink
        </Button>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      {items && items.length === 0 ? (
        <p className="field-label">Nothing on the menu yet. Add what you sell; tick "Show on website" for your site's menu.</p>
      ) : null}
      {groups.map(([cat, list]) => (
        <section key={cat} className="hosp-area">
          <h2 className="hosp-h2">{cat}</h2>
          <ul className="hosp-list">
            {list.map((m) => (
              <li key={m.id} className="hosp-menu-row">
                <ListThumb what="menu" id={m.id} photos={m.photos} name={m.name} />
                <button type="button" className="hosp-menu-open" onClick={() => setEditing(m)}>
                  <strong>{m.name}</strong>
                  <span className="hosp-muted">
                    {[m.station === "bar" ? "Bar" : m.station === "none" ? "No ticket" : "Kitchen",
                      m.recipe.length ? `${m.recipe.length} ingredient${m.recipe.length > 1 ? "s" : ""}` : "",
                      m.cost_cents != null ? `costs ${formatMoney(m.cost_cents)}` : "",
                      portionText(portionsLeft(m.recipe, stock)),
                      m.listed ? "on website" : ""].filter(Boolean).join(" · ")}
                  </span>
                </button>
                <span className="hosp-num">{formatMoney(m.price_cents)}</span>
                <Button size="sm" variant={m.available ? "secondary" : "primary"} onClick={() => void toggle(m)}
                  aria-label={m.available ? `Mark ${m.name} finished for today` : `Put ${m.name} back on`}>
                  {m.available ? "Finished" : "Back on"}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {editing ? (
        <DishEditor
          item={editing === "new" ? null : editing}
          outlets={outlets}
          products={products}
          categories={groups.map(([c]) => c)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      ) : null}
    </div>
  );
}

function DishEditor({ item, products, categories, outlets, onClose, onSaved }: {
  outlets: string[];
  item: MenuItem | null;
  products: Product[];
  categories: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { byId: units } = useUnits();
  const settings = useOrgSettings();
  const rates = settings.tax?.rates ?? [];
  const [taxCode, setTaxCode] = useState(item?.tax_code ?? "");
  const [name, setName] = useState(item?.name ?? "");
  const [category, setCategory] = useState(item?.category ?? "");
  const [price, setPrice] = useState(item ? centsToAmountInput(item.price_cents) : "");
  const [station, setStation] = useState<MenuItem["station"]>(item?.station ?? "kitchen");
  const [description, setDescription] = useState(item?.description ?? "");
  const [listed, setListed] = useState(item?.listed ?? false);
  const [recipe, setRecipe] = useState<Ingredient[]>(item?.recipe ?? []);
  const [options, setOptions] = useState((item?.options ?? []).map((o) => ({ name: o.name, price: centsToAmountInput(o.price_cents) })));
  // Per outlet: "" = the usual price, "off" = not sold there, else a price.
  const [atOutlet, setAtOutlet] = useState<Record<string, string>>(() =>
    Object.fromEntries(outlets.map((o) => {
      const v = item?.outlet_prices?.[o];
      return [o, v === undefined ? "" : v === null ? "off" : centsToAmountInput(v)];
    })),
  );
  const [photos, setPhotos] = useState(item?.photos ?? []);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const baseUnit = (id: string) => unitLabel(units.get(byId.get(id)?.base_uom_id ?? "")) || "pc";

  function addIngredient(id: string) {
    const p = byId.get(id);
    if (!p || recipe.some((r) => r.product_id === id)) return;
    setRecipe([...recipe, { product_id: p.id, name: p.name, quantity: "1", unit_cost_cents: p.cost_cents || null }]);
    setPick("");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      name: name.trim(), category: category.trim(), price_cents: amountInputToCents(price), tax_code: taxCode,
      station, description: description.trim(), available: item?.available ?? true, listed,
      // Cost follows Inventory's latest cost for each ingredient when saved.
      recipe: recipe.map((r) => ({ ...r, unit_cost_cents: byId.get(r.product_id)?.cost_cents ?? r.unit_cost_cents })),
      options: options.filter((o) => o.name.trim()).map((o) => ({ name: o.name.trim(), price_cents: amountInputToCents(o.price || "0") })),
      outlet_prices: Object.fromEntries(
        Object.entries(atOutlet).filter(([, v]) => v !== "").map(([k, v]) => [k, v === "off" ? null : amountInputToCents(v)]),
      ),
    };
    try {
      if (item) await api.put(`${H}/menu/${item.id}`, body);
      else await api.post(`${H}/menu`, body);
      onSaved();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!item) return;
    setBusy(true);
    try {
      await api.del(`${H}/menu/${item.id}`);
      onSaved();
    } catch (err) {
      setError(msg(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={item ? item.name : "Add dish or drink"} onClose={onClose} wide>
      <form className="hosp-form" onSubmit={(e) => void save(e)}>
        {error ? <div className="error-banner" role="alert">{error}</div> : null}
        <div className="hosp-row">
          <FieldWrap label="Name" required>
            <Input autoFocus required value={name} maxLength={120} placeholder="Beef pilau" onChange={(e) => setName(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Section">
            <Input list="hosp-sections" value={category} maxLength={60} placeholder="Mains" onChange={(e) => setCategory(e.target.value)} />
            <datalist id="hosp-sections">
              {categories.map((c) => <option key={c} value={c} />)}
            </datalist>
          </FieldWrap>
          <FieldWrap label="Price" required>
            <Input required inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Tax type">
            <Select value={taxCode} onChange={(e) => setTaxCode(e.target.value)}>
              <option value="">Business default</option>
              {rates.map((r) => (
                <option key={r.code} value={r.code}>{`${r.code} · ${r.name} (${r.rate_bp / 100}%)`}</option>
              ))}
            </Select>
          </FieldWrap>
          <FieldWrap label="Ticket goes to">
            <Select value={station} onChange={(e) => setStation(e.target.value as MenuItem["station"])}>
              <option value="kitchen">Kitchen</option>
              <option value="bar">Bar</option>
              <option value="none">Nowhere (served as is)</option>
            </Select>
          </FieldWrap>
        </div>
        <FieldWrap label="Description">
          <Textarea rows={2} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
        </FieldWrap>
        <label className="hosp-check">
          <Checkbox checked={listed} onChange={(e) => setListed(e.target.checked)} /> Show on website
        </label>

        <h3 className="hosp-h3">Add-ons</h3>
        <ul className="hosp-list">
          {options.map((o, i) => (
            <li key={i} className="hosp-option-row">
              <Input aria-label="Add-on" value={o.name} maxLength={60} placeholder="Extra cheese"
                onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <Input aria-label={`Price of ${o.name || "the add-on"}`} inputMode="decimal" value={o.price} placeholder="0"
                onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
              <Button size="sm" variant="ghost" onClick={() => setOptions(options.filter((_, j) => j !== i))}>Remove</Button>
            </li>
          ))}
        </ul>
        {options.length < 20 ? (
          <Button size="sm" onClick={() => setOptions([...options, { name: "", price: "" }])}>Add an add-on</Button>
        ) : null}

        {outlets.length ? (
          <>
            <h3 className="hosp-h3">Price by outlet</h3>
            <div className="hosp-row">
              {outlets.map((o) => (
                <FieldWrap key={o} label={o}>
                  <Select value={atOutlet[o] === "" || atOutlet[o] === "off" ? atOutlet[o] : "own"}
                    onChange={(e) => setAtOutlet({ ...atOutlet, [o]: e.target.value === "own" ? price : e.target.value })}>
                    <option value="">The usual price</option>
                    <option value="own">Its own price</option>
                    <option value="off">Not sold here</option>
                  </Select>
                  {atOutlet[o] !== "" && atOutlet[o] !== "off" ? (
                    <Input aria-label={`Price at ${o}`} inputMode="decimal" value={atOutlet[o]}
                      onChange={(e) => setAtOutlet({ ...atOutlet, [o]: e.target.value })} />
                  ) : null}
                </FieldWrap>
              ))}
            </div>
          </>
        ) : null}

        {item ? <Photos what="menu" id={item.id} name={item.name} photos={photos} onChange={setPhotos} /> : null}

        <h3 className="hosp-h3">What one serving uses</h3>
        {products.length === 0 ? (
          <p className="field-label">Add your ingredients and drinks as products in Inventory to take stock with each sale.</p>
        ) : (
          <>
            <ul className="hosp-list">
              {recipe.map((r, i) => (
                <li key={r.product_id} className="hosp-recipe-row">
                  <span>
                    {byId.get(r.product_id)?.name ?? r.name}
                    {byId.get(r.product_id) && !byId.get(r.product_id)!.track_inventory ? (
                      <small className="hosp-warn"> Stock isn't counted for this product: turn on Track stock in Inventory.</small>
                    ) : byId.get(r.product_id) && !byId.get(r.product_id)!.cost_cents ? (
                      <small className="hosp-warn"> No cost in Inventory: the dish's cost can't be booked.</small>
                    ) : null}
                  </span>
                  <Input aria-label={`How much ${r.name}`} inputMode="decimal" value={r.quantity}
                    onChange={(e) => setRecipe(recipe.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
                  <span className="hosp-muted">{baseUnit(r.product_id)}</span>
                  <Button size="sm" variant="ghost" onClick={() => setRecipe(recipe.filter((_, j) => j !== i))}>Remove</Button>
                </li>
              ))}
            </ul>
            <FieldWrap label="Add an ingredient" hint="In the product's stock unit: 0.25 for a quarter kilo, 0.025 for a tot from a litre.">
              <Select value={pick} onChange={(e) => addIngredient(e.target.value)}>
                <option value="">Pick from Inventory…</option>
                {products.filter((p) => !recipe.some((r) => r.product_id === p.id)).map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </FieldWrap>
          </>
        )}
        <div className="hosp-inline">
          <Button type="submit" variant="primary" busy={busy}>Save</Button>
          {item ? <Button variant="ghost" disabled={busy} onClick={() => void remove()}>Delete</Button> : null}
        </div>
      </form>
    </Modal>
  );
}

/** "12 servings in stock" / "out of stock" for the menu list; "" when the recipe isn't counted. */
function portionText(left: number | null): string {
  if (left === null) return "";
  if (left === 0) return "out of stock";
  return `${left} ${left === 1 ? "serving" : "servings"} in stock`;
}
