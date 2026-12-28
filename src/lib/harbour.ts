/**
 * What the harbour on the home page shows, worked out from real state: which
 * server lies where, which boats send up a flare, the light for the time of
 * day, and what hides in the water today. Drawing is in
 * components/panels/harbourScene.ts.
 */
import { hostOf, isLoopbackUrl } from "@/lib/url";
import type { ConsoleCounts } from "@/agent/logs";
import type { LocalServer, Tab } from "@/types";

/** Berths: x as a share of the width, y as a share of the sea's height (0 horizon), size. */
export const BERTHS = [
  { x: 0.44, y: 0.27, size: 1 },
  { x: 0.2, y: 0.45, size: 1.25 },
  { x: 0.6, y: 0.56, size: 1.4 },
  { x: 0.33, y: 0.12, size: 0.75 },
  { x: 0.08, y: 0.2, size: 0.85 },
  { x: 0.42, y: 0.74, size: 1.6 },
] as const;

/** Port → berth. A server keeps its berth while it is here, so boats never swap places. */
export function assignBerths(prev: Map<number, number>, ports: number[]): Map<number, number> {
  const next = new Map<number, number>();
  for (const p of ports) {
    const berth = prev.get(p);
    if (berth !== undefined) next.set(p, berth);
  }
  const taken = new Set(next.values());
  for (const p of ports) {
    if (next.has(p)) continue;
    const free = BERTHS.findIndex((_, i) => !taken.has(i));
    if (free < 0) break;
    taken.add(free);
    next.set(p, free);
  }
  return next;
}

/** Running servers and pinned ones, pinned and running first. */
export function harbourServers(servers: LocalServer[]): LocalServer[] {
  return servers
    .filter((s) => s.isPinned || s.isAlive)
    .sort(
      (a, b) =>
        Number(b.isPinned) - Number(a.isPinned) ||
        Number(b.isAlive) - Number(a.isAlive) ||
        a.port - b.port,
    );
}

/** The ports whose open tabs have console errors or failed requests. */
export function portsInTrouble(
  tabs: Record<string, Pick<Tab, "url">>,
  counts: Record<string, ConsoleCounts>,
): Set<number> {
  const out = new Set<number>();
  for (const [id, c] of Object.entries(counts)) {
    const url = tabs[id]?.url;
    if (!url || c.errors + c.failed === 0 || !isLoopbackUrl(url) || !hostOf(url)) continue;
    const u = new URL(url);
    out.add(Number(u.port) || (u.protocol === "https:" ? 443 : 80));
  }
  return out;
}

export interface Sky {
  day: number;
  /** 1 while the sun is on the horizon. */
  dusk: number;
  night: number;
  moon: boolean;
  /** Where the sun or moon is on its way across, 0..1, and how high, 0..1. */
  across: number;
  up: number;
}

/**
 * `hour` 0..24.
 * ponytail: the sun rises at 6 and sets at 18 everywhere; real times need a location.
 */
export function skyAt(hour: number): Sky {
  const alt = Math.sin(((hour - 6) / 12) * Math.PI);
  const day = Math.max(0, Math.min(1, alt * 2.2 + 0.1));
  const moon = hour < 6 || hour >= 18;
  return {
    day,
    dusk: Math.exp(-((alt / 0.28) ** 2)),
    night: 1 - Math.min(1, day * 1.6),
    moon,
    across: ((((hour + (moon ? 6 : -6)) % 24) + 24) % 24) / 12,
    up: Math.abs(alt),
  };
}

export const SECRETS = [
  { id: "whale", name: "a whale" },
  { id: "duck", name: "the rubber duck. It has heard about your bug" },
  { id: "bottle", name: "a message in a bottle. It says: works on my machine" },
  { id: "serpent", name: "a sea serpent" },
  { id: "buoy", name: "buoy 404. Nothing else was found here" },
  { id: "ghost", name: "a ghost ship: a server somebody never stopped" },
  { id: "shark", name: "a shark. It only wants to review your code" },
] as const;

export type SecretId = (typeof SECRETS)[number]["id"];

/** Clear water between the berths. */
const HIDEOUTS = [
  { x: 0.09, y: 0.72 },
  { x: 0.3, y: 0.62 },
  { x: 0.62, y: 0.17 },
  { x: 0.72, y: 0.86 },
  { x: 0.24, y: 0.88 },
] as const;

/** One a day, in local time, each in turn, somewhere other than yesterday. */
export function secretOf(date: Date) {
  const day = Math.floor((date.getTime() - date.getTimezoneOffset() * 60_000) / 86_400_000);
  return { ...SECRETS[day % SECRETS.length], ...HIDEOUTS[day % HIDEOUTS.length] };
}
