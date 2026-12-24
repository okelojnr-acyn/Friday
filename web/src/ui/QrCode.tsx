import type { QrShape } from "../lib/qr";

/** A QR code, dark on white in either theme: phone cameras need the contrast. */
export function QrCode({ qr, label, size = 220 }: { qr: QrShape; label: string; size?: number }) {
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`-4 -4 ${qr.size + 8} ${qr.size + 8}`}
      shapeRendering="crispEdges"
      style={{ display: "block", background: "#fff", borderRadius: 8, margin: "8px 0" }}
    >
      <rect x={-4} y={-4} width={qr.size + 8} height={qr.size + 8} fill="#fff" />
      <path d={qr.d} fill="#000" />
    </svg>
  );
}
