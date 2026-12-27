/** Shapes the agent engine shares with the desktop app's stores. */

/** One console message, as console.rs forwards it. */
export interface ConsoleEntry {
  id: string;
  tabId: string;
  /** log/info arrive only while an agent is connected (console.rs) and go to `logsByTab`. */
  level: "error" | "warning" | "info" | "log";
  /** "exception", "console", or Chromium's log source ("network", "security", …). */
  source: string;
  text: string;
  url: string;
  line: number | null;
  ts: number;
  /** Identical messages in a row collapse into one entry. */
  count: number;
}

export interface NetworkLogEntry {
  id: string;
  tabId: string;
  method: string;
  url: string;
  statusCode: number;
  reasonPhrase: string;
  resourceType: string;
  durationMs: number;
  contentLength: number;
  /** The request's Referer header. WebView2 exposes no true initiator. */
  referrer: string;
  /** A list, not a map — repeated headers (notably `Set-Cookie`) are the point. */
  headers: [string, string][];
  /** What the page sent, cookies included. Absent for a mocked request. */
  requestHeaders?: [string, string][];
  /** The start of a text body (REQUEST_BODY_MAX in net.rs); "" = none. */
  requestBody?: string;
  /** Empty in the store: the text stays in Rust until `withBody` fetches it. */
  body: string;
  /** What `withBody` fetches by. Absent or 0 = the response had no body. */
  bodyId?: number;
  /** Body hit the 64 KB capture cap and this is the leading slice. */
  bodyTruncated: boolean;
  /** Set by `withBody` when Rust no longer has the body (it keeps the newest 50 per tab). */
  bodyEvicted: boolean;
  /** Served by a mock rule, never reached the network. */
  mocked?: boolean;
}

export interface HeaderRule {
  id: string;
  pattern: string;
  name: string;
  value: string;
  enabled: boolean;
  /** Added by an AI agent; not persisted (see workspaceRules). Rust ignores it. */
  agent?: boolean;
}

/** Mirrors `MockRule` in src-tauri/src/commands/browser/net.rs. */
export interface MockRule {
  id: string;
  /** Required — Rust ignores blank and bare-`*` patterns (they'd replace the page itself). */
  pattern: string;
  /** Empty = any method. */
  method: string;
  status: number;
  /** Empty = application/json. */
  contentType: string;
  body: string;
  delayMs: number;
  enabled: boolean;
  /** Added by an AI agent; not persisted (see workspaceRules). Rust ignores it. */
  agent?: boolean;
}

/** A screenshot area in page (document) CSS pixels. */
export interface ClipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One WebSocket frame, newest last. */
interface SocketFrame {
  dir: "sent" | "received";
  at: number;
  data: string;
}

/** A tab's WebSocket and its latest frames (CDP Network.webSocket*, see net.rs). */
export interface SocketLog {
  /** "ws-3": what the agent passes as `network id`. */
  id: string;
  /** CDP's requestId. */
  socket: string;
  url: string;
  state: "connecting" | "open" | "closed" | "error";
  /** The last frame error, if any. */
  error: string;
  openedAt: number;
  sent: number;
  received: number;
  /** The last MAX_FRAMES frames. */
  frames: SocketFrame[];
}

export interface DownloadItem {
  id: string;
  url: string;
  filename: string;
  path: string;
  status: "active" | "done" | "failed";
  startedAt: number;
  /** The tab that started it (absent on items saved before this was kept). */
  tabId?: string;
}

/** A process listening on a port (see `port_owners` in ports.rs). */
export interface PortOwner {
  port: number;
  pid: number;
  /** "node.exe"; empty when the process couldn't be opened. */
  name: string;
  exe: string | null;
  /** Its working directory: usually the project folder. */
  cwd: string | null;
  startedMs: number | null;
}

/** A WebSocket event from a tab (CDP Network.webSocket*). */
export interface WebSocketEvent {
  tabId: string;
  /** CDP's requestId for the socket. */
  socket: string;
  kind: "created" | "open" | "sent" | "received" | "error" | "closed";
  url?: string;
  status?: number;
  /** Frame payload (cut at 1000 chars; binary described), or the error message. */
  data?: string;
}
