/**
 * Which mock answers a request and which header rules apply to it. A port of
 * url_matches / find_mock in src-tauri/src/commands/browser/net.rs, which the
 * desktop app uses inside WebView2; the headless engine uses this one with
 * CDP's Fetch domain. Keep the two in step (the tests are the same cases).
 */
import type { HeaderRule, MockRule } from "@/agent/types";

const stripScheme = (s: string) => {
  const i = s.indexOf("://");
  return i < 0 ? s : s.slice(i + 3);
};

/**
 * Case-insensitive, anchored to the URL without its scheme, so a pattern can't
 * match a substring buried in another origin's query string (`localhost:5000`
 * never matches `evil.com/?next=localhost:5000`). Without `*` it's a prefix
 * match ("this host"); `*` is a glob wildcard, anchored at both ends.
 */
export function urlMatches(pattern: string, uri: string): boolean {
  const p0 = pattern.trim();
  if (!p0 || p0 === "*") return true;
  const p = stripScheme(p0.toLowerCase());
  let rest = stripScheme(uri.toLowerCase());
  if (!p.includes("*")) return rest.startsWith(p);

  const parts = p.split("*").filter(Boolean);
  if (!parts.length) return true;
  const anchoredStart = !p.startsWith("*");
  const anchoredEnd = !p.endsWith("*");
  let middle = parts;
  if (anchoredStart) {
    if (!rest.startsWith(parts[0])) return false;
    rest = rest.slice(parts[0].length);
    middle = parts.slice(1);
  }
  if (anchoredEnd && middle.length) {
    const last = middle[middle.length - 1];
    if (!rest.endsWith(last)) return false;
    rest = rest.slice(0, rest.length - last.length);
    middle = middle.slice(0, -1);
  }
  for (const part of middle) {
    const j = rest.indexOf(part);
    if (j < 0) return false;
    rest = rest.slice(j + part.length);
  }
  return true;
}

/** The first enabled rule for this request. Blank and bare-`*` patterns never match: they'd replace the page itself. */
export function findMock<R extends Pick<MockRule, "pattern" | "method" | "enabled">>(
  rules: R[],
  method: string,
  uri: string,
): R | undefined {
  return rules.find((r) => {
    const pattern = r.pattern.trim();
    return (
      r.enabled &&
      !!pattern &&
      pattern !== "*" &&
      (!r.method || r.method === "*" || r.method.toLowerCase() === method.toLowerCase()) &&
      urlMatches(pattern, uri)
    );
  });
}

/** The headers enabled rules set on this request, in order (a later rule for the same header wins). */
export function headersFor(rules: HeaderRule[], uri: string): [string, string][] {
  return rules.filter((r) => r.enabled && urlMatches(r.pattern, uri)).map((r) => [r.name, r.value]);
}
