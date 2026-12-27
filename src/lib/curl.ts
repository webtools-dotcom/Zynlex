import { isLoopbackUrl } from "@/lib/url";
import type { ApiHeader, HttpMethod } from "@/types";

export interface ParsedCurl {
  method: HttpMethod;
  url: string;
  headers: ApiHeader[];
  body: string;
}

/** `url` as typed in the API tester: "localhost:3000/api" is http, "api.dev/users" https. */
export function withScheme(url: string): string {
  const u = url.trim();
  if (!u || /^[a-z][a-z\d+.-]*:\/\//i.test(u)) return u;
  return `${isLoopbackUrl(`http://${u}`) ? "http" : "https"}://${u}`;
}

const ANSI_C: Record<string, string> = { n: "\n", r: "\r", t: "\t" };

/** Splits a shell command into its arguments: quotes, `\` escapes, $'…' and continued lines. */
function shellSplit(input: string): string[] {
  // Chrome's "Copy as cURL (cmd)" escapes with ^, and starts every quoted argument with ^".
  const text = /\^"|\^\r?\n/.test(input)
    ? input.replace(/\^\r?\n/g, " ").replace(/\^(.)/g, "$1")
    : input;
  const out: string[] = [];
  let cur: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || (c === "$" && text[i + 1] === "'")) {
      const ansi = c === "$";
      cur ??= "";
      for (i += ansi ? 2 : 1; i < text.length && text[i] !== "'"; i++) {
        if (!ansi || text[i] !== "\\") {
          cur += text[i];
          continue;
        }
        const e = text[++i] ?? "";
        const hex = /^(?:u([\da-f]{4})|x([\da-f]{2}))/i.exec(text.slice(i, i + 5));
        if (hex) {
          cur += String.fromCharCode(Number.parseInt(hex[1] ?? hex[2], 16));
          i += hex[0].length - 1;
        } else cur += ANSI_C[e] ?? e;
      }
    } else if (c === '"') {
      cur ??= "";
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\" && /["\\$`]/.test(text[i + 1] ?? "")) i++;
        cur += text[i];
      }
    } else if (c === "\\" || c === "`") {
      // A continued line (` in PowerShell), or one escaped character.
      const eol = /^\r?\n/.exec(text.slice(i + 1));
      if (eol) i += eol[0].length;
      else cur = (cur ?? "") + (text[++i] ?? "");
    } else if (/\s/.test(c)) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else cur = (cur ?? "") + c;
  }
  if (cur !== null) out.push(cur);
  return out;
}

const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];
const DATA = ["-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode"];
/** Options with a value that mean nothing here; any other unknown option is taken as a switch. */
const IGNORED_WITH_VALUE =
  /^(-[ocmwxETKDP]|--(output|cookie-jar|max-time|connect-timeout|write-out|proxy|cert|key|cacert|config|retry|resolve|dump-header|limit-rate|range|max-redirs))$/;

/** A curl command, as DevTools and API docs give it, for the API tester. */
export function parseCurl(input: string): ParsedCurl {
  const args = shellSplit(input.trim());
  if (/^curl(\.exe)?$/i.test(args[0] ?? "")) args.shift();
  let method = "";
  let url = "";
  let query = false;
  const data: string[] = [];
  const form: string[] = [];
  const headers: ApiHeader[] = [];
  const add = (key: string, value: string) =>
    headers.push({ id: crypto.randomUUID(), key, value, enabled: true });
  const has = (key: string) => headers.some((h) => h.key.toLowerCase() === key);

  for (let i = 0; i < args.length; i++) {
    let opt = args[i];
    let glued: string | undefined;
    // -XPOST, -H'Accept: x', --request=POST
    if (/^-[XHdFuAbe]./.test(opt)) [opt, glued] = [opt.slice(0, 2), opt.slice(2)];
    else if (/^--[\w-]+=/.test(opt)) {
      glued = opt.slice(opt.indexOf("=") + 1);
      opt = opt.slice(0, opt.indexOf("="));
    }
    const value = () => glued ?? args[++i] ?? "";

    if (opt === "-X" || opt === "--request") method = value().toUpperCase();
    else if (opt === "-H" || opt === "--header") {
      const v = value();
      const at = v.indexOf(":");
      const key = v.slice(0, at).trim();
      // Nothing here unpacks gzip or brotli, so asking for it would return bytes.
      if (at > 0 && !/^(accept-encoding|content-length)$/i.test(key))
        add(key, v.slice(at + 1).trim());
    } else if (DATA.includes(opt)) data.push(value());
    else if (opt === "--json") {
      data.push(value());
      if (!has("content-type")) add("Content-Type", "application/json");
    } else if (opt === "-F" || opt === "--form") form.push(value());
    else if (opt === "-u" || opt === "--user")
      add(
        "Authorization",
        `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(value())))}`,
      );
    else if (opt === "-A" || opt === "--user-agent") add("User-Agent", value());
    else if (opt === "-b" || opt === "--cookie") add("Cookie", value());
    else if (opt === "-e" || opt === "--referer") add("Referer", value());
    else if (opt === "-I" || opt === "--head") method ||= "HEAD";
    else if (opt === "-G" || opt === "--get") query = true;
    else if (opt === "--url") url = value();
    else if (IGNORED_WITH_VALUE.test(opt)) value();
    else if (!opt.startsWith("-") && !url) url = opt;
  }

  let body = data.join("&");
  if (query && body) {
    url += (url.includes("?") ? "&" : "?") + body;
    body = "";
  } else if (form.length) {
    // ponytail: text fields only; a file (@path) goes as its name.
    const boundary = "zynlex-form-boundary";
    const parts = form.map((f) => {
      const [name, ...rest] = f.split("=");
      return `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${rest.join("=")}\r\n`;
    });
    body = `${parts.join("")}--${boundary}--\r\n`;
    add("Content-Type", `multipart/form-data; boundary=${boundary}`);
  } else if (body && !has("content-type")) {
    add("Content-Type", "application/x-www-form-urlencoded");
  }
  method ||= body ? "POST" : "GET";
  return {
    method: (METHODS.includes(method) ? method : "GET") as HttpMethod,
    url: withScheme(url),
    headers,
    body,
  };
}
