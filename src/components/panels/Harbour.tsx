/**
 * The home page's harbour: every dev server is a boat, named and clickable.
 * With none running it is a lighthouse and quiet water. `children` is the text
 * and search box in the top left corner.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  assignBerths,
  BERTHS,
  harbourServers,
  portsInTrouble,
  SECRETS,
  secretOf,
} from "@/lib/harbour";
import { useAgentActivityStore } from "@/stores/agentActivity";
import { useConsoleStore } from "@/stores/console";
import { useHarbourStore } from "@/stores/harbour";
import { useServersStore } from "@/stores/servers";
import { useTabsStore } from "@/stores/tabs";
import { useUIStore } from "@/stores/ui";
import { cn } from "@/lib/utils";
import {
  type Boat,
  createHarbourScene,
  type HarbourScene,
  sceneScale,
  seaPoint,
} from "./harbourScene";

/** An agent counts as out on the water this long after its last call. */
const AGENT_AWAY_MS = 60_000;
const agentIsOut = () => {
  const last = useAgentActivityStore.getState().calls[0];
  return !!last && Date.now() - last.at < AGENT_AWAY_MS;
};

function headline(running: number, inTrouble: string | null): string {
  if (inTrouble) return `${inTrouble} sent up a flare.`;
  if (running === 1) return "One boat in port.";
  if (running > 1) return `${running} boats in port.`;
  const hour = new Date().getHours();
  if (hour < 5 || hour >= 19) return "Quiet water tonight.";
  return hour < 12 ? "Good morning. Calm sea." : "Calm sea today.";
}

interface HarbourProps {
  onOpen: (port: number, protocol: "http" | "https") => void;
  children: ReactNode;
}

export function Harbour({ onOpen, children }: HarbourProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HarbourScene | null>(null);
  const berthsRef = useRef(new Map<number, number>());
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [secret] = useState(() => secretOf(new Date()));

  const servers = harbourServers(useServersStore((s) => s.servers));
  const tabs = useTabsStore((s) => s.tabs);
  const counts = useConsoleStore((s) => s.countsByTab);
  const { found, foundOn } = useHarbourStore();

  const trouble = portsInTrouble(tabs, counts);
  berthsRef.current = assignBerths(
    berthsRef.current,
    servers.map((s) => s.port),
  );
  const boats = servers.flatMap((server) => {
    const berth = berthsRef.current.get(server.port);
    if (berth === undefined) return [];
    return [{ server, berth, alive: server.isAlive, trouble: trouble.has(server.port) }];
  });
  const nameOf = (s: (typeof servers)[number]) => s.label ?? s.title ?? "localhost";
  const flare = servers.find((s) => s.isAlive && trouble.has(s.port));
  const running = servers.filter((s) => s.isAlive).length;
  const atSea = servers.length - boats.length;
  const foundToday = foundOn === new Date().toDateString();

  // biome-ignore lint/correctness/useExhaustiveDependencies: made once; the effect below keeps it up to date
  useEffect(() => {
    const host = hostRef.current;
    const text = textRef.current;
    if (!host || !text) return;
    const scene = createHarbourScene(host, {
      boats: boats satisfies Boat[],
      secret,
      agent: agentIsOut,
      onFound: () => {
        const h = useHarbourStore.getState();
        if (h.foundOn !== new Date().toDateString()) h.find(secret.id);
      },
      quiet: { width: 0, height: 0 },
    });
    sceneRef.current = scene;
    const sizes = new ResizeObserver(() => {
      setSize({ width: host.clientWidth, height: host.clientHeight });
      scene.set({
        quiet: {
          width: text.offsetLeft + text.offsetWidth,
          height: text.offsetTop + text.offsetHeight,
        },
      });
    });
    sizes.observe(host);
    sizes.observe(text);
    // An agent's call starts the rowing even while the window is in the background.
    const stop = useAgentActivityStore.subscribe(() => scene.set({}));
    return () => {
      stop();
      sizes.disconnect();
      scene.destroy();
      sceneRef.current = null;
    };
  }, []);

  const key = boats.map((b) => `${b.berth}${b.alive}${b.trouble}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: key stands for boats, a new array each render
  useEffect(() => {
    sceneRef.current?.set({ boats });
  }, [key]);

  const scale = sceneScale(size.width, size.height);

  return (
    <div ref={hostRef} className="relative w-full h-full overflow-hidden pointer-events-auto">
      <div ref={textRef} className="absolute left-8 top-8 z-20 w-[380px] max-w-[calc(100%-4rem)]">
        <h1 className="text-[1.5rem] leading-tight font-medium tracking-[-0.02em] text-[var(--color-text-primary)] mb-4">
          {headline(running, flare ? nameOf(flare) : null)}
        </h1>
        {children}
      </div>

      {size.width > 0 &&
        boats.map(({ server, berth, alive, trouble }) => {
          const at = seaPoint(size.width, size.height, BERTHS[berth]);
          const boat = 24 * BERTHS[berth].size * scale;
          const address = `localhost:${server.port}`;
          const status = !alive ? ", not running" : trouble ? ", has errors" : "";
          return (
            <button
              key={server.port}
              type="button"
              onClick={() => onOpen(server.port, server.protocol)}
              title={`${nameOf(server)} · ${address}${status}`}
              aria-label={`${nameOf(server)}, ${address}${status}`}
              className="group absolute z-10 flex flex-col items-center -translate-x-1/2"
              style={{
                left: at.left,
                top: at.top - boat,
                minWidth: boat,
                paddingTop: boat + scale * 3,
              }}
            >
              <span
                className={cn(
                  "flex gap-1.5 max-w-[180px] px-1.5 rounded text-xs whitespace-nowrap bg-[var(--color-base)] transition-colors group-hover:bg-[var(--color-active)]",
                  alive ? "text-[var(--color-text-primary)]" : "text-[var(--color-text-disabled)]",
                )}
              >
                <span className="truncate">{nameOf(server)}</span>
                <span className="font-mono text-[var(--color-text-muted)]">:{server.port}</span>
              </span>
            </button>
          );
        })}

      <div className="absolute left-8 bottom-4 z-20 flex gap-2 text-xs text-[var(--color-text-muted)]">
        <span aria-live="polite" className="px-1.5 rounded bg-[var(--color-base)]">
          {foundToday
            ? `You found ${secret.name}. ${found.length} of ${SECRETS.length}.`
            : "Something is hiding in the water today."}
        </span>
        {atSea > 0 && (
          <button
            type="button"
            onClick={() => {
              useUIStore.getState().setActivePanel("servers");
              useUIStore.getState().setSidebarOpen(true);
            }}
            className="px-1.5 rounded bg-[var(--color-base)] hover:text-[var(--color-text-primary)] transition-colors"
          >
            {atSea} more in the sidebar
          </button>
        )}
      </div>
    </div>
  );
}
