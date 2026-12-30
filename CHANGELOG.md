# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.25.0] - 2026-12-31

### Added

- The home page is a harbour. Each dev server is a boat you click to open; one whose page has errors sends up a flare, and an agent at work rows between them. With nothing running it is a lighthouse and quiet water. The beam follows the mouse, the sky follows the clock, and something different hides in the water every day. Settings → General turns it off for the plain list.

### Changed

- Ad and tracker blocking is on by default, also after updating from a version where it was off. Turn it off in Settings → Ad blocking, or for one site with the shield. Localhost and your environments are still left alone. Started offline, ZYNLEX gets the lists within a minute of being back online, and when easylist.to is slow it takes them from Adblock Plus's copy.
- Settings is a full page with sections on the left, instead of a narrow panel beside an empty screen.

### Fixed

- The screenshot button copies the picture, ready to paste, as well as saving it to Downloads. It takes what you see; Screenshot Full Page is in `Ctrl+K`. On a new tab it takes the home page instead of failing.
- Screenshot Full Page includes everything on a page that scrolls inside its own container.
- ZYNLEX used over half a processor core for as long as any dev server was running, because the green dot beside it pulsed. The glow is steady now, and the same window takes a few percent.
- Settings opened from viewport mode. It used to stay hidden behind the devices.
- Phone-size view: mocked responses, header rules and ad blocking now work there too. It used to get the real responses.
- Reload also reloads the phone-size view. It reloaded only the page hidden behind it.

## [0.24.0] - 2026-12-27

### Added

- Agent `script` has `expect`, with the usual checks (`toBeVisible`, `toHaveText`, `toHaveURL`, `toHaveCount`, `toBe`, `.not` and so on), and also `page.on('console' | 'pageerror' | 'request' | 'response')`, `waitForEvent('download')`, `locator.filter({ has, hasNot, hasNotText })`, `.or()`, `.and()`, regular expressions for text, heading levels, and options on every action (`button`, `modifiers`, `clickCount`, `force`).
- Agents can work inside iframes from another site, such as Stripe's card form: `frameLocator()` and `page.frames()` in a `script`, and refs in `snapshot` when the frame has a form or runs on your machine. In the app the frame's site has to be one agents may use, like any page.
- Agent `snapshot`: cards and rows with a click handler but no role are listed as `clickable "…" [e12]`. They were plain text the agent had no way to click.
- Agent `act`: `dblclick` and `rightclick`.
- Agent `screenshot` returns the picture itself, which saves the agent a turn to read the file.
- Agent `network id`: the body the page sent.
- Network panel: request headers and the body that was sent.
- Tabs show the site's icon.
- Bookmarks can be imported from the file Chrome, Edge, Firefox and Brave export.
- Headless finds Brave, and reports downloads.

### Changed

- The agent's tool list, sent with every turn, is 13% shorter.
- Pages that never go quiet (a clock, polling, ads) no longer hold the agent up: three clicks on a page with a ticking clock take 7 s instead of 42 s.
- A page that couldn't load says why (connection refused, unknown host) and asks if the dev server is running.

### Fixed

- Sign-in popups work ("Sign in with Google" and the like). They opened as a tab with no link to the page that opened them, so the sign-in never finished. `window.open('')` and `blob:` windows came up blank.
- Copy as cURL and Copy as fetch copied the response's headers and body as if they had been sent. They now copy the request, cookies included.
- API client: pasting a cURL command took the word `curl` as the address. It now reads what Chrome copies (bash and cmd), forms, `--json` and `-G`; takes an address without `http://`; says why a request failed; and accepts a dev server's self-signed certificate.
- Security: tabs are shut out of the app's own window commands by name, and can't open the app's own pages.
- The address bar, history and agents follow single-page apps when the route changes.
- F5 in ZYNLEX's own bars reloads the tab. It reloaded the whole app.
- Closing a tab shows the one next to it, not the last one.
- A tab an agent opens no longer covers Settings or the command palette.
- `app.localhost:3000`, `[::1]:3000`, `nas:8080`, `file://` addresses and Windows paths open instead of being searched for. `mailto:` and other app links work.
- Inspector: the canonical link opens in a tab instead of replacing ZYNLEX itself; the panel refreshes when the page changes; and an open cookie or storage editor can't save to a different row after a refresh.
- Console: logged objects show what's in them instead of "Object".
- Bookmarks: renaming by double-click also opened the page twice. There's a rename button now.
- Agent `script`: date, time, colour and range inputs, styled checkboxes, multiple selects, shadow DOM, punctuation and shortcut keys, and buttons that appear or unlock late behave as in Playwright. `goto` returns the page's real status.
- Headless: a page that crashes fails the call at once, and the browser stays usable.

