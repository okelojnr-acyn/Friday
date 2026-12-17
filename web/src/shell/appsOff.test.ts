import { describe, expect, it } from "vitest";
import { appOn, type MyPermissions } from "../lib/permissions";
import { offNote } from "./AppsIntegrationsPage";

const me = (apps?: string[]): MyPermissions => ({ role: "member", perms: [], locations: [], team_size: 0, staff_id: null, rules: {}, apps });

describe("apps that are off", () => {
  it("hides work for an app that's off, and trusts an older kernel", () => {
    expect(appOn(me(["crm", "inventory"]), "fleets")).toBe(false);
    expect(appOn(me(["crm", "inventory"]), "crm")).toBe(true);
    expect(appOn(me(undefined), "fleets")).toBe(true);
    expect(appOn(null, "fleets")).toBe(true);
  });

  it("says who still uses an app being turned off", () => {
    const app = { name: "inventory", label: "Inventory", description: "", icon: "", category: "", installed: true };
    expect(offNote({ ...app, needed_by: [] })).toBe("Turning it off hides it for everyone and keeps its records; turn it back on any time.");
    expect(offNote({ ...app, needed_by: ["invoicing", "fleets"] })).toMatch(/ and .+ still use it, so that keeps working\.$/);
    expect(offNote({ ...app, needed_by: ["invoicing"] })).toMatch(/ still uses it, so that keeps working\.$/);
  });
});
