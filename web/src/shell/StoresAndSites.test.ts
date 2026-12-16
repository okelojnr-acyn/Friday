import { describe, expect, it } from "vitest";
import { oneRowPerSite } from "./StoresAndSites";

describe("oneRowPerSite", () => {
  it("shows a website once, however many keys it has", () => {
    const rows = oneRowPerSite([
      { id: "old", name: "Web", origins: ["https://duka.fridayhost.dev"], location_id: "" },
      { id: "blog", name: "Blog", origins: ["https://blog.fridayhost.dev"], location_id: "" },
      { id: "new", name: "Web 2", origins: ["https://duka.fridayhost.dev", "https://www.duka.co.ke"], location_id: "east" },
    ]);
    expect(rows.map((r) => [r.id, r.ids])).toEqual([
      ["new", ["old", "new"]],
      ["blog", ["blog"]],
    ]);
    expect(rows[0].location_id).toBe("east");
  });
});
