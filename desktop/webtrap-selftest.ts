// `QUTTY_PTY_SELFTEST=webtrap`: the web API trap (diagnostics only; docs/web-trap.md). It never
// types, never submits, and never stores a cookie or a credential. In the main window it opens a
// web view as a web tile does (lib/web/native-engine.ts: the same partition and policies), first on
// a local blank page (whose request headers it records), then on Google's sign-in
// (lib/web/trap/record.ts `TRAP_URL`), lets it settle and records what the page touched and saw:
//
// - **WebView2** started with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>`
//   (CI sets it, with `LAUFEY_INSPECTABLE=1`, without which Laufey clears that variable for a
//   packaged-looking launch): the trap at document start in every frame and the requests with
//   their headers, over CDP (lib/web/trap/cdp.ts), as for Chrome's baseline;
// - **WKWebView and WebKitGTK** (and WebView2 without the port): Denext has no document-start
//   script for a web view and its `evaluate` runs in an isolated world, so there the record is the
//   surface (lib/web/trap/surface.ts) after the page settled, in the isolated world and, through a
//   nonce'd `<script>`, in the page's world, plus the URLs the view went through.
//
// Every engine also gets the surface through `evaluate`, WebAuthn first, with the active probes
// (`navigator.credentials.get` with an empty credential list, aborted after 3 s; a `window.open`).
//
// It runs once per popup mode (`allowPopups`; `QUTTY_WEB_TRAP_POPUPS`, default `deny,same-view`:
// `deny` is the web tiles' own, where a popup opens nothing in the view and comes as `new-window`,
// which the tile opens in a tile of its own; `browser` would open the system browser).
//
// The JSON goes to `QUTTY_WEB_TRAP_OUT` with `-<mode>` before `.json` (default:
// `<tmp>/qutty-web-trap-<engine>.json`); the log ends with `webtrap self-test: OK <verdicts>`, and
// the app exits (1 only when nothing could be recorded). It needs the network and a window: on
// macOS run it only on a machine where a window may open. Under a temporary HOME, so the user's
// app folder and saved windows are untouched:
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
  popupScript,
  surfaceAwaitScript,
  surfaceReadScript,
  surfaceStartScript,
} from "../lib/web/trap/surface.ts";

const TIMEOUT_MS = 60_000;
/** How long the surface may take before what it has is kept. */
const SURFACE_MS = 120_000;

type Window = NonNullable<ReturnType<DesktopRuntime["windows"]["get"]>>;
type Popups = "deny" | "same-view" | "browser";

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
  return { darwin: "wkwebview", windows: "webview2" }[
    Deno.build.os as string
  ] ?? "webkitgtk";
}

/** The DevTools port WebView2 was started with, if any. */
function webView2Port(): number | undefined {
  const args = Deno.env.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") ?? "";
  const m = /--remote-debugging-port=(\d+)/.exec(args);
  return m ? Number(m[1]) : undefined;
}

/** The browser's DevTools WebSocket, retried while the endpoint comes up. */
async function devToolsSocket(port: number): Promise<string> {
  let last: unknown;
  for (let i = 0; i < 20; i++) {
    try {
      return await browserWebSocket(`http://127.0.0.1:${port}`);
    } catch (e) {
      last = e;
      await sleep(500);
    }
  }
  throw new Error(
    `no DevTools endpoint on port ${port} (${(last as Error)?.message}): ` +
      "was WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS cleared (LAUFEY_INSPECTABLE unset)?",
  );
}

/**
 * Why WebView2's DevTools endpoint did not answer: the WebView2 processes' command lines (is
 * `--remote-debugging-port` on them?) and what listens on loopback. Windows only.
 */
