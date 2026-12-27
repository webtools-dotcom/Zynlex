/**
 * The engine's host for headless Chromium (src/agent/host.ts). Each tab is a
 * page target with its own flattened CDP session; network, console, sockets
 * and dialogs are read from that session's events and kept the way the app
 * keeps them (src/agent/logs.ts), so replies match the desktop's.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEVICE_PRESETS } from "@/agent/devices";
import { noteDialog } from "@/agent/engine";
import { notePageLoad, recordEntry } from "@/agent/errorGroups";
import type { Host, HostTab } from "@/agent/host";
import {
  append,
  applySocketEvent,
  type ConsoleCounts,
  counted,
  MAX_CONSOLE_PER_TAB,
  MAX_LOGS_PER_TAB,
} from "@/agent/logs";
import { findMock, headersFor } from "@/agent/match";
import { mockTool, type RuleBook } from "@/agent/mockTool";
import { notePopup } from "@/agent/popups";
import type {
  ConsoleEntry,
  DownloadItem,
  HeaderRule,
  MockRule,
  NetworkLogEntry,
  SocketLog,
} from "@/agent/types";
import { isLoopbackUrl } from "@/lib/url";
import type { CdpEvent, Connection } from "./browser";
import { consoleEntry, resourceType, wsEvent } from "./events";

type Json = Record<string, unknown>;

/** Requests settle ignores: long-lived by design. */
const NOT_PENDING = new Set(["websocket", "eventsource", "media", "ping"]);
/** A request pending longer than this is more likely aborted than slow. */
const STALE_MS = 8000;
const MAX_ROWS_PER_TAB = 500;
const MAX_WRITES = 200;
const READS = new Set(["GET", "HEAD", "OPTIONS"]);
const ALL_DEVICES = Object.values(DEVICE_PRESETS).flat();
const SCOPE_ID = "headless";

interface Pending {
  method: string;
  url: string;
  type: string;
  referrer: string;
  start: number;
  status?: number;
  reason?: string;
  headers?: [string, string][];
  requestHeaders: [string, string][];
  requestBody: string;
  length?: number;
  mocked?: boolean;
  frameId?: string;
}

interface TabState {
  tab: HostTab;
  targetId?: string;
  sessionId?: string;
  /** Resolves once the target is attached and its domains are on. */
  ready: Promise<void>;
  mainFrame?: string;
  /** Bumped when the main frame starts loading, so a stale `loaded` can't clear a newer load. */
  loads: number;
  console: ConsoleEntry[];
  logs: ConsoleEntry[];
  counts?: ConsoleCounts;
  rows: NetworkLogEntry[];
  requestIds: Map<string, string>;
  pending: Map<string, Pending>;
  /** Mocked requests whose Fetch event came before their Network one. */
  mockedEarly: Set<string>;
  sockets: SocketLog[];
}

export interface CdpHostOptions {
  /** If given, the only origins (scheme://host:port) the agent may open besides loopback. Default: any site. */
  allow?: string[];
  /** Where screenshots and spilled output go. */
  outDir: string;
  /** Save downloads in `outDir` and report them. Not on a browser someone else started: that would move its downloads. */
  downloads?: boolean;
}

export class CdpHost implements Host {
  readonly scope: string;
  private tabsById = new Map<string, TabState>();
  private bySession = new Map<string, TabState>();
  private byTarget = new Map<string, TabState>();
  private active: string | null = null;
  private writeLog: {
    n: number;
    tabId: string;
    method: string;
    url: string;
    status: number;
    mocked: boolean;
  }[] = [];
  private netN = 0;
  private mocks: MockRule[] = [];
  private headerRules: HeaderRule[] = [];
  private allow: Set<string>;
  private downloadItems: DownloadItem[] = [];

  constructor(
    private conn: Connection,
    private opts: CdpHostOptions,
  ) {
    this.allow = new Set((opts.allow ?? []).map((o) => new URL(o).origin));
    this.scope = this.allow.size
      ? `localhost, 127.0.0.1, *.localhost, ${[...this.allow].join(", ")}`
      : "any site";
    mkdirSync(opts.outDir, { recursive: true });
    conn.onEvent((e) => this.onEvent(e));
    void conn.send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
    if (opts.downloads) {
      void conn
        .send("Browser.setDownloadBehavior", {
          behavior: "allow",
          downloadPath: opts.outDir,
          eventsEnabled: true,
        })
        .catch(() => {});
    }
  }

