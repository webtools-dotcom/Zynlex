import { describe, expect, it } from "vitest";
import {
  type AXNode,
  diffSnapshot,
  type FrameTrees,
  formatSnapshot,
  markClickable,
  mergeFrames,
  refNamed,
  refNames,
} from "@/agent/snapshot";

let next = 0;
const node = (
  role: string,
  name = "",
  children: AXNode[] = [],
  extra: Partial<AXNode> = {},
): AXNode[] => {
  const n: AXNode = {
    nodeId: String(++next),
    role: { value: role },
    name: { value: name },
    childIds: children.filter((c) => c).map((c) => c.nodeId),
    backendDOMNodeId: next + 100,
    ...extra,
  };
  return [n];
};

/** Flattens a tree built with `tree()` into CDP's flat list, root first. */
function tree(role: string, name: string, kids: AXNode[][] = [], extra: Partial<AXNode> = {}) {
  const [n] = node(
    role,
    name,
    kids.map((k) => k[0]),
    extra,
  );
  return [n, ...kids.flat()];
}

describe("formatSnapshot", () => {
  it("keeps actionable elements with refs, and the headings and landmarks around them", () => {
    const nodes = tree("RootWebArea", "Shop", [
      tree("heading", "Checkout", [], {
        properties: [{ name: "level", value: { value: 2 } }],
      }),
      tree("generic", "", [tree("StaticText", "Some prose nobody acts on")]),
      tree("navigation", "", []),
      tree("main", "", [
        tree("textbox", "Coupon", [], { value: { value: "" } }),
        tree("button", "Apply", [tree("StaticText", "Apply")]),
        tree("button", "Pay", [], {
          properties: [{ name: "disabled", value: { value: true } }],
        }),
        tree("alert", "", [tree("StaticText", "Coupon expired")]),
      ]),
    ]);
    const out = formatSnapshot(nodes);
    const ref = (name: string) => `e${nodes.find((n) => n.name?.value === name)?.backendDOMNodeId}`;
    expect(out).toBe(
      [
        'h2 "Checkout"',
        "main",
        `  textbox "Coupon" [${ref("Coupon")}] value=""`,
        `  button "Apply" [${ref("Apply")}]`,
        `  button "Pay" [${ref("Pay")}] disabled`,
        '  alert "Coupon expired"',
      ].join("\n"),
    );
  });

  it("walks through ignored nodes and can root at one element", () => {
    const form = tree("form", "Login", [tree("button", "Sign in")]);
    const nodes = tree("RootWebArea", "", [
      tree("generic", "", [form], { ignored: true }),
      tree("button", "Elsewhere"),
    ]);
    expect(formatSnapshot(nodes)).toContain('form "Login"\n  button "Sign in"');
    const only = formatSnapshot(nodes, { within: form[0].backendDOMNodeId });
    expect(only).toContain("Sign in");
    expect(only).not.toContain("Elsewhere");
    expect(formatSnapshot(nodes, { within: 9999 })).toBe("No element e9999 on the page.");
  });

  it("full mode keeps text", () => {
    const nodes = tree("RootWebArea", "", [tree("paragraph", "", [tree("StaticText", "Hello")])]);
    expect(formatSnapshot(nodes)).toBe("(nothing actionable on the page)");
    expect(formatSnapshot(nodes, { full: true })).toContain('"Hello"');
  });
});

