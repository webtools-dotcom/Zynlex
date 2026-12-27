/**
 * Iframes from another site. The page's own scripts can't look inside one, and
 * Chromium runs most of them in another process, which CDP reaches through a
 * session of its own. Here each frame the engine enters gets a number, and
 * whatever comes out of it carries that number: node ids (so refs) are offset
 * by it, object ids prefixed. `cdp` reads it back and sends the call to the
 * right place, so the engine's clicks, reads and checks work in a frame as
 * they do in the page. Frame 0 is the tab's own page.
 */
import type { Host } from "@/agent/host";
import { QUERY } from "@/agent/query";

/** Node ids stay far below this. */
const STEP = 1e9;
export const frameOf = (ref: number) => Math.floor(ref / STEP);
export const inFrame = (frame: number, id: number) => frame * STEP + id;

interface Frame {
  tabId: string;
  id: string;
  parent: number;
  /** The CDP session it answers on: its own, or its parent's when they share a process. */
  session?: string;
  own: boolean;
}
type Point = { x: number; y: number };
type Obj = Record<string, unknown>;

/** The frame can't be used, and trying again won't change that. */
export class FrameRefused extends Error {}

export function frameRouter(host: () => Host) {
  // ponytail: never shrinks; an entry is a few strings, and numbers can't be reused while refs hold them.
  const frames: (Frame | null)[] = [null];
  const sessionOf = (frame: number) => frames[frame]?.session;

  /** Marks what a call in `frame` returned as that frame's. */
  function tag(r: Obj, frame: number): void {
    const handle = (o: unknown) => {
      const v = o as { objectId?: string } | undefined;
      if (v?.objectId) v.objectId = `f${frame}|${v.objectId}`;
    };
    handle(r.object);
    if (Array.isArray(r.result)) for (const p of r.result) handle((p as Obj).value);
    else handle(r.result);
    const node = r.node as { backendNodeId?: number } | undefined;
    if (node?.backendNodeId) node.backendNodeId = inFrame(frame, node.backendNodeId);
    for (const n of (r.nodes ?? []) as { backendDOMNodeId?: number }[]) {
      if (n.backendDOMNodeId) n.backendDOMNodeId = inFrame(frame, n.backendDOMNodeId);
    }
  }

  async function cdp<T = Obj>(
    tabId: string,
    method: string,
    params: object = {},
    frame = 0,
  ): Promise<T> {
    const p: Obj = { ...params };
    if (typeof p.backendNodeId === "number" && p.backendNodeId >= STEP) {
      frame = frameOf(p.backendNodeId);
      p.backendNodeId %= STEP;
    }
    for (const key of ["objectId", "promiseObjectId"]) {
      const m = /^f(\d+)\|(.*)$/s.exec(String(p[key] ?? ""));
      if (!m) continue;
      frame = Number(m[1]);
      p[key] = m[2];
    }
    if (!frame) return host().cdp<T>(tabId, method, params);
    const f = frames[frame];
    if (!f || f.tabId !== tabId) throw new Error("No node: that frame is gone.");
    let r: Obj;
    if (method === "Runtime.evaluate" && !f.own) {
      // Shares its parent's process: run in the page's own world, by way of its document.
      const doc = await documentOf(tabId, f);
      const { object } = await host().cdp<{ object: { objectId: string } }>(
        tabId,
        "DOM.resolveNode",
        { backendNodeId: doc },
        f.session,
      );
      const { expression, objectGroup, returnByValue, userGesture } = p;
      r = await host().cdp(
        tabId,
        "Runtime.callFunctionOn",
        {
          objectId: object.objectId,
          functionDeclaration: `function () { return (${String(expression)}\n); }`,
          objectGroup,
          returnByValue,
          userGesture,
        },
        f.session,
      );
    } else {
      r = await host().cdp(tabId, method, p, f.session);
    }
    tag(r, frame);
    if (method === "DOM.getContentQuads" || method === "DOM.getBoxModel") {
      const by = await shift(tabId, frame);
      const model = (r.model ?? {}) as Record<string, unknown>;
      for (const quad of [...((r.quads ?? []) as number[][]), ...Object.values(model)]) {
        if (!Array.isArray(quad)) continue;
        for (let i = 0; i < quad.length; i++) quad[i] += i % 2 ? by.y : by.x;
      }
    }
    return r as T;
  }

  /** The iframe element holding `f`, as its parent's own node id. */
  async function owner(tabId: string, f: Frame): Promise<number> {
    const r = await host().cdp<{ backendNodeId: number }>(
      tabId,
      "DOM.getFrameOwner",
      { frameId: f.id },
      sessionOf(f.parent),
    );
    return r.backendNodeId;
  }

  async function documentOf(tabId: string, f: Frame): Promise<number> {
    const { node } = await host().cdp<{ node: { contentDocument?: { backendNodeId: number } } }>(
      tabId,
      "DOM.describeNode",
      { backendNodeId: await owner(tabId, f), depth: 1, pierce: true },
      f.session,
    );
    if (!node.contentDocument) throw new Error("That frame's document isn't here.");
    return node.contentDocument.backendNodeId;
  }

  /** Where the frame's own (0, 0) lies in the tab's view. */
  async function origin(tabId: string, frame: number): Promise<Point> {
    const { model } = await cdp<{ model: { content: number[] } }>(tabId, "DOM.getBoxModel", {
      backendNodeId: await ownerRef(tabId, frame),
    });
    return { x: model.content[0], y: model.content[1] };
  }

  /** What to add to a box CDP gives for something in `frame`: it counts from the process's outermost frame. */
  async function shift(tabId: string, frame: number): Promise<Point> {
    const f = frames[frame];
    if (!f) return { x: 0, y: 0 };
    return f.own ? origin(tabId, frame) : shift(tabId, f.parent);
  }

  /** The ref of the iframe element that holds `frame`. */
  async function ownerRef(tabId: string, frame: number): Promise<number> {
    const f = frames[frame] as Frame;
    return inFrame(f.parent, await owner(tabId, f));
  }

  /**
   * The number of the frame with CDP id `id` inside frame `parent`, attached
   * to if it has a process of its own. Refuses one whose address the agent
   * may not use: a page in scope could otherwise embed any site and read it.
   */
  async function enter(tabId: string, parent: number, id: string): Promise<number> {
    let frame = frames.findIndex((f) => f?.tabId === tabId && f.id === id);
    const address = async () => {
      const r = await cdp<{ result: { value?: unknown } }>(
        tabId,
        "Runtime.evaluate",
        { expression: "location.href", returnByValue: true },
        frame,
      );
      return String(r.result.value);
    };
    let url = frame > 0 ? await address().catch(() => null) : null;
    if (url == null) {
      const session = await host()
        .cdp<{ sessionId: string }>(tabId, "Target.attachToTarget", { targetId: id, flatten: true })
        .then(
          (r) => r.sessionId,
          () => undefined,
        );
      const f: Frame = {
        tabId,
        id,
        parent,
        session: session ?? sessionOf(parent),
        own: session != null,
      };
      if (session) await host().cdp(tabId, "DOM.enable", {}, session);
      if (frame > 0) frames[frame] = f;
      else frame = frames.push(f) - 1;
      url = await address();
    }
    // about:srcdoc and about:blank hold what the page itself put there.
    const scope = host().tab(tabId)?.workspaceId ?? "";
    if (!/^(about|data|blob):/.test(url) && !host().canUse(url, scope)) {
      throw new FrameRefused(
        `That iframe is from ${new URL(url).origin}, outside your scope: ${host().scope}. Mock what it does, or ask the developer to allow that origin.`,
      );
    }
    return frame;
  }

  /**
   * Runs `run(expression, frame)` for an expression made with the selector
   * engine, moving into each frame from another site its selector leads into
   * (the engine stops there, saying how many parts of the selector it used).
   */
  async function across<T>(
    tabId: string,
    make: (query: string) => string,
    run: (expression: string, frame: number) => Promise<T>,
    failed: (r: T) => string | undefined,
  ): Promise<{ r: T; frame: number }> {
    let frame = 0;
    let used = 0;
    for (;;) {
      const query = (from: number) => `((s, r) => ${QUERY}(s, r, ${from}))`;
      const r = await run(make(query(used)), frame);
      const stop = /zynlex-frame:(\{.*\})/.exec(failed(r) ?? "");
      if (!stop) return { r, frame };
      const { sel, parts } = JSON.parse(stop[1]) as { sel: string; parts: number };
      const at = await cdp<{ result: { objectId?: string } }>(
        tabId,
        "Runtime.evaluate",
        { expression: `${query(0)}(${JSON.stringify(sel)})[0]` },
        frame,
      );
      if (!at.result.objectId) throw new Error("No element matches: that iframe is gone.");
      const { node } = await cdp<{ node: { frameId?: string } }>(tabId, "DOM.describeNode", {
        objectId: at.result.objectId,
      });
      if (!node.frameId) throw new Error("No element matches: that iframe hasn't loaded yet.");
      frame = await enter(tabId, frame, node.frameId).catch((e) => {
        throw e instanceof FrameRefused
          ? e
          : new Error("No element matches: that iframe hasn't loaded yet.");
      });
      used += parts;
    }
  }

  return { cdp, enter, origin, ownerRef, across };
}
