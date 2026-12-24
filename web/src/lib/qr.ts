/** A QR code as one SVG path of its dark squares, for React to draw (no
 * HTML string injected). The encoder (qrcode-generator 2.0.4, MIT, no
 * dependencies) loads only when a code is first drawn. */
export interface QrShape {
  /** Squares per side. */
  size: number;
  /** Path data in square units: one "M x y h1v1h-1z" per dark square. */
  d: string;
}

export async function qrShape(text: string): Promise<QrShape> {
  const { default: qrcode } = await import("qrcode-generator");
  // 0: the smallest version that fits; M: still scans with ~15% of it smudged.
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let d = "";
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return { size, d };
}
