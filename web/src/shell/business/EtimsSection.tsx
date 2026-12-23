import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../../lib/api";
import { Button } from "../../ui/Button";
import { Checkbox, FieldWrap, Input, Select } from "../../ui/Field";
import { SaveRow } from "./SaveRow";

interface EtimsSettings {
  enabled: boolean;
  environment: "sandbox" | "production";
  mode: "oscu" | "vscu" | "digitax";
  branch_id: string;
  device_serial: string;
  vscu_url: string;
  cmc_key_set: boolean;
  automation_available: boolean;
  updated_at: string | null;
  tax_pin: string;
  // DigiTax; absent from a kernel older than the web (press Update).
  digitax_key_set?: boolean;
  digitax_secret_set?: boolean;
  digitax_business_id?: string;
  managed_by?: "business" | "platform" | "partner";
  // What KRA confirmed at device initialisation; absent from an older kernel.
  device_sdc_id?: string;
  device_mrc_no?: string;
  kra_taxpayer_name?: string;
  kra_branch_name?: string;
  device_initialized_at?: string | null;
}

const MANAGED: Record<string, string> = {
  platform: "Friday Host set up DigiTax for this business and manages it. Ask Friday Host support to change it.",
  partner: "Set up automatically through Friday Host's DigiTax partner account. Ask Friday Host support to change it.",
};

/** Business settings > eTIMS (also the DigiTax card on Apps &
 * integrations): how this business reaches KRA's electronic tax invoice
 * system (kernel /orgs/etims). By hand, through DigiTax (a KRA-approved
 * integrator), or straight to KRA (OSCU/VSCU). Keys are write-only: the
 * page says whether one is stored, never shows it. */
