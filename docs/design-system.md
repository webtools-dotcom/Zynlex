# Design System

ZYNLEX is a developer tool, not a consumer app. Its UI is infrastructure: the
webview — the content the developer is building — should be the loudest thing on
screen, and everything else recedes.

All colors, spacing, radii, and motion timings live in `src/index.css`'s `@theme`
block as CSS custom properties. Components reference the tokens
(`var(--color-*)`, `text-[var(--text-*)]`) rather than hardcoded hex values or
Tailwind's default scale, so retheming is a one-file change.

## Color tokens

Current palette is "Ivory refined": a warm off-black base with a pale ivory accent,
defined once in `src/index.css` and consumed everywhere via `@theme`.

- **Surfaces** — a strict three-layer stack: `base` → `surface` → `elevated`.
  Tab bar, toolbar, sidebar and status bar are all `base`, one quiet frame
  around the page; `surface` is for fields (the address bar), and `active` fills
  the selected item.
  Popovers and the command palette are always `elevated`. Never invert the
  stack.
- **Accent** (`--color-accent`) — interaction only: focus rings, drop
  markers, links and primary buttons. The active tab and other selected items
  are a filled `--color-active` shape, not an accent line.
- **Liveness** (`--color-live` / `--color-dead` / `--color-warn`) — reserved for
  server-liveness state only, never reused for generic success/error, so the
  signal stays trustworthy at a glance.
- **HTTP method/status colors** — used only in the Network panel and API
  Tester, always as colored text against `--color-elevated`, never as a
  background.
- **Console severity** (`--color-console-error` / `--color-console-warn`) —
  the tab error badge, the sidebar and status-bar counts and the Console panel
  only, as text color.
- **Production marker** (`--color-env-prod`) — the environment switcher and
  the toolbar's bottom edge and address-bar outline while the active tab is on
  an environment marked production. Same 1px widths as normal, so the content
  area never moves.

- **Harbour** (`--color-scene-*`, and `--color-console-error` for flares) — the
  home page's scene only (`components/panels/harbourScene.ts`). It moves on its
  own, unlike the rest of the UI, so it stops when the window loses focus (unless
  an agent is working), honors `prefers-reduced-motion`, and has an off switch
  in Settings.

## Typography

`--font-ui` is Geist, for everything people read. `--font-mono` is Geist Mono, for
values only: addresses, ports, counts, shortcuts, code. Both are bundled (the CSP
allows fonts from the app itself only). Labels and headings are sentence case at
normal letter spacing; no all-caps section titles.

Type scale is rem-based (`--text-micro` through `--text-lg`), so root font-size
(16px, 14px in compact mode) drives density uniformly. There is deliberately no
`--text-base` step — `--color-base` already claims the `.text-base` Tailwind
utility name, so a `--text-base` custom property would collide with it silently
(Tailwind would emit `text-base` as the *color* utility, not a font-size one).
Use `text-[1rem]` where you need that size explicitly.

## Layout architecture

```
┌──────────────────────────────────────────────────────────────┐
│  TAB BAR                  data-tauri-drag-region              │
├──────────────────────────────────────────────────────────────│
│  TOOLBAR                                                      │
├────────────────────────┬─────────────────────────────────────│
│  SIDEBAR (collapsible) │   WEBVIEW (fills remaining space)   │
│                        ├─────────────────────────────────────│
│                        │   BOTTOM PANEL (resizable, optional) │
├────────────────────────┴─────────────────────────────────────│
│  STATUS BAR                                                   │
└──────────────────────────────────────────────────────────────┘
```

The sidebar shows the workspace name, the live servers and every tool by name.
Opening a tool replaces that list; its name at the top goes back. Tools are never
icon-only there.

Settings is a page over the whole content area (`SettingsPage.tsx`), never a panel
beside it: the tab has to be hidden while any of our UI is over it, so a partial
panel leaves an empty hole next to it. Going to a tab or navigating closes it.

Zone boundaries use a single `1px solid var(--color-border-subtle)` line: under the
toolbar, and beside the sidebar and vertical tabs. The tab bar and the status bar
have none. No shadows or
gradients as zone separators.

## Tauri platform constraints

- **Drag region.** `data-tauri-drag-region` goes on the tab bar container only —
  it does not inherit to children, and applying it to tab items, buttons, or
  inputs breaks their click handlers.
- **No browser storage.** `localStorage`/`sessionStorage` are unavailable
  under Tauri's security model. All persistence goes through Zustand stores,
  which write to disk via Tauri IPC.
- **Native confirm/prompt are unreachable.** `window.confirm()` and
  `window.prompt()` render *behind* the child webview and can never be
  clicked. Every destructive action uses the in-panel `ConfirmButton`
  (Sure?/No, Escape or ~4s to disarm) instead.

## Motion

`--duration-instant/fast/normal/slow` (0/80/120/150ms) and `--ease-out`/
`--ease-snap` are the single source of truth for all chrome motion — hover/active
feedback uses `duration-fast`, mount/dismiss animations (panel switch, toasts,
command palette) use `duration-normal`. `prefers-reduced-motion` disables all of
it.

Never animate a property that changes content-area geometry (sidebar width,
panel resize): the child webview's native window handle can't animate in step
with a CSS transition, so the chrome visibly slides while the page snaps to its
new bounds in one frame.

## Hard rules

1. No `rounded-xl`/`rounded-2xl` in chrome UI — max `--radius-lg` (9px).
2. No `shadow-*` for elevation. Depth comes from the surface stepping
   (`base`→`surface`→`elevated`), not shadows.
3. No `backdrop-blur` — too GPU-heavy for the memory budget this app is
   measured against (see `scripts/measure.ps1`).
4. No `hover:scale-*` on chrome elements — hover state is a background-color
   change only.
5. No motion longer than 150ms on any chrome interaction.
6. No `localStorage`/`sessionStorage` anywhere.
7. Nothing floats over the tab area (dropdowns, popovers, toasts): the tab is a
   native child window on top and hides it. Toasts show in the status bar.

## CSS gotcha

Never put a `*/`-shaped substring inside a CSS comment — it prematurely closes
the comment block and can silently break the build. Vite keeps serving the last
good CSS on a parse failure, so the breakage is easy to miss until a much later
diff.
