import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { persist } from "zustand/middleware";
import type { Workspace } from "@/types";

const COLORS = [
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#f97316",
  "#10b981",
  "#f59e0b",
  "#06b6d4",
  "#ef4444",
];

const INITIAL_WORKSPACE: Workspace = {
  id: "ws-default",
  name: "Personal",
  color: "#3b82f6",
  icon: "🌐",
  createdAt: Date.now(),
  tabIds: [],
  activeTabId: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function sanitizeWorkspace(
  workspaceId: string,
  workspace: Partial<Workspace> | undefined,
): Workspace {
  return {
    id: typeof workspace?.id === "string" ? workspace.id : workspaceId,
    name: typeof workspace?.name === "string" ? workspace.name : INITIAL_WORKSPACE.name,
    color: typeof workspace?.color === "string" ? workspace.color : INITIAL_WORKSPACE.color,
    icon: typeof workspace?.icon === "string" ? workspace.icon : INITIAL_WORKSPACE.icon,
    createdAt: typeof workspace?.createdAt === "number" ? workspace.createdAt : Date.now(),
    tabIds: Array.isArray(workspace?.tabIds)
      ? workspace!.tabIds.filter((id): id is string => typeof id === "string")
      : [],
    activeTabId: typeof workspace?.activeTabId === "string" ? workspace.activeTabId : null,
  };
}

function sanitizeWorkspaceMap(
  workspaces: Record<string, Partial<Workspace>> | undefined,
): Record<string, Workspace> {
  const next: Record<string, Workspace> = {};
  const source = workspaces ?? {};

  Object.entries(source).forEach(([workspaceId, workspace]) => {
    next[workspaceId] = sanitizeWorkspace(workspaceId, workspace);
  });

  // Only when there is nothing at all. Re-adding ws-default whenever it was
  // absent meant a deleted "Personal" workspace reappeared empty on the next
  // launch. The invariant worth keeping is "at least one workspace exists",
  // which deleteWorkspace already enforces — not "this particular id exists".
  if (Object.keys(next).length === 0) {
    next[INITIAL_WORKSPACE.id] = sanitizeWorkspace(INITIAL_WORKSPACE.id, INITIAL_WORKSPACE);
  }

  return next;
}

interface WorkspacesStore {
  workspaces: Record<string, Workspace>;
  workspaceOrder: string[];
  activeWorkspaceId: string;

  createWorkspace: (name: string, color?: string, icon?: string) => string;
  deleteWorkspace: (id: string) => void;
  renameWorkspace: (id: string, name: string) => void;
  setActiveWorkspace: (id: string) => void;
  addTabToWorkspace: (wsId: string, tabId: string) => void;
  removeTabFromWorkspace: (wsId: string, tabId: string) => void;
  setActiveTab: (wsId: string, tabId: string | null) => void;
  reorderTabs: (wsId: string, tabIds: string[]) => void;
}

export const useWorkspacesStore = create<WorkspacesStore>()(
  persist(
    immer((set, get) => ({
      workspaces: { [INITIAL_WORKSPACE.id]: INITIAL_WORKSPACE },
      workspaceOrder: [INITIAL_WORKSPACE.id],
      activeWorkspaceId: INITIAL_WORKSPACE.id,

      createWorkspace: (name, color, icon = "📁") => {
        const idx = Object.keys(get().workspaces).length % COLORS.length;
        const id = crypto.randomUUID();
        set((s) => {
          s.workspaces[id] = {
            id,
            name,
            icon,
            color: color ?? COLORS[idx],
            createdAt: Date.now(),
            tabIds: [],
            activeTabId: null,
          };
          s.workspaceOrder.push(id);
        });
        return id;
      },

      deleteWorkspace: (id) => {
        if (get().workspaceOrder.length <= 1) return;
        set((s) => {
          delete s.workspaces[id];
          s.workspaceOrder = s.workspaceOrder.filter((i: string) => i !== id);
          if (s.activeWorkspaceId === id) {
            s.activeWorkspaceId = s.workspaceOrder[0];
          }
        });
      },

      renameWorkspace: (id, name) => {
        const clean = name.trim().slice(0, 40);
        if (!clean) return;
        set((s) => {
          if (s.workspaces[id]) s.workspaces[id].name = clean;
        });
      },

      setActiveWorkspace: (id) => {
        set((s) => {
          s.activeWorkspaceId = id;
        });
      },

      addTabToWorkspace: (wsId, tabId) => {
        set((s) => {
          const ws = s.workspaces[wsId];
          if (ws && !ws.tabIds.includes(tabId)) {
            ws.tabIds.push(tabId);
            if (!ws.activeTabId) ws.activeTabId = tabId;
          }
        });
      },

      removeTabFromWorkspace: (wsId, tabId) => {
        set((s) => {
          const ws = s.workspaces[wsId];
          if (!ws) return;
          const at = ws.tabIds.indexOf(tabId);
          ws.tabIds = ws.tabIds.filter((id: string) => id !== tabId);
          if (ws.activeTabId === tabId) {
            // The tab that slides into its place, as in every browser, or the one before.
            ws.activeTabId = ws.tabIds[at] ?? ws.tabIds[ws.tabIds.length - 1] ?? null;
          }
        });
      },

      setActiveTab: (wsId, tabId) => {
        set((s) => {
          if (s.workspaces[wsId]) s.workspaces[wsId].activeTabId = tabId;
        });
      },

      reorderTabs: (wsId, tabIds) => {
        set((s) => {
          if (s.workspaces[wsId]) s.workspaces[wsId].tabIds = tabIds;
        });
      },
    })),
    {
      name: "zynlex-workspaces",
      version: 2,
      migrate: (persistedState) => {
        const state = isRecord(persistedState)
          ? (persistedState as {
              workspaces?: unknown;
              workspaceOrder?: unknown;
              activeWorkspaceId?: unknown;
            })
          : {};

        const workspaces = sanitizeWorkspaceMap(
          isRecord(state.workspaces)
            ? (state.workspaces as Record<string, Partial<Workspace>>)
            : undefined,
        );

        // Empty, not [ws-default], when the persisted order is unusable: the
        // sanitiser above no longer guarantees ws-default exists, so naming it
        // here could seed the order with an id that is not in the map. The loop
        // below fills the order from the map itself, which cannot disagree.
        const workspaceOrder: string[] = isStringArray(state.workspaceOrder)
          ? state.workspaceOrder.filter((id) => id in workspaces)
          : [];

        // Any workspace that survived sanitisation but is missing from the order
        // would otherwise be unreachable. Previously this only ever re-added
        // ws-default, which both resurrected a deleted one and left genuinely
        // orphaned workspaces hidden.
        for (const id of Object.keys(workspaces)) {
          if (!workspaceOrder.includes(id)) workspaceOrder.push(id);
        }

        const activeWorkspaceId =
          typeof state.activeWorkspaceId === "string" && state.activeWorkspaceId in workspaces
            ? state.activeWorkspaceId
            : (workspaceOrder[0] ?? INITIAL_WORKSPACE.id);

        return {
          workspaces,
          workspaceOrder,
          activeWorkspaceId,
        };
      },
      partialize: (s) => ({
        workspaces: Object.fromEntries(
          Object.entries(s.workspaces).map(([workspaceId, workspace]) => [
            workspaceId,
            sanitizeWorkspace(workspaceId, workspace),
          ]),
        ),
        workspaceOrder: s.workspaceOrder,
        activeWorkspaceId: s.activeWorkspaceId,
      }),
      // Tab references are kept across restarts (session restore). Stale ids
      // with no matching tab in the session snapshot are dropped on read by
      // getLiveWorkspaceTabIds() in lib/workspaceTabs.ts.
      onRehydrateStorage: () => (_state, error) => {
        if (error) {
          console.error("[zynlex] Workspace persistence hydration failed:", error);
        }
      },
    },
  ),
);
