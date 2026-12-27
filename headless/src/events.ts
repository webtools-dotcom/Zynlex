/**
 * CDP events as the engine's log entries: ports of console_entry
 * (src-tauri/src/commands/browser/console.rs) and ws_event (net.rs), so a
 * headless tab's errors, failed requests and sockets read exactly as the app's.
 */
import type { ConsoleEntry, WebSocketEvent } from "@/agent/types";

type Json = Record<string, unknown>;
type Entry = Omit<ConsoleEntry, "id" | "ts" | "count" | "tabId">;

/** Longest message kept: a minified bundle's error can carry a huge one-line stack. */
const MAX_TEXT = 2000;
const truncate = (s: string) =>
  [...s].length > MAX_TEXT ? `${[...s].slice(0, MAX_TEXT).join("")}…` : s;
const str = (v: unknown) => (typeof v === "string" ? v : "");
// CDP lines are 0-based; editors and stack traces show 1-based.
const line1 = (v: unknown) => (typeof v === "number" ? v + 1 : null);

/** `{id: 1, name: "Ann"}` for a logged object, whose description is only "Object". As `preview_text` in console.rs. */
function previewText(a: Json): string {
  const p = a.preview as Json | undefined;
  const array = a.subtype === "array";
  if (p?.type !== "object" || (a.subtype != null && !array)) return "";
  const parts = ((p.properties as Json[] | undefined) ?? []).map((x) => {
    const v =
      x.type === "string"
        ? `"${str(x.value)}"`
        : x.type === "function"
          ? "function"
          : str(x.value);
    return array ? v : `${str(x.name)}: ${v}`;
  });
  if (p.overflow) parts.push("…");
  if (array) return `[${parts.join(", ")}]`;
  const name = str(a.description);
  return `${name && name !== "Object" ? `${name} ` : ""}{${parts.join(", ")}}`;
}

/**
 * One console entry, or null for what isn't shown. Headless always has an agent
 * attached, so log/info come through (as the app does while one is connected).
 */
export function consoleEntry(method: string, p: Json): Entry | null {
  if (method === "Runtime.exceptionThrown") {
    const d = (p.exceptionDetails ?? {}) as Json;
    const ex = (d.exception ?? {}) as Json;
    // description carries the message and stack; text alone is "Uncaught".
    const text = str(ex.description) || str(d.text) || "Uncaught exception";
    return {
      level: "error",
      source: "exception",
      text: truncate(text),
      url: str(d.url),
      line: line1(d.lineNumber),
    };
  }
  if (method === "Runtime.consoleAPICalled") {
    const type = str(p.type);
    const level =
      type === "error" || type === "assert"
        ? "error"
        : type === "warning"
          ? "warning"
          : type === "info"
            ? "info"
            : ["log", "debug", "dir", "table", "trace"].includes(type)
              ? "log"
              : null;
    if (!level) return null;
    const args = Array.isArray(p.args) ? (p.args as Json[]) : [];
    const text = args
      .map((a) =>
        typeof a.value === "string"
          ? a.value
          : previewText(a) || str(a.description) || JSON.stringify(a.value ?? null),
      )
      .join(" ");
    const frame =
      (((p.stackTrace as Json | undefined)?.callFrames as Json[] | undefined) ?? [])[0] ?? {};
    return {
      level,
      source: "console",
      text: truncate(text),
      url: str(frame.url),
      line: line1(frame.lineNumber),
    };
  }
  if (method === "Log.entryAdded") {
    const e = (p.entry ?? {}) as Json;
    const lv = str(e.level);
    const level =
      lv === "error" ? "error" : lv === "warning" ? "warning" : lv === "info" ? "info" : null;
    if (!level) return null;
    const source = str(e.source) || "other";
    const url = str(e.url);
    // The browser's own favicon probe: Chrome's console hides it.
    if (source === "network" && url.split(/[?#]/)[0].endsWith("/favicon.ico")) return null;
    return { level, source, text: truncate(str(e.text)), url, line: line1(e.lineNumber) };
  }
  return null;
}

/** Longest WebSocket frame kept. */
const WS_MAX_PAYLOAD = 1000;

export function wsEvent(method: string, p: Json): Omit<WebSocketEvent, "tabId"> | null {
  const socket = str(p.requestId);
  if (!socket) return null;
  const frame = (kind: "sent" | "received") => {
    const r = (p.response ?? {}) as Json;
    const payload = str(r.payloadData);
    let data = payload;
    if (r.opcode === 2) {
      // Binary payloads arrive base64-encoded.
      const padding = payload.length - payload.replace(/=+$/, "").length;
      data = `(binary, ${Math.max(0, Math.floor(payload.length / 4) * 3 - padding)} bytes)`;
    } else if ([...payload].length > WS_MAX_PAYLOAD) {
      data = `${[...payload].slice(0, WS_MAX_PAYLOAD).join("")}… (${[...payload].length} chars)`;
    }
    return { socket, kind, data };
  };
  switch (method) {
    case "Network.webSocketCreated":
      return { socket, kind: "created", url: str(p.url) };
    case "Network.webSocketHandshakeResponseReceived":
      return { socket, kind: "open", status: Number(((p.response ?? {}) as Json).status) || 0 };
    case "Network.webSocketFrameSent":
      return frame("sent");
    case "Network.webSocketFrameReceived":
      return frame("received");
    case "Network.webSocketFrameError":
      return { socket, kind: "error", data: str(p.errorMessage) };
    case "Network.webSocketClosed":
      return { socket, kind: "closed" };
    default:
      return null;
  }
}

/** CDP's resource type ("XHR", "Fetch", "Document") as the app names it ("xhr", "fetch", "document"). */
export const resourceType = (t: unknown) => (typeof t === "string" ? t.toLowerCase() : "other");
