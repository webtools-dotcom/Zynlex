# Plan: Phase 6, the launch

**Status:** draft for the owner's OK (2026-12-06). Follows
[headless-plan.md](headless-plan.md) Phases 0–5 (engine, `npx zynlex mcp`, blind
headless benchmark: 215k tokens per bug against Playwright MCP's 600k).

## Where we start (2026-12-06)

| | |
|---|---|
| GitHub stars | 8 |
| GitHub views, last 14 days | 56 (14 unique) |
| npm downloads, last week | 351 (includes our own benchmark runs) |
| Listings | Glama, mcp.so, bestmcp.it; awesome-mcp-servers PR #18812 open since 2026-11-24; **not** in the official MCP Registry |

## Goal

- **30 days:** 100 stars; 300 npm downloads a week that aren't ours.
- **90 days:** 500 stars.
- Every week: one tracker row (stars, npm downloads, views, top referrers), so we
  see which step moved anything and stop doing what didn't.

## The message

One sentence, everywhere: **a blind benchmark: the same 8 bugs, Claude Code, every
browser tool headless; ZYNLEX used 64% fewer tokens than Playwright MCP.** Then
the two ways to use it: `npx zynlex mcp` on any OS and in CI, or the Windows app
where you watch, point and take over. Always with the data link and the honest
part (23/24 fixed, our harness, one model).

## Workstreams, in order

### A. Release 0.21.0 (first, 1 day)

The npm page still shows November's numbers, and main has the engine split.

- [x] Version bump in all four files (`package.json`, `headless/package.json`,
      `src-tauri/Cargo.toml`, `tauri.conf.json`), CHANGELOG.
- [x] Release build, owner publishes the draft → `npm.yml` publishes `zynlex@0.21.0`
      by itself (first automated publish: check it, fix if needed).
- [ ] Check the npm page shows the new README.

### B. The film: "The race", headless (2–3 days)

The race template (`D:\PROJECT-TESTINGS\zynlex-film-race`), new project folder.

- [ ] Pick the bug by the data: the middle run of three for ZYNLEX and for
      Playwright MCP on the bug with the clearest story. Candidates: `limit`
      (250k vs 1,196k) and `returnconfirm` (199k vs 1,125k, a dialog).
- [ ] Same rules as before: replayed from the real transcripts, labelled so; no
      music; typeset log lines, not a recreated app UI.
- [ ] Outputs: 1080p MP4 (site, posts), GIF for the README hero, poster frame.
- [ ] README hero and site film swapped to it; the November film stays on the
      comparison page as the desktop story.

### C. Listings (1 day; two steps need the owner's login)

- [x] **Official MCP Registry** (`registry.modelcontextprotocol.io`):
      `headless/server.json` and `mcpName`; `npm.yml` publishes to the registry
      after npm on every release (GitHub OIDC, no sign-in needed).
- [ ] Glama, mcp.so, bestmcp.it: the `npx zynlex mcp` line and the new numbers
      (Glama follows the README; mcp.so by its update issue).
- [ ] awesome-mcp-servers #18812: one polite ping with the new benchmark, once.

### D. Pages for search (2–3 days)

Each with real numbers from the blind round, the per-bug table, and the honest
"when to use the other one".

- [x] `benchmark.html`: the leaderboard, every tool and every round, linked from
      the header.
- [x] `zynlex-vs-chrome-devtools-mcp.html`, `zynlex-vs-agent-browser.html`.
- [x] `best-browser-mcp-for-claude-code.html`: the roundup people search for.
- [x] `zynlex-in-ci.html`: the GitHub Action example, end to end (tested 2026-12-06 on a private test repo with a Claude plan token).
- [x] Sitemap, internal links. [ ] Search Console request for each (owner).

### E. Launch week (owner posts; drafts in [launch-drafts.md](launch-drafts.md))

| Day | Where | What |
|---|---|---|
| 1 | r/mcp | the film + the table, "blind, all headless" |
| 1 | X | the film, then a reply with the table and the data link |
| 2 | r/ClaudeAI, r/ClaudeCode | the Claude Code angle: fewer turns, cheaper runs, CI |
| 3 | LinkedIn | the story: measured blind, published every run |
| 4 | dev.to | a long write-up: how we benchmarked agent browsers blind (method, numbers, mistakes) |
| Sat | r/webdev (Showoff Saturday) | the dev browser + headless |
| later | Show HN | written by the owner by hand; I give facts and an outline only |

Rules: one post per subreddit, each subreddit's own self-promotion rules read
first; replies to every comment; no post linking another post.

### F. Narrow distribution (ongoing, from week 2)

- [ ] Find threads where people complain about Playwright MCP / agent browser token
      cost, invisible browsers, or Claude Code browser testing (Reddit, X, GitHub
      issues). A list with links, each with a drafted reply that answers their
      problem first and links the data second.
- [ ] Claude Code / Cursor / OpenCode communities: demos, not announcements.

## What needs the owner

- OK for this plan and its order.
- Publishing the 0.21.0 draft (A).
- Fix the npm Trusted Publisher entry (A): 0.21.0's automated publish failed with "OIDC token exchange error - package not found".
- Every post and reply (E, F): I draft, the owner edits and posts.

## Rules that still apply

- Real UI only in marketing; films replay real logs and say so. No music.
- Every number checkable in `benchmark/`; the 23/24 is said, not hidden.
- No AI attribution anywhere.
- Small changes straight to main; PR for big code changes.
