import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PLAN_LIMIT_REASON, staffFull, storesFull } from "../lib/people";
import { LocationsTab } from "./PeoplePage";

const stores = [{ id: "1", name: "Main", kind: "store" as const, address: "" }];
const none = () => {};
const html = (atStoreCap: boolean) =>
  renderToStaticMarkup(
    <LocationsTab locations={stores} canEdit atStoreCap={atStoreCap} onChanged={none} onError={none} />,
  );
// The Add button is disabled with an empty name too, so look at the reason.
const addTag = (h: string) => /<button[^>]*>Add<\/button>/.exec(h)![0];

describe("Friday Cloud store cap on the Locations tab", () => {
  it("keeps Add visible but disabled, with the one-line reason, when the store is used", () => {
    const h = html(true);
    expect(addTag(h)).toContain("disabled");
    expect(addTag(h)).toContain('aria-describedby="store-limit"');
    expect(h).toContain(PLAN_LIMIT_REASON);
  });

  it("shows no reason and no link to one with no cap", () => {
    const h = html(false);
    expect(addTag(h)).not.toContain("aria-describedby");
    expect(h).not.toContain(PLAN_LIMIT_REASON);
  });
});

describe("plan caps", () => {
  it("0 means no cap, and an older kernel (no limits) disables nothing", () => {
    expect(staffFull(null)).toBe(false);
    expect(storesFull(null)).toBe(false);
    expect(storesFull({ max_stores: 0, max_staff: 0, stores: 9, staff: 99 })).toBe(false);
    expect(staffFull({ max_stores: 1, max_staff: 10, stores: 1, staff: 10 })).toBe(true);
    expect(staffFull({ max_stores: 1, max_staff: 10, stores: 1, staff: 9 })).toBe(false);
    expect(storesFull({ max_stores: 1, max_staff: 10, stores: 1, staff: 1 })).toBe(true);
  });
});