  // ── Scope ──
  canUse(url: string): boolean {
    // Like Playwright: any site, unless --allow narrowed it.
    if (!this.allow.size || isLoopbackUrl(url)) return true;
    try {
      return this.allow.has(new URL(url).origin);
    } catch {
      return false;
    }
  }
  activeScope(): string {
    return SCOPE_ID;
  }

  // ── Tabs ──
  tabs(): HostTab[] {
    return [...this.tabsById.values()].map((s) => s.tab);
  }
  tab(id: string): HostTab | undefined {
    return this.tabsById.get(id)?.tab;
  }
  activeTabId(): string | null {
    return this.active;
  }

  openTab(url: string): string {
    const state = this.newState(url);
    state.ready = (async () => {
      const { targetId } = await this.conn.send<{ targetId: string }>("Target.createTarget", {
        url: "about:blank",
      });
      await this.adopt(state, targetId);
      await this.trustLocal(state, url);
      await this.cdpNow(state, "Page.navigate", { url });
    })();
    state.ready.catch(() => {});
    this.active = state.tab.id;
    return state.tab.id;
  }

  closeTab(id: string): void {
    const s = this.tabsById.get(id);
    if (!s) return;
    this.forget(s);
    if (s.targetId)
      void this.conn.send("Target.closeTarget", { targetId: s.targetId }).catch(() => {});
  }

  async bringToFront(tab: HostTab): Promise<void> {
    this.active = tab.id;
    const s = this.tabsById.get(tab.id);
    if (s) await this.cdp(tab.id, "Page.bringToFront").catch(() => {});
  }
  async navigate(id: string, url: string): Promise<void> {
    this.mark(id, true);
    const s = this.tabsById.get(id);
    await s?.ready;
    if (s) await this.trustLocal(s, url);
    await this.cdp(id, "Page.navigate", { url });
  }
  async reload(id: string): Promise<void> {
    this.mark(id, true);
    await this.cdp(id, "Page.reload");
  }
  async hardReload(id: string): Promise<void> {
    this.mark(id, true);
    await this.cdp(id, "Page.reload", { ignoreCache: true });
  }

  // ── The page ──
  async cdp<T = Record<string, unknown>>(
    id: string,
    method: string,
    params: object = {},
    session?: string,
  ): Promise<T> {
    const s = this.tabsById.get(id);
    if (!s) throw new Error(`No tab ${id}.`);
    await s.ready;
    // Frames are attached to from the browser's own session, as tabs are.
    if (method === "Target.attachToTarget") return this.conn.send<T>(method, params);
    if (session) return this.conn.send<T>(method, params, session);
    return this.cdpNow<T>(s, method, params);
  }

  async pendingRequests(id: string): Promise<string[]> {
    const s = this.tabsById.get(id);
    if (!s) return [];
    const now = Date.now();
    return [...s.pending.values()]
      .filter((r) => !NOT_PENDING.has(r.type) && now - r.start < STALE_MS)
      .map((r) => `${r.method} ${r.url}`);
  }

  async screenshot(
    id: string,
    opts: { full?: boolean; clip?: { x: number; y: number; width: number; height: number } } = {},
  ): Promise<string> {
    const r = await this.cdp<{ data: string }>(id, "Page.captureScreenshot", {
      format: "png",
      ...(opts.full ? { captureBeyondViewport: true } : {}),
      ...(opts.clip ? { clip: { ...opts.clip, scale: 1 }, captureBeyondViewport: true } : {}),
    });
    const path = join(this.opts.outDir, `zynlex-shot-${id.slice(0, 8)}-${Date.now()}.png`);
    writeFileSync(path, Buffer.from(r.data, "base64"));
    return path;
  }

