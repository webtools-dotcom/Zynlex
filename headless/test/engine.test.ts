/**
 * The real engine (src/agent/engine.ts) on real headless Chrome through
 * CdpHost: the tools an agent calls, against a small app.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runTool, setHost } from "@/agent/engine";
import { type Connection, launch } from "../src/browser";
import { CdpHost } from "../src/cdpHost";
import { runScript } from "../src/sandbox";
import { startFixture } from "./fixture";

let conn: Connection;
/** The last page outline a reply showed ("Unchanged" replies don't repeat it). */
let lastPage = "";
async function call(tool: string, args: Record<string, unknown> = {}): Promise<string> {
  const out = await runTool(tool, args);
  if (/\[e\d+\]/.test(out)) lastPage = out;
  return out;
}
/** A ref from the current page by role and name. */
async function ref(role: string, name: string): Promise<string> {
  await call("snapshot", { full: true });
  const hit = new RegExp(`${role} "${name}" \\[(e\\d+)\\]`).exec(lastPage)?.[1];
  if (!hit)
    throw new Error(`No ${role} "${name}" in:
${lastPage}`);
  return hit;
}
let app: { url: string; close: () => void };

beforeAll(async () => {
  app = await startFixture();
  conn = launch();
  setHost(new CdpHost(conn, { outDir: mkdtempSync(join(tmpdir(), "zynlex-test-")), downloads: true }));
});

/** Runs a script as the MCP server does. */
const script = (code: string) =>
  runScript(code, "", (tool, args) =>
    runTool(tool, args).then(
      (t): [boolean, string] => [true, t],
      (e): [boolean, string] => [false, e instanceof Error ? e.message : String(e)],
    ),
  );

afterAll(async () => {
  await conn?.close();
  app?.close();
});