it("gives a clickable div a line and a ref", () => {
  const page: AXNode[] = [
    { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2"], backendDOMNodeId: 1 },
    { nodeId: "2", ignored: true, childIds: ["3"], backendDOMNodeId: 2 },
    { nodeId: "3", role: { value: "StaticText" }, name: { value: "Blue shirt" } },
  ];
  expect(formatSnapshot(markClickable(page, new Map([[2, "Blue shirt"]])))).toBe(
    'clickable "Blue shirt" [e2]',
  );
  expect(markClickable(page, new Map())).toBe(page);
});

describe("mergeFrames", () => {
  // CDP restarts AX node ids in every frame's tree; refs stay page-unique.
  const frameTree = (role: string, name: string, kids: AXNode[][] = []) => {
    const nodes = tree(role, name, kids);
    return nodes.map((n) => ({
      ...n,
      nodeId: `x${n.nodeId}`,
      childIds: n.childIds?.map((c) => `x${c}`),
    }));
  };

  it("nests a same-origin frame under its iframe, with refs act can use", () => {
    const frame = frameTree("RootWebArea", "Feedback", [
      tree("form", "", [tree("textbox", "Message"), tree("button", "Send")]),
    ]);
    const iframe = tree("Iframe", "Feedback widget");
    const ad = tree("Iframe", "Ad");
    const nodes = tree("RootWebArea", "App", [
      tree("main", "", [tree("button", "Save"), iframe]),
      ad,
      tree("Iframe", "Not loaded yet"),
    ]);
    const frames: FrameTrees = new Map<number, AXNode[] | "cross-origin">([
      [iframe[0].backendDOMNodeId as number, frame],
      [ad[0].backendDOMNodeId as number, "cross-origin"],
    ]);
    const merged = mergeFrames(nodes, frames);
    expect(merged[0]).toBe(nodes[0]);
    const ref = (name: string) => `e${frame.find((n) => n.name?.value === name)?.backendDOMNodeId}`;
    const save = `e${nodes.find((n) => n.name?.value === "Save")?.backendDOMNodeId}`;
    expect(formatSnapshot(merged)).toBe(
      [
        "main",
        `  button "Save" [${save}]`,
        '  iframe "Feedback widget"',
        "    form",
        `      textbox "Message" [${ref("Message")}] value=""`,
        `      button "Send" [${ref("Send")}]`,
        'iframe "Ad" (cross-origin, not shown)',
      ].join("\n"),
    );
    // within can root inside a frame.
    expect(formatSnapshot(merged, { within: frame[1].backendDOMNodeId })).toContain("Send");
  });

  it("walks frames inside frames, and leaves a page without frames as it was", () => {
    const inner = frameTree("RootWebArea", "", [tree("button", "Pay")]);
    const innerIframe = tree("Iframe", "Card");
    const outer = frameTree("RootWebArea", "", [innerIframe]).map((n) => ({
      ...n,
      nodeId: `y${n.nodeId}`,
      childIds: n.childIds?.map((c) => `y${c}`),
    }));
    const outerIframe = tree("Iframe", "Checkout");
    const nodes = tree("RootWebArea", "", [outerIframe]);
    const merged = mergeFrames(
      nodes,
      new Map([
        [outerIframe[0].backendDOMNodeId as number, outer],
        [innerIframe[0].backendDOMNodeId as number, inner],
      ]),
    );
    expect(formatSnapshot(merged)).toMatch(
      /^iframe "Checkout"\n {2}iframe "Card"\n {4}button "Pay" \[e\d+\]$/,
    );
    expect(mergeFrames(nodes, new Map())).toBe(nodes);
    // An iframe nobody walked shows only when it holds something (or in full mode).
    expect(formatSnapshot(nodes)).toBe("(nothing actionable on the page)");
  });
});

describe("diffSnapshot", () => {
  it("reports what appeared and what went away, ignoring indentation", () => {
    const before = 'main\n  button "Apply" [e1]\n  textbox "Coupon" [e2] value=""';
    const after =
      'main\n  button "Apply" [e1]\n  textbox "Coupon" [e2] value="SAVE20"\n  alert "Expired"';
    expect(diffSnapshot(before, after)).toEqual([
      '- textbox "Coupon" [e2] value=""',
      '+ textbox "Coupon" [e2] value="SAVE20"',
      '+ alert "Expired"',
    ]);
    expect(diffSnapshot(before, before)).toEqual([]);
  });

  it("counts repeated lines", () => {
    expect(diffSnapshot('link "More"\nlink "More"', 'link "More"')).toEqual(['- link "More"']);
  });
});

describe("refNames / refNamed", () => {
  const before = [
    "main",
    '  textbox "Search" [e12] value="yo"',
    '  button "Run" [e13]',
    "  button [e14]",
  ].join("\n");
  const after = [
    "main",
    '  textbox "Search" [e40] value=""',
    '  button "Run" [e41]',
    '  link "Run" [e42]',
  ].join("\n");

  it("finds a redrawn element by its role and name, ignoring value and states", () => {
    // The unnamed button has nothing to find it by again, so it isn't listed.
    expect(refNames(before)).toEqual([
      [12, 'textbox "Search"'],
      [13, 'button "Run"'],
    ]);
    expect(refNamed(after, 'textbox "Search"')).toBe(40);
    expect(refNamed(after, 'button "Run"')).toBe(41);
  });

  it("gives up on a missing name or several matches", () => {
    expect(refNamed(`${after}\n  button "Run" [e43]`, 'button "Run"')).toBeNull();
    expect(refNamed(after, 'button "Stop"')).toBeNull();
  });
});
