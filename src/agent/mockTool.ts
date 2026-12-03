/**
 * The agent's `mock` tool (docs/agent-interface.md): canned responses and
 * request-header rules, per scope (the desktop's workspace). Where the rules
 * live is the host's: the desktop keeps them in the Mocks and Headers panels'
 * stores, so the developer sees every one; headless keeps them in memory and
 * serves them through CDP's Fetch domain.
 *
 * Agent rules carry `agent: true`. The agent can only remove or clear its own.
 */
import type { HeaderRule, MockRule } from "@/agent/types";

type Args = Record<string, unknown>;

/** Where a host keeps rules, per scope. */
export interface RuleBook {
  /** Shown in replies ('workspace "Shop"'). */
  scopeName(scope: string): string;
  mocks(scope: string): MockRule[];
  headers(scope: string): HeaderRule[];
  /** `first`: ahead of the others, since the first enabled match wins. */
  addMock(scope: string, rule: MockRule, first: boolean): void;
  addHeader(scope: string, rule: HeaderRule): void;
  removeMock(scope: string, id: string): void;
  removeHeader(scope: string, id: string): void;
}

const MAX_DELAY = 60_000;

/** Short enough to type; the prefix is matched, so collisions just ask for more characters. */
const shortRuleId = (id: string) => id.slice(0, 8);

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Blank and bare `*` would match everything; mocks refuse those, and for headers they'd leak to every origin. */
function patternArg(args: Args): string {
  const p = str(args.url);
  if (!p || /^\*+$/.test(p)) {
    throw new Error(
      'Pass url: a URL prefix like "localhost:5173/api/orders", or a pattern with * such as "*/api/orders*". A catch-all is not allowed.',
    );
  }
  return p;
}

function mockLine(r: MockRule): string {
  const delay = r.delayMs > 0 ? ` +${r.delayMs}ms` : "";
  const flags = [r.agent ? "yours" : "developer's", ...(r.enabled ? [] : ["off"])].join(", ");
  return `  ${shortRuleId(r.id)} ${r.method || "ANY"} ${r.status}${delay} ${r.pattern} (${flags})`;
}

function headerLine(r: HeaderRule): string {
  const flags = [r.agent ? "yours" : "developer's", ...(r.enabled ? [] : ["off"])].join(", ");
  return `  ${shortRuleId(r.id)} ${r.pattern} → ${r.name}: ${r.value} (${flags})`;
}

function add(book: RuleBook, scope: string, args: Args): string {
  const name = book.scopeName(scope);
  const pattern = patternArg(args);
  const header = str(args.header);
  if (header) {
    if (typeof args.value !== "string") throw new Error("A header rule needs value.");
    const rule: HeaderRule = {
      id: crypto.randomUUID(),
      pattern,
      name: header,
      value: args.value,
      enabled: true,
      agent: true,
    };
    book.addHeader(scope, rule);
    return `Added header rule ${shortRuleId(rule.id)}: requests to ${pattern} now send ${header}: ${args.value}, in every tab of ${name}. Reload (check reload=true) or redo the action to see it.`;
  }
  const status = args.status == null ? 200 : Number(args.status);
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    throw new Error(`status must be 100-599, got ${JSON.stringify(args.status)}.`);
  }
  const delayMs = Math.min(MAX_DELAY, Math.max(0, Math.round(Number(args.delay) || 0)));
  const rule: MockRule = {
    id: crypto.randomUUID(),
    pattern,
    method: str(args.method).toUpperCase(),
    status,
    contentType: str(args.contentType),
    body: typeof args.body === "string" ? args.body : "",
    delayMs,
    enabled: true,
    agent: true,
  };
  // First: the first enabled match wins, and the agent's mock should be the one served.
  book.addMock(scope, rule, true);
  return `Added mock ${shortRuleId(rule.id)}: ${rule.method || "any method"} ${pattern} now answers ${status}${delayMs ? ` after ${delayMs}ms` : ""}, in every tab of ${name}, without reaching the server. Reload (check reload=true) or redo the action to see it; network marks served requests (mocked).`;
}

function list(book: RuleBook, scope: string): string {
  const name = book.scopeName(scope);
  const mocks = book.mocks(scope);
  const headers = book.headers(scope);
  if (!mocks.length && !headers.length) return `No mocks or header rules in ${name}.`;
  const title = name.charAt(0).toUpperCase() + name.slice(1);
  return [
    `${title}:`,
    ...(mocks.length ? ["Mocks (first enabled match wins):", ...mocks.map(mockLine)] : []),
    ...(headers.length ? ["Header rules:", ...headers.map(headerLine)] : []),
  ].join("\n");
}

function remove(book: RuleBook, scope: string, args: Args): string {
  const id = str(args.id);
  if (!id) throw new Error("Pass id, from mock action=list.");
  const mocks = book.mocks(scope).filter((r) => r.id.startsWith(id));
  const headers = book.headers(scope).filter((r) => r.id.startsWith(id));
  const hits = [...mocks, ...headers];
  if (hits.length > 1) throw new Error(`Id "${id}" is ambiguous; use more characters.`);
  const hit = hits[0];
  if (!hit) throw new Error(`No rule "${id}" in ${book.scopeName(scope)}. Call mock action=list.`);
  if (!hit.agent) {
    throw new Error(
      `Rule ${shortRuleId(hit.id)} is the developer's; you can only remove your own. Ask them to change it in the panel.`,
    );
  }
  if (mocks.length) book.removeMock(scope, hit.id);
  else book.removeHeader(scope, hit.id);
  return `Removed ${mocks.length ? "mock" : "header rule"} ${shortRuleId(hit.id)}.`;
}

/** Removes the agent's rules from `scope`; returns how many. */
export function dropAgentRulesIn(book: RuleBook, scope: string): number {
  let n = 0;
  for (const r of book.mocks(scope)) {
    if (r.agent) {
      book.removeMock(scope, r.id);
      n++;
    }
  }
  for (const r of book.headers(scope)) {
    if (r.agent) {
      book.removeHeader(scope, r.id);
      n++;
    }
  }
  return n;
}

export function mockTool(book: RuleBook, scope: string, args: Args): string {
  switch (args.action) {
    case "add":
      return add(book, scope, args);
    case "list":
      return list(book, scope);
    case "remove":
      return remove(book, scope, args);
    case "clear": {
      const n = dropAgentRulesIn(book, scope);
      const name = book.scopeName(scope);
      return n
        ? `Removed your ${n} rule${n === 1 ? "" : "s"} from ${name}. The developer's are untouched.`
        : `You have no rules in ${name}.`;
    }
    default:
      throw new Error(
        `Unknown action ${JSON.stringify(args.action)}. Use add, list, remove or clear.`,
      );
  }
}