describe("headless engine", () => {
  it("opens the app and lists it as a tab", async () => {
    const opened = await call("open", { url: app.url });
    expect(opened).toContain(`${app.url} "Fixture"`);
    const tabs = await runTool("tabs", {});
    expect(tabs).toMatch(/Tabs you can use/);
    expect(tabs).toContain("(opened by you)");
  });

  it("opens any site by default; --allow narrows it to those origins and loopback", () => {
    const fake = { onEvent() {}, send: async () => ({}) } as unknown as Connection;
    const outDir = mkdtempSync(join(tmpdir(), "zynlex-test-"));
    const open = new CdpHost(fake, { outDir });
    expect(open.canUse("https://example.com/")).toBe(true);
    expect(open.scope).toBe("any site");
    const narrow = new CdpHost(fake, { outDir, allow: ["https://staging.example.com"] });
    expect(narrow.canUse("https://example.com/")).toBe(false);
    expect(narrow.canUse("https://staging.example.com/a")).toBe(true);
    expect(narrow.canUse("http://localhost:5173/")).toBe(true);
  });

  it("snapshots with refs, acts on them, and reports what it caused", async () => {
    const box = await ref("textbox", "Comment");
    const post = await ref("button", "Post");
    const out = await call("act", {
      steps: [
        { action: "type", ref: box, text: "hello" },
        { action: "click", ref: post },
      ],
    });
    expect(out).toContain('Typed "hello"');
    expect(out).toMatch(/POST 404 \/api\/comment/);
  });

  it("groups errors and failed requests", async () => {
    await call("act", { action: "click", ref: await ref("button", "Boom") });
    const errors = await runTool("errors", {});
    expect(errors).toMatch(/TypeError: Cannot read properties of null/);
    expect(errors).toMatch(/POST 404 \/api\/comment/);
  });

  it("answers a confirm dialog", async () => {
    const opened = await call("act", { action: "click", ref: await ref("button", "Delete") });
    expect(opened).toMatch(/confirm dialog is open: "Delete it\?"/);
    const done = await runTool("act", { action: "accept" });
    expect(done).toMatch(/Accepted the confirm dialog/);
    expect(done).toContain('"Deleted"');
  });

  it("mocks an API through Fetch, and marks it", async () => {
    const added = await runTool("mock", {
      action: "add",
      url: "*/api/orders",
      status: 500,
      body: "{}",
    });
    expect(added).toMatch(/Added mock/);
    const check = await runTool("check", { reload: true });
    expect(check).toMatch(/500/);
    expect(await runTool("eval", { code: "document.querySelector('#orders').textContent" })).toBe(
      '"error 500"',
    );
    const net = await runTool("network", { match: "orders" });
    expect(net).toMatch(/GET 500 .*\/api\/orders \(mocked\)/);
    expect(await runTool("mock", { action: "clear" })).toMatch(/Removed your 1 rule/);
  });

  it("runs the script tool's page ops", async () => {
    const goto = JSON.parse(await runTool("page", { op: "goto", url: app.url }));
    expect(goto.url).toBe(app.url);
    await runTool("page", { op: "act", action: "type", selector: "#text", text: "x" });
    const mark = JSON.parse(await runTool("page", { op: "responses" })).last;
    await runTool("page", { op: "act", action: "click", selector: "#post" });
    const after = JSON.parse(await runTool("page", { op: "responses", since: mark }));
    expect(after.list.map((r: { status: number }) => r.status)).toContain(404);
    const writes = JSON.parse(await runTool("page", { op: "writes", since: 0 }));
    expect(writes.list.some((w: { method: string }) => w.method === "POST")).toBe(true);
    const problems = JSON.parse(await runTool("page", { op: "problems" }));
    expect(problems.lines.join("\n")).toMatch(/POST 404/);
  });

  it("runs a script with upload, drag, mouse and route", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "zynlex-up-")), "photo.png");
    writeFileSync(file, "x");
    const [ok, text] = await runScript(
      `await page.route('**/api/orders', r => r.fulfill({ status: 200, json: [1, 2, 3] }));
       await page.goto(${JSON.stringify(app.url)});
       const orders = await page.textContent('#orders');
       await page.setInputFiles('#file', ${JSON.stringify(file)});
       const upload = await page.textContent('#drop');
       await page.locator('#src').dragTo(page.locator('#dst'));
       const drag = await page.textContent('#drop');
       await page.mouse.click(5, 5);
       return { orders, upload, drag, clicked: await page.textContent('#clicked') };`,
      "",
      (tool, args) =>
        runTool(tool, args).then(
          (t): [boolean, string] => [true, t],
          (e): [boolean, string] => [false, e instanceof Error ? e.message : String(e)],
        ),
    );
    expect(ok, text).toBe(true);
    expect(text).toContain('"orders":"3 orders"');
    expect(text).toContain('"upload":"file photo.png"');
    expect(text).toContain('"drag":"Card dropped"');
    expect(text).toContain('"clicked":"5,5"');
    // The route ended with the script.
    expect(await runTool("mock", { action: "list" })).toMatch(/No mocks/);
  });

  it("aborts, emulates dark mode and runs init scripts before the page, until the script ends", async () => {
    const script = (code: string) =>
      runScript(code, "", (tool, args) =>
        runTool(tool, args).then(
          (t): [boolean, string] => [true, t],
          (e): [boolean, string] => [false, e instanceof Error ? e.message : String(e)],
        ),
      );
    const read = `return [await page.textContent('#orders'), await page.textContent('#boot')].join(' | ')`;
    // Headless follows the machine's own theme: emulate the other one, so it shows.
    const dark = await runTool("eval", { code: "matchMedia('(prefers-color-scheme: dark)').matches" });
    const [own, other] = dark === "true" ? ["dark", "light"] : ["light", "dark"];
    const setup = `await page.route('**/api/orders', r => r.abort());
       await page.emulateMedia({ colorScheme: '${other}' });
       await page.addInitScript((v) => { window.seed = v; }, 'seeded');`;
    // On the open tab, then (another origin: localhost) on a tab the goto opens.
    for (const url of [app.url, app.url.replace("127.0.0.1", "localhost")]) {
      const [ok, text] = await script(
        `${setup} await page.goto(${JSON.stringify(url)});
         const near = await page.evaluate(() => fetch('/api/orders/1').then((r) => r.status));
         const seen = [await page.textContent('#orders'), await page.textContent('#boot')].join(' | ');
         return near + ' ' + seen;`,
      );
      expect(ok, text).toBe(true);
      // Exactly that URL: /api/orders/1 still reached the server.
      expect(text).toContain(`404 error TypeError | seeded ${other}`);
      // All of it ended with the script.
      const [, after] = await script(`await page.goto(${JSON.stringify(url)}); ${read}`);
      expect(after).toContain(`2 orders | none ${own}`);
    }
    // Stopped halfway (it waits for nothing), it leaves nothing behind either.
    const [done, why] = await script(
      `${setup} await page.route('**/api/orders/1', r => r.fulfill({ status: 503 }));
       await page.goto(${JSON.stringify(app.url)}); await new Promise(() => {});`,
    );
    expect(done).toBe(false);
    expect(why).toContain("never settles");
    expect(await runTool("mock", { action: "list" })).toMatch(/No mocks/);
    const [, clean] = await script(`await page.goto(${JSON.stringify(app.url)}); ${read}`);
    expect(clean).toContain(`2 orders | none ${own}`);
    const [ok, text] = await script(
      `await page.route('**/api/x', (r) => r.request().method() === 'POST' ? r.abort() : r.continue());`,
    );
    expect(ok).toBe(false);
    expect(text).toContain("blocks every method");
  });

  it("works pickers, styled and late controls, shadow DOM and filters as Playwright does", async () => {
    const [ok, text] = await script(
      `const logs = [];
       page.on('console', (m) => logs.push(m.text()));
       const r = {};
       const out = () => page.textContent('#out');
       r.status = (await page.goto(${JSON.stringify(`${app.url}hard`)})).status();
       await page.fill('#date', '2026-12-31');
       await page.fill('#range', '7');
       r.values = [await page.inputValue('#date'), await page.inputValue('#range')];
       await page.check('#cb');
       r.checked = await page.isChecked('#cb');
       await page.selectOption('#multi', ['a', 'c']);
       r.multi = await page.evaluate(() => [...multi.selectedOptions].map((o) => o.value));
       await page.dblclick('#dbl');
       r.dbl = await out();
       await page.click('#ctx', { button: 'right' });
       r.ctx = await out();
       await page.getByRole('button', { name: 'Inside' }).click();
       r.shadow = await out();
       await page.evaluate(() => { setTimeout(() => { late.disabled = false; }, 700); });
       await page.click('#late');
       r.late = await out();
       await page.locator('.row').filter({ has: page.getByText('Pear') }).getByRole('button').click();
       r.has = await out();
       r.counts = [
         await page.locator('.row').filter({ hasNotText: 'Pear' }).count(),
         await page.getByRole('heading', { name: 'Same', level: 3 }).count(),
         await page.getByText(/^\\d+ items$/).count(),
         await page.locator('#nope').or(page.locator('#txt')).count(),
       ];
       await page.locator('#txt').pressSequentially("a.'(é");
       r.typed = await page.inputValue('#txt');
       r.keys = await page.evaluate(() => keys);
       await page.evaluate(() => console.log('hello'));
       r.logs = logs;
       r.hidden = await page.click('#hid', { timeout: 300 }).catch((e) => e.message);
       await expect(page).toHaveURL('/hard');
       await expect(page.locator('h3')).toHaveText('Same');
       await expect(page.locator('#hid')).not.toBeVisible();
       expect(r.counts).toEqual([1, 1, 1, 1]);
       r.expect = await expect(page.locator('h3')).toHaveText('Other', { timeout: 200 }).catch((e) => e.message);
       const [d] = await Promise.all([page.waitForEvent('download'), page.click('#dl')]);
       r.download = d.suggestedFilename();
       return r;`,
    );
    expect(ok, text).toBe(true);
    const r = JSON.parse(/\{.*\}/.exec(text)?.[0] ?? "null");
    expect(r).toMatchObject({
      status: 200,
      values: ["2026-12-31", "7"],
      checked: true,
      multi: ["a", "c"],
      dbl: "double",
      ctx: "context",
      shadow: "shadow",
      late: "late",
      has: "Pear",
      counts: [1, 1, 1, 1],
      typed: "a.'(é",
      keys: ["KeyA", "Period", "Quote", "Digit9+shift"],
      logs: ["hello"],
      download: "file.csv",
    });
    expect(r.hidden).toMatch(/is hidden/);
    const cards = await call("snapshot", {});
    const card = /clickable "Red shirt" \[(e\d+)\]/.exec(cards)?.[1];
    expect(await call("act", { action: "click", ref: card })).toContain('clickable "In cart"');
    expect(r.expect).toContain('toHaveText("Other"');
    expect(text).toMatch(/Downloaded file\.csv to/);
  });

  it("works in an iframe from another site: scripts, refs and what covers it", async () => {
    // Same server, other name: Chromium puts it in another process.
    const far = app.url.includes("127.0.0.1")
      ? app.url.replace("127.0.0.1", "localhost")
      : app.url.replace("localhost", "127.0.0.1");
    const embed = `await page.goto('${app.url}hard'); await page.evaluate((src) => { document.body.innerHTML = '<div style="height:900px"></div><iframe id="far" style="border:9px solid;padding:5px" width="500" height="600" src="' + src + '"></iframe>'; }, '${far}'); const f = page.frameLocator('#far');`;
    const [ok, said] = await script(`${embed}
      await f.getByLabel('Comment').fill('hello');
      await f.locator('#post').click();
      await expect(f.locator('#clicked')).toHaveText(/\\d+,\\d+/);
      return await f.locator('li').textContent();`);
    expect(said).toMatch(/^Anna: hi/);
    expect(ok).toBe(true);
    const page = await call("snapshot", {});
    const box = /textbox "Comment" \[(e\d+)\]/.exec(page)?.[1];
    expect(await call("act", { action: "type", ref: box, text: "by ref" })).toContain("by ref");
    const [, veiled] = await script(`${embed}
      await page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<div id="veil" style="position:fixed;inset:0"></div>'); });
      await f.locator('#post').click({ timeout: 500 });`);
    expect(veiled).toMatch(/covered by div#veil/);
  });

  it("says a page failed to load, and with which status", async () => {
    const [, broken] = await script(`return (await page.goto('${app.url}500')).status()`);
    expect(broken).toMatch(/^500/);
    const [ok, dead] = await script("await page.goto('http://localhost:59999/')");
    expect(ok).toBe(false);
    expect(dead).toContain("ERR_CONNECTION_REFUSED");
  });

  it("runs eval code as it is, a function body with return, or a function", async () => {
    await call("open", { url: `${app.url}hard` });
    expect(await call("eval", { code: "(() => { const a = 5; return a; })()" })).toMatch(/^5/);
    expect(await call("eval", { code: "const r = await 7;\nreturn r;" })).toMatch(/^7/);
    expect(await call("eval", { code: "() => document.title" })).toMatch(/^"Hard"/);
  });

  it("fails the call and drops the tab when the page crashes, and can go on", async () => {
    await call("open", { url: `${app.url}hard` });
    const crash = call("eval", { code: "new Promise(() => {})" }).catch((e) => String(e));
    await new Promise((r) => setTimeout(r, 500));
    const { targetInfos } = await conn.send<{ targetInfos: { targetId: string; url: string }[] }>(
      "Target.getTargets",
    );
    for (const t of targetInfos.filter((i) => i.url.endsWith("/hard"))) {
      const { sessionId } = await conn.send<{ sessionId: string }>("Target.attachToTarget", {
        targetId: t.targetId,
        flatten: true,
      });
      void conn.send("Page.crash", {}, sessionId).catch(() => {});
    }
    expect(await crash).toMatch(/crashed/);
    expect(await call("open", { url: app.url })).toContain("Fixture");
  });

  it("lists a request that got no response in network, with failed too", async () => {
    await runTool("eval", { code: "await fetch('http://nope.invalid/x').catch(() => 0)" });
    for (const args of [{ failed: true }, {}, { match: "nope.invalid" }]) {
      expect(await runTool("network", args)).toMatch(
        /No response:\n {2}net::ERR_NAME_NOT_RESOLVED http:\/\/nope\.invalid\/x/,
      );
    }
    expect(await runTool("network", { failed: true, match: "other" })).not.toMatch(/No response/);
  });

  it("emulates a phone and takes a screenshot", async () => {
    const vp = await runTool("viewport", { device: "iPhone 16" });
    expect(vp).toMatch(/iPhone 16/);
    expect(await runTool("eval", { code: "innerWidth" })).toBe("390");
    const shot = await runTool("screenshot", {});
    expect(shot).toMatch(/Saved .*zynlex-shot-.*\.png/);
    await runTool("viewport", { device: "reset" });
  });
});
