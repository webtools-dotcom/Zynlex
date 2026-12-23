/**
 * The `script` tool's sandbox, main-thread side (the worker is
 * sandbox-worker.mjs). Same contract as script_in() in zynlex-mcp.rs: QuickJS,
 * 64 MB, 90 s, and src/agent/script-runtime.js evaluated unchanged, so a
 * script's reply is the same in the app and headless.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

const LIMIT_MS = 90_000;
/** Largest single answer from the host (a page op's JSON). */
const BUF_BYTES = 8 << 20;

/** A file shipped next to the bundle (dist/), or found in the repo when run from source. */
function besideOrRepo(name: string, repoPath: string): URL {
  const beside = new URL(`./${name}`, import.meta.url);
  if (existsSync(fileURLToPath(beside))) return beside;
  return new URL(repoPath, import.meta.url);
}

const WORKER = besideOrRepo("sandbox-worker.mjs", "./sandbox-worker.mjs");
const RUNTIME = readFileSync(
  besideOrRepo("script-runtime.js", "../../src/agent/script-runtime.js"),
  "utf8",
);

/** What the script's page calls go to: a tool name and args, answered as [ok, text]. */
export type ScriptHost = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<[boolean, string]>;

export function runScript(
  code: unknown,
  tab: string,
  host: ScriptHost,
): Promise<[boolean, string]> {
  if (typeof code !== "string" || !code.trim()) {
    return Promise.resolve([false, "Pass code: the body of an async function that uses `page`."]);
  }
  const shared = new SharedArrayBuffer(8 + BUF_BYTES);
  const flag = new Int32Array(shared, 0, 2);
  const bytes = new Uint8Array(shared, 8);
  const worker = new Worker(WORKER, {
    workerData: { code, tab, shared, limitMs: LIMIT_MS, runtime: RUNTIME },
  });
  // Set by a call that puts something on a tab, cleared by the runtime's own cleanup.
  let marked = false;
  return new Promise((resolve) => {
    let finished = false;
    const finish = async (r: [boolean, string]) => {
      // terminate() below fires "exit" too, which must not beat the real reason.
      if (finished) return;
      finished = true;
      clearTimeout(kill);
      void worker.terminate();
      // Stopped before its cleanup ran. Not waited for long: the page may be what's stuck.
      if (marked) {
        marked = false;
        const cleaned = host("page", { op: "unsize" }).catch(() => {});
        await Promise.race([cleaned, new Promise((done) => setTimeout(done, 3000))]);
      }
      resolve(r);
    };
    // A script stuck in a host call can't see its own deadline.
    const kill = setTimeout(
      () => finish([false, `The script ran past ${LIMIT_MS / 1000}s and was stopped.`]),
      LIMIT_MS + 5000,
    );
    worker.on(
      "message",
      async (m: {
        type: string;
        ok?: boolean;
        text?: string;
        tool?: string;
        args?: Record<string, unknown>;
      }) => {
        if (m.type === "done") return void finish([!!m.ok, m.text ?? ""]);
        const args = m.args ?? {};
        if (args.op === "unsize") marked = false;
        else if (m.tool === "mock" || args.setup || args.op === "size") marked = true;
        let ok: boolean;
        let text: string;
        try {
          [ok, text] = await host(m.tool ?? "", args);
        } catch (e) {
          [ok, text] = [false, e instanceof Error ? e.message : String(e)];
        }
        const enc = new TextEncoder().encode(JSON.stringify({ ok, text })).subarray(0, BUF_BYTES);
        bytes.set(enc);
        Atomics.store(flag, 1, enc.length);
        Atomics.store(flag, 0, 1);
        Atomics.notify(flag, 0);
      },
    );
    worker.on("error", (e) => finish([false, `Script engine error: ${e.message}`]));
    // Exiting without a "done" (a WASM abort): say so now, not after the kill timer.
    worker.on("exit", (code) =>
      finish([false, `The script engine stopped unexpectedly (exit code ${code}).`]),
    );
  });
}
