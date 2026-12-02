import { create } from "zustand";
import { recordEntry } from "@/agent/errorGroups";

import {
  append,
  type ConsoleCounts,
  counted,
  isFailedRequest,
  MAX_CONSOLE_PER_TAB,
  MAX_LOGS_PER_TAB,
} from "@/agent/logs";
import type { ConsoleEntry } from "@/agent/types";

export type { ConsoleEntry };
export { isFailedRequest };

interface ConsoleStore {
  /** Errors and warnings: what the Console panel and badges show. */
  entriesByTab: Record<string, ConsoleEntry[]>;
  /**
   * console.log/info, for an agent's `errors level=…` only. A list of its own,
   * so a chatty page can't push errors out of the cap, and never counted.
   */
  logsByTab: Record<string, ConsoleEntry[]>;
  /** Kept apart from the entries, so the cap never makes the badge undercount. */
  countsByTab: Record<string, ConsoleCounts>;
  add: (entry: Omit<ConsoleEntry, "id" | "ts" | "count">) => void;
  clearTab: (tabId: string) => void;
}

export const useConsoleStore = create<ConsoleStore>()((set) => ({
  entriesByTab: {},
  logsByTab: {},
  countsByTab: {},
  add: (entry) => {
    // The agent's grouped log, which outlives page loads (agent/errorGroups.ts).
    recordEntry(entry);
    set((s) => {
      if (entry.level === "info" || entry.level === "log") {
        const logs = append(s.logsByTab[entry.tabId] ?? [], entry, MAX_LOGS_PER_TAB);
        return { logsByTab: { ...s.logsByTab, [entry.tabId]: logs } };
      }
      const counts = counted(s.countsByTab[entry.tabId], entry);

      const next = append(s.entriesByTab[entry.tabId] ?? [], entry, MAX_CONSOLE_PER_TAB);
      return {
        entriesByTab: { ...s.entriesByTab, [entry.tabId]: next },
        countsByTab: { ...s.countsByTab, [entry.tabId]: counts },
      };
    });
  },
  clearTab: (tabId) =>
    set((s) => {
      if (!s.entriesByTab[tabId] && !s.countsByTab[tabId] && !s.logsByTab[tabId]) return s;
      const { [tabId]: _e, ...entriesByTab } = s.entriesByTab;
      const { [tabId]: _l, ...logsByTab } = s.logsByTab;
      const { [tabId]: _c, ...countsByTab } = s.countsByTab;
      return { entriesByTab, logsByTab, countsByTab };
    }),
}));
