import { useId } from "react";

/** Guss's face (owner's brief, 2026-11-28): a warm magenta-to-orange arc
 * for the head, two pill eyes and a chat bubble for a mouth, its tail to
 * the left like a message just sent. Eyes and bubble are currentColor so
 * it sits on the ink pill and avatar; public/integrations/guss.svg is the
 * same mark on its own black tile. */
export function GussMark({ size = 24 }: { size?: number }) {
  const id = useId();
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="8" y1="34" x2="40" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ff2e88" />
          <stop offset="0.55" stopColor="#ff5a4e" />
          <stop offset="1" stopColor="#ffa31a" />
        </linearGradient>
      </defs>
      <path d="M10.14 33.5A16 16 0 1 1 37.86 33.5" fill="none" stroke={`url(#${id})`} strokeWidth="4.5" strokeLinecap="round" />
      <g fill="currentColor">
        <rect x="16.5" y="17" width="5" height="7" rx="2.5" />
        <rect x="26.5" y="17" width="5" height="7" rx="2.5" />
        <path d="M19.5 29H28.5A4 4 0 0 1 28.5 37H23L18.6 40.6L19.6 36.97A4 4 0 0 1 19.5 29Z" />
      </g>
    </svg>
  );
}
