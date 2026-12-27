import { describe, expect, it } from "vitest";
import { FrameRefused, frameOf, frameRouter, inFrame } from "@/agent/frames";
import type { Host } from "@/agent/host";

/** A tab with one iframe (frame id F, node 7) in a process of its own, 100,50 into the page. */
function fake(address: string) {
  const calls: string[] = [];
  const host = {
    tab: () => ({ workspaceId: "w" }),
    canUse: (url: string) => url.startsWith("http://localhost"),
    scope: "localhost",
    cdp: async (_tab: string, method: string, params: Record<string, unknown>, session?: string) => {
      calls.push(`${session ?? "page"} ${method} ${params.backendNodeId ?? params.objectId ?? ""}`);
      if (method === "Target.attachToTarget") return { sessionId: "S" };
      if (method === "Runtime.evaluate") return { result: { value: address } };
      if (method === "DOM.getFrameOwner") return { backendNodeId: 7 };
      if (method === "DOM.getBoxModel") return { model: { content: [100, 50, 300, 50] } };
      if (method === "DOM.getContentQuads") return { quads: [[1, 2, 3, 4]] };
      if (method === "DOM.resolveNode") return { object: { objectId: "o1" } };
      return {};
    },
  } as unknown as Host;
  return { calls, router: frameRouter(() => host) };
}

describe("frames from another site", () => {
  it("sends calls about a frame's nodes and objects to that frame, and moves its boxes", async () => {
    const { calls, router } = fake("http://localhost:4000/");
    const frame = await router.enter("t", 0, "F");
    const ref = inFrame(frame, 12);
    expect(frameOf(ref)).toBe(frame);
    const { quads } = await router.cdp<{ quads: number[][] }>("t", "DOM.getContentQuads", {
      backendNodeId: ref,
    });
    expect(quads).toEqual([[101, 52, 103, 54]]);
    const { object } = await router.cdp<{ object: { objectId: string } }>("t", "DOM.resolveNode", {
      backendNodeId: ref,
    });
    await router.cdp("t", "Runtime.callFunctionOn", { objectId: object.objectId });
    expect(calls).toContain("S DOM.getContentQuads 12");
    expect(calls).toContain("S Runtime.callFunctionOn o1");
    await router.cdp("t", "DOM.focus", { backendNodeId: 12 });
    expect(calls).toContain("page DOM.focus 12");
  });

  it("refuses a frame whose address the agent may not use, each time", async () => {
    const { router } = fake("https://bank.example/");
    await expect(router.enter("t", 0, "F")).rejects.toThrow(FrameRefused);
    await expect(router.enter("t", 0, "F")).rejects.toThrow(/https:\/\/bank\.example, outside/);
  });
});
