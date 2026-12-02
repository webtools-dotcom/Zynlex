/**
 * The agent bridge in the Windows app: the engine (src/agent/engine.ts) run
 * against the developer's own tabs (desktopHost), plus what only the app has:
 * the developer's flags (src/lib/agentFlags.ts), Pause and take-over
 * (agentPause.ts), the Agent Activity list, and the connection status. Requests
 * arrive from zynlex-mcp over the named pipe (src-tauri/src/agent.rs).
 */
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  callTab,
  endSession,
  noteDialog,
  noteFlaggedRef,
  runTool,
  scopedTabIds,
  setHost,
  startSession,
  takeoverDiff,
  targetTab,
  withClient,
} from "@/agent/engine";
import { withFlags } from "@/lib/agentFlags";
import {
  actsOnPage,
  cancelPause,
  holdWhilePaused,
  PAUSED_REPLY,
  tookOverLine,
} from "@/lib/agentPause";
import { dropAgentRules } from "@/lib/agentRules";
import { desktopHost } from "@/lib/desktopHost";
import {
  type AgentStatus,
  agentReady,
  agentReply,
  getAgentStatus,
  onAgentRequest,
  onAgentStatus,
  onDialog,
} from "@/services/browser";
import { useAgentStore } from "@/stores/agent";
import {
  actDid,
  firstLine,
  outcomeOf,
  summarizeCall,
  useAgentActivityStore,
} from "@/stores/agentActivity";
import { useAgentFlagsStore } from "@/stores/agentFlags";

export * from "@/agent/engine";

setHost(desktopHost);

type Args = Record<string, unknown>;

/**
 * Runs a tool and starts its reply with the developer's flags on the tab(s)
 * it touched (src/lib/agentFlags.ts). A call that fails leaves them queued for
 * the next one, so each flag reaches the agent exactly once, in a reply it
 * reads. `tabs` covers every localhost tab; `open` the tab it lands on.
 */
export async function runAgentTool(tool: string, args: Args, client = 0): Promise<string> {
  const before = tool !== "tabs" && tool !== "open" ? targetTab(tool, args)?.id : undefined;
  const text = await runPaused(tool, args, client);
  const target = tool === "open" ? targetTab(tool, args)?.id : before;
  // A `page` call (the script tool) answers JSON; only its closing `problems`
  // call carries the developer's flags, as a field.
  if (tool === "page" && args.op !== "problems") return text;
  const ids = tool === "tabs" ? scopedTabIds() : target ? [target] : [];
  const flags = useAgentFlagsStore.getState().take(ids);
  for (const f of flags) noteFlaggedRef(f.tabId, f.ref);
  if (tool === "page") {
    if (!flags.length) return text;
    return JSON.stringify({ ...JSON.parse(text), flags: withFlags("", flags, false) });
  }
  return withFlags(text, flags, tool === "tabs");
}

/**
 * Runs one tool call. While the developer has paused the agent, calls that
 * act on a page wait (see agentPause.ts); once resumed they run, and their
 * reply leads with the takeover note and what changed meanwhile.
 */
