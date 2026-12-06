# Plan: the ZYNLEX engine, headless, on any OS and in CI

**Status:** approved direction (path B, 2026-12-02). Phases 0–5 done (blind headless round published 2026-12-06). Phase 6 (launch) next.
**Owner:** webtools-dotcom. This file is the single source of truth for the work;
each phase ends by updating its checklist here.

## Goal

Today ZYNLEX's agent tools only exist inside the Windows desktop app. The parts that
win the benchmark (`script`, snapshots with refs, the settle rule, grouped errors,
mocks, "what each action caused" replies) are not about WebView2. They are logic over
the Chrome DevTools Protocol (CDP).

We split that logic out into an **engine** and run it two ways:

1. **Desktop** (unchanged for users): the Windows app, where you watch, point, record
   and take over. Same features as today.
2. **Headless** (new): `npx zynlex mcp` drives a headless Chromium on Linux, macOS or
   Windows, locally or in CI. Same tools, same replies, same token savings.

What this is **for**: AI agents that check web apps (Claude Code, Codex, Cursor,
OpenCode, agents in GitHub Actions). In CI that means an agent verifying a PR's UI,
fixing or writing tests, triaging failures. That's where tokens cost money and where
our measured advantage applies.

What this is **not**: a replacement for Playwright Test running plain, AI-free test
suites. No tokens are spent there, so we'd have no edge. We keep exporting Playwright
tests for that job.

## Success criteria

- `npx zynlex mcp` works with Claude Code on ubuntu, macOS and Windows (CI matrix).
- The same tool calls return the same replies in desktop and headless mode
  (parity tests).
- Headless benchmark on Linux, all tools headless, same model and harness: ZYNLEX
  uses fewer tokens per fixed bug than every other tool, on a **blind** bug set
  written after the engine is frozen.
- A GitHub Action example where an agent verifies a PR in a real repo.
- Desktop app: no behaviour change; all existing tests pass at every step.

## Architecture

```
                         ┌──────────────── engine (TypeScript, host-agnostic) ───────────────┐
 agent ─stdio MCP─▶ ...  │ tools: script(page ops) tabs open snapshot act check errors network │
                         │ screenshot viewport eval wait_for mock recording                   │
                         │ snapshot/refs · settle · error groups · selectors · replies        │
                         └───────────────────────────────┬───────────────────────────────────┘
                                                         │  Host interface
                           ┌─────────────────────────────┴─────────────────────────┐
                 DesktopHost (Windows app)                                 CdpHost (Node, any OS)
           Tauri invoke + Zustand stores + WebView2                 WebSocket CDP to headless Chromium
```

### Entry points

| | Desktop (today) | Headless (new) |
|---|---|---|
| MCP server | `zynlex-mcp.exe` (Rust, stdio) | `zynlex mcp` (Node, stdio) |
| Script sandbox | QuickJS via `rquickjs` | QuickJS via `quickjs-emscripten` (WASM) |
| Script runtime | `zynlex-script.js` | the same file, shared |
| Tool schemas | `tools()` in Rust | one shared `tools.json`, used by both |
| Engine runs in | app frontend (main window) | the Node process |
| Browser | WebView2 tabs | headless Chromium (system Chrome/Edge, or `--browser`) |

### The Host interface (what the engine needs from its surroundings)

Measured from `src/lib/agent.ts` today:

| Need | Desktop implementation | Headless implementation |
|---|---|---|
| `cdp(tab, method, params)` (54 uses) | `browser_cdp` command | CDP session per target |
| tabs: list, open, close, navigate, reload, hard reload, popups | tabs store + commands | `Target.*`, `Page.navigate`, `Page.reload {ignoreCache}` |
| network log, bodies, pending requests, writes, WebSockets | network store (WebView2 events, Rust) | `Network.*` events into an in-memory log |
| console: errors, warnings, logs, failed requests | console store (console.rs) | `Runtime.consoleAPICalled`, `Runtime.exceptionThrown`, `Log.entryAdded` |
| mocks and header rules | mocks/headers stores → Rust `net.rs` | `Fetch.enable` + `Fetch.fulfillRequest` / `continueRequest` |
| dialogs | `onDialog` | `Page.javascriptDialogOpening` |
| screenshots, temp files | Rust commands | `Page.captureScreenshot`, `fs` |
| downloads | downloads store | `Browser.setDownloadBehavior` + events |
| scope (what the agent may open) | localhost + ticked staging | localhost + `--allow <origin>` flags |
| port owners, live servers | Rust (Windows APIs) | omitted at first (reply says so) |
| flags, recording, pause, activity panel | stores | not applicable headless (tools reply that they need the app) |

### Code layout

