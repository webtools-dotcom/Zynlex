/**
 * What the agent engine needs from wherever it runs. The engine (tools,
 * snapshots, settle, replies) is host-agnostic; a host gives it tabs, the
 * network and console logs, and a way to drive the page over CDP.
 *
 * - DesktopHost (src/lib/desktopHost.ts): the Windows app, over its stores and
 *   Tauri commands, in the tabs the developer has open.
 * - CdpHost (headless/): headless Chromium over CDP, on any OS, in CI.
 *
 * See docs/headless-plan.md.
 */
import type {
  ClipRect,
  ConsoleEntry,
  DownloadItem,
  NetworkLogEntry,
  PortOwner,
  SocketLog,
} from "@/agent/types";
import type { DevicePreset } from "@/agent/devices";

/** The fields of a tab the engine reads. The desktop's Tab is a superset. */
export interface HostTab {
  id: string;
  url: string;
  title: string;
  isLoading: boolean;
  /** The scope the tab's access is decided in (desktop: its workspace). */
  workspaceId: string;
  lastActiveAt: number;
}

/** A request that can change a server (not GET/HEAD/OPTIONS), kept across page loads. */
interface HostWrite {
  /** Increases with every write. */
  n: number;
  tabId: string;
  method: string;
  url: string;
  status: number;
  mocked: boolean;
}

/** A dev server listening on this machine. */
interface HostServer {
  port: number;
  protocol: string;
  title: string | null;
  isAlive: boolean;
}

export interface Host {
  // ── Scope ──
  /** Whether the agent may use this URL, in the given scope (workspace). */
  canUse(url: string, scopeId: string): boolean;
  /** The scope `open` and a new tab use. */
  activeScope(): string;
  /** What the agent may reach, as said in replies ("localhost, 127.0.0.1, …"). */
  readonly scope: string;

  // ── Tabs ──
  /** Every tab, in or out of scope (the engine filters). */
  tabs(): HostTab[];
  tab(id: string): HostTab | undefined;
  activeTabId(): string | null;
  /** Opens a tab on `url` and returns its id. */
  openTab(url: string): string;
  closeTab(id: string): void;
  /** Brings the tab forward (desktop: window, workspace, active tab). */
  bringToFront(tab: HostTab): Promise<void>;
  navigate(id: string, url: string): Promise<void>;
  /** A normal reload (hot reload, cached assets). */
  reload(id: string): Promise<void>;
  /** A reload past the cache, so code that just changed runs. */
  hardReload(id: string): Promise<void>;

  // ── The page ──
  /** `session`: a frame's own CDP session, from Target.attachToTarget (see frames.ts). */
  cdp<T = Record<string, unknown>>(
    id: string,
    method: string,
    params?: object,
    session?: string,
  ): Promise<T>;
  /** "METHOD url" of requests still in flight (WebSocket, EventSource, media and ping excluded). */
  pendingRequests(id: string): Promise<string[]>;
  /** A PNG of the view, the whole page (`full`) or `clip` of it; returns its path. */
  screenshot(id: string, opts?: { full?: boolean; clip?: ClipRect }): Promise<string>;

  // ── Logs ──
  /** Errors and warnings on the current page, oldest first. */
  consoleEntries(id: string): ConsoleEntry[];
  /** console.log/info lines kept while an agent is connected. */
  consoleLogs(id: string): ConsoleEntry[];
  consoleCounts(id: string): { errors: number; warnings: number; failed: number } | undefined;
  /** The current page's requests, oldest first. */
  networkRows(id: string): NetworkLogEntry[];
  /** The row with its body filled in (or bodyEvicted set). */
  withBody(row: NetworkLogEntry): Promise<NetworkLogEntry>;
  sockets(id: string): SocketLog[];
  writes(): HostWrite[];
  downloads(): DownloadItem[];

  // ── Machine ──
  servers(): HostServer[];
  portOwners(ports: number[]): Promise<PortOwner[]>;
  /** Writes `text` to a file the agent can read; returns its path. */
  writeTemp(name: string, text: string): Promise<string>;
  devices(): DevicePreset[];

  // ── Tools that depend on the host ──
  /** The `mock` tool: add/list/remove/clear canned responses and header rules. */
  mock(tab: HostTab, args: Record<string, unknown>): string | Promise<string>;
  /** The `recording` tool, where the host can record a person's steps (the desktop app). */
  recording?(playwright: boolean): Promise<string>;
}
