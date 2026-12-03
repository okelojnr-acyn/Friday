// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { get: (p: string) => get(p), put: (p: string, b: unknown) => put(p, b) },
}));

import { ApiError } from "../../lib/api";
import { EtimsSection } from "./EtimsSection";

const SETTINGS = {
  enabled: false,
  environment: "sandbox",
  mode: "digitax",
  branch_id: "",
  device_serial: "",
  vscu_url: "",
  cmc_key_set: false,
  automation_available: true,
  updated_at: null,
  tax_pin: "P051234567X",
  digitax_key_set: false,
  digitax_secret_set: false,
  digitax_business_id: "",
  managed_by: "business",
};

afterEach(() => {
  cleanup();
  get.mockReset();
  put.mockReset();
});

async function open() {
  get.mockResolvedValue(SETTINGS);
  render(
    <MemoryRouter>
      <EtimsSection canEdit />
    </MemoryRouter>,
  );
  return screen.findByRole("button", { name: "Save" });
}

// The owner's report: the answer to Save showed at the top of the card,
// out of sight. It now sits beside the button.
describe("eTIMS settings save feedback", () => {
  it("says why a save failed beside Save, and Try again repeats it", async () => {
    const save = await open();
    put.mockRejectedValueOnce(new ApiError(400, "DigiTax refused that API key."));
    fireEvent.click(save);
    const row = save.parentElement!;
    await waitFor(() => expect(row.textContent).toContain("DigiTax refused that API key."));
    put.mockResolvedValueOnce(SETTINGS);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(row.textContent).toContain("Saved"));
    expect(put).toHaveBeenCalledTimes(2);
  });

  it("shows the pending state while saving", async () => {
    const save = await open();
    put.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(save);
    const busy = await screen.findByRole("button", { name: /Saving/ });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
  });
});
