import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { listIntegrations } from "../lib/integrations";
import { useOrgSettings } from "../lib/orgSettings";
import { appOn, useMyPermissions, type MyPermissions } from "../lib/permissions";

/** The setup guide for a new business (owner 2026-12-23/24: the Home card
 * pushed every app down and needed "an approach that works"). Shaped like
 * Stripe's and Shopify's setup guides: a small "Setup 2 of 5" button in a
 * corner that never moves the page, opening a panel with ONE next step
 * (its why and a big action) and the rest folded. It follows the owner
 * across Friday, opens by itself once, ticks each step from the business's
 * own data, says "You're set up" and then goes.
 * Only for people who can change settings; steps follow the apps that are
 * on (a restaurant adds a dish, a landlord a property). */

export type Step = { key: string; title: string; why: string; action: string; to: string; external?: boolean; done: boolean; skipped?: boolean };

// Friday Host, where the business type was first chosen and Guss is added.
const HOST = "https://fridayhost.dev";

const PAYMENTS = ["paystack", "pesapal"];

// Remembered per business, in this browser.
const keyFor = (org: string, what: "hidden" | "seen" | "celebrated" | "skipped") => `friday.setup.${what}:${org}`;
function readSkipped(org: string): string[] {
  try {
    return (localStorage.getItem(keyFor(org, "skipped")) ?? "").split(",").filter(Boolean);
  } catch {
    return [];
  }
}
function readFlag(k: string): boolean {
  try {
    return localStorage.getItem(k) === "1";
  } catch {
    return false;
  }
}
function setFlag(k: string) {
  try {
    localStorage.setItem(k, "1");
  } catch {
    // private mode: for this visit only
  }
}

// Whether a list endpoint has at least one row; an app that's off counts as "not yet".
const any = (path: string) =>
  api.get<unknown>(path).then(
    (rows) => (Array.isArray(rows) ? rows.length > 0 : Array.isArray((rows as { items?: unknown[] })?.items) && (rows as { items: unknown[] }).items.length > 0),
    () => false,
  );

