import type { NetworkLogEntry } from "@/stores/network";

type Sent = Pick<NetworkLogEntry, "method" | "url" | "requestHeaders" | "requestBody">;

/** Headers the client sets itself: copied, they'd be wrong or refused. */
const OWN = /^(host|connection|content-length|accept-encoding)$/i;
/** A page's fetch() may not set these either. */
const FORBIDDEN = /^(sec-|cookie$|origin$|referer$|user-agent$)/i;

const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * The request as the page sent it, so running it repeats it: cookies and
 * tokens included, as in Chrome. Quoted for a POSIX shell (Git Bash, WSL).
 */
export function entryToCurl(entry: Sent): string {
  const parts = [`curl ${quote(entry.url)}`];
  if (entry.method !== (entry.requestBody ? "POST" : "GET")) parts.push(`-X ${entry.method}`);
  for (const [k, v] of entry.requestHeaders ?? []) {
    if (!OWN.test(k)) parts.push(`-H ${quote(`${k}: ${v}`)}`);
  }
  if (entry.requestBody) parts.push(`--data-raw ${quote(entry.requestBody)}`);
  return parts.join(" ");
}

export function entryToFetch(entry: Sent): string {
  const headers = (entry.requestHeaders ?? []).filter(
    ([k]) => !OWN.test(k) && !FORBIDDEN.test(k),
  );
  const init = {
    method: entry.method,
    ...(headers.length ? { headers: Object.fromEntries(headers) } : {}),
    ...(entry.requestBody ? { body: entry.requestBody } : {}),
    credentials: "include",
  };
  return `await fetch(${JSON.stringify(entry.url)}, ${JSON.stringify(init, null, 2)});`;
}