  // ── Logs ──
  consoleEntries(id: string): ConsoleEntry[] {
    return this.tabsById.get(id)?.console ?? [];
  }
  consoleLogs(id: string): ConsoleEntry[] {
    return this.tabsById.get(id)?.logs ?? [];
  }
  consoleCounts(id: string): ConsoleCounts | undefined {
    return this.tabsById.get(id)?.counts;
  }
  networkRows(id: string): NetworkLogEntry[] {
    return this.tabsById.get(id)?.rows ?? [];
  }
  async withBody(row: NetworkLogEntry): Promise<NetworkLogEntry> {
    if (row.body || row.bodyEvicted) return row;
    const s = this.tabsById.get(row.tabId);
    const requestId = s?.requestIds.get(row.id);
    if (!s || !requestId) return { ...row, bodyEvicted: true };
    try {
      const b = await this.cdpNow<{ body: string; base64Encoded: boolean }>(
        s,
        "Network.getResponseBody",
        { requestId },
      );
      return {
        ...row,
        body: b.base64Encoded ? Buffer.from(b.body, "base64").toString("utf8") : b.body,
      };
    } catch {
      return { ...row, bodyEvicted: true };
    }
  }
  sockets(id: string): SocketLog[] {
    return this.tabsById.get(id)?.sockets ?? [];
  }
  writes() {
    return this.writeLog;
  }
  downloads() {
    return this.downloadItems;
  }

  // ── Machine ──
  servers() {
    return [];
  }
  async portOwners() {
    return [];
  }
  async writeTemp(name: string, text: string): Promise<string> {
    const safe = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
    const path = join(this.opts.outDir, `zynlex-${safe}.txt`);
    writeFileSync(path, text, "utf8");
    return path;
  }
  devices() {
    return ALL_DEVICES;
  }

  // ── Mocks ──
  private book: RuleBook = {
    scopeName: () => "this browser",
    mocks: () => this.mocks,
    headers: () => this.headerRules,
    addMock: (_s, rule, first) => {
      this.mocks = first ? [rule, ...this.mocks] : [...this.mocks, rule];
      this.syncFetch();
    },
    addHeader: (_s, rule) => {
      this.headerRules = [...this.headerRules, rule];
      this.syncFetch();
    },
    removeMock: (_s, id) => {
      this.mocks = this.mocks.filter((r) => r.id !== id);
      this.syncFetch();
    },
    removeHeader: (_s, id) => {
      this.headerRules = this.headerRules.filter((r) => r.id !== id);
      this.syncFetch();
    },
  };

  mock(_tab: HostTab, args: Record<string, unknown>): string {
    return mockTool(this.book, SCOPE_ID, args);
  }

  /** Every tab intercepts requests while any rule exists, and none does otherwise. */
  private syncFetch(): void {
    for (const s of this.tabsById.values()) void this.applyFetch(s);
  }
  private async applyFetch(s: TabState): Promise<void> {
    await s.ready.catch(() => {});
    await this.applyFetchNow(s);
  }
  /** For a tab being attached (its `ready` is still pending). */
  private async applyFetchNow(s: TabState): Promise<void> {
    if (!s.sessionId) return;
    const on = this.mocks.some((r) => r.enabled) || this.headerRules.some((r) => r.enabled);
    await this.cdpNow(
      s,
      on ? "Fetch.enable" : "Fetch.disable",
      on ? { patterns: [{ urlPattern: "*", requestStage: "Request" }] } : {},
    ).catch(() => {});
  }

  private async onRequestPaused(s: TabState, p: Json): Promise<void> {
    const req = (p.request ?? {}) as Json;
    const url = String(req.url ?? "");
    const method = String(req.method ?? "GET");
    const requestId = String(p.requestId);
    const rule = findMock(this.mocks, method, url);
    try {
      if (rule) {
        const networkId = String(p.networkId ?? "");
        const pend = s.pending.get(networkId);
        if (pend) pend.mocked = true;
        else if (networkId) s.mockedEarly.add(networkId);
        if (rule.delayMs > 0) await new Promise((r) => setTimeout(r, rule.delayMs));
        await this.cdpNow(s, "Fetch.fulfillRequest", {
          requestId,
          responseCode: rule.status,
          responseHeaders: [
            { name: "Content-Type", value: rule.contentType || "application/json" },
            { name: "Access-Control-Allow-Origin", value: "*" },
          ],
          body: Buffer.from(rule.body, "utf8").toString("base64"),
        });
        return;
      }
      const extra = headersFor(this.headerRules, url);
      if (extra.length) {
        const merged = { ...((req.headers as Record<string, string>) ?? {}) };
        for (const [k, v] of extra) merged[k] = v;
        await this.cdpNow(s, "Fetch.continueRequest", {
          requestId,
          headers: Object.entries(merged).map(([name, value]) => ({ name, value })),
        });
        return;
      }
      await this.cdpNow(s, "Fetch.continueRequest", { requestId });
    } catch {
      // The request went away (page navigated): nothing to answer.
    }
  }

