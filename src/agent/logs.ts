/**
 * How a tab's console and WebSocket logs are kept: repeats collapsed, counts
 * for the badge, a cap per tab. Shared by the app's stores and the headless
 * host, so both report the same thing.
 */
import { MAX_FRAMES } from "@/agent/output";
import type { ConsoleEntry, SocketLog, WebSocketEvent } from "@/agent/types";

export interface ConsoleCounts {
  errors: number;
  warnings: number;
  /** Requests that failed or got a 4xx/5xx — Chromium logs these as network errors. */
  failed: number;
}

const NO_COUNTS: ConsoleCounts = { errors: 0, warnings: 0, failed: 0 };

export const MAX_CONSOLE_PER_TAB = 300;
export const MAX_LOGS_PER_TAB = 200;
let nextId = 0;

/** `counts` after one more error or warning (failed requests counted apart). */
export function counted(
  counts: ConsoleCounts | undefined,
  e: Pick<ConsoleEntry, "level" | "source">,
): ConsoleCounts {
  const next = { ...(counts ?? NO_COUNTS) };
  if (isFailedRequest(e)) next.failed++;
  else if (e.level === "error") next.errors++;
  else next.warnings++;
  return next;
}

export function isFailedRequest(e: Pick<ConsoleEntry, "level" | "source">): boolean {
  return e.level === "error" && e.source === "network";
}

/** Appends, collapsing an identical message in a row into a repeat count. */
export function append(
  list: ConsoleEntry[],
  entry: Omit<ConsoleEntry, "id" | "ts" | "count">,
  max: number,
): ConsoleEntry[] {
  const last = list[list.length - 1];
  const repeat =
    last &&
    last.text === entry.text &&
    last.level === entry.level &&
    last.url === entry.url &&
    last.line === entry.line;
  return repeat
    ? [...list.slice(0, -1), { ...last, count: last.count + 1, ts: Date.now() }]
    : [...list, { ...entry, id: `con-${++nextId}`, ts: Date.now(), count: 1 }].slice(-max);
}

/** Sockets kept per tab (oldest dropped) and frames kept per socket. */
const MAX_SOCKETS = 20;
let socketSeq = 0;

/** A socket's log after one event; a frame for a socket never seen starts one. */
export function applySocketEvent(list: SocketLog[], e: WebSocketEvent, now: number): SocketLog[] {
  const i = list.findIndex((x) => x.socket === e.socket);
  const cur: SocketLog =
    i >= 0
      ? list[i]
      : {
          id: `ws-${++socketSeq}`,
          socket: e.socket,
          url: e.url ?? "",
          state: "connecting",
          error: "",
          openedAt: now,
          sent: 0,
          received: 0,
          frames: [],
        };
  let next = cur;
  if (e.kind === "open") {
    // Only 101 Switching Protocols opens a socket; anything else is a refused upgrade.
    next =
      e.status === 101
        ? { ...cur, state: "open" }
        : { ...cur, state: "error", error: `handshake answered ${e.status || "nothing"}` };
  } else if (e.kind === "closed") {
    // A refused connection sends no error event, only this: it never opened.
    next =
      cur.state === "error"
        ? cur
        : cur.state === "connecting"
          ? { ...cur, state: "error", error: "closed before it opened" }
          : { ...cur, state: "closed" };
  } else if (e.kind === "error") next = { ...cur, state: "error", error: e.data ?? "" };
  else if (e.kind === "sent" || e.kind === "received") {
    next = {
      ...cur,
      // Frames prove it's open even when the handshake event was missed.
      state: cur.state === "connecting" ? "open" : cur.state,
      [e.kind]: cur[e.kind] + 1,
      frames: [...cur.frames, { dir: e.kind, at: now, data: e.data ?? "" }].slice(-MAX_FRAMES),
    };
  } else if (e.kind === "created" && e.url) next = { ...cur, url: e.url };
  return i >= 0 ? list.map((x, j) => (j === i ? next : x)) : [...list, next].slice(-MAX_SOCKETS);
}
