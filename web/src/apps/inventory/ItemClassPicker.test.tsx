// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { get: (p: string) => get(p) },
}));

import { ItemClassPicker } from "./ItemClassPicker";

afterEach(() => {
  cleanup();
  get.mockReset();
});

describe("eTIMS item class picker", () => {
  it("searches KRA's list once it has been downloaded and picks a class", async () => {
    get.mockImplementation((p: string) =>
      Promise.resolve(
        p.endsWith("q=")
          ? { available: true, items: [] }
          : { available: true, items: [{ code: "5022110801", name: "Maize flour", level: 5, tax_type: "A" }] },
      ),
    );
    const onChange = vi.fn();
    render(<ItemClassPicker value="" onChange={onChange} />);
    const search = await screen.findByPlaceholderText(/A word/);
    fireEvent.change(search, { target: { value: "maize" } });
    const pick = await screen.findByRole("button", { name: /5022110801 · Maize flour \(tax A\)/ });
    expect(get).toHaveBeenLastCalledWith("/api/invoicing/etims/item-classes?q=maize");
    fireEvent.click(pick);
    expect(onChange).toHaveBeenCalledWith("5022110801");
    expect(screen.getByRole("status").textContent).toContain("Maize flour");
  });

  it("says when KRA's list has no match, only after it answered", async () => {
    get.mockImplementation(() => Promise.resolve({ available: true, items: [] }));
    render(<ItemClassPicker value="" onChange={() => undefined} />);
    fireEvent.change(await screen.findByPlaceholderText(/A word/), { target: { value: "zzz" } });
    expect(screen.queryByText("No match in KRA's list.")).toBeNull();
    await screen.findByText("No match in KRA's list.");
  });

  it("keeps just the code box when the list isn't there (or Invoicing is older)", async () => {
    get.mockRejectedValue(new Error("404"));
    const onChange = vi.fn();
    render(<ItemClassPicker value="" onChange={onChange} />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByPlaceholderText(/A word/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/KRA code/), { target: { value: "50a22" } });
    expect(onChange).toHaveBeenCalledWith("5022");
  });
});
