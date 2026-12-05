// `QUTTY_PTY_SELFTEST=webtrap`: the web API trap (diagnostics only; docs/web-trap.md). It never
// types, never submits, and never stores a cookie or a credential. In the main window it opens a
// web view as a web tile does (lib/web/native-engine.ts: the same partition and policies), first on
// a local blank page (whose request headers it records), then on Google's sign-in
// (lib/web/trap/record.ts `TRAP_URL`), lets it settle and records what the page touched and saw:
//
// - **WebView2** started with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>`
//   (CI sets it; a source build keeps the variable): the trap at document start in every frame and
//   the requests with their headers, over CDP (lib/web/trap/cdp.ts), as for Chrome's baseline;
// - **WKWebView and WebKitGTK** (and WebView2 without the port): Denext has no document-start
//   script for a web view and its `evaluate` runs in an isolated world, so there the record is the
//   surface (lib/web/trap/surface.ts) after the page settled, in the isolated world and, through a
//   nonce'd `<script>`, in the page's world, plus the URLs the view went through.
//
// Every engine also gets the surface through `evaluate`, WebAuthn first (with the active probes:
// `navigator.credentials.get` with an empty credential list, aborted after 3 s).
//
// The JSON goes to `QUTTY_WEB_TRAP_OUT` (default: `<tmp>/qutty-web-trap-<engine>.json`); the log
// ends with `webtrap self-test: OK <verdict>`, and the app exits (1 only when nothing could be
// recorded). It needs the network and a window: on macOS run it only on a machine where a window
// may open. Under a temporary HOME, so the user's app folder and saved windows are untouched:
//
//   HOME=$(mktemp -d) QUTTY_PTY_SELFTEST=webtrap deno task desktop

import type { DesktopRuntime } from "denext/desktop";
import { WEB_PARTITION } from "../lib/web/native-engine.ts";
import {
  classifyPage,
  type PageState,
  pageStateScript,
  sanitizeHeaders,
  sanitizeUrl,
  SETTLE_MS,
  TRAP_URL,
  type TrapRun,
} from "../lib/web/trap/record.ts";
import { browserWebSocket, runCdpTrap } from "../lib/web/trap/cdp.ts";
import {
  surfaceReadScript,
  surfaceStartScript,
} from "../lib/web/trap/surface.ts";

const TIMEOUT_MS = 60_000;

