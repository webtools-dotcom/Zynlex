import { beforeEach, describe, expect, it, vi } from "vitest";

const { setAdblock, hardReload } = vi.hoisted(() => ({
  setAdblock: vi.fn((_all: boolean, _sites: Record<string, boolean>) => Promise.resolve()),
  hardReload: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/browser", () => ({ setAdblock, hardReload }));
vi.mock("@/hooks/useActiveScope", () => ({ getActiveTabId: () => "t" }));

import { useAdblockStore } from "@/stores/adblock";
import { useEnvironmentsStore } from "@/stores/environments";
import { useTabsStore } from "@/stores/tabs";
import { blocksOn, isLocalSite, toggleAdblockEverywhere, toggleAdblockForSite } from "./adblock";

const at = (url: string) => useTabsStore.setState({ tabs: { t: { id: "t", url } as never } });
const settled = () => vi.waitFor(() => expect(useAdblockStore.getState().loading).toBe(false));

beforeEach(() => {
  setAdblock.mockClear();
  hardReload.mockClear();
  useAdblockStore.setState({ all: false, sites: {}, blockedByTab: {}, loading: false });
  useEnvironmentsStore.setState({
    rulesByWs: {
      ws: [{ id: "s", name: "staging", origin: "https://staging.acme.com:443", isProd: false }],
    },
  });
});

describe("ad blocking", () => {
  it("knows local sites, as adblock.rs does", () => {
    for (const h of [
      "localhost:5173",
      "a.localhost",
      "127.0.0.1",
      "192.168.1.4:3000",
      "[::1]:3000",
      "x.test",
    ])
      expect(isLocalSite(`http://${h}/`), h).toBe(true);
    for (const h of ["example.com", "127.evil.com", "10.example.com", "8.8.8.8"])
      expect(isLocalSite(`http://${h}/`), h).toBe(false);
  });

  it("leaves local sites and environments alone until turned on there", async () => {
    await toggleAdblockEverywhere();
    expect(blocksOn("https://news.example.com/")).toBe(true);
    expect(blocksOn("http://localhost:5173/")).toBe(false);
    expect(blocksOn("https://staging.acme.com/x")).toBe(false);
    expect(setAdblock).toHaveBeenLastCalledWith(true, { "staging.acme.com": false });

    at("https://staging.acme.com/x");
    expect(toggleAdblockForSite()).toBe(true);
    await settled();
    expect(blocksOn("https://staging.acme.com/x")).toBe(true);
    expect(setAdblock).toHaveBeenLastCalledWith(true, { "staging.acme.com": true });
    expect(hardReload).toHaveBeenLastCalledWith("t");

    // Off again is what it is by default, so nothing stays behind.
    toggleAdblockForSite();
    await settled();
    expect(useAdblockStore.getState().sites).toEqual({});
  });

  it("goes back to off when the lists can't be fetched", async () => {
    useAdblockStore.setState({ sites: { "a.example.com": true } });
    setAdblock.mockRejectedValueOnce(new Error("offline"));
    await toggleAdblockEverywhere();
    expect(useAdblockStore.getState()).toMatchObject({ all: false, loading: false });
    expect(hardReload).not.toHaveBeenCalled();
  });

  it("is on by default, and stays off where it was turned off without a network", async () => {
    expect(useAdblockStore.getInitialState().all).toBe(true);
    useAdblockStore.setState({ all: true });
    at("https://news.example.com/");
    setAdblock.mockRejectedValueOnce(new Error("offline"));
    toggleAdblockForSite();
    await settled();
    expect(blocksOn("https://news.example.com/")).toBe(false);

    setAdblock.mockRejectedValueOnce(new Error("offline"));
    await toggleAdblockEverywhere();
    expect(useAdblockStore.getState().all).toBe(false);
  });
});