export function EtimsSection({ canEdit, digitaxOnly = false }: { canEdit: boolean; digitaxOnly?: boolean }) {
  const [v, setV] = useState<EtimsSettings | null>(null);
  const [cmcKey, setCmcKey] = useState("");
  const [dtKey, setDtKey] = useState("");
  const [dtSecret, setDtSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!canEdit) return;
    api
      .get<EtimsSettings>("/orgs/etims")
      // The DigiTax card is DigiTax only: it never shows the KRA device form.
      .then((x) => setV(digitaxOnly && x.digitax_key_set !== undefined ? { ...x, mode: "digitax" } : x))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load the eTIMS settings."));
  }, [canEdit, digitaxOnly]);

  if (!canEdit) {
    return (
      <div className="card card-padded">
        <p className="field-label">Only owners and admins see eTIMS settings.</p>
      </div>
    );
  }
  if (!v) {
    return <div className="card card-padded">{error ? <div className="error-banner">{error}</div> : "Loading…"}</div>;
  }

  // An older kernel doesn't know DigiTax: offer it only after Update.
  const digitaxKnown = v.digitax_key_set !== undefined;
  const managed = v.managed_by && v.managed_by !== "business" ? MANAGED[v.managed_by] : "";
  const digitax = v.mode === "digitax";
  const set = <K extends keyof EtimsSettings>(k: K, val: EtimsSettings[K]) => setV((x) => (x ? { ...x, [k]: val } : x));

  function settingsBody(extra?: { clear_cmc_key?: boolean }): Record<string, unknown> {
    const body: Record<string, unknown> = {
      enabled: v!.enabled,
      environment: v!.environment,
      mode: v!.mode,
      branch_id: v!.branch_id,
      device_serial: v!.device_serial,
      vscu_url: v!.vscu_url,
      ...extra,
    };
    if (cmcKey.trim()) body.cmc_key = cmcKey.trim();
    if (dtKey.trim()) body.digitax_api_key = dtKey.trim();
    if (dtSecret.trim()) body.digitax_webhook_secret = dtSecret.trim();
    return body;
  }

  // Saves what's on the form (so a serial just typed is the one used), then
  // asks KRA to initialise the device; the kernel keeps the CMC key sealed.
  async function initialise() {
    if (!v) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await api.put<EtimsSettings>("/orgs/etims", settingsBody());
      setV(await api.post<EtimsSettings>("/orgs/etims/initialize"));
      setCmcKey("");
      setNotice("KRA initialised the device. The CMC key is stored.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not initialise the device.");
    } finally {
      setSaving(false);
    }
  }

  async function save(extra?: { clear_cmc_key?: boolean }) {
    if (!v) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      setV(await api.put<EtimsSettings>("/orgs/etims", settingsBody(extra)));
      setCmcKey("");
      setDtKey("");
      setDtSecret("");
      setNotice("Saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card card-padded form-grid">
      {error ? <div className="error-banner">{error}</div> : null}
      {notice ? <div className="field-label">{notice}</div> : null}
      <div style={{ display: "grid", gap: 8 }}>
        <h2 style={{ fontSize: 18, margin: 0 }}>How sales reach KRA</h2>
        <p style={{ maxWidth: "60ch", margin: 0 }}>
          {v.enabled && digitax
            ? "DigiTax files each sale with KRA for you. Receipts carry a check QR from the first print."
            : v.enabled
              ? "Friday sends each sale to KRA and prints KRA's receipt number and signature."
              : "By hand: enter each sale in KRA's eTIMS portal, then record the invoice number eTIMS gives back in Friday."}
        </p>
        <div>
          <Link to="/etims" className="btn btn-secondary btn-sm">
            Open eTIMS filing
          </Link>
        </div>
      </div>
      <h2 style={{ fontSize: 18, margin: "8px 0 0" }}>Automatic sending</h2>
      <p className="field-label" style={{ maxWidth: "60ch", margin: 0 }}>
        {digitax
          ? "DigiTax is approved by KRA and runs the control unit for you. In the DigiTax Dashboard, create the business with its KRA PIN, then under Integrations make an API key and a webhook secret and paste them here. Start with a TEST business, then switch to the LIVE one."
          : "KRA approves the device and gives you the branch ID and device serial. Initialising the device returns the CMC key. Test on the sandbox before switching to production."}
      </p>
      {managed ? <div className="field-label" role="status">{managed}</div> : null}
      <FieldWrap label="KRA PIN">
        <div style={{ fontFamily: "var(--font-mono, monospace)" }}>
          {v.tax_pin || (
            <span className="field-label">
              Not set. Add it under <Link to="/settings/business?tab=tax">Tax</Link>.
            </span>
          )}
        </div>
      </FieldWrap>
      {digitaxOnly && digitax ? (
        <ol className="field-label" style={{ maxWidth: "60ch", margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
          <li>In the DigiTax Dashboard, add your business with its KRA PIN. Start with a TEST business; make a LIVE one when you&apos;re ready.</li>
          <li>Under Integrations, choose Add API key (type &quot;API Key&quot;), copy it and paste it below. One key per business.</li>
          <li>Under Integrations, open Webhook secret, choose Generate, and paste it below (it starts with whsec_).</li>
          <li>That&apos;s all: Friday tells DigiTax where to report back on every sale, so there&apos;s no address to paste.</li>
        </ol>
      ) : null}
      {digitaxOnly && digitax ? null : (
      <FieldWrap label="Integration">
        <Select value={v.mode} disabled={Boolean(managed)} onChange={(e) => set("mode", e.target.value as EtimsSettings["mode"])}>
          <option value="digitax" disabled={!digitaxKnown}>
            {digitaxKnown ? "DigiTax: a KRA-approved integrator files for you" : "DigiTax (press Update in Friday Host first)"}
          </option>
          <option value="oscu">OSCU: online, Friday talks to KRA</option>
          <option value="vscu">VSCU: a sales control unit on your network</option>
        </Select>
      </FieldWrap>
      )}
      {digitax ? (
        <>
          <FieldWrap label="DigiTax API key">
            <Input
              type="password"
              name="etims-digitax-key"
              autoComplete="new-password"
              disabled={Boolean(managed)}
              placeholder={v.digitax_key_set ? "Stored. Paste a new one to replace it." : "From DigiTax Dashboard, Integrations"}
              value={dtKey}
              onChange={(e) => setDtKey(e.target.value)}
            />
          </FieldWrap>
          <FieldWrap label="Webhook secret">
            <Input
              type="password"
              name="etims-digitax-secret"
              autoComplete="new-password"
              disabled={Boolean(managed)}
              placeholder={v.digitax_secret_set ? "Stored. Paste a new one to replace it." : "whsec_…"}
              value={dtSecret}
              onChange={(e) => setDtSecret(e.target.value)}
            />
          </FieldWrap>
          <FieldWrap label="DigiTax business">
            <div style={{ fontFamily: "var(--font-mono, monospace)" }}>
              {v.digitax_business_id || <span className="field-label">Checked with DigiTax when you save the key.</span>}
            </div>
          </FieldWrap>
          <FieldWrap label="Set up by">
            <div>{v.managed_by === "platform" ? "Friday Host" : v.managed_by === "partner" ? "Friday Host (partner account)" : "This business"}</div>
          </FieldWrap>
        </>
      ) : (
        <>
      <FieldWrap label="Environment">
        <Select value={v.environment} onChange={(e) => set("environment", e.target.value as EtimsSettings["environment"])}>
          <option value="sandbox">Sandbox (testing)</option>
          <option value="production">Production</option>
        </Select>
      </FieldWrap>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <FieldWrap label="Branch ID">
          <Input
            name="etims-branch"
            autoComplete="off"
            value={v.branch_id}
            maxLength={2}
            onChange={(e) => set("branch_id", e.target.value.replace(/\D/g, ""))}
            style={{ width: 80 }}
          />
        </FieldWrap>
        <FieldWrap label="Device serial number">
          <Input
            name="etims-device-serial"
            autoComplete="off"
            value={v.device_serial}
            onChange={(e) => set("device_serial", e.target.value)}
            style={{ width: 240 }}
          />
        </FieldWrap>
      </div>
      {v.mode === "vscu" ? (
        <FieldWrap label="VSCU address">
          <Input
            name="etims-vscu-url"
            autoComplete="off"
            placeholder="http://192.168.1.20:8088"
            value={v.vscu_url}
            onChange={(e) => set("vscu_url", e.target.value)}
          />
        </FieldWrap>
      ) : null}
      {v.device_sdc_id === undefined ? (
        <p className="field-label" style={{ maxWidth: "60ch", margin: 0 }}>
          Initialising the device from here needs the latest Friday: press Update in Friday Host. Until then, paste the CMC
          key below.
        </p>
      ) : (
        // Not a FieldWrap: that's a <label>, which would name the button after
        // the whole block and press it on any click on the text.
        <div className="field">
          <span className="field-label">Device</span>
          <div style={{ display: "grid", gap: 8 }}>
            {v.device_initialized_at ? (
              <div className="field-label" role="status">
                Initialised with KRA on {new Date(v.device_initialized_at).toLocaleDateString()}
                {v.kra_taxpayer_name ? ` for ${v.kra_taxpayer_name}` : ""}
                {v.kra_branch_name ? `, ${v.kra_branch_name}` : ""}. SDC ID{" "}
                <span style={{ fontFamily: "var(--font-mono, monospace)" }}>{v.device_sdc_id || "?"}</span>, MRC{" "}
                <span style={{ fontFamily: "var(--font-mono, monospace)" }}>{v.device_mrc_no || "?"}</span>.
              </div>
            ) : (
              <div className="field-label">
                Not initialised yet. Once KRA approves your OSCU request and gives you the device serial, enter it above and
                initialise: KRA sends back the CMC key and Friday stores it.
              </div>
            )}
            <div>
              <Button
                size="sm"
                onClick={() => initialise()}
                disabled={saving || Boolean(managed) || !v.device_serial.trim() || !v.tax_pin}
              >
                {v.device_initialized_at ? "Initialise again" : "Initialise with KRA"}
              </Button>
            </div>
          </div>
        </div>
      )}
      <FieldWrap label="CMC key">
        <Input
          type="password"
          name="etims-cmc-key"
          autoComplete="new-password"
          placeholder={v.cmc_key_set ? "Stored. Type a new one to replace it." : "Filled in when you initialise the device, or paste one"}
          value={cmcKey}
          onChange={(e) => setCmcKey(e.target.value)}
        />
      </FieldWrap>
      {v.cmc_key_set ? (
        <div>
          <Button size="sm" onClick={() => save({ clear_cmc_key: true })} disabled={saving}>
            Remove the stored key
          </Button>
        </div>
      ) : null}
        </>
      )}
      <label style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <Checkbox
          checked={v.enabled}
          disabled={Boolean(managed) || (!v.automation_available && !v.enabled)}
          onChange={(e) => set("enabled", e.target.checked)}
        />
        Send sales to KRA automatically
      </label>
      {!v.automation_available ? (
        <p className="field-label" style={{ maxWidth: "60ch", margin: 0 }}>
          Not available on this server yet: it opens after the production checks. Until then, file by hand and keep these
          details ready.
        </p>
      ) : null}
      <SaveRow canEdit={canEdit && !managed} saving={saving} saved={notice !== null} error={error} onSave={() => save()} />
    </div>
  );
}
