/** Typed IPC wrappers over the Rust `browser_*` commands. Per-tab commands
 * target a specific child webview via tabId — see docs/architecture.md. */
import type { SystemMemory } from "@/lib/memoryPolicy";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { MockRule } from "@/stores/mocks";

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScannedPort {
  port: number;
  alive: boolean;
  protocol: string;
  title: string | null;
  status: number | null;
}

interface TabInfo {
  tabId: string;
  title: string;
  url: string;
  favicon: string | null;
}

export interface FindResult {
  activeMatch: number;
  totalMatches: number;
}

// ─── Per-tab commands ────────────────────────────────────────────────

export async function createTab(tabId: string, url: string, bounds: BrowserBounds): Promise<void> {
  await invoke<void>("browser_create_tab", {
    tabId,
    url,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  });
}

export async function closeTabWebview(tabId: string): Promise<void> {
  await invoke<void>("browser_close_tab", { tabId });
}

export async function navigateTab(tabId: string, url: string): Promise<void> {
  await invoke<void>("browser_navigate_tab", { tabId, url });
}

// ─── Bounds ──────────────────────────────────────────────────────────

export async function setWebviewBounds(tabId: string, bounds: BrowserBounds): Promise<void> {
  await invoke<void>("browser_set_bounds", {
    tabId,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  });
}

// ─── Navigation (per-tab) ────────────────────────────────────────────

export async function webviewGoBack(tabId: string): Promise<void> {
  await invoke<void>("browser_go_back", { tabId });
}

export async function webviewGoForward(tabId: string): Promise<void> {
  await invoke<void>("browser_go_forward", { tabId });
}

export async function webviewReload(tabId: string): Promise<void> {
  await invoke<void>("browser_reload", { tabId });
}

export async function stopLoading(tabId: string): Promise<void> {
  await invoke<void>("browser_stop_loading", { tabId });
}

/** Cache-bypassing reload — Ctrl+Shift+R. */
export async function hardReload(tabId: string): Promise<void> {
  await invoke<void>("browser_hard_reload", { tabId });
}

/** Clears the origin's cookies and storage, then reloads the tab. */
export async function clearSiteData(tabId: string, origin: string): Promise<void> {
  await invoke<void>("browser_clear_site_data", { tabId, origin });
}

/** PNG of the tab saved to Downloads: the visible area ("bug", "visible") or the whole page ("full"). "agent" is the visible area saved to %TEMP%\zynlex-agent. Resolves to its path. */
export async function captureScreenshot(
  tabId: string,
  kind: "bug" | "visible" | "full" | "agent" | "agent-full",
  clip?: ClipRect,
): Promise<string> {
  return invoke<string>("browser_capture_screenshot", { tabId, kind, clip: clip ?? null });
}

/** Puts a PNG file on the clipboard as a picture. */
export async function copyImage(path: string): Promise<void> {
  await invoke<void>("clipboard_write_image", { path });
}

import type { ClipRect } from "@/agent/types";
export type { ClipRect };

/** Works when the app's document isn't focused, unlike navigator.clipboard. */
export async function copyText(text: string): Promise<void> {
  await invoke<void>("clipboard_write_text", { text });
}

/** Runs `script` in the tab, through ExecuteScript (never page-initiated IPC). */
export async function runScript(tabId: string, script: string): Promise<void> {
  await invoke<void>("browser_run_script", { tabId, script });
}

/** CDP Network.emulateNetworkConditions for one tab. */
export async function setNetworkConditions(
  tabId: string,
  conditions: {
    offline: boolean;
    latency: number;
    downloadThroughput: number;
    uploadThroughput: number;
  },
): Promise<void> {
  await invoke<void>("browser_set_network_conditions", { tabId, conditions });
}

export async function openDevtools(tabId: string): Promise<void> {
  await invoke<void>("browser_open_devtools", { tabId });
}

/** The chords Rust takes away from a focused page and forwards to the app. */
export async function setShortcuts(chords: string[]): Promise<void> {
  await invoke<void>("browser_set_shortcuts", { chords });
}

