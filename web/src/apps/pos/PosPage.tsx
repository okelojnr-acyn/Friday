import { useEffect, useMemo, useRef, useState } from "react";
import init, { PosCart, PosOfflineQueue } from "./engine/friday_pos_engine";
import { api, ApiError } from "../../lib/api";
import { onConnection } from "../../lib/connection";
import { syncRetryMs } from "./syncRetry";
import { startTillTour, TillTour } from "./TillTour";
import { useAuth } from "../../lib/auth";
import { shortWarning, type Product } from "../../lib/inventory";
import { lookupCode, savedCatalog, syncCatalog } from "../../lib/posCatalog";
import { formatMoney, useOrgSettings } from "../../lib/orgSettings";
import type { PosRegister, PosShift } from "../../lib/posApi";
import { listIntegrations } from "../../lib/integrations";
import { hasSms, textReceipt } from "../../lib/sms";
import {
  cancelPosSale,
  offeredMethods,
  pollPosSaleStatus,
  startPaystackPosPayment,
  startFlowPosPayment,
  type FlowTill,
  startPesapalPosPayment,
} from "../../lib/pos";
import { useBarcodeScanner } from "../../lib/useBarcodeScanner";
import { Avatar } from "../../ui/Avatar";
import { Icon } from "../../ui/Icon";
import { initials } from "../../ui/resource/fieldFormat";
import { chooseSerialDrawer, drawerMode, openDrawer, serialSupported, setDrawerMode, type DrawerMode } from "./drawer";
import { PosNumpad } from "./PosNumpad";
import { PosPayment, type OnlineMethod, type Tender } from "./PosPayment";
import { OnlinePayment } from "./OnlinePayment";
import { kePhoneDigits } from "./phone";
import { printReceipt, type Receipt, type ReceiptEtims } from "./receipt";
import { addDevice, connectedRoles, devicesSupported, kickViaPrinter, onDevicesChange, paperCols, printDirect, printTextDirect, readWeight, setPaperCols, type DeviceRole } from "./devices";
import { storedReceipt } from "./ReturnsPanel";

interface TillJob {
  id: string;
  kind: "print_receipt" | "print_text" | "open_drawer";
  payload: Record<string, unknown>;
}
import { BuyerPin, type Buyer } from "./BuyerPin";
import { lineTotalCents, tillTotals, type TaxableLine } from "./tax";
import { fmtQty, unitLabel, useUnits } from "../../lib/units";
import { ProductTile, VariantPicker } from "./ProductTile";
import { DishOptions, DishTile, dishLineText, dishPrice, portionsOf, useTillMenu } from "./DishTile";
import { H, type MenuItem, type TillBill } from "../../lib/hospitality";
import { ProductEditor } from "../inventory/ProductEditor";
import { ReturnsPanel } from "./ReturnsPanel";
import { Handover } from "./Handover";
import { OverrideApproval } from "./OverrideApproval";
import { overridesNeedingApproval } from "./overrides";
import { PayOut, useTillPayouts } from "./PayOut";
import { categoryTint } from "../../lib/productImages";
import { takeTillBill } from "../../lib/hospitality";

interface CartLine {
  description: string;
  quantity: number;
  unit_price_cents: number;
  product_id: string | null;
  discount_bp: number;
  unit_cost_cents: number | null;
}


interface Sale {
  client_sale_id: string;
  /** A Hospitality bill (a table, a stay) this sale pays; it closes there. */
  bill_ref?: string;
  lines: (CartLine & { [extra: string]: unknown })[];
  currency: string;
  method: string;
  amount_cents: number;
  created_at_ms: number;
  payments?: { method: string; amount_cents: number }[];
  shift_id?: string;
  buyer_pin?: string;
  buyer_name?: string;
  prices_include_tax?: boolean;
}

type ShelfProduct = Product;

const QUEUE_STORAGE_KEY = "friday.pos.offline_queue";

/** The till's own receipt printer when one is set up (no print window; it
 * also kicks the drawer), otherwise the browser's print. */
async function printAnyway(receipt: Receipt, kick: boolean): Promise<void> {
  try {
    if (await printDirect(receipt, kick)) return;
  } catch {
    // the device is busy or unplugged: fall back to the print window
  }
  printReceipt(receipt);
}
const PRINTER_OFFER_KEY = "friday.pos.printer_offer";
// Tiles drawn before "Show more" (thousands made every keystroke slow).
const SHELF_PAGE = 120;

/** The selling screen (owner's reference, 2026-11-15): the order with its
 * keypad on the left, the shelf on the right, payment full-screen. All
 * money maths stays in pos-engine (Rust/WASM); this is the register
 * around it. Sales carry the open shift, so each till's drawer count is
 * its own. */
