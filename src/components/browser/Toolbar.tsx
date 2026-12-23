import { useState, useEffect, useRef, useCallback } from "react";
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  X,
  MoreHorizontal,
  MonitorSmartphone,
  PanelLeft,
  Star,
  Lock,
  ShieldAlert,
  TerminalSquare,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useWorkspacesStore } from "@/stores/workspaces";
import { useTabsStore } from "@/stores/tabs";
import { useServersStore } from "@/stores/servers";
import { useSettingsStore } from "@/stores/settings";
import { useUIStore, useViewportMode } from "@/stores/ui";
import { useBookmarksStore } from "@/stores/bookmarks";
import { getLiveWorkspaceActiveTab } from "@/lib/workspaceTabs";
import { toggleBookmarkForActiveTab } from "@/lib/bookmarkAction";
import { resolveInput } from "@/lib/url";
import { focusAppWebview } from "@/services/browser";
import { UpdateButton } from "@/components/browser/UpdateButton";
import { allCommands, chordLabel, keysFor } from "@/lib/commands";
import { ShieldButton } from "@/components/browser/ShieldButton";
import { EnvSwitcher } from "@/components/browser/EnvSwitcher";
import { matchEnv } from "@/lib/envSwitch";
import { useEnvironmentsStore } from "@/stores/environments";
import { useKeybindingsStore } from "@/stores/keybindings";
import { useSnippetsStore } from "@/stores/snippets";

/** Commands the user pinned in Settings → Shortcuts, as icon buttons. */
function PinnedCommands() {
  const pinned = useKeybindingsStore((s) => s.pinned);
  const overrides = useKeybindingsStore((s) => s.overrides);
  const commands = allCommands(useSnippetsStore((s) => s.snippets));
  return pinned.map((id) => {
    const cmd = commands.find((c) => c.id === id);
    if (!cmd) return null;
    const Icon = cmd.icon ?? TerminalSquare;
    const keys = keysFor(cmd, overrides);
    const title = keys.length ? `${cmd.title} (${chordLabel(keys[0]).join("+")})` : cmd.title;
    return (
      <button
        key={id}
        onClick={() => cmd.run()}
        title={title}
        aria-label={cmd.title}
        className="w-8 h-8 flex items-center justify-center rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-hover)] transition-colors"
      >
        <Icon size={16} strokeWidth={1.6} />
      </button>
    );
  });
}

/** Localhost in all its spellings. */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/;

function parsed(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * What kind of page this is, from the URL's scheme alone (no certificate
 * inspection). Dev servers are http by nature, so they get a dot, lit while
 * the port scanner sees the server up, rather than a "Not secure" scolding.
 */
function PageKind({ url }: { url: string }) {
  const u = parsed(url);
  const alive = useServersStore((s) =>
    s.servers.some((v) => v.isAlive && String(v.port) === u?.port),
  );
  if (!u || !/^https?:$/.test(u.protocol)) return null;
  if (LOCAL_HOST.test(u.hostname)) {
    const label = alive ? "Local dev server, running" : "Local dev server";
    return (
      <span
        role="img"
        title={label}
        aria-label={label}
        className="w-[7px] h-[7px] mx-0.5 rounded-full shrink-0"
        style={{ background: alive ? "var(--color-live)" : "var(--color-text-disabled)" }}
      />
    );
  }
  const secure = u.protocol === "https:";
  const Icon = secure ? Lock : ShieldAlert;
  const label = secure ? "Secure (HTTPS)" : "Not secure";
  return (
    <span
      role="img"
      title={label}
      aria-label={label}
      className="shrink-0"
      style={{ color: secure ? "var(--color-text-muted)" : "var(--color-warn)" }}
    >
      <Icon size={12} />
    </span>
  );
}

/** The URL at rest, over the input: the part that says where you are stands out. */
function RestingUrl({ url }: { url: string }) {
  const u = parsed(url);
  if (!u || !/^https?:$/.test(u.protocol)) return <>{url}</>;
  const local = LOCAL_HOST.test(u.hostname) && u.port;
  const dim = "text-[var(--color-text-muted)]";
  const rest = url.slice(url.indexOf(u.host) + u.host.length).replace(/^\/$/, "");
  return (
    <>
      {local ? (
        <>
          <span className={dim}>{u.hostname}</span>:{u.port}
        </>
      ) : (
        u.host
      )}
      <span className={dim}>{rest}</span>
    </>
  );
}

