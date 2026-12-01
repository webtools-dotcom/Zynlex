# Size and memory

How ZYNLEX's memory use compares with Chrome, where it goes, and the settings that trade it off.

## Compared with Chrome

Release builds on one Windows 11 machine, WebView2 158 and Chrome of the same week (2026-12-02). Clean profiles, identical pages, same 1280×800 window, 30 seconds after the pages load, median of 3 runs (2 where a run's pages didn't finish loading). Memory is summed over the app and every browser process it starts:

| | ZYNLEX 0.20.3 | Chrome | |
|---|---|---|---|
| Idle, one blank tab | **273 MB** | 336 MB | **19% less** |
| Three tabs (GitHub, YouTube, localhost) | 706 MB | 676 MB | about the same |

That's committed (private) memory, the RAM a process has actually claimed. Working set, what's resident right now, shows the same picture: 493 vs 682 MB idle, 987 vs 1125 MB with three tabs. Hidden tabs are where ZYNLEX pulls ahead: they're suspended and discarded on timers (below), and the process-model settings save up to 40% with many tabs.

Up to 0.20.2, ZYNLEX ran Chromium's graphics inside the browser process (`--in-process-gpu`), which measured 152 MB idle and 546 MB with three tabs (0.14). On WebView2 158 that switch leaves pages black at random (about half the time in our runs), so 0.20.3 removed it. It no longer saved much anyway: on 158, with and without it, measured 261 vs 267 MB idle and 667 vs 674 MB with three tabs (median of 3). The rise since 0.14 comes with the newer WebView2 runtime, not the switch.

## Where the memory goes, and what ZYNLEX does about it

Your tabs run on WebView2, which is Chromium, the same engine Chrome uses, so a heavy page costs about the same in both. The ZYNLEX app itself is about 10 MB. Everything else is WebView2's processes: one that coordinates, one per site, and helpers for networking and storage. ZYNLEX saves memory in three ways:

1. **It runs less.** No sync, no Safe Browsing, no prerendering, no extension host, no update service.
2. **Hidden tabs are suspended** after 5 minutes. A suspended tab's scripts stop, and Windows pages its memory out of RAM. With 10 tabs open, resident memory drops by about 60%. Click the tab and it picks up where it was.
3. **Hidden tabs are discarded** after 10 minutes. The page is closed and reloads when you click it, with scroll position and form fields restored.

The app's own stores are small: the network log and console together hold about 1 MB even after 600 requests and 1,200 console lines. Response bodies captured for the Network panel stay in the app process (the newest 50 per tab) and reach the UI only when you open a request. A page that fires 600 requests of 64 KB with the panel capturing used to push the UI's process from 48 MB to 104 MB until the burst was collected; it now peaks at 53 MB (0.18, median of 3 runs, sampled 40 s after the burst).

Both timers follow the memory your machine actually has free ("Adapt to available memory", on by default). When Windows has less than 10% of RAM available, or less than 1 GB, hidden tabs are suspended after one minute and the longest-hidden one is discarded each minute until memory recovers. When more than 30% is free, and at least 4 GB, tabs are kept three times as long before they are discarded, so they don't reload for nothing. Ten tabs, with available memory held near 1.3 GB for four minutes (median of 3 runs, private / working set, MB):

| | Start | After 4 minutes |
|---|---|---|
| 0.18 | 1257 / 2044 | 1176 / 2007 |
| With adapting on | 1253 / 2028 | **799 / 804** (−36%) |

Before and after this work, on the same machine (ZYNLEX 0.13 → 0.14, private memory; 0.14 ran the GPU in the browser process, see above):

| | 0.13 | 0.14 | 0.14, hidden tabs suspended | 0.14 + low-memory process model |
|---|---|---|---|---|
| One blank tab | 267 MB | **152 MB** (−43%) | 170 MB | 167 MB |
| Three tabs | 758 MB | **546 MB** (−28%) | 496 MB (−35%) | 418 MB (−45%) |
| Ten tabs | 1577 MB | **1341 MB** (−15%) | 1277 MB (−19%) | **776 MB** (−51%) |

The three process models on 0.18, same method, median of 3 runs, hidden tabs not yet suspended (private / working set, MB):

| | Default | One process per tab | Low-memory process model |
|---|---|---|---|
| One blank tab | 156 / 410 | 152 / 402 | 154 / 405 |
| Three tabs | 563 / 918 | 547 / 937 | 521 / 816 |
| Ten tabs | 1288 / 2161 | **1006 / 1567** (−22%) | **774 / 1025** (−40%) |

Ten tabs run as 22 page processes by default, because an embedded frame from another site gets a process of its own. "One process per tab" brings that to 10; the low-memory model to 2.

## Memory settings

All in **Settings → Memory**:

| Setting | Default | Trade-off |
|---|---|---|
| Suspend hidden tabs | After 5 min | A suspended tab stops updating (chat, dashboards, live logs) until you switch back. `localhost` tabs and tabs playing audio are never suspended. |
| Discard hidden tabs | After 10 min | The page reloads when you return to it. In-page state that isn't in a form field or the URL is lost. A tab that is playing audio is never discarded. |
| Adapt to available memory | On | When RAM is short, a hidden tab can be suspended after one minute and discarded soon after, earlier than the two timers above say. The tab you left last and `localhost` tabs are never discarded early, and a timer set to Never stays never. Turn it off to get the plain timers. |
| One process per tab | Off | Turns off site isolation: embedded frames from other sites run in their tab's process instead of their own. About 280 MB less with ten tabs open, nothing with one to three. Sites are less protected from each other (Spectre-class attacks), as with the low-memory model below, but each tab keeps its own process, so a heavy tab doesn't slow the rest and a suspended tab still leaves RAM. Fine for local development; leave it off for banking and similar. |
| Low-memory process model | Off | Turns off site isolation and shares two processes across all tabs: up to half the memory with many tabs open. Sites are less protected from each other (Spectre-class attacks), and one heavy tab can slow the rest. Fine for local development; leave it off for banking and similar. |

The last two take effect after a restart; the panel has a button for it.

The installer is about 4 MB because WebView2 already ships with Windows, so there's no bundled copy of Chromium to download. That's also why there's no macOS or Linux build yet.

If you need macOS, several viewports side by side, or accessibility audits, [Responsively](https://responsively.app) and [Polypane](https://polypane.app) do those and ZYNLEX doesn't.
