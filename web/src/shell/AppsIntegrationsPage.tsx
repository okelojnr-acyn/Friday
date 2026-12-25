import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ApiError, api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fetchCatalog, fetchTrade, installApp, saveTrade, uninstallApp, type TradeInfo } from "../lib/catalog";
import { gussStatus, turnOnSharedGuss } from "../lib/guss";
import { listIntegrations } from "../lib/integrations";
import { KERNEL_URL } from "../lib/runtimeConfig";
import type { AppCatalogEntry } from "../lib/types";
import { APP_ICONS } from "../ui/AppTile";
import { AppMark } from "../ui/AppMark";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { FieldWrap, Select } from "../ui/Field";
import { Icon, type IconName } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import { EtimsSection } from "./business/EtimsSection";
import { GussAccessCard } from "./GussAccessCard";
import { PROVIDERS, ProviderEditor, poweredApps, type ProviderDescriptor, type ProviderGroup } from "./integrations";

/** One card on the page: a Friday app or an integration. */
type Item =
  | { kind: "app"; key: string; label: string; group: string; enabled: boolean; app: AppCatalogEntry }
  | { kind: "integration"; key: string; label: string; group: string; enabled: boolean; provider: ProviderDescriptor };

const APPS_GROUP = "Friday apps";

/** What turning an app off does, and which apps that are on keep using it. */
export function offNote(app: AppCatalogEntry): string {
  const by = (app.needed_by ?? []).map((n) => APP_ICONS[n]?.label ?? n);
  const still = by.length ? ` ${by.join(" and ")} still use${by.length === 1 ? "s" : ""} it, so that keeps working.` : "";
  return `Turning it off hides it for everyone and keeps its records; turn it back on any time.${still}`;
}
// Integrations grouped by the job they do (owner, 2026-11-28). A group
// with nothing in it isn't shown.
const GROUPS: [typeof APPS_GROUP | ProviderGroup, IconName][] = [
  [APPS_GROUP, "apps"],
  ["Get paid", "credit-card"],
  ["Pay out", "send"],
  ["Tell customers", "mail"],
  ["Tell the team", "message-circle"],
  ["Schedule", "calendar"],
  ["Money & web3", "wallet"],
  ["Tax", "receipt"],
];

function ItemIcon({ item }: { item: Item }) {
  if (item.kind === "integration" && item.provider.logo) {
    return (
      <span className="hub-icon">
        <img src={item.provider.logo} alt="" width={26} height={26} />
      </span>
    );
  }
  const a = item.kind === "app" ? APP_ICONS[item.key] : undefined;
  const icon = a?.icon ?? (item.kind === "integration" ? item.provider.icon : "app-window");
  return (
    <span className="hub-icon" style={{ color: a?.color ?? "var(--accent)" }}>
      {a && item.kind === "app" ? <AppMark app={item.key} size={24} /> : <Icon name={icon} size={22} />}
    </span>
  );
}

const keptKey = (org: string | undefined) => `friday.apps.kept.${org ?? ""}`;
function readKept(org: string | undefined): string {
  try {
    return localStorage.getItem(keptKey(org)) ?? "";
  } catch {
    return "";
  }
}

/** What the business does, and turning off in one go the apps that trade
 * doesn't usually use (records kept; owners and admins). Nothing changes
 * until they say so: setting the trade turns no app off. */
