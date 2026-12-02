import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { KERNEL_URL } from "./runtimeConfig";
import { loadSession } from "./session";
import { useAuth } from "./auth";
import { browserTimeZone } from "./localTime";

/** Organisation settings every screen needs (kernel GET /orgs/settings):
 * the currency money is shown in, and how tax works at the till. */
export interface TaxRate {
  code: string;
  name: string;
  rate_bp: number;
}

/** Business settings > Tax (kernel core.orgs.tax_profile). The till's
 * tax_rate_bp follows from it: the default rate when VAT-registered. */
export interface TaxProfile {
  vat_registered: boolean;
  tax_pin: string;
  default_code: string;
  rates: TaxRate[];
  receipt_show_pin: boolean;
  receipt_show_breakdown: boolean;
  receipt_footer: string;
  receipt_address?: string;
  receipt_phone?: string;
}

/** Store settings: the online store's look (kernel core.orgs.storefront). */
export interface Storefront {
  store_name: string;
  tagline: string;
  logo_url: string;
  primary_color: string;
  accent_color: string;
  background_color: string;
  text_color: string;
  heading_font: string;
  body_font: string;
  corners: "square" | "soft" | "round";
}

export interface OrgSettings {
  name: string;
  currency: string;
  tax_rate_bp: number;
  prices_include_tax: boolean;
  /** Missing on a kernel older than the Tax section. */
  tax?: TaxProfile;
  /** What the business takes (Business settings > Payment methods).
   * Missing on an older kernel: everything is on. */
  payment_methods?: string[];
  /** Missing on a kernel older than Store settings. */
  storefront?: Storefront;
  /** The business's time zone (its days, months, books); "" = not set yet.
   * Missing on an older kernel. */
  time_zone?: string;
  /** The usual currency in that time zone ("" when none). */
  suggested_currency?: string;
}

// Until the org's own settings arrive, money shows in the default the
// kernel gives new organisations.
const DEFAULTS: OrgSettings = { name: "", currency: "KES", tax_rate_bp: 1600, prices_include_tax: true };

// formatMoney is called from plain functions (list cells, CSV), not only
// components, so the current settings also live here.
let current: OrgSettings = DEFAULTS;

export function currentOrgSettings(): OrgSettings {
  return current;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(currency: string, whole: boolean): Intl.NumberFormat {
  const key = `${currency}:${whole}`;
  let f = formatters.get(key);
  if (!f) {
    try {
      // The viewer's own number style (separators, symbol); the currency
      // is the record's, never converted.
      f = new Intl.NumberFormat(undefined, {
        style: "currency",
        currency,
        minimumFractionDigits: whole ? 0 : 2,
        maximumFractionDigits: whole ? 0 : 2,
      });
    } catch {
      f = new Intl.NumberFormat(undefined, { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
    }
    formatters.set(key, f);
  }
  return f;
}

/** "KES 1,250.00" (in the viewer's style) in the org's currency (or `currency` when a document
 * carries its own). `whole` drops the cents, for headline numbers. */
export function formatMoney(cents: number, opts?: { currency?: string; whole?: boolean }): string {
  const currency = (opts?.currency || current.currency || "KES").toUpperCase();
  return formatter(currency, !!opts?.whole).format((Number(cents) || 0) / 100);
}

const Ctx = createContext<OrgSettings>(DEFAULTS);

export function OrgSettingsProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [settings, setSettings] = useState<OrgSettings>(current);

  useEffect(() => {
    if (!session) return;
    const load = () =>
      api
        .get<OrgSettings>("/orgs/settings")
        .then((s) => {
          current = s;
          setSettings(s);
        })
        .catch(() => {
          // An older kernel without settings: keep the defaults.
        });
    void load();
    // Tell the kernel this person's time zone (it also sets a new
    // business's, from its owner). Once per sign-in; an older kernel 404s.
    const tz = browserTimeZone();
    const key = `friday.tz.sent:${session.orgId}`;
    let sent = "";
    try {
      sent = sessionStorage.getItem(key) ?? "";
    } catch {
      // storage blocked: send anyway
    }
    if (tz && sent !== tz) {
      api
        .put<{ org_time_zone: string; currency: string }>("/auth/me/time-zone", { time_zone: tz })
        .then((r) => {
          try {
            sessionStorage.setItem(key, tz);
          } catch {
            // fine
          }
          if (r.org_time_zone !== current.time_zone || r.currency !== current.currency) void load();
        })
        .catch(() => {});
    }
  }, [session?.orgId, session?.token]);

  return <Ctx.Provider value={settings}>{children}</Ctx.Provider>;
}

export function useOrgSettings(): OrgSettings {
  return useContext(Ctx);
}

/** Saves settings (owners and admins) and updates every screen. */
export async function saveOrgSettings(patch: Partial<Omit<OrgSettings, "name">>): Promise<OrgSettings> {
  const s = await api.put<OrgSettings>("/orgs/settings", patch);
  current = s;
  return s;
}

/** The logo upload (kernel PUT/DELETE /orgs/storefront/logo): PNG, JPEG or
 * WebP up to 2 MB, kept as is (a logo's transparency matters). Answers
 * the logo's public URL; an older kernel answers 404. */
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const LOGO_MAX_BYTES = 2 << 20;

export async function sendLogo(file: File | null): Promise<string> {
  const token = loadSession()?.token;
  const res = await fetch(`${KERNEL_URL}/orgs/storefront/logo`, {
    method: file ? "PUT" : "DELETE",
    body: file,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(file ? { "Content-Type": file.type } : {}),
    },
  }).catch(() => {
    throw new ApiError(0, "Can't reach the Friday server");
  });
  const body = (await res.json().catch(() => ({}))) as { logo_url?: string; error?: string };
  if (!res.ok) throw new ApiError(res.status, body.error ?? res.statusText);
  return body.logo_url ?? "";
}