export function PosPage({
  register,
  shift,
  onCloseRegister,
  onSwitchTill,
  onClockOut,
  onSwitchCashier,
  onPinSettings,
  onPendingChange,
}: {
  register: PosRegister | null;
  shift: PosShift;
  onCloseRegister: () => void;
  onSwitchTill: () => void;
  onClockOut: () => void;
  onSwitchCashier: () => void;
  onPinSettings: () => void;
  onPendingChange: (n: number) => void;
}) {
  const { session } = useAuth();
  const settings = useOrgSettings();
  const inclusive = settings.prices_include_tax;
  // VAT is worked out per line here (tax.ts), by each product's tax type;
  // the engine keeps the order and its discounts.
  const engineRate = 0;

  const [ready, setReady] = useState(false);
  const cartRef = useRef<PosCart | null>(null);
  const queueRef = useRef<PosOfflineQueue | null>(null);
  const [lines, setLines] = useState<CartLine[]>([]);
  const [buyer, setBuyer] = useState<Buyer | null>(null);
  // Units: a product is sold in its sales unit (a kilo, a crate); stock
  // comes off in base units (sales_factor each).
  const { byId: unitById } = useUnits();
  const salesUnitOf = (p: Product | undefined) => (p ? unitById.get(p.sales_uom_id ?? "") : undefined);
  const [products, setProducts] = useState<ShelfProduct[]>([]);
  const [shelfError, setShelfError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  // A restaurant's till: the menu's dishes (Hospitality), or the shop's items.
  const menu = useTillMenu();
  const [shelfMode, setShelfMode] = useState<"menu" | "shop">("menu");
  const onMenu = !!menu && shelfMode === "menu";
  const [dishOpen, setDishOpen] = useState<MenuItem | null>(null);
  const [placing, setPlacing] = useState(false);
  // The order's dish lines, by their text: what Hospitality is told at Payment.
  const dishRef = useRef(new Map<string, { menu_item_id: string; options: string[]; tax_code: string }>());
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  // Who is at the till, by name (an email's letters read as "OK").
  const [myName, setMyName] = useState("");
  useEffect(() => {
    api
      .get<{ full_name?: string }>("/auth/me")
      .then((me) => setMyName((me.full_name ?? "").trim()))
      .catch(() => undefined);
  }, [session?.token]);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<number | null>(null);
  const [mode, setMode] = useState<"qty" | "discount" | "price">("qty");
  const [buffer, setBuffer] = useState("");
  const [view, setView] = useState<"order" | "returns">("order");
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState<{ change: number; total: number; drawer: string; receipt?: Receipt } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const payouts = useTillPayouts();
  const [payingOut, setPayingOut] = useState(false);
  const [handingOver, setHandingOver] = useState(false);
  // A manager's OK for this order's price cuts and big discounts, kept for
  // exactly the changes it saw (any later change asks again).
  const [approval, setApproval] = useState<{ key: string; token: string } | null>(null);
  const [approving, setApproving] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  // A table's or guest's bill handed over by Hospitality's "Take payment".
  const [bill, setBill] = useState<{ ref: string; title: string; tax: Map<string, string> } | null>(null);
  const [customName, setCustomName] = useState("");
  const [customPrice, setCustomPrice] = useState("");
  const [drawer, setDrawer] = useState<DrawerMode>(drawerMode());
  // A sale waiting on a gateway that confirms it (Paystack or Pesapal).
  const [onlineFlow, setOnlineFlow] = useState<{
    provider: "Paystack" | "Pesapal" | "Flow";
    /** USDC through Flow: the QR, exact coin amount and network shown. */
    crypto?: FlowTill;
    invoiceId: string;
    status: "starting" | "pending" | "paid" | "void";
    /** The M-Pesa prompt went to this number (9 digits after +254). */
    phone?: string;
    /** The till's own part of a split, and what's left for the gateway. */
    tenders: Tender[];
    amountCents: number;
    redirectUrl?: string;
    /** Cash etc. to hand back after a split sale is cancelled. */
    returned?: number;
    error?: string;
    /** The order as it was sent, for the receipt once it's paid. */
    sold: { lines: typeof lines; totals: typeof totals; buyer: typeof buyer; number: string };
  } | null>(null);

  async function cancelOnline() {
    if (!onlineFlow) return;
    try {
      const r = await cancelPosSale(onlineFlow.invoiceId);
      if (r.status === "paid") return finishOnline(onlineFlow);
      setOnlineFlow((cur) => (cur ? { ...cur, status: "void", returned: r.returned_cents, error: undefined } : cur));
    } catch (err) {
      setOnlineFlow((cur) =>
        cur ? { ...cur, error: err instanceof ApiError ? err.message : "Could not cancel the sale" } : cur,
      );
    }
  }

  // Resend = the old prompt is cancelled (checked with Paystack first, so
  // a payment that did go through is kept) and a new one goes out.
  async function resendOnline() {
    if (!onlineFlow) return;
    const { provider, tenders, phone, invoiceId, status } = onlineFlow;
    if (status === "pending") {
      try {
        const r = await cancelPosSale(invoiceId);
        if (r.status === "paid") return finishOnline(onlineFlow);
      } catch (err) {
        setOnlineFlow((cur) =>
          cur ? { ...cur, error: err instanceof ApiError ? err.message : "Could not resend" } : cur,
        );
        return;
      }
    }
    await payOnline(provider, tenders, phone);
  }

  // Paid online: the cart is done; same "Paid" screen and receipt as cash.
  async function finishOnline(flow: NonNullable<typeof onlineFlow>) {
    const tillPart = flow.tenders.reduce((s2, t) => s2 + t.cents, 0);
    const payments: Tender[] = [
      ...flow.tenders,
      { method: flow.phone ? "mpesa" : flow.provider.toLowerCase(), cents: flow.amountCents },
    ];
    let drawerNote = "";
    if (flow.tenders.some((t) => t.method === "cash")) {
      try {
        drawerNote = (await openDrawer()) ? "Drawer open" : drawer === "printer" && devs.printer ? "Drawer opens with the receipt" : "";
      } catch (err) {
        drawerNote = err instanceof Error ? err.message : "The drawer didn't open";
      }
    }
    const receipt = buildReceipt(flow.sold.lines, flow.sold.totals, payments, 0, flow.sold.number, flow.sold.buyer);
    cartRef.current?.clear();
    setSelected(null);
    setBuffer("");
    refreshCart();
    setBuyer(null);
    setOnlineFlow(null);
    setPaid({ change: 0, total: tillPart + flow.amountCents, drawer: drawerNote, receipt });
  }
  const [connected, setConnected] = useState<string[]>([]);
  // The paid screen's "SMS receipt" (only when SMS is connected).
  const [receiptPhone, setReceiptPhone] = useState("");
  const [smsNote, setSmsNote] = useState<string | null>(null);
  const [smsBusy, setSmsBusy] = useState(false);

  async function smsReceipt(number: string) {
    setSmsBusy(true);
    setError(null);
    try {
      setSmsNote(`Receipt texted to ${(await textReceipt(number, receiptPhone.trim())).sent_to}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not text the receipt");
    } finally {
      setSmsBusy(false);
    }
  }

  useEffect(() => {
    listIntegrations()
      .then((rows) => setConnected(rows.map((r) => r.provider)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    init().then(() => {
      const stored = localStorage.getItem(QUEUE_STORAGE_KEY);
      queueRef.current = stored ? PosOfflineQueue.restore_json(stored) : new PosOfflineQueue();
      setPendingCount(queueRef.current.len());
      setReady(true);
    });
  }, []);

  // The catalogue: the till's saved copy at once (also offline), then only
  // what changed, again every minute (stock sold at other tills).
  // The till's devices (devices.ts): found again by themselves when plugged in.
  const [devs, setDevs] = useState<Record<DeviceRole, boolean>>({ printer: false, scale: false });
  const [paper, setPaper] = useState(paperCols());
  // "Connect your receipt printer" shows on the Paid screen until it is used or dismissed, once per till.
  const [printerOffer, setPrinterOffer] = useState(() => {
    try {
      return localStorage.getItem(PRINTER_OFFER_KEY) !== "done";
    } catch {
      return false;
    }
  });
  const closePrinterOffer = () => {
    setPrinterOffer(false);
    try {
      localStorage.setItem(PRINTER_OFFER_KEY, "done");
    } catch {
      // private window: it just shows again next time
    }
  };
  useEffect(() => {
    const refresh = () => void connectedRoles().then(setDevs);
    refresh();
    return onDevicesChange(refresh);
  }, []);
  // Jobs for this till (Guss on Telegram can't reach the PC's devices; the
  // till does it): reprint a receipt, print a note, open the drawer.
  const jobCtx = useRef({ settings, flash });
  jobCtx.current = { settings, flash };
  useEffect(() => {
    if (!register) return;
    let busy = false;
    const tick = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const jobs = await api.get<TillJob[]>(`/api/invoicing/pos/registers/${register.id}/jobs`);
        for (const j of jobs) {
          let ok = true;
          let error = "";
          try {
            if (j.kind === "print_receipt") {
              await printAnyway(await storedReceipt(String(j.payload.number ?? ""), jobCtx.current.settings), false);
            } else if (j.kind === "print_text") {
              if (!(await printTextDirect(String(j.payload.text ?? "")))) throw new Error("no receipt printer connected to this till");
            } else if (!(await openDrawer()) && !(await kickViaPrinter())) {
              throw new Error("no drawer connected to this till");
            }
            jobCtx.current.flash(j.kind === "open_drawer" ? "Drawer opened from Guss" : "Printed from Guss");
          } catch (e) {
            ok = false;
            error = e instanceof Error ? e.message : "failed";
          }
          await api.post(`/api/invoicing/pos/jobs/${j.id}/done`, { ok, error: error.slice(0, 300) }).catch(() => {});
        }
      } catch {
        // offline, or a Friday without till jobs yet: try again next tick
      } finally {
        busy = false;
      }
    };
    const t = setInterval(() => void tick(), 5000);
    return () => clearInterval(t);
  }, [register]);
  const sinceRef = useRef<string | null>(null);
  const productsRef = useRef<ShelfProduct[]>([]);
  productsRef.current = products;
  useEffect(() => {
    const org = session?.orgId;
    if (!org) return;
    let live = true;
    const sync = (cur: ShelfProduct[]) =>
      syncCatalog(org, cur, sinceRef.current)
        .then((s) => {
          if (!live) return;
          sinceRef.current = s.since;
          setProducts(s.products as ShelfProduct[]);
          setShelfError("");
        })
        .catch((err) => {
          if (live && !cur.length) setShelfError(err instanceof ApiError ? err.message : "Couldn't load the products; check the connection");
        });
    void savedCatalog(org).then((saved) => {
      if (!live) return;
      if (saved) {
        sinceRef.current = saved.since;
        setProducts(saved.products as ShelfProduct[]);
      }
      void sync((saved?.products ?? []) as ShelfProduct[]);
    });
    const timer = window.setInterval(() => void sync(productsRef.current), 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [session?.orgId]);

  // The cart follows the org's tax rule; when the settings arrive the
  // order is carried over into a cart with the right rate.
  useEffect(() => {
    if (!ready) return;
    const old = cartRef.current ? (JSON.parse(cartRef.current.lines_json()) as CartLine[]) : [];
    cartRef.current = new PosCart(BigInt(engineRate));
    rebuildCart(old);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, engineRate]);

  // A product's tax type; a bill's line keeps the dish's own (by its text,
  // which the bill made unique enough: the same dish has the same type).
  const taxCodeOf = (l: TaxableLine) =>
    l.product_id
      ? (byId.get(l.product_id)?.tax_code ?? "")
      : (bill?.tax.get(l.description ?? "") ?? dishRef.current.get(l.description ?? "")?.tax_code ?? "");
  // Hospitality's "Take payment": its bill becomes this order (an empty till only).
  useEffect(() => {
    if (!ready || !cartRef.current) return;
    const waiting = takeTillBill();
    if (!waiting) return;
    if (lines.length) return flash("Finish this order first; then take the bill's payment again");
    const cart = cartRef.current;
    waiting.lines.forEach((l) => cart.add_line(l.description, l.quantity, BigInt(l.unit_price_cents), undefined, undefined));
    refreshCart();
    setBill({ ref: waiting.bill_ref, title: waiting.title, tax: new Map(waiting.lines.map((l) => [l.description, l.tax_code || ""])) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, engineRate]);
  // An emptied order isn't that bill any more.
  useEffect(() => {
    if (lines.length === 0) {
      setBill(null);
      dishRef.current.clear();
    }
  }, [lines.length]);

  useEffect(() => onPendingChange(pendingCount), [pendingCount, onPendingChange]);

  function refreshCart() {
    const cart = cartRef.current;
    if (!cart) return;
    setLines(JSON.parse(cart.lines_json()));
  }

  /** pos-engine has append/remove/clear only, so editing a line rebuilds
   * the cart and reapplies each line's discount. */
  function rebuildCart(newLines: CartLine[]) {
    const cart = cartRef.current;
    if (!cart) return;
    cart.clear();
    newLines.forEach((l, i) => {
      cart.add_line(
        l.description,
        l.quantity,
        BigInt(l.unit_price_cents),
        l.product_id ?? undefined,
        l.unit_cost_cents != null ? BigInt(l.unit_cost_cents) : undefined,
      );
      if (l.discount_bp) cart.set_line_discount_bp(i, BigInt(l.discount_bp));
    });
    refreshCart();
  }

  function persistQueue() {
    const queue = queueRef.current;
    if (!queue) return;
    localStorage.setItem(QUEUE_STORAGE_KEY, queue.to_json());
    setPendingCount(queue.len());
  }

  function flash(text: string) {
    setNotice(text);
    setTimeout(() => setNotice(null), 2500);
  }

  /** Adds one; returns the low-stock warning, if any, for the caller to show. */
  function addProduct(product: Product): string | null {
    const cart = cartRef.current;
    if (!cart) return null;
    // shortcut: dishes and shop items are separate sales (the dishes become one Hospitality bill); one bill with both needs Hospitality to carry shop lines.
    if (dishRef.current.size) {
      flash("This order has dishes: take its payment first, then ring up shop items");
      return null;
    }
    // Tapping a product already in the order adds one more of it.
    const i = lines.findIndex((l) => l.product_id === product.id && l.discount_bp === 0);
    const inOrder = lines.filter((l) => l.product_id === product.id).reduce((n, l) => n + l.quantity, 0) + 1;
    const short = shortWarning(product, inOrder);
    if (i >= 0) {
      rebuildCart(lines.map((l, j) => (j === i ? { ...l, quantity: l.quantity + 1 } : l)));
      setSelected(i);
    } else {
      // Cost is kept per base unit; the line is per sales unit.
      const unitCost = product.cost_cents ? Math.round(product.cost_cents * (product.sales_factor ?? 1)) : 0;
      cart.add_line(product.name, 1, BigInt(product.price_cents), product.id, unitCost ? BigInt(unitCost) : undefined);
      refreshCart();
      setSelected(lines.length);
    }
    setMode("qty");
    setBuffer("");
    if (short) flash(short);
    // Sold by weight with a scale plugged in: the line takes the scale's reading.
    const unit = unitLabel(salesUnitOf(product)).toLowerCase();
    if (devs.scale && (unit === "kg" || unit === "g")) {
      void readWeight().then((kg) => {
        if (kg === null || kg <= 0) return flash("The scale didn't give a weight; type it in");
        const qty = unit === "g" ? Math.round(kg * 1000) : Math.round(kg * 1000) / 1000;
        applyRef.current(String(qty));
        flash(`Weighed ${qty} ${unit}`);
      });
    }
    return short;
  }

  function addCustom() {
    const cart = cartRef.current;
    const price = Math.round(Number.parseFloat(customPrice || "0") * 100);
    if (!cart || !customName.trim() || !Number.isFinite(price) || price <= 0) return;
    cart.add_line(customName.trim(), 1, BigInt(price), undefined, undefined);
    refreshCart();
    setSelected(lines.length);
    setCustomName("");
    setCustomPrice("");
    setCustomOpen(false);
  }

  function applyBuffer(next: string) {
    setBuffer(next);
    if (selected === null) return;
    const parsed = next === "" || next === "." ? 0 : Number.parseFloat(next);
    const value = Number.isFinite(parsed) ? parsed : 0;
    if (mode === "discount") {
      const pct = Math.min(Math.max(value, 0), 100);
      cartRef.current?.set_line_discount_bp(selected, BigInt(next === "" ? 0 : Math.round(pct * 100)));
      refreshCart();
      return;
    }
    rebuildCart(
      lines.map((l, i) => {
        if (i !== selected) return l;
        if (mode === "qty") return { ...l, quantity: next === "" ? l.quantity : value };
        return { ...l, unit_price_cents: next === "" ? l.unit_price_cents : Math.round(value * 100) };
      }),
    );    // A quantity typed past the shelf gets the same warning as a tap.
    const line = lines[selected];
    const product = line?.product_id ? products.find((p) => p.id === line.product_id) : undefined;
    if (mode === "qty" && product && next !== "") {
      const others = lines.filter((l, i) => i !== selected && l.product_id === product.id).reduce((n, l) => n + l.quantity, 0);
      const short = shortWarning(product, others + value);
      if (short) flash(short);
    }
  }  // The latest applyBuffer, for a scale reading that arrives after a render.
  const applyRef = useRef(applyBuffer);
  applyRef.current = applyBuffer;


  function pressKey(key: string) {
    if (selected === null) return;
    if (key === "+/-") {
      flash("Returns go through Orders & returns");
      return;
    }
    if (key === "." && buffer.includes(".")) return;
    applyBuffer(buffer + key);
  }

  function backspace() {
    if (selected === null) return;
    if (buffer === "" && mode === "qty") {
      // Backspace on an untouched line removes it, as on a counter register.
      cartRef.current?.remove_line(selected);
      setSelected(lines.length > 1 ? Math.max(0, selected - 1) : null);
      refreshCart();
      return;
    }
    applyBuffer(buffer.slice(0, -1));
  }

  // "/" jumps to the product search, as on most web apps.
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (t?.closest("input, textarea, select, [contenteditable], [role=dialog]")) return;
      if (!searchRef.current) return;
      e.preventDefault();
      searchRef.current.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A scan is one lookup in this table; a code the copy doesn't know (a
  // product added a moment ago) is asked of the server once.
  const byBarcode = useMemo(() => new Map(products.filter((p) => p.barcode).map((p) => [p.barcode, p])), [products]);
  useBarcodeScanner((code) => {
    const match = byBarcode.get(code);
    if (match) {
      if (!addProduct(match)) flash(`Scanned: ${match.name}`);
      return;
    }
    void lookupCode(code).then((found) => {
      if (!found) return flash(`No product with barcode ${code}`);
      const p = found as ShelfProduct;
      setProducts((cur) => (cur.some((c) => c.id === p.id) ? cur : [...cur, p]));
      if (!addProduct(p)) flash(`Scanned: ${p.name}`);
    });
  });

  // Sending waiting sales. A ref, not state, guards it: the listeners below
  // keep the first render's function, whose `syncing` was always false.
  const syncingRef = useRef(false);
  const retryRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempt: number }>({ timer: null, attempt: 0 });

  async function syncPending() {
    const queue = queueRef.current;
    if (!queue || queue.len() === 0 || syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    let unreachable = false;
    const pending: Sale[] = JSON.parse(queue.pending_json());
    for (const sale of pending) {
      try {
        await api.post("/api/invoicing/pos/sales", sale);
        queue.mark_synced(sale.client_sale_id);
        persistQueue();
      } catch (err) {
        if (!(err instanceof ApiError) || err.status === 0) {
          unreachable = true; // offline: try the rest soon
          break;
        }
      }
    }
    syncingRef.current = false;
    setSyncing(false);
    // The network often says "online" a moment before it carries anything:
    // try again soon (2, 4, 8, 16 s, then every 30 s) instead of waiting.
    const r = retryRef.current;
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
    if (unreachable && queue.len() > 0) {
      r.timer = setTimeout(() => void syncPending(), syncRetryMs(r.attempt));
      r.attempt += 1;
    } else {
      r.attempt = 0;
    }
  }

  useEffect(() => {
    if (!ready) return;
    void syncPending();
    const now = () => {
      retryRef.current.attempt = 0;
      void syncPending();
    };
    window.addEventListener("online", now);
    // Friday answering again (the connection banner's own checks) also sends.
    const off = onConnection((c) => {
      if (c.status === "ok") now();
    });
    const t = setInterval(() => void syncPending(), 30_000);
    return () => {
      window.removeEventListener("online", now);
      off();
      clearInterval(t);
      if (retryRef.current.timer) clearTimeout(retryRef.current.timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  /** What the engine's sale doesn't know: each line's tax type, VAT and
   * eTIMS item details, the total with VAT, and the buyer's KRA PIN. */
  function annotate(sale: Sale): Sale {
    const t = tillTotals(sale.lines, taxCodeOf, settings);
    const out: Sale = {
      ...sale,
      ...(approval && approval.key === overridesKey && overrides.length ? { override_approval: approval.token } : {}),
      amount_cents: t.total,
      prices_include_tax: inclusive,
      lines: sale.lines.map((l, i) => {
        const p = l.product_id ? byId.get(l.product_id) : undefined;
        const sold = salesUnitOf(p);
        const baseUnit = p ? unitById.get(p.base_uom_id ?? "") : undefined;
        const factor = p?.sales_factor ?? 1;
        // eTIMS: the sold unit's KRA code, else the base unit's (with the
        // quantity in base units), else pieces.
        const kra = sold?.etims_code
          ? { etims_quantity_unit: sold.etims_code }
          : baseUnit?.etims_code
            ? { etims_quantity_unit: baseUnit.etims_code, etims_qty_factor: factor }
            : {};
        return {
          ...l,
          ...(p ? { uom: unitLabel(sold), uom_factor: factor, ...kra } : {}),
          tax_code: t.lines[i].code,
          vat_cents: t.lines[i].vat_cents,
          ...(p?.etims_item_code ? { etims_item_code: p.etims_item_code } : {}),
          ...(p?.etims_item_class ? { etims_item_class: p.etims_item_class } : {}),
          ...(p?.etims_packaging_unit ? { etims_packaging_unit: p.etims_packaging_unit } : {}),
        };
      }),
    };
    if (buyer?.pin) {
      out.buyer_pin = buyer.pin;
      out.buyer_name = buyer.name;
    }
    return out;
  }

  async function onPaid(tenders: Tender[], change: number) {
    const cart = cartRef.current;
    const queue = queueRef.current;
    if (!cart || !queue || lines.length === 0) return;
    setError(null);
    let saleJson: string;
    try {
      const method = tenders.length === 1 ? tenders[0].method : "split";
      const payments =
        tenders.length > 1 ? JSON.stringify(tenders.map((t) => ({ method: t.method, amount_cents: t.cents }))) : undefined;
      saleJson = cart.checkout_json(settings.currency, method, Date.now(), payments);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not build the sale");
      return;
    }
    const sale: Sale = annotate({ ...JSON.parse(saleJson), shift_id: shift.id, ...(bill ? { bill_ref: bill.ref } : {}) });
    queue.enqueue_json(JSON.stringify(sale));
    persistQueue();
    // The shelf's "N left" follows the sale at once (it showed 22 after
    // one was sold); the next catalogue load brings the server's count.
    const sold = new Map<string, number>();
    lines.forEach((l) => l.product_id && sold.set(l.product_id, (sold.get(l.product_id) ?? 0) + l.quantity));
    setProducts((cur) =>
      cur.map((p) =>
        sold.has(p.id) && p.track_inventory ? { ...p, on_hand_qty: Number(p.on_hand_qty) - sold.get(p.id)! * (p.sales_factor ?? 1) } : p,
      ),
    );

    const soldLines = lines;
    const soldTotals = totals;
    const total = totals.total;
    cart.clear();
    setSelected(null);
    setBuffer("");
    refreshCart();
    setPaying(false);
    setBuyer(null);

    // The drawer opens for cash only. A direct (serial) drawer opens now;
    // with the printer's driver doing it, printing the receipt opens it.
    let drawerNote = "";
    const hasCash = tenders.some((t) => t.method === "cash") || change > 0;
    if (hasCash) {
      try {
        const kicked = await openDrawer();
        drawerNote = kicked ? "Drawer open" : drawer === "printer" && devs.printer ? "Drawer opens with the receipt" : "";
      } catch (err) {
        drawerNote = err instanceof Error ? err.message : "The drawer didn't open";
      }
    }
    const receipt = buildReceipt(soldLines, soldTotals, tenders, change, sale.client_sale_id, buyer);
    setPaid({ change, total, drawer: drawerNote, receipt });
    // The drawer opens with the receipt only on the till's own receipt printer:
    // without one this opened the browser's print window after every cash sale
    // (seen live 2026-12-24). "Print receipt" on the thank-you screen still prints.
    if (hasCash && drawer === "printer" && devs.printer) void printAnyway(receipt, true);

    try {
      const saved = await api.post<{ etims_receipt?: ReceiptEtims | null }>("/api/invoicing/pos/sales", sale);
      queue.mark_synced(sale.client_sale_id);
      persistQueue();
      // Filing through DigiTax: "Print again" carries the eTIMS check QR.
      const etims = saved?.etims_receipt;
      if (etims) setPaid((p) => (p?.receipt === receipt ? { ...p, receipt: { ...receipt, etims } } : p));
    } catch (err) {
      setError(
        err instanceof ApiError && err.status !== 0
          ? `Sale saved on this till; sending it failed: ${err.message}`
          : "Sale saved on this till; it sends when back online.",
      );
    }
  }

  function buildReceipt(
    soldLines: typeof lines,
    soldTotals: typeof totals,
    tenders: Tender[],
    change: number,
    clientSaleId: string,
    soldBuyer: typeof buyer,
  ): Receipt {
    return {
        businessName: settings.name,
        registerName: register?.name ?? "Till",
        cashier: session?.email ?? "",
        number: clientSaleId.slice(0, 8).toUpperCase(),
        at: new Date(),
        lines: soldLines.map((l, i) => {
          const p = l.product_id ? byId.get(l.product_id) : undefined;
          const u = unitLabel(salesUnitOf(p));
          return {
            description: l.description,
            quantity: l.quantity,
            totalCents: lineTotalCents(l),
            unitPriceCents: l.unit_price_cents,
            unit: u && u !== "pc" ? u : undefined,
            taxCode: soldTotals.lines[i]?.code,
            discountBp: l.discount_bp || undefined,
          };
        }),
        address: settings.tax?.receipt_address,
        phone: settings.tax?.receipt_phone,
        store: register?.location_name || undefined,
        pricesIncludeVat: inclusive,
        vat: registered
          ? soldTotals.byCode.map((c) => {
              const gross = soldTotals.lines.filter((l) => l.code === c.code).reduce((s2, l) => s2 + l.total_cents, 0);
              return {
                code: c.code,
                ratePct: c.rate_bp / 100,
                taxableCents: inclusive ? gross - c.vat_cents : gross,
                vatCents: c.vat_cents,
              };
            })
          : undefined,
        totalCents: soldTotals.total,
        taxCents: soldTotals.tax,
        taxLabel,
        payments: tenders.map((t) => ({ method: t.method, cents: t.method === "cash" ? t.cents + change : t.cents })),
        changeCents: change,
        currency: settings.currency,
        taxPin: settings.tax?.receipt_show_pin ? settings.tax.tax_pin : "",
        logoUrl: settings.storefront?.logo_url,
        buyerPin: soldBuyer?.pin,
        buyerName: soldBuyer?.name,
        taxLines: soldTotals.byCode
          .filter((c) => c.rate_bp > 0 || totals.byCode.length > 1)
          .map((c) => ({ label: `${c.code} ${c.name} ${c.rate_bp / 100}%`, cents: c.vat_cents })),
        showTax: settings.tax ? settings.tax.vat_registered && settings.tax.receipt_show_breakdown : true,
        footer: settings.tax?.receipt_footer,
      };
  }

  // tenders: the till's own part of a split; Paystack charges the rest.
  async function payOnline(provider: "Paystack" | "Pesapal" | "Flow", tenders: Tender[] = [], phone?: string) {
    const cart = cartRef.current;
    if (!cart || lines.length === 0) return;
    setError(null);
    let sale: Sale;
    try {
      const method = provider.toLowerCase();
      sale = annotate({
        ...JSON.parse(cart.checkout_json(settings.currency, method, Date.now())),
        shift_id: shift.id,
        ...(bill ? { bill_ref: bill.ref } : {}),
      });
      if (provider === "Paystack" && tenders.length)
        sale = { ...sale, payments: tenders.map((t) => ({ method: t.method, amount_cents: t.cents })) } as Sale;
      if (phone) sale = { ...sale, phone } as Sale;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not build the sale");
      return;
    }
    setPaying(false);
    const tillPart = provider === "Paystack" ? tenders.reduce((s2, t) => s2 + t.cents, 0) : 0;
    const base = {
      provider,
      invoiceId: "",
      phone: phone ? (kePhoneDigits(phone) ?? undefined) : undefined,
      tenders: provider === "Paystack" ? tenders : [],
      amountCents: totals.total - tillPart,
      sold: { lines, totals, buyer, number: sale.client_sale_id },
    };
    setOnlineFlow({ ...base, status: "starting" });
    if (provider === "Flow") {
      try {
        // Base first: cheap and quick, and where most shoppers' USDC sits.
        const r = await startFlowPosPayment({ ...sale, coin: "USDC", network: "base" });
        setOnlineFlow({ ...base, invoiceId: r.invoice_id, status: "pending", crypto: r });
      } catch (err) {
        setOnlineFlow({ ...base, status: "void", error: err instanceof ApiError ? err.message : "Could not start the USDC payment" });
      }
      return;
    }
    try {
      const start = provider === "Paystack" ? startPaystackPosPayment : startPesapalPosPayment;
      const { invoice_id, redirect_url } = await start(sale);
      setOnlineFlow({ ...base, invoiceId: invoice_id, status: "pending", redirectUrl: redirect_url || undefined });
      // An M-Pesa prompt goes to the customer's phone: no page to open.
      if (redirect_url) window.open(redirect_url, "_blank", "noopener");
    } catch (err) {
      setOnlineFlow({
        ...base,
        status: "void",
        error: err instanceof ApiError ? err.message : `Could not start ${provider} checkout`,
      });
    }
  }

  useEffect(() => {
    if (!onlineFlow || onlineFlow.status !== "pending") return;
    // Database reads (Friday asks Paystack on its own schedule): every 2 s
    // while the customer approves, every 6 s after 2 minutes, stop at 10
    // minutes; Cancel still asks for the final word.
    let polls = 0;
    const interval = setInterval(async () => {
      if (++polls > 300) return clearInterval(interval);
      if (polls > 60 && polls % 3 !== 0) return;
      try {
        const result = await pollPosSaleStatus(onlineFlow.invoiceId);
        if (result.status === "paid") {
          void finishOnline(onlineFlow);
        } else if (result.status === "void") {
          setOnlineFlow((cur) => (cur ? { ...cur, status: "void" } : cur));
        }
      } catch {
        // keep polling
      }
    }, 2000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlineFlow?.invoiceId, onlineFlow?.status]);

  const offered = offeredMethods(register?.payment_methods, settings.payment_methods);
  const online: OnlineMethod[] = [];
  if (offered.includes("paystack") && connected.includes("paystack"))
    online.push(
      {
        key: "paystack-mpesa",
        label: "M-Pesa prompt",
        hint: "Type their number; they approve on their phone",
        askPhone: true,
        start: (tenders, phone) => payOnline("Paystack", tenders, phone),
      },
      {
        key: "paystack",
        label: "Card or bank",
        hint: "Paystack page · type a cash part first to split",
        start: (tenders) => payOnline("Paystack", tenders),
      },
    );
  if (offered.includes("flow") && connected.includes("flow"))
    online.push({
      key: "flow",
      label: "USDC (Flow)",
      hint: "Customer scans a QR with their wallet · confirms itself",
      start: () => payOnline("Flow"),
    });
  if (offered.includes("pesapal") && connected.includes("pesapal"))
    online.push({
      key: "pesapal",
      label: "Pesapal",
      hint: "M-Pesa / Airtel prompt, card, bank · confirms itself",
      start: () => payOnline("Pesapal"),
    });

  // Variants hang off their main product; the shelf shows one tile for
  // the main product and asks which. A variant takes its main product's
  // category when it has none of its own.
  const variantsOf = useMemo(() => {
    const m = new Map<string, ShelfProduct[]>();
    for (const p of products) {
      if (p.variant_of) m.set(p.variant_of, [...(m.get(p.variant_of) ?? []), p]);
    }
    for (const list of m.values()) list.sort((a, b) => a.price_cents - b.price_cents);
    return m;
  }, [products]);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const totals = useMemo(
    () => tillTotals(lines, taxCodeOf, settings),
    [lines, byId, settings, bill],
  );
  const registered = settings.tax ? settings.tax.vat_registered : true;
  const taxLabel = !registered
    ? "No VAT (not registered)"
    : totals.byCode.filter((c) => c.rate_bp > 0).length > 1
      ? `VAT${inclusive ? " (included)" : ""}`
      : `VAT ${(totals.byCode.find((c) => c.rate_bp > 0)?.rate_bp ?? settings.tax_rate_bp) / 100}%${inclusive ? " (included)" : ""}`;
  const categoryOf = (p: ShelfProduct) =>
    (p.category?.trim() || (p.variant_of ? byId.get(p.variant_of)?.category?.trim() : "") || "").trim();
  const categories = useMemo(
    () => [...new Set(products.map(categoryOf).filter((c) => !!c))].sort(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [products, byId],
  );
  const inCart = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines) {
      if (!l.product_id) continue;
      m.set(l.product_id, (m.get(l.product_id) ?? 0) + l.quantity);
      const parent = byId.get(l.product_id)?.variant_of;
      if (parent) m.set(parent, (m.get(parent) ?? 0) + l.quantity);
    }
    return m;
  }, [lines, byId]);
  const shelf = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (category && categoryOf(p) !== category) return false;
      if (!q) return !p.variant_of; // browsing: main products only
      // Searching: every match, variants included (a scan names one).
      if (variantsOf.has(p.id)) return false;
      return p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || p.barcode === q;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, search, category, variantsOf]);
  // Draw a screenful at a time: thousands of tiles made every keystroke slow.
  const [shelfLimit, setShelfLimit] = useState(SHELF_PAGE);
  // Photos for a small shelf, a compact list for a big one; kept on this till.
  const [shelfList, setShelfList] = useState(() => {
    try {
      return localStorage.getItem("friday.pos.shelf") === "list";
    } catch {
      return false;
    }
  });
  const toggleShelfList = () =>
    setShelfList((on) => {
      try {
        localStorage.setItem("friday.pos.shelf", on ? "photos" : "list");
      } catch {
        // private mode: lasts this visit
      }
      return !on;
    });
  useEffect(() => setShelfLimit(SHELF_PAGE), [search, category]);
  const [choosing, setChoosing] = useState<ShelfProduct | null>(null);
  // Owners and admins can add a product (photo, variants) from the till.
  const canManageProducts = session?.role === "owner" || session?.role === "admin";
  const overrides = overridesNeedingApproval(lines, (id) => byId.get(id)?.price_cents, session?.role, payouts.discountBp);
  const overridesKey = overrides.join("|");
  const [newProduct, setNewProduct] = useState(false);
  /** Adds a dish (after its add-ons, if it has any). */
  function addDish(m: MenuItem, chosen: string[]) {
    const cart = cartRef.current;
    if (!cart || bill) return;
    if (lines.some((l) => l.product_id)) {
      flash("This order has shop items: take its payment first, then the dishes");
      return;
    }
    const text = dishLineText(m.name, chosen);
    const i = lines.findIndex((l) => !l.product_id && l.description === text && l.discount_bp === 0);
    dishRef.current.set(text, { menu_item_id: m.id, options: chosen, tax_code: m.tax_code });
    if (i >= 0) {
      rebuildCart(lines.map((l, j) => (j === i ? { ...l, quantity: l.quantity + 1 } : l)));
      setSelected(i);
      return;
    }
    cart.add_line(text, 1, BigInt(dishPrice(m, chosen)), undefined, undefined);
    refreshCart();
  }

  /** The dishes become a takeaway order in Hospitality: sent to the kitchen,
   * priced by Hospitality, and paid here as its bill (the same path as a
   * table's "Take payment"), so the recipe's ingredients leave stock when
   * it's paid. Needs the internet. */
  async function placeMenuOrder(): Promise<boolean> {
    const cart = cartRef.current;
    if (!cart) return false;
    setPlacing(true);
    try {
      // No label: Hospitality calls it "Takeaway" on the bill and the kitchen screen.
      const order = await api.post<{ id: string }>(`${H}/orders`, { kind: "takeaway" });
      for (const l of lines) {
        const d = dishRef.current.get(l.description);
        if (!d) continue;
        await api.post(`${H}/orders/${order.id}/lines`, { menu_item_id: d.menu_item_id, quantity: l.quantity, options: d.options });
      }
      await api.post(`${H}/orders/${order.id}/send`, {}).catch(() => undefined); // a dish with no station: nothing to send
      const b = await api.get<{ bill_ref: string; title: string; lines: TillBill["lines"] }>(`${H}/orders/${order.id}/bill`);
      cart.clear();
      b.lines.forEach((l) => cart.add_line(l.description, l.quantity, BigInt(l.unit_price_cents), undefined, undefined));
      refreshCart();
      setBill({ ref: b.bill_ref, title: b.title || "Takeaway", tax: new Map(b.lines.map((l) => [l.description, l.tax_code || ""])) });
      dishRef.current.clear();
      return true;
    } catch (err) {
      flash(
        err instanceof ApiError && err.status === 0
          ? "Menu orders need the internet: the order is kept, try Payment again when you're back online"
          : `The kitchen didn't get the order: ${err instanceof Error ? err.message : "try again"}`,
      );
      return false;
    } finally {
      setPlacing(false);
    }
  }

  const payNow = () => (overrides.length && approval?.key !== overridesKey ? setApproving(true) : setPaying(true));
  const pay = () => {
    if (dishRef.current.size && !bill) {
      void placeMenuOrder().then((ok) => ok && payNow());
      return;
    }
    payNow();
  };

  if (!ready) {
    return (
      <div className="till-stage">
        <div />
        <div className="till-stage-center till-text">Starting the register…</div>
        <div />
      </div>
    );
  }

  if (onlineFlow && onlineFlow.status !== "paid") {
    const f = onlineFlow;
    return (
      <OnlinePayment
        key={f.invoiceId || "starting"}
        provider={f.provider}
        status={f.status}
        amountCents={f.amountCents}
        phoneDigits={f.phone}
        returnedCents={f.returned}
        error={f.error}
        onResend={f.provider === "Paystack" && f.phone ? resendOnline : undefined}
        crypto={f.crypto}
        onCancel={f.provider === "Paystack" || f.provider === "Flow" ? cancelOnline : undefined}
        onReopenPage={f.redirectUrl ? () => window.open(f.redirectUrl, "_blank", "noopener") : undefined}
        onOtherMethod={() => (setOnlineFlow(null), setPaying(true))}
        onDone={() => setOnlineFlow(null)}
      />
    );
  }

  if (paying) {
    return (
      <PosPayment
        totalCents={totals.total}
        taxCents={totals.tax}
        taxLabel={taxLabel}
        manual={offered.filter((m) => m === "cash" || m === "mpesa" || m === "card")}
        online={online}
        onCancel={() => setPaying(false)}
        onPaid={onPaid}
        buyer={<BuyerPin value={buyer} onChange={setBuyer} />}
      />
    );
  }

  if (paid) {
    return (
      <div className="till-stage">
        <div />
        <div className="till-stage-center">
          <div className="till-panel glass" style={{ textAlign: "center" }}>
            <div className="till-text">Paid {formatMoney(paid.total)}</div>
            {paid.change > 0 ? (
              <>
                <div className="till-text" style={{ marginTop: 8 }}>
                  Give change
                </div>
                <div className="till-change">{formatMoney(paid.change)}</div>
              </>
            ) : (
              <div className="till-change" style={{ fontSize: 40 }}>
                Thank you
              </div>
            )}
            {paid.drawer ? (
              <div className="till-chip ok" style={{ justifySelf: "center" }}>
                {paid.drawer}
              </div>
            ) : null}
            {printerOffer && !devs.printer && devicesSupported() ? (
              <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="till-btn"
                  onClick={async () => {
                    try {
                      await addDevice("printer");
                      setDevs(await connectedRoles());
                      closePrinterOffer();
                    } catch (e) {
                      flash(e instanceof Error ? e.message : "No device chosen");
                    }
                  }}
                >
                  Connect your receipt printer
                </button>
                <button type="button" className="till-btn" onClick={closePrinterOffer}>
                  Not now
                </button>
              </div>
            ) : null}
            {hasSms(connected) && paid.receipt ? (
              <form
                style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (paid.receipt) void smsReceipt(paid.receipt.number);
                }}
              >
                <input
                  className="till-input"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  aria-label="Customer's phone, for a receipt by SMS"
                  placeholder="Customer's phone, 0712 345 678"
                  value={receiptPhone}
                  onChange={(e) => (setReceiptPhone(e.target.value), setSmsNote(null))}
                />
                <button type="submit" className="till-btn" disabled={smsBusy || !receiptPhone.trim()}>
                  {smsBusy ? "Texting…" : "SMS receipt"}
                </button>
              </form>
            ) : null}
            {smsNote ? (
              <div className="till-chip ok" role="status" style={{ justifySelf: "center" }}>
                {smsNote}
              </div>
            ) : null}
            {error ? (
              <div className="till-error" style={{ margin: 0 }}>
                {error}
              </div>
            ) : null}
            <div className="till-panel-actions">
              <button
                type="button"
                className="till-btn"
                onClick={() => openDrawer().catch((e) => flash(e instanceof Error ? e.message : "The drawer didn't open"))}
                disabled={drawer !== "serial"}
                title={drawer === "serial" ? "" : "Set up a direct drawer in the till menu"}
              >
                Open drawer
              </button>
              <button
                type="button"
                className="till-btn"
                disabled={!paid.receipt}
                onClick={() => paid.receipt && void printAnyway(paid.receipt, false)}
              >
                Print receipt
              </button>
              <button type="button" className="till-btn primary" autoFocus onClick={() => (setPaid(null), setError(null), setReceiptPhone(""), setSmsNote(null))}>
                New order
              </button>
            </div>
          </div>
        </div>
        <div />
        {notice ? <div className="till-notice glass">{notice}</div> : null}
      </div>
    );
  }

  const sel = selected !== null ? lines[selected] : null;
  return (
    <div className="till">
      <header className="till-bar">
        <div className="till-tabs glass">
          <button type="button" className={`till-tab${view === "order" ? " active" : ""}`} onClick={() => setView("order")}>
            Register
          </button>
          <button type="button" className={`till-tab${view === "returns" ? " active" : ""}`} onClick={() => setView("returns")}>
            Orders &amp; returns
          </button>
        </div>
        <span className="till-chip glass">
          {register?.name ?? "Main till"}
          {register?.location_name ? ` · ${register.location_name}` : ""}
        </span>
        {pendingCount > 0 ? (
          <button type="button" data-tour="sync" className="till-chip warn" style={{ border: 0, cursor: "pointer" }} onClick={syncPending}>
            {syncing ? "Sending…" : `${pendingCount} waiting to send`}
          </button>
        ) : (
          <span data-tour="sync" className="till-chip ok" title="Every sale has reached Friday">
            ✓ Synced
          </span>
        )}
        <label className="till-search">
          <Icon name="search" size={18} />
          <input
            ref={searchRef}
            placeholder="Search or scan a product (press /)"
            aria-keyshortcuts="/"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && (setSearch(""), e.currentTarget.blur())}
          />
        </label>
        <button
          type="button"
          className="till-chip"
          aria-pressed={shelfList}
          onClick={() => toggleShelfList()}
          title="Show products as photos or as a compact list"
        >
          {shelfList ? "List" : "Photos"}
        </button>
        <button type="button" className="till-user" onClick={() => setMenuOpen((o) => !o)} aria-haspopup="menu" aria-label="Till menu">
          {myName ? (
            <Avatar label={initials(myName)} title={`${myName} (${session?.email ?? ""})`} size={34} />
          ) : (
            <span className="avatar" title={session?.email ?? ""} style={{ width: 34, height: 34 }}>
              <Icon name="user" size={18} />
            </span>
          )}
          <span style={{ fontSize: 22, lineHeight: 1 }}>☰</span>
        </button>
        {menuOpen ? (
          <div className="till-menu glass" role="menu" onMouseLeave={() => setMenuOpen(false)}>
            <div className="till-text" style={{ padding: "8px 12px" }}>
              {session?.email}
            </div>
            <button type="button" onClick={() => (setMenuOpen(false), onCloseRegister())}>
              <Icon name="calculator" size={18} /> Close register
            </button>
            {payouts.allowed ? (
              <button type="button" onClick={() => (setMenuOpen(false), setPayingOut(true))}>
                <Icon name="calculator" size={18} /> Pay out of the till
              </button>
            ) : null}
            <button type="button" onClick={() => (setMenuOpen(false), onSwitchTill())}>
              <Icon name="storefront" size={18} /> Switch till
            </button>
            <button type="button" onClick={() => (setMenuOpen(false), setHandingOver(true))}>
              <Icon name="users" size={18} /> Switch cashier
            </button>
            <button type="button" onClick={() => (setMenuOpen(false), onPinSettings())}>
              <Icon name="shield-check" size={18} /> Cashier PIN
            </button>
            <button type="button" onClick={() => (setMenuOpen(false), startTillTour())}>
              <Icon name="sparkle" size={18} /> Show me around
            </button>
            <div className="till-text" style={{ padding: "8px 12px 2px" }}>
              Cash drawer
            </div>
            {(["printer", "serial", "none"] as DrawerMode[]).map((m) => (
              <button
                key={m}
                type="button"
                disabled={m === "serial" && !serialSupported()}
                onClick={async () => {
                  if (m === "serial") {
                    try {
                      await chooseSerialDrawer();
                    } catch (e) {
                      flash(e instanceof Error ? e.message : "No port chosen");
                      return;
                    }
                  }
                  setDrawerMode(m);
                  setDrawer(m);
                }}
              >
                {drawer === m ? "●" : "○"}{" "}
                {m === "printer" ? "Opens when the receipt prints" : m === "serial" ? "Direct (USB / serial port)" : "No drawer"}
              </button>
            ))}
            <div className="till-text" style={{ padding: "8px 12px 2px" }}>
              Devices
            </div>
            {(["printer", "scale"] as DeviceRole[]).map((role) => (
              <button
                key={role}
                type="button"
                disabled={!devicesSupported()}
                onClick={async () => {
                  try {
                    await addDevice(role);
                    setDevs(await connectedRoles());
                  } catch (e) {
                    flash(e instanceof Error ? e.message : "No device chosen");
                  }
                }}
              >
                {devs[role] ? "●" : "○"} {role === "printer" ? "Receipt printer" : "Scale"}
                {devs[role] ? ": connected" : devicesSupported() ? ": add (once)" : ": needs Chrome or Edge"}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                const next = paperCols() === 32 ? 48 : 32;
                setPaperCols(next);
                setPaper(next);
              }}
            >
              Paper: {paper === 32 ? "58 mm" : "80 mm"}
            </button>
            <button type="button" onClick={() => (setMenuOpen(false), onClockOut())}>
              <Icon name="logout" size={18} /> Clock out
            </button>
          </div>
        ) : null}
      </header>

      {view === "returns" ? (
        <div style={{ padding: 24, overflow: "auto" }}>
          <ReturnsPanel shiftId={shift.id} onClose={() => setView("order")} />
        </div>
      ) : (
        <div className="till-body">
          <section className="till-order" aria-label="Order">
            {bill ? (
              <div className="till-notice-inline" role="status">
                Paying the bill for {bill.title || "a table"}.{" "}
                <button type="button" className="till-btn" onClick={() => (cartRef.current?.clear(), refreshCart())}>
                  Not this bill
                </button>
              </div>
            ) : null}
            <div className="till-lines">
              {lines.length === 0 ? (
                <div className="till-empty">Scan a barcode or tap a product to start an order.</div>
              ) : (
                lines.map((line, i) => (
                  <div
                    key={i}
                    className={`till-line${selected === i ? " selected" : ""}`}
                    onClick={() => (setSelected(i), setBuffer(""))}
                  >
                    <span className="till-line-name">{line.description}</span>
                    <span className="till-line-amount">{formatMoney(lineTotalCents(line))}</span>
                    <span className="till-line-sub">
                      <b>{fmtQty(line.quantity)}</b>
                      {(() => {
                        const u = unitLabel(salesUnitOf(line.product_id ? byId.get(line.product_id) : undefined));
                        return u && u !== "pc" ? ` ${u}` : "";
                      })()}{" "}
                      × {formatMoney(line.unit_price_cents)}
                      {line.discount_bp > 0 ? ` · ${line.discount_bp / 100}% off` : ""}
                    </span>
                  </div>
                ))
              )}
            </div>
            <div className="till-totals">
              <div className="till-totals-row">
                <span>{taxLabel}</span>
                <span>{formatMoney(totals.tax)}</span>
              </div>
              <div className="till-total">
                <span>Total</span>
                <span>{formatMoney(totals.total)}</span>
              </div>
            </div>
            {error ? <div className="till-error">{error}</div> : null}
            <div className="till-hint">
              {sel
                ? mode === "qty"
                  ? `Quantity of ${sel.description} · ⌫ removes the line`
                  : mode === "price"
                    ? `New price for ${sel.description}`
                    : `Discount on ${sel.description} (% off)`
                : "Tap a line to change its quantity, price or discount"}
            </div>
            <PosNumpad
              onKey={pressKey}
              onBackspace={backspace}
              modes={[
                { id: "qty", label: "Qty" },
                { id: "discount", label: "%" },
                { id: "price", label: "Price" },
              ]}
              activeMode={mode}
              onMode={(m) => (setMode(m as typeof mode), setBuffer(""))}
              disabled={selected === null}
              allowSign
              keyboard={{ onEnter: () => lines.length > 0 && pay(), onEscape: () => (menuOpen ? setMenuOpen(false) : setSelected(null)) }}
            />
            <button
              type="button"
              className="till-pay"
              disabled={lines.length === 0 || placing}
              onClick={pay}
            >
              <span>{placing ? "Sending to the kitchen…" : "Payment"}</span>
              <span>{formatMoney(totals.total)}</span>
            </button>
          </section>

          <section className="till-shelf" aria-label={onMenu ? "Menu" : "Products"}>
            {menu ? (
              <div className="till-modes" role="tablist" aria-label="What to sell">
                <button type="button" role="tab" aria-selected={onMenu} className={`till-tab${onMenu ? " active" : ""}`} onClick={() => (setShelfMode("menu"), setCategory(""))}>
                  Menu
                </button>
                <button type="button" role="tab" aria-selected={!onMenu} className={`till-tab${!onMenu ? " active" : ""}`} onClick={() => (setShelfMode("shop"), setCategory(""))}>
                  Shop items
                </button>
              </div>
            ) : null}
            {onMenu && menu ? (
              <MenuShelf
                menu={menu}
                products={products}
                category={category}
                setCategory={setCategory}
                search={search}
                countOf={(m) => lines.filter((l) => dishRef.current.get(l.description)?.menu_item_id === m.id).reduce((n, l) => n + l.quantity, 0)}
                onPick={(m) => (m.options?.length ? setDishOpen(m) : addDish(m, []))}
              />
            ) : (
            <>
            <div className="till-cats">
              <button type="button" className={`till-cat glass${category === "" ? " active" : ""}`} onClick={() => setCategory("")}>
                All
              </button>
              {categories.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`till-cat glass${category === c ? " active" : ""}`}
                  style={{ ["--cat-bar" as string]: categoryTint(c, categories).bar, ["--cat-soft" as string]: categoryTint(c, categories).soft }}
                  onClick={() => setCategory(category === c ? "" : c)}
                >
                  {c}
                </button>
              ))}
            </div>
            <div className={`till-grid${shelfList ? " is-list" : ""}`}>
              {shelf.slice(0, shelfLimit).map((p) => {
                const all = variantsOf.get(p.id) ?? [];
                // One option isn't a choice: the tile is that option, and a tap adds it.
                const only = all.length === 1 ? all[0]! : null;
                const variants = only ? [] : all;
                const item = only ?? p;
                return (
                  <ProductTile
                    key={p.id}
                    product={item}
                    photoOf={only && !only.image_sha ? p : undefined}
                    category={categoryOf(p)}
                    categories={categories}
                    count={inCart.get(item.id) ?? 0}
                    variants={variants}
                    onPick={() => (variants.length ? setChoosing(p) : addProduct(item))}
                  />
                );
              })}
              {canManageProducts ? (
                <button type="button" className="till-tile add glass" onClick={() => setNewProduct(true)}>
                  + New product
                </button>
              ) : null}
              {customOpen ? (
                <div className="till-tile glass" style={{ gridColumn: "span 2", gap: 8 }}>
                  <input className="till-input" placeholder="Item" value={customName} onChange={(e) => setCustomName(e.target.value)} autoFocus />
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      className="till-input"
                      placeholder="Price"
                      inputMode="decimal"
                      value={customPrice}
                      onChange={(e) => setCustomPrice(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && addCustom()}
                      style={{ flex: 1, minWidth: 0 }}
                    />
                    <button type="button" className="till-btn primary" style={{ flex: "none", width: 90, height: 48 }} onClick={addCustom}>
                      Add
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className="till-tile add glass" onClick={() => setCustomOpen(true)}>
                  + Item not on the shelf
                </button>
              )}
              {shelfError ? (
                <div className="till-empty error-banner" role="alert" style={{ gridColumn: "1 / -1" }}>
                  The products couldn't be loaded: {shelfError}
                </div>
              ) : products.length === 0 ? (
                <div className="till-empty" style={{ gridColumn: "1 / -1" }}>
                  No products yet. Add them in Inventory, or import a list (Settings → Import).
                </div>
              ) : null}
              {shelf.length > shelfLimit ? (
                <button
                  type="button"
                  className="till-btn"
                  style={{ gridColumn: "1 / -1" }}
                  onClick={() => setShelfLimit((n) => n + SHELF_PAGE)}
                >
                  Show more ({shelf.length - shelfLimit} more)
                </button>
              ) : null}
            </div>
          </>
            )}
          </section>
        </div>
      )}
      {newProduct ? (
        <ProductEditor
          all={products}
          onClose={() => setNewProduct(false)}
          onSaved={(changed) => {
            const got = changed as unknown as ShelfProduct[];
            setProducts((cur) => [...got.filter((g) => !cur.some((c) => c.id === g.id)), ...cur.map((c) => got.find((g) => g.id === c.id) ?? c)]);
            flash(`Added ${got[0]?.name ?? "the product"}`);
          }}
        />
      ) : null}
      {session?.email ? <TillTour who={session.email} /> : null}
      {dishOpen ? (
        <DishOptions
          dish={dishOpen}
          onClose={() => setDishOpen(null)}
          onAdd={(chosen) => {
            addDish(dishOpen, chosen);
            setDishOpen(null);
          }}
        />
      ) : null}
      {choosing ? (
        <VariantPicker
          product={choosing}
          variants={variantsOf.get(choosing.id) ?? []}
          onPick={(v) => {
            addProduct({ ...v, name: v.variant_name ? `${choosing.name} ${v.variant_name}` : v.name });
            setChoosing(null);
          }}
          onClose={() => setChoosing(null)}
        />
      ) : null}
      {payingOut ? (
        <PayOut
          shiftId={shift.id}
          most={payouts.most}
          onClose={() => setPayingOut(false)}
          onDone={(text) => (setPayingOut(false), flash(text))}
        />
      ) : null}
      {approving ? (
        <OverrideApproval
          reasons={overrides}
          onClose={() => setApproving(false)}
          onApproved={(token) => {
            setApproval({ key: overridesKey, token });
            setApproving(false);
            setPaying(true);
          }}
        />
      ) : null}
      {handingOver ? (
        <Handover shiftId={shift.id} onClose={() => setHandingOver(false)} onDone={() => (setHandingOver(false), onSwitchCashier())} />
      ) : null}
      {notice ? <div className="till-notice glass">{notice}</div> : null}
    </div>
  );
}

