import { useState } from "react";
import { api } from "../../lib/api";
import { addPhoto, H, msg, usePhoto, type Photo } from "../../lib/hospitality";
import { Button } from "../../ui/Button";

function Thumb({ what, id, photo, alt, onRemove }: { what: "menu" | "rooms"; id: string; photo: Photo; alt: string; onRemove: () => void }) {
  const url = usePhoto(what, id, photo);
  return (
    <li className="hosp-photo">
      {url ? <img src={url} alt={alt} width={120} height={90} /> : <span className="hosp-photo-empty" aria-hidden="true" />}
      <Button size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove photo ${photo.n}`}>
        Remove
      </Button>
    </li>
  );
}

/** A dish's or room's photos: shown on the website when it's listed there. */
export function Photos({ what, id, name, photos, onChange }: {
  what: "menu" | "rooms";
  id: string;
  name: string;
  photos: Photo[];
  onChange: (photos: Photo[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function add(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setError(null);
    try {
      const added: Photo[] = [];
      for (const f of Array.from(files)) added.push(await addPhoto(what, id, f));
      onChange([...photos, ...added]);
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }
  async function remove(p: Photo) {
    try {
      await api.del(`${H}/${what}/${id}/photos/${p.n}`);
      onChange(photos.filter((x) => x.n !== p.n));
    } catch (err) {
      setError(msg(err));
    }
  }
  return (
    <div>
      <h3 className="hosp-h3">Photos</h3>
      <ul className="hosp-photos">
        {photos.map((p) => (
          <Thumb key={p.n} what={what} id={id} photo={p} alt={`${name}, photo ${p.n}`} onRemove={() => void remove(p)} />
        ))}
      </ul>
      {error ? <p className="hosp-error" role="alert">{error}</p> : null}
      {photos.length < 6 ? (
        <label className="btn btn-secondary btn-sm hosp-upload">
          {busy ? "Adding…" : "Add photos"}
          <input type="file" accept="image/*" multiple hidden disabled={busy} onChange={(e) => void add(e.target.files)} />
        </label>
      ) : null}
    </div>
  );
}

/** The first photo, small, in a list (like Inventory's products): the
 * dish or room at a glance; its first letter when it has none.
 * shortcut: one fetch per row; menus and rooms are tens, not thousands. */
export function ListThumb({ what, id, photos, name }: { what: "menu" | "rooms"; id: string; photos?: Photo[]; name: string }) {
  const url = usePhoto(what, id, photos?.[0]);
  return url ? (
    <img className="list-thumb" src={url} alt="" width={44} height={44} />
  ) : (
    <span className="list-thumb list-thumb-empty" aria-hidden="true">
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}
