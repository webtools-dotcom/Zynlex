import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useWorkspacesStore } from "@/stores/workspaces";
import { getActiveTabId, getActiveWorkspaceId, useActiveTabId } from "@/hooks/useActiveScope";
import { DEVICE_PRESETS } from "@/agent/devices";
import type { PanelId } from "@/types";

type ToastKind = "success" | "info" | "danger";

export interface Toast {
  id: string;
  message: string;
  kind: ToastKind;
}

interface Viewport {
  id: string;
  url: string;
  width: number;
  height: number;
  label: string;
  deviceCategory: "mobile" | "tablet" | "laptop";
  orientation: "portrait" | "landscape";
  deviceScaleFactor: number;
  mobile: boolean;
  touch: boolean;
  userAgent?: string;
}

export type SettingsSection =
  | "general"
  | "appearance"
  | "adblock"
  | "servers"
  | "memory"
  | "environments"
  | "agents"
  | "snippets"
  | "shortcuts";

interface UIStore {
  sidebarOpen: boolean;
  sidebarWidth: number;
  activePanel: PanelId | null;
  commandPaletteOpen: boolean;
  settingsPanelOpen: boolean;
  /** The section Settings shows; kept, so reopening returns to it. */
  settingsSection: SettingsSection;
  shortcutHelpOpen: boolean;
  /** Right-click menus open (tab, workspace). A count, not a flag, so one menu
   * closing can't clear another's. The page webview is hidden while > 0, or it
   * would paint over the part of the menu that overlaps the content area. */
  chromeMenus: number;
  /**
   * Per-scope UI state is stored as the id of the scope that OWNS it, not as a
   * boolean: the feature is open iff its owner id equals the current scope id.
   *
   * That is what keeps these panels from bleeding across workspaces and tabs
   * (they all used to be plain globals), and it needs no cleanup — close a tab
   * or delete a workspace and the stale id simply stops matching. Same idea as
   * inspector.lastTabId. Read them through the helpers at the bottom of this
   * file, never by comparing ids at the call site.
   */
  findTabId: string | null;
  viewportTabId: string | null;
  apiTesterWsId: string | null;

  findQuery: string;
  findActiveMatch: number;
  findTotalMatches: number;
  overlayHeight: number;
  toasts: Toast[];

  /** Shared device config, not per-scope: a preset list, like bookmarks. */
  viewports: Viewport[];
  selectedViewportId: string | null;

  setSidebarOpen: (v: boolean) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (w: number) => void;
  setActivePanel: (p: PanelId | null) => void;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;
  toggleSettingsPanel: () => void;
  openSettings: (section: SettingsSection) => void;
  closeSettings: () => void;
  openShortcutHelp: () => void;
  closeShortcutHelp: () => void;
  chromeMenuOpened: () => void;
  chromeMenuClosed: () => void;
  openFind: () => void;
  closeFind: () => void;
  setFindQuery: (q: string) => void;
  setFindResult: (active: number, total: number) => void;
  openApiTester: () => void;
  closeApiTester: () => void;
  setOverlayHeight: (h: number) => void;
  pushToast: (message: string, kind?: ToastKind) => void;
  dismissToast: (id: string) => void;
  /** Command-palette MRU, newest first, capped. */
  recentPaletteIds: string[];
  pushRecentPaletteId: (id: string) => void;

  enterViewportMode: () => void;
  exitViewportMode: () => void;
  addViewport: (preset: {
    label: string;
    width: number;
    height: number;
    category: "mobile" | "tablet" | "laptop";
    deviceScaleFactor: number;
    mobile: boolean;
    touch: boolean;
    userAgent?: string;
  }) => void;
  removeViewport: (id: string) => void;
  selectViewport: (id: string | null) => void;
  rotateViewport: (id: string) => void;
  resizeViewportDimensions: (id: string, width: number, height: number) => void;
}

