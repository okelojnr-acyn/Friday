import { useEffect, useState } from "react";
import { Button } from "../../ui/Button";
import { ActionStatus } from "../../ui/feedback";

const FLAG = "friday.saved";

/** Saves that reload the page (every screen reads settings once) still
 * answer the click: the SaveRow after the reload says "Saved". */
export function reloadSaved() {
  try {
    sessionStorage.setItem(FLAG, "1");
  } catch {
    /* private mode: the reload alone will do */
  }
  window.location.reload();
}

function takeFlag(): boolean {
  try {
    const had = sessionStorage.getItem(FLAG) === "1";
    sessionStorage.removeItem(FLAG);
    return had;
  } catch {
    return false;
  }
}

/** Save, or why this person can't. "Saved ✓" answers a save that worked;
 * a failed one says why right here (the card's own banner may be
 * scrolled out of sight), with Try again. */
export function SaveRow({
  canEdit,
  saving,
  saved = false,
  error = null,
  onSave,
}: {
  canEdit: boolean;
  saving: boolean;
  saved?: boolean;
  error?: string | null;
  onSave: () => void;
}) {
  const [flash, setFlash] = useState(takeFlag);
  useEffect(() => {
    if (saved) setFlash(true);
  }, [saved]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(false), 2500);
    return () => clearTimeout(t);
  }, [flash]);

  return canEdit ? (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <Button variant="primary" onClick={onSave} busy={saving}>
        {saving ? "Saving…" : "Save"}
      </Button>
      <ActionStatus ok={flash && !saving ? "Saved" : null} error={saving ? null : error} onRetry={onSave} clearAfterMs={2500} />
    </div>
  ) : (
    <p className="field-label">Only owners and admins can change these.</p>
  );
}
