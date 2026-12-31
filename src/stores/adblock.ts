import { create } from "zustand";
import { persist } from "zustand/middleware";

interface AdblockStore {
  /** Block on every site except local ones and the user's environments. */
  all: boolean;
  /** Per-site answers (host with port) that differ from that. */
  sites: Record<string, boolean>;
  /** Requests blocked on each tab's current page. */
  blockedByTab: Record<string, number>;
  /** The filter lists are being fetched. */
  loading: boolean;
  addBlocked: (tabId: string) => void;
  clearTab: (tabId: string) => void;
}

export const useAdblockStore = create<AdblockStore>()(
  persist(
    (set) => ({
      all: true,
      sites: {},
      blockedByTab: {},
      loading: false,
      addBlocked: (tabId) =>
        set((s) => ({
          blockedByTab: { ...s.blockedByTab, [tabId]: (s.blockedByTab[tabId] ?? 0) + 1 },
        })),
      clearTab: (tabId) =>
        set((s) => {
          if (!(tabId in s.blockedByTab)) return s;
          const { [tabId]: _, ...blockedByTab } = s.blockedByTab;
          return { blockedByTab };
        }),
    }),
    {
      name: "zynlex-adblock",
      version: 2,
      partialize: ({ all, sites }) => ({ all, sites }),
      // v2 turned it on by default. A saved "off" from before was mostly that
      // version's default, not a choice, so it goes on once; sites keep theirs.
      migrate: (saved) => ({ ...(saved as Pick<AdblockStore, "all" | "sites">), all: true }),
    },
  ),
);
