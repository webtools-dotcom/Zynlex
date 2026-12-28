import { useState, useEffect, useCallback, useRef, Suspense, lazy } from "react";
import {
  Activity,
  Binary,
  Bookmark,
  Bot,
  ChevronDown,
  ChevronLeft,
  Clock,
  Code2,
  Download,
  FlaskConical,
  Ghost,
  Globe,
  KeyRound,
  MonitorSmartphone,
  Pin,
  RefreshCw,
  Search,
  Settings,
  Shield,
  TerminalSquare,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui";
import { useWorkspacesStore } from "@/stores/workspaces";
import { useServersStore } from "@/stores/servers";
import { useTabsStore } from "@/stores/tabs";
import { useNetworkStore } from "@/stores/network";
import { useConsoleStore } from "@/stores/console";
import { useMocksStore } from "@/stores/mocks";
import { useAgentStore } from "@/stores/agent";
import { useKeybindingsStore } from "@/stores/keybindings";
import { chordLabel, COMMANDS_BY_ID, keysFor } from "@/lib/commands";
import { WorkspaceSwitcher } from "@/components/sidebar/WorkspaceSwitcher";
import { scanPortsOnce } from "@/hooks/usePortScanner";
import { openTab } from "@/lib/tabActions";
import { ViewportControlsPanel } from "@/components/panels/ViewportPanel";
import { getLiveWorkspaceActiveTabId } from "@/lib/workspaceTabs";
import { useActiveTabId } from "@/hooks/useActiveScope";
import type { PanelId } from "@/types";

const BookmarksPanel = lazy(() => import("@/components/sidebar/BookmarksPanel"));
const ApiTesterPanel = lazy(() => import("@/components/sidebar/ApiTesterPanel"));
const HistoryPanel = lazy(() =>
  import("@/components/sidebar/HistoryPanel").then((m) => ({ default: m.HistoryPanel })),
);
const NetworkPanel = lazy(() =>
  import("@/components/panels/NetworkPanel").then((m) => ({ default: m.NetworkPanel })),
);
const ConsolePanel = lazy(() =>
  import("@/components/panels/ConsolePanel").then((m) => ({ default: m.ConsolePanel })),
);
const JwtDecoder = lazy(() =>
  import("@/components/panels/JwtDecoder").then((m) => ({ default: m.JwtDecoder })),
);
const Base64Tool = lazy(() =>
  import("@/components/panels/Base64Tool").then((m) => ({ default: m.Base64Tool })),
);
const InspectorPanel = lazy(() =>
  import("@/components/panels/InspectorPanel").then((m) => ({ default: m.InspectorPanel })),
);
const UserAgentPanel = lazy(() =>
  import("@/components/panels/UserAgentPanel").then((m) => ({ default: m.UserAgentPanel })),
);
const HeadersPanel = lazy(() =>
  import("@/components/panels/HeadersPanel").then((m) => ({ default: m.HeadersPanel })),
);
const MocksPanel = lazy(() =>
  import("@/components/panels/MocksPanel").then((m) => ({ default: m.MocksPanel })),
);
const AgentActivityPanel = lazy(() =>
  import("@/components/panels/AgentActivityPanel").then((m) => ({
    default: m.AgentActivityPanel,
  })),
);
const DownloadsPanel = lazy(() =>
  import("@/components/sidebar/DownloadsPanel").then((m) => ({ default: m.DownloadsPanel })),
);
interface Tool {
  id: PanelId;
  Icon: React.ElementType;
  label: string;
}

const TOOLS: Tool[] = [
  { id: "network", Icon: Activity, label: "Network" },
  { id: "console", Icon: TerminalSquare, label: "Console" },
  { id: "inspector", Icon: FlaskConical, label: "Inspector" },
  { id: "api", Icon: Code2, label: "API tester" },
  { id: "mocks", Icon: Ghost, label: "Mocks" },
  { id: "viewport", Icon: MonitorSmartphone, label: "Viewports" },
  { id: "agent", Icon: Bot, label: "Agent" },
];

const MORE_TOOLS: Tool[] = [
  { id: "bookmarks", Icon: Bookmark, label: "Bookmarks" },
  { id: "history", Icon: Clock, label: "History" },
  { id: "downloads", Icon: Download, label: "Downloads" },
  { id: "headers", Icon: Shield, label: "Request headers" },
  { id: "ua", Icon: Globe, label: "User agent" },
  { id: "jwt", Icon: KeyRound, label: "JWT decoder" },
  { id: "base64", Icon: Binary, label: "Base64" },
];

const row =
  "w-full h-8 px-2.5 flex items-center gap-2.5 rounded-md text-left text-sm text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-text-primary)]";

/** The number beside a tool; its own component so a busy page re-renders one row. */
function ToolCount({ id }: { id: PanelId }) {
  const wsId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const tabId = useActiveTabId() ?? "";
  const requests = useNetworkStore((s) => s.entriesByTab[tabId]?.length ?? 0);
  // Same sum as the badge on the tab.
  const problems = useConsoleStore((s) => {
    const counts = s.countsByTab[tabId];
    return counts ? counts.errors + counts.failed : 0;
  });
  const mocks = useMocksStore((s) => s.rulesByWs[wsId]?.filter((r) => r.enabled).length ?? 0);
  const agents = useAgentStore((s) => s.clients.length);

  if (id === "agent") {
    return agents ? (
      <span
        role="img"
        aria-label="Connected"
        title="Connected"
        className="w-[7px] h-[7px] rounded-full bg-[var(--color-live)]"
      />
    ) : null;
  }
  const count = { network: requests, console: problems, mocks }[id as string] ?? 0;
  if (!count) return null;
  return (
    <span
      className={cn(
        "font-mono text-xs",
        id === "console" ? "text-[var(--color-console-error)]" : "text-[var(--color-text-muted)]",
      )}
    >
      {count}
    </span>
  );
}

function ToolRow({ tool: { id, Icon, label } }: { tool: Tool }) {
  return (
    <button type="button" onClick={() => useUIStore.getState().setActivePanel(id)} className={row}>
      <Icon size={15} strokeWidth={1.6} className="text-[var(--color-text-muted)]" />
      <span className="flex-1 min-w-0 truncate">{label}</span>
      <ToolCount id={id} />
    </button>
  );
}

/** A command as a row, with the shortcut it has now. */
function CommandRow({
  id,
  label,
  Icon,
}: {
  id: "palette.open" | "settings.toggle";
  label: string;
  Icon: React.ElementType;
}) {
  const overrides = useKeybindingsStore((s) => s.overrides);
  const cmd = COMMANDS_BY_ID.get(id);
  if (!cmd) return null;
  const chord = keysFor(cmd, overrides)[0];
  return (
    <button type="button" onClick={() => void cmd.run()} className={row}>
      <Icon size={15} strokeWidth={1.6} className="text-[var(--color-text-muted)]" />
      <span className="flex-1 min-w-0 truncate">{label}</span>
      {chord && (
        <span className="font-mono text-xs text-[var(--color-text-disabled)]">
          {chordLabel(chord).join(" ")}
        </span>
      )}
    </button>
  );
}

/** What the sidebar shows when no tool is open: servers, then every tool by name. */
function SidebarHome() {
  const [more, setMore] = useState(false);
  return (
    <>
      <LiveServers />
      <div className="mx-4 my-2 h-px bg-[var(--color-border-subtle)]" />
      <nav aria-label="Tools" className="px-2 pb-2">
        {TOOLS.map((tool) => (
          <ToolRow key={tool.id} tool={tool} />
        ))}
        <button
          type="button"
          onClick={() => setMore(!more)}
          aria-expanded={more}
          className={cn(row, "text-[var(--color-text-muted)]")}
        >
          <ChevronDown
            size={15}
            strokeWidth={1.6}
            className={cn("transition-transform", more && "rotate-180")}
          />
          {more ? "Fewer tools" : "More tools"}
        </button>
        {more && MORE_TOOLS.map((tool) => <ToolRow key={tool.id} tool={tool} />)}
      </nav>
    </>
  );
}

function LiveServers() {
  const { servers, isScanning, lastScanAt } = useServersStore();
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const [, setTick] = useState(0);

  // Force re-render every 30s so "Xs ago" timestamps stay current
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const sorted = [...servers].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.isAlive !== b.isAlive) return a.isAlive ? -1 : 1;
    return a.port - b.port;
  });

  const visible = sorted.filter(
    (s) => s.isPinned || s.isAlive || (s.lastSeen && Date.now() - s.lastSeen < 60 * 60 * 1000),
  );

  function openServer(server: (typeof servers)[number]) {
    openTab(
      {
        url: `${server.protocol}://localhost:${server.port}`,
        title: server.label ?? server.title ?? `localhost:${server.port}`,
      },
      { wsId: activeWorkspaceId },
    );
  }

  return (
    <div className="px-2 pt-2">
      <div className="h-7 pl-2.5 pr-1 flex items-center justify-between">
        <p className="text-xs text-[var(--color-text-muted)]">Live servers</p>
        <button
          type="button"
          onClick={() => void scanPortsOnce()}
          disabled={isScanning}
          title={
            lastScanAt
              ? `Rescan ports (last scan ${Math.round((Date.now() - lastScanAt) / 1000)}s ago)`
              : "Rescan ports"
          }
          aria-label="Rescan ports"
          className={cn(
            "w-6 h-6 flex items-center justify-center rounded-sm transition-colors text-[var(--color-text-disabled)]",
            isScanning
              ? "cursor-not-allowed"
              : "hover:text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]",
          )}
        >
          <RefreshCw size={12} className={isScanning ? "animate-spin" : ""} />
        </button>
      </div>

      {visible.length === 0 ? (
        <p className="px-2.5 py-1.5 text-xs text-[var(--color-text-disabled)]">
          {isScanning ? "Looking for servers…" : "None running. Start one and it shows up here."}
        </p>
      ) : (
        visible.map((server) => (
          <button
            key={server.port}
            type="button"
            onClick={() => openServer(server)}
            title={`Open ${server.protocol}://localhost:${server.port}${server.isAlive ? "" : " (stopped)"}`}
            className={row}
          >
            {/* Liveness dot — the signature */}
            <span
              className="w-[7px] h-[7px] mx-1 rounded-full shrink-0"
              style={{
                backgroundColor: server.isAlive
                  ? "var(--color-live)"
                  : "var(--color-text-disabled)",
                // Steady on purpose: pulsing it repainted the window at 60 Hz, over
                // half a core for as long as any server ran.
                boxShadow: server.isAlive ? "0 0 6px var(--color-live-glow)" : "none",
              }}
            />
            <span className="flex-1 min-w-0 truncate">
              {server.label ?? server.title ?? "localhost"}
            </span>
            {server.isPinned && <Pin size={11} className="shrink-0 text-[var(--color-accent)]" />}
            <span className="font-mono text-xs text-[var(--color-text-muted)]">:{server.port}</span>
          </button>
        ))
      )}
    </div>
  );
}

