/** How long the till waits before sending waiting sales again after it
 * couldn't reach Friday: 2, 4, 8, 16 s, then every 30 s. */
export function syncRetryMs(attempt: number): number {
  return Math.min(30_000, 2000 * 2 ** Math.max(0, attempt));
}
