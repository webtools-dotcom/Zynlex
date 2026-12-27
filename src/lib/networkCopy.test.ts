import { describe, expect, it } from "vitest";
import { entryToCurl, entryToFetch } from "./networkCopy";

const post = {
  method: "POST",
  url: "https://example.com/api",
  requestHeaders: [
    ["Content-Type", "application/json"],
    ["Content-Length", "7"],
    ["Cookie", "session=abc"],
  ] as [string, string][],
  requestBody: '{"a":"it\'s"}',
};

describe("copying a request", () => {
  it("as cURL: what was sent, not what came back", () => {
    expect(entryToCurl(post)).toBe(
      `curl 'https://example.com/api' -H 'Content-Type: application/json' -H 'Cookie: session=abc' --data-raw '{"a":"it'\\''s"}'`,
    );
    expect(entryToCurl({ method: "GET", url: "https://a.dev" })).toBe("curl 'https://a.dev'");
    expect(entryToCurl({ method: "DELETE", url: "https://a.dev" })).toContain("-X DELETE");
  });

  it("as fetch(): code that runs, with the body as a string", () => {
    const code = entryToFetch(post);
    const [url, init] = new Function(
      `const fetch = (...a) => a; return ${code.replace("await ", "")}`,
    )();
    expect(url).toBe(post.url);
    expect(init.body).toBe(post.requestBody);
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });
});
