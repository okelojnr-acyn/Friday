import { useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { getLimits, listLocations, PLAN_LIMIT_REASON, saveLocation, storesFull, type Limits, type Location } from "../lib/people";
import { Button } from "../ui/Button";
import { FieldWrap, Input, Select } from "../ui/Field";
import { toast } from "../ui/feedback";

/** A website's shop key (kernel GET /orgs/shop-keys): Friday Host makes one per site. */
interface SiteKey {
  id: string;
  name: string;
  origins: string[];
  location_id?: string; // an older kernel has no branches per site
}

const WEBSITES_IN_FRIDAY_HOST = "https://fridayhost.dev/app/website";

function siteAddress(k: SiteKey): string {
  return k.origins.find((o) => o.startsWith("https://")) ?? k.origins[0] ?? "";
}

/** One row per website: Friday Host makes a new key when a site gets
 * another domain, and the old one stays usable, so a site can hold several.
 * The newest stands for the site; a choice is saved on all of them. */
export function oneRowPerSite(keys: SiteKey[]): (SiteKey & { ids: string[] })[] {
  const rows = new Map<string, SiteKey & { ids: string[] }>();
  for (const k of keys) {
    const at = siteAddress(k) || k.id;
    const had = rows.get(at);
    rows.set(at, { ...k, ids: [...(had?.ids ?? []), k.id] }); // keys come oldest first
  }
  return [...rows.values()];
}

/** My Store, several websites and several stores (owner, 2026-12-16): each
 * website sells from one of the business's stores (its stock, its address,
 * phone and hours on the site), and each store keeps its own details. The
 * brand above is the business's, shared by all its websites. */
/** canEdit: owners and admins (stores). owner: websites too (shop keys are the owner's). */
export function StoresAndSites({ canEdit, owner }: { canEdit: boolean; owner: boolean }) {
  const [sites, setSites] = useState<SiteKey[] | null>(null);
  const [stores, setStores] = useState<Location[]>([]);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    if (owner)
      api
        .get<SiteKey[]>("/orgs/shop-keys")
        .then(setSites)
        .catch(() => setSites([]));
    listLocations()
      .then(setStores)
      .catch(() => setStores([]));
    getLimits()
      .then(setLimits)
      .catch(() => setLimits(null));
  };
  useEffect(() => {
    if (canEdit) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, owner]);
  if (!canEdit) return null;

  const branches = stores.filter((l) => l.kind === "store" || l.kind === "warehouse");
  const perSite = !!sites?.some((s) => s.location_id !== undefined);

  async function sellFrom(site: { ids: string[] }, locationId: string) {
    setError(null);
    try {
      for (const id of site.ids) await api.patch(`/orgs/shop-keys/${id}`, { location_id: locationId });
      setSites((all) => (all ?? []).map((s) => (site.ids.includes(s.id) ? { ...s, location_id: locationId } : s)));
      toast("Saved");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    }
  }

  return (
    <div style={{ display: "grid", gap: 16, marginBottom: 16 }}>
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}
      {owner ? (
      <section className="card card-padded form-grid" aria-labelledby="sites-head">
        <div>
          <h2 id="sites-head" style={{ fontSize: 18, margin: 0 }}>
            Your websites
          </h2>
          <p className="field-label" style={{ margin: "4px 0 0", maxWidth: "65ch" }}>
            Each website sells from one of your stores: its orders take that store's stock, and the site shows that store's address, phone
            and hours. Build or add websites in Friday Host.
          </p>
        </div>
        {sites === null ? (
          <p className="field-label">Loading…</p>
        ) : sites.length === 0 ? (
          <p className="field-label" style={{ margin: 0 }}>
            No website sells online yet.{" "}
            <a href={WEBSITES_IN_FRIDAY_HOST} target="_blank" rel="noopener noreferrer">
              Build one in Friday Host
            </a>
            .
          </p>
        ) : (
          <ul className="store-sites">
            {oneRowPerSite(sites).map((s) => {
              const url = siteAddress(s);
              return (
                <li key={s.id}>
                  <div className="store-site-name">
                    <strong>{url ? url.replace(/^https?:\/\//, "") : s.name}</strong>
                    {url ? (
                      <a href={url} target="_blank" rel="noopener noreferrer" className="field-label">
                        Open
                      </a>
                    ) : null}
                  </div>
                  {perSite ? (
                    <FieldWrap label="Sells from">
                      <Select value={s.location_id ?? ""} onChange={(e) => void sellFrom(s, e.target.value)}>
                        <option value="">All your stock</option>
                        {branches.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </Select>
                    </FieldWrap>
                  ) : (
                    <span className="field-label">Update Friday in Friday Host to choose which store this website sells from.</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="field-label" style={{ margin: 0 }}>
          <a href={WEBSITES_IN_FRIDAY_HOST} target="_blank" rel="noopener noreferrer">
            Add or edit websites in Friday Host
          </a>
        </p>
      </section>
      ) : null}

      <section className="card card-padded form-grid" aria-labelledby="stores-head">
        <div>
          <h2 id="stores-head" style={{ fontSize: 18, margin: 0 }}>
            Your stores
          </h2>
          <p className="field-label" style={{ margin: "4px 0 0", maxWidth: "65ch" }}>
            Each store's own details. Staff, tills and stock follow the store they're at.
          </p>
        </div>
        {branches.map((b) => (
          <StoreRow key={b.id} store={b} onSaved={load} />
        ))}
        <AddStore atCap={storesFull(limits)} onAdded={load} />
      </section>
    </div>
  );
}

function StoreRow({ store, onSaved }: { store: Location; onSaved: () => void }) {
  const [s, setS] = useState(store);
  const [busy, setBusy] = useState(false);
  useEffect(() => setS(store), [store]);
  const changed =
    s.name !== store.name || s.address !== store.address || (s.phone ?? "") !== (store.phone ?? "") || (s.hours ?? "") !== (store.hours ?? "");
  const newKernel = store.phone !== undefined;
  async function save() {
    setBusy(true);
    try {
      await saveLocation(s);
      toast("Store saved");
      onSaved();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not save the store", "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="store-row">
      <legend>
        {store.name} <span className="field-label">· {store.kind}</span>
      </legend>
      <FieldWrap label="Name">
        <Input value={s.name} maxLength={80} onChange={(e) => setS({ ...s, name: e.target.value })} />
      </FieldWrap>
      <FieldWrap label="Address">
        <Input value={s.address} maxLength={200} placeholder="Moi Avenue, Nairobi" onChange={(e) => setS({ ...s, address: e.target.value })} />
      </FieldWrap>
      {newKernel ? (
        <>
          <FieldWrap label="Phone">
            <Input value={s.phone ?? ""} maxLength={40} inputMode="tel" placeholder="+254 700 000 000" onChange={(e) => setS({ ...s, phone: e.target.value })} />
          </FieldWrap>
          <FieldWrap label="Opening hours">
            <Input value={s.hours ?? ""} maxLength={120} placeholder="Mon-Sat 8am-8pm" onChange={(e) => setS({ ...s, hours: e.target.value })} />
          </FieldWrap>
        </>
      ) : null}
      <div>
        <Button variant="primary" busy={busy} disabled={!changed || !s.name.trim()} onClick={save}>
          Save
        </Button>
      </div>
    </fieldset>
  );
}

function AddStore({ atCap, onAdded }: { atCap: boolean; onAdded: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true);
    try {
      await saveLocation({ name: name.trim(), kind: "store", address: "" });
      setName("");
      toast("Store added");
      onAdded();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Could not add the store", "error");
    } finally {
      setBusy(false);
    }
  }
  if (atCap) return <p className="field-label" style={{ margin: 0 }}>{PLAN_LIMIT_REASON}</p>;
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
      <FieldWrap label="Add a store">
        <Input value={name} maxLength={80} placeholder="Westlands" onChange={(e) => setName(e.target.value)} />
      </FieldWrap>
      <Button busy={busy} disabled={!name.trim()} onClick={add}>
        Add store
      </Button>
    </div>
  );
}
