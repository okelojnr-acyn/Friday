import { describe, expect, it } from "vitest";
import { appendPage, isPaged, PAGE_SIZE, pageQuery } from "./resourceApi";

const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${from + i}` }));

describe("list pages", () => {
  it("pages only invoices, journal entries and stock moves", () => {
    expect(isPaged("invoicing", "invoice")).toBe(true);
    expect(isPaged("accounting", "journal_entry")).toBe(true);
    expect(isPaged("inventory", "stock_move")).toBe(true);
    expect(isPaged("invoicing", "customer")).toBe(false);
    expect(pageQuery()).toBe(`limit=${PAGE_SIZE}`);
    expect(pageQuery("a b")).toBe(`limit=${PAGE_SIZE}&after=a%20b`);
  });

  it("Load more appends, and stops on a short page", () => {
    const first = appendPage([], rows(0, PAGE_SIZE));
    expect(first.more).toBe(true);
    const second = appendPage(first.rows, rows(PAGE_SIZE, 5));
    expect(second.rows.map((r) => r.id)).toEqual(rows(0, PAGE_SIZE + 5).map((r) => r.id));
    expect(second.more).toBe(false);
  });

  it("an older API's whole list is one page, and is never repeated", () => {
    expect(appendPage([], rows(0, 1000)).more).toBe(false);
    const exactly = appendPage([], rows(0, PAGE_SIZE));
    const again = appendPage(exactly.rows, rows(0, PAGE_SIZE));
    expect(again.rows).toHaveLength(PAGE_SIZE);
    expect(again.more).toBe(false);
  });
});
