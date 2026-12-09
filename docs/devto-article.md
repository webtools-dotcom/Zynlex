---
title: How we benchmarked browser tools for AI agents blind (and what we got wrong first)
published: false
tags: ai, testing, webdev, mcp
cover_image: https://webtools-dotcom.github.io/Zynlex/assets/receipt-poster.jpg
---

<!-- Draft for dev.to. Publish it yourself; paste as markdown. Every number below
is in benchmark/README.md and benchmark/results/blind-headless-2026-12.jsonl. -->

I build ZYNLEX, a browser tool for AI coding agents. Any benchmark I run of my own tool
against its competitors deserves suspicion, including from me. So this post is less
about the result and more about how we tried to make it hard to fool ourselves, where
we failed the first time, and what the numbers say once those holes were closed.

The short version: on 8 bugs written by an agent that knew nothing about any of the
tools, Claude Code used a median of **215k tokens per bug with ZYNLEX** and **571k to
626k with agent-browser, Playwright MCP and Chrome DevTools MCP**. ZYNLEX fixed 23 of
24 runs; Playwright MCP and DevTools MCP fixed all 24. The reason isn't what I expected.

## Why measure at all

Every browser tool for agents says it's "token-efficient". Almost none publish how they
measured it. A claim like that is easy to make true by accident: pick tasks your tool is
good at, tune the tool on them, run your tool in the nicest setup and the others in
whatever setup came first.

We did all three of those things in our first rounds. Here's the harness, then the
mistakes.

## The harness

One run is:

1. A fresh copy of a small web app with one planted bug starts on its own port.
2. Headless Claude Code (`claude -p`, model `sonnet`) gets the bug report, written the
   way a user would write it. For example: *"On My loans, if I click Return and then
   Cancel in the 'are you sure?' box, the book gets returned anyway."*
3. It gets file tools (Read, Edit, Write, Glob, Grep) and **exactly one** browser
   tool: an MCP server, or a CLI it may run through Bash and nothing else. No skills,
   no slash commands, no project settings beyond the MCP config.
4. When the agent stops, a grader checks the fix in a real headless browser with
   Playwright and prints PASS or FAIL. The grader isn't the agent's browser tool, and
   the agent never sees it.
5. The row records pass or fail, tokens, cost, wall time, tool calls and turns, all
   read from Claude Code's own transcript.

One rule mattered more than I expected: **infrastructure failures don't count.** If a
run hits a usage limit or a rate limit, the harness stops (`InfraStop`) instead of
recording a failure, and the run is redone. Otherwise a tool that happened to run
during a bad hour looks worse than it is.

"Tokens" means every input token of the whole run, every turn, cache reads included.
So the system prompt, each tool's instructions and tool list, and every retry are all
in it. A run that failed stays in the medians.

## What we got wrong first

**Round 1: our bugs, our tuning.** The first six bugs were written by me, and ZYNLEX was
developed against them. Of course it looked great. Those numbers are still in the repo,
labelled "tuned set", with a warning to expect ZYNLEX at its best.

**Round 2: held out, but not for long.** We wrote five new bugs after freezing the
tools. Then we changed ZYNLEX (dialog support, multi-step actions) because of what those
runs showed. After that, the set was no longer blind.

**Round 3: a fresh set, written by an agent.** Eight bugs written by an agent that was
told nothing about ZYNLEX or any browser tool. Better. But we still ran ZYNLEX as the
desktop app, in a window, against tools running headless. The tools ran one after
another rather than interleaved. And ZYNLEX's runs shared one browser, which is how a
phone-size viewport from one run leaked into the next.

The honest number from that round shows how much tuning is worth. ZYNLEX tuned on
those bugs: **176k** tokens per bug. ZYNLEX blind to them: **222k**. A 25% difference,
from tuning alone, on the same bugs. If a benchmark doesn't tell you whether the tool
saw the tasks first, this is the size of error you can't see.

## The blind round

So for the fourth round:

- An agent wrote 8 new bugs in a new app (a library loans app), each with its grader.
  The bugs were committed before any tool ran.
- ZYNLEX was the published npm package, unchanged since before the bugs existed.
- **Every tool ran headless**, on the same laptop, so time is comparable too.
- The tools ran in a random order per bug.
- 3 runs per bug per tool, 96 runs in all.

