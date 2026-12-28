import { useMemo } from "react";
import { useState, useRef, useEffect } from "react";
import { Search } from "lucide-react";
import { useServersStore } from "@/stores/servers";
import { useBookmarksStore } from "@/stores/bookmarks";
import { useWorkspacesStore } from "@/stores/workspaces";
import { useSettingsStore } from "@/stores/settings";
import { useUIStore } from "@/stores/ui";
import { resolveInput } from "@/lib/url";
import { Harbour } from "@/components/panels/Harbour";
import type { useWebviewBridge } from "@/hooks/useWebviewBridge";
import { openTab } from "@/lib/tabActions";

const row =
  "w-full h-10 px-3 flex items-center gap-3 rounded-md text-left text-sm hover:bg-[var(--color-hover)] transition-colors";
const chip =
  "max-w-[150px] truncate h-7 px-2.5 rounded-md text-xs bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-active)] transition-colors";

interface HomePageProps {
  onNavigate?: ReturnType<typeof useWebviewBridge>["navigate"] | null;
}

export function HomePage({ onNavigate = null }: HomePageProps) {
  const { servers } = useServersStore();
  const bookmarks = useBookmarksStore((s) => s.bookmarks);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const settings = useSettingsStore((s) => s.settings);
  const setActivePanel = useUIStore((s) => s.setActivePanel);

  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const liveServers = useMemo(
    () =>
      [...servers]
        .filter((s) => s.isPinned || s.isAlive)
        .sort((a, b) => {
          if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
          if (a.isAlive !== b.isAlive) return a.isAlive ? -1 : 1;
          return a.port - b.port;
        })
        .slice(0, 12),
    [servers],
  );

  const wsBookmarks = useMemo(
    () =>
      bookmarks
        .filter((b) => b.workspaceId === activeWorkspaceId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 8),
    [bookmarks, activeWorkspaceId],
  );

  function submitSearch(e: React.FormEvent) {
    e.preventDefault();
    const url = resolveInput(query, settings.searchEngine);
    if (!url) return;
    if (onNavigate) {
      onNavigate(url);
    } else {
      openTab({ url }, { wsId: activeWorkspaceId });
    }
    setQuery("");
  }

  function openServer(port: number, protocol: "http" | "https") {
    openTab({ url: `${protocol}://localhost:${port}` }, { wsId: activeWorkspaceId });
  }

  function openBookmark(url: string) {
    openTab({ url }, { wsId: activeWorkspaceId });
  }

  const search = (
    <form
      onSubmit={submitSearch}
      className="h-12 flex items-center gap-3 px-4 rounded-lg border border-transparent bg-[var(--color-surface)] transition-colors focus-within:border-[var(--color-accent)]"
    >
      <Search size={16} className="text-[var(--color-text-muted)] flex-shrink-0" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search or enter an address"
        aria-label="Search or enter an address"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        // focus:shadow-none — the surrounding box already shows focus; the global
        // input:focus ring drew a second border inside it.
        className="flex-1 bg-transparent outline-none focus:shadow-none text-md text-[var(--color-text-primary)] placeholder:text-[var(--color-text-disabled)]"
      />
    </form>
  );

  const showBookmarks = () => {
    setActivePanel("bookmarks");
    useUIStore.getState().setSidebarOpen(true);
  };

  if (settings.homeScene) {
    return (
      <Harbour onOpen={openServer}>
        {search}
        {wsBookmarks.length > 0 && (
          <nav aria-label="Bookmarks" className="mt-3 flex flex-wrap gap-1.5">
            {wsBookmarks.slice(0, 5).map((bookmark) => (
              <button
                key={bookmark.id}
                type="button"
                onClick={() => openBookmark(bookmark.url)}
                title={bookmark.url}
                className={chip}
              >
                {bookmark.title}
              </button>
            ))}
            <button type="button" onClick={showBookmarks} className={chip}>
              All bookmarks
            </button>
          </nav>
        )}
      </Harbour>
    );
  }

  return (
    <div className="w-full h-full overflow-y-auto pointer-events-auto">
      <div className="w-full max-w-[600px] min-h-full mx-auto px-6 pt-[14vh] pb-10">
        <h1 className="text-[1.75rem] leading-tight font-medium tracking-[-0.02em] text-[var(--color-text-primary)] mb-6">
          Your stack, at a glance.
        </h1>

        {search}

        <section className="mt-10">
          <h2 className="px-3 mb-1 text-xs text-[var(--color-text-muted)]">Live servers</h2>
          {liveServers.length === 0 ? (
            <p className="px-3 py-2 text-sm text-[var(--color-text-muted)]">
              Nothing is running on localhost yet. Start your dev server and it shows up here.
            </p>
          ) : (
            liveServers.map((server) => (
              <button
                key={server.port}
                type="button"
                onClick={() => openServer(server.port, server.protocol)}
                className={row}
              >
                <span
                  className="w-[7px] h-[7px] rounded-full shrink-0"
                  style={{
                    background: server.isAlive ? "var(--color-live)" : "var(--color-text-disabled)",
                  }}
                />
                <span className="flex-1 min-w-0 truncate text-[var(--color-text-primary)]">
                  {server.label ?? server.title ?? "localhost"}
                </span>
                <span className="font-mono text-xs text-[var(--color-text-muted)]">
                  localhost:{server.port}
                </span>
              </button>
            ))
          )}
        </section>

        {wsBookmarks.length > 0 && (
          <section className="mt-8">
            <div className="px-3 mb-1 flex items-center justify-between text-xs text-[var(--color-text-muted)]">
              <h2>Bookmarks</h2>
              <button
                type="button"
                onClick={showBookmarks}
                className="hover:text-[var(--color-text-primary)] transition-colors"
              >
                View all
              </button>
            </div>
            {wsBookmarks.map((bookmark) => (
              <button
                key={bookmark.id}
                type="button"
                onClick={() => openBookmark(bookmark.url)}
                className={row}
              >
                <span className="flex-1 min-w-0 truncate text-[var(--color-text-primary)]">
                  {bookmark.title}
                </span>
                <span className="max-w-[45%] truncate font-mono text-xs text-[var(--color-text-muted)]">
                  {bookmark.url.replace(/^https?:\/\//, "")}
                </span>
              </button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
