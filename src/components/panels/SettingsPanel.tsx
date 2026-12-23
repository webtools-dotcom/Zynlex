/**
 * SettingsPanel — right-side slide-in settings panel.
 *
 * Mounted by RootLayout when useUIStore.settingsPanelOpen is true.
 * All edits persist via the Zustand settings store.
 */
import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { X } from "lucide-react";
import { useSettingsStore } from "@/stores/settings";
import { useUIStore } from "@/stores/ui";
import { SEARCH_ENGINES, type SearchEngineId } from "@/lib/url";
import { useUpdatesStore } from "@/stores/updates";
import { relaunch } from "@tauri-apps/plugin-process";
import { getEngineOptions, setEngineOptions, type EngineOptions } from "@/services/browser";
import { ShortcutsSettings } from "@/components/panels/ShortcutsSettings";
import { EnvironmentsSettings } from "@/components/panels/EnvironmentsSettings";
import { SnippetsSettings } from "@/components/panels/SnippetsSettings";
import { AgentSettings } from "@/components/panels/AgentSettings";
import { toggleAdblockEverywhere } from "@/lib/adblock";
import { useAdblockStore } from "@/stores/adblock";
import { AI_AGENTS_SECTION } from "@/lib/mcpSetup";

function SectionHeader({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <div
      id={id}
      className="text-xs text-[var(--color-text-disabled)] mt-5 mb-2 pt-4 border-t border-[var(--color-border-subtle)] first:mt-0 first:pt-0 first:border-t-0"
    >
      {children}
    </div>
  );
}

function ThemeButton({
  label,
  value,
  current,
  onSelect,
}: {
  label: string;
  value: "dark" | "light" | "system";
  current: "dark" | "light" | "system";
  onSelect: (v: "dark" | "light" | "system") => void;
}) {
  const active = current === value;
  return (
    <button
      onClick={() => onSelect(value)}
      className={
        "px-3 py-1 text-xs rounded border " +
        (active
          ? "text-[var(--color-text-primary)] border-[var(--color-text-muted)]"
          : "text-[var(--color-text-disabled)] hover:text-[var(--color-text-primary)] border-transparent")
      }
      style={active ? { background: "var(--color-elevated)" } : undefined}
    >
      {label}
    </button>
  );
}

function SearchEngineButton({
  label,
  value,
  current,
  onSelect,
}: {
  label: string;
  value: SearchEngineId;
  current: SearchEngineId;
  onSelect: (v: SearchEngineId) => void;
}) {
  const active = current === value;
  return (
    <button
      onClick={() => onSelect(value)}
      role="radio"
      aria-checked={active}
      className={
        active
          ? "border border-[color:var(--color-accent)]/50 bg-[color:var(--color-accent)]/10 text-[var(--color-text-primary)] rounded px-2 py-1.5 text-xs text-center"
          : "border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] rounded px-2 py-1.5 text-xs text-center"
      }
    >
      {label}
    </button>
  );
}

function CompactToggle({
  value,
  onToggle,
  label,
}: {
  value: boolean;
  onToggle: () => void;
  /** The setting's name: the visible text beside the switch isn't tied to it. */
  label: string;
}) {
  return (
    <button
      onClick={onToggle}
      role="switch"
      aria-label={label}
      aria-checked={value}
      className={
        "inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent transition-colors " +
        (value ? "bg-[var(--color-accent)]" : "bg-[var(--color-border)]")
      }
    >
      <span
        className={
          "pointer-events-none block h-4 w-4 rounded-full bg-[var(--color-text-primary)] shadow transition-transform " +
          (value ? "translate-x-4" : "translate-x-0")
        }
      />
    </button>
  );
}

function MinutesSelect({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  options: number[];
  value: number;
  onChange: (minutes: number) => void;
}) {
  return (
    <div className="mt-3">
      <div className="flex justify-between items-center">
        <span className="text-sm text-[var(--color-text-muted)]">{label}</span>
        <select
          aria-label={label}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="px-1.5 py-0.5 text-xs border rounded text-[var(--color-text-primary)] outline-none focus:border-[var(--color-accent)]"
          style={{ background: "var(--color-elevated)", borderColor: "var(--color-border)" }}
        >
          <option value={0}>Never</option>
          {options.map((m) => (
            <option key={m} value={m}>
              After {m} min
            </option>
          ))}
        </select>
      </div>
      <span className="text-xs text-[var(--color-text-disabled)] block mt-1">{hint}</span>
    </div>
  );
}