| Tool | Fixed | Tokens per bug (median) | Turns | Browser calls | Time per run |
|---|---|---|---|---|---|
| ZYNLEX headless 0.20.3 | 23/24 | 215k | 9 | 3 | 56 s |
| agent-browser 0.45.0 | 23/24 | 571k | 20 | 13.5 | 170 s |
| Playwright MCP 0.0.86 | 24/24 | 600k | 20 | 13.5 | 72 s |
| Chrome DevTools MCP 1.15.0 | 24/24 | 626k | 18.5 | 13 | 64 s |

ZYNLEX was cheapest on all eight bugs. It was not fastest on every bug, but it was over
all 24 runs.

Total cost of all 24 runs: $6.47 for ZYNLEX, $9.46 for agent-browser, $10.90 for
DevTools MCP and $11.69 for Playwright MCP.

The two failures were the same mistake, and not a browser problem. In one ZYNLEX run
and one agent-browser run, the agent read "renewing moved the due date earlier" and made
renewing keep the later of two dates instead of adding 14 days. The grader failed both.
They stay in the table.

## Why turns, not page size

I expected the difference to come from smaller page snapshots. It mostly doesn't.

Claude Code re-sends the whole conversation on every turn. So the cost of a run isn't
the sum of the browser replies. It's roughly the size of the context multiplied by the
number of turns. A tool that needs one call per click makes the agent pay for the whole
context again for every click.

Here are two real runs on the same bug, the confirm dialog one above.

**Playwright MCP** (`playwright-returnconfirm-0`): 32 turns, 27 browser calls, 172 s,
1,125k tokens. Reproducing the bug took 5 calls: navigate, snapshot, click, handle the
dialog, look again. Checking the fix took 6. Finding out which `app.js` the page had
actually loaded took 7. Checking both Cancel and OK took 9. Its first turn cost 15k
tokens; its last cost 46k, because every turn carries all the turns before it.

**ZYNLEX** (`zheadless-returnconfirm-1`): 9 turns, 4 browser calls, 48 s, 199k tokens.
Reproducing the bug was one script: open the page, register a dialog handler that clicks
Cancel, click Return, read the list. (It took two, because the first selector matched
four buttons.) After the fix, the same script ran again with Cancel and then OK.

Same bug, same model, both fixed. The Playwright MCP run used 5.6 times the tokens and
3.1 times the cost. We made a short film of these two runs, replayed from the
transcripts, if you'd rather watch than read:
https://webtools-dotcom.github.io/Zynlex/

That is the whole idea behind ZYNLEX's main tool. It takes a short Playwright-style
script and returns only what the script returns. This is close to what the agent wrote
in that run (shortened, port simplified):

```js
await page.goto('http://localhost:6609/#/loans');
page.on('dialog', d => d.dismiss());
const before = await page.locator('.loan-list li').count();
await page.locator('.loan-actions button[data-action=return]').first().click();
return { before, after: await page.locator('.loan-list li').count() };
```

One call to reproduce, the same call again to check the fix. Agents already know
Playwright's API, so they write these scripts well without being taught.

## When to use each tool

Cheaper isn't the only axis. From what I saw in these runs:

- **Testing your own app** (localhost, staging, CI): a script-based tool. Fewer turns
  means a cheaper, faster loop. That's what ZYNLEX is for.
- **Firefox or WebKit:** Playwright MCP. It's the only one of the four that does all
  three engines.
- **Performance traces, or driving your real signed-in Chrome:** Chrome DevTools MCP.
- **An agent with a shell but no MCP support:** agent-browser.

Also worth knowing: agent-browser's runs were slowest, partly because agents ran its
`--help` 25 times and its `skills` command 15 times across 24 runs, learning the CLI
each time. A tool the model already knows has an advantage that's easy to miss.

## Rerun it, or add your tool

Everything is in the repo: the harness, the five apps, the graders, and every result
row, including the runs that didn't go my way.

https://github.com/webtools-dotcom/Zynlex/tree/main/benchmark

If you build a browser tool and want it in the next round, open an issue. The next
round's bugs will again be written before any tool sees them.

To try ZYNLEX:

```
claude mcp add zynlex -- npx -y zynlex mcp
```

It runs headless on macOS, Linux, Windows and in CI, and opens any site, like
Playwright MCP. On Windows there's also a desktop browser where the agent works in the
tab you have open, so you can watch it, point at an element to show it what's wrong, or
take over.

Full results: https://webtools-dotcom.github.io/Zynlex/benchmark.html
