/**
 * The built server (dist/zynlex.mjs) as an agent sees it: MCP over stdio,
 * a script that reproduces a bug, then the same script after the fix.
 */
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixture } from "./fixture";

const here = resolve(__dirname, "..");
let server: ChildProcessWithoutNullStreams;
let app: { url: string; close: () => void };
const waiting = new Map<number, (v: Record<string, unknown>) => void>();
let id = 0;

function rpc(method: string, params: object = {}): Promise<Record<string, unknown>> {
  const n = ++id;
  return new Promise((res) => {
    waiting.set(n, res);
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`);
  });
}
async function tool(name: string, args: object = {}): Promise<{ text: string; isError: boolean }> {
  const r = (await rpc("tools/call", { name, arguments: args })) as {
    result: { content: { text: string }[]; isError: boolean };
  };
  return { text: r.result.content[0].text, isError: r.result.isError };
}

beforeAll(async () => {
  execFileSync(process.execPath, ["build.mjs"], { cwd: here });
  app = await startFixture();
  server = spawn(process.execPath, [resolve(here, "dist/zynlex.mjs"), "mcp"], { cwd: here });
  createInterface({ input: server.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  });
});

afterAll(() => {
  server?.stdin.end();
  app?.close();
});

describe("zynlex mcp", () => {
  it("speaks MCP: initialize and the tool list", async () => {
    const init = (await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} })) as {
      result: { serverInfo: { name: string }; instructions: string };
    };
    expect(init.result.serverInfo.name).toBe("zynlex");
    expect(init.result.instructions).toContain("one `script` call");
    const list = (await rpc("tools/list")) as { result: { tools: { name: string }[] } };
    const names = list.result.tools.map((t) => t.name);
    expect(names).toContain("script");
    expect(names).toContain("snapshot");
    expect(names).not.toContain("recording");
  });

  it("reproduces a bug in one script call", async () => {
    const r = await tool("script", {
      code: `await page.goto('${app.url}');
await page.fill('#text', 'hello');
const [resp] = await Promise.all([
  page.waitForResponse(r => r.url().includes('/api/comment')),
  page.click('#post'),
]);
return { status: resp.status(), comments: await page.locator('#comments li').allTextContents() };`,
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('{"status":404,"comments":["Anna: hi"]}');
    expect(r.text).toMatch(/1 failed requests:\n {2}net-\d+ POST 404 \/api\/comment/);
  });

  it("reports a script that fails with what it already did", async () => {
    const r = await tool("script", {
      code: `await page.goto('${app.url}'); await page.fill('#text', 'x'); await page.click('#post'); await page.click('#missing', { timeout: 500 });`,
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^Script failed at line 1:/);
    expect(r.text).toContain('Done before it failed: goto /, filled "#text", clicked "#post".');
    expect(r.text).toMatch(/Sent before it failed: POST \/api\/comment 404/);
  });

  it("starts a new browser when the old one dies", async () => {
    // Kill the browser this server launched (its direct children).
    if (process.platform === "win32") {
      execFileSync("powershell", [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${server.pid}" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
      ]);
    } else {
      execFileSync("pkill", ["-KILL", "-P", String(server.pid)]);
    }
    await new Promise((r) => setTimeout(r, 1000));
    const r = await tool("script", {
      code: `await page.goto('${app.url}'); return await page.title();`,
    });
    // The first call after the crash may report the loss; the server must survive and recover.
    const again = r.isError
      ? await tool("script", { code: `await page.goto('${app.url}'); return await page.title();` })
      : r;
    expect(again.isError).toBe(false);
    expect(again.text).toContain("Fixture");
    expect(server.exitCode).toBeNull();
  });

  it("refuses an unknown tool", async () => {
    const r = await tool("recording");
    expect(r.isError).toBe(true);
  });
});
