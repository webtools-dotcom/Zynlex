import { describe, expect, it } from "vitest";
import type { LocalServer } from "@/types";
import {
  assignBerths,
  BERTHS,
  harbourServers,
  portsInTrouble,
  SECRETS,
  secretOf,
  skyAt,
} from "./harbour";

const server = (port: number, over: Partial<LocalServer> = {}): LocalServer => ({
  port,
  protocol: "http",
  label: null,
  title: null,
  status: 200,
  isAlive: true,
  lastSeen: null,
  isPinned: false,
  ...over,
});

describe("berths", () => {
  it("keeps a boat where it is when others come and go", () => {
    const a = assignBerths(new Map(), [3000, 5173, 8000]);
    const b = assignBerths(a, [1313, 5173, 8000]);
    expect(b.get(5173)).toBe(a.get(5173));
    expect(b.get(8000)).toBe(a.get(8000));
    expect(b.get(1313)).toBe(a.get(3000)); // the freed berth
    expect(b.has(3000)).toBe(false);
  });

  it("never puts two boats in one berth, and leaves the rest out", () => {
    const ports = Array.from({ length: BERTHS.length + 3 }, (_, i) => 3000 + i);
    const m = assignBerths(new Map(), ports);
    expect(m.size).toBe(BERTHS.length);
    expect(new Set(m.values()).size).toBe(BERTHS.length);
  });
});

it("lists running and pinned servers, pinned and running first", () => {
  const list = harbourServers([
    server(1, { isAlive: false }),
    server(9),
    server(5),
    server(7, { isPinned: true, isAlive: false }),
    server(8, { isPinned: true }),
  ]);
  expect(list.map((s) => s.port)).toEqual([8, 7, 5, 9]);
});

it("finds the ports with errors, on this machine only", () => {
  const none = { errors: 0, warnings: 4, failed: 0 };
  const some = { errors: 1, warnings: 0, failed: 0 };
  const tabs = {
    a: { url: "http://localhost:3000/x" },
    b: { url: "http://localhost:5173/" },
    c: { url: "https://example.com:8000/" },
    d: { url: "http://127.0.0.1/" },
    e: { url: "" },
  };
  const counts = { a: some, b: none, c: some, d: { ...none, failed: 2 }, e: some, gone: some };
  expect([...portsInTrouble(tabs, counts)].sort()).toEqual([3000, 80]);
});

it("has the sun up by day, the moon by night, and both rising from the left", () => {
  expect(skyAt(12)).toMatchObject({ day: 1, night: 0, moon: false, across: 0.5 });
  expect(skyAt(0)).toMatchObject({ day: 0, night: 1, moon: true, across: 0.5 });
  expect(skyAt(6).across).toBe(0);
  expect(skyAt(18).across).toBe(0);
  expect(skyAt(6).dusk).toBeCloseTo(1);
  for (let h = 0; h < 24; h += 0.5) {
    expect(skyAt(h).across).toBeGreaterThanOrEqual(0);
    expect(skyAt(h).across).toBeLessThan(1);
  }
});

it("hides a different thing every day of the week, the same all day", () => {
  const day = (d: number, h: number) => secretOf(new Date(2027, 0, d, h));
  expect(new Set([1, 2, 3, 4, 5, 6, 7].map((d) => day(d, 12).id)).size).toBe(SECRETS.length);
  expect(day(1, 0)).toEqual(day(1, 23));
  expect(day(1, 12).x).not.toBe(day(2, 12).x);
});