/** Startup-only engine switches: saved to engine.json, applied on restart. */
function EngineToggles() {
  const [opts, setOpts] = useState<EngineOptions | null>(null);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    getEngineOptions()
      .then(setOpts)
      .catch(() => {});
  }, []);
  if (!opts) return null;

  const toggle = (key: keyof EngineOptions) => {
    const next = { ...opts, [key]: !opts[key] };
    setOpts(next);
    setChanged(true);
    setEngineOptions(next).catch(() => {});
  };

  return (
    <>
      <div className="flex justify-between items-center mt-3">
        <div>
          <span className="text-sm text-[var(--color-text-primary)] block">
            One process per tab
          </span>
          <span className="text-xs text-[var(--color-text-disabled)] block">
            Saves ~280 MB with ten tabs. Turns off site isolation (weaker protection between sites):
            embedded frames run in their tab's process. Tabs stay separate.
          </span>
        </div>
        {/* The low-memory model already turns site isolation off. */}
        <CompactToggle
          label="One process per tab"
          value={opts.tabProcessModel || opts.lowMemoryProcessModel}
          onToggle={() => !opts.lowMemoryProcessModel && toggle("tabProcessModel")}
        />
      </div>
      <div className="flex justify-between items-center mt-3">
        <div>
          <span className="text-sm text-[var(--color-text-primary)] block">
            Low-memory process model
          </span>
          <span className="text-xs text-[var(--color-text-disabled)] block">
            Saves ~300–550 MB with many tabs. Turns off site isolation (weaker protection between
            sites) and shares 2 processes across tabs.
          </span>
        </div>
        <CompactToggle
          label="Low-memory process model"
          value={opts.lowMemoryProcessModel}
          onToggle={() => toggle("lowMemoryProcessModel")}
        />
      </div>
      {changed && (
        <button
          type="button"
          onClick={() => void relaunch()}
          className="mt-2 px-2 py-1 text-xs rounded border text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
          style={{ background: "var(--color-elevated)", borderColor: "var(--color-border)" }}
        >
          Restart to apply
        </button>
      )}
    </>
  );
}

function AdblockSettings() {
  const { all, sites, loading } = useAdblockStore();
  const own = Object.keys(sites).length;
  return (
    <>
      <div className="flex justify-between items-center">
        <div>
          <span className="text-sm text-[var(--color-text-primary)] block">
            Block ads and trackers
          </span>
          <span className="text-xs text-[var(--color-text-disabled)] block">
            {loading
              ? "Getting the lists…"
              : "Everywhere but localhost and your environments. The toolbar shield turns it on or off for any one site."}
          </span>
        </div>
        <CompactToggle
          label="Block ads and trackers"
          value={all}
          onToggle={() => void toggleAdblockEverywhere()}
        />
      </div>
      <span className="text-xs text-[var(--color-text-disabled)] block mt-1">
        {own > 0 && `${own} ${own === 1 ? "site has its" : "sites have their"} own setting. `}
        Uses EasyList and EasyPrivacy (easylist.to), downloaded once you turn it on.
      </span>
    </>
  );
}