async function webView2Diagnostics(): Promise<string> {
  const ps = (command: string) =>
    new Deno.Command("powershell", {
      args: ["-NoProfile", "-Command", command],
      stdout: "piped",
      stderr: "piped",
    }).output().then(
      (o) => new TextDecoder().decode(o.stdout).trim().slice(0, 2500),
      (e) => `(${e.message})`,
    );
  const lines = await ps(
    "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | " +
      "ForEach-Object { $_.CommandLine } | Where-Object { $_ -notmatch '--type=' }",
  );
  const listening = await ps(
    "Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -ErrorAction SilentlyContinue | " +
      'ForEach-Object { "$($_.LocalPort) pid $($_.OwningProcess)" }',
  );
  const env = ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "LAUFEY_INSPECTABLE"]
    .map((k) => `${k}=${Deno.env.get(k) ?? "(unset)"}`).join(" ");
  return `app env: ${env}; WebView2 browser processes: ${
    lines || "(none)"
  }; listening on 127.0.0.1: ${listening.replaceAll(/\s+/g, " ")}`;
}

interface Caps {
  engines?: string[];
  permissionRequests?: boolean;
  downloadEvents?: boolean;
}

/** One run of the sign-in page in a view with `popups`. */
async function runOnce(
  win: Window,
  caps: Caps | undefined,
  engine: string,
  popups: Popups,
  log: (m: string) => void,
): Promise<TrapRun> {
  // The local page: where the view starts, and whose request shows the engine's own headers.
  const local: Record<string, string>[] = [];
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) => {
      const h: Record<string, string> = {};
      req.headers.forEach((v, k) => h[k] = v);
      h["x-trap-user-agent"] = req.headers.get("user-agent") ?? "(none)";
      local.push(h);
      return new Response(
        "<!doctype html><title>trap</title><p>web trap: blank</p>",
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  );
  const blank = `http://127.0.0.1:${server.addr.port}/blank-${popups}`;
  const run: TrapRun = {
    engine,
    mode: "snapshot",
    popups,
    startedAt: new Date().toISOString(),
    url: TRAP_URL,
    os: `${Deno.build.os} ${Deno.build.arch} ${Deno.osRelease()}`,
    userAgent: "",
    probes: [],
    requests: [],
    surface: {},
    newWindows: [],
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
        allowPopups: popups,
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
    view.on("new-window", (e) => {
      run.newWindows!.push(`${e.disposition} ${sanitizeUrl(e.url)}`);
    });
    view.on("console", (e) => {
      if (consoleLines.length < 200) {
        consoleLines.push(`${e.level}: ${String(e.message).slice(0, 300)}`);
      }
    });
    await within(
      "blank page",
      (async () => {
        for (;;) {
          const s = await view.state();
          if (s.load === "complete" && s.url.startsWith(blank)) return;
          await sleep(100);
        }
      })(),
    );
    run.localHeaders = sanitizeHeaders(local[0] ?? {});
    run.userAgent = run.localHeaders["user-agent"] ?? "";
    run.notes.push(
      `local page: ${local.length} request(s), ${
        Object.keys(local[0] ?? {}).length
      } header(s)`,
    );
    log(`[${popups}] blank page loaded; user agent ${run.userAgent}`);

    const port = webView2Port();
    if (port) {
      run.mode = "cdp";
      try {
        const cdp = await runCdpTrap({
          browserWs: await devToolsSocket(port),
          attachTo: blank,
          url: TRAP_URL,
          settleMs: SETTLE_MS,
          active: true,
          log,
        });
        Object.assign(run, {
          ...cdp,
          userAgent: cdp.userAgent || run.userAgent,
          surface: { pageWorld: cdp.surface },
        });
      } catch (e) {
        run.mode = "snapshot";
        run.notes.push(`cdp: ${(e as Error).message}`);
        if (Deno.build.os === "windows") {
          run.notes.push(`cdp diagnostics: ${await webView2Diagnostics()}`);
        }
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
    // The surface through evaluate (an isolated world, and the page's world by a nonce'd
    // script); on the CDP path its active probes already ran in the page's world. First as one
    // awaited call (Denext awaits a promise unless the page's CSP refuses eval to the isolated
    // world), else started and read back.
    const active = run.mode === "snapshot";
    let got: { done: boolean; data: unknown } = { done: false, data: null };
    try {
      const json = await within(
        "surface",
        view.evaluate<string>(surfaceAwaitScript(active, true)),
        SURFACE_MS,
      );
      got = { done: true, data: JSON.parse(json) };
      run.notes.push("surface: one awaited evaluate");
    } catch (e) {
      run.notes.push(`surface awaited: ${(e as Error).message.slice(0, 300)}`);
    }
    if (!got.done) {
      // Does a global of the isolated world outlive one evaluate?
      const mark = `__qutty_mark_${crypto.randomUUID().slice(0, 8)}`;
      await view.evaluate(`globalThis[${JSON.stringify(mark)}] = 1; 0`);
      const kept = await view.evaluate(
        `typeof globalThis[${JSON.stringify(mark)}]`,
      );
      run.notes.push(`isolated world keeps globals between evaluates: ${kept}`);
      const key = `__qutty_trap_${crypto.randomUUID().slice(0, 8)}`;
      const first = await within(
        "surface start",
        view.evaluate(surfaceStartScript(key, active)),
      ).then((v) => JSON.stringify(v), (e) => `error ${(e as Error).message}`);
      run.notes.push(`surface start answered ${first.slice(0, 200)}`);
      const surfaceEnd = Date.now() + SURFACE_MS;
      while (!got.done && Date.now() < surfaceEnd) {
        await sleep(1000);
        try {
          got = JSON.parse(
            await view.evaluate<string>(surfaceReadScript(key)),
          );
        } catch (e) {
          // A same-view popup replaced the page (and the isolated world with it).
          run.notes.push(`surface read: ${(e as Error).message}`);
          break;
        }
      }
    }
    run.surface = {
      ...run.surface,
      evaluate: got.data ?? { missing: "no answer" },
    };
    if (!got.done) run.notes.push("surface: incomplete (kept what it had)");
    if (active) {
      // Last: in a same-view web view the popup replaces the page. Its outcome, or the
      // evaluate's failure when the page went away under it.
      const popup = await within(
        "popup probe",
        view.evaluate<string>(popupScript()),
        20_000,
      ).then((j) => JSON.parse(j), (e) => ({ threw: (e as Error).message }));
      (run.surface.evaluate as Record<string, unknown>)[
        "active: window.open (no user gesture)"
      ] = popup;
    }
    const ev = run.surface.evaluate as Record<string, { value?: string }>;
    run.userAgent ||= ev?.["navigator.userAgent"]?.value ?? "";
    await sleep(1500);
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
  return run;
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
    desktop?: { webViewCapabilities?(): Promise<Caps> };
  }).desktop?.webViewCapabilities?.();
  const engine = engineName(caps?.engines);
  log(`engine ${engine}`);
  const modes = (Deno.env.get("QUTTY_WEB_TRAP_POPUPS") || "deny,same-view")
    .split(",").map((m) => m.trim()).filter((m): m is Popups =>
      m === "deny" || m === "same-view" || m === "browser"
    );
  const base = Deno.env.get("QUTTY_WEB_TRAP_OUT") ||
    `${
      Deno.env.get("TMPDIR") ?? Deno.env.get("TEMP") ?? "/tmp"
    }/qutty-web-trap-${engine}.json`;
  const verdicts: string[] = [];
  let recorded = 0;
  for (const popups of modes) {
    let run: TrapRun;
    try {
      run = await runOnce(win, caps, engine, popups, log);
    } catch (e) {
      log(`[${popups}] FAILED: ${(e as Error).message}`);
      verdicts.push(`${popups}: failed`);
      continue;
    }
    const out = base.replace(/(\.json)?$/, `-${popups}.json`);
    await Deno.writeTextFile(out, JSON.stringify(run, null, 2));
    recorded++;
    log(
      `[${popups}] ${run.probes.length} probes, ${run.requests.length} requests, ${
        run.newWindows?.length ?? 0
      } new-window, page ${run.page?.verdict} at ${run.page?.url}`,
    );
    log(`[${popups}] wrote ${out}`);
    verdicts.push(`${popups}: ${run.page?.verdict ?? "unknown"}`);
  }
  if (!recorded) throw new Error("nothing recorded");
  log(`OK ${verdicts.join(", ")}`);
}
