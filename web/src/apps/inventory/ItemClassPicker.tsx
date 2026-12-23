import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { FieldWrap, Input } from "../../ui/Field";

export interface ItemClass {
  code: string;
  name: string;
  level: number;
  tax_type: string | null;
}

interface Found {
  available: boolean;
  items: ItemClass[];
}

const SEARCH = "/api/invoicing/etims/item-classes";

/** The eTIMS item class of a product. The code box is always there; once
 * KRA's list has been downloaded (a business sending straight to KRA), a
 * search by name or code picks one from KRA's own list. An Invoicing app
 * without the list (older, or not on OSCU) just leaves the code box. */
export function ItemClassPicker({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const [available, setAvailable] = useState(false);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<ItemClass[]>([]);
  const [answered, setAnswered] = useState("");
  const [picked, setPicked] = useState<ItemClass | null>(null);

  useEffect(() => {
    let live = true;
    api
      .get<Found>(`${SEARCH}?q=`)
      .then((r) => live && setAvailable(r.available))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!available || q.length < 2) {
      setItems([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api
        .get<Found>(`${SEARCH}?q=${encodeURIComponent(q)}`)
        .then((r) => {
          if (!live) return;
          setItems(r.items);
          setAnswered(q);
        })
        .catch(() => live && setItems([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, available]);

  return (
    <>
      <FieldWrap label="eTIMS item classification">
        <Input
          inputMode="numeric"
          name="etims-item-class"
          autoComplete="off"
          value={value}
          maxLength={10}
          onChange={(e) => {
            setPicked(null);
            onChange(e.target.value.replace(/\D/g, ""));
          }}
          placeholder="KRA code, e.g. 5022110801"
        />
      </FieldWrap>
      {available ? (
        <div className="field wide">
          <span className="field-label">Search KRA&apos;s list</span>
          <Input
            name="etims-item-class-search"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="A word, e.g. flour, or the start of a code"
          />
          {picked ? (
            <span className="field-label" role="status">
              {picked.code} · {picked.name}
            </span>
          ) : null}
          {items.length ? (
            <ul aria-label="KRA item classes" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
              {items.map((i) => (
                <li key={i.code}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ textAlign: "left", width: "100%" }}
                    onClick={() => {
                      onChange(i.code);
                      setPicked(i);
                      setQuery("");
                      setItems([]);
                    }}
                  >
                    <span style={{ fontFamily: "var(--font-mono, monospace)" }}>{i.code}</span> · {i.name}
                    {i.tax_type ? ` (tax ${i.tax_type})` : ""}
                  </button>
                </li>
              ))}
            </ul>
          ) : query.trim().length >= 2 && answered === query.trim() ? (
            <span className="field-label">No match in KRA&apos;s list.</span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
