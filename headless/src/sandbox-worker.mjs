// The `script` tool's sandbox, worker side: QuickJS (the sync WASM build) with
// the same globals as zynlex-mcp's Rust version (src-tauri/src/bin/zynlex-mcp.rs):
// __host(tool, argsJson) -> '{"ok":bool,"text":string}', __sleep(ms), __tab.
// __host blocks on Atomics.wait while the main thread does the real work over
// CDP, then reads the answer from shared memory. No files, no network, no
// timers beyond a sleep; 64 MB and a time limit.
import { parentPort, workerData } from "node:worker_threads";
import { getQuickJS } from "quickjs-emscripten";

const { code, tab, shared, limitMs, runtime } = workerData;
const flag = new Int32Array(shared, 0, 2);
const bytes = new Uint8Array(shared, 8);
const deadline = Date.now() + limitMs;
const done = (ok, text) => parentPort.postMessage({ type: "done", ok, text });

const QuickJS = await getQuickJS();
const rt = QuickJS.newRuntime();
rt.setMemoryLimit(64 << 20);
rt.setInterruptHandler(() => Date.now() > deadline);
const ctx = rt.newContext();

function hostCall(tool, args) {
  if (Date.now() > deadline) return { ok: false, text: `The script ran past ${limitMs / 1000}s.` };
  if (tool === "script") return { ok: false, text: "A script can't start another script." };
  Atomics.store(flag, 0, 0);
  parentPort.postMessage({ type: "host", tool, args });
  Atomics.wait(flag, 0, 0);
  return JSON.parse(new TextDecoder().decode(bytes.slice(0, Atomics.load(flag, 1))));
}

const host = ctx.newFunction("__host", (toolH, argsH) =>
  ctx.newString(JSON.stringify(hostCall(ctx.getString(toolH), JSON.parse(ctx.getString(argsH) || "{}")))),
);
ctx.setProp(ctx.global, "__host", host);
host.dispose();
const sleep = ctx.newFunction("__sleep", (msH) => {
  const ms = Math.min(15000, Math.max(0, ctx.getNumber(msH)));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
});
ctx.setProp(ctx.global, "__sleep", sleep);
sleep.dispose();
const tabH = ctx.newString(tab);
ctx.setProp(ctx.global, "__tab", tabH);
tabH.dispose();

const errText = (h) => {
  const e = ctx.dump(h);
  h.dispose();
  return e?.message ? `${e.name ?? "Error"}: ${e.message}` : JSON.stringify(e);
};

const setup = ctx.evalCode(runtime, "script-runtime.js");
if (setup.error) done(false, `Couldn't start the script runtime: ${errText(setup.error)}`);
else {
  setup.value.dispose();
  // "eval_script": the name the runtime's line-number regex expects (as in rquickjs).
  const wrapped = `globalThis.__out = undefined; (async () => {\n${code}\n})().then((v) => { __out = __report(null, v); }, (e) => { __out = __report(e); })`;
  const r = ctx.evalCode(wrapped, "eval_script");
  if (r.error) done(false, `Script error: ${errText(r.error)}`);
  else {
    r.value.dispose();
    // No event loop: run jobs until the script reports, or nothing is left to run.
    for (;;) {
      const jobs = rt.executePendingJobs();
      if (jobs.error) {
        const m = errText(jobs.error);
        done(false, Date.now() > deadline ? `The script ran past ${limitMs / 1000}s and was stopped.` : `Script error: ${m}`);
        break;
      }
      const outH = ctx.getProp(ctx.global, "__out");
      const out = ctx.typeof(outH) === "string" ? ctx.getString(outH) : undefined;
      outH.dispose();
      if (out !== undefined) {
        const v = JSON.parse(out);
        done(!!v.ok, String(v.text ?? ""));
        break;
      }
      if (jobs.value === 0) {
        done(false, "The script awaited something that never settles (there's no event loop: use page.waitForTimeout or page.waitForSelector).");
        break;
      }
    }
  }
}
