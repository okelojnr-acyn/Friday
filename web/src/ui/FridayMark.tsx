/** Friday's mark (owner, 2026-11-28): Friday Host's block "F" (a stem and
 * two bars) with Friday's own softer corners, and in place of the host's
 * hollow "live node" ring one solid amber dot: the business, open. Bars
 * are currentColor; public/favicon.svg is the same mark on an ink tile. */
export function FridayMark({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" focusable="false">
      <g fill="currentColor">
        <rect x="4" y="4" width="8" height="24" rx="3" />
        <rect x="14" y="4" width="14" height="7" rx="3" />
        <rect x="14" y="13" width="10" height="7" rx="3" />
      </g>
      <circle cx="24" cy="24.5" r="3.75" fill="var(--accent, #e07a35)" />
    </svg>
  );
}
