import { useState, useEffect } from "react";
import { X, Pin, Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Tab } from "@/types";
import { useConsoleStore } from "@/stores/console";
import { useUIStore } from "@/stores/ui";
import { useAgentActivityStore } from "@/stores/agentActivity";

/** JS errors + failed requests on the tab's current page; opens the Console panel. */
function ErrorBadge({ tabId, onActivate }: { tabId: string; onActivate: () => void }) {
  const counts = useConsoleStore((s) => s.countsByTab[tabId]);
  const total = counts ? counts.errors + counts.failed : 0;
  if (total === 0) return null;
  const parts = [
    counts.errors && `${counts.errors} error${counts.errors === 1 ? "" : "s"}`,
    counts.failed && `${counts.failed} failed request${counts.failed === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onActivate();
        useUIStore.getState().setActivePanel("console");
        useUIStore.getState().setSidebarOpen(true);
      }}
      title={`${parts.join(", ")} — open Console`}
      aria-label={`${parts.join(", ")}. Open Console`}
      className="flex-shrink-0 px-1 h-4 rounded-sm text-micro leading-4 font-medium tabular-nums hover:bg-[var(--color-active)]"
      style={{ color: "var(--color-console-error)" }}
    >
      {total > 99 ? "99+" : total}
    </button>
  );
}

/** "Agent was here": an AI agent acted on this tab. Opens the Agent Activity panel. */
function AgentMark({ tabId }: { tabId: string }) {
  const at = useAgentActivityStore((s) => s.touched[tabId]);
  if (at == null) return null;
  const when = new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const label = `An AI agent acted on this tab (last at ${when}) — show agent activity`;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        useUIStore.getState().setActivePanel("agent");
        useUIStore.getState().setSidebarOpen(true);
      }}
      title={label}
      aria-label={label}
      className="flex-shrink-0 w-4 h-4 rounded-sm flex items-center justify-center text-[var(--color-text-disabled)] hover:text-[var(--color-text-muted)] hover:bg-[var(--color-active)]"
    >
      <Bot size={11} strokeWidth={2} />
    </button>
  );
}

interface TabItemProps {
  tab: Tab;
  isActive: boolean;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onPointerDown: (e: React.PointerEvent) => void;
  isDropTarget: boolean;
  isDragging: boolean;
  /** Left-column layout: full-width rows. */
  vertical?: boolean;
}

export function TabItem({
  tab,
  isActive,
  onActivate,
  onClose,
  onContextMenu,
  onPointerDown,
  isDropTarget,
  isDragging,
  vertical = false,
}: TabItemProps) {
  const [faviconError, setFaviconError] = useState<boolean>(false);

  useEffect(() => {
    setFaviconError(false);
  }, [tab.favicon]);

  function handleCloseClick(e: React.MouseEvent) {
    e.stopPropagation();
    onClose();
  }

  function handleMouseDown(e: React.MouseEvent) {
    if (e.button === 1) {
      e.preventDefault();
      onClose();
    }
  }

  function handleClick() {
    onActivate();
  }

  return (
    <div
      role="tab"
      aria-selected={isActive}
      data-tab-id={tab.id}
      onClick={handleClick}
      onMouseDown={handleMouseDown}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onActivate();
        }
      }}
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      className={cn(
        "group relative flex items-center gap-2 h-8 rounded-md",
        "cursor-grab select-none flex-shrink-0 transition-colors",
        vertical ? "w-full px-2.5" : "min-w-[72px] max-w-[200px] pl-3 pr-1.5",
        isDragging && "opacity-40",
        isActive
          ? "bg-[var(--color-active)] text-[var(--color-text-primary)] font-medium"
          : "text-[var(--color-text-muted)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text-primary)]",
      )}
      // Where a dragged tab lands: before this one.
      style={
        isDropTarget
          ? { boxShadow: `inset ${vertical ? "0 2px" : "2px 0"} 0 var(--color-accent)` }
          : undefined
      }
    >
      {tab.favicon && !faviconError && (
        <img
          src={tab.favicon}
          alt=""
          className="w-4 h-4 flex-shrink-0 object-contain"
          onError={() => setFaviconError(true)}
        />
      )}

      {/* Title */}
      <span className="flex-1 min-w-0 text-sm truncate">
        {tab.isLoading ? "Loading…" : tab.title || "New Tab"}
      </span>

      <AgentMark tabId={tab.id} />
      <ErrorBadge tabId={tab.id} onActivate={onActivate} />

      {/* Close button OR pin indicator */}
      {tab.isPinned ? (
        <span
          className="flex-shrink-0 w-5 h-5 flex items-center justify-center text-[var(--color-text-disabled)]"
          title="Pinned"
          aria-label="Pinned tab"
        >
          <Pin size={12} strokeWidth={2} />
        </span>
      ) : (
        <button
          onClick={handleCloseClick}
          data-tab-close="true"
          aria-label="Close tab"
          className={cn(
            "flex-shrink-0 w-5 h-5 rounded-sm flex items-center justify-center",
            "transition-colors text-[var(--color-text-disabled)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-active)]",
            isActive ? "opacity-100" : "opacity-0 group-hover:opacity-100",
          )}
        >
          <X size={12} strokeWidth={2.5} />
        </button>
      )}
    </div>
  );
}