export async function setTabZoom(tabId: string, factor: number): Promise<void> {
  await invoke<void>("browser_set_zoom", { tabId, factor });
}

// ─── Theme ───────────────────────────────────────────────────────────

/** `"system"` maps to WebView2's Auto scheme, which follows the OS. It must not be
 *  resolved to light/dark on this side: the scheme is set on the shared WebView2
 *  profile, so forcing a value also pins `prefers-color-scheme` in this window and
 *  the OS reading we would resolve from becomes our own last answer. */
export async function setWebviewTheme(theme: "light" | "dark" | "system"): Promise<void> {
  await invoke<void>("browser_set_theme", { theme });
}

// ─── Hide/Show (for overlays) ────────────────────────────────────────

export async function hideTabWebview(tabId: string): Promise<void> {
  await invoke<void>("browser_hide_tab", { tabId });
}

export async function showTabWebview(tabId: string, bounds: BrowserBounds): Promise<void> {
  await invoke<void>("browser_show_tab", {
    tabId,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  });
}

// ─── Find (per-tab) ──────────────────────────────────────────────────

export async function webviewFind(
  tabId: string,
  query: string,
  matchCase: boolean,
  wholeWord: boolean,
): Promise<FindResult> {
  return await invoke<FindResult>("browser_find", { tabId, query, matchCase, wholeWord });
}

export async function webviewFindNext(tabId: string, forward: boolean = true): Promise<FindResult> {
  return await invoke<FindResult>("browser_find_next", { tabId, forward });
}

export async function webviewStopFind(tabId: string): Promise<void> {
  await invoke<void>("browser_stop_find", { tabId });
}

// ─── API Tester (real HTTP client, bypasses the app's own CSP/CORS) ──

interface ApiFetchRequest {
  method: string;
  url: string;
  /** A list, not a map, so a header can be sent more than once. */
  headers: [string, string][];
  body?: string;
}

interface ApiFetchResponse {
  status: number;
  statusText: string;
  /** A list, not a map — repeated headers (notably `Set-Cookie`) are the point. */
  headers: [string, string][];
  /** Empty when `binary` is true. */
  body: string;
  /** Response was not valid UTF-8; `byteLength` still reports its size. */
  binary: boolean;
  /** Body hit the 10 MB cap and this is the leading slice. */
  truncated: boolean;
  byteLength: number;
  durationMs: number;
}

export async function apiFetch(req: ApiFetchRequest): Promise<ApiFetchResponse> {
  return await invoke<ApiFetchResponse>("api_fetch", { req });
}

// ─── Ports (non-tab) ─────────────────────────────────────────────────

export async function scanPorts(ports: number[]): Promise<ScannedPort[]> {
  return await invoke<ScannedPort[]>("scan_ports", { ports });
}

import type { PortOwner } from "@/agent/types";
export type { PortOwner };

/** Who listens on each port; ports with no listener are left out. */
export function portOwners(ports: number[]): Promise<PortOwner[]> {
  return invoke<PortOwner[]>("port_owners", { ports });
}

// ─── Events ──────────────────────────────────────────────────────────

export function onUrlChanged(callback: (tabId: string, url: string) => void): Promise<UnlistenFn> {
  return listen<{ tabId: string; url: string }>("browser://url-changed", (e) =>
    callback(e.payload.tabId, e.payload.url),
  );
}

export function onLoadingChanged(
  callback: (tabId: string, loading: boolean) => void,
): Promise<UnlistenFn> {
  return listen<{ tabId: string; loading: boolean }>("browser://loading", (e) =>
    callback(e.payload.tabId, e.payload.loading),
  );
}

export function onTabInfoChanged(
  callback: (tabId: string, info: TabInfo) => void,
): Promise<UnlistenFn> {
  return listen<TabInfo>("browser://tab-info", (e) => callback(e.payload.tabId, e.payload));
}