  // ── Internals ──
  /** A dev server's self-signed certificate is fine on this machine, and only there. */
  private async trustLocal(s: TabState, url: string): Promise<void> {
    await this.cdpNow(s, "Security.setIgnoreCertificateErrors", {
      ignore: isLoopbackUrl(url),
    }).catch(() => {});
  }

  /** The tab's page crashed (out of memory, usually): it answers nothing any more, so it goes. */
  private crashed(s: TabState): void {
    this.closeTab(s.tab.id);
    if (s.sessionId) {
      this.conn.drop(
        s.sessionId,
        `The page crashed (${s.tab.url}), and its tab is closed. Open it again.`,
      );
    }
  }

  private onDownload(method: string, p: Json): void {
    const id = String(p.guid);
    if (method === "Browser.downloadWillBegin") {
      const owner = [...this.tabsById.values()].find((s) => s.mainFrame === p.frameId);
      const filename = String(p.suggestedFilename);
      this.downloadItems = [
        {
          id,
          url: String(p.url),
          filename,
          path: join(this.opts.outDir, filename),
          status: "active" as const,
          startedAt: Date.now(),
          tabId: owner?.tab.id ?? this.active ?? undefined,
        },
        ...this.downloadItems,
      ].slice(0, 50);
      return;
    }
    if (p.state === "inProgress") return;
    this.downloadItems = this.downloadItems.map((d) =>
      d.id === id
        ? {
            ...d,
            status: p.state === "completed" ? ("done" as const) : ("failed" as const),
            // The name it really got: a second file.csv is "file (1).csv".
            path: typeof p.filePath === "string" ? p.filePath : d.path,
          }
        : d,
    );
  }

  private newState(url: string): TabState {
    const id = randomUUID().replace(/-/g, "");
    const state: TabState = {
      tab: { id, url, title: "", isLoading: true, workspaceId: SCOPE_ID, lastActiveAt: Date.now() },
      ready: Promise.resolve(),
      loads: 0,
      console: [],
      logs: [],
      rows: [],
      requestIds: new Map(),
      pending: new Map(),
      mockedEarly: new Set(),
      sockets: [],
    };
    this.tabsById.set(id, state);
    return state;
  }

  private async adopt(state: TabState, targetId: string): Promise<void> {
    state.targetId = targetId;
    this.byTarget.set(targetId, state);
    const { sessionId } = await this.conn.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    state.sessionId = sessionId;
    this.bySession.set(sessionId, state);
    await Promise.all(
      ["Inspector.enable", "Page.enable", "Runtime.enable", "Log.enable", "DOM.enable"].map((m) =>
        this.cdpNow(state, m),
      ),
    );
    await this.cdpNow(state, "Network.enable", {
      maxTotalBufferSize: 10_000_000,
      maxResourceBufferSize: 5_000_000,
    });
    const { frameTree } = await this.cdpNow<{ frameTree: { frame: { id: string } } }>(
      state,
      "Page.getFrameTree",
    );
    state.mainFrame = frameTree.frame.id;
    await this.applyFetchNow(state);
  }

  private cdpNow<T = Record<string, unknown>>(
    s: TabState,
    method: string,
    params: object = {},
  ): Promise<T> {
    if (!s.sessionId) return Promise.reject(new Error("The tab isn't attached."));
    return this.conn.send<T>(method, params, s.sessionId);
  }

  private mark(id: string, loading: boolean): void {
    const s = this.tabsById.get(id);
    if (s) s.tab = { ...s.tab, isLoading: loading };
  }

