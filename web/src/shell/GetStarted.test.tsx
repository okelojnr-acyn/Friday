// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../lib/api", async (orig) => ({
  ...(await orig<typeof import("../lib/api")>()),
  api: { get: (p: string) => get(p) },
}));
const integrations = vi.fn();
vi.mock("../lib/integrations", () => ({ listIntegrations: () => integrations() }));

import { GetStarted } from "./GetStarted";

function answers(over: Record<string, unknown> = {}) {
  const base: Record<string, unknown> = {
    "/api/inventory/products?limit=1": [{ id: "p" }],
    "/api/invoicing/invoices?limit=1": [],
    "/orgs/members": [{ id: "owner" }],
    "/orgs/etims": { enabled: false },
    ...over,
  };
  get.mockImplementation((p: string) => Promise.resolve(base[p]));
}

const show = (sells = true) =>
  render(
    <MemoryRouter>
      <GetStarted sells={sells} />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  get.mockReset();
  integrations.mockReset();
  localStorage.clear();
});

describe("get started", () => {
  it("ticks what the business has done and points at the next step", async () => {
    answers();
    integrations.mockResolvedValue([]);
    show();
    expect(await screen.findByText("1 of 5 done. Each step ticks itself once it's done.")).toBeTruthy();
    expect(screen.getByText("(done)").closest("a")?.textContent).toContain("Add your products");
    expect(screen.getByText("Make your first sale").closest("a")?.className).toContain("is-next");
  });

  it("leaves the till out for a business that doesn't sell, and goes when everything is done", async () => {
    answers({ "/orgs/members": [{ id: "a" }, { id: "b" }], "/orgs/etims": { enabled: true } });
    integrations.mockResolvedValue([{ provider: "paystack" }]);
    const { container } = show(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).toBe("");
  });

  it("stays hidden once the owner hides it", async () => {
    answers();
    integrations.mockResolvedValue([]);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Hide this" }));
    expect(screen.queryByText("Get started")).toBeNull();
    cleanup();
    show();
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText("Get started")).toBeNull();
  });
});
