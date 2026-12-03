/**
 * The `mock` tool's rules in the app (src/agent/mockTool.ts): the same stores
 * the Mocks and Headers panels use, so the developer sees every rule and the
 * bridge syncs them to Rust the normal way. Rules are per workspace, like the
 * panels: the target tab's workspace, applying to every tab in it.
 *
 * Agent rules are never persisted, and are dropped when the last agent
 * disconnects (`dropAgentRules`).
 */
import { dropAgentRulesIn, mockTool as runMockTool, type RuleBook } from "@/agent/mockTool";
import { useHeadersStore } from "@/stores/headers";
import { useMocksStore } from "@/stores/mocks";
import { useWorkspacesStore } from "@/stores/workspaces";
import type { Tab } from "@/types";

const book: RuleBook = {
  scopeName: (ws) => `workspace "${useWorkspacesStore.getState().workspaces[ws]?.name ?? ws}"`,
  mocks: (ws) => useMocksStore.getState().rulesByWs[ws] ?? [],
  headers: (ws) => useHeadersStore.getState().rulesByWs[ws] ?? [],
  addMock: (ws, rule, first) => useMocksStore.getState().addRule(ws, rule, first),
  addHeader: (ws, rule) => useHeadersStore.getState().addRule(ws, rule),
  removeMock: (ws, id) => useMocksStore.getState().removeRule(ws, id),
  removeHeader: (ws, id) => useHeadersStore.getState().removeRule(ws, id),
};

/** Removes the agent's rules from `ws`, or from every workspace; returns how many. */
export function dropAgentRules(ws?: string): number {
  const all = new Set([
    ...Object.keys(useMocksStore.getState().rulesByWs),
    ...Object.keys(useHeadersStore.getState().rulesByWs),
  ]);
  let n = 0;
  for (const id of ws ? [ws] : all) n += dropAgentRulesIn(book, id);
  return n;
}

export function mockTool(tab: Pick<Tab, "workspaceId">, args: Record<string, unknown>): string {
  return runMockTool(book, tab.workspaceId, args);
}