  private async loaded(s: TabState): Promise<void> {
    const load = s.loads;
    try {
      const r = await this.cdpNow<{ result: { value?: unknown } }>(s, "Runtime.evaluate", {
        expression: "document.title",
        returnByValue: true,
      });
      if (typeof r.result.value === "string") s.tab = { ...s.tab, title: r.result.value };
    } catch {
      // Navigated again meanwhile; the next stop reads it.
    }
    if (s.loads === load) this.mark(s.tab.id, false);
  }

  private forget(s: TabState): void {
    this.tabsById.delete(s.tab.id);
    if (s.sessionId) this.bySession.delete(s.sessionId);
    if (s.targetId) this.byTarget.delete(s.targetId);
    if (this.active === s.tab.id) this.active = [...this.tabsById.keys()].pop() ?? null;
  }

  /** A new page document started in the tab: its logs start over, as in the app. */
  private pageLoad(s: TabState): void {
    s.rows = [];
    s.requestIds.clear();
    s.console = [];
    s.logs = [];
    s.counts = undefined;
    s.sockets = [];
    notePageLoad(s.tab.id);
  }

  private addConsole(s: TabState, e: Omit<ConsoleEntry, "id" | "ts" | "count" | "tabId">): void {
    const entry = { ...e, tabId: s.tab.id };
    recordEntry(entry);
    if (entry.level === "info" || entry.level === "log") {
      s.logs = append(s.logs, entry, MAX_LOGS_PER_TAB);
      return;
    }
    s.counts = counted(s.counts, entry);
    s.console = append(s.console, entry, MAX_CONSOLE_PER_TAB);
  }

  private finish(s: TabState, requestId: string, failed: boolean): void {
    const r = s.pending.get(requestId);
    if (!r) return;
    s.pending.delete(requestId);
    // A request with no response (refused, aborted) isn't a row; Chromium logs it as a failed request.
    if (failed && r.status == null) return;
    const id = `net-${++this.netN}`;
    s.requestIds.set(id, requestId);
    s.rows = [
      ...s.rows,
      {
        id,
        tabId: s.tab.id,
        method: r.method,
        url: r.url,
        statusCode: r.status ?? 0,
        reasonPhrase: r.reason ?? "",
        resourceType: r.type,
        durationMs: Date.now() - r.start,
        contentLength: r.length ?? 0,
        referrer: r.referrer,
        headers: r.headers ?? [],
        requestHeaders: r.requestHeaders,
        requestBody: r.requestBody,
        body: "",
        bodyTruncated: false,
        bodyEvicted: false,
        mocked: r.mocked,
      },
    ].slice(-MAX_ROWS_PER_TAB);
    if (!READS.has(r.method)) {
      this.writeLog = [
        ...this.writeLog,
        {
          n: this.netN,
          tabId: s.tab.id,
          method: r.method,
          url: r.url,
          status: r.status ?? 0,
          mocked: !!r.mocked,
        },
      ].slice(-MAX_WRITES);
    }
  }