## [0.23.0] - 2026-12-23

### Added

- **Ad and tracker blocking**, off until you turn it on (Settings, Ad Blocking). The engine is our own (`filter_engine.rs`), reading EasyList and EasyPrivacy, which are downloaded once it's on and refreshed when older than four days. Ad pop-ups are stopped too. A shield in the toolbar shows how many requests the page had blocked and turns blocking on or off for that site. Localhost and your environments stay unblocked unless you turn them on with the shield, which shows your app the way visitors with an ad blocker see it. Blocked requests are listed in the Network panel as 403 "Blocked by ZYNLEX". It doesn't hide the empty space ads leave, or block YouTube's video ads or WebSockets.
- Agent `script`: `route.abort()` (blocks the URL, for every method), `page.emulateMedia` (`colorScheme`, `reducedMotion`, `forcedColors`, `contrast`, `media`) and `page.addInitScript`. Set before `goto`, they're in place before the page's own code runs, and all of it comes off when the script ends.

### Changed

- New look, dark and light. The interface font is Geist, with Geist Mono for addresses, ports and counts only. Tabs are filled shapes instead of underlined boxes, the address bar takes the full width with the environments inside it, and most outlines are gone.
- The sidebar lists its tools by name, with counts (requests, errors, mocks), under the workspace name and the live servers. It replaces the grid of 15 icons and the separate workspace strip: click the workspace name to switch or add one, and the button left of Back to hide the sidebar.

### Fixed

- Agent `script`: one that is stopped (over 90 s, or waiting for something that never comes) no longer leaves the tab at phone size or its mocks answering. The same when the agent disconnects halfway.
- Headless `script`: one stopped halfway always says why, instead of sometimes "The script engine stopped unexpectedly".
- Headless `network`: a mocked request is always marked `(mocked)`, whichever order Chrome reports it in.
- Headless: a temporary profile Windows still had locked no longer ends the MCP server when a browser closes.
- Header rules, mocks and the Network panel now also see requests made inside cross-site iframes.
- Agent `network`: requests that got no response (refused, blocked, stopped by CORS) are listed under "No response", with `failed` too. Only `errors` showed them.

## [0.22.0] - 2026-12-09

### Added

- Agent `script`: `setInputFiles`, `locator.dragTo` / `page.dragAndDrop`, `page.mouse` (move, down, up, click, dblclick, wheel), `page.route(glob, handler)` with `route.fulfill` (a mock rule that lasts until the script ends, shown in the Mocks panel), `unroute`, and `waitForEvent` for `request`, `response` and `load`. Scripts that used these failed with "not a function" and cost the agent a turn.

### Changed

- Headless (`npx zynlex mcp`): the agent can open any site, as with Playwright MCP. `--allow <origin>` now limits it to localhost plus the origins you pass, instead of adding to localhost. The desktop app's scope is unchanged.
- Uploads take macOS and Linux paths (`/home/me/photo.png`), so `upload` works headless on every OS.

### Fixed

- Agent `script`: `page.removeAllListeners('dialog')` and `page.addListener` work, as in Playwright; a script that swapped its dialog handler this way failed with "not a function".

## [0.21.0] - 2026-12-06

### Added

- **ZYNLEX headless, on any OS: `npx zynlex mcp`.** The same agent tools as the
  app (`script`, `snapshot`, `act`, `check`, `errors`, `network`, `mock`,
  `viewport`, `screenshot`, `eval`, `wait_for`, `tabs`, `open`) on a headless
  Chrome, Edge or Chromium, on Windows, macOS and Linux, locally or in CI. Add it
  with `claude mcp add zynlex -- npx -y zynlex mcp`. Options: `--headed`,
  `--allow <origin>`, `--browser`, `--cdp`, `--out`. See docs/headless.md.
- A GitHub Actions example where Claude Code checks a pull request's UI with it
  (examples/agent-pr-check.yml).
- A blind benchmark, every tool headless: median 215k tokens per bug with
  ZYNLEX, against 571k (agent-browser), 600k (Playwright MCP) and 626k (Chrome
  DevTools MCP). Data and harness in benchmark/.

### Changed

- The agent tools now live in one engine (src/agent) that both the app and the
  headless package run, so their replies are the same. No change in the app's
  behaviour.

### Security