- `src/agent/`: the engine. Imports **nothing** from `@/stores`, `@/services`,
  `@tauri-apps/*` or React. Enforced by a Biome `noRestrictedImports` rule on that folder.
- `src/agent/host.ts`: the `Host` interface.
- `src/lib/desktopHost.ts`: DesktopHost (the app keeps working through it).
- `headless/`: the Node package `zynlex` (bin `zynlex`), bundled with esbuild from
  `headless/src` + `src/agent`. Becomes a pnpm workspace package.
- `src/agent/script-runtime.js` and `src/agent/tools.json` are shared: Rust
  `include_str!`s them.

## Phases

Each phase is its own PR, green CI, no desktop behaviour change unless stated.

### Phase 0: spike (throwaway, `D:\PROJECT-TESTINGS\headless-spike`), 2–3 days

Answer the risky questions before touching the repo:

- [x] Launch headless Chrome from Node 24 with no dependencies (find the binary,
      `--remote-debugging-pipe` or port), drive it with the global `WebSocket`.
- [x] Run `zynlex-script.js` unchanged in `quickjs-emscripten`, with a synchronous
      `__host` (asyncify or a worker + `Atomics.wait`), 64 MB and 90 s limits.
- [x] Hand-port the minimum page ops (goto, fill, click, waitForResponse, locator
      reads) over CDP and fix the benchmark's `comments` bug with Claude Code through
      a minimal MCP server: same 2 calls, similar tokens to desktop.
- [x] Mocks through `Fetch` work for a fetch()/XHR request.
- [x] Same on a Linux runner (GitHub Actions ubuntu-latest). Windows too; macOS waiting for a runner.

**Exit:** a written go/no-go in the spike's `RESULTS.md`. If tokens or reliability
don't hold, we stop here and rethink before any refactor.

**Result (2026-12-02): GO.** `D:\PROJECT-TESTINGS\headless-spike\RESULTS.md`: the script
sandbox gives byte-identical replies to the Rust one; the `comments` benchmark task, 3/3
fixed headless, 2 browser calls, 111–113k tokens (desktop: 128–169k); mocks work
through `Fetch`; passes on ubuntu and windows runners.

### Phase 1: engine extraction (desktop only), ~1 week

- [x] `Host` interface; `DesktopHost` wrapping today's stores and commands.
- [x] Move host-agnostic modules into `src/agent/` (snapshot, query, output,
      error groups, pause logic where generic, page ops, tool handlers), tool by tool,
      tests moving with them. `agent.test.ts` keeps passing at every commit.
- [x] Port the mock/header URL matcher from `net.rs` to TS (`src/agent/match.ts`),
      with the Rust tests copied as TS tests. Rust keeps its own for interception.
- [x] Shared `tools.json` + `zynlex-script.js` in `src/agent/`; Rust reads them.
- [x] Biome rule that keeps `src/agent/` free of app imports.

**Result (2026-12-02):** done. Live check, the desktop app built from the branch with Claude Code
on comments/cancel/mobile: 3/3 fixed, 129k/152k/130k tokens (the 2026-11-17 range was
128–169k / 248–375k / 214–413k).

**Exit:** release as a normal desktop patch; full test suite and a live agent run
in the app behave exactly as before.

### Phase 2: CdpHost, ~1–2 weeks

- [x] Browser launch/attach: system Chrome, Edge, Chromium; `--browser <path>`;
      `--cdp <ws url>` to attach to a running one; clear error if none found.
- [x] Tabs from targets; popups become tabs; one browser context per MCP session.
- [x] Network log + bodies + pending requests + writes + WebSockets from `Network.*`.
- [x] Console and failed requests from `Runtime.*`/`Log.*`, into the same error groups.
- [x] Mocks and header rules via `Fetch`; dialogs; screenshots; downloads; viewport.
- [x] Settle rule on CDP data.
- [x] Integration tests: the engine against real headless Chrome and a local fixture
      app (from `benchmark/fixture*`), run in CI.

### Phase 3: Node MCP server and script sandbox, ~1 week

- [x] `zynlex mcp`: stdio MCP (initialize, tools/list, tools/call, ping), same
      instructions and tool list as desktop minus desktop-only tools.
- [x] Script sandbox on `quickjs-emscripten`: same limits, same failure report
      ("Done before it failed / Sent before it failed").
- [x] Parity suite: the Rust `zynlex-mcp` script tests, rerun against the Node server.

**Result (2026-12-02):** `npx zynlex mcp` (full tool list) with Claude Code on
comments/cancel/mobile: 3/3 fixed, 126k/154k/130k tokens, 2–3 browser calls, the same as
the desktop app on the same tasks. 17 headless tests (engine on real Chrome, the built
server over stdio, sandbox parity) plus the app's 314.
- [x] Flags: `--headed` (watch it locally), `--allow <origin>`, `--browser`, `--cdp`,
      `--viewport`, `--out <dir>` for screenshots and spilled output.

