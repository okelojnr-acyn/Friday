import { useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import { api, ApiError } from "../lib/api";
import { contrast } from "../lib/contrast";
import {
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  saveOrgSettings,
  sendLogo,
  useOrgSettings,
  type Storefront,
} from "../lib/orgSettings";
import { Button } from "../ui/Button";
import { FieldWrap, Input, Select } from "../ui/Field";
import { SaveRow } from "./business/SaveRow";
import { StoresAndSites } from "./StoresAndSites";

// Same list as the kernel's org.StoreFonts.
const FONTS = [
  "Inter",
  "DM Sans",
  "Manrope",
  "Plus Jakarta Sans",
  "Work Sans",
  "Nunito",
  "Poppins",
  "Outfit",
  "Fraunces",
  "Playfair Display",
  "Lora",
  "DM Serif Display",
  "Space Grotesk",
  "Sora",
  "Lexend",
];

const DEFAULT_LOOK: Storefront = {
  store_name: "",
  tagline: "",
  logo_url: "",
  primary_color: "#1f2937",
  accent_color: "#f59e0b",
  background_color: "#ffffff",
  text_color: "#111827",
  heading_font: "DM Sans",
  body_font: "Inter",
  corners: "soft",
};

const COLORS = [
  ["primary_color", "Main colour", "Buttons, header"],
  ["accent_color", "Accent", "Prices, links"],
  ["background_color", "Background", "Page"],
  ["text_color", "Text", "Body copy"],
] as const;

const RADIUS = { square: 0, soft: 10, round: 22 } as const;

const WEBSITE_IN_FRIDAY_HOST = "https://fridayhost.dev/app/website";

/** Colour pairs that are hard to read, in plain words (WCAG AA). */
function contrastProblems(l: Storefront): string[] {
  const out: string[] = [];
  const check = (a: string, b: string, min: number, msg: string) => {
    const r = contrast(a, b);
    if (r && r < min) out.push(`${msg} (${r.toFixed(1)}:1, aim for ${min}:1).`);
  };
  check(l.text_color, l.background_color, 4.5, "The text is hard to read on the background");
  check("#ffffff", l.primary_color, 4.5, "White button text is hard to read on the main colour");
  check(l.accent_color, l.background_color, 3, "The accent is faint on the background");
  return out;
}

/** Store settings: the brand of the business's website (colours, fonts,
 * corners, logo). Layout, pages and wording are Friday Host's; the
 * website takes this brand through GET /public/storefront. */
export function StoreSettingsPage() {
  const { session } = useAuth();
  const canEdit = session?.role === "owner" || session?.role === "admin";
  const settings = useOrgSettings();
  const [look, setLook] = useState<Storefront>(settings.storefront ?? DEFAULT_LOOK);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  // An older kernel has no logo upload: the https link field stands in.
  const [linkOnly, setLinkOnly] = useState(false);
  const [siteUrl, setSiteUrl] = useState("");
  const [reloadSite, setReloadSite] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const oldKernel = !settings.storefront && settings.name !== "";

  useEffect(() => {
    if (settings.storefront) setLook(settings.storefront);
  }, [settings.storefront]);

  // The website's address: Friday Host names it on the shop key it makes.
  useEffect(() => {
    if (!canEdit) return;
    api
      .get<{ origins: string[] }[]>("/orgs/shop-keys")
      .then((keys) => setSiteUrl(keys.flatMap((k) => k.origins).find((o) => o.startsWith("https://")) ?? ""))
      .catch(() => {});
  }, [canEdit]);

  // Load the two chosen fonts for the preview.
  useEffect(() => {
    const families = [...new Set([look.heading_font, look.body_font])]
      .map((f) => `family=${encodeURIComponent(f)}:wght@400;600;700`)
      .join("&");
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = `https://fonts.googleapis.com/css2?${families}&display=swap`;
    document.head.appendChild(link);
    return () => link.remove();
  }, [look.heading_font, look.body_font]);

  const set = <K extends keyof Storefront>(key: K, value: Storefront[K]) => {
    setSaved(false);
    setLook((l) => ({ ...l, [key]: value }));
  };

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await saveOrgSettings({ storefront: look });
      setSaved(true);
      setReloadSite((n) => n + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  async function changeLogo(file: File | null) {
    setError(null);
    if (file && !LOGO_TYPES.includes(file.type)) return setError("The logo is a PNG, JPEG or WebP image.");
    if (file && file.size > LOGO_MAX_BYTES) return setError("The logo is over 2 MB. Save a smaller copy and try again.");
    setLogoBusy(true);
    try {
      const url = await sendLogo(file);
      setLook((l) => ({ ...l, logo_url: url }));
      setReloadSite((n) => n + 1);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 405)) {
        setLinkOnly(true);
      } else {
        setError(err instanceof ApiError ? err.message : "Could not save the logo.");
      }
    } finally {
      setLogoBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const name = look.store_name || settings.name || "Your business";
  const radius = RADIUS[look.corners];
  const problems = contrastProblems(look);
  const logo = look.logo_url.startsWith("https://") || look.logo_url.startsWith("http://localhost") ? look.logo_url : "";

  return (
    <div className="page" style={{ maxWidth: 1100 }}>
      <div className="page-header">
        <h1 className="page-title">Store settings</h1>
        <span className="field-label">Your websites, your stores, and your brand</span>
      </div>
      <p className="field-label" style={{ marginTop: 0 }}>
        <a href={WEBSITE_IN_FRIDAY_HOST} target="_blank" rel="noopener noreferrer">
          Change layout, pages and wording in Friday Host
        </a>
        . The name, colours, fonts and logo are the same in both places: change them here or there, and the other follows within a few minutes.
      </p>
      {oldKernel ? <div className="error-banner">Update Friday in Friday Host to save store settings.</div> : null}
      <StoresAndSites canEdit={canEdit} owner={session?.role === "owner"} />
      <h2 style={{ fontSize: 18, margin: "0 0 8px" }}>Brand, shared by all your websites</h2>
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}

      <div
        style={{
          display: "grid",
          gap: 16,
          gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))",
          alignItems: "start",
        }}
      >
        <div className="card card-padded form-grid">
          <FieldWrap label="Logo">
            <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              {logo ? (
                <img
                  src={logo}
                  alt="Your logo"
                  width={96}
                  height={48}
                  style={{ objectFit: "contain", background: look.primary_color, borderRadius: 8, padding: 4 }}
                />
              ) : null}
              {linkOnly ? null : (
                <>
                  <input
                    ref={fileRef}
                    type="file"
                    accept={LOGO_TYPES.join(",")}
                    hidden
                    onChange={(e) => void changeLogo(e.target.files?.[0] ?? null)}
                  />
                  <Button type="button" disabled={!canEdit || logoBusy} onClick={() => fileRef.current?.click()}>
                    {logoBusy ? "Saving…" : logo ? "Change logo" : "Upload logo"}
                  </Button>
                  {logo ? (
                    <Button type="button" variant="ghost" disabled={!canEdit || logoBusy} onClick={() => void changeLogo(null)}>
                      Remove
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          </FieldWrap>
          {linkOnly ? (
            <FieldWrap label="Logo link (https://)">
              <Input
                value={look.logo_url}
                maxLength={500}
                placeholder="https://…/logo.png"
                disabled={!canEdit}
                onChange={(e) => set("logo_url", e.target.value)}
              />
              <span className="field-label">Update Friday in Friday Host to upload the logo instead.</span>
            </FieldWrap>
          ) : (
            <span className="field-label" style={{ marginTop: -8 }}>
              PNG, JPEG or WebP, up to 2 MB. It's saved as soon as you pick it.
            </span>
          )}
          {COLORS.map(([key, label, hint]) => (
            <FieldWrap key={key} label={`${label} · ${hint}`}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  type="color"
                  aria-label={label}
                  value={look[key]}
                  disabled={!canEdit}
                  onChange={(e) => set(key, e.target.value)}
                  style={{ width: 44, height: 36, padding: 0, border: "none", background: "none" }}
                />
                <Input
                  value={look[key]}
                  maxLength={7}
                  disabled={!canEdit}
                  aria-label={`${label} hex code`}
                  spellCheck={false}
                  onChange={(e) => set(key, e.target.value)}
                />
              </div>
            </FieldWrap>
          ))}
          {problems.length ? (
            <div role="status" className="field-label" style={{ color: "var(--danger-text)" }}>
              {problems.map((p) => (
                <div key={p}>{p}</div>
              ))}
            </div>
          ) : null}
          <FieldWrap label="Heading font">
            <Select value={look.heading_font} disabled={!canEdit} onChange={(e) => set("heading_font", e.target.value)}>
              {FONTS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </Select>
          </FieldWrap>
          <FieldWrap label="Body font">
            <Select value={look.body_font} disabled={!canEdit} onChange={(e) => set("body_font", e.target.value)}>
              {FONTS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </Select>
          </FieldWrap>
          <FieldWrap label="Corners">
            <Select value={look.corners} disabled={!canEdit} onChange={(e) => set("corners", e.target.value as Storefront["corners"])}>
              <option value="square">Square</option>
              <option value="soft">Soft</option>
              <option value="round">Round</option>
            </Select>
          </FieldWrap>
          <SaveRow canEdit={canEdit && !oldKernel} saving={saving} error={error} onSave={save} />
          {saved ? (
            <span className="field-label" role="status">
              Saved. Your website picks it up the next time it's opened.
            </span>
          ) : null}
        </div>

        <div style={{ display: "grid", gap: 16, position: "sticky", top: 16 }}>
          <div className="card" aria-label="Preview of your brand" style={{ overflow: "hidden" }}>
            <div style={{ background: look.background_color, color: look.text_color, fontFamily: `"${look.body_font}", sans-serif` }}>
              <div
                style={{
                  background: look.primary_color,
                  color: "#fff",
                  padding: "14px 18px",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                {logo ? <img src={logo} alt="" style={{ height: 28, maxWidth: 120, objectFit: "contain" }} /> : null}
                <strong style={{ fontFamily: `"${look.heading_font}", serif`, fontSize: 18 }}>{name}</strong>
              </div>
              <div style={{ padding: 18 }}>
                <h2 style={{ fontFamily: `"${look.heading_font}", serif`, margin: "0 0 4px", fontSize: 26 }}>{name}</h2>
                {look.tagline ? <p style={{ margin: "0 0 16px", opacity: 0.75 }}>{look.tagline}</p> : null}
                <div
                  style={{
                    borderRadius: radius,
                    padding: 12,
                    boxShadow: `0 1px 0 ${look.text_color}22`,
                    display: "grid",
                    gap: 4,
                    maxWidth: 220,
                  }}
                >
                  <div style={{ height: 64, borderRadius: radius, background: `${look.primary_color}14` }} />
                  <div style={{ fontWeight: 600 }}>A product</div>
                  <div style={{ color: look.accent_color, fontWeight: 700 }}>{settings.currency} 380</div>
                  <span
                    aria-hidden="true"
                    style={{
                      textAlign: "center",
                      borderRadius: radius,
                      padding: "8px 0",
                      background: look.primary_color,
                      color: "#fff",
                      fontWeight: 600,
                    }}
                  >
                    Add to basket
                  </span>
                </div>
              </div>
            </div>
          </div>
          {siteUrl ? (
            <div className="card" style={{ overflow: "hidden" }}>
              <iframe
                key={reloadSite}
                // ?embed=1: the site lets this screen (and no other site) show it in a frame.
                src={`${siteUrl.replace(/\/$/, "")}/?embed=1`}
                title="Your website"
                loading="lazy"
                sandbox="allow-scripts allow-same-origin"
                style={{ width: "100%", height: 360, border: 0, display: "block" }}
              />
              <p className="field-label" style={{ margin: 0, padding: "8px 12px" }}>
                <a href={siteUrl} target="_blank" rel="noopener noreferrer">
                  Open your website
                </a>
              </p>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