export function onHistoryState(
  callback: (tabId: string, canGoBack: boolean, canGoForward: boolean) => void,
): Promise<UnlistenFn> {
  return listen<{ tabId: string; canGoBack: boolean; canGoForward: boolean }>(
    "browser://history-state",
    (e) => callback(e.payload.tabId, e.payload.canGoBack, e.payload.canGoForward),
  );
}

export function onHoveredUrlChanged(
  callback: (tabId: string, url: string | null) => void,
): Promise<UnlistenFn> {
  return listen<{ tabId: string; url: string | null }>("zynlex://hovered-url", (e) =>
    callback(e.payload.tabId, e.payload.url),
  );
}

/** A page asked for a new window (`target=_blank`, `window.open`); `openerTabId` is the tab it came from. */
export function onNewTabRequested(
  callback: (url: string, openerTabId: string | null, ownWindow: boolean) => void,
): Promise<UnlistenFn> {
  return listen<{ url: string; tabId?: string; ownWindow?: boolean }>(
    "browser://open-new-tab",
    (e) => callback(e.payload.url, e.payload.tabId ?? null, !!e.payload.ownWindow),
  );
}

// ─── Downloads ──────────────────────────────────────────────────────

interface DownloadStarted {
  tabId: string;
  url: string;
  destination: string;
}

interface DownloadFinished {
  url: string;
  path: string | null;
  success: boolean;
}

export function onDownloadStarted(
  callback: (payload: DownloadStarted) => void,
): Promise<UnlistenFn> {
  return listen<DownloadStarted>("zynlex://download-started", (e) => callback(e.payload));
}

export function onDownloadFinished(
  callback: (payload: DownloadFinished) => void,
): Promise<UnlistenFn> {
  return listen<DownloadFinished>("zynlex://download-finished", (e) => callback(e.payload));
}

/** reveal=false opens the file, reveal=true shows it in the OS file manager. */
export async function openDownload(path: string, reveal: boolean): Promise<void> {
  await invoke<void>("open_download", { path, reveal });
}

// ─── User Agent ─────────────────────────────────────────────────────

export async function setUserAgent(userAgent: string): Promise<void> {
  await invoke<void>("browser_set_user_agent", { userAgent });
  window.dispatchEvent(new CustomEvent("zynlex:ua-changed"));
}

// ─── Memory Target ────────────────────────────────────────────────

export async function setMemoryTarget(tabId: string, low: boolean): Promise<void> {
  await invoke<void>("browser_set_memory_target", { tabId, low });
}

/** Chromium switches applied at startup (src-tauri/src/engine.rs). */
export interface EngineOptions {
  tabProcessModel: boolean;
  lowMemoryProcessModel: boolean;
}

export async function getEngineOptions(): Promise<EngineOptions> {
  return await invoke<EngineOptions>("get_engine_options");
}

/** Saved for the next start; takes effect after a restart. */
export async function setEngineOptions(options: EngineOptions): Promise<void> {
  await invoke<void>("set_engine_options", { options });
}

/** Physical memory right now, for the hidden-tab timer (src/lib/memoryPolicy.ts). */
export async function systemMemory(): Promise<SystemMemory> {
  return await invoke<SystemMemory>("system_memory");
}

/** Whether the tab's page is playing audio right now. */
export async function isTabPlayingAudio(tabId: string): Promise<boolean> {
  return await invoke<boolean>("browser_is_playing_audio", { tabId });
}

/** Freeze a hidden tab (WebView2 TrySuspend). Showing it again resumes it. */
export async function suspendTab(tabId: string): Promise<void> {
  await invoke<void>("browser_suspend_tab", { tabId });
}

// ─── Tab State Save/Restore ──────────────────────────────────────

/** Returns the captured state as a JSON string, or null if the page gave nothing. */
export async function saveTabState(tabId: string): Promise<string | null> {
  return await invoke<string | null>("browser_save_tab_state", { tabId });
}

export async function restoreTabState(tabId: string, stateJson: string): Promise<void> {
  await invoke<void>("browser_restore_tab_state", { tabId, stateJson });
}

