// `QUTTY_PTY_SELFTEST=webtrap`: the web API trap (diagnostics only; docs/web-trap.md). It never
// types, never submits, and never stores a cookie or a credential. In the main window it opens a
// web view as a web tile does (lib/web/native-engine.ts: the same partition and policies), first on
// a local blank page (whose request headers it records), then on Google's sign-in
// (lib/web/trap/record.ts `TRAP_URL`), lets it settle and records what the page touched and saw.
// Its views send the web tile's user agent (on macOS WKWebView the engine's own plus Safari's
// tokens, lib/web/user-agent.ts); the record has both, `engineUserAgent` (from a hidden,
// ephemeral probe view's request) and `userAgent` (what the view sent):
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
  OPENER_LOG_ID,
  openerPageHtml,
  openerScript,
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
  trapInjectScript,
  trapReadScript,
} from "../lib/web/trap/trap-script.ts";
import {
  popupScript,
  surfaceAwaitScript,
  surfaceReadScript,
  surfaceStartScript,
} from "../lib/web/trap/surface.ts";
import { webTileUserAgent } from "../lib/web/user-agent.ts";
import { safariVersion } from "./web-ua.ts";

const TIMEOUT_MS = 60_000;
/** How long the surface may take before what it has is kept. */
const SURFACE_MS = 120_000;

type Window = NonNullable<ReturnType<DesktopRuntime["windows"]["get"]>>;
type Popups = "deny" | "same-view" | "browser";
type Entry = "direct" | "popup";
type View = Awaited<ReturnType<Window["createWebView"]>>;

/** `p`, or a failure naming `what` after `ms`. */
function within<T>(what: string, p: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no ${what} in ${ms} ms`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The user agents of the runs: the engine's own, and what a web tile's view sends. */
interface UserAgents {
  /** The engine's own, from a probe view's request. */
  engine: string;
  /** What the views are created with (`undefined`: the engine's own). */
  tile: string | undefined;
}

/**
 * The engine's own user agent (a hidden, ephemeral view's request to a local page) and the one a
 * web tile sends (lib/web/user-agent.ts `webTileUserAgent`, as lib/web/native-engine.ts makes it:
 * on macOS WKWebView the Safari tokens are appended, elsewhere the engine's own is kept).
 */
async function userAgents(win: Window): Promise<UserAgents> {
  let seen: string | undefined;
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) => {
      seen ??= req.headers.get("user-agent") ?? "";
      return new Response("<!doctype html><title>ua</title>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  );
  let probe: View | undefined;
  try {
    probe = await within(
      "user agent probe view",
      win.createWebView({
        url: `http://127.0.0.1:${server.addr.port}/ua`,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        visible: false,
        partition: "ephemeral:qutty-ua-probe",
        allowPopups: "deny",
      }),
    );
    await within(
      "user agent probe request",
      (async () => {
        while (seen === undefined) await sleep(50);
      })(),
    );
  } finally {
    await probe?.close().catch(() => {});
    await server.shutdown();
  }
  const engine = seen ?? "";
  const version = safariVersion();
  return {
    engine,
    tile: version ? webTileUserAgent(engine, version) : undefined,
  };
}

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

/**
 * The late trap on `view` for `ms`: installed in each new document of the page's world as soon as
 * it lets us (every 250 ms), its log read every 2 s and kept across documents. `onRead` gets the
 * probes so far (the watch mode writes them out each time).
 */
async function lateTrap(
  view: View,
  ms: number,
  run: TrapRun,
  onRead?: () => Promise<void>,
): Promise<void> {
  const secret = `t${crypto.randomUUID().replaceAll("-", "")}`;
  const inject = trapInjectScript(secret);
  const read = trapReadScript(secret);
  const kept = new Map<string, TrapRun["probes"][number]>();
  const installs: string[] = [];
  const end = Date.now() + ms;
  let nextRead = Date.now() + 2000;
  const merge = async () => {
    const text = await view.evaluate<string>(read).catch(() => "[]");
    for (const p of parsed(text) as TrapRun["probes"]) {
      const k = `${p.frame} ${p.kind} ${p.api} ${
        JSON.stringify((p as { arg?: unknown }).arg)
      }`;
      const was = kept.get(k);
      if (!was || was.count <= p.count) kept.set(k, p);
    }
    run.probes = [...kept.values()];
  };
  while (Date.now() < end) {
    const state = await view.evaluate<string>(inject).catch((e) =>
      `error: ${(e as Error).message}`
    );
    if (state !== "present") {
      const url = await view.state().then((s) => sanitizeUrl(s.url), () => "?");
      const line = `${new Date().toISOString()} ${state} ${url}`;
      if (installs.at(-1)?.slice(25) !== line.slice(25)) installs.push(line);
    }
    if (Date.now() >= nextRead) {
      await merge();
      await onRead?.();
      nextRead = Date.now() + 2000;
    }
    await sleep(250);
  }
  await merge();
  run.mode = "late-trap";
  run.notes.push(`late trap installs: ${installs.slice(0, 40).join(" | ")}`);
}

