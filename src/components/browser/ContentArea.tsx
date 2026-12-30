import { useRef, useEffect } from "react";
import { useWorkspacesStore } from "@/stores/workspaces";
import { useTabsStore } from "@/stores/tabs";
import { useWebviewBridge } from "@/hooks/useWebviewBridge";
import { useSettingsStore } from "@/stores/settings";
import { useUIStore, useViewportMode } from "@/stores/ui";
import { HomePage } from "@/components/panels/HomePage";
import { getLiveWorkspaceActiveTab } from "@/lib/workspaceTabs";

interface ContentAreaProps {
  onBridgeReady: (bridge: ReturnType<typeof useWebviewBridge>) => void;
}

export function ContentArea({ onBridgeReady }: ContentAreaProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const bridge = useWebviewBridge(containerRef);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const tabs = useTabsStore((s) => s.tabs);

  const ws = workspaces[activeWorkspaceId];
  const activeTab = getLiveWorkspaceActiveTab(ws, tabs);
  const hasUrl = !!activeTab?.url;
  // Under Settings or the viewport surface the home page would animate unseen.
  const settingsOpen = useUIStore((s) => s.settingsPanelOpen);
  const covered = useViewportMode() || settingsOpen;

  useEffect(() => {
    onBridgeReady(bridge);
  }, [bridge]);

  // Honour settings.homePage: an empty tab shows the built-in start page only
  // while homePage is the zynlex://home sentinel; any real URL is navigated to
  // instead. Keyed on the tab id only, so it fires once per newly-opened empty
  // tab. The setting is read, not subscribed to: the Settings field saves on
  // every keystroke, and reacting to it navigated the open empty tab to the
  // first character typed ("h") while the URL was still being entered.
  useEffect(() => {
    const homePage = useSettingsStore.getState().settings.homePage;
    const isCustomHome = !!homePage && homePage !== "zynlex://home";
    if (!activeTab || activeTab.url || !isCustomHome) return;
    void bridge.navigate(homePage);
  }, [activeTab?.id]);

  return (
    <div
      ref={containerRef}
      id={hasUrl ? undefined : "home-page"}
      className="absolute inset-0 overflow-hidden flex flex-col"
      style={{
        background: "var(--color-base)",
      }}
    >
      {/* ZYNLEX Home page fills the content area when no tab is open */}
      {!hasUrl && !covered && <HomePage onNavigate={bridge?.navigate ?? null} />}
    </div>
  );
}
