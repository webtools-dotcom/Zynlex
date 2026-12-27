/** Scheme + host + port, or `fallback` if `url` doesn't parse. */
export function originOf(url: string, fallback = ""): string {
  try {
    return new URL(url).origin;
  } catch {
    return fallback;
  }
}

/**
 * Splits a URL for the network log: path + query first (what tells requests
 * apart), host second (repeated on most rows, so it is the part to truncate).
 * An unparseable URL comes back whole as `path`.
 */
export function splitUrl(url: string): { path: string; host: string } {
  try {
    const u = new URL(url);
    return { path: u.pathname + u.search, host: u.host };
  } catch {
    return { path: url, host: "" };
  }
}

/** Hostname only (no port), or `fallback` if `url` doesn't parse. */
export function hostOf(url: string, fallback = ""): string {
  try {
    return new URL(url).hostname;
  } catch {
    return fallback;
  }
}

/** A local dev server: localhost, *.localhost, or a loopback address. */
export function isLoopbackUrl(url: string): boolean {
  const h = hostOf(url);
  // A loopback *address*, not any name starting "127." — 127.evil.com is a public host.
  // URL() already normalises short forms (http://127.1 → 127.0.0.1).
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  );
}

/** Host (with port, if any) minus scheme and "www." — a placeholder title
 * shown before the real page title loads. Never throws: unlike `hostOf`,
 * this has to tolerate not-yet-resolved or malformed strings. */
export function titleFromUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, "").split("/")[0];
}

/**
 * Full query templates, not just hostnames — the results path and query
 * parameter differ per engine, and getting either wrong silently returns a
 * page with no results (DuckDuckGo 302s `/search?q=x` to `?q=search&q=x`,
 * Yahoo takes `p=` rather than `q=`). `%s` is the URL-encoded query.
 *
 * Ordered as rendered in Settings.
 */
export const SEARCH_ENGINES = [
  { id: "google", label: "Google", template: "https://www.google.com/search?q=%s" },
  { id: "bing", label: "Bing", template: "https://www.bing.com/search?q=%s" },
  { id: "duckduckgo", label: "DuckDuckGo", template: "https://duckduckgo.com/?q=%s" },
  { id: "brave", label: "Brave", template: "https://search.brave.com/search?q=%s" },
  { id: "yahoo", label: "Yahoo", template: "https://search.yahoo.com/search?p=%s" },
  { id: "qwant", label: "Qwant", template: "https://www.qwant.com/?q=%s" },
] as const;

export type SearchEngineId = (typeof SEARCH_ENGINES)[number]["id"];

export const DEFAULT_SEARCH_ENGINE: SearchEngineId = "google";

/** Build a search URL for `query`. Falls back to the default engine for an
 * unknown id — persisted settings can still name the removed "custom" engine. */
export function searchUrl(query: string, engine: string): string {
  const entry = SEARCH_ENGINES.find((e) => e.id === engine) ?? SEARCH_ENGINES[0];
  return entry.template.replace("%s", encodeURIComponent(query));
}

export function resolveInput(raw: string, searchEngine: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^(https?|file):\/\//i.test(s)) return s;
  // A Windows path to a page on disk, as copied from Explorer (which adds quotes).
  const path = /^"?([a-z]:[\\/].+?)"?$/i.exec(s)?.[1];
  if (path) return new URL(`file:///${path.replace(/%/g, "%25").replace(/#/g, "%23")}`).href;
  if (/^(([\w-]+\.)*localhost|\[::1\])(:\d+)?([/?#].*)?$/i.test(s)) return `http://${s}`;
  // A machine on the network, or a hosts-file name: "nas:8080", "api:3000/users".
  if (/^[a-z][\w-]*:\d{2,5}([/?#].*)?$/i.test(s)) return `http://${s}`;
  // Bare IPv4, with optional port and path. This used to be a `127.0.0.1` prefix
  // test; it has to be a branch of its own now, because the hostname rule below
  // requires a letters-only TLD and would otherwise send `192.168.1.50:3000` to
  // the search engine. http, like localhost — these are not TLS hosts in practice.
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#].*)?$/.test(s)) return `http://${s}`;
  // Require a real TLD — at least two letters, not digits — so `1.5` and `3.14`
  // are searches rather than navigations. The tail allows `?` and `#` as well as
  // `/`, so `example.com?q=1` is recognised as a URL instead of being searched for.
  if (/^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(s) && !s.includes(" "))
    return `https://${s}`;
  return searchUrl(s, searchEngine);
}
