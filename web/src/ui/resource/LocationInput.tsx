import { useEffect, useState } from "react";
import { listLocations, type Location } from "../../lib/people";
import { Select } from "../Field";

/** type:"location": one of the business's stores, stored by id (a
 * vehicle's base). "Not set" leaves it for every store. */
export function LocationInput({ value, onChange }: { value: unknown; onChange: (v: unknown) => void }) {
  const [places, setPlaces] = useState<Location[]>([]);
  useEffect(() => {
    let live = true;
    listLocations()
      .then((rows) => live && setPlaces(rows))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return (
    <Select value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Not set</option>
      {places.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </Select>
  );
}
