import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** A first-login tour of the till: one small bubble at a time beside the
 * real control, a soft ring around it, nothing dimmed or covered (the till
 * stays usable). Starts once per person on this till; "Later" puts it away
 * and "Show me around" in the till menu starts it again. */

export interface TourStep {
  /** The control it points at (CSS selector); a step whose control isn't on screen is skipped. */
  sel: string;
  /** "side": beside the control first (the order column: above it is the Total). */
  prefer?: "side";
  title: string;
  text: string;
}

export const TILL_STEPS: TourStep[] = [
  { sel: ".till-modes", title: "Menu or shop", text: "Sell dishes from the menu here; switch to Shop items for things sold as they are." },
  { sel: ".till-search", title: "Find or scan", text: "Type a name, or scan a barcode with the scanner or camera. Press / to jump here." },
  { sel: ".till-shelf .till-grid", title: "Tap to add", text: "Tap an item to put it on the order. Tap again for one more." },
  { sel: ".till-numpad", prefer: "side", title: "Change a line", text: "Tap a line on the order, then set its quantity, price or discount here." },
  { sel: ".till-pay", prefer: "side", title: "Take payment", text: "Cash, M-Pesa, card or a mix. The receipt prints or goes by SMS." },
  { sel: "[data-tour='sync']", title: "Works offline", text: "No internet? Keep selling. Sales wait here and send themselves; Synced means Friday has them." },
  { sel: ".till-user", title: "Your till menu", text: "Printer, cash drawer, PINs, switching cashier and closing the register. This tour is here too." },
];

const START_EVENT = "friday:till-tour";
const key = (who: string) => `friday.till.tour.v1:${who}`;

/** Starts the tour from anywhere (the till menu's "Show me around"). */
export function startTillTour() {
  window.dispatchEvent(new Event(START_EVENT));
}

export interface Box {
  left: number;
  top: number;
}

/** Where the bubble goes: under the control, else above, else beside it,
 * always inside the window. On a narrow screen it docks to the bottom edge
 * (null), clear of the control when it can be. */
export function placeBubble(
  target: { left: number; top: number; width: number; height: number },
  view: { width: number; height: number },
  bubble: { width: number; height: number },
  gap = 12,
  prefer?: "side",
): Box | null {
  if (view.width < 640) return null;
  const clampX = (x: number) => Math.max(gap, Math.min(x, view.width - bubble.width - gap));
  const clampY = (y: number) => Math.max(gap, Math.min(y, view.height - bubble.height - gap));
  // Beside it, bottom-aligned with it, when asked and there's room on the right.
  if (prefer === "side" && target.left + target.width + gap + bubble.width + gap <= view.width)
    return { left: target.left + target.width + gap, top: clampY(target.top + target.height - bubble.height) };
  const centreX = target.left + target.width / 2 - bubble.width / 2;
  const below = target.top + target.height + gap;
  if (below + bubble.height + gap <= view.height) return { left: clampX(centreX), top: below };
  const above = target.top - gap - bubble.height;
  if (above >= gap) return { left: clampX(centreX), top: above };
  const right = target.left + target.width + gap;
  if (right + bubble.width + gap <= view.width) return { left: right, top: clampY(target.top) };
  return { left: clampX(target.left - gap - bubble.width), top: clampY(target.top) };
}

export function TillTour({ who }: { who: string }) {
  const [steps, setSteps] = useState<TourStep[]>([]);
  const [i, setI] = useState(-1);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [pos, setPos] = useState<Box | null>(null);
  const bubble = useRef<HTMLDivElement>(null);

  const start = useCallback(() => {
    const on = TILL_STEPS.filter((s) => document.querySelector(s.sel));
    if (!on.length) return;
    setSteps(on);
    setI(0);
  }, []);
  const remember = useCallback(
    (how: "done" | "later") => {
      try {
        localStorage.setItem(key(who), how);
      } catch {
        // a private window: it may offer itself again next time
      }
      setI(-1);
    },
    [who],
  );

  // The first time this person opens this till; and whenever asked.
  useEffect(() => {
    let seen: string | null = "done";
    try {
      seen = localStorage.getItem(key(who));
    } catch {
      seen = "done"; // storage blocked: never nag
    }
    const t = seen ? null : setTimeout(start, 800); // after the shelf has drawn
    window.addEventListener(START_EVENT, start);
    return () => {
      if (t) clearTimeout(t);
      window.removeEventListener(START_EVENT, start);
    };
  }, [who, start]);

  const step = i >= 0 ? steps[i] : undefined;

  // Follow the control as the window moves or resizes.
  useLayoutEffect(() => {
    if (!step) return;
    let frame = 0;
    const measure = () => {
      const el = document.querySelector(step.sel);
      const r = el?.getBoundingClientRect() ?? null;
      setRect(r);
      const b = bubble.current?.getBoundingClientRect();
      setPos(r && b ? placeBubble(r, { width: window.innerWidth, height: window.innerHeight }, { width: b.width, height: b.height }, 12, step.prefer) : null);
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [step]);

  useEffect(() => {
    if (!step) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") remember("later");
      else if (e.key === "ArrowRight" || e.key === "Enter") (e.preventDefault(), i + 1 < steps.length ? setI(i + 1) : remember("done"));
      else if (e.key === "ArrowLeft" && i > 0) setI(i - 1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step, i, steps.length, remember]);

  if (!step) return null;
  const last = i === steps.length - 1;
  return (
    <>
      {rect ? (
        <div
          className="till-tour-ring"
          aria-hidden="true"
          style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12 }}
        />
      ) : null}
      <div
        ref={bubble}
        className={`till-tour-bubble${pos ? "" : " docked"}`}
        role="dialog"
        aria-modal="false"
        aria-labelledby="till-tour-title"
        aria-describedby="till-tour-text"
        style={pos ? { left: pos.left, top: pos.top } : undefined}
      >
        <div className="till-tour-head">
          <strong id="till-tour-title">{step.title}</strong>
          <span className="till-tour-count" aria-label={`Step ${i + 1} of ${steps.length}`}>
            {steps.map((_, n) => (
              <span key={n} className={`till-tour-dot${n === i ? " on" : ""}`} />
            ))}
          </span>
        </div>
        <p id="till-tour-text" aria-live="polite">
          {step.text}
        </p>
        <div className="till-tour-actions">
          <button type="button" className="till-tour-later" onClick={() => remember("later")}>
            {i === 0 ? "Later" : "Skip tour"}
          </button>
          <span style={{ flex: 1 }} />
          {i > 0 ? (
            <button type="button" className="till-tour-back" onClick={() => setI(i - 1)}>
              Back
            </button>
          ) : null}
          <button type="button" className="till-tour-next" onClick={() => (last ? remember("done") : setI(i + 1))} autoFocus>
            {last ? "Start selling" : "Next"}
          </button>
        </div>
      </div>
    </>
  );
}
