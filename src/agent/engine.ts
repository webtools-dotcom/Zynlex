/**
 * Answers AI-agent tool calls (see docs/agent-interface.md). Rust forwards each
 * call from zynlex-mcp as an `agent://request`; the reply goes back through
 * `agent_reply`. Everything is read from the stores the panels already use.
 *
 * Output is terse plain text: it lands in a model's context, so every line
 * costs tokens. Only localhost tabs, and environments the developer granted
 * (agentScope.ts), are visible to an agent. Every call that
 * acts on a page returns what the action caused, so the agent never needs a
 * second call to find out.
 */
import type { DevicePreset } from "@/agent/devices";
import {
  forgetReported,
  isFailedRow,
  isLostRequest,
  report,
  statusOf,
  tabProblems,
} from "@/agent/errorGroups";
import { FrameRefused, frameOf, frameRouter } from "@/agent/frames";
import type { Host, HostTab } from "@/agent/host";
import {
  clipRect,
  cutForInline,
  MAX_BODY,
  MAX_LINES,
  MAX_FRAMES as MAX_WS_FRAMES,
  uploadPaths,
} from "@/agent/output";
import {
  forgetAgentTab,
  isAgentOpened,
  markAgentOpened,
  popupMark,
  takePopups,
} from "@/agent/popups";
import { findError, findExpression, HINT, parseSelector } from "@/agent/query";
import {
  type AXNode,
  diffSnapshot,
  type FrameTrees,
  formatSnapshot,
  isIframe,
  markClickable,
  mergeFrames,
  refNamed,
  refNames,
} from "@/agent/snapshot";
import type {
  ConsoleEntry,
  DownloadItem,
  NetworkLogEntry,
  PortOwner,
  SocketLog,
} from "@/agent/types";
import { isLoopbackUrl } from "@/lib/url";

type Tab = HostTab;

/** A tab the engine just opened: the host has it at once. */
function openedTab(id: string): Tab {
  const t = host.tab(id);
  if (!t) throw new Error("The tab didn't open.");
  return t;
}

/** Where the engine's tabs, logs and pages come from (src/agent/host.ts). */
let host: Host;
/** Sets where the tools run: the desktop app, or headless Chromium. Call once, before any tool. */
export function setHost(h: Host): void {
  host = h;
}

/** Every CDP call goes through `cdp`, which finds the frame it's about (src/agent/frames.ts). */
const {
  cdp,
  across,
  ownerRef,
  origin: frameOrigin,
  enter: enterFrame,
} = frameRouter(() => host);

type Args = Record<string, unknown>;

/** Short enough to type, long enough to stay unique across open tabs. */
const shortId = (t: Tab) => t.id.slice(0, 8);

/** Most rows a `network` list returns. */
const MAX_ROWS = 50;
/** Static assets: noise when debugging an app, so `network` hides them by default. */
const ASSET_TYPES = new Set(["script", "stylesheet", "image", "font", "media", "manifest"]);

function scopedTabs(): Tab[] {
  return host.tabs().filter((t) => host.canUse(t.url, t.workspaceId));
}

/** The tab an id prefix names, else the active tab, else the most recently used one in scope. */
export function resolveTab(arg: unknown): Tab {
  const tabs = scopedTabs();
  if (typeof arg === "string" && arg) {
    const hits = tabs.filter((t) => t.id.startsWith(arg));
    if (hits.length === 1) return hits[0];
    throw new Error(
      hits.length ? `Tab id "${arg}" is ambiguous.` : `No tab "${arg}" you can use. Call tabs.`,
    );
  }
  const active = tabs.find((t) => t.id === host.activeTabId());
  if (active) return active;
  const recent = tabs.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
  if (recent) return recent;
  throw new Error(
    `No tab you can use is open (${host.scope}). Open your app with open, or page.goto in a script (tabs lists running dev servers).`,
  );
}

/**
 * A tab as one agent sees it. Several agents can be connected at once, each
 * with its own pipe session (`client`); what each was last shown of a tab
 * (snapshot, check cursor, errors) is its own, so one agent's look never
 * hides a change or an error from another.
 */
type AgentTab = Tab & { client?: number };

/** The agent's id, carried on a call's args under a key that's never shown or logged. */
const CLIENT = Symbol("client");
const clientOf = (args: Args) => ((args as Record<symbol, unknown>)[CLIENT] as number) ?? 0;

/** `resolveTab`, as seen by the agent making the call. */
const tabOf = (args: Args): AgentTab => ({ ...resolveTab(args.tab), client: clientOf(args) });

/** Key for an agent's own view of a tab. */
const view = (t: AgentTab) => `${t.client ?? 0}:${t.id}`;

/** Drops every agent's view of a tab. */
function forgetViews(tabId: string): void {
  for (const m of [snapshots, cursors, shownNames]) {
    for (const k of m.keys()) if (k.endsWith(`:${tabId}`)) m.delete(k);
  }
}

function header(t: Tab): string {
  const vp = emulated.get(t.id);
  const as = vp ? ` (as ${vp.label}, ${vp.width}×${vp.height})` : "";
  return `${t.url} "${t.title}" [${shortId(t)}]${as}${t.isLoading ? " (loading)" : ""}`;
}

/**
 * Per tab, the device an agent is emulating, plus the user agent the tab had
 * before (navigator.userAgent, which includes a ZYNLEX user-agent setting),
 * so `reset` puts back exactly what was there.
 */
const emulated = new Map<string, DevicePreset & { originalUa: string }>();

/** A preset by name, forgiving about case and spacing ("iphone16" finds "iPhone 16"); exact matches win. */
export function findDevice(name: string): DevicePreset | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const want = norm(name);
  return (
    host.devices().find((d) => norm(d.label) === want) ??
    host.devices().find((d) => norm(d.label).startsWith(want))
  );
}

/** Continuation lines of a multi-line message (stack traces) indented under it. */
function consoleLine(e: ConsoleEntry): string {
  // A stack usually already carries its location.
  const where =
    !e.url || e.text.includes(e.url) ? "" : ` (${e.url}${e.line != null ? `:${e.line}` : ""})`;
  const times = e.count > 1 ? ` ×${e.count}` : "";
  return `  ${e.text.replace(/\n/g, "\n    ")}${where}${times}`;
}

/** A URL short enough for a list: trackers put kilobytes in a query. `id` shows it whole. */
const listUrl = (url: string) =>
  url.length > 160 ? `${url.slice(0, 140)}…(${url.length} chars)` : url;

const netLine = (n: NetworkLogEntry) =>
  `  ${n.id} ${n.method} ${n.statusCode} ${n.durationMs}ms ${n.resourceType} ${listUrl(n.url)}${n.mocked ? " (mocked)" : ""}`;

function section(title: string, lines: string[]): string[] {
  return lines.length ? [`${lines.length} ${title}:`, ...lines] : [];
}

/**
 * `text` as is when it fits `limit`; otherwise its head, and the whole of it
 * written to %TEMP%\zynlex-agent for the agent to read if it needs the rest.
 */
async function inlineOrFile(
  text: string,
  name: string,
  limit: { lines: number } | { chars: number },
  hint = "",
): Promise<string> {
  const cut = cutForInline(text, limit);
  if (!cut) return text;
  const where = await host.writeTemp(`${name}-${Date.now()}`, text).then(
    (path) => `all of it is in ${path}`,
    (err) => `couldn't write it to a file (${err instanceof Error ? err.message : String(err)})`,
  );
  return `${cut.head}\n… ${cut.more}; ${where}.${hint}`;
}

/** A snapshot for the agent: the first MAX_LINES lines, the rest in a file. */
const showPage = (tab: Tab, text: string) =>
  inlineOrFile(
    text,
    `snapshot-${shortId(tab)}`,
    { lines: MAX_LINES },
    " Or pass within=<ref of a landmark> to see one part.",
  );

