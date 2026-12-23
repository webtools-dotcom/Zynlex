import { useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { useWorkspacesStore } from "@/stores/workspaces";
import { useTabsStore } from "@/stores/tabs";
import { useBookmarksStore } from "@/stores/bookmarks";
import { closeTabWebview } from "@/services/browser";
import { getLiveWorkspaceTabIds } from "@/lib/workspaceTabs";
import { WorkspaceContextMenu } from "./WorkspaceContextMenu";

const row =
  "w-full h-8 px-2.5 flex items-center gap-2.5 rounded-md text-left text-sm transition-colors hover:bg-[var(--color-hover)]";

interface ContextMenuState {
  workspaceId: string;
  x: number;
  y: number;
}

export function WorkspaceSwitcher() {
  const {
    workspaces,
    workspaceOrder,
    activeWorkspaceId,
    setActiveWorkspace,
    createWorkspace,
    deleteWorkspace,
  } = useWorkspacesStore();
  const tabs = useTabsStore((s) => s.tabs);
  const closeTab = useTabsStore((s) => s.closeTab);
  const clearForWorkspace = useBookmarksStore((s) => s.clearForWorkspace);
  const [open, setOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  function handleNew() {
    const n = workspaceOrder.length + 1;
    setActiveWorkspace(createWorkspace(`Project ${n}`));
  }

  function handleDeleteWorkspace(workspaceId: string) {
    const ws = workspaces[workspaceId];
    if (!ws || workspaceOrder.length <= 1) return;
    const tabIds = getLiveWorkspaceTabIds(ws, tabs);
    tabIds.forEach((tabId) => {
      closeTabWebview(tabId).catch(() => {});
      closeTab(tabId);
    });
    clearForWorkspace(workspaceId);
    deleteWorkspace(workspaceId);
  }

  function openMenu(e: React.MouseEvent, workspaceId: string) {
    e.preventDefault();
    setContextMenu({ workspaceId, x: e.clientX, y: e.clientY });
  }

  const active = workspaces[activeWorkspaceId];

  return (
    <div className="px-2 pt-2 flex-shrink-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        onContextMenu={(e) => openMenu(e, activeWorkspaceId)}
        aria-expanded={open}
        title="Workspaces (right-click to rename)"
        className={cn(row, "font-medium text-[var(--color-text-primary)]")}
      >
        <span className="flex-1 min-w-0 truncate">{active?.name ?? "Workspace"}</span>
        <ChevronDown
          size={14}
          className={cn(
            "text-[var(--color-text-muted)] transition-transform",
            open && "rotate-180",
          )}
        />
      </button>

      {open && (
        <div className="max-h-60 overflow-y-auto">
          {workspaceOrder.map((wsId) => {
            const ws = workspaces[wsId];
            if (!ws || wsId === activeWorkspaceId) return null;
            const tabCount = getLiveWorkspaceTabIds(ws, tabs).length;
            return (
              <button
                key={wsId}
                type="button"
                onClick={() => {
                  setActiveWorkspace(wsId);
                  setOpen(false);
                }}
                onContextMenu={(e) => openMenu(e, wsId)}
                className={cn(
                  row,
                  "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]",
                )}
              >
                <span className="flex-1 min-w-0 truncate">{ws.name}</span>
                {tabCount > 0 && (
                  <span
                    className="font-mono text-xs"
                    title={`${tabCount} tab${tabCount !== 1 ? "s" : ""}`}
                  >
                    {tabCount}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              handleNew();
              setOpen(false);
            }}
            className={cn(
              row,
              "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]",
            )}
          >
            <Plus size={14} />
            New workspace
          </button>
        </div>
      )}

      {contextMenu && workspaces[contextMenu.workspaceId] && (
        <WorkspaceContextMenu
          workspaceId={contextMenu.workspaceId}
          workspaceName={workspaces[contextMenu.workspaceId].name}
          canDelete={workspaceOrder.length > 1}
          x={contextMenu.x}
          y={contextMenu.y}
          onDelete={() => handleDeleteWorkspace(contextMenu.workspaceId)}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