function PanelSkeleton() {
  return (
    <div className="animate-pulse p-4 space-y-3 zynlex-panel-enter">
      <div className="h-4 bg-[var(--color-hover)] rounded w-1/3" />
      <div className="h-4 bg-[var(--color-hover)] rounded w-2/3" />
      <div className="h-4 bg-[var(--color-hover)] rounded w-1/2" />
    </div>
  );
}

export function Sidebar() {
  // Atomic selectors, not a whole-store destructure: this component re-renders
  // on every mousemove while the sidebar is being dragged (setSidebarWidth
  // writes sidebarWidth on each move), so any unrelated ui-store field change
  // used to cost a re-render here too.
  const sidebarOpen = useUIStore((s) => s.sidebarOpen);
  const sidebarWidth = useUIStore((s) => s.sidebarWidth);
  const activePanel = useUIStore((s) => s.activePanel);
  const setSidebarWidth = useUIStore((s) => s.setSidebarWidth);
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const tabs = useTabsStore((s) => s.tabs);

  const ws = workspaces[activeWorkspaceId];
  const activeTabId = getLiveWorkspaceActiveTabId(ws, tabs);
  // "servers" is the sidebar's home, and so is no panel at all.
  const tool = [...TOOLS, ...MORE_TOOLS].find((t) => t.id === activePanel);

  const [resizing, setResizing] = useState(false);
  const dragStartRef = useRef({ x: 0, width: 0 });

  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragStartRef.current = { x: e.clientX, width: sidebarWidth };
      setResizing(true);
    },
    [sidebarWidth],
  );

  useEffect(() => {
    if (!resizing) return;
    document.body.style.cursor = "col-resize";
    const handleMouseMove = (e: MouseEvent) => {
      const { x, width } = dragStartRef.current;
      setSidebarWidth(width + (e.clientX - x));
    };
    const handleMouseUp = () => setResizing(false);
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [resizing, setSidebarWidth]);

  return (
    <div
      className="relative flex flex-col flex-shrink-0 border-r overflow-hidden"
      style={{
        // No width transition: the webview has no equivalent animation and only
        // syncs bounds once the width settles, so an animated sidebar visibly slid
        // while the page snapped at the end. Snapping both together reads as more
        // solid than animating one side of a two-part layout.
        width: sidebarOpen ? sidebarWidth : 0,
        borderColor: "var(--color-border-subtle)",
      }}
    >
      {tool ? (
        <button
          type="button"
          onClick={() => useUIStore.getState().setActivePanel("servers")}
          title="Back to all tools"
          className="h-8 mx-2 mt-2 mb-1 px-1.5 flex items-center gap-1.5 flex-shrink-0 rounded-md text-left text-sm font-medium text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-hover)]"
        >
          <ChevronLeft size={15} className="text-[var(--color-text-muted)]" />
          {tool.label}
        </button>
      ) : (
        <WorkspaceSwitcher />
      )}

      <div key={activePanel} className="flex-1 min-h-0 overflow-y-auto zynlex-panel-enter">
        {!tool && <SidebarHome />}
        <Suspense fallback={<PanelSkeleton />}>
          {activePanel === "bookmarks" && <BookmarksPanel />}
          {activePanel === "history" && <HistoryPanel />}
          {activePanel === "downloads" && <DownloadsPanel />}
          {activePanel === "network" && <NetworkPanel key={activeTabId ?? "none"} />}
          {activePanel === "console" && <ConsolePanel />}
          {activePanel === "inspector" && <InspectorPanel />}
          {activePanel === "api" && <ApiTesterPanel />}
          {activePanel === "jwt" && <JwtDecoder />}
          {activePanel === "base64" && <Base64Tool />}
          {activePanel === "ua" && <UserAgentPanel />}
          {activePanel === "headers" && <HeadersPanel />}
          {activePanel === "mocks" && <MocksPanel />}
          {activePanel === "viewport" && <ViewportControlsPanel />}
          {activePanel === "agent" && <AgentActivityPanel />}
        </Suspense>
      </div>

      {!tool && (
        <div className="px-2 pb-2 pt-1 flex-shrink-0">
          <CommandRow id="palette.open" label="Search everything" Icon={Search} />
          <CommandRow id="settings.toggle" label="Settings" Icon={Settings} />
        </div>
      )}

      {/* Resize handle */}
      {sidebarOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          tabIndex={0}
          onMouseDown={handleDragStart}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") setSidebarWidth(sidebarWidth - 16);
            else if (e.key === "ArrowRight") setSidebarWidth(sidebarWidth + 16);
            else return;
            e.preventDefault();
          }}
          // 8px, not 4: one pixel past a 4px handle lands on the page webview.
          className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-[var(--color-accent-dim)] focus:bg-[var(--color-accent-dim)] outline-none"
        />
      )}
    </div>
  );
}