export const useUIStore = create<UIStore>()(
  immer((set, get) => ({
    sidebarOpen: true,
    sidebarWidth: 240,
    activePanel: "servers",
    commandPaletteOpen: false,
    settingsPanelOpen: false,
    settingsSection: "general",
    shortcutHelpOpen: false,
    chromeMenus: 0,
    findTabId: null,
    viewportTabId: null,
    apiTesterWsId: null,
    findQuery: "",
    findActiveMatch: 0,
    findTotalMatches: 0,
    overlayHeight: 0.4,
    toasts: [],
    recentPaletteIds: [],
    viewports: [],
    selectedViewportId: null,

    setSidebarOpen: (v) =>
      set((s) => {
        s.sidebarOpen = v;
      }),
    toggleSidebar: () =>
      set((s) => {
        s.sidebarOpen = !s.sidebarOpen;
      }),
    setSidebarWidth: (w) =>
      set((s) => {
        s.sidebarWidth = Math.max(180, Math.min(Math.max(480, window.innerWidth - 420), w));
      }),
    setActivePanel: (p) =>
      set((s) => {
        s.activePanel = p;
      }),
    openCommandPalette: () =>
      set((s) => {
        s.commandPaletteOpen = true;
      }),
    closeCommandPalette: () =>
      set((s) => {
        s.commandPaletteOpen = false;
      }),
    toggleSettingsPanel: () =>
      set((s) => {
        s.settingsPanelOpen = !s.settingsPanelOpen;
      }),
    openSettings: (section) =>
      set((s) => {
        s.settingsPanelOpen = true;
        s.settingsSection = section;
      }),
    closeSettings: () =>
      set((s) => {
        s.settingsPanelOpen = false;
      }),
    openShortcutHelp: () =>
      set((s) => {
        s.shortcutHelpOpen = true;
      }),
    closeShortcutHelp: () =>
      set((s) => {
        s.shortcutHelpOpen = false;
      }),
    chromeMenuOpened: () =>
      set((s) => {
        s.chromeMenus += 1;
      }),
    chromeMenuClosed: () =>
      set((s) => {
        s.chromeMenus = Math.max(0, s.chromeMenus - 1);
      }),
    openFind: () =>
      set((s) => {
        s.findTabId = getActiveTabId();
        s.findActiveMatch = 0;
        s.findTotalMatches = 0;
      }),
    closeFind: () =>
      set((s) => {
        s.findTabId = null;
        s.findQuery = "";
        s.findActiveMatch = 0;
        s.findTotalMatches = 0;
      }),
    setFindQuery: (q) =>
      set((s) => {
        s.findQuery = q;
      }),
    setFindResult: (active, total) =>
      set((s) => {
        s.findActiveMatch = active;
        s.findTotalMatches = total;
      }),
    openApiTester: () =>
      set((s) => {
        s.apiTesterWsId = getActiveWorkspaceId();
      }),
    closeApiTester: () =>
      set((s) => {
        s.apiTesterWsId = null;
      }),
    setOverlayHeight: (h) =>
      set((s) => {
        s.overlayHeight = Math.max(0.2, Math.min(0.8, h));
      }),
    pushToast: (message, kind = "info") => {
      const id = crypto.randomUUID();
      set((s) => {
        s.toasts.push({ id, message, kind });
      });
      setTimeout(() => {
        get().dismissToast(id);
      }, 2500);
    },
    dismissToast: (id) =>
      set((s) => {
        s.toasts = s.toasts.filter((t: Toast) => t.id !== id);
      }),
    pushRecentPaletteId: (id) =>
      set((s) => {
        s.recentPaletteIds = [id, ...s.recentPaletteIds.filter((x: string) => x !== id)].slice(
          0,
          5,
        );
      }),

    enterViewportMode: () => {
      // The first time there's no device yet: start on a phone, not an empty screen.
      if (!get().viewports.length) get().addViewport(DEVICE_PRESETS.mobile[0]);
      set((s) => {
        s.viewportTabId = getActiveTabId();
      });
    },
    // Keeps the configured devices — leaving viewport mode used to wipe the
    // whole list, so an accidental toggle threw away your setup and you had to
    // re-add every preset. The native webviews are still torn down (and rebuilt
    // on re-entry) by ViewportSurface's unmount cleanup.
    exitViewportMode: () =>
      set((s) => {
        s.viewportTabId = null;
      }),
    addViewport: (preset) =>
      set((s) => {
        const id = crypto.randomUUID();
        // Tablets are specified portrait but are overwhelmingly used landscape,
        // and a 924×1480 portrait frame scales down to an unusable sliver.
        const landscape = preset.category === "tablet";
        s.viewports.push({
          id,
          url: "",
          width: landscape ? preset.height : preset.width,
          height: landscape ? preset.width : preset.height,
          label: preset.label,
          deviceCategory: preset.category,
          orientation: landscape ? "landscape" : "portrait",
          deviceScaleFactor: preset.deviceScaleFactor,
          mobile: preset.mobile,
          touch: preset.touch,
          userAgent: preset.userAgent,
        });
        s.selectedViewportId = id;
      }),
    removeViewport: (id) =>
      set((s) => {
        s.viewports = s.viewports.filter((v) => v.id !== id);
        if (s.selectedViewportId === id) {
          s.selectedViewportId = s.viewports.length > 0 ? s.viewports[0].id : null;
        }
      }),
    selectViewport: (id) =>
      set((s) => {
        s.selectedViewportId = id;
      }),
    rotateViewport: (id) =>
      set((s) => {
        const vp = s.viewports.find((v) => v.id === id);
        if (vp) {
          const tmp = vp.width;
          vp.width = vp.height;
          vp.height = tmp;
          vp.orientation = vp.orientation === "portrait" ? "landscape" : "portrait";
        }
      }),
    resizeViewportDimensions: (id, width, height) =>
      set((s) => {
        const vp = s.viewports.find((v) => v.id === id);
        if (vp) {
          vp.width = Math.max(120, Math.min(3840, width));
          vp.height = Math.max(120, Math.min(3840, height));
        }
      }),
  })),
);

// ─── Is it open *here*? ───────────────────────────────────────────────
// The only sanctioned way to read the owner-id fields above. Imperative pair
// for event handlers and the webview bridge's ref-based paths, hooks for
// components.
//
// A null owner id means closed, and must be checked explicitly: `getActiveTabId()`
// also returns null when the workspace has no live tabs, so a bare
// `viewportTabId === getActiveTabId()` evaluated to `null === null` → true and
// reported *every* one of these as open the moment the last tab was closed.

const isOpenFor = (ownerId: string | null, scopeId: string | null) =>
  ownerId !== null && ownerId === scopeId;

export const isFindOpen = () => isOpenFor(useUIStore.getState().findTabId, getActiveTabId());
export const isViewportMode = () =>
  isOpenFor(useUIStore.getState().viewportTabId, getActiveTabId());
export const isApiTesterOpen = () =>
  isOpenFor(useUIStore.getState().apiTesterWsId, getActiveWorkspaceId());

export const useFindOpen = () =>
  isOpenFor(
    useUIStore((s) => s.findTabId),
    useActiveTabId(),
  );
export const useViewportMode = () =>
  isOpenFor(
    useUIStore((s) => s.viewportTabId),
    useActiveTabId(),
  );
export const useApiTesterOpen = () =>
  isOpenFor(
    useUIStore((s) => s.apiTesterWsId),
    useWorkspacesStore((s) => s.activeWorkspaceId),
  );
