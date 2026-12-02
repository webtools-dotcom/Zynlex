import { createWorkspaceRulesStore } from "@/stores/workspaceRules";
import type { NetworkLogEntry } from "@/stores/network";

import type { MockRule } from "@/agent/types";
export type { MockRule };

export const useMocksStore = createWorkspaceRulesStore<MockRule>("zynlex-mock-rules");

/**
 * A mock that replays a captured response: same URL (scheme-less, so a prefix
 * match on exactly this request), method, status, content type and body. The
 * user edits from there.
 */
export function mockRuleFromEntry(entry: NetworkLogEntry): MockRule {
  const contentType = entry.headers.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
  return {
    id: crypto.randomUUID(),
    pattern: entry.url.replace(/^[a-z]+:\/\//i, ""),
    method: entry.method,
    status: entry.statusCode || 200,
    contentType,
    body: entry.body,
    delayMs: 0,
    enabled: true,
  };
}
