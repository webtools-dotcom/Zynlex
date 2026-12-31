/**
 * Ad blocking, the UI's half: which sites it is on for, and telling Rust
 * (src-tauri/src/commands/browser/adblock.rs), which does the blocking.
 *
 * On everywhere by default, until turned off in Settings or for one site. Local
 * sites and the user's environments are off unless turned on by hand:
 * the lists match paths like /api/analytics/events, which there is the app
 * being built. Turning one on shows it as visitors with an ad blocker see it.
 */
import { matchEnv } from "@/lib/envSwitch";
import { getActiveTabId } from "@/hooks/useActiveScope";
import { hardReload, setAdblock } from "@/services/browser";
import { useAdblockStore } from "@/stores/adblock";
import { useEnvironmentsStore } from "@/stores/environments";
import { useTabsStore } from "@/stores/tabs";
import { useUIStore } from "@/stores/ui";

/** Keep in step with `is_local` in adblock.rs. */
export function isLocalSite(url: string): boolean {
  let h: string;
  try {
    h = new URL(url).hostname;
  } catch {
    return true;
  }
  return (
    (!h.includes(".") && !h.startsWith("[")) ||
    h === "[::1]" ||
    /\.(localhost|local|test)$/.test(h) ||
    /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+$/.test(h)
  );
}

/** Host with port, how both sides name a site; null for a page that isn't one. */
export function siteOf(url: string): string | null {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.host : null;
  } catch {
    return null;
  }
}

function isOwnSite(url: string): boolean {
  if (isLocalSite(url)) return true;
  const { rulesByWs } = useEnvironmentsStore.getState();
  return Object.values(rulesByWs).some((envs) => matchEnv(url, envs));
}

/** Whether ads are blocked on `url`. */
export function blocksOn(url: string): boolean {
  const { all, sites } = useAdblockStore.getState();
  const site = siteOf(url);
  return !!site && (sites[site] ?? (all && !isOwnSite(url)));
}

let lastSent = "";

/** Push the setting to Rust. Resolves once blocking is in effect. */
async function send(): Promise<void> {
  const { all, sites } = useAdblockStore.getState();
  const off: Record<string, boolean> = {};
  for (const env of Object.values(useEnvironmentsStore.getState().rulesByWs).flat()) {
    const site = siteOf(env.origin);
    if (site) off[site] = false;
  }
  const merged = { ...off, ...sites };
  const key = JSON.stringify([all, merged]);
  if (key === lastSent) return;
  lastSent = key;
  try {
    await setAdblock(all, merged);
  } catch (e) {
    lastSent = "";
    throw e;
  }
}

/**
 * At start, whenever the environments change, every minute until it worked
 * (ZYNLEX started offline, so there are no lists yet), and hourly, when Rust
 * refreshes lists that have grown old.
 */
export function keepAdblockInSync(): () => void {
  const push = () => send().catch((e) => console.error("[zynlex] ad blocking:", e));
  void push();
  // Does nothing while the last push is in effect.
  const retry = setInterval(push, 60_000);
  const hourly = setInterval(() => {
    lastSent = "";
    void push();
  }, 3_600_000);
  const unsubscribe = useEnvironmentsStore.subscribe(push);
  return () => {
    clearInterval(retry);
    clearInterval(hourly);
    unsubscribe();
  };
}

/**
 * Apply a change, then reload the page so it shows; past the cache, whose
 * scripts are never asked about. Turning it on is undone if the lists can't be
 * fetched; turning it off needs no lists.
 */
async function change(
  on: boolean,
  patch: { all?: boolean; sites?: Record<string, boolean> },
): Promise<void> {
  const { all, sites, loading } = useAdblockStore.getState();
  if (loading) return;
  useAdblockStore.setState({ ...patch, loading: true });
  try {
    await send().catch((e) => {
      if (on) throw e;
    });
    const tabId = getActiveTabId();
    // A failed reload is no reason to undo the setting.
    if (tabId && useTabsStore.getState().tabs[tabId]?.url) await hardReload(tabId).catch(() => {});
  } catch (e) {
    console.error("[zynlex] ad blocking:", e);
    useAdblockStore.setState({ all, sites });
    await send().catch(() => {});
    useUIStore.getState().pushToast("Couldn't download the ad-block lists", "danger");
  } finally {
    useAdblockStore.setState({ loading: false });
  }
}

export function toggleAdblockEverywhere(): Promise<void> {
  const on = !useAdblockStore.getState().all;
  return change(on, { all: on });
}

/** Turn blocking on or off for the active tab's site; false if it isn't on one. */
export function toggleAdblockForSite(): boolean {
  const url = useTabsStore.getState().tabs[getActiveTabId() ?? ""]?.url ?? "";
  const site = siteOf(url);
  if (!site) return false;
  const { all, sites } = useAdblockStore.getState();
  const on = !blocksOn(url);
  const next = { ...sites, [site]: on };
  // Back to what it would be anyway: nothing to remember.
  if (on === (all && !isOwnSite(url))) delete next[site];
  void change(on, { sites: next });
  return true;
}