/** The menu's dishes by menu category, sold-out ones greyed. */
function MenuShelf({
  menu,
  products,
  category,
  setCategory,
  search,
  countOf,
  onPick,
}: {
  menu: MenuItem[];
  products: Product[];
  category: string;
  setCategory: (c: string) => void;
  search: string;
  countOf: (m: MenuItem) => number;
  onPick: (m: MenuItem) => void;
}) {
  const cats = useMemo(() => [...new Set(menu.map((m) => m.category || "Menu"))], [menu]);
  const left = useMemo(() => portionsOf(menu, products), [menu, products]);
  const q = search.trim().toLowerCase();
  const shown = menu.filter((m) => (!category || (m.category || "Menu") === category) && (!q || m.name.toLowerCase().includes(q)));
  return (
    <>
      <div className="till-cats">
        <button type="button" className={`till-cat glass${category === "" ? " active" : ""}`} onClick={() => setCategory("")}>
          All
        </button>
        {cats.map((c) => (
          <button
            key={c}
            type="button"
            className={`till-cat glass${category === c ? " active" : ""}`}
            style={{ ["--cat-bar" as string]: categoryTint(c, cats).bar, ["--cat-soft" as string]: categoryTint(c, cats).soft }}
            onClick={() => setCategory(category === c ? "" : c)}
          >
            {c}
          </button>
        ))}
      </div>
      <div className="till-grid">
        {shown.map((m) => (
          <DishTile key={m.id} dish={m} categories={cats} count={countOf(m)} left={left.get(m.id) ?? null} onPick={() => onPick(m)} />
        ))}
        {shown.length === 0 ? <p className="till-text">No dishes here. Add them in Friday, Hospitality, Menu.</p> : null}
      </div>
    </>
  );
}
