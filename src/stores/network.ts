import { create } from "zustand";
import {
  clearNetworkBodies,
  getNetworkBody,
  setNetworkPaused,
  type WebSocketEvent,
} from "@/services/browser";

import { applySocketEvent } from "@/agent/logs";
import type { NetworkLogEntry, SocketLog } from "@/agent/types";

export type { NetworkLogEntry, SocketLog };

interface NetworkStore {
  entriesByTab: Record<string, NetworkLogEntry[]>;
  socketsByTab: Record<string, SocketLog[]>;
  /**
   * The newest requests that can change something on a server (not GET, HEAD
   * or OPTIONS), across page loads: a page load clears the tab's log, and a
   * script that failed after a navigation still has to say what it sent.
   */
  writes: NetworkWrite[];
  /** While paused, incoming entries are dropped — capture keeps running. */
  paused: boolean;
  /** When true, a page load does not clear the tab's log. */
  preserveLog: boolean;
  addEntry: (entry: NetworkLogEntry) => void;
  addSocketEvent: (e: WebSocketEvent) => void;
  clearTab: (tabId: string) => void;
  clearAll: () => void;
  setPaused: (paused: boolean) => void;
  setPreserveLog: (preserve: boolean) => void;
}

const MAX_ENTRIES_PER_TAB = 500;
const MAX_WRITES = 50;

/** One request in `writes`; `n` is the number in its entry's `net-N` id. */
interface NetworkWrite {
  n: number;
  tabId: string;
  method: string;
  url: string;
  status: number;
  mocked: boolean;
}

const READS = new Set(["GET", "HEAD", "OPTIONS"]);
/**
 * The entry with its response body filled in, for the places that read one: the
 * detail pane, copy as cURL/fetch, "Mock this", and the agent's `network id`.
 *
 * The bodies live in Rust, which keeps the newest 50 per tab (net.rs). A body it
 * no longer has comes back marked evicted. The store does not try to predict
 * that: it used to mark every entry older than the newest 50 *requests*, so a
 * page that keeps sending images and analytics pings (which have no body)
 * pushed real bodies out of reach long before Rust had dropped them.
 */
export async function withBody(
  entry: NetworkLogEntry,
  fetchBody: typeof getNetworkBody = getNetworkBody,
): Promise<NetworkLogEntry> {
  if (!entry.bodyId || entry.bodyEvicted || entry.body) return entry;
  const body = await fetchBody(entry.tabId, entry.bodyId).catch(() => null);
  return body === null ? { ...entry, bodyEvicted: true } : { ...entry, body };
}

export const useNetworkStore = create<NetworkStore>()((set) => ({
  entriesByTab: {},
  socketsByTab: {},
  writes: [],
  paused: false,
  preserveLog: false,
  setPaused: (paused) => {
    // Rust stops keeping bodies too, so the ones on screen stay readable.
    setNetworkPaused(paused).catch(() => {});
    set({ paused });
  },
  setPreserveLog: (preserveLog) => set({ preserveLog }),
  addEntry: (entry) =>
    set((s) => {
      if (s.paused) return s;
      const tab = s.entriesByTab[entry.tabId] ?? [];
      const next = [...tab, entry].slice(-MAX_ENTRIES_PER_TAB);
      const write: NetworkWrite = {
        n: Number(entry.id.slice(4)) || 0,
        tabId: entry.tabId,
        method: entry.method,
        url: entry.url,
        status: entry.statusCode,
        mocked: !!entry.mocked,
      };
      return {
        entriesByTab: {
          ...s.entriesByTab,
          [entry.tabId]: next,
        },
        ...(READS.has(entry.method.toUpperCase())
          ? {}
          : { writes: [...s.writes, write].slice(-MAX_WRITES) }),
      };
    }),
  addSocketEvent: (e) =>
    set((s) =>
      s.paused
        ? s
        : {
            socketsByTab: {
              ...s.socketsByTab,
              [e.tabId]: applySocketEvent(s.socketsByTab[e.tabId] ?? [], e, Date.now()),
            },
          },
    ),
  clearTab: (tabId) => {
    clearNetworkBodies(tabId).catch(() => {});
    set((s) => {
      const next = { ...s.entriesByTab };
      delete next[tabId];
      const sockets = { ...s.socketsByTab };
      delete sockets[tabId];
      return { entriesByTab: next, socketsByTab: sockets };
    });
  },
  clearAll: () => {
    clearNetworkBodies().catch(() => {});
    set({ entriesByTab: {}, socketsByTab: {} });
  },
}));

export function formatDuration(ms: number): string {
  if (ms <= 0) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

const RESOURCE_TYPE_LABELS: Record<string, string> = {
  document: "Doc",
  stylesheet: "CSS",
  image: "Img",
  media: "Media",
  font: "Font",
  script: "JS",
  xhr: "XHR",
  fetch: "Fetch",
  websocket: "WS",
  manifest: "Manifest",
  ping: "Ping",
  other: "Other",
};

export function resourceTypeLabel(rt: string): string {
  return RESOURCE_TYPE_LABELS[rt] ?? rt;
}
