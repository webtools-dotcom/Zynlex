/**
 * The script sandbox against the same cases as zynlex-mcp's Rust tests
 * (src-tauri/src/bin/zynlex-mcp.rs): replies must be identical.
 */
import { describe, expect, it } from "vitest";
import { runScript } from "../src/sandbox";

async function onFakePage(code: string, writes: number) {
  const calls: string[] = [];
  const host = async (tool: string, args: Record<string, unknown>): Promise<[boolean, string]> => {
    const op = String(args.op ?? "");
    calls.push(args.since !== undefined ? `${op} since` : op);
    if (tool !== "page") return [true, ""];
    if (op === "writes" && args.since === undefined) return [true, '{"last":10}'];
    if (op === "writes") {
      const list = Array.from({ length: writes }, (_, i) => ({
        method: "POST",
        url: `http://localhost:5173/api/b${i}`,
        status: 201,
        mocked: false,
      }));
      return [true, JSON.stringify({ last: 10 + writes, list })];
    }
    if (op === "act" && args.selector === "#fail")
      return [false, 'No element matches "#fail" after waiting.'];
    if (op === "goto")
      return [true, '{"url":"http://localhost:5173/cart","unsettled":null,"dialog":null}'];
    if (op === "problems") return [true, '{"lines":[]}'];
    return [true, '{"dialog":null}'];
  };
  const [ok, text] = await runScript(code, "", host);
  return { ok, text, calls };
}
const run = (code: string) => runScript(code, "", async () => [false, "no app"]);

describe("script sandbox (parity with zynlex-mcp.rs)", () => {
  it("lists what ran and what was sent when a script fails", async () => {
    const { ok, text } = await onFakePage(
      "await page.goto('http://localhost:5173/cart'); await page.click('#a'); await page.click('#a'); await page.fill('#b', 'hunter2'); await page.click('#fail');",
      7,
    );
    expect(ok).toBe(false);
    const lines = text.split("\n");
    expect(lines[0]).toMatch(/^Script failed at line 1: Error: No element matches/);
    expect(lines[1]).toBe('Done before it failed: goto /cart, clicked "#a" ×2, filled "#b".');
    expect(lines[2]).toBe(
      "Sent before it failed: POST /api/b0 201, POST /api/b1 201, POST /api/b2 201, POST /api/b3 201, POST /api/b4 201 (+2 more); a rerun sends these again.",
    );
    expect(text).not.toContain("hunter2");
    const clicks = Array.from({ length: 12 }, (_, i) => `await page.click('#s${i}'); `).join("");
    const r = await onFakePage(`${clicks} await page.click('#fail');`, 0);
    expect(r.text).toContain('Done before it failed: (4 earlier) clicked "#s4",');
    expect(r.text).not.toContain("Sent before");
  });

  it("keeps the success reply unchanged", async () => {
    const { ok, text, calls } = await onFakePage(
      "await page.goto('http://localhost:5173/cart'); await page.click('#a'); return 1;",
      3,
    );
    expect(ok).toBe(true);
    expect(text).toBe("1\nNo new errors or failed requests.");
    expect(calls).not.toContain("writes since");
    expect(calls).not.toContain("unsize");
  });

  it("takes a script's phone size off at the end", async () => {
    const { calls } = await onFakePage(
      "await page.setViewportSize({ width: 375, height: 700 }); await page.goto('http://localhost:5173/'); await page.click('#fail');",
      0,
    );
    expect(calls.indexOf("goto")).toBeLessThan(calls.indexOf("size"));
    expect(calls.at(-1)).toBe("unsize");
  });

  it("runs sandboxed", async () => {
    expect(await run("return { n: [1, 2].map((x) => x * 2) };")).toEqual([true, '{"n":[2,4]}']);
    expect(await run("console.log('hi', { a: 1 });")).toEqual([
      true,
      'Done (nothing returned).\nLog:\nhi {"a":1}',
    ]);
    expect(await run("throw new Error('boom');")).toEqual([
      false,
      "Script failed at line 1: Error: boom",
    ]);
    let [ok, text] = await run("return (;");
    expect(ok || !text.startsWith("Script error:")).toBe(false);
    [ok, text] = await run("await new Promise(() => {});");
    expect(!ok && text.includes("never settles")).toBe(true);
    [ok, text] = await run("return await zynlex.script({ code: '1' });");
    expect(!ok && text.includes("A script can't start another script")).toBe(true);
    expect(await run("await new Promise((r) => setTimeout(r, 10)); return 'waited';")).toEqual([
      true,
      "waited",
    ]);
    [ok, text] = await run("");
    expect(!ok && text.startsWith("Pass code")).toBe(true);
    expect(
      await run(
        "await page.setViewportSize({ width: 375, height: 700 }); return page.viewportSize();",
      ),
    ).toEqual([true, '{"width":375,"height":700}']);
  });

  it("has no files or network, and a memory cap", async () => {
    const [, t] = await run("return [typeof require, typeof process, typeof fetch].join(',');");
    expect(t).toBe("undefined,undefined,undefined");
    const [ok] = await run("const a = []; for (;;) a.push('x'.repeat(1e6));");
    expect(ok).toBe(false);
  });

  it("drops dialog handlers with removeAllListeners", async () => {
    const answers: unknown[] = [];
    const host = async (_t: string, args: Record<string, unknown>): Promise<[boolean, string]> => {
      if (args.op === "act") return [true, '{"dialog":{"type":"confirm","message":"Return it?"}}'];
      if (args.op === "dialog") answers.push(args.accept);
      if (args.op === "problems") return [true, '{"lines":[]}'];
      return [true, '{"dialog":null}'];
    };
    const [ok, text] = await runScript(
      "page.on('dialog', d => d.accept()); await page.click('#a'); page.removeAllListeners('dialog'); await page.click('#a'); return 'done';",
      "",
      host,
    );
    expect(ok).toBe(true);
    expect(answers).toEqual([true, false]);
    expect(text).toContain('Dismissed confirm "Return it?" (no page.on("dialog") handler).');
  });

  it("says why a script stopped, even if the cleanup is slower than the worker's exit", async () => {
    const [ok, why] = await runScript(
      "await page.goto('http://localhost:5173/'); await page.setViewportSize({ width: 375, height: 700 }); await new Promise(() => {});",
      "",
      async (_tool, args) => {
        if (args.op === "unsize") await new Promise((r) => setTimeout(r, 1000));
        return [true, "{}"];
      },
    );
    expect(ok).toBe(false);
    expect(why).toContain("never settles");
  });
});
