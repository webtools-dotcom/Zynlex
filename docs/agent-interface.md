# Agent interface (design proposal)

**Status:** Phases 1 (read-only) and 2 (driving) built; the rest is a proposal. Written 2026-10-30.

ZYNLEX stays a minimal browser for humans. This adds a side door for AI coding
agents (Claude Code, Codex, OpenCode, Antigravity, Cursor, …): a thin MCP server
that lets an agent see and drive the same tabs the developer is looking at. No AI
chat panel, no bundled model.

The goal is narrow: **an agent verifying a web app in ZYNLEX should use fewer
tokens, fewer tool calls and less wall time, and succeed more often, than with
Playwright MCP, chrome-devtools-mcp, playwright-cli or agent-browser.** If a
benchmark (below) doesn't show that, the feature isn't worth keeping.

## Problems this solves

These are the documented failure modes of existing agent browser tools, as of
late 2026:

| Problem | Evidence | ZYNLEX answer |
|---|---|---|
| Context overflow | Playwright MCP returns the full accessibility tree + console after every action; 50–540 KB per page ([playwright-mcp#1233](https://github.com/microsoft/playwright-mcp/issues/1233), [#1216](https://github.com/microsoft/playwright-mcp/issues/1216)). Screenshots stay in context for the rest of the session. | Interactive-only snapshots, "unchanged" replies, diffs, large output written to a file. Screenshots only on request. |
| Running out of steps | Stagehand's benchmark: Playwright MCP tasks failed on step limits, not context ([source](https://www.stagehand.dev/blog/playwright-mcp-token-usage)). One "did my change work?" takes navigate + wait + snapshot + console + network. | `check`: one call does reload → settle → new errors → failed requests → page diff. Every action returns its own consequences. |
| Evidence the agent missed | Other tools only record from the moment they attach. | Console capture is already always on per tab, so errors from before the agent connected (or from the human clicking around) are there. |
| Login walls | Headless browsers start logged out; workarounds are saved-state files and login scripts. | The agent works in the developer's real, already-signed-in dev tab. |
| Guessed waits | Fixed sleeps, "is the dev server up?", HMR still applying. | A settle rule that knows about network, DOM and the dev server, with a hard timeout that says *why* it didn't settle. |
| Human and agent see different browsers | Headless; the developer can't point at the bug. | Same window. Agent-active indicator, stop button, and "flag for agent". |
| Setup | Chromium downloads, flags, MCP vs CLI choice. | WebView2 ships with Windows 11 and is on nearly all Windows 10 machines, and ZYNLEX already requires it. One small MCP binary. |
| Tool-schema overhead | Playwright MCP's 22 tools ≈ 15k tokens; chrome-devtools-mcp ≈ 4.5k. | Target: under 2k tokens of tool definitions. |

## What exists today (and what doesn't)

Built on, unchanged:

- **CDP from Rust:** `cdp()` and `cdp_result()` in
  [browser/mod.rs](../src-tauri/src/commands/browser/mod.rs) wrap
  `CallDevToolsProtocolMethod`. Snapshot, click and type all go through this.
- **Console capture** ([console.rs](../src-tauri/src/commands/browser/console.rs)):
  always on per tab. Exceptions, `console.error`/`warn`, and Chromium's own log,
  which includes failed requests. Entries are emitted to the frontend and live
  in `useConsoleStore`. While an agent is connected (`CONSOLE_VERBOSE`, a
  ref-count like network capture) `console.log`/`info`/`debug` and Chromium's
  info log are forwarded too; the store keeps them in `logsByTab`, apart from
  errors and warnings, capped at 200 per tab and never counted in the tab badge,
  status bar or Console panel.
- **Screenshots:** `browser_capture_screenshot` already writes a PNG to disk and
  returns the path, which is the shape agents want.
- **Script execution:** `browser_run_script`, `eval_json`.
- **Mocks and header rules** ([net.rs](../src-tauri/src/commands/browser/net.rs)):
  per-tab maps in Rust, pushed wholesale from the frontend stores.
- **Port scanner** (`scan_ports`), **bug report** ([bugReport.ts](../src/lib/bugReport.ts)),
  **network throttling** (`browser_set_network_conditions`).

Correction to an easy assumption: **full network capture is not always on.**
Request/response capture (headers, bodies, timing) is gated by
`NETWORK_CAPTURE_ACTIVE` and only runs while the Network panel is open. Failed
requests *are* always captured, through the console's `Log.entryAdded`. So
before an agent connects, it gets errors and failed-request URLs (kept across
page loads and offered under `Before you connected:`, see
[Error grouping](#error-grouping)); bodies and timing only from when it (or the
panel) is attached. An agent session holds a
reference on the same counter while connected — the ref-count was built for
exactly this kind of independent client.

## Architecture

```
agent ──stdio MCP──▶ zynlex-mcp ──named pipe──▶ ZYNLEX (Rust) ──event──▶ frontend dispatcher
                                \\.\pipe\zynlex-agent     ◀──invoke── (stores, existing commands)
```

**`zynlex-mcp.exe`** ([src/bin/zynlex-mcp.rs](../src-tauri/src/bin/zynlex-mcp.rs)) —
a second binary in the `src-tauri` crate. It has to be separate: the app binary
is `windows_subsystem = "windows"` in release, so it has no stdio. It speaks MCP
over stdio (hand-rolled: `initialize`, `tools/list`, `tools/call`, `ping`) and
relays each tool call over the pipe. It connects lazily, so the agent can start
before ZYNLEX, and reconnects once if the app restarted. No browser logic lives
here. MCP is the only front end, since every coding agent speaks it; a plain CLI
can sit on the same pipe later if the benchmark calls for one.

**Named pipe server in the app** ([src/agent.rs](../src-tauri/src/agent.rs),
`tokio::net::windows::named_pipe`). One request per message, JSON in, text out. If the app
isn't running, the tool call returns an error saying so; it does not launch it.

**The frontend is the dispatcher.** Rust forwards each pipe request to the main
window as an event; a TypeScript dispatcher handles it and replies via an
`agent_reply` command. This is main-window IPC, the same trust level as every
other command — no page-originated IPC, no `remote.urls`. Reasons:

- Tabs, workspaces, console entries, network entries, mocks and header rules
  already live in the frontend stores. Going through them keeps one source of
  truth. A mock added by Rust directly would be wiped on the next
  `browser_set_mock_rules` push from the store.
- The dispatcher is plain TypeScript over stores, so it's unit-testable with
  Vitest. Rust-only work (snapshot, input, settle) is exposed as normal
  `#[tauri::command]`s the dispatcher calls.

**No `--remote-debugging-port`.** It would let any local process drive every
tab, including signed-in non-dev ones, and adding it would change the shared
`additionalBrowserArgs`, which architecture.md notes takes a restart and must
match across all webviews.

## Tools

Output is terse plain text (cheaper than JSON for a model to read). Every tool
that acts on a page ends with what the action caused — settle note, URL change,
page diff, new errors and failed requests — so the agent never needs a second
call to find out.

| Tool | Does | Status |
|---|---|---|
| `tabs` | Localhost tabs (id prefix, URL, title, error counts) + running dev servers with no tab, each with the process serving it (see [Who serves a port](#who-serves-a-port)); `close` closes a tab the agent opened | Built |
| `open` | Opens a localhost URL (or switches to its tab), settles, returns the page and errors. Opening a tab the agent opened again reloads it, so a code change shows; the developer's own tab is only switched to, and the reply says to use `check reload=true` | Built |
| `check` | Settles, then new errors + failed requests since the last report, grouped (see [Error grouping](#error-grouping)); `reload` reloads first; `vitals` adds LCP, CLS, INP and long tasks (see [WebSockets and vitals](#websockets-and-vitals)) | Built |
| `errors` | Every error and failed request on the current page, plus any from earlier page loads not yet shown, grouped; `level` adds `warning`, `info` or `log` (each includes the levels above it; newest 50 log/info lines) | Built |
| `snapshot` | Interactive elements with refs; `full` adds text; `within` roots at one ref; `unchanged` when nothing changed | Built |
| `act` | `click` / `hover` / `drag` (`ref` onto `to`) / `type` / `select` / `press` / `upload` on a ref with real input, `back` / `forward` in history (localhost entries only), or `steps`: up to 10 of them in one call, settling between steps and stopping at the first that fails (each step's refs are checked just before it, so a step can use an element an earlier one revealed, such as a button on a tab it opened); then the consequences (including any tab it opened) | Built (hover, drag, back/forward, upload untested on Windows) |
| `network` | Requests (assets hidden unless `all`) and WebSockets; `failed`, `match`; `id` for headers + body, or a socket's frames | Built |
| `screenshot` | Visible area, one element (`ref`) or the whole page (`full`) to `%TEMP%\zynlex-agent`; returns the picture itself with its path (only the path for `full`, or over 1 MB). A page that scrolls inside its own container (Streamlit, dashboards) has that container grown for a `full` shot, then put back | Built (`ref`, `full` untested on Windows) |
| `viewport` | Device presets or width×height, touch, mobile UA; `reset` | Built |
| `eval` | `Runtime.evaluate` (`awaitPromise`, `returnByValue`, `replMode`): an expression, or a function body when the code has `return`; value as compact JSON cut at 4 KB, exceptions as `Threw: …`, gives up after 10 s | Built, untested on Windows |
| `wait_for` | Polls every 250 ms until all given conditions hold: `text` appears, `gone` disappears (full snapshot + `body.innerText`), `url` contains; `timeout` s (default 10, max 30); says what matched or what's pending, then the consequences | Built, untested on Windows |
| `mock` | `add` a canned response (or, with `header`+`value`, a request-header rule), `list`, `remove` by id, `clear`, through the panels' stores | Built |
| `recording` | The developer's latest recorded steps (click/type/select/press/upload, with refs) and what each caused; `playwright: true` gives them as a Playwright test instead. See [Recorded steps](#recorded-steps) | Done, tested on Windows |
| `script` | Runs the agent's Playwright-style async script in one call: `page` (goto, reload, click/fill/press/hover/check/selectOption, locators and `getBy*`, reads like `textContent`/`count`/`allTextContents`, `evaluate`/`$eval`/`$$eval`, waits, `keyboard`, `on("dialog")`) and `zynlex.<tool>()` for every other tool. Returns what it `return`s, its `console.log` lines, dialogs it dismissed, then the page's new errors. See [Scripts](#scripts) | Built |

### WebSockets and vitals

**WebSockets.** WebView2's resource events never see a WebSocket, so
[net.rs](../src-tauri/src/commands/browser/net.rs) subscribes each tab to
CDP's `Network.webSocket*` events. The Network domain they need is turned
on with `maxTotalBufferSize: 0` (bodies come from WebView2 itself), and
only for a tab that starts loading a localhost page, or any page while an
agent is connected or the Network panel is open (`sync_network_domain`,
called before the tab's first navigation and from `on_navigation`, before
the request goes out). It costs every request a DevTools event: measured
on 3 × 1,000 parallel fetches, 2.46–2.49 s off against 2.62–2.96 s on
(about 10%; sequential requests showed no difference). So the developer's
ordinary browsing doesn't pay for it. It's never turned off again:
`Network.disable` may reset throttling set through the same domain. Ceiling:
a granted staging tab that loaded before an agent connected shows its
sockets from its next load. Like the
rest of capture, frames are sent on only while an agent is connected or the
Network panel is open. A socket opening and closing is sent on always: those
events are rare, and sockets usually open at page load, before an agent
connects, so without them a socket would show up later with no URL. A frame is cut at 1,000 chars in Rust, and a binary
frame is just described (`(binary, 6 bytes)`). The network store keeps the
last 20 sockets per tab and the last 50 frames per socket, and clears them
with the tab's requests on a page load. `network` lists each socket on one
line after the requests:

```
WebSockets (↑ sent, ↓ received; pass id for the frames):
  ws-2 open ws://localhost:7713/live ↑1 ↓3
  ws-3 error: Error in connection establishment: net::ERR_CONNECTION_REFUSED ws://localhost:7799/dead ↑0 ↓0
```

and `network id=ws-2` its last 20 frames (`all` for 50), one line each, cut
at 300 chars:

```
  ↑ 4s ago ping 1794048003125
  ↓ 4s ago {"type": "echo", "got": "ping 1794048003125"}
```

A socket is `error` when the browser says so, when the handshake answers
anything but 101, or when it closes without ever opening; `failed` and
`match` filter sockets too.

**Vitals.** `check vitals=true` adds one line, read on demand from buffered
`PerformanceObserver` entries (nothing is installed in the page beforehand):

```
Vitals: LCP 152 ms (good, h1#hero) · CLS 0.05 (good) · INP 360 ms (needs improvement, worst of 1 slow interaction) · 1 long task, longest 351 ms · TTFB 78 ms, load 131 ms
```

Ratings use web.dev's thresholds (LCP 2.5/4 s, CLS 0.1/0.25, INP
200/500 ms). Chromium buffers interactions only when they take over 104 ms,
so INP is the worst of those (`INP: no interaction over 104 ms` when there
were none). Ceilings: CLS is the sum of every unexpected shift, not the
worst 5 s session window, so a long-lived page reads high. LCP isn't
recorded for a page that loaded while its tab was hidden.

The two cost 112 characters of tool list (5,692 → 5,804).

### Who serves a port

An agent working in `D:\work\shop` needs to know whether `localhost:5173` is
its own dev server or one left running from another checkout, and old
servers often sit on the next port over with the same title. So `tabs` names
the process under each localhost tab and each dev server without a tab:

```
* http://localhost:5173/ "Shop" [630846b4]
    served by node.exe in D:\work\shop (pid 13680, up 2h)
1 dev servers without a tab:
  http://localhost:5174 "Shop"
    served by node.exe in D:\old\shop (pid 25812, up 3d)
```

`port_owners` in [ports.rs](../src-tauri/src/commands/ports.rs):
`GetExtendedTcpTable` (IPv4 and IPv6 listeners) gives port → pid;
`QueryFullProcessImageNameW` the executable, `GetProcessTimes` the start
time (both need only `PROCESS_QUERY_LIMITED_INFORMATION`); the working
directory is read from the process's PEB (`ProcessParameters` →
`CurrentDirectory`), since Windows has no API for another process's working
directory. That needs `PROCESS_VM_READ`, so a process of another user or an
elevated one shows as `pid 7 (another user's or elevated, can't read it)`.
When IPv4 and IPv6 on one port are held by different processes, both are
listed. Read only: nothing stops or kills a process. A tab whose server isn't
running gets no line. Ceiling: a 32-bit process's folder comes from its
64-bit PEB copy, which may be stale.

### Recorded steps

"Show the agent what I did" (roadmap M2). The developer starts recording on a
localhost tab (palette: **Record Steps for Agent (start/stop)**, or **Record**
in the status bar while an agent is connected), uses the page, and stops
(**Stop** next to `● Recording 3 steps`). The agent reads it with `recording`:

```
Recording of http://localhost:5173/cart "Shop" [a1b2c3d4], 42s, 4 steps:
1. type textbox "Email" [e52] "a@b.co"
2. type textbox "Password" [e53] (password, not recorded)
3. click button "Pay" [e41] → POST /api/pay 500, TypeError: total is undefined
4. press Escape
Refs are from recording time; take a snapshot before acting on them.
```

A tool of its own rather than an option on `errors` or `check`: those report
the live page, a recording is a finished artefact from earlier, and one empty
schema costs fewer tokens than explaining a mode switch.

- **Capture without page IPC.** [recorder.ts](../src/lib/recorder.ts) puts a
  listener in the page ([RECORDER_SCRIPT](../src/agent/record.ts), by
  `Runtime.evaluate` and `Page.addScriptToEvaluateOnNewDocument`; top document
  only). It buffers trusted `click`/`input`/`change`/`keydown` events and calls
  nothing; the app drains the buffer with its own `Runtime.evaluate` every
  300 ms. Each element is fetched as a remote object and resolved with
  `DOM.describeNode` (backendNodeId → the ref, attributes) and
  `Accessibility.getPartialAXTree` (role and name, the snapshot's words); the
  page's own label and tag stand in when that fails.
- **Same vocabulary as `act`.** Typing into one field in a row collapses to
  its final value (the click that focused it folds in, editing keys inside it
  are dropped). The click an Enter causes is not a second step. Only the keys
  `act` can press are recorded, without modifiers (`act` itself takes combos like `Control+a`).
- **What each step caused.** Errors and failed requests are copied from the
  console and network stores as they arrive (a navigation clears those
  stores) and given to the last step before them; a request row's arrival time
  is its time, and the console's line for the same URL gives way to it.
  Recording holds a network-capture reference so rows have method and status.
  A URL change within 3 s of a step is its result (`→ /checkout`); a later one
  is an `open` step of its own (the address bar). Up to 4 per step, then
  `+N more`.
- **Passwords.** The page script never puts a password field's value in the
  buffer (`type=password`, `autocomplete` password/one-time-code/card number
  or CVC, and a field that was a password before a show-password toggle).
  The app drops it again from the node's attributes, so a value the page sent
  anyway is never kept: `(password, not recorded)`.
- **Scope and lifetime.** Localhost tabs only; recording stops by itself if
  the tab closes or leaves localhost. One recording, in memory, replaced by
  the next. `recording` during a recording drains first and says `still
  recording`. 200 steps at most.
- **Known gaps.** A click that unloads the page within 300 ms of the last
  drain is lost with the old document (its navigation still shows as a
  step's result or an `open` step). Steps in iframes aren't recorded. The page
  can read or forge its own buffer: a recording is page data, like console
  text. Input an agent sends while recording is recorded too.

#### As a Playwright test

`recording` with `playwright: true` returns the same recording as a
`@playwright/test` file ([playwrightExport.ts](../src/agent/playwrightExport.ts)),
so the bug the developer showed the agent becomes a regression test once it's
fixed. ZYNLEX only writes the code; the agent saves it with the project's tests
and runs it with `npx playwright test`.

- **Locators.** `getByTestId` when the element had a `data-testid` (the
  recorder captures it), else `getByRole` with the accessibility name (exact,
  unless the name came from the page script and may be clipped), else
  `getByText`. A step on an element with none of these throws with the step
  number instead of being skipped. Uniqueness isn't checked: Playwright's
  strict mode reports duplicates when the test runs.
- **Mocks and header rules** on in the recording's workspace at export time
  become `page.route` calls with the same matching as ZYNLEX (case-insensitive,
  scheme ignored, prefix without `*`, anchored glob with it), added in reverse
  so ZYNLEX's first match still wins. Header rules use `route.fallback` with
  the header added.
- **Secrets stay out of the file.** A password step fills
  `process.env.TEST_PASSWORD`; a header whose name looks like a credential
  (authorization, cookie, token, key, secret, session, auth) reads
  `ZYNLEX_HEADER_<NAME>` from the environment.
- **No assertions from the recording.** What ZYNLEX saw each step cause goes
  in as `// ZYNLEX saw:` comments: a recording usually shows the bug, so its
  behaviour isn't what the test should expect. The file ends with a TODO for
  the agent's `expect` and fails on any uncaught page error.

### Scripts

`script` runs the agent's code in QuickJS inside `zynlex-mcp`, not in ZYNLEX: the
app's CSP (`script-src 'self'`) rightly forbids evaluating agent-written code in
its own window. The script gets no files, no network and no event loop (a
`setTimeout` sleeps, then runs its callback), 64 MB and 90 s. Its only way out is
`__host`, which relays a tool call over the agent's own pipe session, so the
developer sees every step in the activity panel, Pause holds them like any
other call, and scope rules apply unchanged (`goto` refuses URLs outside it).

Each `page.*` call becomes one call to a `page` tool that agents aren't shown
(`pageTool` in `src/lib/agent.ts`), which replies in JSON:

- actions (`act`: click, hover, type, insert, select, press, back, forward)
  find their element by selector, waiting up to 10 s, then use `act`'s real
  input and settle;
- `eval` runs an expression with the selector engine bound as `__zq`;
- `goto`, `reload`, `settle`, `dialog` (answer), `state` (url, title, open
  dialog), `cookies`, `responses`/`body` (the network log), `writes`, `size`/`unsize` and `problems` (new errors, and the developer's flags as a field).

Selectors are resolved in the page by `src/agent/query.ts`: CSS,
`text=`, `:has-text()`, `role=…[name=…]`, `label=`, `nth=`, `has-text=` and
XPath and `>>`, with Playwright's matching (substring, case-insensitive; quoted is
exact) and its strict mode for actions and reads. A dialog an action opens
goes to the script's `page.on("dialog")` handlers, or is dismissed, as
Playwright does.

A selector that matches nothing fails with the page's visible controls
(`input#new-task placeholder="What needs doing?" label="New task"; button#add "Add"`),
so the next try is right instead of a snapshot. `frameLocator()`,
`locator.contentFrame()` and `page.frames()` reach iframes (a `frame` step into
the iframe's document; for one from another site see [Iframes](#iframes)). `reload`, and `goto` to the page the tab is
already on, reload past the cache: after an edit, the old script must not run.
A script without `goto` runs on the tab as it is, so a half-filled form or
state kept in memory survives; the tool description tells agents so.
`goto` with no tab open, or to another site than the active tab's, opens a
tab of its own: a script never takes over the developer's tab of another app
(nor a tab an earlier agent left emulating a phone). `type()` sends one input
event per character (`delay` ms apart), so per-keystroke search races
reproduce. `page.context().cookies()` reads the tab's own URL's cookies.
`waitForResponse`/`waitForRequest` watch the tab's network log (they yield once,
so `Promise.all([page.waitForResponse(…), page.click(…)])` works). Selectors
also take XPath (`xpath=…`, `//…`, `..` for the parent).

A script that fails part-way says what already took effect, so a rerun
doesn't repeat it blind: `Done before it failed: goto /cart, clicked "#add" ×2,
filled "#name".` (the last 8 actions; never the text typed), then
`Sent before it failed: POST /api/bookings 201; a rerun sends these again.`
(requests other than GET, HEAD and OPTIONS, from a list in the network store
that a page load doesn't clear; at most 5, mocked ones marked). A successful
script's reply is unchanged. Rerunning resets the page (`goto` reloads), not
what the server, cookies or storage kept. A size `setViewportSize` set comes
off the tab when the script ends, failed or not.

Why: on the held-out benchmark (2026-11-17), OpenCode Browse's `execute` tool
(the same idea over a Chrome extension) used fewer tokens than `act` on four
of five bugs, because a whole check (reload, click, read the list) is one call
with a few lines back instead of several calls returning page diffs. With `script`, ZYNLEX
used fewer tokens than Browse on four of the five and tied the fifth
([benchmark](../benchmark/README.md)).

### Mocks and header rules

`mock` writes to the same per-workspace stores as the Mocks and Headers panels
([agentRules.ts](../src/lib/agentRules.ts)), so the developer sees every rule
and the bridge pushes them to Rust the normal way; nothing writes the Rust rule
maps directly. Scope matches the panels: the target tab's workspace, applying
to every tab in it. Agent rules carry `agent: true` (an "agent" tag in the
panels; Rust ignores the field):

- the agent can `remove` and `clear` only its own; the developer's are listed
  as "developer's" and refused;
- an agent mock goes first in the list (first enabled match wins), so it's the
  one served;
- they are never persisted, and are dropped when the last agent disconnects,
  so a forgotten canned 500 can't outlive the session.

Blank and bare-`*` patterns are refused for both kinds (a catch-all mock
replaces the page itself; a catch-all header goes to every third party).

`check`, `act`, `open` and `errors` share what was reported per tab: whatever
one of them showed, the next `check`, `act` or `open` doesn't repeat (see
below).

### Error grouping

Roadmap M6 and M3, in [errorGroups.ts](../src/agent/errorGroups.ts). The
console store keeps only the current page's entries, because a page load
clears them for the badge. The console store's `add` also feeds a grouped log
for each tab. Page loads don't clear it; only closing the tab does. It holds
up to 300 groups per tab and drops the least recently seen first.

- **Errors** group by message plus source location (URL path and line).
  Before comparing, the message is normalised: URLs lose their query string
  and fragment (a stack frame's `:42:7` stays), uuids and hex ids of 8+
  characters become `<id>`, and standalone numbers become `<n>`.
- **Failed requests** group by method + URL path + status. The console's
  failed-request lines are always recorded, so they also cover the time
  before an agent connected, but they carry no method. Their status is read
  from Chromium's text (`status of 500`, `net::ERR_…`). Network rows (only
  while capture is on) add the method and an id for `network id=…`. A row
  group takes over the console group with the same path and status. Its count
  is the larger of the two, not the sum, because both usually saw the same
  requests.
- **One line per group**, with the count, first-seen time and number of page
  loads when they say something:
  `TypeError: x is undefined at /src/app.js:42 (×7 since 14:02, across 3 page loads)`.
  URLs on the tab's own origin are shown as paths. A stack is shown under the
  first line only the first time.
- **Repeats cost one short line.** Each group remembers how many of its
  occurrences the agent has seen. `check` and the reports after `act`/`open`
  show a group again only when it grew, as `TypeError: x is undefined at
  /src/app.js:42 (+3)`. `errors` lists the whole current page with full
  counts, plus anything from earlier loads not shown yet. It also marks all
  of them as shown.
- **Before you connected.** Groups first seen before the agent session began
  and not yet shown go under a `Before you connected:` header, and what's
  left goes under `Since you connected:`. This only happens on the agent's
  first `check`, `open`, `errors` or action on that tab, since afterwards
  they've been shown. The session starts when the first agent connects; when
  the last one leaves, the reported state is reset, so the next agent gets
  the whole story.

### Large output

A snapshot (or action diff) over 300 lines returns its first 300, then
`… 412 more lines; all of it is in C:\…\zynlex-agent\zynlex-snapshot-<tab>-<ms>.txt.`
A response body over 8 KB returns its first 8,000 characters and the path of
`zynlex-body-<tab>-<request>-<ms>.txt` the same way. The head stays inline so
the refs and the start of the payload are usable without a second call; the
agent reads the file only when it needs the rest. The files are written by
`agent_write_temp` ([agent.rs](../src-tauri/src/agent.rs)), which keeps the
name to letters, digits, `-` and `_` under a `zynlex-` prefix, so it can only
write `.txt` files directly in `%TEMP%\zynlex-agent`, next to the agent's
screenshots. Nothing cleans that folder up yet. Diffs are now taken over the
whole page, so a change past line 300 still shows.

### Snapshot and refs

Built from CDP `Accessibility.getFullAXTree`
([snapshot.ts](../src/agent/snapshot.ts)), not an injected DOM walker:
the AX tree already resolves roles, names and states. Default output keeps
interactive nodes, plus headings, landmarks that contain something actionable,
and `alert`/`status` text (validation and toast messages):

```
main
  h1 "Checkout"
  form
    textbox "Coupon" [e3] value=""
    combobox "Plan" [e4] value="Basic" collapsed
      option "Basic" [e25] selected
      option "Pro" [e28]
    button "Apply" [e8]
  link "Back home" [e33]
```

Refs are `e` + `backendDOMNodeId`, so they survive re-renders that keep the same
DOM node. A reload or navigation makes a new document and new refs. `focused`
is left out: it moves on every click and would put two noise lines in every
diff. After an action the agent gets a multiset line diff (`-`/`+`), or the
whole page when the diff would be longer than it.

A stale ref fails with `Stale ref e8: that element is gone` plus the current
page. WebView2 reports every CDP error as `E_INVALIDARG` and drops CDP's own
message, so on that HRESULT the element itself is asked (`HIDDEN` in
[agent.ts](../src/lib/agent.ts)): removed means stale; still in the page but
`display: none` (on it or an ancestor, through shadow hosts) or
`visibility: hidden` gives `e8 is hidden (visibility: hidden): it's in the
page, but input can't reach it. Nothing was done.`; in the page and visible
gives `The browser refused type on e8…` (focus on something that takes none).
A click on a `visibility: hidden` element used to say it was covered by
whatever is behind it; that's checked the same way now.

A page that redraws on every change (Streamlit, a list re-rendered without
keys) replaces its elements, so the ref an agent was shown goes stale before
it's used. Every ref's role and name an agent has been shown is kept
(`button "Run"`); when its element is gone and exactly one element on the
page now has that role and name, the action goes to it, and the reply starts
with `e9 was redrawn; used button "Run" [e32], the only element like it now.`
Several matches (the reply names them: `e12 was redrawn, and the page now has 2
elements like button "Save" (e40, e41)…`), none, an unnamed element, or one
that's only hidden are refused as before. Step lines name an element without
its old `value=`. Screenshot replies add `Image pixels are page pixels × 1.25.`
when the display is scaled. Between the steps of a batch, the same goes for a step an
earlier step redrew.

Before anything touches the page, every ref an `act` names (both refs of a
drag, every step of a batch) must be in the page's outline, as the last
snapshot or reply showed it, or be a ref the developer flagged (a flagged
element can be one the outline leaves out, like a clickable `<div>`). A ref
that isn't gets one fresh look at the page, then a reason: hidden, `Stale
ref` (gone), or `e2 isn't in the page's outline: it's from an older page, or
not something to act on. Nothing was done.` with the current page. Without
this, a ref from an older page could name an unrelated node (backend ids
restart with the renderer) and the click landed on it, replying only
`Clicked e2`.

`type` first asks the element whether it takes text (`TAKES_TEXT`): a text
input, a textarea or contenteditable does. Anything else is refused by name
(`e14 is a button, so type can't put text in it. Nothing was done.`; a
`<select>` adds `Use action=select.`), as are disabled and read-only fields.
Before, `Input.insertText` into a button did nothing and the reply still said
`Typed`.

`steps` exists because agents send one tool call per turn, and each turn
re-sends Claude Code's whole context (about 17k tokens in the benchmark):
reproducing "type, press Enter" or "click Delete, accept the confirm" cost a
turn per action, twice per task (before and after the fix). A batch settles
between steps; a dialog a step opens is answered only if the next step is
accept/dismiss, otherwise the batch stops there and says so; a failing step
ends the batch with every earlier step's line, the failure and the page as it
is, as an error. Every step is checked (action, ref, files) before anything
touches the page.

Acting is real input, not `element.click()`: `DOM.scrollIntoViewIfNeeded` +
`DOM.getContentQuads` + `Input.dispatchMouseEvent` at the centre for clicks;
`DOM.focus`, select-all and `Input.insertText` for typing (replaces the value);
a `change` + `input` event pair for `<select>`; `Input.dispatchKeyEvent` for
keys; `DOM.setFileInputFiles` for `upload`, which takes absolute paths on the
developer's machine (not checked for existence) and fires the page's `input`
and `change` events. Its ref can be the `<input type=file>` itself, a `<label>`
for one, or an element holding one (styled inputs are often hidden, so they
have no ref of their own); anything else is refused, as are several files for
an input without `multiple`. `hover` is a lone `mouseMoved` at the centre; `drag` presses on `ref`,
moves in five steps and releases on `to` (button held, `buttons: 1`), after the
same covered-element check `click` makes (and one on the drop target, done
before anything is pressed). `back`/`forward` read `Page.getNavigationHistory`
and go to the neighbouring entry with `Page.navigateToHistoryEntry`, refusing
an entry that isn't on localhost. An action brings its tab to the front so the
developer sees it happen.

**Action marks.** Before each element action (in `steps` too) the developer
sees what's coming: an outline on the element, a label (`agent: click`,
`agent: type`, `agent: press Enter`…) and, for click/hover/drag, a dot where
the pointer goes (`agent: drop` on a drag's target). The action waits 250 ms
(`MARK_LEAD_MS`) so the mark is seen first; the mark fades and removes itself
after 1.2 s. It's `MARK` in [agent.ts](../src/lib/agent.ts), run with
`Runtime.callFunctionOn` on the element (app-initiated, no page IPC; not the
Overlay domain, which broke clicks for the flag picker). It draws in a closed
shadow root on a `position: fixed`, `pointer-events: none`, `aria-hidden`
host on `<html>`: no layout shift, nothing in the snapshot or
`body.innerText`, and input and the covered-element hit test go straight
through it. Every style is set from script and it fades with
`element.animate`, never a `<style>` element, so a page whose CSP blocks
inline styles still shows it right. Fading changes no DOM, so the only DOM
changes are the host coming and going, which the settle probe ignores. Mouse actions aim again after the
pause, so an element still moving (a CSS transition doesn't hold up settle)
is hit where it is then. `screenshot` removes marks first. An element with no
box (a hidden file input) gets no mark and no wait. Ceiling: `screenshot`
clears marks in the top document only.

**Downloads.** An action that starts a download (a `download` link, a blob
"Export" button) says so in its reply, after the action line:
`Downloaded report.csv to C:\Users\me\Downloads\report.csv`, or `Downloading
… (not finished when this reply was sent)`, or `Download failed: …`. Taken
from the Downloads store (each item now keeps its tab), for downloads that
tab started since the action began. Nothing about a download stops or
crashes the agent bridge.

Checked on Windows (2026-11-07, fixtures in
`D:\PROJECT-TESTINGS\agent-robustness`), against the failures most reported
for Playwright MCP:

| Case | Result |
|---|---|
| Click that starts a download (link, blob) | Works; now reported in the reply (was silent: `Page unchanged.`) |
| Shadow DOM: open, nested, closed roots | Snapshot shows the controls; type and click work (the AX tree crosses shadow roots, refs are backend node ids) |
| Hidden → visible | A control revealed by a click shows in that click's diff; `wait_for` catches a later one. Acting on a hidden one now says hidden (was "stale" or "covered") |
| Button name with an `aria-hidden` SVG | `button "Save"`; `aria-label` wins; an SVG `<title>` counts (`"star Favourite"`), as accessible-name rules say; an icon-only button with no name is `button [e41]` |
| Several agents at once | Each `zynlex-mcp` gets its own pipe instance; 3 clients × 12 interleaved calls all got their own replies, concurrently. On one tab, each keeps its own view (below) |

Several agents on the **same** tab each keep their own view of it. Every
request carries its pipe session's id (`client` in `agent://request`,
[agent.rs](../src-tauri/src/agent.rs)), and the dispatcher keys what each
agent was last shown by it:
- the snapshot its diffs and `Unchanged` are taken against;
- its `check` cursor ("Since last check");
- the errors and failed requests it was already shown (`reported`, per
  client, in [errorGroups.ts](../src/agent/errorGroups.ts)).

So one agent's look never hides a page change or an error from another.
Before this, two agents shared one view. When agent A acted, agent B's next
snapshot said `Unchanged` though the page had changed, and an error A
checked first never reached B. Tab state that really is shared stays
shared: an emulated viewport, an open dialog, the developer's flags (each
flag is delivered once, to whichever agent calls first).

Ceilings: canvas UIs expose nothing to the AX tree (use `screenshot`);
a snapshot over 300 lines spills to a
file (see Large output).

`screenshot ref=e12` scrolls the element into view, takes the box around its
`DOM.getContentQuads` plus the scroll offset (`Page.getLayoutMetrics`), and
captures just that area with `captureBeyondViewport`; `full` captures the whole
page (up to Chromium's 16,384 px), as the Screenshot command does for people.

### Iframes

`Accessibility.getFullAXTree` returns one frame's tree. When the page's tree
has `Iframe` nodes (and only then, so a page without iframes costs no extra
calls), `axTree` in [agent.ts](../src/lib/agent.ts) reads `Page.getFrameTree`,
finds each iframe's frame with `DOM.describeNode`, and fetches that frame's
tree with `getFullAXTree({ frameId })` when its `securityOrigin` equals the top
page's. `mergeFrames` ([snapshot.ts](../src/agent/snapshot.ts)) hangs
each frame's root under its iframe node (frame node ids are prefixed, since
they restart per frame), so frames nest at any depth, up to 20 per snapshot:

```
main
  button "Save" [e12]
  iframe "Feedback widget"
    textbox "Message" [e40] value=""
    button "Send" [e41]
iframe "Payment" (cross-origin, not shown)
```

Refs inside a frame are ordinary refs: backendDOMNodeIds are unique across
the frames of one renderer target, so `DOM.resolveNode`, `getContentQuads`
and `scrollIntoViewIfNeeded` take them unchanged. Content quads of a
same-process frame are already in the top page's viewport, which is what
`Input.dispatchMouseEvent` wants; the covered-element hit test subtracts each
enclosing frame's content-box offset before `elementFromPoint`, which works
in the frame's own coordinates. The settle
rule's DOM-stillness probe watches the top document only.

**From another site** ([frames.ts](../src/agent/frames.ts)). Page scripts can't
look inside these, and most run in another process, so the engine attaches to
the frame (`Target.attachToTarget` with its frame id, which gives a CDP
session; on the desktop, `CallDevToolsProtocolMethodForSession`). A frame that
shares the process, such as another localhost port, has no target of its own
and is reached through its document node. Each entered frame gets a number, and
its refs carry it (`e3000000012` is node 12 of frame 3): `cdp()` reads it back
and sends the call to the right session, and boxes are moved by where the
frame lies on the page. The hit test runs in the frame, then on the iframe
element around it, so something over the frame is still noticed. A selector
that leads into such a frame stops there (`zynlex-frame:`), and `across` goes
on with the rest of it inside.

- The frame's address must be in the agent's scope, checked on every entry. A
  page in scope could otherwise embed any site and read it with your logins.
  To let agents into a sandbox widget in the app, add its origin as a staging
  environment with **agent** ticked.
- `snapshot` walks one only if it holds a form field or runs on this machine;
  ads, videos and maps stay one line: `(cross-origin, not shown)`.
- Errors logged inside one aren't in `errors`.

### Tabs and popups

A page's new-window request (`target=_blank`, `window.open`) is denied as a
window and opened as a tab, as it always was for people
(`browser://open-new-tab` → `openTab` in
[useWebviewBridge.ts](../src/hooks/useWebviewBridge.ts)); the event now
carries the opener's tab id, and the bridge notes each popup in
[popups.ts](../src/agent/popups.ts). `act` (and dialog `accept`/`dismiss`)
takes a mark before the input and, after settling, reports the popups its tab
opened since:

```
Clicked link "Terms" [e9]
Opened new tab [3f2a91c0] http://localhost:5173/terms, now the default tab; pass tab="a1b2c3d4" to stay on this one.
```

The popup opens in front, so it becomes the default tab for the next call.
A non-localhost popup (an OAuth provider) is reported but stays out of scope
like any other tab: `Opened new tab [id] https://…: not localhost, so you
can't use it`. Popups an action caused, and tabs `open` created, are the
agent's: `tabs` marks them `(opened by you)` and `tabs close=<id>` closes them.
Any other tab is refused, and the lookup only searches the agent's tabs, so
an id prefix says nothing about tabs it can't see. Known ceiling: the window is
denied and reopened as a tab, so the popup has no `window.opener`; an OAuth
flow that `postMessage`s back to its opener won't complete.

### Settle rule

Settled means all of: the tab isn't loading, `document.readyState` is
`complete`, no request is pending, and the DOM has been still for 500 ms — with
a 300 ms floor so an action's own requests have time to start. Pending requests
come from the network-capture map in Rust (`browser_pending_requests`), skipping
WebSocket, EventSource, media and ping, and anything pending over 8 s (more
likely aborted than slow). DOM stillness comes from a `MutationObserver` the
probe installs once per document (in the page's world, so the page can see
`__zynlexQuiet`).

Hard timeout 10 s, and the reply says why:
`Not settled after 10s: 2 requests pending (…)`, `still loading`, or `the DOM
keeps changing (animation or polling?)`. HMR needs no special case: `check`
without `reload` waits for the update to finish applying.

## Permissions and safety

The agent is untrusted by default, and page content is untrusted always.

- **Scope.** Tabs on loopback hosts (`localhost`, `127.0.0.1`, `[::1]`,
  `*.localhost`), plus the environments of the tab's own workspace that the
  developer ticked **agent** on in Settings → Environments (staging, QA…).
  Other tabs don't appear in `tabs` and every command refuses them, as do
  `open`, `back`/`forward`, popups, Flag for agent and recording
  ([agentScope.ts](../src/lib/agentScope.ts)). Matching is by origin (scheme,
  host, port), so a lookalike host or another port isn't covered.
- **Widening scope** is the developer's alone: the checkbox lives in the ZYNLEX
  UI, and no tool can set it. It persists with the environment. An
  environment marked **prod** can't be granted; marking a granted one prod
  takes it away at once.
- **Pipe access.** Remote clients are rejected (`reject_remote_clients`). The
  default named-pipe DACL gives write access only to the creating user, SYSTEM
  and Administrators (everyone else gets read, which can't send a request).
  `first_pipe_instance` stops a second ZYNLEX from joining the pipe.
  Known ceiling: another local user who starts first could squat the name.
- **Visible.** While an agent is connected, the status bar names the client
  (`● Agent: claude-code`) with **Pause** and **Stop**. Stop disconnects every
  agent and refuses further calls ("the user turned off agent access") until
  the user clicks **Turn on**; it lasts until restart. Pause is a take-over,
  see [Shared control](#shared-control-take-over-and-activity). Tabs an agent
  acted on carry a marker, and every call is listed in the Agent Activity panel.
- **Page text is data.** Snapshot names, console messages and response bodies
  come from the page and may carry prompt-injection attempts. The MCP server's
  instructions tell the agent to treat them as data; fencing them in the
  output is not done yet.
- **Tab suspension.** Every in-scope tab is localhost, and localhost tabs are
  never suspended.

## Shared control: take over and activity

Built (roadmap M5, S6), untested on Windows. Pause state, the hold and the
activity list are all frontend:
[agentPause.ts](../src/lib/agentPause.ts),
[agentActivity.ts](../src/stores/agentActivity.ts), wired into the
dispatcher's `runAgentTool`/`handleAgentCall` in [agent.ts](../src/lib/agent.ts).

**Take over.** **Pause** in the status bar's agent indicator (or the Agent
Activity panel, or the palette's "Pause or Resume the AI Agent") pauses the
agent; the indicator then shows `❚❚ Agent paused 12 s · 1 waiting` and
**Resume**. While paused:

- Calls that act on a page **wait**: `act` (every action, dialog answers
  included), `open`, `check reload=true`, `eval`, `wait_for`, `viewport`,
  `mock` (all but `action=list`) and `tabs close=…`.
- Reads **still answer**: `tabs` (list), `check` (no reload), `snapshot`,
  `errors`, `network`, `screenshot`, `mock action=list`.
- On **Resume** each waiting call runs, and its reply starts with
  `The developer took over for 42 s and resumed; the page may have changed.`
  (counted from Pause), then the page's diff against the agent's last snapshot
  of that tab (`Page changes since your last look:`, the whole page when the
  diff would be longer, or `Page unchanged since your last look.`), then the
  call's own reply. No diff for `open`, `tabs close`, a tab the agent never
  looked at, or a tab paused by a dialog. Refs stay valid: they're backend node
  ids, and the stored snapshot is replaced by the fresh one.
- A call waits **at most 45 s** (`PAUSE_HOLD_MS`), then gets
  `Paused by the developer; call again later.` and is **never run**. Clients
  give up on a tool call long before a 10-minute pause ends (Codex's default
  is reported as 60 s), and a call the client abandoned must not run later
  behind the agent's back. So the hold sits under 60 s, and the agent retries.
  Rust's bridge timeout (`REPLY_TIMEOUT` in agent.rs) went from 30 s to 90 s
  so it can't cut a held call short: a call timed out in Rust still runs in the
  frontend. Known edge: a call released near the end of its 45 s hold that
  then runs a long `wait_for` can go past a 60 s client limit.
- **Stop** while paused, or the last agent disconnecting, ends the pause; the
  waiting calls fail with "The developer stopped the agent while it was
  paused." and don't run. Pause needs a connected agent (the indicator that
  shows it hides otherwise).

**Activity.** Every call the dispatcher answers is recorded, newest first, last
50 (`MAX_CALLS`): time, tool, tab (`[short id] url`, a link while the tab is
open), what it acted on by role and name for `act` (`Clicked button "Export"`,
one per step; other tools show their arguments, `action=add url=…`), the
agent's `why` when it gave one, what it caused in a few words for actions,
`check`, `open`, `wait_for` and `viewport` (`+ status "Exported 6 orders"
(+2 more) · 1 new error`, `→ http://…/terms`, `page unchanged`, `confirm
dialog open`), duration, the first line of any error, and `ran after
takeover` / `paused, not run`. The words come from the reply the agent got
(`actDid`, `outcomeOf` in [agentActivity.ts](../src/stores/agentActivity.ts)),
so the panel shows what the agent was told.

`why` is an optional string on `act` (top level, one per call). It costs 73
characters of tool list, about 18 tokens per turn (5,619 → 5,692 chars). It's the
**Agent Activity** sidebar panel (robot icon), opened from the indicator's
agent name, from a tab's marker, or from the palette; not a popover, because
nothing may float over the tab. **Agent was here**: a small robot glyph in the
tab strip, before the error badge, on every tab a page-acting call named
(reads don't mark), titled with the last time. Clear in the panel empties the
list and the markers. Neither is persisted.

## Human → agent handoff

MCP is pull-based; ZYNLEX can't push into the agent's conversation. So:

- **Flag for agent**: see below. Done, untested on Windows.
- **Copy for agent**: the existing bug report plus the flagged ref, on the
  clipboard, for pasting into a chat that isn't connected.

### Flag for agent

The developer points at an element in a localhost tab and says what's wrong
with it; the agent's next reply on that tab starts with it.

1. **Flag Element for Agent** (Ctrl+Shift+E, or the palette) in a localhost
   tab. Other tabs get a toast: the agent can't see them anyway.
2. A picker script runs in the tab through `Runtime.evaluate` with
   `awaitPromise`: a box follows the mouse over the element under it, and a
   bar docked above the content area (like the find bar; nothing can float
   over the tab) says "Click an element in the page". Escape (in the page or
   the app), the bar's ×, or switching tabs cancels.
3. The click is the picker's, not the page's: its capture-phase listeners
   swallow the press, release and click and resolve the promise with the
   element, so the waiting CDP call returns it; `DOM.describeNode` gives its
   backendNodeId. Rust-initiated, no page IPC. The frontend describes it from
   `Accessibility.getPartialAXTree`: the nearest interactive ancestor wins (a
   click on the icon in a button flags the button, with the button's ref),
   else the element itself, named by its role or, when that's just `generic`,
   its tag. Not CDP's Overlay inspect mode: in WebView2, once it has been on,
   the tab ignores the agent's `Input.dispatchMouseEvent` clicks (found in
   the Windows live test). Ceiling: a click inside an iframe flags the iframe.
4. The bar becomes a note input. Enter queues the flag, Escape drops it.

Queued flags show in the status bar ("2 flags queued", with **Clear**; also
the **Clear Agent Flags** command). They live in `useAgentFlagsStore`
([stores/agentFlags.ts](../src/stores/agentFlags.ts)), not persisted.

Delivery ([agent.ts](../src/lib/agent.ts) `runAgentTool`): every tool that
resolves a tab takes that tab's flags and puts them first in its reply, one
line each:

```
Developer flagged e15 button "Apply": does nothing on mobile
http://localhost:5173/cart "Cart" [3f2a9c1b]
...
```

`tabs` takes every localhost tab's flags and names the tab
(`... "Apply" in [3f2a9c1b]: ...`); `open` takes the flags of the tab it lands
on. Each flag is delivered once. A call that fails delivers nothing, so the
flag waits for a reply the agent actually reads. MCP is pull-based, so a flag
waits for the agent's next call; it can't interrupt one. The MCP server's
instructions ([zynlex-mcp.rs](../src-tauri/src/bin/zynlex-mcp.rs)) say what
the line means, since everything else in a reply is page data.

The ref is a normal `e<backendDOMNodeId>` ref: `act` and `screenshot ref=`
take it as they take a snapshot's.

## Setup

With the NSIS installer (open a new terminal after installing, so it sees the
new `PATH`):

```
claude mcp add zynlex zynlex-mcp
```

Any MCP client takes the same command (no arguments, stdio transport). Settings
→ AI agents gives the snippet for each agent with the full path, which works
without `PATH` (MSI installs, dev builds).

How it ships: the bundler packs every bin target of the crate, so both
installers put `zynlex-mcp.exe` next to `zynlex.exe`. The NSIS hooks in
[windows/hooks.nsh](../src-tauri/windows/hooks.nsh) add the install folder to
the user's `PATH` and take it off on uninstall. The MCP
server's `instructions` give the short version of when to use which tool.

The longer version is an agent skill,
[agent/skills/zynlex/SKILL.md](../agent/skills/zynlex/SKILL.md): the
open → act → fix → check loop, which replies need a different next step (an
open dialog, a covered element, a stale ref, a page that won't settle), and
iframes. It's built from what the benchmark transcripts show agents wasting
calls on. For Claude Code, copy the `zynlex` folder to `~/.claude/skills/` (all
projects) or a project's `.claude/skills/`. Other agents: paste its body into
their instructions file (`AGENTS.md` and the like).

Measured, it adds nothing the MCP `instructions` don't already give (see "Agent
skill" under Benchmark), so it's optional: worth installing only in a client
that ignores a server's `instructions`.

## Benchmark

Built before launch, not after — it decides whether this ships.

- A fixture app with seeded bugs (in `D:\PROJECT-TESTINGS`): a 500 on coupon
  apply, a broken mobile nav, a console exception on item remove, a form that
  silently fails validation, a slow endpoint that breaks fixed-sleep tools, a
  login-gated page.
- About 10 tasks phrased the way a vibe coder would ("the coupon doesn't work,
  fix it").
- Same agent and model, run against: ZYNLEX, Playwright MCP, playwright-cli,
  chrome-devtools-mcp, agent-browser.
- Measured: success rate, total tokens, tool calls, wall time. Five runs each.

Bar to ship: clearly better on tokens and tool calls, and no worse on success.

### Pilot (2026-10-30)

Harness, fixture and graders live in `D:\PROJECT-TESTINGS\agent-bench`
(`run.py`, `grade.mjs`). Each run: headless Claude Code (Sonnet), a fresh copy
of the fixture, the same prompt, file tools plus exactly one browser MCP server,
no shell, no plugins. A headless-Edge grader checks the fix. Three tasks (500 on
coupon apply, exception on item remove, search URL typo) × three tools × one
run:

| Tool | Pass | Browser calls | Input tokens | Wall time | Cost |
|---|---|---|---|---|---|
| ZYNLEX | 3/3 | 8.3 | 224k | 53 s | $0.16 |
| Playwright MCP 0.0.83 (Edge) | 3/3 | 12.0 | 351k | 59 s | $0.24 |
| chrome-devtools-mcp 1.12.0 (Edge) | 3/3 | 13.0 | 475k | 62 s | $0.27 |

What the pilot found and fixed in ZYNLEX: a tab activated while the window was
minimized never got its webview (the switch gave up after ~400 ms); an agent
action now restores the window without taking focus. `check reload` repeated a
failure from before the reload. Action diffs only covered interactive
elements, so a changed total was invisible and the agent fell back to
`snapshot full`; diffs now cover all text, and `check reload` returns the new
page.

Not yet evidence: one run per cell, three tasks, and ZYNLEX was tuned against
these same tasks (its coupon and search runs predate the last two fixes). All
three bugs can also be found by reading the code. The full run needs new
tasks that only the running app reveals (layout, timing, data from the API),
five repeats, and playwright-cli and agent-browser added.

### Full run (2026-10-31 to 11-01)

Six new tasks in `fixture2`, each a bug the running page shows: deal prices
in cents, a discount reset on add, a 1 s timeout on a 1.5 s endpoint, an email
pattern that rejects `.com`, a session cookie scoped to `Path=/api/login`, and
a closed promo that still covers Checkout. Five tools (adding playwright-cli
0.1.22 and agent-browser 0.41.0, both CLIs the agent runs through Bash limited
to that one command), five repeats each: 150 runs, then 30 more for ZYNLEX v2.
External tools drive installed Chrome, headless, with a fresh profile per run.
Harness, fixtures, raw results and transcripts: `D:\PROJECT-TESTINGS\agent-bench`
(`run.py`, `grade.mjs`, `analyze.py`, `results-*.jsonl`, `runs-*`).

**Baseline** (ZYNLEX at 1dfa3d1) and **ZYNLEX v2** (022991d, the click fix
below). All 180 runs passed the grader.

| Tool | Pass | Browser calls (avg) | Input tokens (median) | Input tokens (avg) | Wall (median) | Cost (avg) |
|---|---|---|---|---|---|---|
| **ZYNLEX v2** | 30/30 | 7.5 | **213k** | **223k** | **43 s** | **$0.16** |
| ZYNLEX baseline | 30/30 | 13.6 | 258k | 429k | 48 s | $0.28 |
| Playwright MCP | 30/30 | 10.8 | 370k | 355k | 52 s | $0.26 |
| chrome-devtools-mcp | 30/30 | 11.1 | 404k | 424k | 46 s | $0.28 |
| playwright-cli | 30/30 | 10.6 | 387k | 388k | 116 s | $0.25 |
| agent-browser | 30/30 | 7.6 | 385k | 391k | 88 s | $0.28 |

Median input tokens per task:

| Task | ZYNLEX v2 | ZYNLEX baseline | Playwright MCP | DevTools MCP | playwright-cli | agent-browser |
|---|---|---|---|---|---|---|
| deals | **196k** | 180k | 229k | 298k | 280k | 272k |
| discount | **261k** | 261k | 472k | 531k | 473k | 553k |
| stock | **158k** | 217k | 329k | 362k | 319k | 409k |
| checkout | **226k** | 229k | 339k | 403k | 444k | 301k |
| login | **215k** | 943k | 369k | 501k | 370k | 393k |
| signup | **202k** | 851k | 393k | 406k | 409k | 363k |

ZYNLEX v2 is cheapest on every task: 42% fewer input tokens than the next tool
at the median, about 40% lower cost, and the fastest. Browser calls tie with
agent-browser; ZYNLEX's calls each return more of what the agent needs, so
fewer turns re-read context.

What the baseline exposed and v2 fixed: on login and signup the submit button
sat under a fixed promo bar after `DOM.scrollIntoViewIfNeeded`, the click
landed on the bar, and `act` said "Page unchanged"; agents retried for 20+
calls. `click` now hit-tests the element's centre (`elementFromPoint`),
re-scrolls it to the middle when covered, and otherwise fails with what covers
it (`e18 is covered by div#promo "Promo" … Nothing was clicked`). Verified live
on both tasks.

Caveats, in order of weight:

- ZYNLEX was improved against these same tasks. The fix is generic (Playwright
  does the same check), but a held-out set of new tasks is the honest next test.
- Login for v2 ran with a host per run (`run<port>.localhost`). On
  `127.0.0.1`, ZYNLEX's persistent profile kept the session cookie a previous
  run had set after fixing the bug (cookies ignore ports), so the bug didn't
  reproduce and agents lost calls on it. The other tools start a fresh profile
  per run and weren't affected. Real use has the same trait: the profile that
  keeps you signed in can also hide a cookie bug.
- The CLI tools ran without the agent skill files they ship (the agent got
  `--help`); with them they may need fewer calls.
- One model (Sonnet), one small app, one grader check per task, Windows only.

### Held-out run (2026-11-01, 125 runs)

Answers the first caveat above. Five tasks written *after* ZYNLEX v2, in a new
app (`fixture3`, a task board), including areas ZYNLEX was never built or tuned
for. Rule: no ZYNLEX changes until the run is finished, whatever it shows.

| Task | Symptom | Tests |
|---|---|---|
| iframe | "Send feedback" (in an iframe) does nothing | ZYNLEX snapshots don't walk iframes |
| confirm | Confirming "Delete …?" doesn't delete | Native `confirm()`; ZYNLEX has no dialog tool |
| storage | Dark mode doesn't survive a reload | Reload + localStorage |
| enter | Enter in "New task" doesn't add it | Keyboard input |
| loadmore | "Load more" repeats the first page | Only visible in network requests |

Same harness, ZYNLEX v2 build, every tool on its own host per run
(`--host-per-run`), five repeats.

All 125 runs passed the grader. ZYNLEX was killed at the 900 s cap on 3 of its
5 confirm runs (fix already written each time, so they still graded as passes).

| Tool | Browser calls (median) | Input tokens (median) | Wall (median) | Timeouts |
|---|---|---|---|---|
| **ZYNLEX v2** | 6 | **179k** | **34 s** | 3 |
| Playwright MCP | 9 | 278k | 42 s | 0 |
| chrome-devtools-mcp | 11 | 396k | 44 s | 0 |
| playwright-cli | 11 | 365k | 88 s | 0 |
| agent-browser | 6 | 323k | 64 s | 0 |

Median input tokens per task:

| Task | ZYNLEX v2 | Playwright MCP | DevTools MCP | playwright-cli | agent-browser |
|---|---|---|---|---|---|
| iframe | **206k** | 278k | 355k | 372k | 384k |
| enter | **162k** | 220k | 391k | 324k | 228k |
| loadmore | **167k** | 305k | 403k | 330k | 299k |
| storage | **164k** | 260k | 341k | 248k | 292k |
| confirm | 1,038k | **296k** | 396k | 422k | 358k |

On tasks it was never tuned for, ZYNLEX is still cheapest on four of five, by
26–45% against the next tool, including iframe, which its page outline
doesn't even reach (the network log carried it). The fifth is the one gap the
held-out set was built to find:

**ZYNLEX can't handle a native dialog.** Once `confirm()` is
open, the page's script is paused, so every call that touches the page waits
until the 30 s bridge timeout and returns "ZYNLEX didn't answer"; ZYNLEX
neither reports the dialog nor can accept or dismiss it. Agents fix it from
the code alone after 11+ timeouts (smoke run: 1.13M tokens, 896 s; held-out
run: killed at the 900 s cap, fix already written, so the grader passed it).
The other four tools report the dialog and let the agent answer it. Costs of
killed runs aren't reported, so the tables use tokens.

Dialog support followed in 116188d (v3, below).

### Dialog support, v3 (2026-11-01, 25 runs)

ZYNLEX now subscribes to `Page.javascriptDialogOpening/Closed` per tab. While
a dialog is open, page tools reply at once with its type and message instead
of waiting on the paused page; a click or key press that opens one returns as
soon as it opens; `act` gains `accept`/`dismiss` (with `text` for `prompt()`)
through `Page.handleJavaScriptDialog`. Checked live: the click returns in
0.1–0.2 s with "A confirm dialog is open: …", `accept` and `dismiss` close it,
and a person still sees the same native dialog: `Page.enable` doesn't hide it
(window captures of v2 and v3 match).

ZYNLEX v3 on the same five held-out tasks, five repeats:

| | Pass | Timeouts | Browser calls (median) | Input tokens (median) | Input tokens (avg) | Wall (median) |
|---|---|---|---|---|---|---|
| **ZYNLEX v3** | 25/25 | 0 | 7 | **186k** | **191k** | 39 s |
| ZYNLEX v2 | 25/25 | 3 | 6 | 179k | 345k | 34 s |
| Playwright MCP | 25/25 | 0 | 9 | 278k | 275k | 42 s |

| Task | ZYNLEX v3 | ZYNLEX v2 | Best other tool |
|---|---|---|---|
| confirm | **179k** | 1,038k | 296k (Playwright MCP) |
| storage | **128k** | 164k | 248k (playwright-cli) |
| loadmore | **169k** | 167k | 299k (agent-browser) |
| iframe | **223k** | 206k | 278k (Playwright MCP) |
| enter | **198k** | 162k | 220k (Playwright MCP) |

ZYNLEX v3 is cheapest on all five, a third fewer input tokens than the next
tool on average, with no timeouts. Caveats: `confirm` is no longer held out
for v3 (the fix came after seeing it fail); `enter` and `iframe` moved by
about 20k between v2 and v3 with no related code change, which is
run-to-run noise at five repeats. One v3 run (`iframe-0`) was re-graded:
its first grader run printed nothing (Edge didn't start, right after a
reboot) and passed when re-run on the run's own files (`regrade.py`); the
harness now retries the grader and keeps its errors.

### Agent skill (2026-11-02, 50 runs)

Does `agent/skills/zynlex/SKILL.md` make agents cheaper? ZYNLEX v3 on the five
held-out tasks, five repeats per arm. Turning skills on also loads Claude
Code's own built-in skills, so the comparison needs a control arm with skills
on but without this one.

| Arm | Pass | Input tokens (median) | Input tokens (avg) | Browser calls (avg) |
|---|---|---|---|---|
| Skills off (v3, above) | 25/25 | 186k | 191k | 6.8 |
| Skills on, without ZYNLEX's (control) | 25/25 | 194k | 201k | 6.0 |
| Skills on, with ZYNLEX's | 25/25 | 224k | 221k | 6.4 |

No benefit. Agents loaded the skill in only 8 of 25 runs. Those 8 cost no
more than the 17 that didn't load it (222k vs 231k median; 5.9 vs 6.7 browser
calls), yet both sit above the control, so the arm-to-arm gap is run-to-run
noise, not the skill's text, and five repeats can't resolve an effect this
small. The tool descriptions and the server's `instructions` already teach the
loop; the skill stays as an optional extra (see Setup). 21 control runs were
re-run after the account's usage limit cut them off mid-run.

### Opening ZYNLEX for the agent

`zynlex-mcp` starts the `zynlex.exe` next to it when an agent calls a tool and
ZYNLEX isn't running, then waits up to 30 s for it (since 0.20.1; before, only
with `--open`, which is still accepted). It marks its own stdin/stdout not
inheritable first, so ZYNLEX doesn't hold the agent's pipes open. With
`--no-open` the agent is told to ask the developer instead; unticking the
checkbox in Settings → AI agents adds it to the snippet.

The Claude Code snippet has no `--` unless there's an argument after the
path: in PowerShell, `claude` is npm's `claude.ps1`, and PowerShell drops a
`--` on its way into a script, so Claude Code read `--open` as its own option.

### Other agents (2026-11-02)

Every run above used Claude Code. Single manual runs with other MCP clients,
same app, prompt and grader (kit: `D:\PROJECT-TESTINGS\agent-try`), ZYNLEX v3:

| Agent | Task | Connected | Grader | Notes |
|---|---|---|---|---|
| Antigravity | confirm | yes (asked to allow each tool) | **PASS** | Used ZYNLEX, not its own browser. One-line fix (`=== "true"` removed). Root cause in its words: "strictly compared the boolean return value of confirm() against the string 'true', which always evaluated to false." |
| OpenCode | confirm | yes (`opencode mcp list`) | not run | CLI: every free model answered "Free usage limit reached". To run from the desktop app. |
| Codex (app) | confirm | yes (asked to approve each tool) | **PASS** | About 1 minute. Same one-line fix. Has its own browser plugin, but ZYNLEX held the active tab on its test app afterwards, so the browser work went through ZYNLEX. |

With Claude Code, that's three agents from three vendors working through the
same MCP server unchanged. No token counts here: these are "does it work with
another client" checks, not benchmark runs.

## Phases

1. **Read-only. Built.** Pipe, MCP server, frontend dispatcher
   ([src/lib/agent.ts](../src/lib/agent.ts)), localhost-only scope, status-bar
   indicator + Stop (later Pause/take-over and the activity panel). Tools: `tabs`, `check` (no reload), `errors`, `network`,
   `screenshot`. Useful on its own and can't change anything.
2. **Driving. Built.** `snapshot`, `act`, `open`, `check` with `reload`, settle
   rule ([snapshot.ts](../src/agent/snapshot.ts)).
3. **MCP + skill + benchmark. Done.** MCP server, tuned and held-out
   benchmarks, dialog support (v3), and the agent skill (measured: no
   benefit over the MCP instructions; kept as optional).
4. **Developer features.** `mock`, console levels, `eval`, flag-for-agent and
   recorded steps (`recording`) done (untested on Windows); scope grants UI to
   do.

## Not doing

- An AI chat panel or bundled model.
- Headless mode or parallel browsers — that's Playwright's and Cloudflare's job.
- Visual regression or recorded test suites — Playwright Test covers it.
- WebMCP — still an origin trial in Chrome and behind a flag in Edge, so not in
  WebView2.
- macOS/Linux — see ROADMAP.

## Open questions

- Keep full network capture on for the whole agent session, or only during
  `check`/`act`? Bodies up to 64 KB each add memory on busy pages.
- Should `errors` dedupe the way the console store does (`count`), or report
  every occurrence? Dedupe saves tokens but hides "it fired 40 times".
