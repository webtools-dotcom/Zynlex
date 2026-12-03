// Bundles headless/ into dist/: zynlex.mjs (the CLI and MCP server, with the
// shared engine from src/agent inlined), plus the files it loads at run time:
// the sandbox worker and the script runtime. quickjs-emscripten stays a
// dependency (it loads its own WASM).
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "dist");
const { version } = JSON.parse(readFileSync(resolve(here, "package.json"), "utf8"));

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
await build({
  entryPoints: [resolve(here, "src/cli.ts")],
  outfile: resolve(dist, "zynlex.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["quickjs-emscripten"],
  alias: { "@": resolve(here, "../src") },
  define: { __VERSION__: JSON.stringify(version) },
  banner: { js: "#!/usr/bin/env node" },
  legalComments: "none",
  logLevel: "warning",
});
copyFileSync(resolve(here, "src/sandbox-worker.mjs"), resolve(dist, "sandbox-worker.mjs"));
copyFileSync(resolve(here, "../src/agent/script-runtime.js"), resolve(dist, "script-runtime.js"));
console.log(`built zynlex ${version} into dist/`);
