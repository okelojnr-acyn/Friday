import { describe, expect, it } from "vitest";
import { jobsFor } from "./people";

const ALL = ["cashier", "warehouse", "logistics", "purchasing", "sales", "accounting", "hr", "service"];

describe("jobs offered", () => {
  it("are only those of the apps the business uses", () => {
    const landlord = new Set(["crm", "invoicing", "properties", "accounting", "minions"]);
    expect(jobsFor(ALL, landlord)).toEqual(["cashier", "sales", "accounting", "hr"]);
    const restaurant = new Set(["crm", "invoicing", "hospitality", "inventory", "accounting", "minions"]);
    expect(jobsFor(ALL, restaurant)).toContain("service");
    expect(jobsFor(ALL, restaurant)).not.toContain("logistics");
  });
  it("keep a job the person already holds, and show all while apps are unknown", () => {
    expect(jobsFor(ALL, new Set(["invoicing"]), ["logistics"])).toEqual(["cashier", "logistics"]);
    expect(jobsFor(ALL, null)).toEqual(ALL);
  });
});
