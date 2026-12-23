# ZYNLEX headless: the agent tools on any OS

`npx zynlex mcp` runs ZYNLEX's browser tools for AI coding agents on a headless
Chromium, on Windows, Linux or macOS, locally or in CI. It is the same engine
as the Windows app (`src/agent/`): the same tools, the same replies, the same
token savings. What it doesn't have is the app's window: you can't watch,
point, record or take over (use `--headed` to at least watch).

| | ZYNLEX app (Windows) | `npx zynlex mcp` |
|---|---|---|
| Where the agent works | the tabs you have open | a browser of its own, headless by default |
| OS | Windows 10/11 | Windows, Linux, macOS |
| CI | no | yes |
| `script`, `snapshot`, `act`, `check`, `errors`, `network`, `mock`, `viewport`, `screenshot`, `eval`, `wait_for`, `tabs`, `open` | ✅ | ✅ |
| Flag an element, record steps, pause and take over | ✅ | ❌ |
| What it can reach | localhost + staging you tick | any site (or localhost + origins you pass with `--allow`) |

## Set up

You need Node 22+ and Chrome, Edge or Chromium installed.

Claude Code:

```bash
claude mcp add zynlex -- npx -y zynlex mcp
```

Any other MCP client (stdio):

```json
{
  "mcpServers": {
    "zynlex": { "command": "npx", "args": ["-y", "zynlex", "mcp"] }
  }
}
```

## In CI

[examples/agent-pr-check.yml](../examples/agent-pr-check.yml) is a GitHub Actions
workflow where Claude Code (through `anthropics/claude-code-action`) starts your
app, checks the screens a pull request changed, including a phone-size view, and
comments what it found. Copy it to `.github/workflows/`, add one secret, and change the marked lines.
With a Claude Pro or Max plan there is no API bill: run `claude setup-token`
once and save what it prints as `CLAUDE_CODE_OAUTH_TOKEN`
(`gh secret set CLAUDE_CODE_OAUTH_TOKEN`). An `ANTHROPIC_API_KEY` works too. GitHub's ubuntu runners
come with Chrome.

## Options

```
zynlex mcp [options]
  --headed              Show the browser window.
  --allow <origin>      Limit the agent to this origin plus localhost (repeatable),
                        e.g. https://staging.example.com. Default: any site.
  --browser <path>      The browser to launch (default: found on this machine, or $ZYNLEX_BROWSER).
  --cdp <url>           Attach to a browser started with --remote-debugging-port instead.
  --out <dir>           Where screenshots and long output go (default: a temp folder).
```

The browser starts on the agent's first call, with a throwaway profile, and is
driven over `--remote-debugging-pipe`: no debugging port is opened, so no
other process on the machine can drive it. It closes when the agent does.

## Use a browser you're already logged in to

Each run starts logged out. To give the agent a login, sign in yourself in a
browser of your own, then attach to it with `--cdp`.

1. Start Chrome with a debugging port and a profile folder just for this. Chrome
   ignores the port on your everyday profile. On Windows, in PowerShell:

   ```powershell
   & "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir="$env:TEMP\zynlex-profile"
   ```

2. Log in to your app in that window.
3. Point ZYNLEX at it:

   ```bash
   npx -y zynlex mcp --cdp http://127.0.0.1:9222
   ```

`--cdp` also takes the browser's `ws://` or `wss://` address (the
`webSocketDebuggerUrl` at `http://127.0.0.1:9222/json/version`).

- The agent works in tabs it opens itself, with the profile's cookies and
  storage. It isn't shown the tabs you already had open.
- When the agent disconnects, the browser and the agent's tabs stay open.
- While the port is open, any program on your machine can control that browser.
  Use a test account, and close the browser when you're done.
- If the browser runs on another machine, `localhost` means that machine.

## How it works

```
agent ─stdio MCP─▶ zynlex mcp (Node) ─▶ engine (src/agent) ─▶ CdpHost ─CDP pipe─▶ headless Chromium
                         │
                         └─ script tool: QuickJS in a worker, the same runtime as the app
```

- `headless/src/cdpHost.ts` gives the engine its tabs (page targets) and keeps
  the network, console, WebSocket and dialog logs from CDP events, the same way
  the app keeps them.
- Mocks and header rules go through CDP's `Fetch` domain: no proxy, no
  certificate.
- The `script` tool runs `src/agent/script-runtime.js` in QuickJS: no files, no
  network, 64 MB and 90 s, like the app's.

## Measured

Claude Code (Sonnet), benchmark tasks `comments`, `cancel` and `mobile`
(2026-12-02), all fixed:

| | tokens | browser calls |
|---|---|---|
| `npx zynlex mcp` | 126k / 154k / 130k | 2 / 3 / 2 |
| ZYNLEX app | 129k / 152k / 130k | 3 / 3 / 2 |

The blind headless round against the other agent browsers (December 2026,
8 bugs written after this package was frozen, 3 runs each, every tool headless):
median 215k tokens per bug against agent-browser 571k, Playwright MCP 600k and
Chrome DevTools MCP 626k, cheapest on all 8 bugs, 56 s per bug against 64–170 s.
Details and every run: [benchmark/README.md](../benchmark/README.md).
