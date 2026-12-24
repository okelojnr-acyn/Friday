// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const webLink = vi.fn();
vi.mock("../lib/guss", async (orig) => ({
  ...(await orig<typeof import("../lib/guss")>()),
  getGussAccess: () =>
    Promise.resolve({ access: {}, apps: [], has_service_key: false, links: [], bot_username: "FridayGuss_bot" }),
  listGussVoids: () => Promise.resolve({ requests: [] }),
  gussWebLink: (...a: unknown[]) => webLink(...a),
}));

import { GussAccessCard } from "./GussAccessCard";

function pointer(coarse: boolean) {
  window.matchMedia = ((q: string) => ({ matches: coarse && q.includes("coarse") })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  cleanup();
  webLink.mockReset();
});

describe("Link my Telegram", () => {
  it("on a computer shows a QR to scan with the phone, not a new tab", async () => {
    pointer(false);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    webLink.mockResolvedValue({ link: "https://t.me/FridayGuss_bot?start=link-abc", bot: "FridayGuss_bot" });
    render(<GussAccessCard canManage={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Link my Telegram" }));
    expect(await screen.findByRole("img", { name: /QR code: link your Telegram to @FridayGuss_bot/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Or open Telegram on this computer" }).getAttribute("href")).toBe(
      "https://t.me/FridayGuss_bot?start=link-abc",
    );
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("on a phone opens Telegram straight away", async () => {
    pointer(true);
    const tab = { location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    webLink.mockResolvedValue({ link: "https://t.me/FridayGuss_bot?start=link-xyz", bot: "FridayGuss_bot" });
    render(<GussAccessCard canManage={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Link my Telegram" }));
    await vi.waitFor(() => expect(tab.location.href).toBe("https://t.me/FridayGuss_bot?start=link-xyz"));
    expect(screen.queryByRole("img", { name: /QR code/ })).toBeNull();
    open.mockRestore();
  });
});