/** The steps for this business, each checked against its own data. */
export async function loadSteps(me: MyPermissions | null, currency: string): Promise<Step[]> {
  const on = (app: string) => appOn(me, app);
  const sells = on("invoicing") && on("inventory");
  const [trade, guss, products, dishes, units, vehicles, sold, staff, payments, etims] = await Promise.all([
    api.get<{ trade?: string }>("/orgs/trade").then((t) => !!t.trade && t.trade !== "other", () => true),
    api.get<{ connected: boolean; linked?: boolean; shared_available?: boolean }>("/guss/status").catch(() => null),
    on("inventory") ? any("/api/inventory/products?limit=1") : false,
    on("hospitality") ? any("/api/hospitality/menu") : false,
    on("properties") ? any("/api/properties/units") : false,
    on("fleets") ? any("/api/fleets/vehicles") : false,
    on("invoicing") ? any("/api/invoicing/invoices?limit=1") : false,
    api.get<unknown[]>("/orgs/members").then((m) => m.length > 1, () => false),
    listIntegrations().then((rows) => rows.some((r) => PAYMENTS.includes(r.provider)), () => false),
    api.get<{ enabled?: boolean }>("/orgs/etims").then((e) => !!e.enabled, () => false),
  ]);
  const steps: Step[] = [];
  // What the business does decides its apps (a restaurant gets the kitchen): first.
  steps.push({ key: "type", title: "Choose your business type", why: "Friday turns on the apps your type uses and suggests the ones you can turn off.", action: "Choose the type", to: "/apps", done: trade });
  // What the business sells first: its trade's own thing.
  if (on("hospitality"))
    steps.push({ key: "dish", title: "Add a dish and its recipe", why: "The recipe takes the ingredients out of stock with every plate sold, and shows how many servings are left.", action: "Open the menu", to: "/hospitality/menu", done: dishes });
  if (on("properties"))
    steps.push({ key: "units", title: "Add a property and its units", why: "Each unit's rent, tenant and lease, so rent reminders and receipts go out by themselves.", action: "Add a property", to: "/properties", done: units });
  if (on("fleets") && !on("hospitality") && !on("properties"))
    steps.push({ key: "vehicles", title: "Add a vehicle", why: "Its fuel, repairs and trips, and who's driving it today.", action: "Add a vehicle", to: "/fleets/vehicle", done: vehicles });
  if (on("inventory"))
    steps.push({
      key: "products",
      title: on("hospitality") ? "Add your ingredients and drinks" : "Add your products",
      why: "Names, prices and how many you have. You can import a spreadsheet, or fill Friday with sample data from Home to look around first.",
      action: "Add products",
      to: "/inventory/product",
      done: products,
    });
  if (sells)
    steps.push({ key: "sale", title: "Make your first sale", why: "Open the till, tap a product, take the money. Stock and books update by themselves.", action: "Open the till", to: "/pos.html", external: true, done: sold });
  steps.push({ key: "staff", title: "Add your staff", why: "Everyone gets their own sign-in. Till staff without email get just a name and a PIN.", action: "Add staff", to: "/people", done: staff });
  if (on("invoicing"))
    steps.push({ key: "payments", title: "Take M-Pesa and card payments", why: "Connect Paystack or Pesapal; a sale is marked paid only when the money arrives.", action: "Connect payments", to: "/apps?item=paystack", done: payments });
  // eTIMS is Kenya's (KRA); the business's currency says where it is.
  if (currency === "KES")
    steps.push({ key: "etims", title: "Send your sales to KRA (eTIMS)", why: "Once it's set up, every receipt goes to KRA by itself.", action: "Set up eTIMS", to: "/settings/business", done: etims });
  // Guss last: added in Friday Host, then each person links their own Telegram here.
  steps.push(
    guss?.connected
      ? { key: "guss", title: "Connect Guss on Telegram", why: "Record sales, stock and expenses by chat or voice, and get your money report on your phone.", action: "Link my Telegram", to: "/apps?item=guss", done: !!guss.linked }
      : guss?.shared_available
      ? { key: "guss", title: "Turn on Guss on Telegram", why: "Your shop assistant on Telegram, included with Friday Cloud: sales by chat or voice, stock and a money report on your phone. Nothing to set up.", action: "Turn on Guss", to: "/apps?item=guss", done: false }
      : { key: "guss", title: "Add Guss on Telegram", why: "Your shop assistant on Telegram: sales by chat or voice, stock and a money report on your phone. Added in Friday Host.", action: "Add Guss", to: `${HOST}/app/guss`, external: true, done: false },
  );
  return steps;
}