/** `p`, or a failure naming `what` after `ms`. */
function within<T>(what: string, p: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no ${what} in ${ms} ms`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The engine's name for the record. */
function engineName(engines: string[] | undefined): string {
  if (engines?.length) return engines.join("+");
  return {
    darwin: "wkwebview",
    windows: "webview2",
  }[Deno.build.os as string] ??
    "webkitgtk";
}

/** The DevTools port WebView2 was started with, if any. */
function webView2Port(): number | undefined {
  const args = Deno.env.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") ?? "";
  const m = /--remote-debugging-port=(\d+)/.exec(args);
  return m ? Number(m[1]) : undefined;
}

export async function webTrapSelfTest(app: DesktopRuntime): Promise<void> {
  const log = (m: string) => console.error(`webtrap self-test: ${m}`);
  const deadline = Date.now() + TIMEOUT_MS;
  let win = app.windows.get("main");
  while (!win) {
    if (Date.now() > deadline) throw new Error("no main window");
    await sleep(100);
    win = app.windows.get("main");
  }
  const caps = await (Deno as unknown as {
    desktop?: {
      webViewCapabilities?(): Promise<
        {
          engines?: string[];
          permissionRequests?: boolean;
          downloadEvents?: boolean;
        }
      >;
    };
  }).desktop?.webViewCapabilities?.();
  const engine = engineName(caps?.engines);
  log(`engine ${engine}`);

  // The local page: where the view starts, and whose requests show the engine's own headers.
  const local: Record<string, string>[] = [];
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) => {
      local.push(Object.fromEntries(req.headers));
      return new Response(
        "<!doctype html><title>trap</title><p>web trap: blank</p>",
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  );
  const blank = `http://127.0.0.1:${server.addr.port}/blank`;
  const run: TrapRun = {
    engine,
    mode: "snapshot",
    startedAt: new Date().toISOString(),
    url: TRAP_URL,
    os: `${Deno.build.os} ${Deno.build.arch} ${Deno.osRelease()}`,
    userAgent: "",
    probes: [],
    requests: [],
    surface: {},
    notes: [],
  };
  const urls: string[] = [];
  const consoleLines: string[] = [];
  try {
    const view = await within(
      "web view",
      win.createWebView({
        url: blank,
        bounds: { x: 0, y: 0, width: 1000, height: 760 },
        visible: true,
        partition: WEB_PARTITION,
        allowPopups: "deny",
        downloads: caps?.downloadEvents ? "app" : "ask",
        permissions: caps?.permissionRequests ? "app" : "deny",
      }),
    );
    view.on("url", (e) => urls.push(sanitizeUrl(e.url)));
    view.on("load", (e) => {
      if (e.state === "failed") {
        urls.push(
          `failed ${sanitizeUrl(e.url)}: ${e.error?.code} ${e.error?.message}`,
        );
      }
    });
    view.on("console", (e) => {
      if (consoleLines.length < 200) {
        consoleLines.push(`${e.level}: ${String(e.message).slice(0, 300)}`);
      }
    });
    const loaded = () =>
      within(
        "blank page",
        (async () => {
          for (;;) {
            const s = await view.state();
            if (s.load === "complete" && s.url.startsWith(blank)) return;
            await sleep(100);
          }
        })(),
      );
    await loaded();
    run.localHeaders = sanitizeHeaders(local[0] ?? {});
    log(`blank page loaded; user agent ${run.localHeaders["user-agent"]}`);

    const port = webView2Port();
    if (port) {
      run.mode = "cdp";
      try {
        const cdp = await runCdpTrap({
          browserWs: await browserWebSocket(`http://127.0.0.1:${port}`),
          attachTo: blank,
          url: TRAP_URL,
          settleMs: SETTLE_MS,
          active: true,
          log,
        });
        Object.assign(run, {
          ...cdp,
          surface: { pageWorld: cdp.surface },
          notes: cdp.notes,
        });
      } catch (e) {
        run.mode = "snapshot";
        run.notes.push(`cdp: ${(e as Error).message}`);
        log(
          `CDP failed, falling back to the snapshot: ${(e as Error).message}`,
        );
      }
    }
    if (run.mode === "snapshot") {
      await view.navigate(TRAP_URL);
      await sleep(SETTLE_MS);
      const state = JSON.parse(
        await within("page state", view.evaluate<string>(pageStateScript())),
      ) as PageState;
      run.page = classifyPage(state);
    }
    // The surface through evaluate (an isolated world, and the page's world by a nonce'd script).
    const key = `__qutty_trap_${crypto.randomUUID().slice(0, 8)}`;
    await within(
      "surface start",
      view.evaluate(surfaceStartScript(key, run.mode === "snapshot")),
    );
    const surfaceEnd = Date.now() + TIMEOUT_MS;
    let isolated: string | null = null;
    while (!isolated && Date.now() < surfaceEnd) {
      await sleep(500);
      isolated = await view.evaluate<string | null>(surfaceReadScript(key));
    }
    run.surface = {
      ...run.surface,
      evaluate: isolated ? JSON.parse(isolated) : { missing: "no answer" },
    };
    if (!run.userAgent) {
      const ev = run.surface.evaluate as Record<string, { value?: string }>;
      run.userAgent = ev?.["navigator.userAgent"]?.value ?? "";
    }
    const finalState = await view.state();
    run.notes.push(`view urls: ${urls.join(" -> ")}`);
    run.notes.push(`final view url: ${sanitizeUrl(finalState.url)}`);
    if (consoleLines.length) {
      run.notes.push(`page console: ${consoleLines.join(" | ")}`);
    }
    await view.close();
  } finally {
    await server.shutdown();
  }
  const out = Deno.env.get("QUTTY_WEB_TRAP_OUT") ||
    `${
      Deno.env.get("TMPDIR") ?? Deno.env.get("TEMP") ?? "/tmp"
    }/qutty-web-trap-${engine}.json`;
  await Deno.writeTextFile(out, JSON.stringify(run, null, 2));
  log(
    `${run.probes.length} probes, ${run.requests.length} requests, page ${run.page?.verdict} at ${run.page?.url}`,
  );
  log(`wrote ${out}`);
  log(`OK ${run.page?.verdict ?? "unknown"}`);
}
