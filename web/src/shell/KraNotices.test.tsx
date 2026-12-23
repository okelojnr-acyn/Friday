// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../lib/api", async (orig) => ({
  ...(await orig<typeof import("../lib/api")>()),
  api: { get: (p: string) => get(p) },
}));

import { KraNotices } from "./EtimsFilingPage";

afterEach(() => {
  cleanup();
  get.mockReset();
});

const show = () =>
  render(
    <MemoryRouter>
      <KraNotices />
    </MemoryRouter>,
  );

describe("KRA notices on the eTIMS filing page", () => {
  it("lists KRA's notices; a link only to an https page", async () => {
    get.mockResolvedValue([
      { notice_no: 43, title: "New VAT codes", content: "From 1 January", detail_url: "http://localhost:9980/x", registered_by: "Administrator", registered_at: "20261223080000" },
      { notice_no: 42, title: "eTIMS upgrade", content: "Downtime on Sunday", detail_url: "https://etims.kra.go.ke/n/42", registered_by: "Administrator", registered_at: "20261220100000" },
    ]);
    show();
    expect(await screen.findByRole("region", { name: "Notices from KRA" })).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/invoicing/etims/notices");
    fireEvent.click(screen.getByText("eTIMS upgrade"));
    expect(screen.getByText("Downtime on Sunday")).toBeTruthy();
    const links = screen.getAllByRole("link", { name: "Read it on eTIMS", hidden: true });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("https://etims.kra.go.ke/n/42");
  });

  it("shows nothing without notices, or on an older Invoicing", async () => {
    get.mockRejectedValue(new Error("404"));
    const { container } = show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
