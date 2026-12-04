import { useEffect, useState } from "react";

/** The answer to a click, right beside the button that was clicked: a
 * short "Saved" that clears itself, or the error, which stays with a
 * "Try again" until the next attempt. Always rendered, so screen readers
 * hear the change (a live region added with its text is often missed). */
export function ActionStatus({
  ok,
  error,
  onRetry,
  clearAfterMs = 3000,
}: {
  ok?: string | null;
  error?: string | null;
  onRetry?: () => void;
  clearAfterMs?: number;
}) {
  const [shown, setShown] = useState(ok ?? null);
  useEffect(() => {
    setShown(ok ?? null);
    if (!ok) return;
    const t = setTimeout(() => setShown(null), clearAfterMs);
    return () => clearTimeout(t);
  }, [ok, clearAfterMs]);

  return (
    <span className="action-status" role="status" aria-live="polite">
      {error ? (
        <span className="action-status-error">
          {error}
          {onRetry ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>
              Try again
            </button>
          ) : null}
        </span>
      ) : shown ? (
        <span className="action-status-ok">✓ {shown}</span>
      ) : null}
    </span>
  );
}

export type ToastTone = "ok" | "warn" | "error";
interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
  title?: string | undefined;
}

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<(t: ToastItem[]) => void>();
const emit = () => listeners.forEach((l) => l(items));

export function dismissToast(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

/** A short note at the bottom of the screen, for an action whose button
 * is gone once it's done (a closed form) or scrolled away. Successes
 * clear themselves; errors stay until closed. */
export function toast(text: string, tone: ToastTone = "ok", title?: string) {
  const id = nextId++;
  items = [...items.slice(-2), { id, text, tone, title }];
  emit();
  if (tone === "ok") setTimeout(() => dismissToast(id), 4000);
  return id;
}

/** Mounted once per app (Layout, the POS). */
export function Toaster() {
  const [list, setList] = useState(items);
  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          <span>
            {t.title ? <strong className="toast-title">{t.title}</strong> : null}
            {t.tone === "ok" ? `✓ ${t.text}` : t.text}
          </span>
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

/** Copies, and says whether it worked (a Copy button that answers nothing
 * leaves people pasting to check). */
export function copyText(text: string) {
  const done = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"));
  return done.then(
    () => void toast("Copied"),
    () => void toast("Could not copy. Select the text and copy it instead.", "error"),
  );
}