- Patched versions of the CSS build tooling (vite, postcss, nanoid,
  source-map-js). None of it ships in the app.

## [0.20.3] - 2026-12-02

### Fixed

- Pages showed black. Since the WebView2 runtime updated to version 158, the
  "GPU in main process" switch (on by default) left the page area blank at
  random: pages loaded, but nothing reached the screen. The switch is gone,
  along with its setting, so pages show again without changing anything. On
  158 it saved under 10 MB, so memory use is about the same.

## [0.20.2] - 2026-11-22

### Added

- Workspaces can be renamed: right-click a workspace → Rename.

### Changed

- The `script` tool's description now tells agents that `goto` to the page
  already open reloads it past the cache, and that a script without `goto`
  keeps the page as it is (a half-filled form, state kept in memory).
- The sidebar's tools wrap onto rows instead of scrolling sideways; at the
  default width a scroll strip hid 9 of the 15.
- The sidebar resize handle is easier to grab (8 px instead of 4).
- The API Tester can send the same header more than once.

### Fixed

- Settings → AI agents told "Other MCP client" users to run the server with
  `--open`, the switch from before 0.20.1. It now says no arguments are needed
  (or `--no-open` when opening is off).
- An AI agent restricted to localhost could open any host whose name starts
  with `127.` (such as `127.example.com`). Only real loopback addresses count
  as local now.
- The tab right-click menu was half hidden behind the page, so Pin Tab, Close
  Tab and Close Other Tabs couldn't be clicked. The page now steps aside while
  a tab or workspace menu is open.
- A background tab being put to sleep could close just as you switched to it,
  leaving it blank.
- The Network panel's URL filter was squeezed to a sliver at the default
  sidebar width, and its "recording started" note ran off the side.
- Console and Network filter labels no longer wrap mid-word.
- The Settings scan-interval slider used a stray blue instead of the accent
  colour; the home page search box showed two focus borders; the AI agent
  setup command broke in the middle of its path.
- Accessibility: dim labels are easier to read, and Settings switches, the
  slider and the Base64 boxes now have names for screen readers.

## [0.20.1] - 2026-11-19

### Changed

- ZYNLEX now opens for an AI agent by default: when the agent needs it and
  it's closed, it's started instead of the agent stopping to ask you. To have
  the agent ask instead, untick the box in Settings → AI agents and use the
  setup it shows (it adds `--no-open`). Setups that use `--open` keep working.

### Fixed

- The Claude Code setup command with `--open` failed in PowerShell: PowerShell
  dropped the `--` in it, and Claude Code read `--open` as one of its own
  options. The command no longer needs either.

## [0.20.0] - 2026-11-19

When an AI agent's script fails part-way, it now knows what already happened,
and an agent can open ZYNLEX itself when you allow it.

### Added

- **A failed script says what already took effect.** Besides the error, the
  reply lists the page actions that ran (never the text typed) and the
  requests that can change something on a server (POST, PUT, DELETE...) it
  sent, which a rerun would send again. A successful script's reply is
  unchanged.
- **ZYNLEX can open itself for an agent.** Tick "Open ZYNLEX when the agent
  needs it and it's closed" in Settings → AI agents and use the setup it shows:
  when the agent calls a tool and ZYNLEX isn't running, it's started, instead
  of the agent stopping to ask you. Off by default.
- In one batch of steps, a later step can use an element an earlier step
  revealed, such as a button on a tab the first step opened.

### Changed

- When a redrawn page has several elements like the one the agent meant, the
  reply says so and names them, instead of saying the element is gone.
- Step replies no longer show a field's value from before the step.
- Screenshot replies say how image pixels relate to page pixels when Windows
  display scaling is on (for example 125%).

### Fixed

- A phone size set by an agent's script stayed on the tab after the script,
  so the next run was at phone size too. It's now removed when the script
  ends.

## [0.19.2] - 2026-11-18

Fixes for apps like Streamlit, from an agent that tested one through ZYNLEX.

### Added

- Agents can press shortcuts as Playwright writes them: `Control+a`,
  `Shift+Tab`, `Control+Shift+R`, and F1 to F12. A shortcut doesn't type its
  letter.

### Fixed

- A whole-page screenshot of an app that scrolls inside its own container
  (Streamlit, many dashboards) stopped at the bottom of the window. That
  container now grows for the shot, and the page is put back afterwards.
- On a page that redraws itself on every change, an element the agent had
  just been shown could be gone by the time it acted on it. When exactly one
  element on the page now has the same role and name, the action goes to it,
  and the reply says so. With several, or none, it's refused as before.

