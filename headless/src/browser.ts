/**
 * Starts (or attaches to) a Chromium browser and speaks the DevTools protocol
 * to it. Launching uses --remote-debugging-pipe: no port is opened, so no other
 * process on the machine can drive this browser. Messages on the pipe are JSON
 * separated by NUL bytes (fd 3 to the browser, fd 4 from it).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rm, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

const CANDIDATES: Record<string, string[]> = {
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    `${process.env.LOCALAPPDATA ?? ""}\\Google\\Chrome\\Application\\chrome.exe`,
    "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ],
  linux: [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
    "/usr/bin/microsoft-edge",
    "/usr/bin/brave-browser",
  ],
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    `${process.env.HOME ?? ""}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
  ],
};

/** The browser to launch: `explicit`, then $ZYNLEX_BROWSER, then the usual install paths. */
function findBrowser(explicit?: string): string {
  const pick = explicit || process.env.ZYNLEX_BROWSER;
  if (pick) {
    if (!existsSync(pick)) throw new Error(`No browser at ${pick}.`);
    return pick;
  }
  const hit = (CANDIDATES[process.platform] ?? []).find((p) => p && existsSync(p));
  if (!hit) {
    throw new Error(
      "No Chrome, Edge, Brave or Chromium found. Install one, or pass --browser <path> (or set ZYNLEX_BROWSER).",
    );
  }
  return hit;
}

export type CdpEvent = { method: string; params: Record<string, unknown>; sessionId?: string };

/** One DevTools connection to the browser; page sessions are flattened into it. */
export interface Connection {
  send<T = Record<string, unknown>>(
    method: string,
    params?: object,
    sessionId?: string,
  ): Promise<T>;
  onEvent(listener: (e: CdpEvent) => void): () => void;
  /** A page crashed: its calls will never be answered, so they fail now. */
  drop(sessionId: string, why: string): void;
  close(): Promise<void>;
  /** True once the browser has gone (exited, crashed, disconnected). */
  readonly closed: boolean;
}

class Wire implements Connection {
  private id = 0;
  private pending = new Map<
    number,
    { res: (v: never) => void; rej: (e: Error) => void; sessionId?: string }
  >();
  private listeners = new Set<(e: CdpEvent) => void>();
  closed = false;

  constructor(
    private write: (msg: string) => void,
    private stop: () => void,
  ) {}

  receive(raw: string): void {
    const msg = JSON.parse(raw) as {
      id?: number;
      result?: unknown;
      error?: { message: string };
    } & CdpEvent;
    if (msg.id != null) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.rej(new Error(msg.error.message));
      else p.res(msg.result as never);
      return;
    }
    for (const l of this.listeners) l(msg);
  }

  /** The browser went away: every call still waiting fails. */
  gone(why: string): void {
    this.closed = true;
    for (const p of this.pending.values()) p.rej(new Error(why));
    this.pending.clear();
  }

  drop(sessionId: string, why: string): void {
    for (const [id, p] of this.pending) {
      if (p.sessionId !== sessionId) continue;
      this.pending.delete(id);
      p.rej(new Error(why));
    }
  }

  send<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error("The browser has closed."));
    const id = ++this.id;
    return new Promise<T>((res, rej) => {
      this.pending.set(id, { res: res as (v: never) => void, rej, sessionId });
      this.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  onEvent(listener: (e: CdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    if (!this.closed) await this.send("Browser.close").catch(() => {});
    this.stop();
  }
}

export interface LaunchOptions {
  /** A window you can watch, instead of headless. */
  headed?: boolean;
  /** Browser executable (default: findBrowser()). */
  browser?: string;
  /** Initial window size. */
  width?: number;
  height?: number;
}

/** Launches a fresh browser with a throwaway profile; closing removes the profile. */
export function launch(opts: LaunchOptions = {}): Connection {
  const exe = findBrowser(opts.browser);
  const profile = mkdtempSync(join(tmpdir(), "zynlex-"));
  const args = [
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-features=Translate,MediaRouter",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    `--window-size=${opts.width ?? 1280},${opts.height ?? 800}`,
    ...(opts.headed ? [] : ["--headless=new", "--hide-scrollbars", "--mute-audio"]),
    // CI containers run as root, where Chromium's sandbox can't start.
    ...(process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    // Docker gives /dev/shm 64 MB; a bigger page crashes its tab there.
    ...(process.platform === "linux" ? ["--disable-dev-shm-usage"] : []),
    "about:blank",
  ];
  const proc: ChildProcess = spawn(exe, args, {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
  });
  // A crashed page's process ends only after its core dump, and one with all its
  // memory takes Ubuntu's collector over 30 s: until then every call on it hangs.
  // Set right after the start, every process the browser forks inherits it.
  if (process.platform === "linux" && proc.pid) {
    try {
      writeFileSync(`/proc/${proc.pid}/coredump_filter`, "0");
    } catch {
      // No such file here (dumps are off), or it has gone already ("exit" says why).
    }
  }
  const toBrowser = proc.stdio[3] as Writable;
  const fromBrowser = proc.stdio[4] as Readable;
  let stderr = "";
  proc.stderr?.on("data", (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-4000);
  });
  const cleanup = () => {
    proc.kill();
    // Windows can hold the folder a while longer. Left behind is better than an
    // uncaught error, which would end the MCP server.
    const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
    setTimeout(() => rm(profile, options, () => {}), 500).unref();
  };
  const wire = new Wire((m) => toBrowser.write(`${m}\0`), cleanup);
  // A write racing the browser's exit fails with EPIPE: without a listener that
  // error would be uncaught and take the whole MCP server down with it.
  const broken = (e: Error) => wire.gone(`Lost the browser: ${e.message}`);
  toBrowser.on("error", broken);
  fromBrowser.on("error", broken);
  let buf = Buffer.alloc(0);
  fromBrowser.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    let z = buf.indexOf(0);
    while (z !== -1) {
      wire.receive(buf.subarray(0, z).toString("utf8"));
      buf = buf.subarray(z + 1);
      z = buf.indexOf(0);
    }
  });
  proc.on("exit", (code) =>
    wire.gone(
      `The browser exited (${code ?? "killed"}).${stderr ? ` ${stderr.trim().split("\n").pop()}` : ""}`,
    ),
  );
  proc.on("error", (e) => wire.gone(`Couldn't start ${exe}: ${e.message}`));
  return wire;
}

/** Attaches to a browser you started with --remote-debugging-port (ws:// or http:// address). */
export async function attach(endpoint: string): Promise<Connection> {
  let url = endpoint;
  if (/^https?:/.test(endpoint)) {
    const r = await fetch(new URL("/json/version", endpoint));
    url = ((await r.json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
  }
  const ws = new WebSocket(url);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error(`Couldn't connect to ${url}.`));
  });
  const wire = new Wire(
    (m) => ws.send(m),
    () => ws.close(),
  );
  ws.onmessage = (e) => wire.receive(String(e.data));
  ws.onclose = () => wire.gone("The browser connection closed.");
  // Don't close a browser we didn't start: only disconnect.
  return {
    send: (m, p, s) => wire.send(m, p, s),
    onEvent: (l) => wire.onEvent(l),
    drop: (s, why) => wire.drop(s, why),
    close: async () => ws.close(),
    get closed() {
      return wire.closed;
    },
  };
}
