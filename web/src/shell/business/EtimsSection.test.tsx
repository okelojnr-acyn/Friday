// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
const post = vi.fn();
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { get: (p: string) => get(p), put: (p: string, b: unknown) => put(p, b), post: (p: string, b?: unknown) => post(p, b) },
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
  post.mockReset();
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

const OSCU = {
  ...SETTINGS,
  mode: "oscu",
  branch_id: "00",
  device_serial: "",
  device_sdc_id: "",
  device_mrc_no: "",
  kra_taxpayer_name: "",
  kra_branch_name: "",
  device_initialized_at: null,
};

function show(settings: object) {
  get.mockResolvedValue(settings);
  render(
    <MemoryRouter>
      <EtimsSection canEdit />
    </MemoryRouter>,
  );
}

describe("eTIMS device initialisation", () => {
  it("saves the serial first, then asks KRA, and shows what KRA confirmed", async () => {
    show(OSCU);
    const button = await screen.findByRole("button", { name: "Initialise with KRA" });
    expect((button as HTMLButtonElement).disabled).toBe(true); // no serial yet
    fireEvent.change(document.querySelector('input[name="etims-device-serial"]')!, { target: { value: "dvcv1130" } });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    put.mockResolvedValueOnce({ ...OSCU, device_serial: "dvcv1130" });
    post.mockResolvedValueOnce({
      ...OSCU,
      device_serial: "dvcv1130",
      cmc_key_set: true,
      device_sdc_id: "KRACU013000001",
      device_mrc_no: "WIS01000150",
      kra_taxpayer_name: "Duka Ltd",
      device_initialized_at: "2026-12-23T10:00:00Z",
    });
    fireEvent.click(button);
    await screen.findByRole("button", { name: "Initialise again" });
    expect(put).toHaveBeenCalledWith("/orgs/etims", expect.objectContaining({ device_serial: "dvcv1130", mode: "oscu" }));
    expect(post).toHaveBeenCalledWith("/orgs/etims/initialize", undefined);
    expect(put.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[0]);
    expect(document.body.textContent).toContain("KRACU013000001");
    expect(document.body.textContent).toContain("Duka Ltd");
  });

  it("shows KRA's refusal", async () => {
    show({ ...OSCU, device_serial: "wrong" });
    put.mockResolvedValueOnce({ ...OSCU, device_serial: "wrong" });
    post.mockRejectedValueOnce(new ApiError(400, "KRA refused the device (901): It is not valid device"));
    fireEvent.click(await screen.findByRole("button", { name: "Initialise with KRA" }));
    await waitFor(() => expect(document.body.textContent).toContain("KRA refused the device (901)"));
  });

  it("asks for Update on a kernel that can't initialise yet", async () => {
    const old: Record<string, unknown> = { ...OSCU };
    delete old.device_sdc_id;
    show(old);
    await screen.findByRole("button", { name: "Save" });
    expect(screen.queryByRole("button", { name: "Initialise with KRA" })).toBeNull();
    expect(document.body.textContent).toContain("press Update in Friday Host");
  });
});