function TradeCard({ apps, onChanged }: { apps: AppCatalogEntry[]; onChanged: () => void }) {
  const { session } = useAuth();
  const [info, setInfo] = useState<TradeInfo | null>(null);
  const [choice, setChoice] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState(() => readKept(session?.orgId));
  const [turnedOn, setTurnedOn] = useState<string[]>([]);

  function loadTrade() {
    void fetchTrade().then((i) => {
      setInfo(i);
      setChoice(i?.trade ?? "");
    });
  }
  useEffect(loadTrade, []);

  // An older kernel can't say: nothing to suggest.
  if (!info) return null;
  const tradeLabel = info.trades.find((t) => t.key === info.trade)?.label ?? info.trade;
  const unusual = apps.filter((a) => a.installed && a.usual === false);
  const names = unusual.map((a) => APP_ICONS[a.name]?.label ?? a.label);
  const seen = `${info.trade}:${unusual.map((a) => a.name).sort().join(",")}`;
  const one = unusual.length === 1;

  async function save() {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await saveTrade(choice);
      setTurnedOn(saved?.turned_on ?? []);
      setEditing(false);
      loadTrade();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setError(null);
    try {
      for (const a of unusual) await uninstallApp(a.name);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not turn them off");
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  function keep() {
    try {
      localStorage.setItem(keptKey(session?.orgId), seen);
    } catch {
      // A private window: it asks again next time.
    }
    setKept(seen);
  }

  // Friday Host sets the type (one source for websites, samples and Guss).
  if (info.managed) {
    return (
      <div className="hub-trade-line">
        <span className="field-label">Business: {tradeLabel || "not set"}</span>
        <span className="field-label">Set in Friday Host (Settings, Business type), so your website, samples and Guss follow it.</span>
      </div>
    );
  }
  if (!info.trade || editing) {
    return (
      <Card className="hub-trade">
        <FieldWrap label="What does the business do?" hint="Friday turns on the apps it uses, and suggests the ones you can turn off.">
          <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value="" disabled>
              Choose…
            </option>
            {info.trades.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </Select>
        </FieldWrap>
        {error ? <div className="error-banner">{error}</div> : null}
        <div className="hub-trade-actions">
          <Button variant="primary" disabled={busy || !choice} onClick={save}>
            {busy ? "Saving…" : "Save"}
          </Button>
          {editing ? (
            <Button disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          ) : null}
        </div>
      </Card>
    );
  }
  const change = (
    <Button variant="ghost" disabled={busy} onClick={() => setEditing(true)}>
      Change
    </Button>
  );
  const onNote = turnedOn.length ? (
    <span className="field-label">
      Turned on for a business like yours: {turnedOn.map((n) => apps.find((a) => a.name === n)?.label ?? APP_ICONS[n]?.label ?? n).join(", ")}.
    </span>
  ) : null;
  if (!unusual.length || kept === seen) {
    return (
      <div className="hub-trade-line">
        <span className="field-label">Business: {tradeLabel}</span>
        {change}
        {onNote}
      </div>
    );
  }
  return (
    <Card className="hub-trade">
      <p style={{ margin: 0 }}>
        A business like yours ({tradeLabel}) doesn&apos;t usually use {names.join(", ")}. Turn {one ? "it" : "them"} off? The
        records are kept, and you can turn {one ? "it" : "them"} back on any time.
      </p>
      {error ? <div className="error-banner">{error}</div> : null}
      <div className="hub-trade-actions">
        <Button variant="primary" disabled={busy} onClick={turnOff}>
          {busy ? "Turning off…" : one ? `Turn off ${names[0]}` : "Turn them off"}
        </Button>
        <Button disabled={busy} onClick={keep}>
          Keep {one ? "it" : "them"}
        </Button>
        {change}
      </div>
    </Card>
  );
}

/** Apps & integrations (owner's design, 2026-11-21): Friday's apps and
 * the outside services it connects to on one page. A left rail (Home,
 * All, Enabled, sections), search, and cards; a card opens Install /
 * Uninstall for an app or the settings for an integration. Replaces the
 * old Apps table and Settings > Integrations. */
export function AppsIntegrationsPage() {
  const { session } = useAuth();
  // Integrations and their keys are the owner's (owner rule 2026-12-03);
  // admins and staff connect their own accounts on their Minions page.
  const canManage = session?.role === "owner";
  // Friday's own apps: owners and admins turn them on and off.
  const canApps = session?.role === "owner" || session?.role === "admin";
  const [params, setParams] = useSearchParams();
  const [apps, setApps] = useState<AppCatalogEntry[] | null>(null);
  const [connected, setConnected] = useState<Set<string>>(new Set());
  // Friday Cloud: Friday Host's shared Guss (null: this Friday has none).
  const [sharedGuss, setSharedGuss] = useState<{ on: boolean } | null>(null);
  const [sharedErr, setSharedErr] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [query, setQuery] = useState("");
  const view = params.get("view") ?? "home";
  const open = params.get("item");

  function load() {
    fetchCatalog()
      .then(setApps)
      .catch((err) => {
        setApps([]);
        setError(err instanceof ApiError ? err.message : "Could not load apps");
      });
    Promise.all([
      listIntegrations(),
      // DigiTax lives in the eTIMS settings (owners and admins only).
      canManage
        ? api.get<{ mode: string; digitax_key_set?: boolean }>("/orgs/etims").catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([rows, etims]) => {
        const on = new Set(rows.map((r) => r.provider));
        if (etims?.mode === "digitax" && etims.digitax_key_set) on.add("digitax");
        setConnected(on);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load integrations"));
    // Its own call: an older kernel mustn't hide the integrations.
    gussStatus()
      .then((s) => setSharedGuss(s.shared_available ? { on: !!s.shared } : null))
      .catch(() => setSharedGuss(null));
  }
  useEffect(load, []);

  const items: Item[] = useMemo(
    () => [
      ...(apps ?? []).map(
        (app): Item => ({ kind: "app", key: app.name, label: APP_ICONS[app.name]?.label ?? app.label, group: APPS_GROUP, enabled: app.installed, app }),
      ),
      // A legacy provider (Acyn Wallet) only for a business already on it.
      ...PROVIDERS.filter((p) => !p.legacy || connected.has(p.key)).map(
        (p): Item => ({
          kind: "integration",
          key: p.key,
          label: p.label,
          group: p.group,
          enabled: connected.has(p.key) || (p.key === "guss" && !!sharedGuss?.on),
          provider: p,
        }),
      ),
    ],
    [apps, connected, sharedGuss],
  );

  function go(next: Record<string, string | null>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    setParams(p, { replace: true });
  }

  const q = query.trim().toLowerCase();
  const shown = items.filter(
    (i) =>
      (!q ||
        i.label.toLowerCase().includes(q) ||
        i.group.toLowerCase().includes(q) ||
        (i.kind === "integration" && poweredApps(i.provider).toLowerCase().includes(q))) &&
      (view !== "enabled" || i.enabled) &&
      (view === "home" || view === "all" || view === "enabled" || i.group === view),
  );
  const sections: [string, Item[]][] =
    view === "all" || view === "enabled" || q
      ? [[view === "enabled" ? "Enabled" : q ? "Results" : "All", [...shown].sort((a, b) => a.label.localeCompare(b.label))]]
      : GROUPS.map(([g]) => [g, shown.filter((i) => i.group === g)] as [string, Item[]]).filter(([, l]) => l.length);
  const enabledCount = items.filter((i) => i.enabled).length;
  const current = items.find((i) => i.key === open) ?? null;

  async function toggleApp(app: AppCatalogEntry) {
    setPending(true);
    setError(null);
    try {
      await (app.installed ? uninstallApp(app.name) : installApp(app.name));
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update the app");
    } finally {
      setPending(false);
    }
  }

  // Where Google's consent screen sends the browser back.
  const google = params.get("google_calendar");

  const navButton = (id: string, label: string, icon?: IconName, count?: number) => (
    <button
      key={id}
      type="button"
      className={`hub-nav-item${view === id ? " active" : ""}`}
      aria-current={view === id ? "page" : undefined}
      onClick={() => go({ view: id === "home" ? null : id })}
    >
      {icon ? <Icon name={icon} size={16} /> : null}
      <span>{label}</span>
      {count !== undefined ? <span className="hub-nav-count">{count}</span> : null}
    </button>
  );

  return (
    <div className="page">
      <div className="hub">
        <nav className="hub-nav" aria-label="Apps and integrations">
          {navButton("home", "Home")}
          {navButton("all", "All")}
          {navButton("enabled", "Enabled", undefined, enabledCount)}
          <hr />
          {GROUPS.filter(([g]) => items.some((i) => i.group === g)).map(([g, icon]) => navButton(g, g, icon))}
        </nav>
        <div className="hub-main">
          <div className="hub-head">
            <h1 className="page-title" style={{ margin: 0 }}>
              Apps & integrations
            </h1>
            <label className="hub-search">
              <Icon name="search" size={16} />
              <input
                type="search"
                placeholder="Search apps and integrations"
                aria-label="Search apps and integrations"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>
          {google === "connected" ? <Badge tone="success">Google Calendar connected</Badge> : null}
          {google === "error" ? (
            <div className="error-banner">Could not connect Google Calendar. Check the client ID and secret and try again.</div>
          ) : null}
          {error ? <div className="error-banner">{error}</div> : null}
          {canApps && apps && view === "home" && !q ? <TradeCard apps={apps} onChanged={load} /> : null}
          {apps === null ? <div className="spinner">Loading…</div> : null}
          {apps !== null && sections.length === 0 ? <p className="field-label">Nothing matches.</p> : null}
          {sections.map(([title, list]) => (
            <section key={title} className="hub-section">
              <h2>
                {view === "home" && !q ? (
                  <button type="button" onClick={() => go({ view: title })}>
                    {title}{" "}
                    <span style={{ display: "inline-flex", transform: "rotate(-90deg)" }}>
                      <Icon name="chevron-down" size={14} />
                    </span>
                  </button>
                ) : (
                  title
                )}
              </h2>
              <div className="hub-grid">
                {list.map((i) => (
                  <button key={`${i.kind}:${i.key}`} type="button" className="hub-card" onClick={() => go({ item: i.key })}>
                    <ItemIcon item={i} />
                    <span className="hub-card-text">
                      <span className="hub-card-label">{i.label}</span>
                      {i.kind === "integration" ? <span className="hub-card-sub">{poweredApps(i.provider)}</span> : null}
                    </span>
                    {i.enabled ? <span className="hub-dot" title={i.kind === "app" ? "On" : "Connected"} /> : null}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>

      {current ? (
        <Modal title={current.label} onClose={() => go({ item: null, google_calendar: null })}>
          <div style={{ display: "grid", gap: 14 }}>
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <ItemIcon item={current} />
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <Badge tone={current.enabled ? "success" : "neutral"}>
                  {current.kind === "app"
                    ? current.enabled
                      ? "On"
                      : "Off"
                    : current.enabled
                      ? "Connected"
                      : "Not connected"}
                </Badge>
              </div>
            </div>
            {current.kind === "app" ? (
              <>
                <p style={{ margin: 0 }}>{current.app.description}</p>
                {current.enabled ? <p className="field-label" style={{ margin: 0 }}>{offNote(current.app)}</p> : null}
                {canApps ? (
                  <div>
                    <Button
                      variant={current.enabled ? "danger" : "primary"}
                      disabled={pending}
                      onClick={() => toggleApp(current.app)}
                    >
                      {pending ? "Working…" : current.enabled ? "Turn off" : "Turn on"}
                    </Button>
                  </div>
                ) : (
                  <p className="field-label">Only owners and admins turn apps on and off.</p>
                )}
              </>
            ) : (
              <>
                <p style={{ margin: 0 }}>{current.provider.blurb}</p>
                <section aria-labelledby="hub-powers-title">
                  <h3 id="hub-powers-title" className="hub-powers-title">
                    What it does in Friday
                  </h3>
                  <ul className="hub-powers">
                    {current.provider.powers.map((p) => (
                      <li key={`${p.app}:${p.does}`}>
                        <strong>{p.app}</strong>: {p.does}
                      </li>
                    ))}
                  </ul>
                </section>
                {current.provider.webhook === "paste" ? (
                  <p style={{ margin: 0 }}>
                    Webhook URL: <code style={{ userSelect: "all", wordBreak: "break-all" }}>{webhookUrl(current.key, session?.orgId)}</code>
                  </p>
                ) : current.provider.webhook === "automatic" ? (
                  <p style={{ margin: 0 }}>Friday gives {current.provider.label} its webhook address itself; nothing to paste.</p>
                ) : null}
                {current.provider.etims ? (
                  <EtimsSection canEdit={canManage} digitaxOnly />
                ) : current.key === "guss" && sharedGuss && !connected.has("guss") ? (
                  sharedGuss.on ? (
                    <p style={{ margin: 0 }}>Guss comes with Friday Cloud: nothing to set up. Link your Telegram below.</p>
                  ) : (
                    <div>
                      <p style={{ margin: "0 0 8px" }}>
                        Guss comes with Friday Cloud: no bot to make and nothing to pay. Turn it on, then link your Telegram.
                      </p>
                      {sharedErr ? <div className="error-banner" role="alert" style={{ marginBottom: 8 }}>{sharedErr}</div> : null}
                      <Button
                        variant="primary"
                        onClick={() =>
                          turnOnSharedGuss()
                            .then(() => {
                              setSharedErr("");
                              load();
                            })
                            .catch((err) => setSharedErr(err instanceof ApiError ? err.message : "Could not turn on Guss"))
                        }
                      >
                        Turn on Guss
                      </Button>
                    </div>
                  )
                ) : (
                  <ProviderEditor
                    key={current.key}
                    provider={current.provider}
                    connected={current.enabled}
                    canManage={canManage}
                    onChanged={load}
                  />
                )}
                {current.key === "guss" && current.enabled ? <GussAccessCard canManage={canManage} /> : null}
              </>
            )}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

/** Where a payment provider sends its events: this Friday's own address,
 * on whatever domain it runs; the kernel passes them to invoicing. SMS
 * delivery reports name the business (they carry only a message id). */
function webhookUrl(provider: string, orgId = ""): string {
  const url = new URL(`${KERNEL_URL.replace(/\/$/, "")}/external/webhooks/${provider}`, window.location.origin);
  if (provider === "africastalking") url.searchParams.set("org", orgId);
  return url.href;
}
