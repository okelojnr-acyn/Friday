import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Static pages in public/ get vercel.json's headers, not the SPA's. Friday
// #279/#283 enforced a CSP that silently killed Guss's Telegram scan page
// (inline script + telegram.org script blocked; iPhones lost the camera).
const root = join(__dirname, "../..");
const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};

/** The CSP Vercel sends for a path: the last matching rule that sets it. */
function cspFor(path: string): string {
  let csp = "";
  for (const rule of vercel.headers) {
    if (!new RegExp(`^${rule.source}$`).test(path)) continue;
    for (const h of rule.headers) if (h.key === "Content-Security-Policy") csp = h.value;
  }
  return csp;
}

const pages = readdirSync(join(root, "public")).filter((f) => f.endsWith(".html"));

describe("public/*.html under the CSP", () => {
  it.each(pages)("%s has no inline scripts and every script is allowed", (page) => {
    const html = readFileSync(join(root, "public", page), "utf8");
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    const csp = cspFor(`/${page}`);
    const scriptSrc = (csp.match(/script-src ([^;]+)/)?.[1] ?? "").split(" ");
    for (const [, attrs, body] of scripts) {
      expect(body.trim(), `${page}: inline script`).toBe("");
      const src = attrs.match(/src="([^"]+)"/)?.[1] ?? "";
      const allowed = src.startsWith("/") ? scriptSrc.includes("'self'") : scriptSrc.includes(new URL(src).origin);
      expect(allowed, `${page}: ${src} not in script-src`).toBe(true);
    }
  });

  it("the scan page can be framed by Telegram Web, the rest of Friday can't", () => {
    expect(cspFor("/telegram-scan.html")).toContain("frame-ancestors https://web.telegram.org");
    expect(cspFor("/telegram-scan.html")).toContain("https://cdn.jsdelivr.net");
    expect(cspFor("/")).toContain("frame-ancestors 'none'");
    expect(cspFor("/pos.html")).not.toContain("telegram.org");
  });
});