## [0.19.1] - 2026-11-18

### Fixed

- Updating while an AI agent had ZYNLEX connected stopped with "Error
  opening file for writing: ...\zynlex-mcp.exe", because the agent's
  `zynlex-mcp.exe` was still running. The installer now stops the copy in the
  install folder first, and the agent reconnects on its next call. Uninstalling
  does the same.

## [0.19.0] - 2026-11-18

AI agents can now check a whole bug in one call, by writing a short
Playwright-style script, and ZYNLEX holds less memory when your machine runs
short.

On eight new bugs written for the benchmark, Claude Code fixed every one with
a median of 176k tokens per bug, against 290k with OpenCode Browse and 511k
with Playwright MCP, and used fewer tokens than with either on every bug
(benchmark/README.md).

### Added

- **Scripts for agents.** The new `script` tool runs a Playwright-style script
  in one call: open the page, click, type, wait for a request, read what's on
  screen, and return the result with any new errors. Actions are the same real
  input as `act`, so they show in the page and the Agent Activity panel, and
  Pause stops them. Scripts run in a sandbox inside `zynlex-mcp`, with no file
  or network access, and only reach pages the agent is allowed to use.
- **Adapt to available memory** (Settings, on by default). When Windows is
  short of RAM, hidden tabs are suspended after a minute and discarded one at
  a time until memory recovers; when there's plenty, tabs are kept longer.
  With ten tabs and RAM held near 1.3 GB, ZYNLEX went from about 1,180 MB to
  800 MB. `localhost` tabs, the tab you left last, and tabs playing audio are
  never discarded early.
- **One process per tab** (Settings, off by default): about 280 MB less with
  ten tabs open, by running cross-site frames in their tab's process. Like the
  low-memory model, sites are less isolated from each other, so it's off by
  default.
- **Match case and Whole word** in find in page. Thanks to @terminalchai.

### Changed

- Response bodies captured for the Network panel stay in the app's main
  process and reach the panel only when you open a request. A burst of 600
  responses used to take the panel's process from 48 MB to 104 MB; it now
  peaks at 53 MB.

### Fixed

- A script that went to another site took over the active tab, which could be
  your own tab of another app. It now opens a tab of its own.
- A script's `goto` to another `#route` of the open page reloaded the old
  route.
- A phone size set in a script before `goto` resized the old tab, and `goto`
  then opened a new one at full size, so phone-only bugs didn't show. The size
  now goes to the script's own tab.
- Typing in a script sent the whole text as one event, so bugs that depend on
  each keystroke (a search box racing its own requests) didn't show up. It now
  types one key at a time.
- Images, fonts and analytics pings pushed real response bodies out of the
  Network panel early.
- Pausing the Network panel didn't stop new response bodies being kept, so
  they pushed out the bodies of the requests on screen.
- Mock this, clicked before a response's body had loaded, made an empty mock.
- A hidden tab playing music could be discarded, which stopped the music.

## [0.18.0] - 2026-11-09

You can now see what your AI agent does in the page, as it does it, and it
handles the cases that trip agents up elsewhere.

In the same-day benchmark, Claude Code fixed all 25 bugs using 33% fewer
tokens than with Playwright MCP (benchmark/README.md).

### Added

- **The agent's actions show in the page.** Before each click, key press,
  hover, drag, choice or upload, the target gets an outline, a label such as
  "agent: click" and a dot where the pointer goes, for a moment before the
  action happens. Nothing moves on the page, and the agent's view of the page
  doesn't change.
