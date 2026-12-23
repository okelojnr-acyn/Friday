// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls: [string, string, unknown][] = [];
const parcel = {
  id: "p1", tracking_code: "WB-1", description: "", recipient_name: "Amina", recipient_phone: "", destination: "",
  status: "out_for_delivery", holder_email: "otieno@x.test", updated_at: "2026-12-24T08:00:00Z",
};
vi.mock("../lib/api", async (orig) => ({
  ...(await orig<typeof import("../lib/api")>()),
  api: {
    get: (p: string) => Promise.resolve(p.startsWith("/api/fleets/parcels") ? [parcel] : []),
    post: (p: string, b: unknown) => (calls.push(["POST", p, b]), Promise.resolve({})),
    patch: (p: string, b: unknown) => (calls.push(["PATCH", p, b]), Promise.resolve({})),
  },
}));
vi.mock("../lib/auth", () => ({ useAuth: () => ({ session: { email: "otieno@x.test" } }) }));
vi.mock("../lib/permissions", async (orig) => ({
  ...(await orig<typeof import("../lib/permissions")>()),
  useMyPermissions: () => ({ role: "member", perms: ["logistics"], locations: ["*"], team_size: 0, staff_id: null, rules: { "deliveries.write": "own" }, apps: ["fleets"] }),
}));

import { WorkPage } from "./WorkPage";

afterEach(() => {
  cleanup();
  calls.length = 0;
});

describe("a driver's delivery", () => {
  it("asks who received it, saves that, then marks it delivered", async () => {
    render(<WorkPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Delivered" }));
    expect(screen.getByRole("button", { name: "Take a photo" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Who received it?"), { target: { value: "Mama Njeri" } });
    fireEvent.click(screen.getByRole("button", { name: "Delivered" }));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[0]).toEqual(["PATCH", "/api/fleets/parcels/p1", { received_by: "Mama Njeri" }]);
    expect(calls[1][1]).toBe("/api/fleets/parcels/scan");
    expect(calls[1][2]).toMatchObject({ code: "WB-1", action: "delivered" });
  });

  it("offers the camera to pick a parcel up, with typing as the fallback", async () => {
    render(<WorkPage />);
    expect(await screen.findByRole("button", { name: "Scan with the camera" })).toBeTruthy();
    expect(screen.getByLabelText(/Tracking code/)).toBeTruthy();
  });
});