// ─── Inspector ────────────────────────────────────────────────────

export async function evalInspector(
  tabId: string,
  inspectorType: "meta" | "cookies" | "localStorage" | "sessionStorage",
): Promise<void> {
  await invoke<void>("browser_eval_inspector", { tabId, inspectorType });
}

interface InspectorDataEvent {
  tabId: string;
  dataType: string;
  data: { error?: string } & Record<string, unknown>;
}

export function onInspectorData(
  callback: (event: InspectorDataEvent) => void,
): Promise<UnlistenFn> {
  return listen<InspectorDataEvent>("zynlex://inspector-data", (e) => callback(e.payload));
}

export async function inspectorMutate(
  tabId: string,
  operation: string,
  params: Record<string, string>,
): Promise<void> {
  await invoke<void>("inspector_mutate", { tabId, operation, params });
}

// ─── Viewport (device emulation) Mode ─────────────────────────────

/** Device characteristics applied to the viewport webview.
 *
 *  `width`/`height` are the **measured frame rect**, not the preset — sending
 *  the rect the DOM actually produced is what keeps the CDP layout viewport and
 *  the webview bounds identical instead of two values that can drift. */
export interface DeviceSpec {
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
  touch: boolean;
  userAgent?: string;
}

/** What the page reports about itself — shown in the card header so emulation
 *  correctness is readable rather than inferred. */
export interface ViewportProbe {
  innerWidth: number;
  innerHeight: number;
  /** The **layout** viewport. `innerWidth`/`innerHeight` are the *visual*
   *  viewport and move with page scale, so they are not the size to check. */
  clientWidth: number;
  clientHeight: number;
  /** `screen.*` is overwritten by setDeviceMetricsOverride — if it matches the
   *  device the override applied and something resized the viewport after; if
   *  it's the monitor size the override never landed. */
  screenWidth: number;
  screenHeight: number;
  devicePixelRatio: number;
  maxTouchPoints: number;
  userAgent: string;
}

export async function createViewport(
  label: string,
  tabId: string,
  url: string,
  x: number,
  y: number,
  width: number,
  height: number,
  spec: DeviceSpec,
): Promise<void> {
  await invoke<void>("create_viewport", { label, tabId, url, x, y, width, height, spec });
}

export async function destroyViewport(label: string): Promise<void> {
  await invoke<void>("destroy_viewport", { label });
}

/** Navigate the existing viewport instead of destroy+recreate — recreating
 *  dropped the emulation and left the frame rendering at full size. */
export async function navigateViewport(label: string, url: string): Promise<void> {
  await invoke<void>("navigate_viewport", { label, url });
}

/** Bounds + emulation in one call. They must not be two invokes: a controller
 *  resize resets the emulated viewport, so whichever landed last won. */
export async function resizeViewport(
  label: string,
  x: number,
  y: number,
  width: number,
  height: number,
  spec: DeviceSpec,
): Promise<void> {
  await invoke<void>("resize_viewport", { label, x, y, width, height, spec });
}

export async function probeViewport(label: string): Promise<ViewportProbe> {
  return invoke<ViewportProbe>("probe_viewport", { label });
}

/** Rust→frontend, fired from `on_page_load(Finished)`. Signals when a probe is
 *  worth taking; page→Rust IPC is unavailable for remote content. */
export function onViewportLoaded(callback: () => void): Promise<UnlistenFn> {
  return listen("viewport://loaded", () => callback());
}

/** Hide without destroying — the loaded page and its emulation survive. */
export async function hideViewport(label: string): Promise<void> {
  await invoke<void>("hide_viewport", { label });
}

export async function showViewport(label: string): Promise<void> {
  await invoke<void>("show_viewport", { label });
}