interface Caps {
  engines?: string[];
  permissionRequests?: boolean;
  downloadEvents?: boolean;
}

/** `text` as JSON, or the text itself. */
function parsed(text: unknown): unknown {
  try {
    return JSON.parse(String(text));
  } catch {
    return text;
  }
}

/**
 * One run of the sign-in page in a view with `popups`, reached `entry`: `direct`, or through a
 * local page's `window.open` (popup mode "Sign in with Google"). With `deny` (the web tiles'),
 * a popup's `new-window` is answered as the tile answers it: the URL in a separate view of its
 * own, which is then the page recorded.
 */
async function runOnce(
  win: Window,
  caps: Caps | undefined,
  engine: string,
  ua: UserAgents,
  popups: Popups,
  entry: Entry,
  log: (m: string) => void,
): Promise<TrapRun> {
  const tag = `[${popups} ${entry}]`;
  // The local page: where the view starts, and whose request shows the engine's own headers.
  const local: Record<string, string>[] = [];
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) => {
      const h: Record<string, string> = {};
      req.headers.forEach((v, k) => h[k] = v);
      h["x-trap-user-agent"] = req.headers.get("user-agent") ?? "(none)";
      local.push(h);
      if (new URL(req.url).pathname === "/opener") {
        return new Response(openerPageHtml(TRAP_URL), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response(
        "<!doctype html><title>trap</title><p>web trap: blank</p>",
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  );
  const blank = `http://127.0.0.1:${server.addr.port}/${
    entry === "popup" ? "opener" : "blank"
  }?${popups}`;
  const run: TrapRun = {
    engine,
    mode: "snapshot",
    popups,
    entry,
    startedAt: new Date().toISOString(),
    url: TRAP_URL,
    os: `${Deno.build.os} ${Deno.build.arch} ${Deno.osRelease()}`,
    userAgent: "",
    engineUserAgent: ua.engine,
    probes: [],
    requests: [],
    surface: {},
    newWindows: [],
    notes: [],
  };
  const urls: string[] = [];
  const consoleLines: string[] = [];
  const asked: string[] = [];
  /** A view as a web tile makes it (lib/web/native-engine.ts), its events recorded. */
  const openView = async (url: string, name: string) => {
    const v = await within(
      "web view",
      win.createWebView({
        url,
        bounds: { x: 0, y: 0, width: 1000, height: 760 },
        visible: true,
        partition: WEB_PARTITION,
        allowPopups: popups,
        downloads: caps?.downloadEvents ? "app" : "ask",
        permissions: caps?.permissionRequests ? "app" : "deny",
        ...(ua.tile ? { userAgent: ua.tile } : {}),
      }),
    );
    v.on("url", (e) => urls.push(`${name}: ${sanitizeUrl(e.url)}`));
    v.on("load", (e) => {
      if (e.state === "failed") {
        urls.push(
          `${name}: failed ${
            sanitizeUrl(e.url)
          }: ${e.error?.code} ${e.error?.message}`,
        );
      }
    });
    v.on("new-window", (e) => {
      run.newWindows!.push(`${name}: ${e.disposition} ${sanitizeUrl(e.url)}`);
      asked.push(e.url);
    });
    v.on("console", (e) => {
      if (consoleLines.length < 200) {
        consoleLines.push(`${e.level}: ${String(e.message).slice(0, 300)}`);
      }
    });
    return v;
  };
  let second: View | undefined;
  try {
    const view = await openView(blank, "view");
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
    log(`${tag} local page loaded; user agent ${run.userAgent}`);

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
          ...(entry === "popup" ? { opener: blank } : {}),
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
    // The view that shows the sign-in: this one, or the separate one a denied popup became.
    let target: View = view;
    if (run.mode === "snapshot") {
      if (entry === "direct") await view.navigate(TRAP_URL);
      else {
        // The button's click, as a page-world call (the local page has no CSP). No user
        // gesture can be given through Denext: an engine's popup blocker may refuse it.
        // The opener script goes in too (kept if the page already has it), so the run does not
        // hang on what the engine loaded; what that was is in the log (`page`).
        const logText = await view.evaluate<string>(`(() => {
          const s = document.createElement("script");
          s.textContent = ${
          JSON.stringify(openerScript(TRAP_URL))
        } + "\\nwindow.__trapOpen();";
          (document.head || document.documentElement).append(s);
          s.remove();
          const pre = document.getElementById(${JSON.stringify(OPENER_LOG_ID)});
          return pre ? pre.textContent : JSON.stringify({
            error: "no opener log: the page script did not run",
            page: location.href,
            title: document.title,
          });
        })()`);
        run.popupFlow = { "opener log after window.open": parsed(logText) };
        await sleep(2500);
        if (asked.length) {
          // What the web tile does with a refused popup (app/web-tile.tsx `new-window`): the URL
          // in a tile of its own, a separate view that has no opener.
          second = await openView(asked[0], "tile for the popup");
          target = second;
          run.popupFlow["new-window answered as"] =
            "a separate view (what a web tile does: a new tile)";
        } else {
          run.popupFlow["new-window answered as"] = "no new-window event";
        }
      }
      // The trap in the page's world from the first moment each document lets us.
      await lateTrap(target, SETTLE_MS, run);
      const state = JSON.parse(
        await within(
          "page state",
          target.evaluate<string>(pageStateScript()),
        ),
      ) as PageState;
      run.page = classifyPage(state);
      log(`${tag} page ${run.page.verdict} at ${run.page.url}`);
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
        target.evaluate<string>(surfaceAwaitScript(active, true)),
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
      await target.evaluate(`globalThis[${JSON.stringify(mark)}] = 1; 0`);
      const kept = await target.evaluate(
        `typeof globalThis[${JSON.stringify(mark)}]`,
      );
      run.notes.push(`isolated world keeps globals between evaluates: ${kept}`);
      const key = `__qutty_trap_${crypto.randomUUID().slice(0, 8)}`;
      const first = await within(
        "surface start",
        target.evaluate(surfaceStartScript(key, active)),
      ).then((v) => JSON.stringify(v), (e) => `error ${(e as Error).message}`);
      run.notes.push(`surface start answered ${first.slice(0, 200)}`);
      const surfaceEnd = Date.now() + SURFACE_MS;
      while (!got.done && Date.now() < surfaceEnd) {
        await sleep(1000);
        try {
          got = JSON.parse(
            await target.evaluate<string>(surfaceReadScript(key)),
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
        target.evaluate<string>(popupScript()),
        20_000,
      ).then((j) => JSON.parse(j), (e) => ({ threw: (e as Error).message }));
      (run.surface.evaluate as Record<string, unknown>)[
        "active: window.open (no user gesture)"
      ] = popup;
    }
    const ev = run.surface.evaluate as Record<string, { value?: string }>;
    run.userAgent ||= ev?.["navigator.userAgent"]?.value ?? "";
    await sleep(1500);
    if (entry === "popup" && run.mode === "snapshot") {
      // The opener page at the end: messages the sign-in posted back, the popup closing.
      run.popupFlow!["opener log at the end"] = await view.evaluate<string>(
        `document.getElementById(${
          JSON.stringify(OPENER_LOG_ID)
        })?.textContent ?? "(the opener page is gone)"`,
      ).then(parsed, (e) => `unreadable: ${(e as Error).message}`);
    }
    if (second) {
      run.notes.push(
        `popup tile final url: ${sanitizeUrl((await second.state()).url)}`,
      );
      await second.close();
    }
    const finalState = await view.state();
    run.notes.push(`view urls: ${urls.join(" -> ")}`);
    run.notes.push(`final view url: ${sanitizeUrl(finalState.url)}`);
    if (consoleLines.length) {
      run.notes.push(`page console: ${consoleLines.join(" | ")}`);
    }
    await view.close();
  } finally {
    await second?.close().catch(() => {});
    await server.shutdown();
  }
  return run;
}

/**
 * `QUTTY_WEB_TRAP_WATCH=<seconds>`: one instrumented run for a person at the keyboard. The view
 * opens on `QUTTY_WEB_TRAP_URL` (default: the sign-in page) as a web tile would, takes the
 * keyboard, and for that long the late trap records what the page does while they sign in:
 * every request's status and size (never a body; batchexecute error codes only), WebAuthn calls,
 * the view's changes with their times. Nothing they type is read. The JSON is rewritten every 2 s,
 * so it survives a crash.
 */
async function watch(
  win: Window,
  caps: Caps | undefined,
  engine: string,
  ua: UserAgents,
  seconds: number,
  out: string,
  log: (m: string) => void,
): Promise<void> {
  const url = Deno.env.get("QUTTY_WEB_TRAP_URL") || TRAP_URL;
  const run: TrapRun = {
    engine,
    mode: "late-trap",
    popups: "deny",
    entry: "direct",
    startedAt: new Date().toISOString(),
    url: sanitizeUrl(url),
    os: `${Deno.build.os} ${Deno.build.arch} ${Deno.osRelease()}`,
    userAgent: ua.tile ?? ua.engine,
    engineUserAgent: ua.engine,
    probes: [],
    requests: [],
    surface: {},
    newWindows: [],
    notes: [`watch: ${seconds} s`],
  };
  const urls: string[] = [];
  const view = await within(
    "web view",
    win.createWebView({
      url,
      bounds: { x: 0, y: 0, width: 1000, height: 760 },
      visible: true,
      partition: WEB_PARTITION,
      allowPopups: "deny",
      downloads: caps?.downloadEvents ? "app" : "ask",
      permissions: caps?.permissionRequests ? "app" : "deny",
      ...(ua.tile ? { userAgent: ua.tile } : {}),
    }),
  );
  view.on(
    "url",
    (e) => urls.push(`${new Date().toISOString()} ${sanitizeUrl(e.url)}`),
  );
  view.on(
    "new-window",
    (e) => run.newWindows!.push(`${e.disposition} ${sanitizeUrl(e.url)}`),
  );
  await view.focus().catch(() => {});
  log(`watching ${sanitizeUrl(url)} for ${seconds} s: sign in in the window`);
  const save = async () => {
    run.notes = [run.notes[0], `view urls: ${urls.join(" -> ")}`];
    await Deno.writeTextFile(out, JSON.stringify(run, null, 2));
  };
  await lateTrap(view, seconds * 1000, run, save);
  const state = await view.evaluate<string>(pageStateScript()).catch(() =>
    null
  );
  if (state) run.page = classifyPage(JSON.parse(state) as PageState);
  // What the page saw (`customUserAgent` sets the header and `navigator` alike).
  run.userAgent = await view.evaluate<string>("navigator.userAgent").catch(
    () => run.userAgent,
  );
  await save();
  await view.close();
  log(`wrote ${out}`);
  log(`OK watch ${run.page?.verdict ?? "unknown"}`);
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
  // The web tile's user agent (lib/web/native-engine.ts): on macOS WKWebView the Safari tokens.
  const ua = await userAgents(win).catch((e): UserAgents => {
    log(`user agent probe failed: ${(e as Error).message}`);
    return { engine: "", tile: undefined };
  });
  log(`engine user agent ${ua.engine}`);
  log(`web tile user agent ${ua.tile ?? "(the engine's own)"}`);
  const watchSeconds = Number(Deno.env.get("QUTTY_WEB_TRAP_WATCH") ?? "");
  if (watchSeconds > 0) {
    const out = Deno.env.get("QUTTY_WEB_TRAP_OUT") ||
      `${
        Deno.env.get("TMPDIR") ?? Deno.env.get("TEMP") ?? "/tmp"
      }/qutty-web-trap-${engine}-watch.json`;
    return watch(win, caps, engine, ua, watchSeconds, out, log);
  }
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
    for (const entry of ["direct", "popup"] as Entry[]) {
      const tag = `${popups} ${entry}`;
      let run: TrapRun;
      try {
        run = await runOnce(win, caps, engine, ua, popups, entry, log);
      } catch (e) {
        log(`[${tag}] FAILED: ${(e as Error).message}`);
        verdicts.push(`${tag}: failed`);
        continue;
      }
      const out = base.replace(/(\.json)?$/, `-${popups}-${entry}.json`);
      await Deno.writeTextFile(out, JSON.stringify(run, null, 2));
      recorded++;
      log(
        `[${tag}] ${run.probes.length} probes, ${run.requests.length} requests, ${
          run.newWindows?.length ?? 0
        } new-window, page ${run.page?.verdict} at ${run.page?.url}`,
      );
      log(`[${tag}] wrote ${out}`);
      verdicts.push(`${tag}: ${run.page?.verdict ?? "unknown"}`);
    }
  }
  if (!recorded) throw new Error("nothing recorded");
  log(`OK ${verdicts.join(", ")}`);
}
