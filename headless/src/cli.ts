/**
 * `zynlex`: ZYNLEX's browser tools for AI coding agents, headless on any OS.
 *
 *   zynlex mcp [--headed] [--allow <origin>]... [--browser <path>] [--cdp <url>] [--out <dir>]
 */
import { serveMcp } from "./mcp";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

const HELP = `zynlex ${VERSION}: ZYNLEX's browser tools for AI coding agents, headless on any OS.

Usage:
  zynlex mcp [options]     Run the MCP server (stdio). Point your agent at it:
                           claude mcp add zynlex -- npx -y zynlex mcp

Options:
  --headed                 Show the browser window (default: headless).
  --allow <origin>         Limit the agent to this origin plus loopback (localhost, 127.0.0.1,
                           *.localhost), e.g. https://staging.example.com (repeatable).
                           Default: the agent may open any site.
  --browser <path>         Chrome, Edge or Chromium to launch (default: found on this machine,
                           or $ZYNLEX_BROWSER).
  --cdp <url>              Attach to a browser started with --remote-debugging-port
                           (http://127.0.0.1:9222 or a ws:// address) instead of launching one.
  --out <dir>              Where screenshots and long output go (default: a temp folder).
  -v, --version            Print the version.
  -h, --help               Print this help.

On Windows, the ZYNLEX app runs the same tools in the browser window you have open:
https://github.com/webtools-dotcom/Zynlex`;

function parse(argv: string[]) {
  const opts = {
    headed: false,
    allow: [] as string[],
    browser: undefined as string | undefined,
    cdp: undefined as string | undefined,
    out: undefined as string | undefined,
  };
  const value = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (!v || v.startsWith("--")) throw new Error(`${flag} needs a value.`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.includes("=")
      ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]
      : [a, undefined];
    const take = () => inline ?? value(i++, flag);
    if (flag === "--headed") opts.headed = true;
    else if (flag === "--allow") {
      const origin = take();
      try {
        opts.allow.push(new URL(origin).origin);
      } catch {
        throw new Error(
          `--allow takes an origin like https://staging.example.com, not ${JSON.stringify(origin)}.`,
        );
      }
    } else if (flag === "--browser") opts.browser = take();
    else if (flag === "--cdp") opts.cdp = take();
    else if (flag === "--out") opts.out = take();
    else throw new Error(`Unknown option ${a}. Run zynlex --help.`);
  }
  return opts;
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  if (cmd === "-v" || cmd === "--version") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (cmd !== "mcp") throw new Error(`Unknown command "${cmd}". Run zynlex --help.`);
  await serveMcp({ ...parse(rest), version: VERSION });
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`zynlex: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
