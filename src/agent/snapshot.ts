/**
 * The agent's view of a page: CDP's accessibility tree cut down to what can be
 * acted on, plus the headings and landmarks that say where it is. Each
 * actionable element gets a ref (`e` + its backendDOMNodeId), which survives
 * re-renders that keep the same DOM node. Same-origin iframes are walked and
 * shown under their iframe (see `mergeFrames`). See docs/agent-interface.md.
 */

/** The parts of a CDP `Accessibility.AXNode` this reads. */
export interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
  childIds?: string[];
  backendDOMNodeId?: number;
  /** Set by `mergeFrames`, not CDP: an iframe whose document can't be read. */
  crossOrigin?: boolean;
}

export const INTERACTIVE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
  "clickable",
]);
/**
 * Native inputs CDP gives their own roles, as an agent names them. Shown as one
 * line: their insides (a date's month, day and year spinners) can't be typed into.
 */
const NATIVE: Record<string, string> = {
  Date: "date",
  DateTime: "datetime",
  InputTime: "time",
  ColorWell: "color",
  DisclosureTriangle: "summary",
};
/** Shown for orientation, only when they contain something actionable (headings always). */
const LANDMARKS = new Set([
  "main",
  "navigation",
  "banner",
  "contentinfo",
  "form",
  "search",
  "complementary",
  "region",
  "dialog",
  "alertdialog",
]);
/** Validation and toast messages: an agent needs their text. */
const LIVE = new Set(["alert", "status"]);
const HAS_VALUE = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);
/** Not `focused`: it moves on every click and turns each diff into noise. */
const STATES = ["disabled", "checked", "selected", "required", "invalid", "pressed"];

const MAX_NAME = 80;

/** CDP's roles for an `<iframe>`. */
const IFRAME = new Set(["Iframe", "IframePresentational"]);

const str = (v: unknown) =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";

function clip(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > MAX_NAME ? `${one.slice(0, MAX_NAME)}…` : one;
}

export const isIframe = (n: AXNode): boolean => IFRAME.has(str(n.role?.value));

/**
 * Per iframe element (its backendDOMNodeId), that frame's own tree, or
 * "cross-origin" when it isn't readable.
 */
export type FrameTrees = Map<number, AXNode[] | "cross-origin">;

/**
 * One tree from a page's tree and its iframes' (CDP returns one per frame):
 * each frame's root becomes its iframe node's only child. Node ids restart in
 * every frame, so a frame's are prefixed; backendDOMNodeIds (the refs) are
 * unique across same-process frames and stay as they are. Root stays first.
 */
export function mergeFrames(main: AXNode[], frames: FrameTrees): AXNode[] {
  if (!frames.size) return main;
  const out: AXNode[] = [];
  const done = new Set<number>();
  const add = (nodes: AXNode[], prefix: string) => {
    const nested: [AXNode[], string][] = [];
    for (const n of nodes) {
      const id = (x: string) => prefix + x;
      let copy: AXNode = prefix ? { ...n, nodeId: id(n.nodeId), childIds: n.childIds?.map(id) } : n;
      const key = n.backendDOMNodeId;
      const sub = isIframe(n) && key != null && !done.has(key) ? frames.get(key) : undefined;
      if (sub === "cross-origin") {
        copy = { ...copy, crossOrigin: true, childIds: [] };
      } else if (sub?.length && key != null) {
        done.add(key);
        const p = `f${key}:`;
        copy = { ...copy, childIds: [p + sub[0].nodeId] };
        nested.push([sub, p]);
      }
      out.push(copy);
    }
    for (const [sub, p] of nested) add(sub, p);
  };
  add(main, "");
  return out;
}

/**
 * Gives the elements in `clickable` (ref → text) a line and a ref of their own.
 * A `<div onclick>` has no role, so the tree shows it as plain text, if at all.
 */
export function markClickable(nodes: AXNode[], clickable: Map<number, string>): AXNode[] {
  if (!clickable.size) return nodes;
  return nodes.map((n) => {
    const text = n.backendDOMNodeId == null ? undefined : clickable.get(n.backendDOMNodeId);
    // The text itself is a node with the same words; only the element is marked.
    if (text == null || INTERACTIVE.has(str(n.role?.value))) return n;
    return { ...n, ignored: false, role: { value: "clickable" }, name: { value: text } };
  });
}

