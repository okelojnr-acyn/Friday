import { describe, expect, it } from "vitest";
import { qrShape } from "./qr";

describe("qrShape", () => {
  const link = "https://t.me/baraka_duka_bot?start=link-AbCdEfGhIjKlMnOpQrStUvWx";

  it("draws a whole QR code for a cashier's Telegram link", async () => {
    const { size, d } = await qrShape(link);
    // A real QR size (21 + 4 per version), small enough to scan off a phone screen.
    expect((size - 21) % 4).toBe(0);
    expect(size).toBeLessThanOrEqual(45);
    // The three corner finder squares: each 7x7 block starts dark at its corner.
    for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) expect(d).toContain(`M${x} ${y}h1v1h-1z`);
    // The quiet centre of a finder (row 1, col 1) is light.
    expect(d).not.toContain("M1 1h1v1h-1z");
  });

  it("is the same every time and different for another link", async () => {
    const a = await qrShape(link);
    expect(await qrShape(link)).toEqual(a);
    expect((await qrShape(link.replace("AbC", "XyZ"))).d).not.toBe(a.d);
  });
});
