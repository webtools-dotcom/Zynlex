import { describe, expect, it } from "vitest";
import { entryToCurl } from "./networkCopy";
import { parseCurl, withScheme } from "./curl";

const head = (c: ReturnType<typeof parseCurl>) => c.headers.map((h) => `${h.key}: ${h.value}`);

describe("parseCurl", () => {
  it("reads what Chrome copies, over several lines", () => {
    const c = parseCurl(
      "curl 'https://api.dev/users?a=1' \\\n  -H 'accept: */*' \\\n  -H 'accept-encoding: gzip' \\\n  --data-raw $'{\"n\":\"it\\'s\\\\u0021\"}' \\\n  --compressed",
    );
    expect(c.url).toBe("https://api.dev/users?a=1");
    expect(c.method).toBe("POST");
    expect(c.body).toBe('{"n":"it\'s\\u0021"}');
    expect(head(c)).toEqual(["accept: */*", "Content-Type: application/x-www-form-urlencoded"]);
  });

  it("reads the cmd form", () => {
    const c = parseCurl(
      'curl ^"https://api.dev/x^" ^\r\n  -H ^"content-type: application/json^" ^\r\n  --data-raw ^"^{^\\^"a^\\^":1^}^"',
    );
    expect(c.url).toBe("https://api.dev/x");
    expect(c.body).toBe('{"a":1}');
  });

  it("knows the usual options, wherever the URL is", () => {
    const c = parseCurl("curl -sSL -XPUT -u user:pässword -o out.json localhost:3000/a -d a=1 -d b=2");
    expect([c.method, c.url, c.body]).toEqual(["PUT", "http://localhost:3000/a", "a=1&b=2"]);
    expect(head(c)[0]).toBe("Authorization: Basic dXNlcjpww6Rzc3dvcmQ=");
    expect(parseCurl("curl -G https://a.dev -d q=1").url).toBe("https://a.dev?q=1");
    expect(parseCurl("curl -I https://a.dev").method).toBe("HEAD");
    expect(parseCurl("curl --compressed https://a.dev").url).toBe("https://a.dev");
  });

  it("reads back what the Network panel copies", () => {
    const body = '{"name":"it\'s $5","a":"\\n"}';
    const c = parseCurl(
      entryToCurl({
        method: "PATCH",
        url: "http://localhost:3000/a?b=1&c=2",
        requestHeaders: [["Content-Type", "application/json"]],
        requestBody: body,
      }),
    );
    expect([c.method, c.url, c.body]).toEqual(["PATCH", "http://localhost:3000/a?b=1&c=2", body]);
    expect(head(c)).toEqual(["Content-Type: application/json"]);
  });
});

it("adds the scheme a typed address leaves out", () => {
  expect(withScheme("localhost:3000/api")).toBe("http://localhost:3000/api");
  expect(withScheme("api.dev/users")).toBe("https://api.dev/users");
  expect(withScheme("http://a.dev")).toBe("http://a.dev");
});
