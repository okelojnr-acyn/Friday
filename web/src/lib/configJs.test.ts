import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// public/config.js ships to every browser. A local kernel URL committed by
// mistake (Friday #287, 2026-12-22) took Friday down for everyone: only the
// self-hosted entrypoint may write kernelUrl, at container start.
describe("public/config.js", () => {
  const src = readFileSync(new URL("../../public/config.js", import.meta.url), "utf8");
  it("never sets a kernel URL in the repo", () => {
    expect(src).not.toMatch(/kernelUrl\s*=/);
    expect(src).not.toMatch(/localhost|127\.0\.0\.1/);
  });
});
