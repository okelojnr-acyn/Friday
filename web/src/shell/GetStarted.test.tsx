// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MyPermissions } from "../lib/permissions";

const get = vi.fn();
vi.mock("../lib/api", async (orig) => ({
  ...(await orig<typeof import("../lib/api")>()),
  api: { get: (p: string) => get(p) },
}));
const integrations = vi.fn();
vi.mock("../lib/integrations", () => ({ listIntegrations: () => integrations() }));
let me: MyPermissions | null = null;
vi.mock("../lib/permissions", async (orig) => ({
  ...(await orig<typeof import("../lib/permissions")>()),
  useMyPermissions: () => me,
}));
let org = "org-1";
vi.mock("../lib/auth", () => ({ useAuth: () => ({ session: { orgId: org } }) }));
let currency = "KES";
vi.mock("../lib/orgSettings", () => ({ useOrgSettings: () => ({ currency }) }));

import { GetStarted, loadSteps } from "./GetStarted";

const owner = (apps: string[]): MyPermissions => ({
  role: "owner", perms: [], locations: ["*"], team_size: 0, staff_id: null, rules: { "settings.write": "all" }, apps,
});
const SHOP = ["crm", "invoicing", "inventory", "accounting", "minions"];

function answers(over: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = {
    "/api/inventory/products?limit=1": [{ id: "p" }],
    "/api/invoicing/invoices?limit=1": [],
    "/api/hospitality/menu": [],
    "/orgs/members": [{ id: "owner" }],
    "/orgs/etims": { enabled: false },
    "/orgs/trade": { trade: "supermarket" },
    "/guss/status": { connected: true, linked: false },
    ...over,
  };
  get.mockImplementation((p: string) => Promise.resolve(base[p]));
  integrations.mockResolvedValue([]);
}

const show = () =>
  render(
    <MemoryRouter>
      <GetStarted />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  get.mockReset();
  integrations.mockReset();
  localStorage.clear();
  me = null;
  org = "org-1";
  currency = "KES";
});

describe("setup steps", () => {
  it("follow the apps that are on, each checked against the business's data", async () => {
    answers();
    expect((await loadSteps(owner(SHOP), "KES")).map((s) => [s.key, s.done])).toEqual([
      ["type", true], ["products", true], ["sale", false], ["staff", false], ["payments", false], ["etims", false], ["guss", false],
    ]);
    // A restaurant adds a dish (and calls its products ingredients).
    const food = await loadSteps(owner([...SHOP, "hospitality"]), "KES");
    expect(food[0].key).toBe("type");
    expect(food[1].key).toBe("dish");
    expect(food.find((s) => s.key === "products")?.title).toBe("Add your ingredients and drinks");
  });

  it("leave eTIMS out outside Kenya, and the till out without Invoicing", async () => {
    answers();
    const keys = (await loadSteps(owner(["inventory", "minions"]), "TZS")).map((s) => s.key);
    expect(keys).toEqual(["type", "products", "staff", "guss"]);
  });

  it("start with the business type, and end with Guss: linked here, or added in Friday Host", async () => {
    answers({ "/orgs/trade": { trade: "" }, "/guss/status": { connected: true, linked: true } });
    const s = await loadSteps(owner(SHOP), "KES");
    expect(s[0]).toMatchObject({ key: "type", done: false, to: "/apps" });
    expect(s.at(-1)).toMatchObject({ key: "guss", done: true, to: "/apps?item=guss" });
    answers({ "/guss/status": { connected: false } });
    const none = (await loadSteps(owner(SHOP), "KES")).at(-1);
    expect(none).toMatchObject({ key: "guss", done: false, external: true, to: "https://fridayhost.dev/app/guss" });
    // Friday Cloud: Guss is turned on here, nothing bought in Friday Host.
    answers({ "/guss/status": { connected: false, shared_available: true } });
    const shared = (await loadSteps(owner(SHOP), "KES")).at(-1);
    expect(shared).toMatchObject({ key: "guss", done: false, action: "Turn on Guss", to: "/apps?item=guss" });
    expect(shared?.external).toBeUndefined();
  });
});

describe("the setup guide", () => {
  it("opens by itself once for a new business, with one next step to do", async () => {
    me = owner(SHOP);
    answers();
    show();
    expect(await screen.findByRole("dialog", { name: "Set up your business" })).toBeTruthy();
    expect(screen.getByText("2 of 7 done")).toBeTruthy();
    // Only the next step shows its action; the done one is ticked.
    expect(screen.getByRole("link", { name: "Open the till" }).getAttribute("href")).toBe("/pos.html");
    expect(screen.queryByRole("link", { name: "Add staff" })).toBeNull();
    expect(screen.getAllByText("(done)").map((d) => d.closest("li")?.textContent)).toContain("✓Add your products (done)");
    // Closed, it waits in its corner and doesn't open by itself again.
    fireEvent.click(screen.getByRole("button", { name: "Close the setup guide" }));
    expect(screen.getByRole("button", { name: /Setup 2 of 7/ }).getAttribute("aria-expanded")).toBe("false");
    cleanup();
    show();
    expect(await screen.findByRole("button", { name: /Setup 2 of 7/ })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens another step when it's picked", async () => {
    me = owner(SHOP);
    answers();
    show();
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Add your staff" }));
    expect(screen.getByRole("link", { name: "Add staff" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open the till" })).toBeNull();
  });

  it("stays away once hidden, for that business only", async () => {
    me = owner(SHOP);
    answers();
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Don't show this again" }));
    expect(screen.queryByRole("button", { name: /Setup/ })).toBeNull();
    cleanup();
    org = "org-2";
    show();
    expect(await screen.findByRole("button", { name: /Setup 2 of 7/ })).toBeTruthy();
  });

  it("lets a step be skipped, which counts it as settled, and undone", async () => {
    me = owner(SHOP);
    answers();
    show();
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(screen.getByText("3 of 7 done")).toBeTruthy();
    expect(screen.getByText("Skipped")).toBeTruthy();
    // The next step opens: staff.
    expect(screen.getByRole("link", { name: "Add staff" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Make your first sale/ }));
    fireEvent.click(screen.getByRole("button", { name: "Undo skip" }));
    expect(screen.getByText("2 of 7 done")).toBeTruthy();
  });

  it("isn't shown to people who can't change settings", async () => {
    me = { ...owner(SHOP), role: "branch_manager", rules: {} };
    answers();
    const { container } = show();
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).toBe("");
  });
});