interface NetworkEntryPayload {
  tabId: string;
  method: string;
  url: string;
  statusCode: number;
  reasonPhrase: string;
  resourceType: string;
  durationMs: number;
  contentLength: number;
  /** Request Referer header — WebView2 exposes no true initiator. */
  referrer: string;
  /** A list, not a map — repeated headers (notably `Set-Cookie`) are the point. */
  headers: [string, string][];
  requestHeaders?: [string, string][];
  requestBody?: string;
  /** The body stays in Rust; fetch it with `getNetworkBody`. 0 = no body. */
  bodyId: number;
  /** Body hit the 64 KB capture cap and this is the leading slice. */
  bodyTruncated: boolean;
  mocked?: boolean;
}

/** A captured response body, or null once it has aged out (net.rs keeps 50 per tab). */
export async function getNetworkBody(tabId: string, bodyId: number): Promise<string | null> {
  return await invoke<string | null>("browser_network_body", { tabId, bodyId });
}

/** While the Network panel is paused, Rust keeps no new bodies (the UI drops those entries). */
export async function setNetworkPaused(paused: boolean): Promise<void> {
  await invoke<void>("browser_set_network_paused", { paused });
}

/** Drop the bodies kept for a tab's network log; no tab = all of them. */
export async function clearNetworkBodies(tabId?: string): Promise<void> {
  await invoke<void>("browser_clear_network_bodies", { tabId: tabId ?? null });
}

export function onNetworkEntry(
  callback: (payload: NetworkEntryPayload) => void,
): Promise<UnlistenFn> {
  return listen<NetworkEntryPayload>("browser://network-entry", (e) => callback(e.payload));
}

/** One WebSocket event from a tab (see `ws_event` in net.rs). */
import type { WebSocketEvent } from "@/agent/types";
export type { WebSocketEvent };

export function onWebSocket(callback: (e: WebSocketEvent) => void): Promise<UnlistenFn> {
  return listen<WebSocketEvent>("browser://websocket", (e) => callback(e.payload));
}

/** A console error/warning or failed request from a tab (log/info too while an agent is connected) — see console.rs. */
export interface ConsoleEntryPayload {
  tabId: string;
  level: "error" | "warning" | "info" | "log";
  source: string;
  text: string;
  url: string;
  line: number | null;
}

export function onConsoleEntry(
  callback: (payload: ConsoleEntryPayload) => void,
): Promise<UnlistenFn> {
  return listen<ConsoleEntryPayload>("browser://console", (e) => callback(e.payload));
}

/** Gates the Rust-side capture work (COM reads, body fetch, IPC emit) — off
 * unless the Network panel is mounted, so a closed panel costs nothing. */
export async function setNetworkCapture(active: boolean): Promise<void> {
  await invoke<void>("browser_set_network_capture", { active });
}

// ─── Header Injection (COM WebResourceRequested, per-tab rule sets) ──

interface HeaderRulePayload {
  id: string;
  pattern: string;
  name: string;
  value: string;
  enabled: boolean;
}

export async function setHeaderRules(
  rulesByTab: Record<string, HeaderRulePayload[]>,
): Promise<void> {
  await invoke<void>("browser_set_header_rules", { rulesByTab });
}

// ─── Response Mocking (SetResponse in WebResourceRequested) ─────────

export async function setMockRules(rulesByTab: Record<string, MockRule[]>): Promise<void> {
  await invoke<void>("browser_set_mock_rules", { rulesByTab });
}

// ─── Ad blocking (adblock.rs) ───────────────────────────────────────

/** Resolves once blocking is in effect; rejects if the filter lists can't be fetched. */
export async function setAdblock(all: boolean, sites: Record<string, boolean>): Promise<void> {
  await invoke<void>("browser_set_adblock", { all, sites });
}

/** A request was blocked on a tab. */
export function onBlocked(callback: (tabId: string) => void): Promise<UnlistenFn> {
  return listen<{ tabId: string }>("browser://blocked", (e) => callback(e.payload.tabId));
}

// ─── Focus ───────────────────────────────────────────────────────────

