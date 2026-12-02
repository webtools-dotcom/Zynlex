/**
 * The agent engine's host in the Windows app: the tabs the developer has open,
 * through the app's stores and Tauri commands. See src/agent/host.ts.
 */
import { DEVICE_PRESETS } from "@/agent/devices";
import type { Host } from "@/agent/host";
import { getActiveTabId } from "@/hooks/useActiveScope";
import { mockTool } from "@/lib/agentRules";
import { agentCanUse, SCOPE } from "@/lib/agentScope";
import { recordingTool } from "@/lib/recorder";
import { closeTab, openTab } from "@/lib/tabActions";
import {
  agentWriteTemp,
  captureScreenshot,
  hardReload,
  navigateTab,
  pendingRequests,
  portOwners,
  revealWindow,
  tabCdp,
  webviewReload,
} from "@/services/browser";
import { useConsoleStore } from "@/stores/console";
import { useDownloadsStore } from "@/stores/downloads";
import { useNetworkStore, withBody } from "@/stores/network";
import { useServersStore } from "@/stores/servers";
import { useTabsStore } from "@/stores/tabs";
import { useWorkspacesStore } from "@/stores/workspaces";

const ALL_DEVICES = Object.values(DEVICE_PRESETS).flat();

export const desktopHost: Host = {
  canUse: agentCanUse,
  activeScope: () => useWorkspacesStore.getState().activeWorkspaceId,
  scope: SCOPE,

  tabs: () => Object.values(useTabsStore.getState().tabs),
  tab: (id) => useTabsStore.getState().tabs[id],
  activeTabId: () => getActiveTabId(),
  openTab: (url) => openTab({ url }),
  closeTab,
  async bringToFront(tab) {
    // A minimized window has no content area, so the tab could never lay out.
    await revealWindow().catch(() => {});
    const ws = useWorkspacesStore.getState();
    if (ws.activeWorkspaceId !== tab.workspaceId) ws.setActiveWorkspace(tab.workspaceId);
    ws.setActiveTab(tab.workspaceId, tab.id);
  },
  navigate: navigateTab,
  reload: webviewReload,
  hardReload,

  cdp: tabCdp,
  pendingRequests,
  screenshot: (id, opts = {}) =>
    captureScreenshot(id, opts.full ? "agent-full" : "agent", opts.clip),

  consoleEntries: (id) => useConsoleStore.getState().entriesByTab[id] ?? [],
  consoleLogs: (id) => useConsoleStore.getState().logsByTab[id] ?? [],
  consoleCounts: (id) => useConsoleStore.getState().countsByTab[id],
  networkRows: (id) => useNetworkStore.getState().entriesByTab[id] ?? [],
  withBody,
  sockets: (id) => useNetworkStore.getState().socketsByTab[id] ?? [],
  writes: () => useNetworkStore.getState().writes,
  downloads: () => useDownloadsStore.getState().items,

  servers: () => useServersStore.getState().servers,
  portOwners,
  writeTemp: agentWriteTemp,
  devices: () => ALL_DEVICES,

  mock: mockTool,
  recording: recordingTool,
};
