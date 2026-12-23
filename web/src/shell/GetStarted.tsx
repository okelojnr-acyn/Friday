import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { listIntegrations } from "../lib/integrations";
import { Card } from "../ui/Card";

/** Home's "Get started" list for a new business (owner 2026-12-23: a tester
 * finished setup and didn't know what to do next). Each step ticks itself
 * from the business's own data; the list goes once every step is done or
 * the owner hides it. */

type Step = { key: string; title: string; why: string; to: string; external?: boolean; done: boolean };

const HIDDEN = "friday.getStarted.hidden";
const PAYMENTS = ["paystack", "pesapal"];

function hidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN) === "1";
  } catch {
    return false;
  }
}

// Whether a list endpoint has at least one row; an app that's off counts as "not yet".
const any = (path: string) =>
  api.get<unknown[]>(path).then((rows) => Array.isArray(rows) && rows.length > 0, () => false);

export function GetStarted({ sells }: { sells: boolean }) {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [gone, setGone] = useState(hidden);

  useEffect(() => {
    if (gone) return;
    let live = true;
    Promise.all([
      any("/api/inventory/products?limit=1"),
      any("/api/invoicing/invoices?limit=1"),
      api.get<unknown[]>("/orgs/members").then((m) => m.length > 1, () => false),
      listIntegrations().then((rows) => rows.some((r) => PAYMENTS.includes(r.provider)), () => false),
      api.get<{ enabled?: boolean }>("/orgs/etims").then((e) => !!e.enabled, () => false),
    ]).then(([products, sold, staff, payments, etims]) => {
      if (!live) return;
      setSteps([
        { key: "products", title: "Add your products", why: "Names, prices and how many you have. Or add sample data above to look around first.", to: "/inventory/product", done: products },
        ...(sells
          ? [{ key: "sale", title: "Make your first sale", why: "Open the till, tap a product, take the money. Stock and books update by themselves.", to: "/pos.html", external: true, done: sold }]
          : []),
        { key: "staff", title: "Add your staff", why: "Each person gets their own sign-in and a PIN for the till.", to: "/people", done: staff },
        { key: "payments", title: "Take M-Pesa and card payments", why: "Connect Paystack or Pesapal; a sale is marked paid only when the money arrives.", to: "/apps?item=paystack", done: payments },
        { key: "etims", title: "Send your sales to KRA (eTIMS)", why: "Every receipt goes to KRA by itself once eTIMS is set up.", to: "/settings/business", done: etims },
      ]);
    });
    return () => {
      live = false;
    };
  }, [gone, sells]);

  if (gone || !steps || steps.every((s) => s.done)) return null;
  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);

  const hide = () => {
    try {
      localStorage.setItem(HIDDEN, "1");
    } catch {
      // Private mode: hidden for this visit only.
    }
    setGone(true);
  };

  return (
    <Card className="get-started" aria-labelledby="get-started-title">
      <div className="get-started-head">
        <div>
          <h2 id="get-started-title" className="sample-card-title">
            Get started
          </h2>
          <p className="sample-card-text">
            {done} of {steps.length} done. Each step ticks itself once it's done.
          </p>
        </div>
        <button type="button" className="sample-banner-btn" onClick={hide}>
          Hide this
        </button>
      </div>
      <ol className="get-started-list">
        {steps.map((s, i) => {
          const label = (
            <>
              <span className="get-started-mark" aria-hidden="true">
                {s.done ? "✓" : i + 1}
              </span>
              <span>
                <strong>{s.title}</strong>
                {s.done ? <span className="sr-only"> (done)</span> : null}
                <span className="get-started-why">{s.why}</span>
              </span>
            </>
          );
          const cls = `get-started-step${s.done ? " is-done" : ""}${s === next ? " is-next" : ""}`;
          return (
            <li key={s.key}>
              {s.external ? (
                <a className={cls} href={s.to}>
                  {label}
                </a>
              ) : (
                <Link className={cls} to={s.to}>
                  {label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