async function runPaused(tool: string, args: Args, client: number): Promise<string> {
  const run = () => runTool(tool, args, client);
  if (!actsOnPage(tool, args)) return run();
  const held = await holdWhilePaused();
  if (!held) return run();
  if (held.kind === "timeout") return PAUSED_REPLY;
  if (held.kind === "stopped")
    throw new Error("The developer stopped the agent while it was paused.");
  const lead = [
    tookOverLine(held.pausedMs),
    ...(await takeoverDiff(tool, withClient(args, client))),
  ].join("\n");
  // The script reads JSON: the takeover note goes in a field.
  if (tool === "page") return JSON.stringify({ ...JSON.parse(await run()), note: lead });
  try {
    return `${lead}\n${await run()}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // `own`: the error without the lead, for the activity list.
    throw Object.assign(new Error(`${lead}\n${msg}`), { own: msg });
  }
}

/**
 * Mirrors the status, and drops the agents' mocks and header rules once the
 * last one disconnects: a mock left behind would keep answering the
 * developer's app with canned data nobody remembers adding.
 */
function setStatus(s: AgentStatus): void {
  const wasConnected = useAgentStore.getState().clients.length > 0;
  useAgentStore.setState(s);
  if (!wasConnected && s.clients.length) startSession();
  if (wasConnected && !s.clients.length) {
    dropAgentRules();
    // The next agent gets the whole story, "before you connected" included.
    endSession();
  }
  // A pause nobody can see (the indicator hides with no agent) or that Stop
  // overrides would only surprise the next agent.
  if (!s.enabled || !s.clients.length) cancelPause();
}

/** Tools whose reply ends with what the call caused (consequences, or new problems for `check`). */
const TELLS_OUTCOME = new Set(["act", "check", "open", "wait_for", "viewport"]);

/**
 * The line of a failed reply that says what went wrong: a failed `steps`
 * batch lists the steps that worked before its `Step N (…) failed:` line.
 */
export function errorLine(text: string): string {
  return firstLine(text.split("\n").find((l) => /^Step \d+ \(\w+\) failed: /.test(l)) ?? text);
}

/** Runs a call and records it in the activity list (roadmap S6). */
export async function handleAgentCall(
  tool: string,
  args: Args,
  client = 0,
): Promise<{ ok: boolean; text: string }> {
  const at = Date.now();
  // `open` has no tab until it runs; it brings the one it opened forward, so
  // afterwards that's the default tab.
  let tab = tool === "open" ? { id: null, label: "" } : callTab(tool, args);
  let ok = true;
  let text: string;
  // The error itself, without a takeover lead (runPaused).
  let own = "";
  try {
    text = await runAgentTool(tool, args, client);
  } catch (err) {
    ok = false;
    text = err instanceof Error ? err.message : String(err);
    own = (err as { own?: string }).own ?? text;
  }
  if (tool === "open" && ok) tab = callTab(tool, {});
  // Flags may lead the reply (withFlags), so look past them.
  const tookOver = /^The developer took over/m.test(text);
  const paused = ok && text.endsWith(PAUSED_REPLY);
  useAgentActivityStore.getState().record(
    {
      at,
      tool,
      tabId: tab.id,
      tabLabel: tab.label,
      summary: summarizeCall(args),
      // A failed batch still did its earlier steps.
      what: tool === "act" ? actDid(text) : "",
      outcome: ok && TELLS_OUTCOME.has(tool) && !paused ? outcomeOf(text) : "",
      why: typeof args.why === "string" ? firstLine(args.why) : "",
      error: ok ? null : errorLine(own),
      ms: Date.now() - at,
      note: paused ? "paused, not run" : tookOver ? "ran after takeover" : null,
    },
    actsOnPage(tool, args) && !paused,
  );
  return { ok, text };
}

/**
 * Request ids already taken. In dev, React StrictMode mounts the bridge twice
 * and for a while two `agent://request` listeners exist, so every call ran
 * twice: text typed twice, a dialog answered by one run and then missing for
 * the other. Module-level, so every listener shares it.
 */
const taken = new Set<number>();

/** Subscribes the dispatcher and the status mirror. */
export function listenForAgents(): Promise<UnlistenFn>[] {
  getAgentStatus()
    .then(setStatus)
    .catch(() => {});
  return [
    onAgentStatus(setStatus),
    onDialog(({ tabId, open, type, message }) => noteDialog(tabId, open, type, message)),
    onAgentRequest(async ({ id, client, tool, args }) => {
      if (taken.has(id)) return;
      taken.add(id);
      // ponytail: ids only grow, so a bounded window is enough.
      if (taken.size > 1000) taken.delete(taken.values().next().value as number);
      const { ok, text } = await handleAgentCall(tool, args ?? {}, client ?? 0);
      agentReply(id, ok, text).catch(() => {});
    }).then((unlisten) => {
      agentReady().catch(() => {});
      return unlisten;
    }),
  ];
}
