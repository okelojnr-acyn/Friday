import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { fetchProductCatalog, type Product } from "../../lib/inventory";
import { formatMoney } from "../../lib/orgSettings";
import { FEW_PORTIONS, H, minutesSince, msg, payAtTill, portionsLeft, promisedIngredients, readyToServe, type Booking, type MenuItem, type Order, type OrderLine, type Table, type TillBill } from "../../lib/hospitality";
import { Button } from "../../ui/Button";
import { FieldWrap, Input, Select } from "../../ui/Field";
import { Modal } from "../../ui/Modal";
import "./hospitality.css";

/** Hospitality > Tables: the floor, each table's open bill, and takeaways.
 * Tap a table to open its bill, ring up dishes, send them to the kitchen,
 * then take payment at the till or charge it to a guest's room. */
export function TablesPage() {
  const [tables, setTables] = useState<Table[] | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  // Ingredient stock for "N left" / "Sold out"; empty without Inventory (dishes stay on).
  const [stock, setStock] = useState<Map<string, Product>>(new Map());
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([api.get<Table[]>(`${H}/tables`), api.get<Order[]>(`${H}/orders`), api.get<MenuItem[]>(`${H}/menu`)])
      .then(([t, o, m]) => {
        setTables(t);
        setOrders(o);
        setMenu(m);
      })
      .catch((err) => setError(err instanceof ApiError && err.status === 404 ? "Update Friday to use Hospitality." : msg(err)));
    fetchProductCatalog().then((ps) => setStock(new Map(ps.map((p) => [p.id, p]))), () => {});
  }, []);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 20_000); // other waiters' bills
    return () => window.clearInterval(t);
  }, [load]);

  async function start(body: { kind: "table" | "takeaway"; table_id?: string }) {
    setError(null);
    try {
      const o = await api.post<Order>(`${H}/orders`, body);
      setOrders((cur) => [...cur, o]);
      setOpen(o.id);
    } catch (err) {
      setError(msg(err));
    }
  }

  const areas = useMemo(() => {
    const by = new Map<string, Table[]>();
    for (const t of tables ?? []) {
      const where = [t.outlet, t.area].filter(Boolean).join(" · ") || "Tables";
      by.set(where, [...(by.get(where) ?? []), t]);
    }
    return [...by];
  }, [tables]);
  const takeaways = orders.filter((o) => o.kind === "takeaway");
  const current = orders.find((o) => o.id === open) ?? null;

  return (
    <div className="page hosp-page">
      <div className="page-header">
        <h1 className="page-title">Tables</h1>
        <div className="hosp-inline">
          <Button onClick={() => void start({ kind: "takeaway" })}>New takeaway</Button>
          <Button variant="primary" onClick={() => setAdding(true)}>
            Add table
          </Button>
        </div>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      {!tables && !error ? <p className="field-label">Loading…</p> : null}
      {tables && tables.length === 0 ? (
        <p className="field-label">No tables yet. Add your tables (by area, like Inside or Terrace), then tap one to start a bill.</p>
      ) : null}
      {menu.length === 0 && tables ? <p className="field-label">Add dishes and drinks in Menu first.</p> : null}

      {areas.map(([area, list]) => (
        <section key={area} className="hosp-area">
          <h2 className="hosp-h2">{area}</h2>
          <ul className="hosp-tables">
            {list.map((t) => {
              const bills = orders.filter((o) => o.table_id === t.id);
              const total = bills.reduce((s, o) => s + o.total_cents, 0);
              const oldest = bills[0];
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    className={`hosp-table${bills.length ? " is-busy" : ""}`}
                    onClick={() => (oldest ? setOpen(oldest.id) : void start({ kind: "table", table_id: t.id }))}
                    aria-label={bills.length ? `Table ${t.name}, open bill ${formatMoney(total)}` : `Table ${t.name}, free: start a bill`}
                  >
                    <strong>{t.name}</strong>
                    <span className="hosp-muted">{bills.length ? formatMoney(total) : `${t.seats} seats`}</span>
                    {oldest ? <span className="hosp-muted">{minutesSince(oldest.opened_at)} min</span> : <span className="hosp-muted">Free</span>}
                    {bills.some((o) => readyToServe(o.lines)) ? (
                      <span className="hosp-ready">{`${bills.reduce((n, o) => n + readyToServe(o.lines), 0)} ready to serve`}</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {takeaways.length ? (
        <section className="hosp-area">
          <h2 className="hosp-h2">Takeaway</h2>
          <ul className="hosp-tables">
            {takeaways.map((o) => (
              <li key={o.id}>
                <button type="button" className="hosp-table is-busy" onClick={() => setOpen(o.id)}>
                  <strong>{o.label || "Takeaway"}</strong>
                  <span className="hosp-muted">{formatMoney(o.total_cents)}</span>
                  <span className="hosp-muted">{minutesSince(o.opened_at)} min</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {current ? (
        <BillPanel
          order={current}
          menu={menu}
          stock={stock}
          promised={promisedIngredients(orders, menu)}
          tables={tables ?? []}
          onChange={(o) => setOrders((cur) => (o.status === "open" ? cur.map((x) => (x.id === o.id ? o : x)) : cur.filter((x) => x.id !== o.id)))}
          onSplit={(o) => setOrders((cur) => [...cur, o])}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {adding ? <AddTable onClose={() => setAdding(false)} onAdded={(t) => setTables((cur) => [...(cur ?? []), t])} /> : null}
    </div>
  );
}

function lineState(l: OrderLine): string {
  if (l.voided_at) return `Taken off: ${l.void_reason}`;
  if (l.station === "none") return "";
  if (l.served_at) return "Served";
  if (l.ready_at) return "Ready: take it to the table";
  if (l.sent_at) return "In the kitchen";
  return "New";
}

/** A dish's price where this bill is; null when that outlet doesn't sell it. */
export function priceAt(m: MenuItem, outlet: string): number | null {
  const own = m.outlet_prices ?? {};
  return outlet && outlet in own ? own[outlet] ?? null : m.price_cents;
}

function BillPanel({ order, menu, stock, promised, tables, onChange, onSplit, onClose }: {
  order: Order;
  menu: MenuItem[];
  stock: Map<string, Product>;
  promised: Map<string, number>;
  tables: Table[];
  onChange: (o: Order) => void;
  onSplit: (o: Order) => void;
  onClose: () => void;
}) {
  const [choosing, setChoosing] = useState<MenuItem | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [splitting, setSplitting] = useState<string[] | null>(null);
  const [cat, setCat] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<OrderLine | "bill" | null>(null);
  const [reason, setReason] = useState("");
  const [charging, setCharging] = useState(false);
  const [guests, setGuests] = useState<Booking[] | null>(null);

  const cats = [...new Set(menu.filter((m) => m.available).map((m) => m.category || "Other"))];
  const outlet = order.outlet ?? "";
  const shown = menu.filter((m) => m.available && priceAt(m, outlet) !== null && (!cat || (m.category || "Other") === cat));
  const fresh = order.lines.filter((l) => !l.sent_at && !l.voided_at).length;
  const live = order.lines.filter((l) => !l.voided_at);

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(msg(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  const add = (m: MenuItem, options: string[] = []) =>
    run(async () => {
      onChange(await api.post<Order>(`${H}/orders/${order.id}/lines`, { menu_item_id: m.id, quantity: 1, note: note.trim(), options }));
      setNote("");
      setChoosing(null);
      setPicked([]);
    });
  // A dish with add-ons asks which ones first.
  const tap = (m: MenuItem) => (m.options?.length ? setChoosing(m) : void add(m));
  const split = (ids: string[]) =>
    run(async () => {
      onSplit(await api.post<Order>(`${H}/orders/${order.id}/split`, { line_ids: ids }));
      onChange(await api.get<Order>(`${H}/orders/${order.id}`));
      setSplitting(null);
    });
  const send = () => run(async () => onChange(await api.post<Order>(`${H}/orders/${order.id}/send`)));
  const setQty = (l: OrderLine, quantity: number) =>
    run(async () => onChange(await api.patch<Order>(`${H}/orders/${order.id}/lines/${l.id}`, { quantity })));
  const served = (l: OrderLine) =>
    run(async () => {
      await api.post(`${H}/lines/${l.id}/served`);
      onChange(await api.get<Order>(`${H}/orders/${order.id}`));
    });
  const patch = (body: object) => run(async () => onChange(await api.patch<Order>(`${H}/orders/${order.id}`, body)));
  const takePayment = () => run(async () => payAtTill(await api.get<TillBill>(`${H}/orders/${order.id}/bill`)));
  async function remove(l: OrderLine) {
    if (l.sent_at && l.station !== "none") {
      setVoiding(l);
      return;
    }
    await run(async () => onChange(await api.del<Order>(`${H}/orders/${order.id}/lines/${l.id}`)));
  }
  async function confirmVoid(e: FormEvent) {
    e.preventDefault();
    const target = voiding;
    await run(async () => {
      if (target === "bill") {
        onChange(await api.post<Order>(`${H}/orders/${order.id}/void`, { reason: reason.trim() }));
        onClose();
      } else if (target) {
        onChange(await api.del<Order>(`${H}/orders/${order.id}/lines/${target.id}?reason=${encodeURIComponent(reason.trim())}`));
      }
      setVoiding(null);
      setReason("");
    });
  }
  async function openCharge() {
    setCharging(true);
    const all = await run(() => api.get<Booking[]>(`${H}/bookings`));
    setGuests((all ?? []).filter((b) => b.status === "in_house"));
  }
  const charge = (b: Booking) =>
    run(async () => {
      onChange(await api.post<Order>(`${H}/orders/${order.id}/charge`, { booking_id: b.id }));
      onClose();
    });

  const title = order.table_name ? `Table ${order.table_name}` : order.label || "Takeaway";
  return (
    <Modal title={title} onClose={onClose} wide>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      <div className="hosp-bill">
        <div className="hosp-picker">
          <div className="hosp-inline" role="group" aria-label="Menu sections">
            {["", ...cats].map((c) => (
              <Button key={c || "all"} size="sm" className="btn-pill" variant={cat === c ? "primary" : "secondary"} aria-pressed={cat === c} onClick={() => setCat(c)}>
                {c || "All"}
              </Button>
            ))}
          </div>
          <FieldWrap label="Note for the next dish">
            <Input value={note} maxLength={200} placeholder="No onions, well done" onChange={(e) => setNote(e.target.value)} />
          </FieldWrap>
          <ul className="hosp-menu-grid">
            {shown.map((m) => {
              const left = portionsLeft(m.recipe, stock, promised);
              return (
                <li key={m.id}>
                  <button type="button" className="hosp-dish" disabled={busy || left === 0} onClick={() => tap(m)}>
                    <span>{m.name}</span>
                    <span className="hosp-muted hosp-num">{formatMoney(priceAt(m, outlet) ?? 0)}</span>
                    {left !== null && left < FEW_PORTIONS ? (
                      <span className={`hosp-left${left === 0 ? " is-out" : ""}`}>{left === 0 ? "Sold out" : `${left} left`}</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="hosp-lines">
          <ul>
            {order.lines.map((l) => (
              <li key={l.id} className={l.voided_at ? "is-void" : splitting?.includes(l.id) ? "is-picked" : ""}>
                {splitting && !l.voided_at ? (
                  <input type="checkbox" className="hosp-pick" aria-label={`Move ${l.name} to a new bill`} checked={splitting.includes(l.id)}
                    onChange={(e) => setSplitting(e.target.checked ? [...splitting, l.id] : splitting.filter((x) => x !== l.id))} />
                ) : (
                  <span className="hosp-num">{l.quantity}×</span>
                )}
                <span>
                  {l.name}
                  {l.note ? <em className="hosp-muted"> · {l.note}</em> : null}
                  <small className="hosp-muted hosp-state">{lineState(l)}</small>
                </span>
                <span className="hosp-num">{formatMoney(l.price_cents * l.quantity)}</span>
                {!l.voided_at ? (
                  <span className="hosp-line-actions">
                    {!l.sent_at && l.station !== "none" ? (
                      <>
                        <Button size="sm" variant="ghost" disabled={busy || l.quantity <= 1} aria-label={`One fewer ${l.name}`} onClick={() => void setQty(l, l.quantity - 1)}>
                          −
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} aria-label={`One more ${l.name}`} onClick={() => void setQty(l, l.quantity + 1)}>
                          +
                        </Button>
                      </>
                    ) : null}
                    {l.ready_at && !l.served_at && l.served_at !== undefined && l.station !== "none" ? (
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => void served(l)}>
                        Served
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" disabled={busy} aria-label={`Take ${l.name} off`} onClick={() => void remove(l)}>
                      Remove
                    </Button>
                  </span>
                ) : <span />}
              </li>
            ))}
          </ul>
          {live.length === 0 ? <p className="field-label">Tap dishes to add them.</p> : null}
          {splitting ? (
            <div className="hosp-inline">
              <Button variant="primary" disabled={busy || splitting.length === 0 || splitting.length >= live.length} onClick={() => void split(splitting)}>
                {`Move ${splitting.length} to a new bill`}
              </Button>
              <Button variant="ghost" onClick={() => setSplitting(null)}>Cancel</Button>
            </div>
          ) : live.length > 1 ? (
            <Button size="sm" variant="ghost" onClick={() => setSplitting([])}>Split the bill</Button>
          ) : null}
          <dl className="hosp-totals">
            <dt>Subtotal</dt>
            <dd className="hosp-num">{formatMoney(order.subtotal_cents)}</dd>
            {order.service_cents ? (
              <>
                <dt>Service {order.service_bp / 100}%</dt>
                <dd className="hosp-num">{formatMoney(order.service_cents)}</dd>
              </>
            ) : null}
            <dt><strong>Total</strong></dt>
            <dd className="hosp-num"><strong>{formatMoney(order.total_cents)}</strong></dd>
          </dl>
          <div className="hosp-inline">
            <Button variant="primary" disabled={busy || fresh === 0} onClick={() => void send()}>
              {fresh ? `Send ${fresh} to kitchen` : "Send to kitchen"}
            </Button>
            <Button variant="primary" disabled={busy || live.length === 0} onClick={() => void takePayment()}>
              Take payment
            </Button>
            <Button disabled={busy || live.length === 0} onClick={() => void openCharge()}>
              Charge to room
            </Button>
          </div>
          <div className="hosp-inline">
            <FieldWrap label="Table">
              <Select value={order.table_id ?? ""} onChange={(e) => e.target.value && void patch({ table_id: e.target.value })}>
                <option value="">Takeaway</option>
                {tables.map((t) => (
                  <option key={t.id} value={t.id}>{`${t.area ? `${t.area} ` : ""}${t.name}`}</option>
                ))}
              </Select>
            </FieldWrap>
            <FieldWrap label="Guests">
              <Input type="number" min={1} max={500} value={order.guests} onChange={(e) => Number(e.target.value) >= 1 && void patch({ guests: Number(e.target.value) })} />
            </FieldWrap>
            <FieldWrap label="Service %">
              <Select value={String(order.service_bp)} onChange={(e) => void patch({ service_bp: Number(e.target.value) })}>
                {[0, 500, 1000, 1500].map((bp) => (
                  <option key={bp} value={bp}>{bp ? `${bp / 100}%` : "None"}</option>
                ))}
              </Select>
            </FieldWrap>
            <Button variant="ghost" disabled={busy} onClick={() => setVoiding("bill")}>
              Void bill
            </Button>
          </div>
        </div>
      </div>

      {voiding ? (
        <Modal title={voiding === "bill" ? "Void this bill" : `Take off ${voiding.name}`} onClose={() => setVoiding(null)}>
          <form className="hosp-form" onSubmit={(e) => void confirmVoid(e)}>
            <FieldWrap label="Why?" required={voiding !== "bill" || order.lines.some((l) => l.sent_at && !l.voided_at)}>
              <Input autoFocus value={reason} maxLength={200} placeholder="Guest changed their mind" onChange={(e) => setReason(e.target.value)} />
            </FieldWrap>
            <p className="field-label">The kitchen has seen it, so it stays on the bill crossed out with your reason.</p>
            <Button type="submit" variant="primary" busy={busy}>
              {voiding === "bill" ? "Void bill" : "Take it off"}
            </Button>
          </form>
        </Modal>
      ) : null}
      {choosing ? (
        <Modal title={choosing.name} onClose={() => setChoosing(null)}>
          <div className="hosp-form">
            {choosing.options?.map((o) => (
              <label key={o.name} className="hosp-check">
                <input type="checkbox" checked={picked.includes(o.name)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, o.name] : picked.filter((x) => x !== o.name))} />
                {o.name}
                {o.price_cents ? <span className="hosp-muted hosp-num"> +{formatMoney(o.price_cents)}</span> : null}
              </label>
            ))}
            <Button variant="primary" busy={busy} onClick={() => void add(choosing, picked)}>
              {`Add for ${formatMoney((priceAt(choosing, outlet) ?? 0) + (choosing.options ?? []).filter((o) => picked.includes(o.name)).reduce((s, o) => s + o.price_cents, 0))}`}
            </Button>
          </div>
        </Modal>
      ) : null}
      {charging ? (
        <Modal title="Charge to which room?" onClose={() => setCharging(false)}>
          {guests === null ? <p className="field-label">Loading…</p> : null}
          {guests?.length === 0 ? <p className="field-label">No guest is checked in right now.</p> : null}
          <ul className="hosp-list">
            {guests?.map((b) => (
              <li key={b.id}>
                <Button disabled={busy} onClick={() => void charge(b)}>{`Room ${b.room_name}: ${b.guest_name}`}</Button>
              </li>
            ))}
          </ul>
        </Modal>
      ) : null}
    </Modal>
  );
}

function AddTable({ onClose, onAdded }: { onClose: () => void; onAdded: (t: Table) => void }) {
  const [name, setName] = useState("");
  const [area, setArea] = useState("");
  const [seats, setSeats] = useState("4");
  const [outlet, setOutlet] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onAdded(await api.post<Table>(`${H}/tables`, { name: name.trim(), area: area.trim(), seats: Number(seats) || 4, outlet: outlet.trim() }));
      setName("");
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Add a table" onClose={onClose}>
      <form className="hosp-form" onSubmit={(e) => void save(e)}>
        {error ? <div className="error-banner" role="alert">{error}</div> : null}
        <div className="hosp-row">
          <FieldWrap label="Table" required>
            <Input autoFocus required value={name} maxLength={40} placeholder="4" onChange={(e) => setName(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Area">
            <Input value={area} maxLength={60} placeholder="Terrace" onChange={(e) => setArea(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Seats">
            <Input type="number" min={1} max={100} value={seats} onChange={(e) => setSeats(e.target.value)} />
          </FieldWrap>
          <FieldWrap label="Outlet" hint="Only if prices differ here: Bar, Pool bar.">
            <Input value={outlet} maxLength={60} placeholder="Restaurant" onChange={(e) => setOutlet(e.target.value)} />
          </FieldWrap>
        </div>
        <p className="field-label">Saved tables stay here; add the next one or close.</p>
        <Button type="submit" variant="primary" busy={busy}>
          Add table
        </Button>
      </form>
    </Modal>
  );
}
