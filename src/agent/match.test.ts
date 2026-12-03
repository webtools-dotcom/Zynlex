// The same cases as net.rs's mock_matching, glob_matching and glob_anchors_the_last_segment.
import { describe, expect, it } from "vitest";
import { findMock, headersFor, urlMatches } from "@/agent/match";

const mock = (pattern: string, method: string, enabled = true) => ({ pattern, method, enabled });

describe("findMock", () => {
  it("picks the first matching enabled rule", () => {
    const rules = [mock("localhost:8000/api/users", "GET"), mock("*/api/*", "")];
    expect(findMock(rules, "get", "http://localhost:8000/api/users")?.method).toBe("GET");
    expect(findMock(rules, "POST", "http://localhost:8000/api/users")?.method).toBe("");
    expect(findMock(rules, "GET", "http://localhost:8000/index.html")).toBeUndefined();
    // A catch-all would replace the page itself — never matches.
    expect(findMock([mock("", ""), mock(" * ", "")], "GET", "http://x/")).toBeUndefined();
    expect(findMock([mock("*/api/*", "", false)], "GET", "http://x/api/y")).toBeUndefined();
  });
});

describe("urlMatches", () => {
  it("globs and prefixes", () => {
    expect(urlMatches("*", "http://localhost:3000/")).toBe(true);
    expect(urlMatches("", "http://localhost:3000/")).toBe(true);
    expect(urlMatches("  *  ", "http://localhost:3000/")).toBe(true);
    expect(urlMatches("localhost:3000/*", "http://localhost:3000/api/x")).toBe(true);
    expect(urlMatches("*/api/*", "http://localhost:3000/api/x")).toBe(true);
    expect(urlMatches("HTTP://LOCALHOST*", "http://localhost:3000/")).toBe(true);
    expect(urlMatches("http://localhost:3000/api", "http://localhost:3000/api")).toBe(true);
    expect(urlMatches("http://localhost:3000/api", "http://localhost:3000/api/x")).toBe(true);
    expect(urlMatches("localhost:5000", "http://localhost:5000/api")).toBe(true);
    expect(urlMatches("localhost:3000/*", "http://example.com/")).toBe(false);
    expect(urlMatches("*/api", "http://localhost:3000/api/x")).toBe(false);
    expect(urlMatches("localhost:5000", "https://evil.com/?next=localhost:5000")).toBe(false);
  });

  it("anchors the last segment", () => {
    expect(urlMatches("*a", "abca")).toBe(true);
    expect(urlMatches("*/api", "http://x/api/api")).toBe(true);
    expect(urlMatches("*api.example.com*", "https://staging.api.example.com/v1")).toBe(true);
    expect(urlMatches("a*c", "abc")).toBe(true);
    expect(urlMatches("a*c", "abxyzc")).toBe(true);
    expect(urlMatches("a*c", "abcd")).toBe(false);
    expect(urlMatches("a*a", "aa")).toBe(true);
    expect(urlMatches("a*a", "a")).toBe(false);
    expect(urlMatches("**", "http://localhost:3000/")).toBe(true);
    expect(urlMatches("*/api/*/users", "http://x/api/v2/users")).toBe(true);
    expect(urlMatches("*/api/*/users", "http://x/users/v2/api")).toBe(false);
  });
});

describe("headersFor", () => {
  it("lists enabled matching rules in order", () => {
    const rules = [
      { id: "1", pattern: "*/api/*", name: "X-A", value: "1", enabled: true },
      { id: "2", pattern: "*/other/*", name: "X-B", value: "2", enabled: true },
      { id: "3", pattern: "*/api/*", name: "X-C", value: "3", enabled: false },
    ];
    expect(headersFor(rules, "http://localhost/api/x")).toEqual([["X-A", "1"]]);
  });
});
