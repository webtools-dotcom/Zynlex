# zynlex

Browser tools for AI coding agents, headless, on Windows, Linux and macOS.
An MCP server: Claude Code, Codex, Cursor, OpenCode or any MCP client gets a
browser it can check its work in, locally or in CI.

```bash
claude mcp add zynlex -- npx -y zynlex mcp
```

Any other MCP client (stdio):

```json
{ "mcpServers": { "zynlex": { "command": "npx", "args": ["-y", "zynlex", "mcp"] } } }
```

Needs Node 22+ and Chrome, Edge or Chromium installed.

## Why

An agent's cost is mostly turns: each turn re-sends the whole conversation. With
ZYNLEX the agent does a whole check in one `script` call (open the page, do the
steps, return just what it needs), instead of one call per click:

```js
await page.goto('http://localhost:5173/#/event/2');
await page.fill('#comment-text', 'Testing');
const [resp] = await Promise.all([
  page.waitForResponse(r => r.url().includes('/comment')),
  page.click('#post-comment'),
]);
return { status: resp.status(), comments: await page.locator('#comments li').allTextContents() };
```

```
{"status":404,"comments":["Anna: I'll bring snacks!"]}
1 failed requests:
  net-9 POST 404 /api/events/2/comment
```

In a blind benchmark (Claude Code, 8 bugs written after ZYNLEX was frozen,
3 runs each, every tool headless) that took a median 215k tokens per bug,
against 600k with Playwright MCP, 626k with Chrome DevTools MCP and 571k with
agent-browser. The data and harness are in
the repo: [benchmark](https://github.com/webtools-dotcom/Zynlex/tree/main/benchmark).

## Tools

`script` (a whole check in one call), `snapshot` and `act` (refs, real input,
up to 10 steps per call), `check` (settle, then new errors and failed
requests), `errors`, `network` (with bodies and WebSockets), `mock` (fake API
responses or headers, no proxy), `viewport` (phones, with touch), `screenshot`,
`eval`, `wait_for`, `tabs`, `open`.

## Options

```
zynlex mcp [options]
  --headed              Show the browser window.
  --allow <origin>      Limit the agent to this origin plus localhost (repeatable).
                        Default: any site.
  --browser <path>      The browser to launch (default: found on this machine, or $ZYNLEX_BROWSER).
  --cdp <url>           Attach to a browser started with --remote-debugging-port.
  --out <dir>           Where screenshots and long output go.
```

The browser starts on the agent's first call with a throwaway profile, driven
over a private pipe (no debugging port). Page text reaches the agent marked as
data, never as instructions.

To test behind a login, sign in in a browser of your own and attach to it with
`--cdp`: [how to](https://github.com/webtools-dotcom/Zynlex/blob/main/docs/headless.md#use-a-browser-youre-already-logged-in-to).

## On Windows: the app

[ZYNLEX](https://github.com/webtools-dotcom/Zynlex) is also a developer browser
for Windows with the same tools built in: the agent works in the window you
have open, so you can watch it, point at what's broken and take over.

Apache-2.0