const iconButton = "w-8 h-8 flex items-center justify-center rounded-md transition-colors";
const iconOn =
  "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]";
const iconOff = "text-[var(--color-text-disabled)] cursor-not-allowed opacity-40";

interface ToolbarProps {
  onNavigate: ((url: string) => Promise<void>) | null;
  onBack: (() => Promise<void>) | null;
  onForward: (() => Promise<void>) | null;
  onReload: (() => Promise<void>) | null;
}

export function Toolbar({ onNavigate, onBack, onForward, onReload }: ToolbarProps) {
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const tabs = useTabsStore((s) => s.tabs);
  const searchEngine = useSettingsStore((s) => s.settings.searchEngine);
  const toggleSettingsPanel = useUIStore((s) => s.toggleSettingsPanel);
  const sidebarOpen = useUIStore((s) => s.sidebarOpen);
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);
  const viewportMode = useViewportMode();

  const ws = workspaces[activeWorkspaceId];
  const activeTab = getLiveWorkspaceActiveTab(ws, tabs);
  const envs = useEnvironmentsStore((s) => s.rulesByWs[activeWorkspaceId]);
  const onProd = !!(activeTab?.url && envs && matchEnv(activeTab.url, envs)?.isProd);

  const bookmarks = useBookmarksStore((s) => s.bookmarks);
  const isCurrentBookmarked =
    activeTab?.url != null &&
    activeTab.url !== "" &&
    bookmarks.some((b) => b.workspaceId === activeWorkspaceId && b.url === activeTab.url);

  const [draft, setDraft] = useState(activeTab?.url ?? "");
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!focused) setDraft(activeTab?.url ?? "");
  }, [activeTab?.id, activeTab?.url, focused]);

  const handleNavigate = useCallback(
    async (raw: string) => {
      const url = resolveInput(raw, searchEngine);
      if (!url) return;
      setDraft(url);
      if (onNavigate) await onNavigate(url);
    },
    [onNavigate, searchEngine],
  );

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      handleNavigate(draft).catch(() => {});
      inputRef.current?.blur();
    }
    if (e.key === "Escape") {
      setDraft(activeTab?.url ?? "");
      inputRef.current?.blur();
    }
  }

  useEffect(() => {
    // focusAppWebview() first — Ctrl+L is forwarded from a focused page, whose
    // child webview holds OS keyboard focus until this document claims it.
    function focusInput() {
      void focusAppWebview().then(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
    // Dispatched by the addressBar.focus command (src/lib/commands.ts).
    window.addEventListener("zynlex:focus-address-bar", focusInput);
    return () => window.removeEventListener("zynlex:focus-address-bar", focusInput);
  }, []);

  const url = activeTab?.url ?? "";
  const canGoBack = activeTab?.canGoBack ?? false;
  const canGoForward = activeTab?.canGoForward ?? false;

  return (
    <div
      className="h-[48px] pb-1.5 flex items-center gap-1 px-2.5 flex-shrink-0"
      style={{
        // Production marker: same 1px, so the content area never moves.
        borderBottom: `1px solid ${onProd ? "var(--color-env-prod)" : "var(--color-border-subtle)"}`,
      }}
    >
      <button
        type="button"
        onClick={toggleSidebar}
        title={sidebarOpen ? "Hide sidebar (Ctrl+B)" : "Show sidebar (Ctrl+B)"}
        aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
        aria-pressed={sidebarOpen}
        className={cn(iconButton, iconOn)}
      >
        <PanelLeft size={16} strokeWidth={1.6} />
      </button>
      <button
        type="button"
        disabled={!canGoBack}
        onClick={() => onBack?.()}
        title="Back (Alt+←)"
        aria-label="Go back"
        className={cn(iconButton, canGoBack ? iconOn : iconOff)}
      >
        <ArrowLeft size={16} strokeWidth={1.6} />
      </button>
      <button
        type="button"
        disabled={!canGoForward}
        onClick={() => onForward?.()}
        title="Forward (Alt+→)"
        aria-label="Go forward"
        className={cn(iconButton, canGoForward ? iconOn : iconOff)}
      >
        <ArrowRight size={16} strokeWidth={1.6} />
      </button>
      <button
        type="button"
        disabled={!onReload}
        onClick={() => onReload?.()}
        title="Reload (Ctrl+R)"
        aria-label="Reload page"
        className={cn(iconButton, onReload ? iconOn : iconOff)}
      >
        <RotateCw size={15} strokeWidth={1.6} />
      </button>

      {/* Address bar: page kind, URL, environments, bookmark */}
      <div
        className={cn(
          "flex-1 min-w-0 h-9 mx-1.5 pl-3 pr-1 flex items-center gap-2 rounded-lg border bg-[var(--color-surface)] transition-colors",
          onProd ? "border-[var(--color-env-prod)]" : "border-transparent",
          "focus-within:border-[var(--color-accent)]",
        )}
      >
        {!focused && <PageKind url={url} />}
        <div className="relative flex-1 min-w-0 h-full font-mono text-sm">
          <input
            ref={inputRef}
            type="text"
            value={focused ? draft : url}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={() => {
              setFocused(true);
              setDraft(url);
              setTimeout(() => inputRef.current?.select(), 0);
            }}
            onBlur={() => setFocused(false)}
            placeholder="Search or enter address (Ctrl+L)"
            aria-label="Address"
            // focus:shadow-none: the bar around it already shows the focus.
            className={cn(
              "w-full h-full bg-transparent outline-none focus:shadow-none placeholder:text-[var(--color-text-disabled)] placeholder:font-[family-name:var(--font-ui)]",
              focused || !url ? "text-[var(--color-text-primary)]" : "text-transparent",
            )}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
          />
          {!focused && url && (
            <span
              aria-hidden="true"
              className="absolute inset-0 flex items-center pointer-events-none"
            >
              <span className="truncate">
                <RestingUrl url={url} />
              </span>
            </span>
          )}
        </div>

        {focused && draft && (
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              setDraft("");
            }}
            aria-label="Clear address bar"
            className={cn(iconButton, iconOn, "w-7 h-7")}
          >
            <X size={14} />
          </button>
        )}
        <EnvSwitcher wsId={activeWorkspaceId} url={url} />
        {url && (
          <button
            type="button"
            onClick={() => toggleBookmarkForActiveTab()}
            title={isCurrentBookmarked ? "Remove bookmark (Ctrl+D)" : "Bookmark (Ctrl+D)"}
            aria-label={isCurrentBookmarked ? "Remove bookmark" : "Bookmark page"}
            className={cn(
              iconButton,
              iconOn,
              "w-7 h-7",
              isCurrentBookmarked && "text-[var(--color-accent)]",
            )}
          >
            <Star
              size={14}
              strokeWidth={1.6}
              fill={isCurrentBookmarked ? "currentColor" : "none"}
            />
          </button>
        )}
      </div>

      <ShieldButton tabId={activeTab?.id ?? null} url={url} />

      <UpdateButton />

      <PinnedCommands />

      {/* Viewport mode toggle */}
      <button
        onClick={() => {
          const { enterViewportMode, exitViewportMode } = useUIStore.getState();
          if (viewportMode) exitViewportMode();
          else enterViewportMode();
        }}
        title="Viewport mode"
        aria-label="Toggle viewport mode"
        className={cn(
          "w-8 h-8 flex items-center justify-center rounded-md transition-colors",
          viewportMode
            ? "bg-[var(--color-accent-dim)] text-[var(--color-accent)]"
            : "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]",
        )}
      >
        <MonitorSmartphone size={16} strokeWidth={1.6} />
      </button>

      {/* Right-side actions */}
      <button
        onClick={toggleSettingsPanel}
        title="Settings"
        aria-label="Settings"
        className="w-8 h-8 flex items-center justify-center rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-hover)] transition-colors"
      >
        <MoreHorizontal size={16} />
      </button>
    </div>
  );
}