/** How long ago, roughly: "40s", "12m", "3h", "2d". */
function age(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

/**
 * Who serves a port, so an agent can tell its own project's dev server from
 * a stale one: `node.exe in D:\work\shop (pid 4120, up 2h)`. Several when
 * IPv4 and IPv6 are held by different processes.
 */
export function ownerText(owners: PortOwner[], now: number): string {
  return owners
    .map((o) => {
      if (!o.name) return `pid ${o.pid} (another user's or elevated, can't read it)`;
      const up = o.startedMs == null ? "" : `, up ${age(now - o.startedMs)}`;
      return `${o.name}${o.cwd ? ` in ${o.cwd}` : ""} (pid ${o.pid}${up})`;
    })
    .join("; ");
}

/** The port a URL's server listens on; null for one not on this machine. */
function localPort(url: string): number | null {
  if (!isLoopbackUrl(url)) return null;
  try {
    const u = new URL(url);
    return Number(u.port || (u.protocol === "https:" ? 443 : 80));
  } catch {
    return null;
  }
}

async function tabsTool(args: Args = {}): Promise<string> {
  if (typeof args.close === "string" && args.close) return closeAgentTab(args.close);
  const tabs = scopedTabs();
  const activeId = host.activeTabId();
  const open = new Set(tabs.map((t) => new URL(t.url).port));
  const servers = host.servers().filter((s) => s.isAlive && !open.has(String(s.port)));
  const ports = [...tabs.map((t) => localPort(t.url)), ...servers.map((s) => s.port)];
  // Show, never kill. A failed lookup just means no "served by" lines.
  const owners = await host
    .portOwners([...new Set(ports.filter((p): p is number => p != null))])
    .catch(() => [] as PortOwner[]);
  const now = Date.now();
  const servedBy = (port: number | null) => {
    const mine = owners.filter((o) => o.port === port);
    return mine.length ? [`    served by ${ownerText(mine, now)}`] : [];
  };
  const lines = tabs.flatMap((t) => {
    const c = host.consoleCounts(t.id);
    const problems = c && c.errors + c.failed ? ` — ${c.errors} errors, ${c.failed} failed` : "";
    const yours = isAgentOpened(t.id) ? " (opened by you)" : "";
    return [
      `${t.id === activeId ? "*" : " "} ${header(t)}${yours}${problems}`,
      ...servedBy(localPort(t.url)),
    ];
  });
  const idle = servers.flatMap((s) => [
    `  ${s.protocol}://localhost:${s.port}${s.title ? ` "${s.title}"` : ""}`,
    ...servedBy(s.port),
  ]);
  const hidden = host.tabs().length - tabs.length;
  return [
    tabs.length ? "Tabs you can use (* = active):" : `No tabs you can use (${host.scope}).`,
    ...lines,
    ...(servers.length ? [`${servers.length} dev servers without a tab:`, ...idle] : []),
    hidden ? `${hidden} other tabs hidden (out of scope).` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Closes a tab the agent opened (with `open`, or a popup one of its actions
 * caused). The developer's own tabs are refused. Searches only the agent's
 * tabs, so an id prefix reveals nothing about other tabs.
 */
async function closeAgentTab(arg: string): Promise<string> {
  const all = host.tabs();
  const hits = all.filter((t) => isAgentOpened(t.id) && t.id.startsWith(arg));
  if (hits.length > 1) throw new Error(`Tab id "${arg}" is ambiguous.`);
  const t = hits[0];
  if (!t) {
    const theirs = scopedTabs().some((x) => x.id.startsWith(arg));
    throw new Error(
      theirs
        ? `Tab "${arg}" is the developer's; you can only close tabs you opened.`
        : `No tab you opened is "${arg}". Call tabs.`,
    );
  }
  host.closeTab(t.id);
  forgetAgentTab(t.id);
  for (const m of [emulated, dialogs, flaggedRefs, mice, noise]) m.delete(t.id);
  forgetViews(t.id);
  return `Closed [${shortId(t)}] ${t.url}\n${await tabsTool()}`;
}

/** Per tab, when its problems were last reported (for "Since last check Ns ago"). */
const cursors = new Map<string, { at: number }>();

/**
 * When the current agent session began: problems first seen before it are
 * evidence from before the agent arrived (roadmap M3). Set when the first
 * agent connects, or on the first call if that status event hasn't landed yet.
 */
let connectedAt: number | null = null;

function origin(tab: Tab): string {
  try {
    return new URL(tab.url).origin;
  } catch {
    return "";
  }
}

/**
 * The tab's errors and failed requests, grouped (agent/errorGroups.ts), as
 * lines, and marked as shown. `delta`: only what's new or grew since the last
 * report; otherwise everything on the current page too.
 */
function problemReport(tab: AgentTab, delta: boolean): string[] {
  const rows = host.networkRows(tab.id);
  if (delta) cursors.set(view(tab), { at: Date.now() });
  return report(tabProblems(tab.id, rows, origin(tab), tab.client ?? 0), delta, connectedAt);
}

/** Errors and failed requests since the last report, as lines (none: empty). */
const newProblems = (tab: AgentTab) => problemReport(tab, true);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Per tab, the alert/confirm/prompt that has paused its page. While one is
 * open the page answers no DevTools calls that need its main thread (input,
 * evaluate, the accessibility tree), so every page tool reports the dialog
 * instead of waiting on a page that can't reply.
 */
const dialogs = new Map<string, { type: string; message: string }>();

function dialogNote(tabId: string): string | null {
  const d = dialogs.get(tabId);
  if (!d) return null;
  const reply = d.type === "prompt" ? " (text = your reply)" : "";
  return `A ${d.type} dialog is open: "${d.message}". The page is paused until it's answered: act action="accept" or action="dismiss"${reply}.`;
}

const DIALOG = Symbol("dialog");

/** `p`, unless a dialog opens in the tab first; then DIALOG, and `p` is left to settle whenever the dialog is answered. */
async function orDialog<T>(tabId: string, p: Promise<T>): Promise<T | typeof DIALOG> {
  let done = false;
  p.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  const watch = (async (): Promise<typeof DIALOG> => {
    while (!done && !dialogs.has(tabId)) await sleep(25);
    return DIALOG;
  })();
  return Promise.race([p, watch]);
}

/**
 * Installs (once per document) a MutationObserver in the page and reports the
 * load state and how long the DOM has been still. Runs in the page's world, so
 * the page can see `__zynlexQuiet`. ponytail: an isolated world would hide it.
 * The agent's own action marks (MARK) coming and going don't count.
 */
export const QUIET_PROBE = `(() => {
  const k = "__zynlexQuiet";
  const ours = (m) => m.type === "childList" &&
    [...m.addedNodes, ...m.removedNodes].every((n) => n.__zynlexMark);
  if (!window[k]) {
    window[k] = { t: performance.now() };
    new MutationObserver((recs) => { if (!recs.every(ours)) window[k].t = performance.now(); })
      .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  return { ready: document.readyState, quietMs: performance.now() - window[k].t };
})()`;

const SETTLE_TIMEOUT = 10_000;
/** How long a page known to change by itself, and any other, is given to go still once loaded. */
const BUSY_DOM_MS = 1000;
const MOVING_DOM_MS = 3000;
/** After this, requests that aren't the page's own work (another site's, a repeating poll) aren't waited for. */
const SIDE_REQUEST_MS = 2000;
/** How long a page on the web is given to finish loading once its document is parsed. */
const WEB_LOAD_MS = 4000;

/**
 * Per tab, what never went quiet the last time it was waited for (a clock, an
 * ad, a long poll), so the next action doesn't wait the full time for it again.
 */
const noise = new Map<string, { dom: boolean; load: boolean; urls: Set<string> }>();
/** A request's URL without its query; the app gives a bare URL, headless "METHOD url". */
const requestKey = (r: string) => r.replace(/^[A-Z]+ /, "").split(/[?#]/)[0];

/** Whether a "METHOD url" goes to another site than a page on the web. A local app's requests all count as its own. */
function isThirdParty(request: string, pageUrl: string): boolean {
  if (isLoopbackUrl(pageUrl)) return false;
  // ponytail: the last two labels, so everything under co.uk is one site (it waits longer, never less).
  const site = (u: string) => new URL(u).hostname.split(".").slice(-2).join(".");
  try {
    return site(request.slice(request.indexOf(" ") + 1)) !== site(pageUrl);
  } catch {
    return false;
  }
}

/**
 * Waits until the page has loaded, has no requests in flight and its DOM has
 * been still for 500ms. Resolves to null once settled, or to why it didn't.
 * The 300ms floor gives an action's own requests time to start.
 */
async function settle(tabId: string): Promise<string | null> {
  const start = Date.now();
  const page = host.tab(tabId)?.url ?? "";
  const known = noise.get(tabId) ?? { dom: false, load: false, urls: new Set<string>() };
  noise.set(tabId, known);
  let loaded = false;
  let state = { ready: "", quietMs: 0 };
  let pending: string[] = [];
  while (Date.now() - start < SETTLE_TIMEOUT) {
    await sleep(100);
    if (dialogs.has(tabId)) return dialogNote(tabId);
    try {
      const r = await orDialog(
        tabId,
        cdp<{ result: { value?: typeof state } }>(tabId, "Runtime.evaluate", {
          expression: QUIET_PROBE,
          returnByValue: true,
        }),
      );
      if (r === DIALOG) return dialogNote(tabId);
      state = r.result.value ?? state;
      const rows = host.networkRows(tabId);
      const late = Date.now() - start >= SIDE_REQUEST_MS;
      pending = (await host.pendingRequests(tabId)).filter((r) => {
        const key = requestKey(r);
        if (known.urls.has(key)) return false;
        return !(
          late &&
          (isThirdParty(r, page) || rows.some((n) => requestKey(n.url) === key))
        );
      });
    } catch {
      // Mid-navigation, or the webview isn't up yet.
      continue;
    }
    loaded = !host.tab(tabId)?.isLoading && state.ready === "complete";
    if (loaded) known.load = false;
    const waited = Date.now() - start;
    // On the web one tracker or image can hold the load event for minutes; the page works long before.
    const usable =
      loaded ||
      known.load ||
      (waited >= WEB_LOAD_MS && state.ready === "interactive" && !isLoopbackUrl(page));
    if (waited < 300 || !usable || pending.length) continue;
    if (state.quietMs >= 500) {
      known.dom = false;
      return null;
    }
    const limit = known.dom ? BUSY_DOM_MS : MOVING_DOM_MS;
    if (waited >= limit) {
      known.dom = true;
      return "The page keeps changing by itself (animation or polling?), so this didn't wait for it to stop.";
    }
  }
  known.load = !loaded;
  known.dom = state.quietMs < 500;
  if (pending.length) {
    for (const r of pending) known.urls.add(requestKey(r));
    const shown = pending.slice(0, 3).map(listUrl).join(", ");
    return `Not settled after 10s: ${pending.length} requests pending (${shown}).`;
  }
  return state.ready !== "complete"
    ? "Not settled after 10s: still loading."
    : "Not settled after 10s: the DOM keeps changing (animation or polling?).";
}

/** Brings the tab to the front, so the user sees what the agent does, and waits for its webview. */
async function showTab(tab: Tab): Promise<void> {
  await host.bringToFront(tab);
  for (let i = 0; i < 50; i++) {
    try {
      await cdp(tab.id, "Runtime.evaluate", { expression: "1" });
      return;
    } catch {
      await sleep(100);
    }
  }
  throw new Error("The tab's page didn't come up within 5s.");
}

/**
 * The page as last reported, per tab: `compact` is what an agent is shown,
 * `full` (every piece of text) is what action diffs are taken against, so a
 * total or message that changes shows up as a changed line, not only the
 * buttons around it.
 */
interface Seen {
  compact: string;
  full: string;
}

/**
 * Every ref's role and name each view has been shown (`button "Run"`). A page
 * that redraws (Streamlit, a re-rendered list) replaces its elements and the
 * stored snapshot with them, so an old ref's name is kept here: it's how the
 * element is found again. The oldest go past MAX_NAMES.
 */
const shownNames = new Map<string, Map<number, string>>();
const MAX_NAMES = 5000;
class Snapshots extends Map<string, Seen> {
  override set(key: string, seen: Seen): this {
    let names = shownNames.get(key);
    if (!names) {
      names = new Map();
      shownNames.set(key, names);
    }
    for (const [ref, name] of refNames(seen.full)) {
      names.delete(ref);
      names.set(ref, name);
    }
    for (const ref of names.keys()) {
      if (names.size <= MAX_NAMES) break;
      names.delete(ref);
    }
    return super.set(key, seen);
  }
}
const snapshots = new Snapshots();

async function frameAX(tabId: string, frameId?: string, frame = 0): Promise<AXNode[]> {
  const params = frameId ? { frameId } : {};
  const r = await cdp<{ nodes: AXNode[] }>(tabId, "Accessibility.getFullAXTree", params, frame);
  return r.nodes;
}

/** What makes a frame from another site worth its lines: a form to fill in. Ads, videos and maps have none. */
const FIELD = /^(textbox|searchbox|combobox|spinbutton|checkbox|radio)$/;

interface FrameTree {
  frame: { id: string; securityOrigin?: string };
  childFrames?: FrameTree[];
}

/**
 * In-page JS: elements that show a hand cursor but are no control and hold
 * none, outermost first: a card or row with a click handler. ponytail: the
 * cursor is the only sign a page gives; a handler without one stays text.
 */
const CLICKABLE = `(() => {
  const control = "a[href],button,input,select,textarea,label,summary,[contenteditable],[role=button],[role=link],[role=tab],[role=option],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role^=menuitem],[role=treeitem]";
  const hand = (e) => !!e && getComputedStyle(e).cursor === "pointer";
  const out = [];
  for (const e of document.querySelectorAll("body :is(div,span,li,td,tr,p,img,article,section,figure,i,h1,h2,h3,h4)")) {
    if (out.length >= 40) break;
    if (!hand(e) || hand(e.parentElement) || !e.getClientRects().length) continue;
    if (e.closest(control) || e.querySelector(control)) continue;
    if (e.innerText?.trim() || e.title || e.alt || e.ariaLabel) out.push(e);
  }
  return out;
})()`;

/** Each such element's ref with its text. Costs one call on a page that has none. */
async function clickableRefs(tabId: string): Promise<Map<number, string>> {
  const refs = new Map<number, string>();
  const objectGroup = "zynlex-clickable";
  try {
    const { result } = await cdp<{ result: { objectId?: string; description?: string } }>(
      tabId,
      "Runtime.evaluate",
      { expression: CLICKABLE, objectGroup },
    );
    if (!result.objectId || result.description === "Array(0)") return refs;
    const names = await cdp<Evaluated>(tabId, "Runtime.callFunctionOn", {
      objectId: result.objectId,
      functionDeclaration:
        "function () { return this.map((e) => (e.innerText?.trim() || e.ariaLabel || e.title || e.alt).slice(0, 200)); }",
      returnByValue: true,
    });
    const { result: props } = await cdp<{
      result: { name: string; value?: { objectId?: string } }[];
    }>(tabId, "Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
    await Promise.all(
      props.map(async (p) => {
        const text = (names.result.value as string[])[Number(p.name)];
        if (!text || !p.value?.objectId) return;
        const { node } = await cdp<{ node: { backendNodeId: number } }>(
          tabId,
          "DOM.describeNode",
          { objectId: p.value.objectId },
        );
        refs.set(node.backendNodeId, text);
      }),
    );
    cdp(tabId, "Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  } catch {
    // The page went away meanwhile, or answers nothing: the tree alone will do.
  }
  return refs;
}

/** Most iframes walked per snapshot; ad-heavy pages can have dozens. */
const MAX_FRAMES = 20;

/**
 * The page's tree with its same-origin iframes' trees nested in (CDP gives one
 * tree per frame), and those from another site that hold a form (a card field,
 * a sign-in) or run on this machine. Costs nothing extra on a page without
 * iframes. Any other is marked rather than walked.
 */
async function axTree(tabId: string): Promise<AXNode[]> {
  const [tree, clickable] = await Promise.all([frameAX(tabId), clickableRefs(tabId)]);
  const main = markClickable(tree, clickable);
  if (!main.some(isIframe)) return main;
  const { frameTree } = await cdp<{ frameTree: FrameTree }>(tabId, "Page.getFrameTree");
  const origins = new Map<string, string>();
  const index = (t: FrameTree) => {
    origins.set(t.frame.id, t.frame.securityOrigin ?? "");
    for (const c of t.childFrames ?? []) index(c);
  };
  index(frameTree);
  const home = frameTree.frame.securityOrigin;
  const frames: FrameTrees = new Map();
  const queue = [main];
  for (let nodes = queue.shift(); nodes && frames.size < MAX_FRAMES; nodes = queue.shift()) {
    for (const n of nodes.filter(isIframe)) {
      const key = n.backendDOMNodeId;
      if (key == null || frames.has(key) || frames.size >= MAX_FRAMES) continue;
      const frameId = await cdp<{ node: { frameId?: string } }>(tabId, "DOM.describeNode", {
          backendNodeId: key,
        })
        .then(
          (r) => r.node.frameId,
          () => undefined,
        );
      // No frame yet: the iframe hasn't loaded anything.
      if (!frameId) continue;
      const parent = frameOf(key);
      const far = parent > 0 || !home || home === "null" || origins.get(frameId) !== home;
      try {
        const frame = far ? await enterFrame(tabId, parent, frameId) : 0;
        const sub = await frameAX(tabId, frameId, frame);
        if (far && !sub.some((x) => !x.ignored && FIELD.test(String(x.role?.value)))) {
          const { result } = await cdp<Evaluated>(
            tabId,
            "Runtime.evaluate",
            { expression: "location.href", returnByValue: true },
            frame,
          );
          if (!isLoopbackUrl(String(result.value))) throw new Error("Nothing to fill in.");
        }
        frames.set(key, sub);
        queue.push(sub);
      } catch {
        frames.set(key, "cross-origin");
      }
    }
  }
  return mergeFrames(main, frames);
}

/** Both views from one tree fetch. */
async function takePage(tabId: string): Promise<Seen> {
  const nodes = await axTree(tabId);
  return { compact: formatSnapshot(nodes), full: formatSnapshot(nodes, { full: true }) };
}

function parseRef(ref: unknown): number {
  const m = typeof ref === "string" ? /^e?(\d+)$/.exec(ref.trim()) : null;
  if (!m) throw new Error(`Expected a ref like "e12" from snapshot, got ${JSON.stringify(ref)}.`);
  return Number(m[1]);
}

/**
 * Tabs the page opened since `mark` (target=_blank, window.open). They open in
 * front, so one in scope becomes the default tab; any other can't be used,
 * only closed.
 */
function popupLines(tab: Tab, mark: number | undefined): string[] {
  if (mark == null) return [];
  return takePopups(tab.id, mark).map((p) => {
    if (!p.tabId) return `Opened a popup window you can't use from here: ${p.url}`;
    const t = host.tab(p.tabId);
    if (!t) return `Opened a new tab, already closed: ${p.url}`;
    const id = shortId(t);
    return host.canUse(t.url, t.workspaceId)
      ? `Opened new tab [${id}] ${t.url}, now the default tab; pass tab="${shortId(tab)}" to stay on this one.`
      : `Opened new tab [${id}] ${t.url}: out of scope, so you can't use it (tabs close="${id}" closes it).`;
  });
}

/** Taken before an action, so its reply can name the tabs and downloads it started. */
interface ActionMark {
  popups: number;
  at: number;
}

const actionMark = (): ActionMark => ({ popups: popupMark(), at: Date.now() });

/**
 * Downloads `tabId` started since `since`, oldest first. A click on an export
 * button changes nothing in the page; this line is its whole result.
 */
export function downloadLines(items: DownloadItem[], tabId: string, since: number): string[] {
  return items
    .filter((d) => d.tabId === tabId && d.startedAt >= since)
    .reverse()
    .map((d) =>
      d.status === "done"
        ? `Downloaded ${d.filename} to ${d.path}`
        : d.status === "failed"
          ? `Download failed: ${d.filename} (${d.url})`
          : `Downloading ${d.filename} to ${d.path} (not finished when this reply was sent)`,
    );
}

/**
 * What happened after an action: settle note, URL change, tabs and downloads
 * it started (when given the mark from before it), page diff, new problems.
 */
async function consequences(
  tab: AgentTab,
  urlBefore: string,
  mark?: ActionMark,
): Promise<string[]> {
  const unsettled = await settle(tab.id);
  // The tab as it is now (URL, title), still as this agent sees it.
  const now: AgentTab = { ...(host.tab(tab.id) ?? tab), client: tab.client };
  if (dialogs.has(tab.id)) {
    // The page is paused: its tree can't be read until the dialog is answered.
    const problems = newProblems(now);
    return [dialogNote(tab.id) as string, ...started(tab, mark), ...problems];
  }
  const before = snapshots.get(view(tab));
  const after = await takePage(tab.id);
  snapshots.set(view(tab), after);
  const diff = before == null ? [] : diffSnapshot(before.full, after.full);
  // A diff longer than the page itself is worse than just the page.
  const page =
    before == null || diff.length > after.compact.split("\n").length
      ? ["Page:", await showPage(now, after.compact)]
      : diff.length
        ? ["Page changes:", await showPage(now, diff.join("\n"))]
        : ["Page unchanged."];
  const problems = newProblems(now);
  return [
    ...(unsettled ? [unsettled] : []),
    ...(now.url !== urlBefore ? [`Navigated to ${now.url}`] : []),
    ...started(tab, mark),
    ...page,
    ...(problems.length ? problems : ["No new errors or failed requests."]),
  ];
}

/** Tabs and downloads an action started. */
function started(tab: Tab, mark: ActionMark | undefined): string[] {
  if (!mark) return [];
  const downloads = host.downloads();
  return [...popupLines(tab, mark.popups), ...downloadLines(downloads, tab.id, mark.at)];
}

async function checkTool(args: Args): Promise<string> {
  const tab = tabOf(args);
  const since = cursors.get(view(tab));
  let unsettled: string | null;
  if (args.reload) {
    await showTab(tab);
    // "After reload" must mean after: drop what the old page left, including
    // a network row that landed just after the console line already reported.
    newProblems(tab);
    await host.reload(tab.id);
    unsettled = await settle(tab.id);
  } else {
    // A read doesn't bring the tab forward, and a tab that isn't loaded
    // (never shown, or discarded) has nothing to wait for.
    const loaded = await cdp(tab.id, "Runtime.evaluate", { expression: "1" }).then(
      () => true,
      () => false,
    );
    unsettled = loaded ? await settle(tab.id) : null;
  }
  const body = newProblems(tab);
  const when = args.reload
    ? "After reload:"
    : since
      ? `Since last check ${Math.round((Date.now() - since.at) / 1000)}s ago:`
      : "First check, everything recorded so far:";
  // A reload makes a new document, so every ref the agent had is stale:
  // hand over the new page instead of making it ask.
  let page: string[] = [];
  if (args.reload) {
    const now = await takePage(tab.id);
    snapshots.set(view(tab), now);
    page = ["Page:", await showPage(tab, now.compact)];
  }
  const vitals = args.vitals ? [await readVitals(tab.id)] : [];
  return [
    header(host.tab(tab.id) ?? tab),
    ...(unsettled ? [unsettled] : []),
    when,
    ...(body.length ? body : ["No new errors or failed requests."]),
    ...vitals,
    ...page,
  ].join("\n");
}

/** What VITALS reports, all times in ms. */
export interface Vitals {
  lcp: number | null;
  lcpEl: string;
  cls: number;
  /** Longest interaction among those the browser buffered (over 104 ms), or null. */
  inp: number | null;
  slowInteractions: number;
  longTasks: number;
  longest: number;
  ttfb: number | null;
  load: number | null;
}

/**
 * In-page: the current document's web vitals, from buffered
 * PerformanceObserver entries, so nothing has to be installed beforehand.
 * Chromium buffers interactions only when slower than 104 ms, so INP here is
 * the worst of those (none: every interaction was faster). ponytail: CLS is
 * the sum of every unexpected shift, not the worst 5 s session window, so it
 * reads high on a long-lived page.
 */
const VITALS = `new Promise((resolve) => {
  const v = { lcp: null, lcpEl: "", cls: 0, inp: null, slowInteractions: 0, longTasks: 0, longest: 0, ttfb: null, load: null };
  const ids = new Set();
  const on = {
    "largest-contentful-paint": (e) => {
      v.lcp = e.startTime;
      const el = e.element;
      v.lcpEl = el ? el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") : "";
    },
    "layout-shift": (e) => { if (!e.hadRecentInput) v.cls += e.value; },
    "event": (e) => {
      if (!e.interactionId) return;
      ids.add(e.interactionId);
      v.inp = Math.max(v.inp || 0, e.duration);
    },
    "longtask": (e) => { v.longTasks++; v.longest = Math.max(v.longest, e.duration); },
  };
  const supported = PerformanceObserver.supportedEntryTypes || [];
  const obs = Object.keys(on).filter((t) => supported.includes(t)).map((t) => {
    const o = new PerformanceObserver((l) => l.getEntries().forEach(on[t]));
    o.observe({ type: t, buffered: true });
    return [o, on[t]];
  });
  const nav = performance.getEntriesByType("navigation")[0];
  if (nav) { v.ttfb = nav.responseStart; v.load = nav.loadEventEnd || null; }
  setTimeout(() => {
    for (const [o, f] of obs) { o.takeRecords().forEach(f); o.disconnect(); }
    v.slowInteractions = ids.size;
    resolve(v);
  }, 100);
})`;

const ms = (n: number) => (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`);

/** "good" / "needs improvement" / "poor", by web.dev's thresholds. */
const rate = (n: number, good: number, poor: number) =>
  n <= good ? "good" : n <= poor ? "needs improvement" : "poor";

/** One line: LCP, CLS, INP, long tasks, TTFB and load. */
export function vitalsText(v: Vitals): string {
  const lcp =
    v.lcp == null
      ? "LCP not recorded (the tab was hidden while loading, or nothing painted)"
      : `LCP ${ms(v.lcp)} (${rate(v.lcp, 2500, 4000)}${v.lcpEl ? `, ${v.lcpEl}` : ""})`;
  const cls = `CLS ${v.cls.toFixed(2)} (${rate(v.cls, 0.1, 0.25)})`;
  const inp =
    v.inp == null
      ? "INP: no interaction over 104 ms"
      : `INP ${ms(v.inp)} (${rate(v.inp, 200, 500)}, worst of ${v.slowInteractions} slow interaction${v.slowInteractions === 1 ? "" : "s"})`;
  const long = v.longTasks
    ? `${v.longTasks} long task${v.longTasks === 1 ? "" : "s"}, longest ${ms(v.longest)}`
    : "no long tasks";
  const nav = [
    v.ttfb == null ? "" : `TTFB ${ms(v.ttfb)}`,
    v.load == null ? "" : `load ${ms(v.load)}`,
  ].filter(Boolean);
  return `Vitals: ${[lcp, cls, inp, long, nav.join(", ")].filter(Boolean).join(" · ")}`;
}

async function readVitals(tabId: string): Promise<string> {
  try {
    const r = await cdp<{ result: { value?: Vitals } }>(tabId, "Runtime.evaluate", {
      expression: VITALS,
      awaitPromise: true,
      returnByValue: true,
    });
    return r.result.value ? vitalsText(r.result.value) : "Vitals: couldn't read them.";
  } catch {
    return "Vitals: couldn't read them (page not loaded?).";
  }
}

async function snapshotTool(args: Args): Promise<string> {
  const tab = tabOf(args);
  const within = args.within == null ? undefined : parseRef(args.within);
  const full = !!args.full;
  if (full || within != null) {
    const text = formatSnapshot(await axTree(tab.id), { full, within });
    return `${header(tab)}\n${await showPage(tab, text)}`;
  }
  // "Unchanged" goes by the full text: a total that changed is a change.
  const now = await takePage(tab.id);
  const unchanged = snapshots.get(view(tab))?.full === now.full;
  snapshots.set(view(tab), now);
  const body = unchanged ? "Unchanged since your last snapshot." : await showPage(tab, now.compact);
  return `${header(tab)}\n${body}`;
}

/** CDP key events for the keys an agent needs. */
const KEYS: Record<string, { code: number; text?: string }> = {
  Enter: { code: 13, text: "\r" },
  Tab: { code: 9 },
  Escape: { code: 27 },
  Backspace: { code: 8 },
  Delete: { code: 46 },
  Space: { code: 32, text: " " },
  ArrowUp: { code: 38 },
  ArrowDown: { code: 40 },
  ArrowLeft: { code: 37 },
  ArrowRight: { code: 39 },
  Home: { code: 36 },
  End: { code: 35 },
  PageUp: { code: 33 },
  PageDown: { code: 34 },
  Insert: { code: 45 },
  Shift: { code: 16 },
  Control: { code: 17 },
  Alt: { code: 18 },
  Meta: { code: 91 },
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, { code: 112 + i }])),
};

/** CDP's modifier bits, by the names Playwright's key combos use ("Control+a"). */
const MODIFIERS: Record<string, number> = {
  Alt: 1,
  Control: 2,
  ControlOrMeta: 2,
  Ctrl: 2,
  Meta: 4,
  Shift: 8,
};

/** A US keyboard's punctuation: the character, its virtual key code and its `KeyboardEvent.code`. */
const PUNCTUATION: Record<string, [number, string]> = {
  ";": [186, "Semicolon"],
  "=": [187, "Equal"],
  ",": [188, "Comma"],
  "-": [189, "Minus"],
  ".": [190, "Period"],
  "/": [191, "Slash"],
  "`": [192, "Backquote"],
  "[": [219, "BracketLeft"],
  "\\": [220, "Backslash"],
  "]": [221, "BracketRight"],
  "'": [222, "Quote"],
  " ": [32, "Space"],
};
const SHIFTED = "~`!1@2#3$4%5^6&7*8(9)0_-+={[}]|\\:;\"'<,>.?/";

/** The physical key that types `ch`, and whether Shift is held for it; null for one a US keyboard hasn't. */
function keyFor(ch: string): { code: number; name: string; shift: boolean } | null {
  const at = SHIFTED.indexOf(ch);
  const shift = /[A-Z]/.test(ch) || (at >= 0 && at % 2 === 0);
  const base = shift && at >= 0 ? SHIFTED[at + 1] : ch.toUpperCase();
  if (/^[A-Z]$/.test(base)) return { code: base.charCodeAt(0), name: `Key${base}`, shift };
  if (/^\d$/.test(base)) return { code: base.charCodeAt(0), name: `Digit${base}`, shift };
  const p = PUNCTUATION[base];
  return p ? { code: p[0], name: p[1], shift } : null;
}

/**
 * Sends input events in order. A handler that opens a dialog pauses the page
 * before its event's CDP call returns, so stop as soon as a dialog is open:
 * the rest of the sequence (a key-up, a mouse release) goes nowhere until the
 * dialog is answered.
 */
async function sendInput(tabId: string, method: string, events: object[]): Promise<void> {
  for (const params of events) {
    if ((await orDialog(tabId, cdp(tabId, method, params))) === DIALOG) return;
  }
}

/**
 * A key, or a combo as Playwright writes it: "Control+a", "Shift+Tab",
 * "Control+Shift+R" ("Shift++" is Shift and "+").
 */
async function pressKey(tabId: string, combo: string): Promise<void> {
  const [, held = "", key = ""] =
    /^((?:(?:Alt|ControlOrMeta|Control|Ctrl|Meta|Shift)\+)*)(.+)$/s.exec(combo) ?? [];
  let mods = held
    .split("+")
    .filter(Boolean)
    .reduce((bits, m) => bits | MODIFIERS[m], 0);
  // A single character ("y", "7", "/") types itself, as in Playwright.
  const typed = [...key].length === 1 ? keyFor(key) : null;
  const k = KEYS[key] ?? ([...key].length === 1 ? { code: typed?.code ?? 0, text: key } : null);
  if (!k) {
    const named = Object.keys(KEYS).filter((n) => !/^F\d/.test(n));
    throw new Error(
      `Unknown key "${combo}". Known: any single character, ${named.join(", ")}, F1-F12, with Control+, Shift+, Alt+ or Meta+ in front for a shortcut.`,
    );
  }
  // With Control, Alt or Meta held it's a shortcut, so nothing is typed;
  // Shift alone types the shifted character.
  const text = mods & 7 ? undefined : mods & 8 && k.text ? k.text.toUpperCase() : k.text;
  if (typed?.shift && !mods) mods = 8;
  const base = {
    key: key === "Space" ? " " : typed ? (text ?? key) : key,
    code: typed?.name ?? key,
    windowsVirtualKeyCode: k.code,
    ...(mods ? { modifiers: mods } : {}),
  };
  await sendInput(tabId, "Input.dispatchKeyEvent", [
    { type: "keyDown", ...base, text },
    { type: "keyUp", ...base },
  ]);
}

/** Runs `fn` in the page with the element as `this`; resolves to its return value. */
async function callOn(tabId: string, backendNodeId: number, fn: string, arg?: unknown) {
  const { object } = await cdp<{ object: { objectId: string } }>(tabId, "DOM.resolveNode", {
    backendNodeId,
  });
  const r = await cdp<{ result: { value?: unknown } }>(tabId, "Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: fn,
    arguments: arg === undefined ? [] : [{ value: arg }],
    returnByValue: true,
  });
  return r.result.value;
}

/** HIT_TEST at `p`, then the same for each iframe from another site around the element. */
async function covering(tabId: string, ref: number, p: { x: number; y: number }): Promise<unknown> {
  const frame = frameOf(ref);
  if (!frame) return callOn(tabId, ref, HIT_TEST, p);
  return (
    (await callOn(tabId, ref, HIT_TEST, await within(tabId, ref, p))) ||
    covering(tabId, await ownerRef(tabId, frame), p)
  );
}

/** A point in the tab's view as the element's own frame counts it. */
async function within(tabId: string, ref: number, p: { x: number; y: number }) {
  if (!frameOf(ref)) return p;
  const o = await frameOrigin(tabId, frameOf(ref));
  return { x: p.x - o.x, y: p.y - o.y };
}

/** The element's centre in viewport CSS pixels, as it lies now. */
async function centre(tabId: string, backendNodeId: number): Promise<{ x: number; y: number }> {
  const { quads } = await cdp<{ quads: number[][] }>(tabId, "DOM.getContentQuads", {
    backendNodeId,
  });
  const q = quads[0];
  if (!q) throw new Error(`e${backendNodeId} has no box on screen (hidden or zero-size).`);
  return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
}

/**
 * "" when a click at the point lands on the element (or inside it), else what
 * is on top of it there. Asks the element's own root, so an element inside a
 * shadow tree isn't mistaken for being covered by its host. The point is in
 * the top page's viewport (content quads of same-process frames are); inside
 * an iframe, elementFromPoint wants the frame's own, so each enclosing
 * frame's content-box offset is taken off.
 */
/** In-page JS: takes each enclosing frame's content-box offset off `x`, `y`. */
const INTO_FRAME = `for (let w = this.ownerDocument.defaultView; w && w.frameElement; w = w.parent) {
    const f = w.frameElement, r = f.getBoundingClientRect(), s = getComputedStyle(f);
    x -= r.left + f.clientLeft + parseFloat(s.paddingLeft);
    y -= r.top + f.clientTop + parseFloat(s.paddingTop);
  }`;

const HIT_TEST = `function (p) {
  let x = p.x, y = p.y;
  ${INTO_FRAME}
  const root = this.getRootNode();
  const t = (root.elementFromPoint ? root : document).elementFromPoint(x, y);
  if (!t) return "nothing (it is off screen)";
  if (this === t || this.contains(t)) return "";
  // A styled checkbox: the real one is hidden behind its label, and a click there ticks it.
  const label = t.closest("label");
  if (label && label.control === this) return "";
  const name = (t.getAttribute("aria-label") || t.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 40);
  return t.tagName.toLowerCase() + (t.id ? "#" + t.id : "") + (name ? ' "' + name + '"' : "");
}`;

/** How long a mark shows, and how long an action waits after drawing it so the developer sees it first. */
const MARK_MS = 1200;
const MARK_LEAD_MS = 250;

/**
 * Draws what the agent is about to do on the element (`this`): an outline, a
 * label ("agent: click") and, given the input point (top-page viewport), a
 * dot where the pointer goes. Shown in the element's own document, so the
 * point gets the frame offsets taken off. Fixed-position in a closed shadow
 * root on <html>: no layout shift, outside body.innerText, aria-hidden so the
 * snapshot doesn't see it, pointer-events none so input and elementFromPoint
 * go through it. Styles are set from script and the fade is element.animate,
 * so a page CSP that blocks <style> doesn't break it. Fading changes no DOM
 * and it removes itself; the settle
 * probe ignores the host coming and going. False when the element has no box.
 */
export const MARK = `function (o) {
  if (!this.getBoundingClientRect) return false;
  const r = this.getBoundingClientRect();
  if (!r.width && !r.height) return false;
  const doc = this.ownerDocument, C = "rgb(111,168,220)";
  const part = (css) => {
    const e = doc.createElement("div");
    e.style.cssText = "position:fixed;pointer-events:none;box-sizing:border-box;" + css;
    return e;
  };
  const host = doc.createElement("zynlex-agent-mark");
  host.__zynlexMark = true;
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" });
  root.append(
    part("left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height + "px;" +
      "outline:2px solid " + C + ";outline-offset:2px;background:rgba(111,168,220,.15);border-radius:3px"));
  const tag = part("left:" + Math.max(0, r.left) + "px;top:" + (r.top < 24 ? r.bottom + 6 : r.top - 22) + "px;" +
    "font:600 11px/16px system-ui,sans-serif;color:#0b1a29;background:" + C + ";" +
    "padding:0 6px;border-radius:3px;white-space:nowrap");
  tag.textContent = o.label;
  root.append(tag);
  if (o.x != null) {
    let x = o.x, y = o.y;
    ${INTO_FRAME}
    root.append(part("left:" + (x - 8) + "px;top:" + (y - 8) + "px;width:16px;height:16px;" +
      "border-radius:50%;background:" + C + ";border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.5)"));
  }
  doc.documentElement.append(host);
  // Fades with the Web Animations API rather than a <style> rule: a page's
  // CSP can block <style> elements (it can't block styles set from script).
  if (host.animate) {
    host.animate([{ opacity: 1 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }],
      { duration: o.ms, fill: "forwards" });
  }
  doc.defaultView.setTimeout(() => host.remove(), o.ms);
  return true;
}`;

/** Draws the mark; never fails the action (a stale ref fails in the action itself). */
async function drawMark(
  tabId: string,
  backendNodeId: number,
  label: string,
  p?: { x: number; y: number },
): Promise<boolean> {
  const at = p && (await within(tabId, backendNodeId, p).catch(() => undefined));
  return callOn(tabId, backendNodeId, MARK, { label, ms: MARK_MS, ...at }).then(
    (drawn) => drawn === true,
    () => false,
  );
}

/** Shows the mark on an element that takes keyboard or value input, then gives the developer a moment to see it. */
async function showMark(tabId: string, backendNodeId: number, label: string): Promise<void> {
  await cdp(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
  if (await drawMark(tabId, backendNodeId, label)) await sleep(MARK_LEAD_MS);
}

/**
 * The point to send mouse input to: the element's centre, once the element is
 * what's actually there. Scrolled only just into view, it can sit under a
 * fixed header or footer, and input would silently land on that instead.
 * `verb` names the action for the error ("a click would land…").
 */
async function aim(
  tabId: string,
  backendNodeId: number,
  verb: string,
  force = false,
): Promise<{ x: number; y: number }> {
  await cdp(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId });
  let p = await centre(tabId, backendNodeId);
  if (force) return p;
  let cover = await covering(tabId, backendNodeId, p);
  if (cover) {
    await callOn(
      tabId,
      backendNodeId,
      `function () { this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); }`,
    );
    p = await centre(tabId, backendNodeId);
    cover = await covering(tabId, backendNodeId, p);
  }
  if (cover) {
    // visibility:hidden lets clicks through to what's behind: not a cover.
    const why = await hiddenWhy(tabId, backendNodeId);
    if (why && why !== "gone") throw hiddenError(backendNodeId, why);
    throw new Error(
      `e${backendNodeId} is covered by ${cover} at its centre, so a ${verb} would land on that instead. Nothing was done.`,
    );
  }
  return p;
}

/**
 * `aim`, with the mark shown first. Aims again after the pause: something
 * still moving (a CSS transition doesn't count against settle) may be
 * elsewhere by then, and input goes where the element is now.
 */
async function aimShown(
  tabId: string,
  backendNodeId: number,
  verb: string,
  force = false,
): Promise<{ x: number; y: number }> {
  const p = await aim(tabId, backendNodeId, verb, force);
  if (!(await drawMark(tabId, backendNodeId, `agent: ${verb}`, p))) return p;
  await sleep(MARK_LEAD_MS);
  return aim(tabId, backendNodeId, verb, force);
}

/** How a click differs from a plain left one. */
interface ClickHow {
  button?: string;
  count?: number;
  /** Held keys, by the names in MODIFIERS. */
  modifiers?: string[];
  /** Click even if something is on top (Playwright's `force`). */
  force?: boolean;
}

/** A real mouse click at the element's centre. */
async function click(tabId: string, backendNodeId: number, how: ClickHow = {}): Promise<void> {
  const { button = "left", count = 1, modifiers: held = [], force } = how;
  const verb = button === "right" ? "right-click" : count === 2 ? "double-click" : "click";
  const { x, y } = await aimShown(tabId, backendNodeId, verb, force);
  const modifiers = held.reduce((bits, m) => bits | (MODIFIERS[m] ?? 0), 0);
  await sendInput(tabId, "Input.dispatchMouseEvent", [
    { type: "mouseMoved", x, y, modifiers },
    // A double click is two whole clicks, the second one counted 2.
    ...Array.from({ length: count }, (_, i) => {
      const at = { x, y, button, modifiers, clickCount: i + 1 };
      return [
        { type: "mousePressed", ...at },
        { type: "mouseReleased", ...at },
      ];
    }).flat(),
  ]);
}

/** Moves the mouse onto the element's centre (hover menus, tooltips). */
async function hover(tabId: string, backendNodeId: number): Promise<void> {
  const { x, y } = await aimShown(tabId, backendNodeId, "hover");
  await sendInput(tabId, "Input.dispatchMouseEvent", [{ type: "mouseMoved", x, y }]);
}

/** Mouse moves between two points, so drag libraries that wait for a movement threshold see one. */
export function dragPath(
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 5,
): { x: number; y: number }[] {
  return Array.from({ length: steps }, (_, i) => ({
    x: from.x + ((to.x - from.x) * (i + 1)) / steps,
    y: from.y + ((to.y - from.y) * (i + 1)) / steps,
  }));
}

/**
 * Press on `from`, move in steps, release on `to`. The drop target is checked
 * before anything is pressed (no scrolling once the button is down: that would
 * move the source out from under the pointer).
 */
async function drag(tabId: string, from: number, to: number): Promise<void> {
  await cdp(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId: to });
  const p = await aimShown(tabId, from, "drag");
  const q = await centre(tabId, to);
  const cover = await covering(tabId, to, q);
  if (cover) {
    const why = await hiddenWhy(tabId, to);
    if (why && why !== "gone") throw hiddenError(to, why);
    throw new Error(
      `Drop target e${to} is covered by ${cover} at its centre (or off screen with the source in view). Nothing was dragged.`,
    );
  }
  await drawMark(tabId, to, "agent: drop", q);
  const held = { button: "left", buttons: 1 };
  await sendInput(tabId, "Input.dispatchMouseEvent", [
    { type: "mouseMoved", ...p },
    { type: "mousePressed", ...p, ...held, clickCount: 1 },
    ...dragPath(p, q).map((m) => ({ type: "mouseMoved", ...m, ...held })),
    { type: "mouseReleased", ...q, ...held, clickCount: 1 },
  ]);
}

interface NavigationHistory {
  currentIndex: number;
  entries: { id: number; url: string; title?: string }[];
}

/**
 * The history entry back/forward goes to. Refuses one out of scope: the tab
 * would leave what the agent may use.
 */
export function historyTarget(
  h: NavigationHistory,
  dir: "back" | "forward",
  inScope: (url: string) => boolean,
): { id: number; url: string } {
  const entry = h.entries[h.currentIndex + (dir === "back" ? -1 : 1)];
  if (!entry) throw new Error(`Nothing to go ${dir} to in this tab's history.`);
  if (!inScope(entry.url)) {
    throw new Error(`Going ${dir} would leave your scope (${entry.url}). Nothing was done.`);
  }
  return entry;
}

async function goHistory(tabId: string, dir: "back" | "forward"): Promise<void> {
  const h = await cdp<NavigationHistory>(tabId, "Page.getNavigationHistory");
  const ws = host.tab(tabId)?.workspaceId ?? "";
  const entry = historyTarget(h, dir, (url) => host.canUse(url, ws));
  await cdp(tabId, "Page.navigateToHistoryEntry", { entryId: entry.id });
}

const SELECT_ALL = `function () {
  if (typeof this.select === "function") return this.select();
  const r = document.createRange();
  r.selectNodeContents(this);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}`;

/**
 * In-page: "" when `type` can put text in the element (a text-like input, a
 * textarea, contenteditable), else what it is ("a button", "an input of
 * type checkbox", "a <select>", "disabled", "read-only"). By tag name, not
 * instanceof, so it holds inside iframes too.
 */
export const TAKES_TEXT = `function () {
  if (this.isContentEditable) return "";
  const tag = (this.localName || "").toLowerCase();
  const field = () => this.disabled ? "disabled" : this.readOnly ? "read-only" : "";
  if (tag === "textarea") return field();
  if (tag === "input") {
    const t = (this.type || "text").toLowerCase();
    const none = ["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden"];
    return none.includes(t) ? "an input of type " + t : field();
  }
  if (tag === "select") return "a <select>";
  if (!tag) return "not an element";
  const role = this.getAttribute("role");
  if (tag === "button" || role === "button") return "a button";
  return "a <" + tag + ">" + (role ? " (role " + role + ")" : "") + " that isn't editable";
}`;

/**
 * In-page: sets an input whose value can't be typed as text (a date, a time, a
 * colour, a range) as its picker would. "" when done, null for any other
 * element, else why the browser wouldn't take the value. The prototype's
 * setter, so React sees the change.
 */
const SET_PICKED = `function (v) {
  const like = { date: "2026-12-31", time: "14:30", "datetime-local": "2026-12-31T14:30", month: "2026-12", week: "2026-W53", color: "#ff0000", range: "a number" };
  if (this.localName !== "input" || !(this.type in like)) return null;
  const was = this.value;
  const set = (x) => Object.getOwnPropertyDescriptor(this.ownerDocument.defaultView.HTMLInputElement.prototype, "value").set.call(this, x);
  set(v);
  if (v && (this.type === "range" ? Number(this.value) !== Number(v) : this.type === "color" ? this.value !== v.toLowerCase() : !this.value)) {
    const got = this.value;
    set(was);
    return "an input of type " + this.type + ", which doesn't take " + JSON.stringify(v) + (this.type === "range" ? " (nearest: " + got + ")" : " (write it like " + like[this.type] + ")");
  }
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return "";
}`;

/** Picks a <select>'s option by value or label (several, for a multiple one), firing the events frameworks listen for. */
const CHOOSE_OPTION = `function (want) {
  const opts = [...(this.options || [])];
  const picked = [];
  for (const v of [].concat(want)) {
    const o = opts.find((o) => o.value === v || o.label.trim() === v);
    if (!o) return "No option " + JSON.stringify(v) + ". Options: " + opts.map((o) => o.label.trim()).join(", ");
    picked.push(o);
  }
  if (this.multiple) for (const o of opts) o.selected = picked.includes(o);
  else if (picked.length > 1) return "This <select> takes one option, not " + picked.length + ".";
  else if (picked.length) this.value = picked[0].value;
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return "";
}`;

/**
 * In-page: why input can't reach the element though it's still in the page,
 * "" when nothing stops it, "gone" when it was removed. checkVisibility sees
 * display:none on any ancestor, shadow hosts included.
 */
export const HIDDEN = `function () {
  if (!this.isConnected) return "gone";
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el || !el.checkVisibility) return "";
  if (!el.checkVisibility()) return "display: none, on it or an ancestor";
  if (!el.checkVisibility({ visibilityProperty: true })) return "visibility: hidden";
  const r = el.getBoundingClientRect();
  return r.width && r.height ? "" : "zero size";
}`;

/** HIDDEN for a ref; "gone" when it can't even be resolved. */
async function hiddenWhy(tabId: string, backendNodeId: number): Promise<string> {
  return callOn(tabId, backendNodeId, HIDDEN).then(
    (v) => (typeof v === "string" ? v : ""),
    () => "gone",
  );
}

const hiddenError = (backendNodeId: number, why: string) =>
  new Error(
    `e${backendNodeId} is hidden (${why}): it's in the page, but input can't reach it. Nothing was done. Do what shows it first, or wait_for its text.`,
  );

/**
 * WebView2 reports every CDP error as E_INVALIDARG, dropping CDP's own
 * message. For an element-scoped call that means the node is gone
 * (re-render, navigation, reload), hidden (display:none has no box to aim
 * at), or refused the action (focus on something that takes none), so ask
 * the page which. Gone: the agent gets the current page instead. Any other
 * error is passed on.
 */
async function rethrowStale(
  tab: AgentTab,
  ref: number | null,
  err: unknown,
  to: number | null = null,
  action = "",
): Promise<never> {
  const msg = err instanceof Error ? err.message : String(err);
  if (
    ref != null &&
    /0x80070057|no node|could not find node|layout object|content quads|not focusable|detached/i.test(
      msg,
    )
  ) {
    const ids = to == null ? [ref] : [ref, to];
    const whys = await Promise.all(ids.map((id) => hiddenWhy(tab.id, id)));
    const hidden = whys.findIndex((w) => w && w !== "gone");
    if (hidden >= 0) throw hiddenError(ids[hidden], whys[hidden]);
    if (!whys.includes("gone")) {
      const focus =
        action === "type" || action === "press" ? " Does it take focus (a text field)?" : "";
      throw new Error(
        `The browser refused ${action || "that"} on e${ref}, which is in the page and visible.${focus} Nothing was done.`,
      );
    }
    const fresh = await takePage(tab.id);
    snapshots.set(view(tab), fresh);
    const which = to == null ? `e${ref}` : `e${ref} or e${to}`;
    throw new Error(
      `Stale ref ${which}: that element is gone. Current page:\n${await showPage(tab, fresh.compact)}`,
    );
  }
  throw err;
}

/**
 * The file input a ref stands for: the element itself, the input a <label>
 * is for, or the one inside it (a styled drop zone); the input itself is often
 * hidden, so it has no ref of its own. Otherwise what the element is instead.
 */
const FILE_INPUT = `function () {
  const isFile = (e) => e instanceof HTMLInputElement && e.type === "file";
  if (isFile(this)) return this;
  if (isFile(this.control)) return this.control;
  const inner = this.querySelector ? this.querySelector('input[type="file"]') : null;
  if (inner) return inner;
  const tag = this.tagName ? this.tagName.toLowerCase() : "not an element";
  return tag + (typeof this.type === "string" && this.type ? "[type=" + this.type + "]" : "");
}`;

/** Sets an <input type=file>'s files, as a picked file would; the page gets its input and change events. */
async function upload(tabId: string, backendNodeId: number, files: string[]): Promise<void> {
  const { object } = await cdp<{ object: { objectId: string } }>(tabId, "DOM.resolveNode", {
    backendNodeId,
  });
  const { result } = await cdp<{
    result: { type: string; value?: unknown; objectId?: string };
  }>(tabId, "Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: FILE_INPUT,
  });
  if (result.type === "string" || !result.objectId) {
    throw new Error(
      `e${backendNodeId} is ${String(result.value)}: not a file input (<input type=file>), and it holds none. Nothing was uploaded.`,
    );
  }
  const input = result.objectId;
  if (files.length > 1) {
    const multiple = await cdp<{ result: { value?: unknown } }>(
      tabId,
      "Runtime.callFunctionOn",
      {
        objectId: input,
        functionDeclaration: "function () { return this.multiple; }",
        returnByValue: true,
      },
    );
    if (!multiple.result.value) {
      throw new Error(
        `e${backendNodeId} takes one file (no multiple attribute), not ${files.length}. Nothing was uploaded.`,
      );
    }
  }
  try {
    await cdp(tabId, "DOM.setFileInputFiles", { files, objectId: input });
  } catch {
    throw new Error("The browser refused the files. Check that each path is a file that exists.");
  }
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** accept/dismiss: answers the open dialog, then reports what the page did next. */
async function answerDialog(tab: Tab, accept: boolean, text: string): Promise<string> {
  const d = dialogs.get(tab.id);
  if (!d) throw new Error("No dialog is open in this tab.");
  const urlBefore = (host.tab(tab.id) ?? tab).url;
  const mark = actionMark();
  await cdp(tab.id, "Page.handleJavaScriptDialog", {
    accept,
    ...(d.type === "prompt" && accept ? { promptText: text } : {}),
  });
  dialogs.delete(tab.id);
  const did = `${accept ? "Accepted" : "Dismissed"} the ${d.type} dialog "${d.message}"`;
  return [did, ...(await consequences(tab, urlBefore, mark))].join("\n");
}

/** One `act` action, checked before anything touches the page. */
interface Step {
  action: string;
  text: string;
  ref: number | null;
  to: number | null;
  files: string[];
  how?: ClickHow;
  /** Options for a multiple <select> (`text` names one). */
  values?: string[];
}

/** Clicks with a name of their own in `act`. */
const CLICKS: Record<string, ClickHow> = {
  click: {},
  dblclick: { count: 2 },
  rightclick: { button: "right" },
};
const ACTIONS = [
  ...Object.keys(CLICKS),
  "hover",
  "drag",
  "type",
  "select",
  "press",
  "upload",
  "back",
  "forward",
  "accept",
  "dismiss",
];
const MAX_STEPS = 10;
const isAnswer = (s: Step) => s.action === "accept" || s.action === "dismiss";

function parseStep(a: Args): Step {
  const action = String(a.action ?? "");
  if (!ACTIONS.includes(action)) {
    throw new Error(`Unknown action "${action}". Use ${ACTIONS.join(", ")}.`);
  }
  const noRef =
    action === "back" ||
    action === "forward" ||
    action === "accept" ||
    action === "dismiss" ||
    (action === "press" && a.ref == null);
  return {
    action,
    text: typeof a.text === "string" ? a.text : "",
    ref: noRef ? null : parseRef(a.ref),
    to: action === "drag" ? parseRef(a.to) : null,
    files: action === "upload" ? uploadPaths(a.files) : [],
    how: CLICKS[action],
  };
}

/** Does one step and says what it did; the caller reports what it caused. */
async function doStep(tab: Tab, st: Step, labelOf: (r: number | null) => string): Promise<string> {
  const { action, text, ref, to, files } = st;
  if (isAnswer(st)) {
    const d = dialogs.get(tab.id);
    if (!d) throw new Error("No dialog is open in this tab.");
    const accept = action === "accept";
    await cdp(tab.id, "Page.handleJavaScriptDialog", {
      accept,
      ...(d.type === "prompt" && accept ? { promptText: text } : {}),
    });
    dialogs.delete(tab.id);
    return `${accept ? "Accepted" : "Dismissed"} the ${d.type} dialog "${d.message}"`;
  }
  const label = labelOf(ref);
  try {
    if (action === "type") {
      // insertText into something that takes no text does nothing, and the
      // reply would still say "Typed".
      const not = await callOn(tab.id, ref as number, TAKES_TEXT);
      if (not) {
        const hint = String(not).includes("select") ? " Use action=select." : "";
        throw new Error(
          `e${ref} is ${not}, so type can't put text in it. Nothing was done.${hint}`,
        );
      }
    }
    // Mouse actions mark their element as they aim (aimShown).
    if (ref != null && ["type", "select", "press", "upload"].includes(action)) {
      await showMark(tab.id, ref, `agent: ${action === "press" ? `press ${text}` : action}`);
    }
    if (action in CLICKS) {
      await click(tab.id, ref as number, st.how);
    } else if (action === "hover") {
      await hover(tab.id, ref as number);
    } else if (action === "drag") {
      await drag(tab.id, ref as number, to as number);
    } else if (action === "back" || action === "forward") {
      await goHistory(tab.id, action);
    } else if (action === "type") {
      const not = await callOn(tab.id, ref as number, SET_PICKED, text);
      if (not) throw new Error(`e${ref} is ${not}. Nothing was done.`);
      if (not !== "") {
        await cdp(tab.id, "DOM.focus", { backendNodeId: ref });
        await callOn(tab.id, ref as number, SELECT_ALL);
        // insertText replaces the selection; with nothing to insert, delete it.
        if (text) await cdp(tab.id, "Input.insertText", { text });
        else await pressKey(tab.id, "Backspace");
      }
    } else if (action === "select") {
      const err = await callOn(tab.id, ref as number, CHOOSE_OPTION, st.values ?? text);
      if (err) throw new Error(String(err));
    } else if (action === "press") {
      if (ref != null) await cdp(tab.id, "DOM.focus", { backendNodeId: ref });
      await pressKey(tab.id, text);
    } else if (action === "upload") {
      await upload(tab.id, ref as number, files);
    }
  } catch (err) {
    await rethrowStale(tab, ref, err, to, action);
  }
  return action === "type"
    ? `Typed ${JSON.stringify(text)} into ${label}`
    : action === "select"
      ? `Selected ${JSON.stringify(text)} in ${label}`
      : action === "press"
        ? `Pressed ${text}${label ? ` in ${label}` : ""}`
        : action === "hover"
          ? `Hovered ${label}`
          : action === "drag"
            ? `Dragged ${label} onto ${labelOf(to)}`
            : action === "upload"
              ? `Attached ${files.map(baseName).join(", ")} to ${label}`
              : action === "back" || action === "forward"
                ? `Went ${action}`
                : `${action === "dblclick" ? "Double-clicked" : action === "rightclick" ? "Right-clicked" : "Clicked"} ${label}`;
}

/** Per tab, refs the developer flagged: they can be elements the outline leaves out (a clickable div). */
const flaggedRefs = new Map<string, Set<number>>();

const inPage = (seen: Seen | undefined, r: number) => !!seen?.full.includes(`[e${r}]`);

/**
 * The tab's page, once every ref a call names is in it (or was flagged by
 * the developer). A ref missing from the last snapshot gets one fresh look,
 * then a reason, before anything is touched: hidden, gone, or not in the
 * outline at all. Without this, a ref from an older page could name an
 * unrelated node (ids restart with the renderer) and the click would land
 * on it.
 */
async function knownRefs(
  tab: AgentTab,
  refs: number[],
): Promise<{ seen: Seen | undefined; moved: Map<number, number> }> {
  const flagged = flaggedRefs.get(tab.id);
  const moved = new Map<number, number>();
  const ok = (seen: Seen | undefined, r: number) => inPage(seen, r) || !!flagged?.has(r);
  const old = snapshots.get(view(tab));
  if (refs.every((r) => ok(old, r))) return { seen: old, moved };
  const known = new Map(shownNames.get(view(tab)));
  const seen = await takePage(tab.id);
  snapshots.set(view(tab), seen);
  // A page that redraws on every change (Streamlit, a re-rendered list)
  // replaces its elements, and their refs with them. The one element on the
  // new page with the same role and name is the one the agent meant; with
  // several, or none, it's not ours to guess.
  // One that's only hidden is still the agent's element: that's reported below.
  for (const r of refs) {
    if (ok(seen, r)) continue;
    const name = known.get(r);
    const now = name == null ? null : refNamed(seen.full, name);
    if (now == null) continue;
    const why = await hiddenWhy(tab.id, r);
    if (!why || why === "gone") moved.set(r, now);
  }
  const missing = refs.find((r) => !ok(seen, r) && !moved.has(r));
  if (missing == null) return { seen, moved };
  const why = await hiddenWhy(tab.id, missing);
  if (why && why !== "gone") throw hiddenError(missing, why);
  const page = await showPage(tab, seen.compact);
  const several = severalLike(tab, missing);
  if (several) throw new Error(`${several} Current page:\n${page}`);
  throw new Error(
    why === "gone"
      ? `Stale ref e${missing}: that element is gone. Current page:\n${page}`
      : `e${missing} isn't in the page's outline: it's from an older page, or not something to act on. Nothing was done. Use a ref from this page:\n${page}`,
  );
}

/**
 * One action, or `steps`: several in order in one call (click, type, press
 * Enter; click then accept the confirm), so a known sequence costs one model
 * turn instead of one per action. Settles between steps; a dialog a step opens
 * is answered only if the next step is accept/dismiss, else the batch stops
 * there. The reply is every step's line, then what they caused together; a
 * failing step ends the batch with what the page looks like at that point.
 */
async function actTool(args: Args): Promise<string> {
  const tab = tabOf(args);
  const batch = Array.isArray(args.steps);
  // With steps, a stray top-level action (agents sometimes send both) is
  // ignored rather than refused: the steps say what to do.
  const raw = batch ? (args.steps as unknown[]) : [args];
  if (!raw.length || raw.length > MAX_STEPS) {
    throw new Error(`steps takes 1 to ${MAX_STEPS} actions.`);
  }
  const steps = raw.map((r, i) => {
    try {
      return parseStep((r ?? {}) as Args);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(batch ? `Step ${i + 1}: ${msg} Nothing was done.` : msg);
    }
  });
  // Answering a dialog: the page is paused, so no snapshot (it can't be read).
  if (steps.length === 1 && isAnswer(steps[0])) {
    return answerDialog(tab, steps[0].action === "accept", steps[0].text);
  }
  await showTab(tab);
  if (!snapshots.has(view(tab)) && !dialogs.has(tab.id)) {
    snapshots.set(view(tab), await takePage(tab.id));
  }
  // A paused page (dialog) can't be read; its steps are answers anyway.
  // Only the first step's refs are checked now: a later step's element may
  // only appear once an earlier one ran (click a tab, then a button on it),
  // so each is checked just before its step.
  const refsOf = (s: Step) => [s.ref, s.to].filter((r): r is number => r != null);
  const { seen: before, moved } = dialogs.has(tab.id)
    ? { seen: snapshots.get(view(tab)), moved: new Map<number, number>() }
    : await knownRefs(tab, refsOf(steps[0]));
  // The latest look at the page names refs best: a step may have redrawn it.
  // Without its value, which is the one from before the step ("Typed "hi"
  // into textbox "Note" value=""" read as if the typing hadn't happened).
  const labelOf = (r: number | null) =>
    r == null
      ? ""
      : ([snapshots.get(view(tab))?.full, before?.full]
          .map((t) => t?.split("\n").find((l) => l.includes(`[e${r}]`)))
          .find(Boolean)
          ?.trim()
          .replace(/ value="(?:[^"\\]|\\.)*"/, "") ?? `e${r}`);
  const swap = (r: number | null) => (r == null ? r : (moved.get(r) ?? r));
  const notes = [...moved].map(
    ([was, now]) => `e${was} was redrawn; used ${labelOf(now)}, the only element like it now.`,
  );
  for (const st of steps) {
    st.ref = swap(st.ref);
    st.to = swap(st.to);
  }
  const urlBefore = (host.tab(tab.id) ?? tab).url;
  const mark = actionMark();
  const did: string[] = [];
  for (const [i, st] of steps.entries()) {
    if (i > 0) {
      if (dialogs.has(tab.id) && !isAnswer(st)) {
        did.push(`Stopped before step ${i + 1}: a dialog is open.`);
        break;
      }
      if (!dialogs.has(tab.id)) await settle(tab.id);
    }
    try {
      if (i > 0 && !dialogs.has(tab.id) && refsOf(st).length) {
        const later = await knownRefs(tab, refsOf(st));
        for (const [was, now] of later.moved) {
          notes.push(`e${was} was redrawn by an earlier step; used ${labelOf(now)}.`);
        }
        st.ref = st.ref == null ? null : (later.moved.get(st.ref) ?? st.ref);
        st.to = st.to == null ? null : (later.moved.get(st.to) ?? st.to);
      }
      did.push(await doStep(tab, st, labelOf));
    } catch (err) {
      // An earlier step redrew the page: the element it now has with the
      // same role and name, if there's exactly one, once.
      const now = redrawn(tab, st.ref, err);
      if (now != null) {
        notes.push(`e${st.ref} was redrawn by an earlier step; used ${labelOf(now)}.`);
        st.ref = now;
        did.push(await doStep(tab, st, labelOf));
        continue;
      }
      let msg = err instanceof Error ? err.message : String(err);
      // "Gone" undersells it when the redraw made several of it.
      const several = msg.startsWith("Stale ref") ? severalLike(tab, st.ref) : null;
      if (several) msg = msg.replace(/^Stale ref e\d+: that element is gone\./, several);
      if (!batch) throw several ? new Error(msg) : err;
      const page = await consequences(tab, urlBefore, mark).catch(() => []);
      throw new Error(
        [...notes, ...did, `Step ${i + 1} (${st.action}) failed: ${msg}`, ...page].join("\n"),
      );
    }
  }
  return [...notes, ...did, ...(await consequences(tab, urlBefore, mark))].join("\n");
}

/**
 * For a ref whose element the page redrew into several with the same role and
 * name: why none was picked, and their refs. Null if that isn't the case.
 */
function severalLike(tab: AgentTab, ref: number | null): string | null {
  const name = ref == null ? undefined : shownNames.get(view(tab))?.get(ref);
  const seen = snapshots.get(view(tab));
  if (name == null || !seen) return null;
  const twins = refNames(seen.full)
    .filter(([, n]) => n === name)
    .map(([r]) => `e${r}`);
  return twins.length > 1
    ? `e${ref} was redrawn, and the page now has ${twins.length} elements like ${name} (${twins.join(", ")}), so it isn't clear which one you meant. Nothing was done: use one of their refs.`
    : null;
}

/**
 * After a step failed with "Stale ref" (which stores the page as it is now):
 * the ref of the one element on it with the role and name `ref` was shown
 * with, or null.
 */
function redrawn(tab: AgentTab, ref: number | null, err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  if (ref == null || !msg.startsWith("Stale ref")) return null;
  const name = shownNames.get(view(tab))?.get(ref);
  if (name == null) return null;
  const now = refNamed(snapshots.get(view(tab))?.full ?? "", name);
  return now === ref ? null : now;
}

/**
 * A failed script's "Sent before it failed" line: without `since`, the mark
 * (the newest write's number); with it, the writes after it on tabs in scope.
 */
function pageWrites(args: Args): string {
  const writes = host.writes();
  const last = writes[writes.length - 1]?.n ?? 0;
  if (typeof args.since !== "number") return JSON.stringify({ last });
  const since = args.since;
  const tabs = new Set(scopedTabs().map((t) => t.id));
  const list = writes
    .filter((w) => w.n > since && tabs.has(w.tabId))
    .map(({ method, url, status, mocked }) => ({ method, url, status, mocked }));
  return JSON.stringify({ last, list });
}

/** Why the tab shows the browser's own error page instead of a site ("ERR_CONNECTION_REFUSED"); "" when it doesn't. */
async function loadFailure(tabId: string): Promise<string> {
  const r = await cdp<Evaluated>(tabId, "Runtime.evaluate", {
      expression: `location.protocol === "chrome-error:" ? (/(?:ERR|DNS)_[A-Z0-9_]+|HTTP ERROR \\d+/.exec(document.body ? document.body.innerText : "") || ["the browser showed its error page"])[0] : ""`,
      returnByValue: true,
    })
    .catch(() => null);
  return typeof r?.result?.value === "string" ? r.result.value : "";
}
const serverHint = (url: string) => (isLoopbackUrl(url) ? " Is the dev server running?" : "");

/**
 * The status the page's own document came back with (null if it wasn't
 * recorded: a cached page, a service worker). Throws when there was no
 * response at all, as Playwright's goto does: a dead server is not a page.
 */
async function documentStatus(tabId: string, asked: string): Promise<number | null> {
  // Where a redirect ended, or (on an error page) what was asked for.
  const at = [host.tab(tabId)?.url ?? "", asked].map(requestKey);
  const row = host
    .networkRows(tabId)
    .filter((n) => n.resourceType === "document" && at.includes(requestKey(n.url)))
    .pop();
  if (row) return row.statusCode;
  const failed = await loadFailure(tabId);
  if (failed) throw new Error(`Couldn't load ${asked}: ${failed}.${serverHint(asked)}`);
  return null;
}

/** The URL `open` was asked for, scheme added; empty if none was given. */
function openUrl(args: Args): string {
  const raw = typeof args.url === "string" ? args.url.trim() : "";
  if (!raw) return "";
  return /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
}

async function openTool(args: Args): Promise<string> {
  const url = openUrl(args);
  if (!url || !host.canUse(url, host.activeScope())) {
    throw new Error(`open only takes URLs in your scope: ${host.scope}.`);
  }
  const existing = scopedTabs().find((t) => t.url === url);
  const id = existing?.id ?? host.openTab(url);
  if (!existing) markAgentOpened(id);
  const tab: AgentTab = { ...openedTab(id), client: clientOf(args) };
  await showTab(tab);
  // Agents call `open` again to look at a fix, expecting a fresh load (as a
  // navigate would give). A tab the agent opened is reloaded; the developer's
  // own tab isn't, since that would lose what they typed, so the reply says so.
  // Without either, agents tested the old script and chased a fixed bug for
  // several turns (benchmark, 2026-11-09).
  const reload = !!existing && isAgentOpened(id);
  if (reload) {
    newProblems(tab);
    await host.reload(id);
  }
  // A fresh page: report it whole, not as a diff against an old visit.
  snapshots.delete(view(tab));
  const lines = await consequences(tab, url);
  const failed = await loadFailure(id);
  if (failed) lines.unshift(`Couldn't load it: ${failed}.${serverHint(url)}`);
  // The header already says where the page is; "Navigated to" would only
  // echo a redirect or a trailing slash.
  return [
    header(host.tab(id) ?? tab),
    ...(reload ? ["Reloaded: it was already open."] : []),
    ...(existing && !reload
      ? [
          "Switched to the developer's open tab without reloading it. After a code change, use check reload=true.",
        ]
      : []),
    ...lines.filter((l) => !l.startsWith("Navigated to ")),
  ].join("\n");
}

/** Severity order for `errors level=…`: each level includes the ones before it. */
const LEVELS = ["error", "warning", "info", "log"] as const;

function errorsTool(args: Args): string {
  const tab = tabOf(args);
  const level = args.level ?? (args.warnings ? "warning" : "error");
  const rank = LEVELS.indexOf(level as (typeof LEVELS)[number]);
  if (rank < 0) throw new Error(`level must be one of ${LEVELS.join(", ")}.`);
  const entries = host.consoleEntries(tab.id);
  const warnings = entries.filter((e) => e.level === "warning");
  const logs = host.consoleLogs(tab.id).filter((e) => rank >= LEVELS.indexOf(e.level));
  const older = logs.length - MAX_ROWS;
  const logLines = logs
    .slice(-MAX_ROWS)
    .map((e) =>
      e.level === "info" ? consoleLine(e).replace(/^ {2}/, "  info: ") : consoleLine(e),
    );
  const body = [
    ...problemReport(tab, false),
    ...(rank >= 1 ? section("warnings", warnings.map(consoleLine)) : []),
    ...(rank >= 2 ? section(rank === 3 ? "log/info messages" : "info messages", logLines) : []),
    older > 0 ? `(${older} older messages not shown)` : "",
  ].filter(Boolean);
  return [
    header(tab),
    ...(body.length ? body : ["No errors or failed requests recorded."]),
    rank === 0 && warnings.length
      ? `(${warnings.length} warnings hidden; pass level="warning")`
      : "",
    rank >= 2 && !logs.length
      ? "(No log/info messages. They are recorded only while an agent is connected, so reload to see the page's startup output.)"
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function requestDetail(tab: Tab, entry: NetworkLogEntry): Promise<string> {
  const n = await host.withBody(entry);
  const body = n.bodyEvicted
    ? "(body dropped to save memory; only the 50 newest response bodies are kept)"
    : n.body
      ? await inlineOrFile(n.body, `body-${shortId(tab)}-${n.id}`, { chars: MAX_BODY })
      : "(empty)";
  return [
    `${n.method} ${n.statusCode} ${n.reasonPhrase} ${n.url}`.trim(),
    `${n.resourceType}, ${n.durationMs}ms${n.mocked ? ", served by a ZYNLEX mock" : ""}${n.bodyTruncated ? ", body capped at 64 KB" : ""}`,
    // What the app sent: half of every "the API says 400" question.
    n.requestBody ? `Sent: ${cut(n.requestBody, 1000)}` : "",
    "Response headers:",
    ...n.headers.map(([k, v]) => `  ${k}: ${v}`),
    "Body:",
    body,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Whitespace collapsed, cut at `max` with the full length noted. */
const oneLine = (text: string, max: number) => {
  const t = text.replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max)}… (${t.length} chars)` : t;
};

/** `  ws-3 open ws://localhost:5173/live ↑2 ↓14`, plus its last error. */
function socketLine(s: SocketLog): string {
  const err = s.state === "error" && s.error ? `: ${oneLine(s.error, 120)}` : "";
  return `  ${s.id} ${s.state}${err} ${s.url || "(url not seen)"} ↑${s.sent} ↓${s.received}`;
}

/** Frames shown for one socket, newest last; `all` gives every frame kept. */
const FRAMES_SHOWN = 20;
const MAX_FRAME_CHARS = 300;

/** One socket's latest frames, oldest first, each with how long ago. */
function socketDetail(s: SocketLog, now: number, all = false): string {
  const frames = all ? s.frames : s.frames.slice(-FRAMES_SHOWN);
  const total = s.sent + s.received;
  const more =
    total > frames.length
      ? `Last ${frames.length} of ${total} frames${all ? "" : `; all=true shows the last ${MAX_WS_FRAMES}`}.`
      : "";
  return [
    socketLine(s).trim(),
    ...frames.map(
      (f) =>
        `  ${f.dir === "sent" ? "↑" : "↓"} ${Math.round((now - f.at) / 1000)}s ago ${oneLine(f.data, MAX_FRAME_CHARS)}`,
    ),
    frames.length ? "" : "  No frames yet.",
    more,
  ]
    .filter(Boolean)
    .join("\n");
}

const lostLine = (e: ConsoleEntry) =>
  `  ${statusOf(e.text)} ${listUrl(e.url)}${e.count > 1 ? ` ×${e.count}` : ""}`;

async function networkTool(args: Args): Promise<string> {
  const tab = tabOf(args);
  const rows = host.networkRows(tab.id);
  const sockets = host.sockets(tab.id);
  if (typeof args.id === "string" && args.id) {
    const ws = sockets.find((s) => s.id === args.id);
    if (ws) return `${header(tab)}\n${socketDetail(ws, Date.now(), !!args.all)}`;
    const hit = rows.find((n) => n.id === args.id);
    if (!hit) throw new Error(`No request ${args.id} in this tab.`);
    return requestDetail(tab, hit);
  }
  const match = typeof args.match === "string" ? args.match.toLowerCase() : "";
  // A request that got no response (refused, blocked, CORS) is no row: only the console has it.
  const lost = host
    .consoleEntries(tab.id)
    .filter((e) => isLostRequest(e) && (!match || e.url.toLowerCase().includes(match)));
  if (!rows.length && !sockets.length && !lost.length) {
    return `${header(tab)}\nNo requests recorded. Capture starts when an agent connects; requests the page made before that aren't here (failed ones are, in errors).`;
  }
  const shown = rows.filter(
    (n) =>
      (args.all || !ASSET_TYPES.has(n.resourceType)) &&
      (!args.failed || isFailedRow(n)) &&
      (!match || n.url.toLowerCase().includes(match)),
  );
  const ws = sockets.filter(
    (s) => (!args.failed || s.state === "error") && (!match || s.url.toLowerCase().includes(match)),
  );
  const rest = shown.length - MAX_ROWS;
  return [
    header(tab),
    ...(shown.length
      ? shown.slice(-MAX_ROWS).map(netLine)
      : lost.length
        ? []
        : ["No matching requests."]),
    rest > 0 ? `(${rest} older not shown; narrow with match)` : "",
    shown.length || !lost.length
      ? "id method status time type url. Pass id for headers and body."
      : "",
    ...(lost.length ? ["No response:", ...lost.slice(-MAX_ROWS).map(lostLine)] : []),
    ...(ws.length
      ? ["WebSockets (↑ sent, ↓ received; pass id for the frames):", ...ws.map(socketLine)]
      : []),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Emulates a device (or a plain width×height) in a tab through CDP, the same
 * overrides the Viewport panel uses: size and pixel ratio, mobile, touch, and
 * the device's user agent. The page lays out at that size inside the tab, so
 * the developer sees it too. `reset` clears all of it.
 */
/** Ends a tab's device emulation: user agent, touch, then (as when applying) the size last. */
async function unemulate(tabId: string): Promise<void> {
  const current = emulated.get(tabId);
  if (!current) return;
  await cdp(tabId, "Emulation.setUserAgentOverride", { userAgent: current.originalUa });
  await cdp(tabId, "Emulation.setTouchEmulationEnabled", { enabled: false });
  await cdp(tabId, "Emulation.clearDeviceMetricsOverride");
  emulated.delete(tabId);
}

/**
 * Per agent, the tabs its scripts sized with setViewportSize. The size comes
 * off when the script ends, so a later run (or the developer) doesn't find
 * the tab still at phone size.
 */
const scriptSized = new Map<number, Set<string>>();

/** What a script put on a tab with addInitScript, route.abort and emulateMedia. */
interface ScriptSetup {
  init: string[];
  /** URLPattern strings (Network.setBlockedURLs). */
  block: string[];
  media: { media: string; features: Record<string, string> } | null;
}
/** Per agent and tab, what its script set up there: it comes off when the script ends. */
const scriptSetups = new Map<
  number,
  Map<string, { ids: string[]; block: boolean; media: boolean }>
>();

/** Makes `setup` the tab's whole script setup, replacing the last one; null takes it off. */
async function applySetup(tabId: string, client: number, setup: ScriptSetup | null): Promise<void> {
  const mine = scriptSetups.get(client) ?? new Map();
  scriptSetups.set(client, mine);
  const was = mine.get(tabId) ?? { ids: [], block: false, media: false };
  const now = { ids: [] as string[], block: !!setup?.block.length, media: !!setup?.media };
  mine.set(tabId, now);
  for (const identifier of was.ids) {
    // Gone already if the tab's webview was made anew since: nothing to remove.
    await cdp(tabId, "Page.removeScriptToEvaluateOnNewDocument", { identifier })
      .catch(() => {});
  }
  for (const source of setup?.init ?? []) {
    const r = await cdp<{ identifier: string }>(
      tabId,
      "Page.addScriptToEvaluateOnNewDocument",
      { source },
    );
    now.ids.push(r.identifier);
  }
  if (was.block || now.block) {
    // Not `urls`: those match anywhere in a URL, so /api/orders would block /api/orders/1 too.
    await cdp(tabId, "Network.setBlockedURLs", {
      urlPatterns: (setup?.block ?? []).map((urlPattern) => ({ urlPattern, block: true })),
    });
  }
  if (was.media || now.media) {
    const m = setup?.media;
    await cdp(tabId, "Emulation.setEmulatedMedia", {
      media: m?.media ?? "",
      features: Object.entries(m?.features ?? {}).map(([name, value]) => ({ name, value })),
    });
  }
}

/** Mocks a script's page.route added, per agent. */
const scriptMocks = new Map<number, { tab: HostTab; id: string }[]>();

/** Takes everything agent `client`'s script put on its tabs off again. */
async function endScript(client: number): Promise<void> {
  const sized = scriptSized.get(client) ?? [];
  const setups = scriptSetups.get(client)?.keys() ?? [];
  const mocks = scriptMocks.get(client) ?? [];
  scriptSized.delete(client);
  scriptMocks.delete(client);
  for (const id of sized) await unemulate(id).catch(() => {});
  for (const id of [...setups]) await applySetup(id, client, null).catch(() => {});
  scriptSetups.delete(client);
  for (const { tab, id } of mocks) {
    // Usually the script removed it itself.
    try {
      await host.mock(tab, { action: "remove", id });
    } catch {}
  }
}

/** The agents are gone, perhaps in the middle of a script. */
async function endAllScripts(): Promise<void> {
  const clients = [scriptSized, scriptSetups, scriptMocks].flatMap((m) => [...m.keys()]);
  for (const client of new Set(clients)) await endScript(client);
}

async function viewportTool(args: Args, quiet = false): Promise<string> {
  const tab = tabOf(args);
  await showTab(tab);
  const urlBefore = (host.tab(tab.id) ?? tab).url;
  const device = typeof args.device === "string" ? args.device.trim() : "";
  const current = emulated.get(tab.id);

  if (device.toLowerCase() === "reset") {
    if (!current) return `${header(tab)}\nNot emulating a device; nothing to reset.`;
    await unemulate(tab.id);
    return [`Back to the normal window size.`, ...(await consequences(tab, urlBefore))].join("\n");
  }

  let preset: DevicePreset | undefined;
  if (device) {
    preset = findDevice(device);
    if (!preset) {
      const names = host
        .devices()
        .map((d) => d.label)
        .join(", ");
      throw new Error(`No device "${device}". Devices: ${names}. Or pass width and height.`);
    }
  } else if (typeof args.width === "number" && typeof args.height === "number") {
    const narrow = args.width < 768;
    preset = {
      label: "custom",
      width: Math.round(args.width),
      height: Math.round(args.height),
      deviceScaleFactor: 1,
      category: narrow ? "mobile" : "laptop",
      mobile: narrow,
      touch: narrow,
    };
  } else {
    throw new Error('Pass a device (e.g. "iPhone 16"), or width and height, or device "reset".');
  }

  const originalUa =
    current?.originalUa ??
    String(
      (
        await cdp<{ result: { value?: unknown } }>(tab.id, "Runtime.evaluate", {
          expression: "navigator.userAgent",
          returnByValue: true,
        })
      ).result.value ?? "",
    );
  // User agent and touch before the size: the size change fires the page's
  // resize handlers, and they should already see the device they're on.
  await cdp(tab.id, "Emulation.setUserAgentOverride", {
    userAgent: preset.userAgent ?? originalUa,
  });
  await cdp(tab.id, "Emulation.setTouchEmulationEnabled", {
    enabled: preset.touch,
    ...(preset.touch ? { maxTouchPoints: 5 } : {}),
  });
  await cdp(tab.id, "Emulation.setDeviceMetricsOverride", {
    width: preset.width,
    height: preset.height,
    deviceScaleFactor: preset.deviceScaleFactor,
    mobile: preset.mobile,
  });
  // Without this, Chromium's mobile shrink-to-fit zooms out a page that
  // overflows (see docs/architecture.md, Viewport emulation).
  await cdp(tab.id, "Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  emulated.set(tab.id, { ...preset, originalUa });
  // A script's setViewportSize wants the size, not a report of the page.
  if (quiet) return "";
  const ua = preset.userAgent
    ? " Its user agent applies to requests from now on; reload (check reload=true) if the server sniffs it."
    : "";
  return [
    `Emulating ${preset.label}: ${preset.width}×${preset.height}${preset.mobile ? ", mobile" : ""}${preset.touch ? ", touch" : ""}.${ua}`,
    ...(await consequences(tab, urlBefore)),
  ].join("\n");
}

/** The parts of CDP's Page.getLayoutMetrics read here. */
interface LayoutMetrics {
  cssLayoutViewport?: { pageX: number; pageY: number };
  layoutViewport?: { pageX: number; pageY: number };
}

/**
 * In-page, for a whole-page shot of a page that doesn't scroll itself: the
 * largest element that scrolls on its own (a quarter of the window or more)
 * and its ancestors are let grow to their full height, fixed ones laid out in
 * the page, so the document is as tall as the content. Returns that element
 * as `tag.class`, "" if there's none; `__zynlexUngrow()` restores styles and
 * scroll positions.
 */
const GROW_SCROLLER = `(() => {
  const root = document.documentElement;
  if (root.scrollHeight > innerHeight + 1) return "";
  let best = null;
  let area = innerWidth * innerHeight * 0.25;
  for (const el of document.querySelectorAll("body *")) {
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const oy = getComputedStyle(el).overflowY;
    if (oy !== "auto" && oy !== "scroll") continue;
    const a = el.clientWidth * el.clientHeight;
    if (a >= area) { area = a; best = el; }
  }
  if (!best) return "";
  const saved = [];
  for (let el = best; el; el = el.parentElement) {
    saved.push([el, el.getAttribute("style"), el.scrollTop]);
    const pos = getComputedStyle(el).position;
    const s = el.style;
    s.setProperty("height", "auto", "important");
    s.setProperty("max-height", "none", "important");
    s.setProperty("overflow", "visible", "important");
    if (pos === "fixed") s.setProperty("position", "absolute", "important");
    if (pos === "fixed" || pos === "absolute") s.setProperty("bottom", "auto", "important");
  }
  window.__zynlexUngrow = () => {
    for (const [el, style] of saved) {
      if (style == null) el.removeAttribute("style"); else el.setAttribute("style", style);
    }
    for (const [el, , top] of saved) el.scrollTop = top;
    delete window.__zynlexUngrow;
  };
  const cls = typeof best.className === "string" ? best.className.trim().split(/\\s+/)[0] : "";
  return best.tagName.toLowerCase() + (best.id ? "#" + best.id : cls ? "." + cls : "");
})()`;

/** The visible area, the whole page (`full`), or one element (`ref`), as a PNG in %TEMP%\zynlex-agent. */
async function screenshotTool(args: Args): Promise<string> {
  const tab = tabOf(args);
  // The agent wants the page, not its own action marks. ponytail: top document only.
  await cdp(tab.id, "Runtime.evaluate", {
      expression: `document.querySelectorAll("zynlex-agent-mark").forEach((m) => m.remove())`,
    })
    .catch(() => {});
  if (args.ref == null && !args.full) {
    const path = await host.screenshot(tab.id);
    return `${header(tab)}\nSaved ${path}${await pixelScale(tab.id)}`;
  }
  if (args.ref == null) {
    // An app that scrolls inside its own container (Streamlit, dashboards)
    // has a page no taller than the window: let that container grow for the
    // shot, then put everything back.
    const grown = await cdp<Evaluated>(tab.id, "Runtime.evaluate", {
        expression: GROW_SCROLLER,
        returnByValue: true,
      })
      .catch(() => null);
    const inner = typeof grown?.result.value === "string" ? grown.result.value : "";
    try {
      const path = await host.screenshot(tab.id, { full: true });
      const whole = inner ? `, with all of ${inner}, which scrolls on its own` : "";
      return `${header(tab)}\nSaved ${path} (whole page${whole})${await pixelScale(tab.id)}`;
    } finally {
      if (inner) {
        await cdp(tab.id, "Runtime.evaluate", {
            expression: "window.__zynlexUngrow?.()",
          })
          .catch(() => {});
      }
    }
  }
  if (args.full) throw new Error("Pass ref or full, not both.");
  const ref = parseRef(args.ref);
  let clip: ReturnType<typeof clipRect> = null;
  try {
    // Scrolled into view first, so lazy content in it has loaded and it's
    // laid out where the user would see it.
    await cdp(tab.id, "DOM.scrollIntoViewIfNeeded", { backendNodeId: ref });
    const { quads } = await cdp<{ quads: number[][] }>(tab.id, "DOM.getContentQuads", {
      backendNodeId: ref,
    });
    const m = await cdp<LayoutMetrics>(tab.id, "Page.getLayoutMetrics");
    const vp = m.cssLayoutViewport ?? m.layoutViewport;
    clip = clipRect(quads, { x: vp?.pageX ?? 0, y: vp?.pageY ?? 0 });
  } catch (err) {
    await rethrowStale(tab, ref, err);
  }
  if (!clip) throw new Error(`e${ref} has no box on screen (hidden or zero-size).`);
  const path = await host.screenshot(tab.id, { clip });
  return `${header(tab)}\nSaved ${path} (e${ref}, ${clip.width}×${clip.height})${await pixelScale(tab.id)}`;
}

/**
 * " Image pixels are page pixels × 1.25." when the display is scaled, or "":
 * screenshots are in device pixels, and an agent measuring a layout from one
 * otherwise reads every size 25% too big.
 */
async function pixelScale(tabId: string): Promise<string> {
  const r = await cdp<Evaluated>(tabId, "Runtime.evaluate", {
      expression: "devicePixelRatio",
      returnByValue: true,
    })
    .catch(() => null);
  const dpr = Number(r?.result.value);
  return dpr && dpr !== 1 ? ` Image pixels are page pixels × ${Math.round(dpr * 100) / 100}.` : "";
}

/** Longest `eval` result returned. */
const MAX_EVAL = 4000;
/** How long `eval` waits for its value (a promise that never settles would hang the agent). */
const EVAL_TIMEOUT = 10_000;
const EVAL_GROUP = "zynlex-agent-eval";

/** `text` cut to `max` chars, saying how much was dropped. */
export function cut(text: string, max: number): string {
  return text.length > max
    ? `${text.slice(0, max)}\n… (${text.length - max} more chars cut; return a smaller part)`
    : text;
}

interface RemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
}

/** A returned value as compact JSON; values JSON can't carry by their description. */
export function formatEvalValue(r: RemoteObject): string {
  if (r.type === "undefined") return "undefined";
  if (r.unserializableValue) return r.unserializableValue;
  if ("value" in r) return JSON.stringify(r.value) ?? String(r.value);
  return r.description ?? r.type;
}

type Evaluated = {
  result: RemoteObject & { objectId?: string };
  exceptionDetails?: { text: string; exception?: { description?: string } };
};

/**
 * Evaluates `expression` in the tab's page and reads its value, awaiting a
 * promise. DIALOG if a dialog opens first, null after EVAL_TIMEOUT.
 */
async function evaluateIn(
  tabId: string,
  expression: string,
  frame = 0,
): Promise<Evaluated | typeof DIALOG | null> {
  // replMode ignores awaitPromise, so a promise (an async body, fetch().then…)
  // came back as `{}`. Take a handle instead, await it if it's a promise, then
  // read the value.
  const call = async (): Promise<Evaluated> => {
    const r = await cdp<Evaluated>(
      tabId,
      "Runtime.evaluate",
      { expression, objectGroup: EVAL_GROUP, replMode: true, userGesture: true },
      frame,
    );
    const id = r.result.objectId;
    if (r.exceptionDetails || !id) return r;
    return r.result.subtype === "promise"
      ? cdp<Evaluated>(tabId, "Runtime.awaitPromise", {
          promiseObjectId: id,
          returnByValue: true,
        })
      : r.result.type === "function"
        ? r
        : cdp<Evaluated>(tabId, "Runtime.callFunctionOn", {
            objectId: id,
            functionDeclaration: "function () { return this; }",
            returnByValue: true,
          });
  };
  return Promise.race([orDialog(tabId, call()), sleep(EVAL_TIMEOUT).then(() => null)]).finally(
    () => {
      cdp(tabId, "Runtime.releaseObjectGroup", { objectGroup: EVAL_GROUP }).catch(() => {});
    },
  );
}

const threw = (ex: NonNullable<Evaluated["exceptionDetails"]>) =>
  `Threw: ${cut(ex.exception?.description ?? ex.text, MAX_EVAL)}`;

async function evalTool(args: Args): Promise<string> {
  const tab = tabOf(args);
  const code = typeof args.code === "string" ? args.code.trim() : "";
  if (!code)
    throw new Error("Pass code: a JS expression, or a function body that returns a value.");
  await showTab(tab);
  // As it is first (replMode allows top-level `await`). A `return` outside any
  // function doesn't even compile, so nothing ran: it's a function body then.
  // Searching the code for "return" instead took `(() => { return 1 })()` for one.
  let r = await evaluateIn(tab.id, code);
  if (
    r &&
    r !== DIALOG &&
    /Illegal return/.test(r.exceptionDetails?.exception?.description ?? "")
  ) {
    r = await evaluateIn(tab.id, `(async () => {\n${code}\n})()`);
  } else if (r && r !== DIALOG && !r.exceptionDetails && r.result.type === "function") {
    // `() => document.title`, as Playwright's evaluate takes it.
    r = await evaluateIn(tab.id, `(${code.replace(/;\s*$/, "")})()`);
  }
  if (r === DIALOG) return `${header(tab)}\n${dialogNote(tab.id)}`;
  if (r === null) {
    throw new Error(`No value after ${EVAL_TIMEOUT / 1000}s (a promise that never settles?).`);
  }
  if (r.exceptionDetails) throw new Error(threw(r.exceptionDetails));
  return cut(formatEvalValue(r.result), MAX_EVAL);
}

/** `page.goto` with no tab open: opens one, as `open` would, without returning the page. */
/** The origin `url` names (a path resolves against `base`); "" if it isn't a URL. */
function originOf(url: string, base: string): string {
  try {
    return new URL(/^[/.?#]/.test(url) ? url : openUrl({ url }), base).origin;
  } catch {
    return "";
  }
}

async function gotoNewTab(args: Args): Promise<string> {
  const url = openUrl(args);
  if (!url || !host.canUse(url, host.activeScope())) {
    throw new Error(`goto only takes URLs in your scope: ${host.scope}.`);
  }
  // With a setup (an init script, a blocked URL), the tab starts blank: it has
  // to be in place before the page's first request.
  const id = host.openTab(args.setup ? "about:blank" : url);
  markAgentOpened(id);
  const tab: AgentTab = { ...openedTab(id), client: clientOf(args) };
  await showTab(tab);
  if (args.setup) {
    await applySetup(id, clientOf(args), args.setup as ScriptSetup);
    await host.navigate(id, url);
  }
  await sleep(150);
  const unsettled = await settle(id);
  const now = host.tab(id)?.url ?? url;
  const dialog = dialogs.get(id) ?? null;
  const status = dialog ? null : await documentStatus(id, url);
  return JSON.stringify({ url: now, status, unsettled, dialog });
}

/** How long a `page` action waits for its selector to match (Playwright's auto-wait, shorter). */
const FIND_TIMEOUT = 10_000;

/** " On the page: …" (its visible controls), or "" if the page can't be read. */
async function pageHint(tabId: string, frame = 0): Promise<string> {
  try {
    const r = await cdp<Evaluated>(
      tabId,
      "Runtime.evaluate",
      { expression: HINT, returnByValue: true },
      frame,
    );
    const list = typeof r.result.value === "string" ? r.result.value : "";
    return list ? ` On the page: ${list}` : "";
  } catch {
    return "";
  }
}

/** The element a `page` action names, as a ref; waits for it to appear. */
async function findRef(
  tab: Tab,
  sel: string,
  nth: number | null,
  timeout = FIND_TIMEOUT,
): Promise<number> {
  const start = Date.now();
  let why = "none:0";
  let frame = 0;
  while (Date.now() - start < timeout) {
    if (dialogs.has(tab.id)) throw new Error(dialogNote(tab.id) ?? "A dialog is open.");
    let r: Evaluated;
    try {
      ({ r, frame } = await across(
        tab.id,
        (query) => findExpression(sel, nth, query),
        (expression, f) =>
          cdp<Evaluated>(
            tab.id,
            "Runtime.evaluate",
            { expression, objectGroup: EVAL_GROUP },
            f,
          ),
        (got) => got.exceptionDetails?.exception?.description,
      ));
    } catch (err) {
      if (err instanceof FrameRefused) throw err;
      // Mid-navigation: the next try reads the new document.
      await sleep(100);
      continue;
    }
    if (r.exceptionDetails) {
      throw new Error(`Bad selector ${JSON.stringify(sel)}: ${threw(r.exceptionDetails).split("\n")[0]}`);
    }
    if (r.result.subtype === "node" && r.result.objectId) {
      const { node } = await cdp<{ node: { backendNodeId: number } }>(
        tab.id,
        "DOM.describeNode",
        { objectId: r.result.objectId },
      );
      return node.backendNodeId;
    }
    why = String(r.result.value ?? why);
    // Several matches won't become one by waiting.
    if (why.startsWith("strict:")) break;
    await sleep(100);
  }
  throw new Error(findError(sel, why) + (why.startsWith("none") ? await pageHint(tab.id, frame) : ""));
}

/** In-page: "" when the element can take input now, else "hidden (why)", "disabled" or "gone". */
const NOT_READY = `function (o) {
  const h = o.seen ? (${HIDDEN}).call(this) : "";
  if (h === "gone") return h;
  if (h) return "hidden (" + h + ")";
  return o.enabled && (this.matches(":disabled") || this.closest('[aria-disabled="true"]')) ? "disabled" : "";
}`;
/** How long an element that's there may stay hidden or disabled, and one that's covered or missing an option may stay so. */
const READY_TIMEOUT = 5000;
const CLEAR_TIMEOUT = 3000;

/**
 * Finds the element and runs `act` on it once it can take the action, as
 * Playwright does: a button that's still disabled, a dialog fading in, an
 * overlay fading out or a list being redrawn is waited for, not failed on
 * (or clicked while disabled, which does nothing and looks like success).
 */
async function whenReady(
  tab: Tab,
  sel: string,
  nth: number | null,
  action: string,
  timeout: number | undefined,
  force: boolean,
  act: (ref: number) => Promise<void>,
): Promise<void> {
  const start = Date.now();
  const past = (limit: number) => Date.now() - start >= (timeout ?? limit);
  // A file input or a native select behind a styled one is hidden for good, and works.
  const need = {
    seen: !force && ["click", "hover", "type", "drag"].includes(action),
    enabled: !force && ["click", "type", "select"].includes(action),
  };
  for (;;) {
    const ref = await findRef(tab, sel, nth, timeout);
    const why = await callOn(tab.id, ref, NOT_READY, need).then(
      (v) => (typeof v === "string" ? v : ""),
      () => "gone",
    );
    if (!why) {
      try {
        return await act(ref);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const mayPass = /^Stale ref| is covered by |^No option |^e\d+ is hidden/.test(msg);
        if (!mayPass || past(CLEAR_TIMEOUT)) throw err;
      }
    } else if (past(READY_TIMEOUT)) {
      throw new Error(
        why === "gone"
          ? `${JSON.stringify(sel)} is replaced by the page faster than it can be used. Nothing was done.`
          : `${JSON.stringify(sel)} is ${why} and stayed that way. Nothing was done.`,
      );
    }
    await sleep(100);
  }
}

const PAGE_ACTIONS = [
  "click",
  "hover",
  "type",
  "insert",
  "select",
  "press",
  "back",
  "forward",
  "drag",
  "upload",
];
/** page.mouse's pointer, per tab: where it is and which buttons are down. */
const mice = new Map<string, { x: number; y: number; buttons: number }>();
const BUTTONS: Record<string, number> = { left: 1, right: 2, middle: 4 };
/** Actions that need no element. */
const PAGE_NO_TARGET = ["press", "insert", "back", "forward"];

/**
 * The `script` tool's primitives (zynlex-mcp runs the agent's Playwright-style
 * script and calls this once per `page.*` call). Not listed to agents. Replies
 * are JSON so the script gets values, not prose; actions reuse `act`'s real
 * input and settle afterwards; a dialog an action opens is reported for the
 * script's `page.on("dialog")` handler (or its default, dismiss) to answer.
 */
async function pageTool(args: Args): Promise<string> {
  // Needs no tab: the writes sent since a mark, on tabs in scope.
  if (args.op === "writes") return pageWrites(args);
  // The script ended, or was stopped: what it set comes off its tabs.
  if (args.op === "unsize") {
    await endScript(clientOf(args));
    return "{}";
  }
  // A script's page.goto(url) to another site than the active tab's (or with
  // no tab open) gets a tab of its own: never the developer's tab of some
  // other app, nor a tab an earlier agent left emulating a phone.
  if (args.op === "goto" && args.tab == null) {
    const cur = scopedTabs().length ? resolveTab(null) : null;
    if (!cur || originOf(String(args.url ?? ""), cur.url) !== originOf(cur.url, cur.url)) {
      return gotoNewTab(args);
    }
  }
  const tab = tabOf(args);
  const op = String(args.op ?? "");
  const dialogNow = () => dialogs.get(tab.id) ?? null;
  const out = (v: Record<string, unknown>) => JSON.stringify(v);
  switch (op) {
    case "act": {
      const action = String(args.action ?? "");
      if (!PAGE_ACTIONS.includes(action)) throw new Error(`Unknown page action "${action}".`);
      if (dialogs.has(tab.id)) throw new Error(dialogNote(tab.id) ?? "A dialog is open.");
      await showTab(tab);
      const text = typeof args.text === "string" ? args.text : "";
      const sel = args.selector == null ? null : parseSelector(args.selector);
      const nth = typeof args.nth === "number" ? args.nth : null;
      const timeout =
        typeof args.timeout === "number" && args.timeout > 0
          ? Math.min(args.timeout, 60_000)
          : undefined;
      if (sel == null && !PAGE_NO_TARGET.includes(action)) {
        throw new Error(`${action} needs a selector.`);
      }
      if (action === "insert") {
        // Playwright's type()/keyboard.type(): adds to what's there, one key
        // at a time, `delay` ms apart, so a search box's per-keystroke
        // requests race as they do for a person, and handlers on keydown or
        // keyup (code boxes that jump ahead, terminals) see each key.
        if (sel != null) {
          const ref = await findRef(tab, sel, nth, timeout);
          await cdp(tab.id, "DOM.focus", { backendNodeId: ref });
        }
        const delay = Math.min(Math.max(Number(args.delay) || 0, 0), 1000);
        for (const ch of text) {
          if (ch === "\n") await pressKey(tab.id, "Enter");
          else if (keyFor(ch)) await pressKey(tab.id, ch);
          // Not on a keyboard (é, 日, 🙂): typed as an input method would.
          else await orDialog(tab.id, cdp(tab.id, "Input.insertText", { text: ch }));
          if (dialogs.has(tab.id)) break;
          if (delay) await sleep(delay);
        }
      } else {
        const to =
          action === "drag"
            ? await findRef(
                tab,
                parseSelector(args.to),
                typeof args.toNth === "number" ? args.toNth : null,
              )
            : null;
        const files = action === "upload" ? uploadPaths(args.files) : [];
        const strings = (v: unknown) =>
          Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
        const how: ClickHow = {
          button: typeof args.button === "string" ? args.button : undefined,
          count: args.clickCount === 2 ? 2 : args.clickCount === 3 ? 3 : 1,
          modifiers: strings(args.modifiers),
          force: args.force === true,
        };
        const step = { action, text, to, files, how, values: strings(args.values) };
        const act = async (ref: number | null) => {
          await doStep(tab, { ...step, ref }, () => (sel ? JSON.stringify(sel) : ""));
        };
        if (sel == null) await act(null);
        else await whenReady(tab, sel, nth, action, timeout, !!how.force, act);
      }
      if (!dialogs.has(tab.id)) await settle(tab.id);
      return out({ dialog: dialogNow() });
    }
    case "mouse": {
      // page.mouse: raw input at viewport coordinates, as Playwright sends it.
      if (dialogs.has(tab.id)) throw new Error(dialogNote(tab.id) ?? "A dialog is open.");
      await showTab(tab);
      const m = mice.get(tab.id) ?? { x: 0, y: 0, buttons: 0 };
      mice.set(tab.id, m);
      const button = typeof args.button === "string" ? args.button : "left";
      const bit = BUTTONS[button] ?? 1;
      const at = () => ({ x: m.x, y: m.y, buttons: m.buttons });
      const events: Record<string, unknown>[] = [];
      const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);
      if (args.kind === "move" || args.kind === "click") {
        const to = { x: num(args.x, m.x), y: num(args.y, m.y) };
        const steps = Math.min(Math.max(Math.round(num(args.steps, 1)), 1), 50);
        for (const p of dragPath(m, to, steps)) {
          Object.assign(m, p);
          events.push({ type: "mouseMoved", ...at(), ...(m.buttons ? { button } : {}) });
        }
      }
      if (args.kind === "click") {
        const count = Math.min(Math.max(Math.round(num(args.clickCount, 1)), 1), 3);
        for (let c = 1; c <= count; c++) {
          events.push({
            type: "mousePressed",
            ...at(),
            buttons: m.buttons | bit,
            button,
            clickCount: c,
          });
          events.push({ type: "mouseReleased", ...at(), button, clickCount: c });
        }
      } else if (args.kind === "down") {
        m.buttons |= bit;
        events.push({ type: "mousePressed", ...at(), button, clickCount: 1 });
      } else if (args.kind === "up") {
        m.buttons &= ~bit;
        events.push({ type: "mouseReleased", ...at(), button, clickCount: 1 });
      } else if (args.kind === "wheel") {
        events.push({
          type: "mouseWheel",
          ...at(),
          deltaX: num(args.deltaX, 0),
          deltaY: num(args.deltaY, 0),
        });
      } else if (args.kind !== "move") {
        throw new Error(`Unknown mouse action "${String(args.kind)}".`);
      }
      await sendInput(tab.id, "Input.dispatchMouseEvent", events);
      // Moving changes little and comes in dozens (a drag, a drawing): a frame is enough.
      if (args.kind === "move" || args.kind === "down") await sleep(20);
      else if (!dialogs.has(tab.id)) await settle(tab.id);
      return out({ dialog: dialogNow() });
    }
    case "eval": {
      const expression = typeof args.expression === "string" ? args.expression : "";
      if (!expression) throw new Error("Pass an expression.");
      if (dialogs.has(tab.id)) throw new Error(dialogNote(tab.id) ?? "A dialog is open.");
      const { r } = await across(
        tab.id,
        (query) => `((__zq) => (${expression}))(${query})`,
        (code, frame) => evaluateIn(tab.id, code, frame),
        (got) => (got && got !== DIALOG ? got.exceptionDetails?.exception?.description : undefined),
      );
      if (r === DIALOG) return out({ dialog: dialogNow() });
      if (r === null) throw new Error(`No value after ${EVAL_TIMEOUT / 1000}s.`);
      if (r.exceptionDetails) throw new Error(threw(r.exceptionDetails));
      return out({ value: r.result.value ?? null });
    }
    case "responses": {
      // waitForResponse(): the tab's finished requests newer than `since` (the N of net-N).
      const num = (id: string) => Number(id.slice(4)) || 0;
      const rows = host.networkRows(tab.id);
      const last = rows.length ? num(rows[rows.length - 1].id) : 0;
      if (typeof args.since !== "number") return out({ last });
      const since = args.since;
      const list = rows
        .filter((n) => num(n.id) > since)
        .map((n) => ({ id: n.id, url: n.url, method: n.method, status: n.statusCode }));
      return out({ last, list });
    }
    case "body": {
      const rows = host.networkRows(tab.id);
      const hit = rows.find((n) => n.id === args.id);
      if (!hit) throw new Error(`No response ${String(args.id)} in this tab.`);
      const n = await host.withBody(hit);
      if (n.bodyEvicted) throw new Error("That response's body was dropped to save memory.");
      // Playwright's headers(): lower-case names, repeated ones joined.
      const headers: Record<string, string> = {};
      for (const [k, v] of n.headers) {
        const key = k.toLowerCase();
        headers[key] = key in headers ? `${headers[key]}\n${v}` : v;
      }
      return out({ value: n.body, headers });
    }
    case "size": {
      // setViewportSize(): a viewport call whose page report the script doesn't want.
      await viewportTool({ ...args, tab: tab.id, device: undefined }, true);
      const mine = scriptSized.get(clientOf(args)) ?? new Set<string>();
      scriptSized.set(clientOf(args), mine.add(tab.id));
      return out({});
    }
    case "setup":
      await showTab(tab);
      await applySetup(tab.id, clientOf(args), args.setup as ScriptSetup);
      return out({});
    case "cookies": {
      // context().cookies(): the tab's own URL's cookies (httpOnly ones too), nothing wider.
      const url = (host.tab(tab.id) ?? tab).url;
      const r = await cdp<{ cookies: unknown[] }>(tab.id, "Network.getCookies", {
        urls: [url],
      });
      return out({ value: r.cookies });
    }
    case "goto": {
      const base = (host.tab(tab.id) ?? tab).url;
      let url: string;
      try {
        url = new URL(String(args.url ?? ""), base).href;
      } catch {
        throw new Error(`Not a URL: ${JSON.stringify(args.url)}.`);
      }
      if (!host.canUse(url, tab.workspaceId)) {
        throw new Error(`goto only takes URLs in your scope: ${host.scope}.`);
      }
      await showTab(tab);
      if (args.setup) await applySetup(tab.id, clientOf(args), args.setup as ScriptSetup);
      // The same page again (the usual "run it again" after a fix): reload
      // past the cache, or the old script runs and the fix looks broken.
      // Another #route of it goes there first, or the reload lands on the old route.
      const sameDoc = url.split("#")[0] === base.split("#")[0];
      if (sameDoc && url !== base) {
        await cdp(tab.id, "Runtime.evaluate", {
          expression: `location.href = ${JSON.stringify(url)}`,
        });
      }
      await (sameDoc ? host.hardReload(tab.id) : host.navigate(tab.id, url));
      await sleep(150);
      const unsettled = await settle(tab.id);
      const now = host.tab(tab.id)?.url ?? url;
      const status = dialogNow() ? null : await documentStatus(tab.id, url);
      return out({ url: now, status, unsettled, dialog: dialogNow() });
    }
    case "reload": {
      await showTab(tab);
      // Past the cache: a script reloads to run code it just changed.
      await host.hardReload(tab.id);
      await sleep(150);
      return out({ unsettled: await settle(tab.id), dialog: dialogNow() });
    }
    case "settle":
      return out({ unsettled: await settle(tab.id), dialog: dialogNow() });
    case "dialog": {
      const d = dialogNow();
      if (!d) throw new Error("No dialog is open in this tab.");
      const accept = args.accept === true;
      await cdp(tab.id, "Page.handleJavaScriptDialog", {
        accept,
        ...(d.type === "prompt" && accept && typeof args.text === "string"
          ? { promptText: args.text }
          : {}),
      });
      dialogs.delete(tab.id);
      await settle(tab.id);
      return out({ answered: d, dialog: dialogNow() });
    }
    case "state": {
      const t = host.tab(tab.id) ?? tab;
      return out({ url: t.url, title: t.title, tab: shortId(t), dialog: dialogNow() });
    }
    case "problems": {
      const since = typeof args.since === "number" ? args.since : Number.POSITIVE_INFINITY;
      return out({
        lines: [...downloadLines(host.downloads(), tab.id, since), ...newProblems(tab)],
      });
    }
    case "console": {
      // page.on("console") and page.on("pageerror"): everything kept, oldest first.
      const order = (e: ConsoleEntry) => Number(e.id.slice(4)) || 0;
      const list = [...host.consoleEntries(tab.id), ...host.consoleLogs(tab.id)]
        .sort((a, b) => order(a) - order(b))
        .map(({ id, level, source, text: said, url, line, count }) => ({
          id,
          level,
          source,
          text: said,
          url,
          line,
          count,
        }));
      return out({ list });
    }
    case "downloads": {
      const since = Number(args.since) || 0;
      const list = host
        .downloads()
        .filter((d) => d.tabId === tab.id && d.startedAt >= since)
        .reverse();
      return out({ list });
    }
    case "hint":
      return out({ hint: await pageHint(tab.id) });
    default:
      throw new Error(`Unknown page op "${op}".`);
  }
}

const WAIT_DEFAULT = 10;
const WAIT_MAX = 30;

interface WaitSpec {
  text?: string;
  gone?: string;
  url?: string;
  timeoutMs: number;
}

/** Validates wait_for's arguments: at least one condition; timeout in seconds, capped at 30. */
export function parseWaitFor(args: Args): WaitSpec {
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const spec = { text: str(args.text), gone: str(args.gone), url: str(args.url) };
  if (!spec.text && !spec.gone && !spec.url) {
    throw new Error("Pass text (to appear), gone (to disappear) or url (to contain), or several.");
  }
  const t = args.timeout == null ? WAIT_DEFAULT : Number(args.timeout);
  if (!Number.isFinite(t) || t <= 0) throw new Error("timeout is in seconds, e.g. 10.");
  return { ...spec, timeoutMs: Math.min(t, WAIT_MAX) * 1000 };
}

/** The conditions not met yet, as phrases; empty once all hold. */
export function waitPending(spec: WaitSpec, pageText: string, url: string): string[] {
  return [
    spec.text != null && !pageText.includes(spec.text) ? `text "${spec.text}" to appear` : "",
    spec.gone != null && pageText.includes(spec.gone) ? `text "${spec.gone}" to disappear` : "",
    spec.url != null && !url.includes(spec.url) ? `URL to contain "${spec.url}"` : "",
  ].filter(Boolean);
}

/**
 * The text wait_for matches against: the full snapshot (accessible names,
 * aria-labels) plus the body's rendered text, which the snapshot caps at 300
 * lines and 80 chars a name.
 */
async function pageText(tabId: string): Promise<string> {
  const nodes = await axTree(tabId);
  const r = await cdp<{ result: { value?: unknown } }>(tabId, "Runtime.evaluate", {
    expression: "document.body ? document.body.innerText : ''",
    returnByValue: true,
  });
  return `${formatSnapshot(nodes, { full: true })}\n${String(r.result.value ?? "")}`;
}

/** Polls until every condition holds or the timeout, then reports what the wait led to. */
async function waitForTool(args: Args): Promise<string> {
  const tab = tabOf(args);
  const spec = parseWaitFor(args);
  await showTab(tab);
  const urlBefore = (host.tab(tab.id) ?? tab).url;
  const start = Date.now();
  let pending = waitPending(spec, "", urlBefore);
  let checked = false;
  while (Date.now() - start < spec.timeoutMs) {
    if (dialogs.has(tab.id)) break;
    const url = (host.tab(tab.id) ?? tab).url;
    try {
      const text = spec.text || spec.gone ? await orDialog(tab.id, pageText(tab.id)) : "";
      if (text === DIALOG) break;
      pending = waitPending(spec, text, url);
      checked = true;
    } catch {
      // Mid-navigation: the next poll reads the new document.
    }
    if (checked && !pending.length) break;
    await sleep(250);
  }
  const secs = ((Date.now() - start) / 1000).toFixed(1);
  const met = [
    spec.text && `text "${spec.text}" appeared`,
    spec.gone && `text "${spec.gone}" is gone`,
    spec.url && `URL contains "${spec.url}"`,
  ].filter(Boolean);
  const verdict = dialogs.has(tab.id)
    ? `A dialog opened after ${secs}s${pending.length ? `; still waiting for ${pending.join(", ")}` : ""}.`
    : checked && !pending.length
      ? `Matched after ${secs}s: ${met.join(", ")}.`
      : `Timed out after ${secs}s; still waiting for ${pending.join(", ")}.`;
  return [verdict, ...(await consequences(tab, urlBefore))].join("\n");
}

/** Tools that need the page itself to answer; a dialog pauses it. */
const PAGE_TOOLS = new Set([
  "check",
  "snapshot",
  "act",
  "screenshot",
  "viewport",
  "eval",
  "wait_for",
]);
async function runNow(tool: string, args: Args): Promise<string> {
  const answering = tool === "act" && (args.action === "accept" || args.action === "dismiss");
  if (PAGE_TOOLS.has(tool) && !answering) {
    const tab = resolveTab(args.tab);
    const note = dialogNote(tab.id);
    if (note)
      return `${header(tab)}
${note}`;
  }
  switch (tool) {
    case "tabs":
      return tabsTool(args);
    case "check":
      return checkTool(args);
    case "snapshot":
      return snapshotTool(args);
    case "act":
      return actTool(args);
    case "open":
      return openTool(args);
    case "errors":
      return errorsTool(args);
    case "network":
      return networkTool(args);
    case "screenshot":
      return screenshotTool(args);
    case "viewport":
      return viewportTool(args);
    case "eval":
      return evalTool(args);
    case "wait_for":
      return waitForTool(args);
    case "mock": {
      const tab = resolveTab(args.tab);
      const text = await host.mock(tab, args);
      const id = args.script ? /^Added mock (\w+)/.exec(text)?.[1] : undefined;
      if (id) {
        const mine = scriptMocks.get(clientOf(args)) ?? [];
        scriptMocks.set(clientOf(args), [...mine, { tab, id }]);
      }
      return text;
    }
    case "recording":
      if (!host.recording)
        throw new Error(
          "recording needs the ZYNLEX app: it holds the steps a person recorded there.",
        );
      return host.recording(args.playwright === true);
    case "page":
      return pageTool(args);
    default:
      throw new Error(`Unknown tool "${tool}".`);
  }
}

/**
 * After a takeover: how the page differs from the agent's last snapshot of
 * it, so the agent knows what the developer changed before its own call runs.
 * Nothing for `open` and `tabs close` (no page of the agent's to compare), a
 * tab never snapshotted, a tab paused by a dialog, or a page that can't be read.
 */
export async function takeoverDiff(tool: string, args: Args): Promise<string[]> {
  if (tool === "open" || tool === "tabs") return [];
  try {
    const tab = tabOf(args);
    const before = snapshots.get(view(tab));
    if (!before || dialogs.has(tab.id)) return [];
    const after = await takePage(tab.id);
    snapshots.set(view(tab), after);
    const diff = diffSnapshot(before.full, after.full);
    if (!diff.length) return ["Page unchanged since your last look."];
    return diff.length > after.compact.split("\n").length
      ? ["Page now:", await showPage(tab, after.compact)]
      : ["Page changes since your last look:", await showPage(tab, diff.join("\n"))];
  } catch {
    return [];
  }
}

/** The tab a call is about, for the activity list; null when it names none that resolves. */
export function callTab(tool: string, args: Args): { id: string | null; label: string } {
  if (tool === "tabs") {
    const close = typeof args.close === "string" ? args.close : "";
    return { id: null, label: close ? `[${close.slice(0, 8)}]` : "" };
  }
  try {
    const t = resolveTab(args.tab);
    return { id: t.id, label: `[${shortId(t)}] ${t.url}` };
  } catch {
    return { id: null, label: "" };
  }
}

// ── For the host's front end (the desktop app's dispatcher, or the headless MCP server) ──

/**
 * Runs one tool call for agent `client` and returns its reply; throws with the
 * message the agent should see. The first call starts the session ("Before you
 * connected" counts from there) if startSession wasn't called.
 */
export function runTool(tool: string, args: Args, client = 0): Promise<string> {
  connectedAt ??= Date.now();
  return runNow(tool, withClient(args, client));
}

/** `args` as carried by agent `client`'s call (tabOf reads it back). */
export const withClient = (args: Args, client: number): Args =>
  Object.assign({ ...args }, { [CLIENT]: client });

/** The tab a call names (or the default one), if any resolves. */
export function targetTab(tool: string, args: Args): Tab | null {
  if (tool === "open") return scopedTabs().find((t) => t.url === openUrl(args)) ?? null;
  try {
    return resolveTab(args.tab);
  } catch {
    return null;
  }
}

/** Ids of the tabs the agent may use. */
export const scopedTabIds = () => scopedTabs().map((t) => t.id);

/** A ref the developer pointed at: acts on it even if the outline leaves it out. */
export function noteFlaggedRef(tabId: string, ref: string): void {
  const set = flaggedRefs.get(tabId) ?? new Set<number>();
  set.add(parseRef(ref));
  flaggedRefs.set(tabId, set);
}

/** A page's alert/confirm/prompt opened (or was answered). */
export function noteDialog(tabId: string, open: boolean, type?: string, message?: string): void {
  if (open) dialogs.set(tabId, { type: type ?? "alert", message: message ?? "" });
  else dialogs.delete(tabId);
}

/** The first agent connected: problems seen before now are "before you connected". */
export function startSession(): void {
  connectedAt = Date.now();
}

/** The last agent left: the next one gets the whole story again. */
export function endSession(): void {
  connectedAt = null;
  void endAllScripts();
  cursors.clear();
  // Ids aren't reused, so the views of agents that left are dead weight.
  snapshots.clear();
  forgetReported();
}