function describe(n: AXNode, role: string, text: string): string {
  const parts = [role];
  if (text) parts.push(`"${clip(text)}"`);
  const native = Object.values(NATIVE).includes(role);
  if ((native || INTERACTIVE.has(role)) && n.backendDOMNodeId != null)
    parts.push(`[e${n.backendDOMNodeId}]`);
  if (HAS_VALUE.has(role) || (native && role !== "summary"))
    parts.push(`value="${clip(str(n.value?.value))}"`);
  for (const p of n.properties ?? []) {
    const v = p.value.value;
    if (STATES.includes(p.name) && v !== false && v !== "false" && v != null) {
      parts.push(v === true || v === "true" ? p.name : `${p.name}=${str(v)}`);
    } else if (p.name === "expanded") {
      parts.push(v ? "expanded" : "collapsed");
    } else if (p.name === "level" && role === "heading") {
      parts[0] = `h${str(v)}`;
    }
  }
  return parts.join(" ");
}

/** `full` keeps every named node (static text included); `within` roots the walk at one element. */
export function formatSnapshot(
  nodes: AXNode[],
  { full = false, within }: { full?: boolean; within?: number } = {},
): string {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = within == null ? nodes[0] : nodes.find((n) => n.backendDOMNodeId === within);
  if (!root) return within == null ? "(empty page)" : `No element e${within} on the page.`;

  const textOf = (n: AXNode): string =>
    str(n.name?.value) ||
    (n.childIds ?? [])
      .map((id) => byId.get(id))
      .filter((c): c is AXNode => !!c)
      .map(textOf)
      .join(" ");

  const walk = (n: AXNode, depth: number): string[] => {
    const role = str(n.role?.value);
    const name = str(n.name?.value);
    const kids = (d: number) =>
      (n.childIds ?? []).flatMap((id) => {
        const c = byId.get(id);
        return c ? walk(c, d) : [];
      });
    const pad = "  ".repeat(depth);
    // Before the ignored check: an iframe's node can be ignored while its document isn't.
    if (IFRAME.has(role)) {
      const title = name ? `iframe "${clip(name)}"` : "iframe";
      if (n.crossOrigin) return [`${pad}${title} (cross-origin, not shown)`];
      const inner = kids(depth + 1);
      return inner.length || full ? [pad + title, ...inner] : [];
    }
    // ListMarker is a list's bullet or number: pure noise in a diff.
    if (n.ignored || role === "InlineTextBox" || role === "ListMarker") return kids(depth);

    if (NATIVE[role]) return [pad + describe(n, NATIVE[role], name)];
    if (INTERACTIVE.has(role)) {
      // A button's or link's text is its name; walking in would repeat it.
      const inner = role === "button" || role === "link" || role === "clickable" ? [] : kids(depth + 1);
      return [pad + describe(n, role, name), ...inner];
    }
    if (LIVE.has(role)) {
      const text = name || textOf(n);
      return text ? [pad + describe(n, role, text)] : [];
    }
    if (role === "heading") return [pad + describe(n, role, name || textOf(n))];
    if (LANDMARKS.has(role)) {
      const inner = kids(depth + 1);
      return inner.length || full ? [pad + describe(n, role, name), ...inner] : [];
    }
    if (full && name && role !== "RootWebArea") {
      // Static text repeats its parent's name more often than not.
      return [
        pad + (role === "StaticText" ? `"${clip(name)}"` : describe(n, role, name)),
        ...kids(depth + 1),
      ];
    }
    return kids(depth);
  };

  const lines = walk(root, 0);
  // Not cut here: diffs need the whole page. The agent tools cut what they show.
  return lines.length ? lines.join("\n") : "(nothing actionable on the page)";
}

/**
 * What changed between two snapshots, as `-`/`+` lines (indentation dropped).
 * A multiset diff, not an ordered one: an agent needs what appeared and what
 * went away, not where. Empty when nothing changed.
 */
export function diffSnapshot(prev: string, next: string): string[] {
  const count = (lines: string[]) => {
    const m = new Map<string, number>();
    for (const l of lines) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const a = prev.split("\n").map((l) => l.trim());
  const b = next.split("\n").map((l) => l.trim());
  const left = count(b);
  const removed: string[] = [];
  for (const l of a) {
    const n = left.get(l) ?? 0;
    if (n) left.set(l, n - 1);
    else removed.push(`- ${l}`);
  }
  const right = count(a);
  const added: string[] = [];
  for (const l of b) {
    const n = right.get(l) ?? 0;
    if (n) right.set(l, n - 1);
    else added.push(`+ ${l}`);
  }
  return [...removed, ...added];
}

/** Each named ref in a snapshot with what its line says before the ref: `[12, 'button "Run"']`. */
export function refNames(snapshot: string): [number, string][] {
  return [...snapshot.matchAll(/^\s*(\S+ ".*") \[e(\d+)\]/gm)].map((m) => [Number(m[2]), m[1]]);
}

/** The one ref whose line says `name` (see refNames); null if none or several do. */
export function refNamed(snapshot: string, name: string): number | null {
  const hits = refNames(snapshot).filter(([, n]) => n === name);
  return hits.length === 1 ? hits[0][0] : null;
}