export function SettingsPanel() {
  const settings = useSettingsStore((s) => s.settings);
  const setPortScanInterval = useSettingsStore((s) => s.setPortScanInterval);
  const update = useSettingsStore((s) => s.update);
  const toggleSettingsPanel = useUIStore((s) => s.toggleSettingsPanel);

  // Read from tauri.conf.json rather than hardcoding — the version shown here
  // and the one the installer stamps are then the same value by construction.
  const [version, setVersion] = useState("");
  useEffect(() => {
    void getVersion().then(setVersion);
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      toggleSettingsPanel();
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleSettingsPanel]);

  return (
    <div
      role="dialog"
      aria-label="Settings"
      className="absolute top-0 right-0 w-[300px] h-full border-l z-50 overflow-y-auto p-4 zynlex-settings-panel"
      style={{
        background: "var(--color-elevated)",
        borderColor: "var(--color-border)",
      }}
    >
      {/* Header */}
      <div className="flex justify-between items-center mb-4">
        <span className="text-sm font-semibold text-[var(--color-text-primary)]">Settings</span>
        <button
          onClick={toggleSettingsPanel}
          className="text-[var(--color-text-disabled)] hover:text-[var(--color-text-primary)]"
          title="Close (Esc)"
          aria-label="Close settings"
        >
          <X size={16} />
        </button>
      </div>

      {/* ── Appearance ──────────────────────────────────────────────── */}
      <SectionHeader>Appearance</SectionHeader>

      <div className="flex gap-1" role="radiogroup" aria-label="Theme">
        <ThemeButton
          label="Dark"
          value="dark"
          current={settings.theme}
          onSelect={(theme) => update({ theme })}
        />
        <ThemeButton
          label="Light"
          value="light"
          current={settings.theme}
          onSelect={(theme) => update({ theme })}
        />
        <ThemeButton
          label="System"
          value="system"
          current={settings.theme}
          onSelect={(theme) => update({ theme })}
        />
      </div>

      <div className="flex justify-between items-center mt-3">
        <div>
          <span className="text-sm text-[var(--color-text-primary)] block">Compact Mode</span>
          <span className="text-xs text-[var(--color-text-disabled)] block">
            Reduce UI chrome size
          </span>
        </div>
        <CompactToggle
          label="Compact Mode"
          value={settings.compactMode}
          onToggle={() => update({ compactMode: !settings.compactMode })}
        />
      </div>

      <div className="flex justify-between items-center mt-3">
        <div>
          <span className="text-sm text-[var(--color-text-primary)] block">Bookmark Bar</span>
          <span className="text-xs text-[var(--color-text-disabled)] block">
            Strip under the toolbar
          </span>
        </div>
        <CompactToggle
          label="Bookmark Bar"
          value={settings.bookmarkBarVisible}
          onToggle={() => update({ bookmarkBarVisible: !settings.bookmarkBarVisible })}
        />
      </div>

      <div className="flex justify-between items-center mt-3">
        <div>
          <span className="text-sm text-[var(--color-text-primary)] block">Vertical Tabs</span>
          <span className="text-xs text-[var(--color-text-disabled)] block">
            Tab list as a left column
          </span>
        </div>
        <CompactToggle
          label="Vertical Tabs"
          value={settings.tabBarPosition === "left"}
          onToggle={() =>
            update({ tabBarPosition: settings.tabBarPosition === "left" ? "top" : "left" })
          }
        />
      </div>

      {/* ── Search Engine ───────────────────────────────────────────── */}
      <SectionHeader>Search Engine</SectionHeader>

      <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label="Search engine">
        {SEARCH_ENGINES.map((engine) => (
          <SearchEngineButton
            key={engine.id}
            label={engine.label}
            value={engine.id}
            current={settings.searchEngine}
            onSelect={(searchEngine) => update({ searchEngine })}
          />
        ))}
      </div>

      {/* ── Ad Blocking ─────────────────────────────────────────────── */}
      <SectionHeader>Ad Blocking</SectionHeader>
      <AdblockSettings />

      {/* ── Port Scanner ────────────────────────────────────────────── */}
      <SectionHeader>Port Scanner</SectionHeader>

      <div className="flex justify-between items-center mb-1">
        <span className="text-sm text-[var(--color-text-muted)]">Scan Interval</span>
        <span className="text-xs text-[var(--color-text-disabled)]">
          {settings.portScanInterval}s
        </span>
      </div>

      <input
        type="range"
        min={5}
        max={60}
        step={5}
        value={settings.portScanInterval}
        onChange={(e) => setPortScanInterval(Number(e.target.value))}
        aria-label="Port scan interval in seconds"
        className="w-full accent-[var(--color-accent)]"
      />

      <span className="text-xs text-[var(--color-text-disabled)] block mt-1">
        How often to scan for running dev servers
      </span>

      <div className="mt-3">
        <span className="text-sm text-[var(--color-text-primary)] block mb-1">Custom Ports</span>
        <div className="flex flex-wrap gap-1 mb-1">
          {settings.customPorts.map((p) => (
            <button
              key={p}
              onClick={() => update({ customPorts: settings.customPorts.filter((x) => x !== p) })}
              title={`Remove port ${p}`}
              className="px-1.5 py-0.5 text-xs rounded font-mono bg-[var(--color-elevated)] text-[var(--color-text-muted)] border border-[var(--color-border)] hover:text-[var(--color-dead)] hover:border-[var(--color-dead)]"
            >
              {p} ×
            </button>
          ))}
        </div>
        <input
          type="number"
          min={1}
          max={65535}
          placeholder="Add a port, then press Enter"
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const port = Number((e.target as HTMLInputElement).value);
            if (!Number.isInteger(port) || port < 1 || port > 65535) return;
            if (!settings.customPorts.includes(port)) {
              update({ customPorts: [...settings.customPorts, port] });
            }
            (e.target as HTMLInputElement).value = "";
          }}
          className="w-full px-2 py-1 text-xs border rounded text-[var(--color-text-primary)] placeholder:text-[var(--color-text-disabled)] outline-none focus:border-[var(--color-accent)]"
          style={{ background: "var(--color-elevated)", borderColor: "var(--color-border)" }}
        />
      </div>

      {/* ── Memory ──────────────────────────────────────────────────── */}
      <SectionHeader>Memory</SectionHeader>

      <MinutesSelect
        label="Suspend hidden tabs"
        hint="Freezes a background tab; it resumes when shown. Localhost tabs are never suspended."
        options={[1, 5, 15, 30]}
        value={settings.suspendHiddenTabsMinutes}
        onChange={(suspendHiddenTabsMinutes) => update({ suspendHiddenTabsMinutes })}
      />
      <MinutesSelect
        label="Discard hidden tabs"
        hint="Closes a background tab's page; it reloads when you click it."
        options={[10, 30, 60]}
        value={settings.discardHiddenTabsMinutes}
        onChange={(discardHiddenTabsMinutes) => update({ discardHiddenTabsMinutes })}
      />
      <div className="flex justify-between items-center mt-3">
        <div>
          <span className="text-sm text-[var(--color-text-primary)] block">
            Adapt to available memory
          </span>
          <span className="text-xs text-[var(--color-text-disabled)] block">
            When RAM runs short, hidden tabs are suspended and discarded sooner. When there is
            plenty, they are kept 3× longer.
          </span>
        </div>
        <CompactToggle
          label="Adapt to available memory"
          value={settings.adaptToMemory}
          onToggle={() => update({ adaptToMemory: !settings.adaptToMemory })}
        />
      </div>
      <EngineToggles />

      {/* ── Environments ────────────────────────────────────────────── */}
      <SectionHeader>Environments</SectionHeader>
      <EnvironmentsSettings />

      {/* ── AI agents ───────────────────────────────────────────────── */}
      <SectionHeader id={AI_AGENTS_SECTION}>AI agents</SectionHeader>
      <AgentSettings />

      {/* ── Snippets ────────────────────────────────────────────────── */}
      <SectionHeader>Snippets</SectionHeader>
      <SnippetsSettings />

      {/* ── Shortcuts ───────────────────────────────────────────────── */}
      <SectionHeader>Shortcuts</SectionHeader>
      <ShortcutsSettings />

      {/* ── Home Page ───────────────────────────────────────────────── */}
      <SectionHeader>Home Page</SectionHeader>

      <input
        type="text"
        placeholder="zynlex://home"
        value={settings.homePage}
        onChange={(e) => update({ homePage: e.target.value })}
        className="w-full px-2 py-1 text-xs border rounded text-[var(--color-text-primary)] placeholder:text-[var(--color-text-disabled)] outline-none focus:border-[var(--color-accent)]"
        style={{ background: "var(--color-elevated)", borderColor: "var(--color-border)" }}
      />
      <span className="text-xs text-[var(--color-text-disabled)] block mt-1">
        Where new tabs land. Leave as <code>zynlex://home</code> for the built-in start page.
      </span>

      {/* ── About ───────────────────────────────────────────────────── */}
      <div className="text-xs text-[var(--color-text-disabled)] mt-6 space-y-1">
        <div>ZYNLEX Browser{version && ` v${version}`}</div>
        <div>Open source · Zero telemetry · Zero accounts</div>
        <UpdateCheck />
      </div>
    </div>
  );
}

function UpdateCheck() {
  const { update, phase, lastCheck, check } = useUpdatesStore();
  const status =
    phase === "checking"
      ? "Checking…"
      : update
        ? `Version ${update.version} is available — use the Update button in the toolbar.`
        : lastCheck === "up-to-date"
          ? "You're on the latest version."
          : lastCheck === "error"
            ? "Couldn't reach GitHub to check for updates."
            : "";
  return (
    <div className="pt-1 space-y-1">
      <button
        type="button"
        onClick={() => void check()}
        disabled={phase === "checking" || phase === "downloading"}
        className="px-2 py-1 rounded border whitespace-nowrap text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
        style={{ background: "var(--color-elevated)", borderColor: "var(--color-border)" }}
      >
        Check for updates
      </button>
      {status && <div>{status}</div>}
    </div>
  );
}
