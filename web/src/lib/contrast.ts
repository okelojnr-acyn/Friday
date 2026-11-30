/** WCAG contrast ratio of two #rrggbb colours (1 to 21); 0 when either
 * isn't a full hex code yet (the owner is still typing). */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return -1;
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  if (x < 0 || y < 0) return 0;
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
