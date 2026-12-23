import { Shield, ShieldCheck } from "lucide-react";
import { blocksOn, siteOf, toggleAdblockForSite } from "@/lib/adblock";
import { cn } from "@/lib/utils";
import { useAdblockStore } from "@/stores/adblock";
import { useEnvironmentsStore } from "@/stores/environments";

/** Ad blocking on the active tab's site: on or off, and how much it blocked. */
export function ShieldButton({ tabId, url }: { tabId: string | null; url: string }) {
  // Read through blocksOn; subscribed so a change re-renders.
  useAdblockStore((s) => s.all);
  useAdblockStore((s) => s.sites);
  useEnvironmentsStore((s) => s.rulesByWs);
  const loading = useAdblockStore((s) => s.loading);
  const count = useAdblockStore((s) => (tabId ? (s.blockedByTab[tabId] ?? 0) : 0));

  const site = siteOf(url);
  const on = blocksOn(url);
  const Icon = on ? ShieldCheck : Shield;
  const title = !site
    ? "Ad blocking"
    : loading
      ? "Getting the ad-block lists…"
      : on
        ? `Blocking ads on ${site}: ${count} blocked on this page. Click to turn off here`
        : `Ads aren't blocked on ${site}. Click to block them here`;

  return (
    <button
      type="button"
      disabled={!site || loading}
      onClick={toggleAdblockForSite}
      title={title}
      aria-label={site ? `Block ads on ${site}` : "Block ads"}
      aria-pressed={on}
      className={cn(
        "h-8 min-w-8 px-1.5 flex items-center justify-center gap-1 rounded-md transition-colors",
        !site || loading
          ? "text-[var(--color-text-disabled)] cursor-not-allowed opacity-40"
          : on
            ? "text-[var(--color-accent)] hover:bg-[var(--color-hover)]"
            : "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]",
      )}
    >
      <Icon size={16} strokeWidth={1.6} />
      {on && count > 0 && (
        <span className="text-micro font-mono">{count > 999 ? "999+" : count}</span>
      )}
    </button>
  );
}
