// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MyPermissions } from "../../lib/permissions";

const posts: [string, unknown][] = [];
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    get: (p: string) =>
      Promise.resolve(
        p === "/orgs/members"
          ? [
              { user_id: "u1", email: "juma@x.test", full_name: "Juma", role: "member", perms: ["logistics"] },
              { user_id: "u2", email: "c@x.test", full_name: "Cashier", role: "member", perms: ["cashier"] },
            ]
          : { name: "Mwangaza Day Care", phone: "+254712345678" },
      ),
    post: (p: string, b: unknown) => (posts.push([p, b]), Promise.resolve({ id: "p1", status: "out_for_delivery" })),
  },
}));
let me: MyPermissions | null = null;
vi.mock("../../lib/permissions", async (orig) => ({
  ...(await orig<typeof import("../../lib/permissions")>()),
  useMyPermissions: () => me,
}));

import { AssignDriverPanel, SendForDeliveryPanel } from "./DeliveryPanels";

const owner = (apps: string[]): MyPermissions => ({
  role: "owner", perms: [], locations: ["*"], team_size: 0, staff_id: null, rules: { "deliveries.write": "all" }, apps,
});

afterEach(() => {
  cleanup();
  posts.length = 0;
});

describe("delivery panels", () => {
  it("assigns a parcel to someone with the logistics job only", async () => {
    const changed = vi.fn();
    render(<AssignDriverPanel parcel={{ id: "p1", status: "received", holder_email: "" }} onChanged={changed} />);
    const select = await screen.findByLabelText("Driver");
    expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Choose a driver", "Juma"]);
    fireEvent.change(select, { target: { value: "u1" } });
    fireEvent.click(screen.getByRole("button", { name: "Assign to driver" }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(posts[0]).toEqual(["/api/fleets/parcels/p1/assign", { user_id: "u1", email: "juma@x.test", name: "Juma" }]);
  });

  it("books an invoice in as a parcel for its customer, only with Fleets on", async () => {
    me = owner(["invoicing"]);
    const { container } = render(<SendForDeliveryPanel invoice={{ id: "i1", number: "INV-1", status: "sent", customer_id: "c1" }} />);
    expect(container.textContent).toBe("");
    cleanup();
    me = owner(["invoicing", "fleets"]);
    render(<SendForDeliveryPanel invoice={{ id: "i1", number: "INV-1", status: "sent", customer_id: "c1" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Send for delivery" }));
    expect(await screen.findByText(/Booked in as parcel INV-1/)).toBeTruthy();
    expect(posts[0]).toEqual(["/api/fleets/parcels", { tracking_code: "INV-1", description: "Invoice INV-1", recipient_name: "Mwangaza Day Care", recipient_phone: "+254712345678" }]);
  });
});