- **A clearer Agent Activity panel.** Each row says what the agent did
  ("Clicked button "Export""), what it caused ("Exported 6 orders", "1 new
  error", "page unchanged") and how long it took. Agents can add a short reason
  for an action, shown in the panel.
- **Which program serves each port.** The agent's list of tabs and dev servers
  says which program and project folder serves each localhost port, so it can
  tell your project's server from an old one on the next port. ZYNLEX only
  reads this; it never stops anything.
- **WebSocket messages** for agents: the connections a page opens, and the
  messages sent and received on each.
- **Web vitals on request**: loading time (LCP), layout shift (CLS),
  responsiveness (INP) and long tasks, rated with web.dev's thresholds.

### Fixed

- A click that started a download told the agent nothing happened. It now
  says what was downloaded and where.
- Acting on a hidden element told the agent the element was gone, so it went
  looking for it again. It now says the element is hidden and why.
- An element reference from an earlier page could click an unrelated element
  on the new one. Old references are now refused with an explanation, and
  nothing is done.
- Typing into something that takes no text, such as a button, reported
  success. It's now refused, with a hint to use the right action.
- With two agents on the same tab, one could miss changes and errors the
  other had caused. Each agent now keeps its own view.
- Opening a page the agent had already opened switched to it without
  reloading, so after a code change the agent tested the old version. It now
  reloads it. Your own tabs are still only switched to, so nothing you typed
  is lost.
- Pages loaded about 10% slower when they made many requests, because a
  network listener was on in every tab. It's now on only for localhost tabs,
  or while an agent or the Network panel needs it.

## [0.17.0] - 2026-11-05

AI coding agents can now use ZYNLEX: Claude Code, Codex and other MCP
clients test your localhost app in the browser you have open, with you
watching. In our benchmark, Claude Code fixed the same bugs as with Playwright
MCP for about a third less (see benchmark/README.md).

### Added

- **An MCP server for AI coding agents**, `zynlex-mcp`, installed with
  ZYNLEX and put on your PATH, so setup is `claude mcp add zynlex zynlex-mcp`
  (Settings → AI agents has the line for each agent). Agents open and read
  your localhost tabs, click and type with real input, check for new errors
  and failed requests after each code change, read the network log and
  console, take screenshots, emulate devices, wait for slow flows, run
  JavaScript, mock API responses, and do several actions in one call.
- **Agents only reach localhost**, plus staging environments you tick
  "agent" on in Settings → Environments. Never production.
- **Flag for agent** (`Ctrl+Shift+E`): click an element and type a note; the
  agent's next reply starts with it.
- **Record steps for an agent**: record yourself reproducing a bug; the agent
  reads each click and key with the errors it caused, and can turn the
  recording into a Playwright test, with your mocks, once the bug is fixed.
  Password values are never recorded.
- **Take over**: Pause in the status bar holds the agent while you use the
  page. The Agent Activity panel lists every call it made.
- Errors from before the agent connected come first in its first reply,
  grouped, so it doesn't have to reproduce what you already saw.
- Screenshot Full Page, Screenshot Visible Area and Pick Colour commands, and
  toolbar buttons for Screenshot Full Page, Copy Bug Report and Pick Colour.

### Fixed

- ZYNLEX leaked memory on every request: WebView2 strings (each URL, method,
  header) were copied and never freed.
- A tab's saved scroll and form state could be written into another page's
  inputs after a failed restore.
- An open empty tab navigated to the first character typed into the home page
  setting.
- The API Tester showed the capped size for responses over 10 MB instead of
  their real size.
- "Copied!" showed even when a copy failed.

## [0.16.1] - 2026-10-28

### Fixed

- Notifications were hidden whenever a page was open, because they were drawn
  over the page area, where the page covers them. "Bug report copied",
  "Slow 3G on this tab", the "press again to open prod" warning and the rest
  now show in the status bar.
- Going to a page with the same title as the one before (staging to local, for
  example) left the tab named after its address. It now shows the page title.
- The environment switcher drew unselected environments in a larger font.

## [0.16.0] - 2026-10-28

Your own one-click actions on any site, and slow or offline networks on demand.
Memory use is unchanged from 0.15 (within 1%, measured).

### Added

- **Snippets** (Settings → Snippets). Save a name and some JavaScript; each
  snippet becomes a command ("Snippet: name") that runs on the current tab from
  `Ctrl+K`, and can get its own shortcut or a toolbar button like any other
  command. Snippets can use `await`, and errors show in the Console panel.
- **Network throttling.** Throttle Network: Slow 3G, Fast 3G or Offline, and
  Stop Network Throttling, in `Ctrl+K`. It applies to the current tab and stays
  on through reloads until you stop it.

## [0.15.0] - 2026-10-28

Fewer trips out of the browser: your own shortcuts and toolbar buttons for any
command, a page's errors on its tab, one-click switching between local, staging
and production, and a bug report in one command. Memory use stays where 0.14
left it (within 1–2%, measured).

### Added

- **Settings → Shortcuts.** Every command can get your own shortcut (or lose
  its default), and any command can be pinned to the toolbar as a button.
  `Ctrl+K` lists them all.
- **Open DevTools** (`F12`, `Ctrl+Shift+I`) for the current tab. Release builds
  had no DevTools before.
- **Console.** Each tab's JS errors, console warnings and failed requests
  (4xx/5xx and network errors). A count on the tab shows when a page has errors;
  click it to open the new Console panel (`Ctrl+Shift+J`), which filters by kind
  or text and collapses repeated messages. The status bar shows the counts too.
- **Environments** (Settings → Environments). List a workspace's addresses,
  such as local, staging and production. When the page you're on matches one,
  the toolbar shows them all: one click opens the same path, query and hash on
  another, Ctrl+click in a new tab, or `Alt+Shift+1`–`4`. Production is marked
  red and asks before you go there.
- **Clear Site Data and Reload.** Wipes the site's cookies (including HttpOnly),
  storage, IndexedDB, cache and service workers, then reloads, so you see a
  first visit.
- **Copy Bug Report.** Puts a Markdown report of the current tab on the
  clipboard: URL, environment, device, user agent, zoom, version, time, and the
  recent errors and failed requests. A screenshot of the tab is saved to
  Downloads and linked in the report.

### Fixed

- Shortcuts on non-QWERTY layouts such as AZERTY now follow the letter printed
  on the key, both in the app and while a page has focus.
- `Alt` shortcuts now work while a page has focus.

## [0.14.0] - 2026-10-25

Less RAM: 43% less with one blank tab, 28% less with three tabs, and up to
half with many tabs, with every trade-off behind a setting. Measured against
0.13 on a release build; the numbers are in the README.

### Added

- **Settings → Memory.**
  - **Suspend hidden tabs** after 1, 5 (default), 15 or 30 minutes, or never.
    A suspended tab stops running and Windows pages it out of RAM; it picks up
    where it was when you switch back. `localhost` tabs and tabs playing audio
    are never suspended, so hot reload keeps working.
  - **Discard hidden tabs** after 10 (default), 30 or 60 minutes, or never.
    This was a fixed 10 minutes before.
  - **GPU in main process** (on): saves 100–200 MB. Turn it off if graphics
    driver crashes close the app.
  - **Low-memory process model** (off): turns off site isolation and shares two
    processes across all tabs, about half the memory with ten tabs. Sites are
    less isolated from each other, so leave it off for sensitive browsing.
  - The two engine options apply after a restart; the panel has a button.

### Changed

- Graphics now run inside the browser process instead of a separate GPU
  process. That alone takes 100–200 MB off every window, including an empty one.

### Fixed

- A tab you had been using for a while could be discarded about a minute after
  you switched away from it. Tabs now get the full discard time from the moment
  they're hidden.

## [0.13.2] - 2026-09-28

**Updating from 0.13.0 or 0.13.1?** Those versions do find new releases, but
their update prompt is hidden behind the page you have open. Press **Ctrl+T**
to open a blank tab and it appears in the bottom-right corner — or download the
installer from this release. From 0.13.2 on, updates show in the toolbar.

### Fixed

- **Update notifications are visible.** The "new version available" prompt was
  drawn underneath the open web page, so it was never seen with a page open. It
  is now an **Update to x.y.z** button in the toolbar, with download progress, a
  Restart button when it's ready, and a retry if the install fails.

### Added

- **Settings → Check for updates**, which tells you whether you're up to date,
  a new version is available, or GitHub couldn't be reached.

## [0.13.1] - 2026-09-28

Polish for the Network and Mock Responses panels.

### Fixed

- **Network:** the column headers no longer run into each other ("STATUS"
  overlapped "TYPE").
- **Network:** the URL column leads with the path, so `/api/orders` stays
  readable in a narrow sidebar. The host follows it, dimmed, and the full URL
  is still in the tooltip.

### Changed

- **Network:** JSON response bodies are pretty-printed, and the body view shows
  up to 4 KB instead of 500 characters.
- **Mock Responses:** once you have rules, the add form folds behind a
  **New mock** button, so your rules stay at the top of the panel — including
  the one you just created with **Mock this**.

## [0.13.0] - 2026-09-27

Mock any API response from inside the browser — no proxy, no certificate, no
second app — plus a round of fixes from a full audit of the codebase.

### Added

- **Mock Responses panel.** Requests matching a URL pattern (and optionally a
  method) get the status, content type, body and delay you set, and never reach
  the network. Use it to fake a 500, an empty list, a slow endpoint, or a backend
  that isn't running yet.
  - **Mock this** in the Network panel turns a captured response into a mock you
    can edit.
  - Cross-origin APIs work: a page on `localhost:3000` can call a mocked
    `localhost:8000` with nothing listening there.
  - Mocked requests appear in the Network log with a **Mock** badge.
  - Rules are kept per workspace. A blank or bare `*` pattern is ignored, since
    it would replace the page itself.
- Live Servers also scans ports 4173 (`vite preview`), 5500 (VS Code Live
  Server), 5555 (Prisma Studio), 8100 (Ionic) and 19006 (Expo web).

### Fixed

- **Forms submit after a discarded tab is restored.** Restoring wrote the page's
  old hidden values (CSRF tokens) over the fresh ones, so the next submit was
  rejected.
- **History shows page titles** instead of the URL for every entry, and keeps
  1000 entries instead of 100.
- **Reload and Stop work on pages with a strict Content Security Policy.**
- **Bookmarks and reopened tabs show their title** right away instead of the raw
  URL until the page loads.
- **Changing the user agent can no longer hang** when a background tab is busy.
- Page titles containing `&amp;` in Live Servers are no longer decoded twice.

### Changed

- The Network panel no longer reads the bodies of images, fonts and media. They
  were never shown, and reading them cost memory and time on media-heavy pages.
- The Live Servers list no longer re-renders on every scan when nothing changed.
- The app requests fewer window and webview permissions — only the ones the
  interface actually uses.

## [0.12.0] - 2026-09-12

A correctness release. Several features turned out never to have worked at all —
find in page, forward navigation, and tab state restore among them — and a few
long-standing rough edges are gone with them.

### Fixed

- **Find in page works.** The match counter stayed on "No results" and the
  next/previous buttons were permanently disabled, a search term containing a
  capital letter matched nothing at all, only the first occurrence in each
  paragraph was highlighted, and opening the bar hid the page you were searching.
- **Forward navigation works.** Going back silently cleared the forward history,
  so the Forward button could never become available. Back and forward now come
  from the webview itself, which also means in-page navigation on single-page
  apps is tracked correctly.
- **Escape reaches web pages.** It was being consumed by the browser on every
  page, so nothing on a site could respond to it.
- **Ctrl+D, Ctrl+F and Ctrl+Tab work while a page has focus.** All three were
  listed in the shortcut help but did nothing unless the surrounding UI happened
  to be focused.
- **Fullscreen video fills the screen** when the window is already maximized.
  The page went fullscreen inside the content area with the tab bar and sidebar
  still visible around it.
- **Closing a tab no longer drops another tab's fullscreen.**
- **Opening a new tab while a page is still loading** no longer leaves the old
  page drawn over the new tab until you close the old one.
- **Closing the last tab in a workspace** shows the home page instead of briefly
  opening the device-emulation surface.
- **Discarded tabs restore their scroll position and form values.** Passwords are
  deliberately not captured.
- **Background tabs are no longer discarded early.** Closed tabs kept counting
  toward the concurrent-webview limit, so live tabs were reclaimed to get under a
  limit that was never exceeded. That limit also now takes effect without a
  restart.
- **The System theme follows the operating system**, and a theme change reaches
  background tabs rather than only the visible one.
- **Load time is measured per tab.** Two tabs loading at once reported each
  other's timings, and one of them reported none.
- **The address bar tells URLs from searches more carefully.** `1.5` is a search,
  `example.com?q=1` is a URL, and IP addresses such as `192.168.1.50:3000` are
  navigated to.
- **A deleted workspace stays deleted** instead of reappearing empty on the next
  launch.
- **API Tester:** requests time out after 30 seconds instead of hanging forever
  with no way to cancel; very large responses are capped rather than growing
  until the app dies; a binary response says so instead of arriving as
  replacement characters; and repeated response headers, `Set-Cookie` above all,
  are no longer collapsed to one.
- **Network panel:** repeated `Set-Cookie` headers are kept, the size column is
  populated regardless of how the server capitalised `Content-Length`, and a body
  cut short at the capture limit says so instead of looking complete.
- **Header injection:** patterns like `*api.example.com` match again. A pattern
  whose last segment also appeared earlier in the URL silently matched nothing.
- **Viewport mode:** the device frame renders reliably when switching devices or
  re-entering the mode, and the command palette and shortcut help open above it
  rather than behind.
- **Live Servers:** a server that stops is shown as stopped rather than staying
  green indefinitely, and page titles are read correctly from tags carrying
  attributes.
- **Inspector:** image diagnostics work for images served over plain http, which
  is the usual case for a local dev server.

### Changed

- Find highlights at most 1000 matches per page. A one- or two-letter query on a
  large page could freeze it for several seconds.
- The Network panel keeps response bodies for the 50 most recent requests and
  drops older ones, saying so when you open them. Metadata is kept for all of
  them.
- The Inspector refreshes every 10 seconds rather than every 3. The refresh
  button covers the immediate case.
- The port scanner opens one connection per probe instead of two, and bounds how
  many it opens at once.

## [0.11.0] - 2026-08-05

### Added

- ZYNLEX now checks for a newer release on launch and offers to install it.
  Nothing is downloaded until you agree, and dismissing the prompt lasts for
  that session only. Updates are signed, and a build will refuse an update it
  cannot verify.

### Note

Builds before this one have no updater. If you are on 0.10.0 or earlier you
need to install this version manually, once.


## [0.10.0] - 2026-08-05

### Added

- The status bar now shows the target URL of a hovered link. Thanks to
  [@terminalchai](https://github.com/terminalchai) for the implementation, which
  uses WebView2's `StatusBarTextChanged` rather than an injected listener.

### Changed

- Find, the viewport panel and the API tester are now scoped to the tab or
  workspace that opened them. They were global booleans, so opening find in one
  tab showed it in all of them and the API tester leaked across workspaces.


## [0.9.1] - 2026-08-03

### Fixed

- The About line in Settings showed a hardcoded version instead of the real one.

## [0.9.0] - 2026-07-31

First public release. Development history before this point is in the git log
rather than here — this file starts at the point the project became something
other people could install.

### Added

- **Localhost server discovery.** The new-tab page scans local ports and lists
  running dev servers with their page titles, refreshed on an interval.
- **Network log.** Per-tab request capture built on WebView2 COM (not a proxy):
  method, status, resource type, size, timing and response bodies, with
  pause/resume, URL search, method/status/type filters, and a preserve-log
  toggle for navigations.
- **Viewport emulation.** One device at true 1:1, with the correct CSS pixel
  size, device pixel ratio, user agent, Client Hints and touch flags.
- **Header injection.** Per-workspace rules to add, override or strip request
  headers, matched by URL glob.
- **API tester.** Request editor with methods, headers, bodies and cURL import,
  running through Rust so page CORS and CSP don't apply. Requests save into
  per-workspace collections with folders; history persists across restarts.
- **Workspaces.** Tabs, bookmarks, header rules and saved requests are scoped
  per workspace and restored on relaunch.
- **Session restore.** Tabs come back after a restart as discarded entries that
  materialise on click, so startup creates exactly one webview.
- **Inspector.** Meta and Open Graph validation, social preview cards, and a
  cookie manager backed by the native WebView2 cookie API (reads `HttpOnly`).
- **Downloads panel** with a persisted, clearable history.
- **Bookmarks** with folders, a toggleable bookmark bar, and JSON import/export.
- **Command palette** (`Ctrl+K`) across tabs, bookmarks, history, workspaces,
  saved requests and detected servers.
- **Vertical tab layout** as an alternative to the top tab bar.
- **Utilities:** JWT decoder, Base64 encoder/decoder, user-agent switcher,
  find-in-page, per-tab zoom with persistence.

### Known limitations

- **Windows only.** Tab lifecycle, cookies, network capture, header injection
  and viewport emulation are implemented against WebView2 COM APIs. A build for
  another platform compiles but refuses to start rather than launch without
  them. See [ROADMAP.md](ROADMAP.md).
- Downloads report started and finished, not progress — Tauri's download event
  exposes no progress callback.
- Header rules do not apply to WebSocket handshakes; WebView2 does not raise its
  request event for them.
- The network log captures fetch and XHR, not images, fonts or stylesheets.
- JWT signatures are decoded, never verified.

[Unreleased]: https://github.com/webtools-dotcom/Zynlex/compare/v0.25.0...HEAD
[0.25.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.25.0
[0.24.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.24.0
[0.23.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.23.0
[0.22.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.22.0
[0.21.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.21.0
[0.20.3]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.20.3
[0.20.2]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.20.2
[0.20.1]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.20.1
[0.20.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.20.0
[0.19.2]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.19.2
[0.19.1]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.19.1
[0.19.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.19.0
[0.18.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.18.0
[0.17.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.17.0
[0.16.1]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.16.1
[0.16.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.16.0
[0.15.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.15.0
[0.14.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.14.0
[0.13.2]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.13.2
[0.13.1]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.13.1
[0.13.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.13.0
[0.12.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.12.0
[0.11.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.11.0
[0.10.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.10.0
[0.9.1]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.9.1
[0.9.0]: https://github.com/webtools-dotcom/Zynlex/releases/tag/v0.9.0
