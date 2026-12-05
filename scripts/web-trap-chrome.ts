/**
 * The web API trap's baseline (diagnostics only; docs/web-trap.md): real Chrome loading the same
 * Google sign-in page as the Qutty self-test (desktop/webtrap-selftest.ts), with the same trap at
 * document start in every frame over CDP (lib/web/trap/cdp.ts). It never types or submits.
 *
 *   deno run -A scripts/web-trap-chrome.ts --chrome <path> [--headless] [--popup] --out chrome.json
 *
 * `--popup` reaches the sign-in as "Sign in with Google" buttons do in popup mode: a local page's
 * `window.open` on a click (record.ts `openerPageHtml`); the popup is the page recorded.
 *
 * Chrome starts with a throwaway profile on a local blank page (whose request headers are
 * recorded), and is ended by its own PID.
 *
 * @module
 */

import { browserWebSocket, runCdpTrap } from "../lib/web/trap/cdp.ts";
import {
  openerPageHtml,
  sanitizeHeaders,
  SETTLE_MS,
  TRAP_URL,
  type TrapRun,
} from "../lib/web/trap/record.ts";

/** `--name value` of the command line. */
const flag = (name: string) => {
  const i = Deno.args.indexOf(`--${name}`);
  return i >= 0 ? Deno.args[i + 1] : undefined;
};
const args = {
  chrome: flag("chrome"),
  out: flag("out"),
  headless: Deno.args.includes("--headless"),
  popup: Deno.args.includes("--popup"),
};
if (!args.chrome || !args.out) {
  console.error(
    "usage: web-trap-chrome.ts --chrome <path> [--headless] [--popup] --out <file>",
  );
  Deno.exit(2);
}
const log = (m: string) => console.error(`web-trap chrome: ${m}`);
const engine = args.headless ? "chrome-headless" : "chrome-headful";

const local: Record<string, string>[] = [];
const server = Deno.serve(
  { hostname: "127.0.0.1", port: 0, onListen: () => {} },
  (req) => {
    if (new URL(req.url).pathname === "/opener") {
      return new Response(openerPageHtml(TRAP_URL), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    local.push(Object.fromEntries(req.headers));
    return new Response(
      "<!doctype html><title>trap</title><p>web trap: blank</p>",
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  },
);
const blank = `http://127.0.0.1:${server.addr.port}/blank`;
const profile = await Deno.makeTempDir({ prefix: "web-trap-chrome-" });
const chrome = new Deno.Command(args.chrome!, {
  args: [
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-search-engine-choice-screen",
    "--window-size=1000,760",
    ...(args.headless ? ["--headless=new"] : []),
    blank,
  ],
  stdout: "null",
  stderr: "piped",
}).spawn();
// Chrome's own messages, kept for the record when it does not come up.
const chromeErr = new Response(chrome.stderr).text();

const run: TrapRun = {
  engine,
  mode: "cdp",
  entry: args.popup ? "popup" : "direct",
  startedAt: new Date().toISOString(),
  url: TRAP_URL,
  os: `${Deno.build.os} ${Deno.build.arch} ${Deno.osRelease()}`,
  userAgent: "",
  probes: [],
  requests: [],
  surface: {},
  notes: [],
};
try {
  let port = "";
  for (let i = 0; i < 300 && !port; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      port = (await Deno.readTextFile(`${profile}/DevToolsActivePort`)).split(
        "\n",
      )[0];
    } catch { /* not yet */ }
  }
  if (!port) {
    throw new Error(
      "Chrome wrote no DevToolsActivePort (its stderr is in the notes)",
    );
  }
  for (let i = 0; i < 100 && local.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  run.localHeaders = sanitizeHeaders(local[0] ?? {});
  const result = await runCdpTrap({
    browserWs: await browserWebSocket(`http://127.0.0.1:${port}`),
    attachTo: blank,
    url: TRAP_URL,
    settleMs: SETTLE_MS,
    active: true,
    ...(args.popup
      ? { opener: `http://127.0.0.1:${server.addr.port}/opener` }
      : {}),
    log,
  });
  Object.assign(run, result, { surface: { pageWorld: result.surface } });
  log(
    `${run.probes.length} probes, ${run.requests.length} requests, page ${run.page?.verdict}`,
  );
} catch (e) {
  run.notes.push(`harness: ${(e as Error).message}`);
  log(`failed: ${(e as Error).message}`);
} finally {
  try {
    chrome.kill("SIGKILL");
  } catch { /* already gone */ }
  await chrome.status;
  const err = (await chromeErr).trim();
  if (err && (run.notes.length || run.probes.length === 0)) {
    run.notes.push(`chrome stderr: ${err.slice(-3000)}`);
  }
  await server.shutdown();
  await Deno.remove(profile, { recursive: true }).catch(() => {});
}
await Deno.writeTextFile(args.out!, JSON.stringify(run, null, 2));
log(`wrote ${args.out}`);
if (run.probes.length === 0 && !run.page) Deno.exit(1);