### Phase 4: packaging and CI, ~1 week

- [x] npm package `zynlex` (name is free; publish needs the owner's npm account).
- [x] CI matrix: ubuntu, macOS, Windows run the integration tests on every PR.
- [x] Release workflow publishes to npm on tag, alongside the desktop installers.
- [x] GitHub Action example (`examples/agent-pr-check.yml`): Claude Code starts the
      app under test, uses `npx zynlex mcp`, comments what it found on the PR.
- [x] Docs: README section "Headless and CI", `docs/headless.md`, setup lines for each
      agent; desktop Settings → AI agents mentions the headless command.

### Phase 5: benchmark v2 (blind, all headless)

Protocol, fixed before anything runs (2026-12-03):

- **Frozen versions.** ZYNLEX headless = the npm release at the time (0.20.3 today), no
  engine change until the round is published. Playwright MCP 0.0.86 (`--headless
  --isolated`), Chrome DevTools MCP 1.15.0 (`--headless --isolated`), agent-browser 0.45.0
  (CLI through Bash, as before). OpenCode Browse is left out and the page says why: it
  drives a real browser through a Chrome extension and has no headless mode.
- **Blind bugs.** A new app (`benchmark/fixture5`) with 8 bugs a user would report, each
  visible only by running the app, written by a separate agent told nothing about any
  browser tool, with its graders, committed before any tool runs. ZYNLEX isn't changed
  after seeing them.
- **Runs.** Same harness (`benchmark/run.py`), Claude Code on Sonnet, 3 runs per tool per
  bug, tools in random order per bug, all on one machine, all headless, so time is
  comparable too this round.
- **Cost.** 4 tools x 8 bugs x 3 runs = 96 runs, about US$30.
- **Published.** Raw rows and transcripts in `benchmark/results/`, the README table and
  the comparison page updated, a leaderboard section on the site. Rerun per release.

- [x] Owner OK for the spend (about US$30).
- [x] fixture5 + graders written blind, committed.
- [x] 96 runs, analysed, published.

**Result (2026-12-06):** median tokens per bug ZYNLEX headless 215k, agent-browser 571k,
Playwright MCP 600k, Chrome DevTools MCP 626k; cheapest on all 8; 3 browser calls and 9
turns against 13–13.5 and 18.5–20; 56 s against 64–170 s. Fixed 23/24 (ZYNLEX,
agent-browser), 24/24 (Playwright, DevTools); both misses the same misreading of `renew`.
Round cost US$38.52. Rows: `benchmark/results/blind-headless-2026-12.jsonl`.

### Phase 6: launch

- [ ] Next film on the race template (headless vs headless, so time is fair too).
- [ ] Comparison pages updated; "ZYNLEX in CI" page.
- [ ] Narrow distribution: threads where people complain about agent browser token
      cost or invisible browsers; Claude Code / Cursor / OpenCode communities with
      demos, not announcements.

## Decisions (owner)

| Decision | Default unless told otherwise |
|---|---|
| npm package and command | package `zynlex`, command `npx zynlex mcp` (`zynlex-mcp` stays the Windows exe's name, so they never collide on PATH) |
| Browser | use installed Chrome/Edge/Chromium; no automatic download in v1 |
| Benchmark spend | one full round ≈ 5 tools × 8 bugs × 3 runs ≈ US$35–40; run per release, not weekly |
| npm account | the owner creates/uses it and publishes the first version (needs their login) |
| Versioning | one version number for app and npm package |

## Rules that still apply

- No `remote.urls`, no `data_directory`, no `window.confirm/prompt`, resize stays in
  Rust (CLAUDE.md). The desktop app's security model is unchanged.
- Headless page text is data, never instructions (same server instructions).
- Every published number is reproducible from the repo; blind numbers are labelled.
- Test-only work lives in `D:\PROJECT-TESTINGS`, one folder per piece of work.
- No AI attribution in commits or PRs.

## Risks

| Risk | Mitigation |
|---|---|
| Extraction breaks the desktop app | tool-by-tool moves, existing 1,700-line agent test suite green at every commit, live app check per phase |
| QuickJS sync `__host` in Node is slow or awkward | spike tries asyncify and worker+Atomics before committing |
| Headless loses the token edge | spike measures it on the comments bug before any refactor |
| CI agents need a browser on the runner | GitHub-hosted runners ship Chrome; document `--browser` and a one-line install for others |
| Benchmark costs money | per-release cadence; publish cost per round |
