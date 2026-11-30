import { useEffect, useRef, type RefObject } from "react";
import { SCAN_KEY_GAP_MS } from "../../lib/useBarcodeScanner";

/** The till's keypad. `modes` (Qty / % / Price) sit in the fourth column,
 * as on a counter register; without modes it's a plain amount keypad
 * (opening float, cash tendered, counting the drawer). */
export interface NumpadMode {
  id: string;
  label: string;
}

/** Typing on a physical keyboard drives the keypad: digits (top row or
 * number pad), "." or ",", Backspace; Enter and Escape when given. Keys
 * typed into a text field, or inside a dialog the keypad isn't part of,
 * are left alone. */
export interface NumpadKeyboard {
  onEnter?: () => void;
  onEscape?: () => void;
}

export interface KeypadKeys extends NumpadKeyboard {
  onKey: (key: string) => void;
  onBackspace: () => void;
  /** Digits and Backspace off; Enter and Escape still work. */
  disabled?: boolean;
  /** Hold each key for a scanner's key gap and drop bursts, so a barcode
   * scan never lands in the keypad (only where a scanner is listening). */
  ignoreScans?: boolean;
}

function typingInField(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}

/** The keyboard half of a keypad, for any screen with its own pad. */
export function useKeypadKeys(keys: KeypadKeys | null, root?: RefObject<HTMLElement>) {
  const latest = useRef(keys);
  latest.current = keys;
  const listening = !!keys;
  useEffect(() => {
    if (!listening) return;
    let lastAt = -Infinity;
    let held: number | undefined;
    function onKeyDown(e: KeyboardEvent) {
      const k = latest.current;
      if (!k || e.ctrlKey || e.metaKey || e.altKey || typingInField(e.target)) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      const dialog = t?.closest("[role=dialog]");
      if (dialog && !(root?.current && dialog.contains(root.current))) return;
      const now = performance.now();
      const burst = now - lastAt < SCAN_KEY_GAP_MS;
      lastAt = now;
      if (burst) window.clearTimeout(held);
      let run: (() => void) | undefined;
      if (/^[0-9]$/.test(e.key) && !k.disabled) run = () => k.onKey(e.key);
      else if ((e.key === "." || e.key === "," || e.key === "Decimal") && !k.disabled) run = () => k.onKey(".");
      else if (e.key === "Backspace" && !k.disabled) run = k.onBackspace;
      // Enter on a focused button presses that button, not the keypad.
      else if (e.key === "Enter" && k.onEnter && !t?.closest("button, a")) run = k.onEnter;
      else if (e.key === "Escape" && k.onEscape) run = k.onEscape;
      if (!run) return;
      e.preventDefault();
      if (!k.ignoreScans) return run();
      if (!burst) held = window.setTimeout(run, SCAN_KEY_GAP_MS);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => (window.removeEventListener("keydown", onKeyDown), window.clearTimeout(held));
  }, [listening, root]);
}

export function PosNumpad({
  onKey,
  onBackspace,
  modes,
  activeMode,
  onMode,
  disabled,
  allowSign,
  keyboard,
}: {
  onKey: (key: string) => void;
  onBackspace: () => void;
  modes?: NumpadMode[];
  activeMode?: string;
  onMode?: (id: string) => void;
  disabled?: boolean;
  allowSign?: boolean;
  keyboard?: NumpadKeyboard | boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const kb = typeof keyboard === "object" ? keyboard : {};
  useKeypadKeys(keyboard ? { onKey, onBackspace, disabled, ...kb, ignoreScans: true } : null, root);
  const rows = [
    ["1", "2", "3"],
    ["4", "5", "6"],
    ["7", "8", "9"],
  ];
  const key = (k: string) => (
    <button key={k} type="button" className="till-key" disabled={disabled} onClick={() => onKey(k)}>
      {k}
    </button>
  );
  return (
    <div ref={root} className={`till-numpad${modes ? " with-modes" : ""}`}>
      {rows.map((row, i) => (
        <div className="till-numpad-row" key={i}>
          {row.map(key)}
          {modes ? (
            <button
              type="button"
              className={`till-key till-key-mode${activeMode === modes[i]?.id ? " active" : ""}`}
              disabled={disabled || !modes[i]}
              onClick={() => modes[i] && onMode?.(modes[i].id)}
            >
              {modes[i]?.label}
            </button>
          ) : null}
        </div>
      ))}
      <div className="till-numpad-row">
        {allowSign ? (
          <button type="button" className="till-key till-key-sign" disabled={disabled} onClick={() => onKey("+/-")}>
            +/−
          </button>
        ) : (
          key("00")
        )}
        {key("0")}
        {modes ? key(".") : null}
        <button
          type="button"
          className="till-key till-key-back"
          disabled={disabled}
          onClick={onBackspace}
          aria-label="Delete"
        >
          ⌫
        </button>
      </div>
    </div>
  );
}
