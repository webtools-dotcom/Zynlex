# Threads to reply in

Launch plan workstream F. These are threads where ZYNLEX answers what someone is
already asking, plus ready-made replies for the questions that keep coming up.
Edit each reply into your own words before posting. Always say you made it.
Answer the person's question first; mention ZYNLEX second.

Links:
- Benchmark: https://webtools-dotcom.github.io/Zynlex/benchmark.html
- Data and harness: https://github.com/webtools-dotcom/Zynlex/tree/main/benchmark
- CI page: https://webtools-dotcom.github.io/Zynlex/zynlex-in-ci.html
- Repo: https://github.com/webtools-dotcom/Zynlex

---

## Live threads (checked 2026-12-09)

### 1. r/mcp: "Best MCPs to drive your browsers with" (Dec 7, 14 comments)

https://reddit.com/r/mcp/comments/1yf2nwx/best_mcps_to_drive_your_browsers_with/

Mark Longden (u/physkx) is building a public benchmark of agent browsers:
https://marklongden.com/benchmarks/agent-browsers. It has a "Local Drivers &
MCPs" tier list and a "Context & Token Usage" tier list. He is still adding
tools and answers every comment. ZYNLEX isn't in it.

In the thread he said agents writing Playwright scripts on the fly were the
fastest driver. That is ZYNLEX's main tool, so it's a natural fit.

This is the best reply on the list: getting into his tier lists puts ZYNLEX in
front of everyone who reads that page, for months.

**Reply** (top-level, or under his comment about the Playwright timings):

> Interesting that scripts written on the fly came out fastest. That matches what
> I measured from the token side. Disclosure: I build ZYNLEX, a browser MCP built
> around that idea. Its main tool takes a short Playwright-style script (open,
> do the steps, return what you need to see), so a check is one call instead of
> one call per click.
>
> I ran a blind round with Claude Code (Sonnet): 8 bugs written by an agent that
> knew nothing about any of the tools, 3 runs each, every tool headless, in a
> random order. Median input tokens per bug: ZYNLEX 215k, agent-browser 571k,
> Playwright MCP 600k, Chrome DevTools MCP 626k. Most of the difference is
> turns (9 vs about 20), since Claude Code re-sends its context every turn.
> Harness and every row: https://github.com/webtools-dotcom/Zynlex/tree/main/benchmark
>
> If you're taking suggestions for the Local Drivers or Context & Token tiers,
> it's `npx zynlex mcp` (headless Chromium on any OS, or `--cdp` to attach to a
> running browser). Happy to answer anything about setup.

Why this works: it agrees with his finding, brings data he can check, and
offers a tool for his list. It doesn't argue with his rankings.

### Checked and skipped

- **r/ClaudeCode, "I live in Safari, so I had Claude Code build itself a way
  in"** (Dec 8). The poster wants Safari, and ZYNLEX is Chromium only.
- **r/ClaudeCode, Playwright MCP + SKILL.md for WCAG checks** (Dec 9). It's
  someone's own launch post; a competitor plug in their thread reads badly.
- **r/mcp, Openbrowser "268x faster"** (Dec 6). A rival's launch post; same
  reason.
- **GitHub issues on playwright-mcp about snapshot size** (#889, #945, #1131,
  #1216, #1233, #1329). Most are closed, and promoting another tool in
  Microsoft's issue tracker would look like spam.
- **anthropics/claude-code issues.** They are bug reports to Anthropic, not
  questions about which tool to use.
- **X/Twitter.** I can't search X from here without your login. The searches
  below are for you to run.

---

## Replies for the questions that keep coming up

Use these when you see the question, in a thread or under a launch post.

### "Playwright MCP eats my context" / "the snapshots are huge"

> The snapshots are part of it, but in my measurements the bigger cost was the
> number of turns. Claude Code re-sends the whole conversation every turn, so
> twenty one-click calls means paying for the context twenty times.
>
> Two things help: have the agent write one Playwright script for the whole
> check instead of clicking step by step, and have the script return only what
> it needs to see (a text, a status code), not the page.
>
> Disclosure, I build ZYNLEX, which is built around exactly that: one `script`
> call per check. On 8 blind bugs it used 215k tokens per bug against Playwright
> MCP's 600k. `claude mcp add zynlex -- npx -y zynlex mcp`. Numbers:
> https://webtools-dotcom.github.io/Zynlex/benchmark.html

### "Which browser MCP should I use with Claude Code?"

> Depends on the job:
> - Testing your own app (localhost, staging): something script-based. Fewer
>   turns, so cheaper. (I build ZYNLEX for this, so I'm biased.)
> - Firefox or Safari's engine: Playwright MCP, the only one that does all three.
> - Performance traces, or your real signed-in Chrome: Chrome DevTools MCP.
> - An agent with a shell but no MCP: agent-browser.
>
> I benchmarked the four on 8 blind bugs with Claude Code, all headless:
> https://webtools-dotcom.github.io/Zynlex/benchmark.html. All the data is
> public if you want to check my numbers.

### "Claude says it's fixed, but the UI is still broken"

> It's reading the code, not looking at the page. Give it a browser and tell it
> to reproduce the bug before changing anything, then run the same check after
> the fix. Put that in CLAUDE.md so it does it every time.
>
> Any browser MCP works for this. I use ZYNLEX (I made it): the agent writes the
> check as one short script, so running it again after the fix is one call.
> `claude mcp add zynlex -- npx -y zynlex mcp`

### "Can an agent test the UI in CI?"

> Yes. On GitHub Actions: claude-code-action with a browser MCP, and the agent
> comments on the PR with what broke and the failing request as evidence. It
> runs on a Claude Pro/Max token (`claude setup-token`), so no API bill.
>
> I wrote up a tested workflow here (disclosure, it uses my tool, ZYNLEX, but
> the setup is the same with any MCP):
> https://webtools-dotcom.github.io/Zynlex/zynlex-in-ci.html

### "Playwright MCP or Chrome DevTools MCP?"

> Playwright MCP to drive the page (and the only one with Firefox and WebKit),
> DevTools MCP to debug it (performance traces, your real Chrome). In my
> benchmark they cost about the same per bug, 600k and 626k tokens, because
> both take one call per action.
>
> If cost is what bothers you, the change that matters is fewer turns: one
> script per check. That's what I built ZYNLEX for (disclosure). Data:
> https://webtools-dotcom.github.io/Zynlex/benchmark.html

---

## Where to look each week (about 15 minutes)

You're logged in, so Reddit's own search works for you. Sort by **New**, time
**Past week**:

- `"playwright mcp"`, `"browser mcp"`, `"chrome devtools mcp"`, `agent-browser`
- `claude code browser test`, `claude code can't see`, `claude ui broken`
- In r/ClaudeCode, r/ClaudeAI, r/mcp, r/cursor, r/vibecoding, r/webdev

On X, search `playwright mcp tokens`, `browser mcp claude`, `claude code
frontend testing`, Latest tab.

Reply only where someone asks a question ZYNLEX answers. At most two or three a
day, never the same text twice; Reddit flags copied replies.
