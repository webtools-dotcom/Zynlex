/**
 * Settings, as a page over the whole content area: sections on the left, the
 * open one on the right. It covers everything because the tab is hidden while
 * it is open (a native child webview would paint over it), so anything less
 * than full size leaves a bare hole where the page was.
 *
 * Mounted by RootLayout while useUIStore.settingsPanelOpen is true. All edits
 * persist via the Zustand settings store.
 */
import { type ReactNode, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { X } from "lucide-react";
import { AgentSettings } from "@/components/panels/AgentSettings";
import { EnvironmentsSettings } from "@/components/panels/EnvironmentsSettings";
import { ShortcutsSettings } from "@/components/panels/ShortcutsSettings";
import { SnippetsSettings } from "@/components/panels/SnippetsSettings";
import { toggleAdblockEverywhere } from "@/lib/adblock";
import { SEARCH_ENGINES, type SearchEngineId } from "@/lib/url";
import { type EngineOptions, getEngineOptions, setEngineOptions } from "@/services/browser";
import { useAdblockStore } from "@/stores/adblock";
import { useSettingsStore } from "@/stores/settings";
import { type SettingsSection, useUIStore } from "@/stores/ui";
import { useUpdatesStore } from "@/stores/updates";
import type { ThemeMode } from "@/types";

const field =
  "px-2 py-1 text-sm border rounded-md bg-[var(--color-surface)] border-[var(--color-border)] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-disabled)] outline-none focus:border-[var(--color-accent)]";
const button =
  "px-2.5 py-1 text-sm rounded-md border whitespace-nowrap bg-[var(--color-surface)] border-[var(--color-border)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] disabled:opacity-50";

/** One setting: its name and what it does on the left, the control on the right. */
function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 border-b border-[var(--color-border-subtle)] last:border-b-0">
      <div className="flex-1 min-w-[200px]">
        <span className="text-sm text-[var(--color-text-primary)] block">{label}</span>
        {hint && (
          <span className="text-xs text-[var(--color-text-muted)] block mt-0.5">{hint}</span>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** `label` is the setting's name: the visible text beside the switch isn't tied to it. */
function Switch({
  value,
  onToggle,
  label,
}: {
  value: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      role="switch"
      aria-label={label}
      aria-checked={value}
      className={
        "inline-flex h-5 w-9 items-center rounded-full border-2 border-transparent transition-colors " +
        (value ? "bg-[var(--color-accent)]" : "bg-[var(--color-border)]")
      }
    >
      <span
        className={
          "pointer-events-none block h-4 w-4 rounded-full transition-transform " +
          (value
            ? "translate-x-4 bg-[var(--color-text-inverse)]"
            : "translate-x-0 bg-[var(--color-text-muted)]")
        }
      />
    </button>
  );
}

function ToggleRow({
  label,
  hint,
  value,
  onToggle,
}: {
  label: string;
  hint: ReactNode;
  value: boolean;
  onToggle: () => void;
}) {
  return (
    <Row label={label} hint={hint}>
      <Switch label={label} value={value} onToggle={onToggle} />
    </Row>
  );
}

function SelectRow({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint: string;
  value: string | number;
  options: { value: string | number; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <Row label={label} hint={hint}>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={field}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

const minutes = (options: number[]) => [
  { value: 0, label: "Never" },
  ...options.map((m) => ({ value: m, label: `After ${m} min` })),
];

function General() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  return (
    <>
      <SelectRow
        label="Search engine"
        hint="Used when what you type isn't an address."
        value={settings.searchEngine}
        options={SEARCH_ENGINES.map((e) => ({ value: e.id, label: e.label }))}
        onChange={(v) => update({ searchEngine: v as SearchEngineId })}
      />
      <Row
        label="Home page"
        hint={
          <>
            Where new tabs land. <code>zynlex://home</code> is the built-in one.
          </>
        }
      >
        <input
          type="text"
          aria-label="Home page"
          placeholder="zynlex://home"
          spellCheck={false}
          value={settings.homePage}
          onChange={(e) => update({ homePage: e.target.value })}
          className={`${field} w-56`}
        />
      </Row>
      <ToggleRow
        label="Harbour on the home page"
        hint="Your dev servers as boats by a lighthouse. Off shows them as a plain list."
        value={settings.homeScene}
        onToggle={() => update({ homeScene: !settings.homeScene })}
      />
      <About />
    </>
  );
}

function About() {
  // Read from tauri.conf.json rather than hardcoding — the version shown here
  // and the one the installer stamps are then the same value by construction.
  const [version, setVersion] = useState("");
  useEffect(() => {
    void getVersion().then(setVersion);
  }, []);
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
            : "Open source · Zero telemetry · Zero accounts";
  return (
    <Row label={`ZYNLEX${version && ` ${version}`}`} hint={status}>
      <button
        type="button"
        onClick={() => void check()}
        disabled={phase === "checking" || phase === "downloading"}
        className={button}
      >
        Check for updates
      </button>
    </Row>
  );
}

function Appearance() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  return (
    <>
      <SelectRow
        label="Theme"
        hint="System follows Windows."
        value={settings.theme}
        options={[
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
          { value: "system", label: "System" },
        ]}
        onChange={(v) => update({ theme: v as ThemeMode })}
      />
      <ToggleRow
        label="Compact mode"
        hint="Smaller text and controls."
        value={settings.compactMode}
        onToggle={() => update({ compactMode: !settings.compactMode })}
      />
      <ToggleRow
        label="Bookmark bar"
        hint="Strip under the toolbar."
        value={settings.bookmarkBarVisible}
        onToggle={() => update({ bookmarkBarVisible: !settings.bookmarkBarVisible })}
      />
      <ToggleRow
        label="Vertical tabs"
        hint="Tab list as a left column."
        value={settings.tabBarPosition === "left"}
        onToggle={() =>
          update({ tabBarPosition: settings.tabBarPosition === "left" ? "top" : "left" })
        }
      />
    </>
  );
}

function AdBlocking() {
  const { all, sites, loading } = useAdblockStore();
  const own = Object.keys(sites).length;
  return (
    <>
      <ToggleRow
        label="Block ads and trackers"
        hint={
          loading
            ? "Getting the lists…"
            : "Everywhere but localhost and your environments. The toolbar shield turns it on or off for any one site."
        }
        value={all}
        onToggle={() => void toggleAdblockEverywhere()}
      />
      <p className="text-xs text-[var(--color-text-muted)] mt-1">
        {own > 0 && `${own} ${own === 1 ? "site has its" : "sites have their"} own setting. `}
        Uses EasyList and EasyPrivacy, downloaded from easylist.to (or Adblock Plus, when that's slow) and kept up to date while it's on.
      </p>
    </>
  );
}

function DevServers() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const setPortScanInterval = useSettingsStore((s) => s.setPortScanInterval);
  return (
    <>
      <Row label="Scan interval" hint="How often to look for running dev servers.">
        <div className="flex items-center gap-3">
          <input
            type="range"
            min={5}
            max={60}
            step={5}
            value={settings.portScanInterval}
            onChange={(e) => setPortScanInterval(Number(e.target.value))}
            aria-label="Port scan interval in seconds"
            className="w-36 accent-[var(--color-accent)]"
          />
          <span className="w-8 text-right font-mono text-xs text-[var(--color-text-muted)]">
            {settings.portScanInterval}s
          </span>
        </div>
      </Row>
      <Row label="Custom ports" hint="Watched as well as the usual ones.">
        <input
          type="number"
          aria-label="Add a port"
          min={1}
          max={65535}
          placeholder="Port, then Enter"
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const input = e.currentTarget;
            const port = Number(input.value);
            if (!Number.isInteger(port) || port < 1 || port > 65535) return;
            if (!settings.customPorts.includes(port)) {
              update({ customPorts: [...settings.customPorts, port] });
            }
            input.value = "";
          }}
          className={`${field} w-40`}
        />
      </Row>
      {settings.customPorts.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {settings.customPorts.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => update({ customPorts: settings.customPorts.filter((x) => x !== p) })}
              title={`Remove port ${p}`}
              className="px-2 py-0.5 text-xs rounded font-mono bg-[var(--color-surface)] text-[var(--color-text-muted)] border border-[var(--color-border)] hover:text-[var(--color-text-primary)]"
            >
              {p} ×
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function Memory() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);

  // Startup-only engine switches: saved to engine.json, applied on restart.
  const [engine, setEngine] = useState<EngineOptions | null>(null);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    getEngineOptions()
      .then(setEngine)
      .catch(() => {});
  }, []);
  const toggleEngine = (key: keyof EngineOptions) => {
    if (!engine) return;
    const next = { ...engine, [key]: !engine[key] };
    setEngine(next);
    setChanged(true);
    setEngineOptions(next).catch(() => {});
  };

  return (
    <>
      <SelectRow
        label="Suspend hidden tabs"
        hint="Freezes a background tab; it resumes when shown. Localhost tabs are never suspended."
        value={settings.suspendHiddenTabsMinutes}
        options={minutes([1, 5, 15, 30])}
        onChange={(v) => update({ suspendHiddenTabsMinutes: Number(v) })}
      />
      <SelectRow
        label="Discard hidden tabs"
        hint="Closes a background tab's page; it reloads when you click it."
        value={settings.discardHiddenTabsMinutes}
        options={minutes([10, 30, 60])}
        onChange={(v) => update({ discardHiddenTabsMinutes: Number(v) })}
      />
      <ToggleRow
        label="Adapt to available memory"
        hint="When RAM runs short, hidden tabs are suspended and discarded sooner. When there is plenty, they are kept 3× longer."
        value={settings.adaptToMemory}
        onToggle={() => update({ adaptToMemory: !settings.adaptToMemory })}
      />
      {engine && (
        <>
          {/* The low-memory model already turns site isolation off. */}
          <ToggleRow
            label="One process per tab"
            hint="Saves ~280 MB with ten tabs. Turns off site isolation (weaker protection between sites): embedded frames run in their tab's process. Tabs stay separate."
            value={engine.tabProcessModel || engine.lowMemoryProcessModel}
            onToggle={() => !engine.lowMemoryProcessModel && toggleEngine("tabProcessModel")}
          />
          <ToggleRow
            label="Low-memory process model"
            hint="Saves ~300–550 MB with many tabs. Turns off site isolation (weaker protection between sites) and shares 2 processes across tabs."
            value={engine.lowMemoryProcessModel}
            onToggle={() => toggleEngine("lowMemoryProcessModel")}
          />
        </>
      )}
      {changed && (
        <button type="button" onClick={() => void relaunch()} className={`${button} mt-3`}>
          Restart to apply
        </button>
      )}
    </>
  );
}

const SECTIONS: { id: SettingsSection; title: string; Body: () => ReactNode }[] = [
  { id: "general", title: "General", Body: General },
  { id: "appearance", title: "Appearance", Body: Appearance },
  { id: "adblock", title: "Ad blocking", Body: AdBlocking },
  { id: "servers", title: "Dev servers", Body: DevServers },
  { id: "memory", title: "Memory", Body: Memory },
  { id: "environments", title: "Environments", Body: EnvironmentsSettings },
  { id: "agents", title: "AI agents", Body: AgentSettings },
  { id: "snippets", title: "Snippets", Body: SnippetsSettings },
  { id: "shortcuts", title: "Shortcuts", Body: ShortcutsSettings },
];

export function SettingsPage() {
  const sectionId = useUIStore((s) => s.settingsSection);
  const openSettings = useUIStore((s) => s.openSettings);
  const closeSettings = useUIStore((s) => s.closeSettings);
  const section = SECTIONS.find((s) => s.id === sectionId) ?? SECTIONS[0];

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      closeSettings();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeSettings]);

  return (
    <section
      aria-label="Settings"
      className="absolute inset-0 z-50 flex bg-[var(--color-base)] zynlex-panel-enter"
    >
      <nav
        aria-label="Settings sections"
        className="w-[190px] shrink-0 overflow-y-auto px-3 py-6 border-r border-[var(--color-border-subtle)]"
      >
        <h1 className="px-3 mb-3 text-lg font-medium text-[var(--color-text-primary)]">Settings</h1>
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => openSettings(s.id)}
            aria-current={s.id === section.id ? "page" : undefined}
            className={
              "w-full h-8 px-3 rounded-md text-left text-sm transition-colors " +
              (s.id === section.id
                ? "bg-[var(--color-active)] text-[var(--color-text-primary)]"
                : "text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-hover)]")
            }
          >
            {s.title}
          </button>
        ))}
      </nav>
      {/* Keyed, so a section opens at its top instead of where the last one was scrolled to. */}
      <div key={section.id} className="flex-1 min-w-0 overflow-y-auto px-8 py-6">
        <div className="max-w-[640px]">
          <h2 className="mb-3 text-lg font-medium text-[var(--color-text-primary)]">
            {section.title}
          </h2>
          <section.Body />
        </div>
      </div>
      <button
        type="button"
        onClick={closeSettings}
        title="Close (Esc)"
        aria-label="Close settings"
        className="absolute top-4 right-5 h-8 pl-2 pr-3 flex items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] text-sm text-[var(--color-text-primary)] hover:bg-[var(--color-hover)] transition-colors"
      >
        <X size={16} />
        Close
      </button>
    </section>
  );
}