  private onEvent(e: CdpEvent): void {
    const { method, params: p } = e;
    if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      this.onTarget(p.targetInfo as Json, method === "Target.targetCreated");
      return;
    }
    if (method === "Target.targetDestroyed") {
      const s = this.byTarget.get(String(p.targetId));
      if (s) this.forget(s);
      return;
    }
    if (method === "Target.detachedFromTarget") {
      // A frame went away: what was asked of it gets no reply.
      const id = String(p.sessionId);
      if (!this.bySession.has(id)) this.conn.drop(id, "No node: that frame is gone.");
      return;
    }
    if (method === "Browser.downloadWillBegin" || method === "Browser.downloadProgress") {
      this.onDownload(method, p);
      return;
    }
    const s = e.sessionId ? this.bySession.get(e.sessionId) : undefined;
    if (!s) return;
    if (method === "Inspector.targetCrashed") {
      this.crashed(s);
      return;
    }
    const entry = consoleEntry(method, p);
    if (entry) {
      this.addConsole(s, entry);
      return;
    }
    const ws = wsEvent(method, p);
    if (ws) {
      s.sockets = applySocketEvent(s.sockets, { ...ws, tabId: s.tab.id }, Date.now());
      return;
    }
    switch (method) {
      case "Page.frameStartedLoading":
        if (p.frameId === s.mainFrame) {
          s.loads++;
          this.mark(s.tab.id, true);
        }
        break;
      case "Page.frameStoppedLoading":
        // The title first, then "loaded": settle waits on the flag, so replies carry the page's title.
        if (p.frameId === s.mainFrame) void this.loaded(s);
        break;
      case "Page.frameNavigated": {
        const f = p.frame as Json;
        if (!f.parentId) s.tab = { ...s.tab, url: String(f.url) + String(f.urlFragment ?? "") };
        break;
      }
      case "Page.frameDetached":
        // An iframe of another site moves to a process of its own, and its
        // requests finish there, out of this session's sight (a removed one's
        // never do): waiting for them held every page with one for 8 s.
        for (const [id, r] of s.pending) if (r.frameId === p.frameId) s.pending.delete(id);
        break;
      case "Page.navigatedWithinDocument":
        if (p.frameId === s.mainFrame) s.tab = { ...s.tab, url: String(p.url) };
        break;
      case "Page.javascriptDialogOpening":
        noteDialog(s.tab.id, true, String(p.type), String(p.message ?? ""));
        break;
      case "Page.javascriptDialogClosed":
        noteDialog(s.tab.id, false);
        break;
      case "Network.requestWillBeSent": {
        const req = p.request as Json;
        const type = resourceType(p.type);
        // The main document of a new page: its logs start over.
        if (type === "document" && p.frameId === s.mainFrame && p.loaderId === p.requestId)
          this.pageLoad(s);
        // A redirect ends the previous hop under the same id.
        if (p.redirectResponse) {
          const prev = s.pending.get(String(p.requestId));
          const rr = p.redirectResponse as Json;
          if (prev) {
            prev.status = Number(rr.status);
            prev.headers = Object.entries((rr.headers as Record<string, string>) ?? {});
            this.finish(s, String(p.requestId), false);
          }
        }
        if (String(req.url).startsWith("data:")) break;
        s.pending.set(String(p.requestId), {
          method: String(req.method),
          url: String(req.url),
          type,
          referrer: String((req.headers as Json)?.Referer ?? ""),
          requestHeaders: Object.entries((req.headers as Record<string, string>) ?? {}),
          requestBody: String(req.postData ?? "").slice(0, 16384),
          start: Date.now(),
          frameId: String(p.frameId ?? ""),
          mocked: s.mockedEarly.delete(String(p.requestId)),
        });
        break;
      }
      case "Network.responseReceived": {
        const r = s.pending.get(String(p.requestId));
        const res = p.response as Json;
        if (!r) break;
        r.status = Number(res.status);
        r.reason = String(res.statusText ?? "");
        r.headers = Object.entries((res.headers as Record<string, string>) ?? {});
        break;
      }
      case "Network.loadingFinished": {
        const r = s.pending.get(String(p.requestId));
        if (r) r.length = Number(p.encodedDataLength) || 0;
        this.finish(s, String(p.requestId), false);
        break;
      }
      case "Network.loadingFailed":
        this.finish(s, String(p.requestId), true);
        break;
      case "Fetch.requestPaused":
        void this.onRequestPaused(s, p);
        break;
    }
  }

  private onTarget(info: Json, created: boolean): void {
    if (info.type !== "page") return;
    const targetId = String(info.targetId);
    const known = this.byTarget.get(targetId);
    if (known) {
      known.tab = {
        ...known.tab,
        title: String(info.title ?? ""),
        url: String(info.url ?? known.tab.url),
      };
      return;
    }
    // A page the agent's tab opened (target=_blank, window.open): a tab of its own.
    const opener = info.openerId ? this.byTarget.get(String(info.openerId)) : undefined;
    if (!created || !opener) return;
    const url = String(info.url ?? "");
    const state = this.newState(url);
    state.ready = this.adopt(state, targetId);
    state.ready.catch(() => {});
    this.active = state.tab.id;
    notePopup(opener.tab.id, state.tab.id, url);
  }
}
