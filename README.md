<div align="center">

<img src=".github/assets/logo.png" alt="ZYNLEX" width="96" />

# ZYNLEX

**The browser you share with your AI coding agent.**

Claude Code, Codex and other coding agents test your `localhost` app in the ZYNLEX window you already have open.<br>
You watch every click, point at what's broken, and take over whenever you want.<br>
It costs the agent less than Playwright MCP, and it's a developer's browser in its own right.

[![Release](https://img.shields.io/github/v/release/webtools-dotcom/Zynlex)](https://github.com/webtools-dotcom/Zynlex/releases/latest)
[![CI](https://github.com/webtools-dotcom/Zynlex/actions/workflows/ci.yml/badge.svg)](https://github.com/webtools-dotcom/Zynlex/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-blue)](https://github.com/webtools-dotcom/Zynlex/releases/latest)
[![webtools-dotcom/Zynlex MCP server](https://glama.ai/mcp/servers/webtools-dotcom/Zynlex/badges/score.svg)](https://glama.ai/mcp/servers/webtools-dotcom/Zynlex)

<a href="https://webtools-dotcom.github.io/Zynlex/assets/zynlex-receipt.mp4"><img src=".github/assets/agent.gif" alt="The same bug fixed twice by Claude Code, printed as till receipts from real benchmark logs at 12x: with ZYNLEX 9 turns, 199,242 tokens, $0.24; with Playwright MCP 32 turns, 1,124,705 tokens, $0.74. Each Playwright MCP turn costs more than the last." width="880" /></a>

<sub>The same bug, the same agent, two browser tools, as receipts: real benchmark logs, 12× speed · [Watch the full film with sound (68 s)](https://webtools-dotcom.github.io/Zynlex/assets/zynlex-receipt.mp4)</sub>

### [Download for Windows →](https://github.com/webtools-dotcom/Zynlex/releases/latest)

then, in a new terminal:

```bash
claude mcp add zynlex zynlex-mcp
```

On macOS, Linux or in CI, the same tools run headless: `claude mcp add zynlex -- npx -y zynlex mcp` ([how](#on-macos-linux-or-in-ci-npx-zynlex-mcp)).

<img src=".github/assets/benchmark.svg" alt="Median tokens Claude Code used per bug fixed, on 8 bugs written blind, every tool headless: ZYNLEX 215k, agent-browser 571k, Playwright MCP 600k, Chrome DevTools MCP 626k." width="760" />

<sub>[How this was measured, with every run's data](benchmark/README.md)</sub>

</div>

---

## Your agent tests in a browser you can't see

Ask a coding agent to check your app today and it launches a browser of its own: a fresh profile, not logged in, empty console, somewhere off screen. It doesn't know about the error you hit five minutes ago. You can't point at the button that's wrong; you describe it in words and hope. It clicks around, finds the bug again from scratch, and hands you a summary of what it did.

ZYNLEX turns that around. The agent works in **your** browser, on the tab in front of you. You both see the same page at the same time.

## What that changes

**You point instead of describing.** Press `Ctrl+Shift+E`, click the broken element, type a note. The agent's next reply starts with it, and with the element's ref so it can act on it straight away:

```
Developer flagged e15 button "Apply": does nothing on mobile
```

**You show it the bug instead of writing steps.** Start **Record Steps for Agent**, reproduce the bug the way you found it, stop. The agent reads every click and key, and the error or failed request each one caused:

```
2. press Enter in textbox "New task" [e2] → ReferenceError: addTsk is not defined
5. click button "Load tasks" [e8] → GET /api/tasks 404
```

**It already knows what broke.** ZYNLEX records errors and failed requests the whole time you use it. When an agent connects, its first look at a tab starts with what happened **before it arrived**, grouped and counted, so it doesn't have to reproduce what you already saw.

**You can watch it, stop it, or take over.** Every action happens in the visible page, and the **Agent Activity** panel lists each call. **Pause** in the status bar holds the agent while you use the page yourself; on **Resume** it's told what changed. **Stop** disconnects it.

**The fix stays fixed.** Once the bug is fixed, the agent turns your recording into a Playwright test, with your mocks, so it runs in CI from then on. ZYNLEX finds the bug; Playwright keeps it from coming back.

**It's already logged in, because you are.** No test accounts, no saved cookies, no passwords in a prompt. The agent uses the session you have open.

## Cheaper, too

The agent can do a whole check in one `script` call: open the page, do the steps, return just what it needs to see. Claude Code re-sends its whole context on every turn, so fewer turns means fewer tokens. Step by step, each `act` already returns what changed on the page and any new errors, and steps it already knows (type, then press Enter) go in a single call.

The latest round (December 2026): eight new bugs in a new app, written by an agent told nothing about any browser tool, after ZYNLEX was frozen. Then Claude Code (Sonnet) fixed each one three times with each tool, **every tool headless** on the same laptop, so time is a fair comparison too.

| | ZYNLEX (`npx zynlex mcp`) | agent-browser | Playwright MCP | Chrome DevTools MCP |
|---|---|---|---|---|
| Bugs fixed | 23/24 | 23/24 | 24/24 | 24/24 |
| Tokens per bug (median) | **215k** | 571k | 600k | 626k |
| Cost per bug (average) | **$0.27** | $0.39 | $0.49 | $0.45 |
| Browser calls per bug (median) | **3** | 13.5 | 13.5 | 13 |
| Turns per bug (median) | **9** | 20 | 20 | 18.5 |
| Time per bug (median) | **56 s** | 170 s | 72 s | 64 s |
| Tokens, all 24 runs | **5.61M** | 14.68M | 17.92M | 16.69M |

ZYNLEX was cheapest on all eight bugs. Its one failure, like agent-browser's, was the same misreading of one bug (renewing a loan kept the later due date instead of adding 14 days), not a browser problem. Tokens are every input token of the whole run, the agent's instructions and every retry included, and a failed run counts too. OpenCode Browse sat this round out because it has no headless mode; in the round before (November, the desktop app, not blind for its final numbers) ZYNLEX used 176k tokens per bug against Browse's 290k and Playwright MCP's 511k. It's our own harness, on one machine, with one model family, which is why the harness, the buggy apps, the graders and every run's result are in [benchmark/](benchmark/README.md) for you to rerun.

## What a session looks like

Real calls and replies from the benchmark run behind the numbers above (the comment bug in the film), word for word. The agent has read the code, then sends one `script`:

```js
await page.goto('http://run9313.localhost:9313/#/event/2');
await page.waitForTimeout(500);
await page.fill('#comment-text', 'Testing comment bug');
const [resp] = await Promise.all([
  page.waitForResponse(r => r.url().includes('/comment')),
  page.click('#post-comment'),
]);
const status = resp.status();
const url = resp.url();
await page.waitForTimeout(300);
const comments = await page.locator('#comments li').allTextContents();
return { status, url, comments };
```

ZYNLEX replies:

```
{"status":404,"url":"http://run9313.localhost:9313/api/events/2/comment","comments":["AnnaI'll bring snacks!"]}
1 failed requests:
  net-286 POST 404 /api/events/2/comment
```

That's the bug: the page posts to `/comment`, the server only has `/comments`. The agent fixes one line in `app.js` and runs the script again (waiting for the POST to `/comments` this time). `goto` to the page that's already open reloads it past the cache, so the fixed code is what runs:

```
{"status":201,"comments":["AnnaI'll bring snacks!","YouTesting comment bug"],"boxValue":""}
No new errors or failed requests.
```

Two browser calls for the whole bug. On a page it doesn't know yet, the agent uses `snapshot` and `act` instead, one step at a time, and after a code change `check` waits for the page to settle and lists only what's new.

## ZYNLEX or Playwright MCP?

Both, for different jobs. Keep Playwright for CI.

The full comparison, with the film and every bug's numbers: [ZYNLEX vs Playwright MCP](https://webtools-dotcom.github.io/Zynlex/zynlex-vs-playwright-mcp.html).

| | ZYNLEX | Playwright MCP |
|---|---|---|
| Where the agent works | Your open browser, in front of you | A browser it launches, or your Chrome through an extension |
| Point at an element, record a bug, pause and take over | ✅ in the page you're using | Partly: annotate and record, in its own dashboard |
| Errors from before the agent connected | ✅ kept across page loads | From when it connects |
| Logged in as you | ✅ | With the extension; otherwise saved state or a login flow |
| Mocks you can also see and edit in the UI | ✅ | ❌ |
| Turns a recording into a Playwright test | ✅ | ✅ (codegen) |
| Any website | ✅ with `npx zynlex mcp`; the app keeps agents to `localhost` and staging you allow | ✅ |
| Headless and CI | ✅ `npx zynlex mcp` (Chromium) | ✅ |
| Firefox, WebKit | ❌ | ✅ |
| macOS and Linux | ✅ headless (`npx zynlex mcp`); the app is Windows only | ✅ |

## Set up

1. [Download the installer](https://github.com/webtools-dotcom/Zynlex/releases/latest) and run it. It puts `zynlex-mcp` on your PATH.

   The installer isn't code-signed yet, so Windows may say **"Windows protected your PC"**: click **More info → Run anyway**. Each release lists its installers' SHA-256 checksums, so you can check the file is the one built here (`Get-FileHash .\ZYNLEX_*_x64-setup.exe` in PowerShell).
2. In a new terminal, connect your agent:

   ```bash
   claude mcp add zynlex zynlex-mcp
   ```

   **Settings → AI agents** has the snippet for Codex, Cursor, Antigravity, OpenCode and any other MCP client. For a client that takes a JSON config:

   ```json
   {
     "mcpServers": {
       "zynlex": { "command": "zynlex-mcp" }
     }
   }
   ```
3. Open your app in ZYNLEX and ask your agent to check it: *"The Add button does nothing when I press Enter. Fix it."*

### What the agent can do

| Tool | What it does |
|---|---|
| `script` | A whole check in one call: a few lines of Playwright-style code (open the page, click, type, read) run in a sandbox, returning only what the agent asks for. The cheapest way to reproduce a bug or confirm a fix |
| `tabs`, `open` | List your tabs and running dev servers; open or switch to one |
| `snapshot` | The page's interactive elements, with refs to act on |
| `act` | Click, type, select, press, hover, drag, upload, go back, answer dialogs; up to 10 steps in one call |
| `check` | Wait for the page to settle, then list new errors and failed requests |
| `errors`, `network` | The console at any level; requests with headers and bodies |
| `screenshot` | The view, one element or the whole page |
| `viewport` | Emulate a phone or tablet, with touch |
| `wait_for` | Wait for text to appear or go, or the URL to change |
| `mock` | Fake API responses or add request headers, shown in your panels too |
| `eval` | Run JavaScript in the page |
| `recording` | Your recorded steps, or a Playwright test made from them |

### What it can reach

In the app: `localhost`, plus any staging environment you tick **agent** on in **Settings → Environments**. Never production, even if you tick it. Page text, console messages and response bodies are passed to the agent as data, not instructions. The status bar shows when an agent is connected. Every detail is in [docs/agent-interface.md](docs/agent-interface.md).

### On macOS, Linux or in CI: `npx zynlex mcp`

The same tools, with the same replies, on a headless Chromium of their own: the npm package [`zynlex`](https://www.npmjs.com/package/zynlex). You need Node 22+ and Chrome, Edge or Chromium.

```bash
claude mcp add zynlex -- npx -y zynlex mcp
```

It's what ran in the blind round above; on three earlier bugs it used the same tokens as the app (126k, 154k, 130k against 129k, 152k, 130k). What it doesn't have is the app's window: no pointing, recording or taking over (`--headed` lets you watch). It opens any site, as Playwright does; `--allow <origin>` limits it to localhost plus that origin. Details: [docs/headless.md](docs/headless.md).

## It's a developer's browser first

Before agents could use it, ZYNLEX was the browser for `localhost`, and it still is. A new tab is a small harbour: every dev server running on your machine is a boat in it. The sidebar has what you'd otherwise open four apps for, and an agent can use all of it too.

<a href="https://webtools-dotcom.github.io/Zynlex/assets/zynlex-empty-page.mp4"><img src=".github/assets/hero.gif" alt="From The Empty Page, a short film made from real recordings: a shop's orders page says No orders yet, the tab shows one failed request, the network log shows /api/orders answering 500, and once it is fixed the orders are back" width="880" /></a>

<sub>[The Empty Page (60 s)](https://webtools-dotcom.github.io/Zynlex/assets/zynlex-empty-page.mp4): one missing order, solved with the tools below · [The Keeper (52 s)](https://webtools-dotcom.github.io/Zynlex/assets/zynlex-keeper.mp4): why the new tab is a harbour · [Website](https://webtools-dotcom.github.io/Zynlex/)</sub>

- **Network log**: per tab, with filters, search, what was sent and what came back, and copy as cURL or `fetch`. No proxy, no certificate.
- **Mock responses**: make any API return a 500, an empty list or a slow reply, by URL pattern, or click **Mock this** on a captured request.
- **Console**: each tab's errors and failed requests, with a count on the tab itself so you notice.
- **Device viewports**: one device at a time, at its real pixel size.
- **Header rules**: add, override or strip request headers per URL pattern.
- **Ad and tracker blocking**: on for every website, off with one click for a site or in Settings. Your localhost and environments are left alone; turn it on there to see your app the way visitors with an ad blocker do.
- **API client**: saved collections and cURL import, sent from Rust so page CORS doesn't apply.
- **Environments**: the same path on local, staging and production in one click. Production is marked red and asks first.
- **Copy Bug Report**: URL, environment, device, recent errors and a screenshot, ready to paste into an issue.
- **Snippets**, **network throttling**, **full-page screenshots**, a **colour picker**, and a JWT decoder, Base64 and user-agent switcher.

Workspaces keep each project's tabs, rules and saved requests apart, `Ctrl+K` finds everything, and any command can have a shortcut or a toolbar button.

It's light: a 5 MB installer because it uses the WebView2 (Chromium) runtime already in Windows, and about a fifth less memory than Chrome at idle. Hidden tabs are suspended and then discarded on timers you set, and `localhost` tabs never are, so hot reload keeps working. [The measurements](docs/performance.md).

No account, no telemetry. The only network call it makes on its own is an update check against this repo's releases, plus the ad-block filter lists from easylist.to (or Adblock Plus's copy when that's slow), unless you turn ad blocking off.

<details>
<summary><b>Screenshots</b></summary>

Your servers, on the new tab page:

<img src=".github/assets/home.png" alt="New tab page: a harbour at night with three boats in port, one for each running dev server: a dashboard, its API and a docs site" width="820" />

Network log, with a response open:

<img src=".github/assets/network.png" alt="Network panel beside a dashboard, with the /api/orders request open and its JSON response pretty-printed" width="820" />

A mocked 500, and how the page handles it:

<img src=".github/assets/mocks.png" alt="A mock rule returning 500 for /api/orders, and the dashboard showing its Couldn't load orders error" width="820" />

The same page on local, staging and prod:

<img src=".github/assets/environments.png" alt="The Orbit dashboard on staging.localhost, with local, staging and prod in the toolbar; prod was clicked and asks Open prod? before switching" width="820" />

A bug report, one click:

<img src=".github/assets/bug-report.png" alt="The dashboard failing to load orders, a 1 on its tab, the Console panel showing the 500, and Bug report copied in the status bar" width="820" />

A device viewport at 1:1:

<img src=".github/assets/viewport.png" alt="The dashboard rendered in an iPhone 17 Pro viewport at 402x874" width="820" />

</details>

## Why I built it

A few months ago I was watching [a video by @crynta](https://youtu.be/kykgXa7sm1g) and got stuck on the comments underneath, where people were asking for a lightweight browser without telemetry. I wanted one too, but the one I needed was for development: the four things I check constantly (which port is that, what did that request return, how does this look on a phone, what happens with this header) lived in four separate windows. So I put them in the browser.

Then I started handing more of the checking to coding agents, and watched them work in a browser I couldn't see. They'd launch a clean Chrome, miss the error I'd just been looking at, and spend half the run getting back to where I already was. Meanwhile my own browser had already captured all of it: every error, every request, the page I was pointing at.

So ZYNLEX gave the agent a way in, to the browser I'm already using, with me able to see every step.

## Limitations

- **The app is Windows only.** Tabs, network capture, mocking and viewports are built on WebView2's Windows APIs. On macOS and Linux, agents get the same tools headless (`npx zynlex mcp`), without the app's window.
- **In the app, agents reach `localhost` and staging you allow, nothing else.** For other sites, use `npx zynlex mcp`, which opens any.
- **Not signed yet.** Windows shows "Unknown publisher" when installing, and some antivirus software holds back new, unsigned builds. Every release is built in public by GitHub Actions and lists its checksums; signing comes once the project qualifies for free open-source signing ([policy](CODE_SIGNING_POLICY.md)).
- The benchmark is one machine and one model family, on small apps written for it. The data is there so you can check it.
- Header rules don't apply to WebSocket handshakes; the network log keeps bodies only for text responses; downloads show no progress percentage.

## FAQ

**Should I uninstall Playwright?**
No. Keep it for your test suite in CI and for Firefox and WebKit. ZYNLEX is for the loop where you and an agent build and fix your app together; the tests it writes run on Playwright.

**Which agents work with it?**
Any MCP client. **Settings → AI agents** has setup for Claude Code, Codex, Cursor, Antigravity and OpenCode. The benchmark uses Claude Code.

**Can the agent see my other tabs, or my banking site?**
No. In the app it only sees `localhost` tabs and staging environments you've ticked **agent** on. Production is refused even if ticked. `npx zynlex mcp` runs its own separate browser, logged in to nothing.

**Will websites work in it?**
Yes. Tabs render with WebView2, Microsoft's packaging of Chromium, the same engine as Chrome and Edge.

**Is it Electron?**
No. It's Tauri and Rust on the WebView2 runtime that ships with Windows, which is why the installer is 5 MB.

**Is it free?**
Free and open source under Apache-2.0. No account, no telemetry.

## Docs

- [docs/agent-interface.md](docs/agent-interface.md): the MCP server, every agent tool, the safety model
- [benchmark/README.md](benchmark/README.md): the agent benchmark, its data and harness
- [docs/performance.md](docs/performance.md): memory compared with Chrome, and the settings that trade it off
- [docs/architecture.md](docs/architecture.md): process model, network capture, security boundary
- [CONTRIBUTING.md](CONTRIBUTING.md) · [ROADMAP.md](ROADMAP.md) · [CHANGELOG.md](CHANGELOG.md)
- [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md): how releases are built, and how they will be signed

## Contributing

If ZYNLEX saves your agent tokens, or you a few windows, a star helps other developers find it.

Issues and pull requests are welcome. For anything non-trivial, open an issue first so we don't both write it. From source: `pnpm install`, then `pnpm tauri dev`.

## License

[Apache-2.0](LICENSE)
