import { useEffect, useState } from "react";
import { api, ApiError, SHORT } from "../lib/api";
import { friendlyError } from "../lib/friendlyError";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { toast } from "../ui/feedback";

/** Trial sample data (Friday docs/PLAN-TRIAL-SAMPLE-DATA.md). The kernel
 * answers whether samples are on and whether to offer them; a kernel from
 * before it answers 404, and then nothing here shows. */
type SampleState = { state: "" | "seeding" | "on"; offer: boolean };

export function useSampleData(): SampleState | null {
  const [s, setS] = useState<SampleState | null>(null);
  useEffect(() => {
    api.cached<SampleState>("/orgs/sample-data", SHORT).then(setS, () => setS(null));
  }, []);
  return s;
}

// After adding or removing, every screen re-reads its data.
const reload = () => window.location.reload();

function useAction(call: () => Promise<{ kept?: number } | undefined>) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const kept = (await call())?.kept ?? 0;
      if (kept > 0) {
        toast(`${kept} sample records stay, because your own records use them.`, "warn");
        setTimeout(reload, 2500);
        return;
      }
      reload();
    } catch (err) {
      // Outages and server faults already got their own toast (lib/api).
      if (!(err instanceof ApiError) || !friendlyError(err.status)) {
        toast(err instanceof ApiError ? err.message : "Couldn't reach Friday. Try again.", "error");
      }
      setBusy(false);
    }
  };
  return { busy, run };
}

/** Home, for an owner whose business has no sales yet. */
export function SampleDataCard() {
  const s = useSampleData();
  const add = useAction(() => api.post<{ rows: number; kept?: number }>("/orgs/sample-data"));
  if (!s?.offer) return null;
  return (
    <Card className="sample-card">
      <div>
        <h2 className="sample-card-title">See Friday with sample data</h2>
        <p className="sample-card-text">
          Adds sample products, customers, sales and invoices for your kind of business, so every screen has something to
          show. Nothing is sent to KRA, customers or phones. Remove it in one click when you're done.
        </p>
      </div>
      <Button variant="primary" busy={add.busy} onClick={add.run}>
        {add.busy ? "Adding sample data…" : "Add sample data"}
      </Button>
    </Card>
  );
}

/** Every screen, while samples are on. */
export function SampleDataBanner() {
  const s = useSampleData();
  const remove = useAction(() => api.del<{ kept: number }>("/orgs/sample-data"));
  if (s?.state !== "on") return null;
  return (
    <div role="note" className="demo-banner">
      Sample data is on.{" "}
      <button type="button" className="sample-banner-btn" onClick={remove.run} disabled={remove.busy} aria-busy={remove.busy || undefined}>
        {remove.busy ? "Removing…" : "Remove it"}
      </button>
    </div>
  );
}