/**
 * Pull OS keyboard focus back to the app's own webview.
 *
 * A tab is a native child webview with its own HWND. While it holds focus,
 * calling `.focus()` on an input in this document marks it focused here but
 * does not move OS focus — keystrokes keep going to the page. Any UI opened by
 * a shortcut forwarded from a focused page has to ask for focus explicitly.
 *
 * Not needed for the command palette, shortcut help or settings panel: the
 * bridge hides the tab webview when those open, and hiding it hands focus back
 * to the parent on its own.
 */
export async function focusAppWebview(): Promise<void> {
  try {
    await getCurrentWebview().setFocus();
  } catch {
    // Best-effort. A failure here costs the caller its keyboard focus, not
    // correctness, and there is nothing useful to tell the user.
  }
}

// ─── Agent bridge (src-tauri/src/agent.rs) ───────────────────────

/** Mirrors `AgentStatus` in agent.rs. */
export interface AgentStatus {
  /** False after the user pressed Stop, until they turn access back on. */
  enabled: boolean;
  /** Connected MCP clients ("claude-code", "codex", …), sorted. */
  clients: string[];
}

export interface AgentRequest {
  id: number;
  /** Which connected agent sent it (its pipe session); absent from an older app. */
  client?: number;
  tool: string;
  args: Record<string, unknown> | null;
}

/** One DevTools-protocol call on a loaded tab (see `browser_cdp`). Resolves to CDP's parsed result. */
export async function tabCdp<T = Record<string, unknown>>(
  tabId: string,
  method: string,
  params: object = {},
  session?: string,
): Promise<T> {
  const json = await invoke<string>("browser_cdp", {
    tabId,
    method,
    params: JSON.stringify(params),
    session,
  });
  return JSON.parse(json) as T;
}

/** URLs the tab is still waiting on; only tracked while network capture is on. */
export async function pendingRequests(tabId: string): Promise<string[]> {
  return invoke<string[]>("browser_pending_requests", { tabId });
}

/** Un-minimizes the app window without taking focus (see `agent_reveal_window`). */
export async function revealWindow(): Promise<void> {
  await invoke<void>("agent_reveal_window");
}

/** Writes text too long for an agent reply to %TEMP%\zynlex-agent and returns the file's path. */
export async function agentWriteTemp(name: string, text: string): Promise<string> {
  return invoke<string>("agent_write_temp", { name, text });
}

/** Path of zynlex-mcp.exe next to the app, or null if it isn't there (see `agent_mcp_path`). */
export async function getMcpPath(): Promise<string | null> {
  return invoke<string | null>("agent_mcp_path");
}

/** alert/confirm/prompt/beforeunload opened (or closed) in a tab — see console.rs. */
export interface DialogEvent {
  tabId: string;
  open: boolean;
  type?: "alert" | "confirm" | "prompt" | "beforeunload";
  message?: string;
  defaultPrompt?: string;
}

export function onDialog(callback: (e: DialogEvent) => void): Promise<UnlistenFn> {
  return listen<DialogEvent>("browser://dialog", (e) => callback(e.payload));
}

export async function getAgentStatus(): Promise<AgentStatus> {
  return invoke<AgentStatus>("agent_status");
}

/** `false` disconnects every agent and refuses further calls until turned back on. */
export async function setAgentEnabled(enabled: boolean): Promise<void> {
  await invoke<void>("agent_set_enabled", { enabled });
}

export async function agentReply(id: number, ok: boolean, text: string): Promise<void> {
  await invoke<void>("agent_reply", { id, ok, text });
}

export function onAgentStatus(callback: (status: AgentStatus) => void): Promise<UnlistenFn> {
  return listen<AgentStatus>("agent://status", (e) => callback(e.payload));
}

/** Tells the app the dispatcher is listening, so calls that arrived during startup go out. */
export async function agentReady(): Promise<void> {
  await invoke<void>("agent_ready");
}

export function onAgentRequest(callback: (req: AgentRequest) => void): Promise<UnlistenFn> {
  return listen<AgentRequest>("agent://request", (e) => callback(e.payload));
}