export function GetStarted() {
  const { session } = useAuth();
  const me = useMyPermissions();
  const { currency } = useOrgSettings();
  const org = session?.orgId ?? "";
  const allowed = !!me && (me.rules["settings.write"] !== undefined || me.role === "owner" || me.role === "admin");
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [hidden, setHidden] = useState(() => readFlag(keyFor(org, "hidden")));
  const [skipped, setSkipped] = useState<string[]>(() => readSkipped(org));
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const panelId = useId();
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setHidden(readFlag(keyFor(org, "hidden")));
    setSkipped(readSkipped(org));
  }, [org]);

  useEffect(() => {
    if (!allowed || hidden) return;
    let live = true;
    const load = () =>
      loadSteps(me, currency).then((s) => {
        if (!live) return;
        setSteps(s);
        // A new business sees it open once; after that it waits in its corner.
        if (!readFlag(keyFor(org, "seen")) && s.some((x) => !x.done)) {
          setFlag(keyFor(org, "seen"));
          setOpen(true);
        } else if (readFlag(keyFor(org, "seen")) && s.every((x) => x.done) && !readFlag(keyFor(org, "celebrated"))) {
          // The last step was done somewhere else: say so once, then go.
          setFlag(keyFor(org, "celebrated"));
          setOpen(true);
        }
      });
    void load();
    // Steps done in another screen tick when the owner comes back to the tab.
    const again = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", again);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", again);
    };
  }, [allowed, hidden, me, currency, org]);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        launcher.current?.focus();
      }
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open]);

  if (!allowed || hidden || !steps || steps.length === 0) return null;
  // A skipped step counts as settled (owner: "skip or pick something specific").
  const shown = steps.map((s) => ({ ...s, skipped: !s.done && skipped.includes(s.key) }));
  const done = shown.filter((s) => s.done || s.skipped).length;
  const allDone = done === steps.length;
  // Everything done and the panel closed: the guide has done its job.
  if (allDone && !open) return null;
  const next = shown.find((s) => !s.done && !s.skipped);
  const skip = (key: string, on: boolean) => {
    const list = on ? [...new Set([...skipped, key])] : skipped.filter((k) => k !== key);
    setSkipped(list);
    setPicked(null);
    try {
      localStorage.setItem(keyFor(org, "skipped"), list.join(","));
    } catch {
      // private mode: for this visit only
    }
  };
  const expanded = picked ?? next?.key ?? null;
  const pct = Math.round((done / steps.length) * 100);

  const hide = () => {
    setFlag(keyFor(org, "hidden"));
    setHidden(true);
  };

  return (
    <>
      {open ? (
        <div ref={panel} id={panelId} className="setup-panel" role="dialog" aria-modal="false" aria-labelledby={`${panelId}-title`} tabIndex={-1}>
          <div className="setup-head">
            <div>
              <h2 id={`${panelId}-title`} className="setup-title">
                {allDone ? "You're set up" : "Set up your business"}
              </h2>
              <p className="setup-sub">
                {allDone ? "Everything here is done. This guide goes away now." : `${done} of ${steps.length} done`}
              </p>
            </div>
            <button type="button" className="setup-close" aria-label="Close the setup guide" onClick={() => (setOpen(false), launcher.current?.focus())}>
              ×
            </button>
          </div>
          <div className="setup-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Setup progress">
            <span style={{ width: `${pct}%` }} />
          </div>
          <ol className="setup-steps">
            {shown.map((s) => {
              const isOpen = s.key === expanded && !s.done;
              return (
                <li key={s.key} className={`setup-step${s.done ? " is-done" : ""}${isOpen ? " is-open" : ""}`}>
                  <button type="button" className="setup-step-head" aria-expanded={isOpen} disabled={s.done} onClick={() => setPicked(s.key)}>
                    <span className="setup-mark" aria-hidden="true">
                      {s.done ? "✓" : ""}
                    </span>
                    <span className="setup-step-title">{s.title}</span>
                    {s.skipped ? <span className="setup-skipped">Skipped</span> : null}
                    {s.done ? <span className="sr-only"> (done)</span> : null}
                  </button>
                  {isOpen ? (
                    <div className="setup-step-body">
                      <p>{s.why}</p>
                      {s.external ? (
                        <a className="btn btn-primary" href={s.to}>
                          {s.action}
                        </a>
                      ) : (
                        <Link className="btn btn-primary" to={s.to} onClick={() => setOpen(false)}>
                          {s.action}
                        </Link>
                      )}
                      <button type="button" className="setup-skip" onClick={() => skip(s.key, !s.skipped)}>
                        {s.skipped ? "Undo skip" : "Skip"}
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {allDone ? null : (
            <button type="button" className="setup-hide" onClick={hide}>
              Don't show this again
            </button>
          )}
        </div>
      ) : null}
      {allDone ? null : (
        <button
          ref={launcher}
          type="button"
          className="setup-fab"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((o) => !o)}
        >
          <svg className="setup-ring" viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="15" />
            <circle cx="18" cy="18" r="15" strokeDasharray={`${(pct / 100) * 94.25} 94.25`} />
          </svg>
          Setup {done} of {steps.length}
        </button>
      )}
    </>
  );
}
