import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { formatMoney, useOrgSettings } from "../../lib/orgSettings";
import { P, addUnitPhoto, useUnitPhoto, type Building, type Lease, type Photo, type Unit } from "../../lib/properties";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { Drawer } from "../../ui/Drawer";
import { Checkbox, FieldWrap, Input, Select, Textarea } from "../../ui/Field";
import { Modal } from "../../ui/Modal";
import { amountInputToCents, centsToAmountInput, fullDate } from "../../ui/resource/fieldFormat";
import "./properties.css";

export const STATUS: Record<Unit["status"], { label: string; tone: "success" | "accent" | "neutral" }> = {
  vacant: { label: "Vacant", tone: "accent" },
  let: { label: "Let", tone: "success" },
  notice: { label: "On notice", tone: "neutral" },
};

const msg = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : "That didn't work");
const day = (iso: string) => fullDate(`${iso}T00:00`, false);

/** Properties > Units: every unit, grouped by building, with who lives
 * there. A unit opens in a drawer: details, photos, the lease, history. */
export function UnitsPage() {
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<"building" | Building | null>(null);
  const [editing, setEditing] = useState<Building | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([api.get<Unit[]>(`${P}/units`), api.get<Building[]>(`${P}/properties`)])
      .then(([u, b]) => {
        setUnits(u);
        setBuildings(b);
      })
      .catch((err) => setError(err instanceof ApiError && err.status === 404 ? "Update Friday to use Properties." : msg(err)));
  }, []);
  useEffect(load, [load]);

  const open = units?.find((u) => u.id === openId) ?? null;

  return (
    <div className="page props-page">
      <div className="page-header">
        <h1 className="page-title">Units</h1>
        <Button variant={buildings.length ? "secondary" : "primary"} onClick={() => setAdding("building")}>
          Add building
        </Button>
      </div>
      {error ? <div className="error-banner" role="alert">{error}</div> : null}
      {!units && !error ? <p className="field-label">Loading…</p> : null}
      {units && buildings.length === 0 ? (
        <div className="empty-state">Start with a building (or a group of houses), then add its units.</div>
      ) : null}
      {buildings.map((b) => {
        const mine = (units ?? []).filter((u) => u.property_id === b.id);
        return (
          <section key={b.id} className="props-building" aria-labelledby={`b-${b.id}`}>
            <div className="props-building-head">
              <h2 id={`b-${b.id}`}>
                {b.name}
                {b.area ? <span className="field-label"> · {b.area}</span> : null}
              </h2>
              <div className="props-inline">
                <Button size="sm" variant="ghost" onClick={() => setEditing(b)} aria-label={`Rename or remove ${b.name}`}>
                  Edit
                </Button>
                <Button size="sm" onClick={() => setAdding(b)}>
                  Add unit
                </Button>
              </div>
            </div>
            {mine.length === 0 ? <p className="field-label">No units yet.</p> : null}
            <ul className="props-units">
              {mine.map((u) => (
                <li key={u.id}>
                  <button type="button" className="props-unit" onClick={() => setOpenId(u.id)}>
                    <UnitCover unit={u} />
                    <strong className="props-unit-label">{u.label}</strong>
                    <Badge tone={STATUS[u.status].tone}>{STATUS[u.status].label}</Badge>
                    <span className="props-num">
                      {formatMoney(u.lease?.rent_cents ?? u.rent_cents, { whole: true })}
                      {u.kind === "rent" ? " a month" : ""}
                    </span>
                    <span className="props-unit-who">{u.lease?.tenant_name ?? (u.kind === "sale" ? "For sale" : "")}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {adding === "building" ? <AddBuilding onClose={() => setAdding(null)} onDone={load} /> : null}
      {editing ? <AddBuilding building={editing} onClose={() => setEditing(null)} onDone={load} /> : null}
      {adding && adding !== "building" ? <AddUnit building={adding} onClose={() => setAdding(null)} onDone={load} /> : null}
      {open ? <UnitDrawer unit={open} onClose={() => setOpenId(null)} onChange={load} /> : null}
    </div>
  );
}

function useSubmit(run: () => Promise<unknown>, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run();
      onDone();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? <p role="alert" className="props-error">{error}</p> : null;
}

/** Add a building, or (given one) rename it or remove it while it has no units. */
function AddBuilding({ building, onClose, onDone }: { building?: Building; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(building?.name ?? "");
  const [area, setArea] = useState(building?.area ?? "");
  const finish = () => {
    onDone();
    onClose();
  };
  const { busy, error, submit } = useSubmit(
    () => (building ? api.patch(`${P}/properties/${building.id}`, { name, area }) : api.post(`${P}/properties`, { name, area })),
    finish,
  );
  const remove = useSubmit(() => api.del(`${P}/properties/${building!.id}`), finish);
  return (
    <Modal
      title={building ? `Edit ${building.name}` : "Add building"}
      onClose={onClose}
      footer={
        <>
          {building ? (
            <Button variant="ghost" disabled={remove.busy} onClick={() => void remove.submit()}>
              {remove.busy ? "Removing…" : "Remove building"}
            </Button>
          ) : null}
          <Button variant="primary" type="submit" form="add-building" disabled={busy}>
            {busy ? "Saving…" : building ? "Save" : "Add building"}
          </Button>
        </>
      }
    >
      <form id="add-building" className="props-form" onSubmit={submit}>
        <FieldWrap label="Name" required>
          <Input name="name" required autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} placeholder="Jacaranda Court…" />
        </FieldWrap>
        <FieldWrap label="Area" hint="Shown on your website with each unit, so people searching by area find it.">
          <Input name="area" autoComplete="off" value={area} onChange={(e) => setArea(e.target.value)} placeholder="Kilimani…" />
        </FieldWrap>
        <ErrorLine error={error ?? remove.error} />
      </form>
    </Modal>
  );
}

interface UnitFields {
  label: string;
  kind: "rent" | "sale";
  bedrooms: string;
  bathrooms: string;
  size_m2: string;
  rent: string;
  deposit: string;
  landlord_name: string;
  landlord_email: string;
  commission: string;
  description: string;
  tags: string;
  listed: boolean;
  /** Undefined when Properties is older than tour links (the field hides). */
  tour_url?: string | undefined;
}

const fieldsOf = (u?: Unit): UnitFields => ({
  label: u?.label ?? "",
  kind: u?.kind ?? "rent",
  bedrooms: String(u?.bedrooms ?? 1),
  bathrooms: String(u?.bathrooms ?? 1),
  size_m2: u?.size_m2 ? String(u.size_m2) : "",
  rent: u ? centsToAmountInput(u.rent_cents) : "",
  deposit: u ? centsToAmountInput(u.deposit_cents) : "",
  landlord_name: u?.landlord_name ?? "",
  landlord_email: u?.landlord_email ?? "",
  commission: u?.commission_bp ? String(u.commission_bp / 100) : "",
  description: u?.description ?? "",
  tags: (u?.tags ?? []).join(", "),
  listed: u?.listed ?? false,
  tour_url: u?.tour_url,
});

const bodyOf = (f: UnitFields) => ({
  label: f.label,
  kind: f.kind,
  bedrooms: Number(f.bedrooms) || 0,
  bathrooms: Number(f.bathrooms) || 0,
  size_m2: Number(f.size_m2) || null,
  rent_cents: amountInputToCents(f.rent),
  deposit_cents: amountInputToCents(f.deposit),
  landlord_name: f.landlord_name,
  landlord_email: f.landlord_email.trim(),
  // "10" or "7.5" percent, kept as basis points.
  commission_bp: Math.min(10_000, Math.max(0, Math.round((Number(f.commission) || 0) * 100))),
  description: f.description,
  tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean),
  listed: f.listed,
  ...(f.tour_url !== undefined ? { tour_url: f.tour_url.trim() } : {}),
});

/** The unit's own fields; shared by Add unit and the drawer. */
function UnitForm({ id, f, set, onSubmit }: { id: string; f: UnitFields; set: (f: UnitFields) => void; onSubmit: (e: FormEvent) => void }) {
  const { currency } = useOrgSettings();
  const field = (k: keyof UnitFields) => ({
    name: k,
    value: f[k] as string,
    onChange: (e: { target: { value: string } }) => set({ ...f, [k]: e.target.value }),
  });
  return (
    <form id={id} className="props-form" onSubmit={onSubmit}>
      <div className="props-row">
        <FieldWrap label="Unit" required>
          <Input required autoComplete="off" placeholder="A2…" {...field("label")} />
        </FieldWrap>
        <FieldWrap label="To let or for sale">
          <Select {...field("kind")}>
            <option value="rent">To let</option>
            <option value="sale">For sale</option>
          </Select>
        </FieldWrap>
      </div>
      <div className="props-row">
        <FieldWrap label="Bedrooms">
          <Input type="number" inputMode="numeric" min={0} {...field("bedrooms")} />
        </FieldWrap>
        <FieldWrap label="Bathrooms">
          <Input type="number" inputMode="numeric" min={0} {...field("bathrooms")} />
        </FieldWrap>
        <FieldWrap label="Size (m²)">
          <Input type="number" inputMode="numeric" min={1} {...field("size_m2")} />
        </FieldWrap>
      </div>
      <div className="props-row">
        <FieldWrap label={f.kind === "sale" ? `Price (${currency})` : `Rent a month (${currency})`}>
          <Input inputMode="decimal" autoComplete="off" placeholder="45000…" {...field("rent")} />
        </FieldWrap>
        {f.kind === "rent" ? (
          <FieldWrap label={`Deposit (${currency})`}>
            <Input inputMode="decimal" autoComplete="off" {...field("deposit")} />
          </FieldWrap>
        ) : null}
      </div>
      <FieldWrap label="Landlord" hint="If you're the agent: whose unit this is.">
        <Input autoComplete="off" {...field("landlord_name")} />
      </FieldWrap>
      {f.landlord_name.trim() ? (
        <div className="props-row">
          <FieldWrap label="Landlord's email" hint="Where Rent > Statements sends theirs.">
            <Input type="email" autoComplete="off" spellCheck={false} placeholder="landlord@example.com…" {...field("landlord_email")} />
          </FieldWrap>
          <FieldWrap label="Your commission (%)">
            <Input type="number" inputMode="decimal" min={0} max={100} step="0.1" placeholder="10…" {...field("commission")} />
          </FieldWrap>
        </div>
      ) : null}
      <FieldWrap label="About this unit" hint="Shown on your website.">
        <Textarea rows={3} {...field("description")} />
      </FieldWrap>
      {f.tour_url !== undefined ? (
        <FieldWrap label="360 tour link" hint="A Matterport, Kuula or similar link (https). Your website shows it as Open 360 tour.">
          <Input type="url" autoComplete="off" spellCheck={false} placeholder="https://kuula.co/share/…" pattern="https://.*" {...field("tour_url")} />
        </FieldWrap>
      ) : null}
      <FieldWrap label="Features" hint="Separated by commas, e.g. parking, balcony, borehole.">
        <Input autoComplete="off" placeholder="parking, balcony…" {...field("tags")} />
      </FieldWrap>
      <label className="props-check">
        <Checkbox checked={f.listed} onChange={(e) => set({ ...f, listed: e.target.checked })} />
        Show on website while it's vacant
      </label>
    </form>
  );
}

function AddUnit({ building, onClose, onDone }: { building: Building; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState(fieldsOf());
  const { busy, error, submit } = useSubmit(() => api.post(`${P}/units`, { property_id: building.id, ...bodyOf(f) }), () => {
    onDone();
    onClose();
  });
  return (
    <Modal
      title={`Add unit to ${building.name}`}
      onClose={onClose}
      footer={
        <Button variant="primary" type="submit" form="add-unit" disabled={busy}>
          {busy ? "Saving…" : "Add unit"}
        </Button>
      }
    >
      <UnitForm id="add-unit" f={f} set={setF} onSubmit={submit} />
      <ErrorLine error={error} />
    </Modal>
  );
}

function UnitDrawer({ unit, onClose, onChange }: { unit: Unit; onClose: () => void; onChange: () => void }) {
  const [letting, setLetting] = useState(false);
  const [f, setF] = useState(() => fieldsOf(unit));
  const [history, setHistory] = useState<Lease[]>([]);
  useEffect(() => {
    api.get<Lease[]>(`${P}/leases?unit_id=${unit.id}`).then(setHistory).catch(() => setHistory([]));
  }, [unit.id, unit.status]);
  const save = useSubmit(() => api.patch(`${P}/units/${unit.id}`, bodyOf(f)), onChange);
  // Only a unit never let: one with history keeps it (the API says so too).
  const remove = useSubmit(() => api.del(`${P}/units/${unit.id}`), () => {
    onChange();
    onClose();
  });
  const title = `${unit.label}, ${unit.property_name}`;

  if (letting) return <LetForm unit={unit} title={title} onClose={() => setLetting(false)} onDone={onChange} />;
  const past = history.filter((l) => l.ended_at);
  return (
    <Drawer
      title={title}
      onClose={onClose}
      footer={
        <>
          {unit.status === "vacant" && !unit.lease && history.length === 0 ? (
            <Button variant="ghost" disabled={remove.busy} onClick={() => void remove.submit()}>
              {remove.busy ? "Removing…" : "Remove unit"}
            </Button>
          ) : null}
          {unit.status === "vacant" && unit.kind === "rent" ? (
            <Button variant="primary" onClick={() => setLetting(true)}>
              Let this unit
            </Button>
          ) : null}
          <Button type="submit" form="edit-unit" disabled={save.busy}>
            {save.busy ? "Saving…" : "Save changes"}
          </Button>
        </>
      }
    >
      <p>
        <Badge tone={STATUS[unit.status].tone}>{STATUS[unit.status].label}</Badge>
        {unit.listed && unit.status === "vacant" ? <span className="field-label"> · On your website</span> : null}
      </p>
      {unit.lease ? <LeaseCard lease={unit.lease} onChange={onChange} /> : null}
      <Photos unit={unit} onChange={onChange} />
      <h3 className="props-h3">Details</h3>
      <UnitForm id="edit-unit" f={f} set={setF} onSubmit={save.submit} />
      <ErrorLine error={save.error ?? remove.error} />
      {past.length ? (
        <>
          <h3 className="props-h3">History</h3>
          <ul className="props-history">
            {past.map((l) => (
              <li key={l.id}>
                {l.tenant_name}: {day(l.start_on)} to {l.end_on ? day(l.end_on) : "?"} · {formatMoney(l.rent_cents, { whole: true })} a month
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Drawer>
  );
}

function LeaseCard({ lease, onChange }: { lease: Lease; onChange: () => void }) {
  const [endOn, setEndOn] = useState("");
  const end = useSubmit(() => api.post(`${P}/leases/${lease.id}/end`, { end_on: endOn || null }), onChange);
  return (
    <div className="props-lease">
      <h3 className="props-h3">Lease</h3>
      <p>
        <strong>{lease.tenant_name}</strong>
        {[lease.tenant_phone, lease.tenant_email].filter(Boolean).map((x) => ` · ${x}`)}
      </p>
      <p className="field-label">
        Since {day(lease.start_on)} · {formatMoney(lease.rent_cents)} due on day {lease.due_day} each month
        {lease.end_on ? ` · leaving ${day(lease.end_on)}` : ""}
      </p>
      <form
        className="props-inline"
        onSubmit={(e) => {
          e.preventDefault();
          const when = endOn ? day(endOn) : "today";
          if (window.confirm(`End ${lease.tenant_name}'s lease ${endOn ? `on ${when}` : "today"}? Rent bills stop then; what's owed stays owed.`)) {
            void end.submit();
          }
        }}
      >
        <FieldWrap label="Last day" hint="Leave empty to end it today. A later day puts the unit on notice until then.">
          <Input type="date" name="end_on" value={endOn} onChange={(e) => setEndOn(e.target.value)} />
        </FieldWrap>
        <Button type="submit" variant="danger" size="sm" disabled={end.busy}>
          {end.busy ? "Ending…" : endOn ? "Give notice" : "End lease"}
        </Button>
      </form>
      <ErrorLine error={end.error} />
    </div>
  );
}

function PhotoThumb({ unitId, photo, onRemove }: { unitId: string; photo: Photo; onRemove: () => void }) {
  const url = useUnitPhoto(unitId, photo);
  return (
    <li className="props-photo">
      {url ? <img src={url} alt={photo.is_360 ? "360 photo" : "Unit photo"} width={120} height={90} loading="lazy" /> : <span className="props-photo-empty" />}
      {photo.is_360 ? <span className="props-photo-tag">360</span> : null}
      <Button size="sm" variant="ghost" aria-label={`Remove photo ${photo.n}`} onClick={onRemove}>
        Remove
      </Button>
    </li>
  );
}

function Photos({ unit, onChange }: { unit: Unit; onChange: () => void }) {
  const photoRef = useRef<HTMLInputElement>(null);
  const panoRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function add(file: File | undefined, panorama: boolean) {
    if (!file) return;
    if (photoRef.current) photoRef.current.value = "";
    if (panoRef.current) panoRef.current.value = "";
    setBusy(true);
    setError(null);
    try {
      await addUnitPhoto(unit.id, file, panorama);
      onChange();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  async function remove(n: number) {
    if (!window.confirm("Remove this photo?")) return;
    try {
      await api.del(`${P}/units/${unit.id}/photos/${n}`);
      onChange();
    } catch (err) {
      setError(msg(err));
    }
  }
  return (
    <>
      <h3 className="props-h3">Photos</h3>
      {unit.photos.length ? (
        <ul className="props-photos">
          {unit.photos.map((p) => (
            <PhotoThumb key={`${p.n}-${p.sha}`} unitId={unit.id} photo={p} onRemove={() => void remove(p.n)} />
          ))}
        </ul>
      ) : (
        <p className="field-label">No photos yet. Units with photos get more viewings.</p>
      )}
      <input ref={photoRef} type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => void add(e.target.files?.[0], false)} />
      <input ref={panoRef} type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => void add(e.target.files?.[0], true)} />
      <div className="props-inline">
        <Button size="sm" disabled={busy} onClick={() => photoRef.current?.click()}>
          {busy ? "Uploading…" : "Add photo"}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => panoRef.current?.click()}>
          Add 360 photo
        </Button>
      </div>
      <ErrorLine error={error} />
    </>
  );
}

/** "Let this unit": the tenant, the start, the money. Invoicing then
 * bills the deposit once and the rent every month. */
function LetForm({ unit, title, onClose, onDone }: { unit: Unit; title: string; onClose: () => void; onDone: () => void }) {
  const { currency } = useOrgSettings();
  const [f, setF] = useState({
    tenant_name: "",
    tenant_phone: "",
    tenant_email: "",
    start_on: new Date().toLocaleDateString("en-CA"),
    rent: centsToAmountInput(unit.rent_cents),
    deposit: centsToAmountInput(unit.deposit_cents),
    due_day: "1",
  });
  const field = (k: keyof typeof f) => ({ name: k, value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const { busy, error, submit } = useSubmit(
    () =>
      api.post(`${P}/units/${unit.id}/let`, {
        tenant_name: f.tenant_name,
        tenant_phone: f.tenant_phone,
        tenant_email: f.tenant_email,
        start_on: f.start_on,
        rent_cents: amountInputToCents(f.rent),
        deposit_cents: amountInputToCents(f.deposit),
        due_day: Number(f.due_day) || 1,
        currency,
      }),
    () => {
      onDone();
      onClose();
    },
  );
  return (
    <Drawer
      title={`Let ${title}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="primary" type="submit" form="let-unit" disabled={busy}>
            {busy ? "Letting…" : "Let this unit"}
          </Button>
          <Button onClick={onClose}>Back</Button>
        </>
      }
    >
      <form id="let-unit" className="props-form" onSubmit={submit}>
        <FieldWrap label="Tenant's name" required>
          <Input required autoComplete="off" {...field("tenant_name")} />
        </FieldWrap>
        <div className="props-row">
          <FieldWrap label="Phone" hint="Rent reminders go here by text, once SMS is connected.">
            <Input type="tel" inputMode="tel" autoComplete="off" placeholder="0712 345 678…" {...field("tenant_phone")} />
          </FieldWrap>
          <FieldWrap label="Email">
            <Input type="email" autoComplete="off" spellCheck={false} {...field("tenant_email")} />
          </FieldWrap>
        </div>
        <div className="props-row">
          <FieldWrap label="Moves in" required>
            <Input type="date" required {...field("start_on")} />
          </FieldWrap>
          <FieldWrap label="Rent due on day" hint="The day of each month rent is due (1 to 28).">
            <Input type="number" inputMode="numeric" min={1} max={28} required {...field("due_day")} />
          </FieldWrap>
        </div>
        <div className="props-row">
          <FieldWrap label={`Rent a month (${currency})`} required>
            <Input inputMode="decimal" required autoComplete="off" {...field("rent")} />
          </FieldWrap>
          <FieldWrap label={`Deposit (${currency})`} hint="Billed once. Leave 0 for none.">
            <Input inputMode="decimal" autoComplete="off" {...field("deposit")} />
          </FieldWrap>
        </div>
        <ErrorLine error={error} />
      </form>
    </Drawer>
  );
}

/** The unit's first photo, small, at the start of its row (a letting
 * agent picks units by look); its first letter when it has none. */
function UnitCover({ unit }: { unit: Unit }) {
  const url = useUnitPhoto(unit.id, unit.photos?.[0]);
  return url ? (
    <img className="list-thumb" src={url} alt="" width={44} height={44} />
  ) : (
    <span className="list-thumb list-thumb-empty" aria-hidden="true">
      {unit.label.trim().charAt(0).toUpperCase()}
    </span>
  );
}
