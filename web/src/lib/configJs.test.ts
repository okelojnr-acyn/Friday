import { describe, expect, it } from "vitest";
import src from "../../public/config.js?raw";

// public/config.js ships to every browser. A local kernel URL committed by
// mistake (Friday #287, 2026-12-22) took Friday down for everyone: only the
// self-hosted entrypoint may write kernelUrl, at container start.
describe("public/config.js", () => {
  it("never sets a kernel URL in the repo", () => {
    expect(src).not.toMatch(/kernelUrl\s*=/);
    expect(src).not.toMatch(/localhost|127\.0\.0\.1/);
  });
});
