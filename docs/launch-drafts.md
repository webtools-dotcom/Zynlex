# Launch week: drafts to post

Drafts for [launch-plan.md](launch-plan.md) workstream E. Edit them into your own
words before posting; read each subreddit's self-promotion rules first. Every
number here is in `benchmark/results/blind-headless-2026-12.jsonl`.

Links used below:
- Benchmark: https://webtools-dotcom.github.io/Zynlex/benchmark.html
- Data and harness: https://github.com/webtools-dotcom/Zynlex/tree/main/benchmark
- Repo: https://github.com/webtools-dotcom/Zynlex

---

## Day 1: r/mcp

**Title:** I benchmarked 4 browser MCPs with Claude Code on 8 blind bugs. Tokens per bug ranged from 215k to 626k.

I build ZYNLEX, a browser MCP, so take the framing with salt. That's why the
harness and all 96 result rows are public.

Setup: 8 bugs in a small web app, written by an agent that was told nothing about
any browser tool, after my tool was frozen. Claude Code (Sonnet) got the bug
report, file tools and exactly one browser tool, 3 runs per bug, every tool
headless on the same laptop, random order. A separate grader checks the fix.

| Tool | Tokens per bug (median) | Fixed | Turns | Time |
|---|---|---|---|---|
| ZYNLEX (`npx zynlex mcp`) | 215k | 23/24 | 9 | 56 s |
| agent-browser | 571k | 23/24 | 20 | 170 s |
| Playwright MCP | 600k | 24/24 | 20 | 72 s |
| Chrome DevTools MCP | 626k | 24/24 | 18.5 | 64 s |

What surprised me: the size of the browser replies barely matters. Turns do.
Claude Code re-sends the whole conversation every turn, so an agent that clicks
once per call pays for its context ~20 times. ZYNLEX's main tool takes a short
Playwright-style script (open, do the steps, return what you need to see), so a
repro is one call and checking the fix is the same call again.

Where the others are better: Playwright MCP does Firefox and WebKit (ZYNLEX is
Chromium only); Chrome DevTools MCP has performance traces; agent-browser works
for agents with a shell but no MCP. Like Playwright MCP, ZYNLEX opens any site;
`--allow <origin>` keeps it to localhost plus that origin.

Per-bug table and method: <benchmark link>. Data: <data link>.

---

## Day 1: X

**Post 1** (attach the receipt film, `site/assets/zynlex-receipt.mp4`, as a video, not a link):

Same 8 bugs. Claude Code. 4 browser MCPs, all headless, blind.

Tokens per bug:
ZYNLEX 215k
agent-browser 571k
Playwright MCP 600k
Chrome DevTools MCP 626k

The difference is turns, not page size. 🧵

**Reply:**

Claude Code re-sends its whole context every turn. One click per call = ~20
turns. One script per check = 9.

`npx zynlex mcp`, any OS, CI included.

Every run is public: <data link>

---

## Day 2: r/ClaudeAI or r/ClaudeCode (one of them)

**Title:** Cutting Claude Code's browser-testing cost: 9 turns per bug instead of 20

If you let Claude Code check its UI work in a browser, most of the tokens aren't
the page snapshots. They're the turns: every turn re-sends the conversation.

I measured it on 8 bugs (written blind), 3 runs each, Sonnet, with four browser
tools. Median per bug: 215k tokens and $0.26 with ZYNLEX, 600k and $0.41 with
Playwright MCP; 9 turns against 20.

The trick isn't the tool so much as the shape of the call: one script that opens
the page, does the steps and returns only what you need. After the fix, run the
same script again.

Setup:

```
claude mcp add zynlex -- npx -y zynlex mcp
```

Works headless on macOS, Linux, Windows and in CI. Disclosure: I made it.
Numbers and harness: <benchmark link>

---

## Day 3: LinkedIn

(Attach the receipt film, `site/assets/zynlex-receipt.mp4`.)

I spent the last month measuring something I built against the tools everyone
already uses.

ZYNLEX gives AI coding agents a browser to check their own work. The question
was simple: on the same bugs, with the same agent, how much does each browser
tool cost?

So I wrote a harness. Eight bugs written by an agent that knew nothing about any
of the tools. Claude Code fixed each one three times with each tool, all
headless, in a random order. A separate grader checked every fix.

Result: 215k tokens per bug with ZYNLEX, 571k–626k with agent-browser, Playwright
MCP and Chrome DevTools MCP. ZYNLEX fixed 23 of 24; two of the others fixed all 24.

The lesson I didn't expect: what costs an agent isn't the size of each browser
reply. It's the number of turns.

Everything is public, including the runs that didn't go my way: <data link>

---

## Day 4: dev.to

The full article is in [devto-article.md](devto-article.md). The outline it follows:

**Title:** How we benchmarked browser tools for AI agents blind (and what we got wrong first)

1. Why: "fewer tokens" claims with no data.
2. The harness: fresh fixture per run, one browser tool, a grader in a real browser, InfraStop (rate limits never count as a failure).
3. The first rounds and their flaws: bugs written by us, our tool tuned on them (176k vs 222k blind), one tool in a window and the others headless.
4. The blind round: bugs written by an agent told nothing, tool frozen first, all headless, random order.
5. Results, per bug, with the misses.
6. Why turns dominate cost, with one transcript side by side.
7. When to use each tool.
8. How to rerun it or add your tool.

---

## Saturday: r/webdev (Showoff Saturday)

**Title:** [Showoff Saturday] A dev browser that shares its tabs with your AI coding agent

ZYNLEX is a Windows browser for localhost work (network log, mocks without a
proxy, device sizes, an API client) where your coding agent works in the tab you
have open. You watch it, point at an element with Ctrl+Shift+E to tell it
what's wrong, or pause it and take over. On macOS/Linux/CI the agent tools run
headless with `npx zynlex mcp`.

In a blind benchmark with Claude Code it used 64% fewer tokens than Playwright
MCP. Free, Apache-2.0. <repo link>

---

## awesome-mcp-servers PR #18812: one ping

Hi! A small update since this was opened: ZYNLEX now runs headless on any OS
(`npx zynlex mcp`), and we published a blind benchmark (8 bugs, Claude Code,
every browser MCP headless) with all result rows public:
<benchmark link>. Happy to change the entry's wording or category if that helps.
