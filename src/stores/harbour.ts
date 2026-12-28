import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { SecretId } from "@/lib/harbour";

interface HarbourStore {
  /** The hidden things found so far on the home page. */
  found: SecretId[];
  /** The day (Date.toDateString) the last one was found: its line shows for the rest of it. */
  foundOn: string | null;
  find: (id: SecretId) => void;
}

export const useHarbourStore = create<HarbourStore>()(
  persist(
    (set) => ({
      found: [],
      foundOn: null,
      find: (id) =>
        set((s) => ({
          found: s.found.includes(id) ? s.found : [...s.found, id],
          foundOn: new Date().toDateString(),
        })),
    }),
    { name: "zynlex-harbour", version: 1 },
  ),
);
