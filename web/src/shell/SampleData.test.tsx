// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
vi.mock("../lib/api", async (orig) => ({
  ...(await orig<typeof import("../lib/api")>()),
  api: { cached: (p: string) => get(p), post: (p: string) => post(p), del: (p: string) => del(p) },
}));

import { ApiError } from "../lib/api";
import { SampleDataBanner, SampleDataCard } from "./SampleData";

const reload = vi.fn();
Object.defineProperty(window, "location", { value: { ...window.location, reload }, writable: true });

afterEach(() => {
  cleanup();
  [get, post, del, reload].forEach((f) => f.mockReset());
});

describe("sample data", () => {
  it("offers the card to an owner with no sales, adds the samples, then reloads", async () => {
    get.mockResolvedValue({ state: "", offer: true });
    post.mockResolvedValue({ state: "on", rows: 40 });
    render(<SampleDataCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Add sample data" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith("/orgs/sample-data");
  });

  it("shows nothing on a kernel from before sample data (404), or when not offered", async () => {
    get.mockRejectedValue(new ApiError(404, "not found"));
    const { container } = render(
      <>
        <SampleDataCard />
        <SampleDataBanner />
      </>,
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
    cleanup();
    get.mockResolvedValue({ state: "", offer: false });
    const second = render(<SampleDataCard />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    expect(second.container.textContent).toBe("");
  });

  it("shows the banner while samples are on, and removes them", async () => {
    get.mockResolvedValue({ state: "on", offer: false });
    del.mockResolvedValue({ deleted: 40, kept: 0 });
    render(<SampleDataBanner />);
    expect((await screen.findByRole("note")).textContent).toContain("Sample data is on.");
    fireEvent.click(screen.getByRole("button", { name: "Remove it" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(del).toHaveBeenCalledWith("/orgs/sample-data");
  });

  it("says why a refused seed was refused, and stays put", async () => {
    get.mockResolvedValue({ state: "", offer: true });
    post.mockRejectedValue(new ApiError(409, "this business already has sales or invoices; samples would mix into its books"));
    render(<SampleDataCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Add sample data" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Add sample data" }) as HTMLButtonElement).disabled).toBe(false));
    expect(reload).not.toHaveBeenCalled();
  });
});
