// `QUTTY_PTY_SELFTEST=webview`: a real native web view check (WKWebView on macOS, WebView2 on
// Windows, WebKitGTK on Linux; desktop.ts runs it once the app is up). Spins up a self-contained
// local HTTP fixture server (zero external network flakiness) and verifies:
//
// 1. Forward keys (`forwardAccelerators` + `setForwardKeys`), initial load, `state()` vs
//    `evaluate("document.title")`, companion `read_page`, dictation `insertText`, companion
//    `web_type`, and Readability `extractPage` (stripping nav/footer furniture).
// 2. Navigation, Back/Forward history (`canGoBack`, `back()`, `canGoForward`, `forward()`),
//    per-view zoom (`setZoom`/`getZoom`), and find-in-page (`find`/`find-result`/`stopFind`).
// 3. Private ephemeral partition isolation: cookies and `localStorage` written in an `ephemeral:`
//    partition never leak into the persistent `WEB_PARTITION` on the same origin.
// 4. Failed load event delivery (`state: "failed"` on a closed local HTTPS port — what powers the
//    HTTPS-Only fallback warning and error handling).
// 5. Occlusion snapshot (`capture()`, non-fatal if a hidden view refuses).
//
// Logs `webview self-test: OK <summary>` and the app exits 0 (1 on failure). Run under a throwaway
// HOME so user data is untouched:
//
//   HOME=$(mktemp -d) QUTTY_PTY_SELFTEST=webview deno task desktop

import {
  autofillCapabilities,
  type DesktopRuntime,
  fedcmCapabilities,
  type WebViewHandle,
} from "denext/desktop";
import { insertTextScript, WEB_PARTITION } from "../lib/web/native-engine.ts";
import { forwardAccelerators } from "../lib/workspace/keys.ts";
import {
  pageScript,
  parsePageAction,
  parsePageRead,
} from "../lib/web/page-script.ts";
import { extractPage } from "../lib/web/extract.ts";

const TIMEOUT_MS = 45_000;

/** `p`, or a failure naming `what` after {@linkcode TIMEOUT_MS}. */
function within<T>(what: string, p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no ${what} in ${TIMEOUT_MS} ms`)),
      TIMEOUT_MS,
    );
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Local deterministic HTML fixture server for the native webview checks. */
function startFixtureServer(): Promise<{
  origin: string;
  close(): Promise<void>;
}> {
  const ac = new AbortController();
  let resolvePort: (port: number) => void;
  const portReady = new Promise<number>((r) => resolvePort = r);
  const html = (body: string) =>
    new Response(body, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  const server = Deno.serve({
    hostname: "127.0.0.1",
    port: 0,
    signal: ac.signal,
    onListen: (addr) => resolvePort(addr.port),
  }, (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/") {
      return html(
        `<!doctype html><html><head><title>Qutty Native Smoke</title></head><body>` +
          `<nav><a href="/nav-ignored">Nav Junk</a></nav>` +
          `<main><article><h1>Qutty Native Smoke</h1>` +
          `<p>Native web view test content with enough words to verify extraction cleanly.</p>` +
          `<a id="next" href="/page2">Go to page two</a></article></main>` +
          `<footer>Footer Junk 2026</footer></body></html>`,
      );
    }
    if (path === "/page2") {
      return html(
        `<!doctype html><html><head><title>Second Page</title></head><body>` +
          `<h1>Second Page</h1><p>Arrived on page two. UniqueNeedle42.</p></body></html>`,
      );
    }
    if (path === "/storage") {
      return html(
        `<!doctype html><html><head><title>Storage Check</title></head><body>` +
          `<p>Partition isolation fixture</p></body></html>`,
      );
    }
    return new Response("not found", { status: 404 });
  });
  return portReady.then((port) => ({
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      ac.abort();
      await server.finished;
    },
  }));
}

/** Wait for the next `load: complete` event on `view` (matching `urlMatch` when given). */
function waitForNextLoad(
  view: WebViewHandle,
  label: string,
  urlMatch?: (url: string) => boolean,
  log?: (m: string) => void,
): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    const off = view.on("load", (e) => {
      log?.(`load(${label}): ${e.state} ${e.url}`);
      if (e.state === "complete" && (!urlMatch || urlMatch(e.url))) {
        off();
        resolve();
      } else if (e.state === "failed") {
        off();
        reject(new Error(`${label} failed: ${e.error?.message ?? "?"}`));
      }
    });
  });
  done.catch(() => {});
  return within(label, done);
}

/** Wait for a newly created view's initial load (which may have finished before subscribing). */
async function waitInitialLoad(
  view: WebViewHandle,
  label: string,
  urlMatch?: (url: string) => boolean,
  log?: (m: string) => void,
): Promise<void> {
  const next = waitForNextLoad(view, label, urlMatch, log);
  const cur = await view.state();
  if (
    cur.load === "complete" && cur.title && (!urlMatch || urlMatch(cur.url))
  ) {
    return;
  }
  await next;
}

/** Wait until `view.state().title` reaches `expected` (WKWebView's title KVO can trail `load: complete`). */
async function waitForTitle(
  view: WebViewHandle,
  expected: string,
  label: string,
): Promise<Awaited<ReturnType<WebViewHandle["state"]>>> {
  let off: (() => void) | undefined;
  const ready = new Promise<void>((resolve) => {
    off = view.on("title", (e) => {
      if (e.title === expected) resolve();
    });
  });
  try {
    const cur = await view.state();
    if (cur.title === expected) return cur;
    await within(label, ready);
    return await view.state();
  } finally {
    off?.();
  }
}

/** Return a localhost port that is guaranteed to refuse connections right now. */
function closedLocalPort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

export async function webviewSelfTest(app: DesktopRuntime): Promise<void> {
  const log = (m: string) => console.error(`webview self-test: ${m}`);
  const deadline = Date.now() + TIMEOUT_MS;
  let win = app.windows.get("main");
  while (!win) {
    if (Date.now() > deadline) throw new Error("no main window");
    await new Promise((r) => setTimeout(r, 100));
    win = app.windows.get("main");
  }
  log("main window is up");

  const caps = await (Deno as unknown as {
    desktop?: { webViewCapabilities?(): Promise<Record<string, unknown>> };
  }).desktop?.webViewCapabilities?.();
  log(
    `capabilities: ${
      [
        "blur",
        "keyUp",
        "forwardKeysBeforeMenu",
        "zoom",
        "find",
        "popupWindows",
        "downloadEvents",
        "permissionRequests",
        "contentBlocking",
      ].map((k) => `${k}=${caps?.[k] === true}`).join(" ")
    } autofill=${autofillCapabilities().isolatedWorld} fedcm=${fedcmCapabilities().isolatedWorld}`,
  );

  const fixture = await startFixtureServer();
  const page1 = `${fixture.origin}/`;
  const page2 = `${fixture.origin}/page2`;
  const storageUrl = `${fixture.origin}/storage`;
  const platform = Deno.build.os === "darwin" ? "mac" : "other";
  const keys = [
    ...new Set([
      ...forwardAccelerators(
        { pttKey: "Mod+Shift+M", dictateKey: "Mod+Shift+K" },
        platform,
      ),
      ...forwardAccelerators(
        { pttKey: "Mod+Shift+Space", dictateKey: "off" },
        platform,
      ),
    ]),
  ];

  const viewsToClose: WebViewHandle[] = [];
  try {
    // 1. Create persistent view with all forwarded shortcuts, load article page.
    const view = await within(
      "web view",
      win.createWebView({
        url: page1,
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        visible: false,
        partition: WEB_PARTITION,
        allowPopups: "deny",
        downloads: "ask",
        permissions: "deny",
        forwardKeys: keys,
      }),
    );
    viewsToClose.push(view);
    log(`created view ${view.id} on ${page1} with ${keys.length} forward keys`);
    await within("setForwardKeys", view.setForwardKeys(keys));
    await waitInitialLoad(view, "page1", (u) => u === page1, log);

    const state = await waitForTitle(view, "Qutty Native Smoke", "page1 title");
    const title = await within(
      "evaluate title",
      view.evaluate<string>("document.title"),
    );
    if (title !== "Qutty Native Smoke" || title !== state.title) {
      throw new Error(
        `titles differ: state=${JSON.stringify(state.title)} eval=${
          JSON.stringify(title)
        }`,
      );
    }

    // Companion read_page, dictation insertText, companion web_type.
    const read = parsePageRead(
      await within(
        "read_page",
        view.evaluate(pageScript({ op: "read", maxChars: 4000 })),
      ),
      4000,
    );
    if (read.elements.length === 0 || !read.text.includes("Native web view")) {
      throw new Error(
        `read_page failed: ${JSON.stringify(read).slice(0, 300)}`,
      );
    }
    const idle = await within(
      "insertText idle",
      view.evaluate<boolean>(insertTextScript("nobody")),
    );
    await view.evaluate(
      `(() => { const i = document.createElement("input"); i.id = "qutty-selftest"; ` +
        `document.body.append(i); i.focus(); })()`,
    );
    const typed = await view.evaluate<boolean>(
      insertTextScript("typed by Qutty"),
    );
    const value = await view.evaluate<string>(
      `document.getElementById("qutty-selftest").value`,
    );
    if (idle !== false || typed !== true || value !== "typed by Qutty") {
      throw new Error(
        `dictation: idle=${idle}, typed=${typed}, value=${
          JSON.stringify(value)
        }`,
      );
    }
    const typedByTool = parsePageAction(
      await within(
        "web_type",
        view.evaluate(pageScript({
          op: "type",
          target: { selector: "#qutty-selftest" },
          text: "typed by web_type",
          clear: true,
          submit: false,
        })),
      ),
    );
    if (typedByTool.value !== "typed by web_type") {
      throw new Error(`web_type: ${JSON.stringify(typedByTool)}`);
    }

    // Readability extraction (the DOM → Markdown path Reader mode uses).
    const rawHtml = await within(
      "outerHTML",
      view.evaluate<string>("document.documentElement.outerHTML"),
    );
    const extracted = extractPage(rawHtml, { url: page1, format: "markdown" });
    if (
      extracted.title !== "Qutty Native Smoke" ||
      !extracted.content.includes("verify extraction cleanly") ||
      extracted.content.includes("Nav Junk") ||
      extracted.content.includes("Footer Junk")
    ) {
      throw new Error(`extractPage mismatch: ${JSON.stringify(extracted)}`);
    }
    log("dom, dictation, web_type, extractPage: OK");

    // 2. Navigation, Back/Forward, Zoom, Find-in-page.
    const nav2 = waitForNextLoad(view, "page2", (u) => u === page2, log);
    await within("navigate page2", view.navigate(page2));
    await nav2;
    const s2 = await waitForTitle(view, "Second Page", "page2 title");
    if (s2.title !== "Second Page" || !s2.canGoBack) {
      throw new Error(`page2 state: ${JSON.stringify(s2)}`);
    }
    const backDone = waitForNextLoad(view, "back", (u) => u === page1, log);
    await within("back", view.back());
    await backDone;
    const sBack = await waitForTitle(view, "Qutty Native Smoke", "back title");
    if (!sBack.canGoForward || sBack.title !== "Qutty Native Smoke") {
      throw new Error(`back state: ${JSON.stringify(sBack)}`);
    }
    const fwdDone = waitForNextLoad(view, "forward", (u) => u === page2, log);
    await within("forward", view.forward());
    await fwdDone;
    log("navigate + back/forward: OK");

    if (caps?.zoom === true) {
      await within("setZoom 1.25", view.setZoom(1.25));
      const z = await within("getZoom", view.getZoom());
      if (Math.abs(z - 1.25) > 0.05) {
        throw new Error(`zoom expected ~1.25, got ${z}`);
      }
      await within("setZoom 1", view.setZoom(1));
      log(`zoom: OK (${z})`);
    }

    if (caps?.find === true) {
      const found = new Promise<{ matches: number }>((resolve) => {
        const off = view.on("find-result", (e) => {
          if (e.matches > 0) {
            off();
            resolve({ matches: e.matches });
          }
        });
      });
      await within("find", view.find("UniqueNeedle42"));
      const res = await within("find-result", found);
      await within("stopFind", view.stopFind());
      log(`find-in-page: OK (${res.matches} match)`);
    }

    // 3. Private ephemeral partition isolation (cookies + localStorage must not leak).
    const privView = await within(
      "private view",
      win.createWebView({
        url: storageUrl,
        bounds: { x: 0, y: 0, width: 400, height: 300 },
        visible: false,
        partition: "ephemeral:selftest-private",
        allowPopups: "deny",
        downloads: "ask",
        permissions: "deny",
      }),
    );
    viewsToClose.push(privView);
    await waitInitialLoad(
      privView,
      "private storage",
      (u) => u === storageUrl,
      log,
    );
    await within(
      "private storage write",
      privView.evaluate(
        `(() => { localStorage.setItem("qutty_priv", "secret"); ` +
          `document.cookie = "qutty_priv_cookie=secret; path=/"; return true; })()`,
      ),
    );
    const privCheck = await within(
      "private storage readback",
      privView.evaluate<string>(
        `localStorage.getItem("qutty_priv") + "|" + document.cookie`,
      ),
    );
    if (
      !privCheck.startsWith("secret|") ||
      !privCheck.includes("qutty_priv_cookie=secret")
    ) {
      throw new Error(`private storage write failed: ${privCheck}`);
    }
    const normNav = waitForNextLoad(
      view,
      "normal storage",
      (u) => u === storageUrl,
      log,
    );
    await within("navigate normal storage", view.navigate(storageUrl));
    await normNav;
    const leaked = await within(
      "normal storage check",
      view.evaluate<{ ls: string | null; cookie: string }>(
        `({ ls: localStorage.getItem("qutty_priv"), cookie: document.cookie })`,
      ),
    );
    if (leaked.ls !== null || leaked.cookie.includes("qutty_priv_cookie")) {
      throw new Error(`private partition leaked: ${JSON.stringify(leaked)}`);
    }
    log("ephemeral partition isolation: OK");

    // 4. Failed load event delivery (what triggers HTTPS-Only fallback warnings).
    const badPort = closedLocalPort();
    const failEvent = new Promise<string>((resolve, reject) => {
      const off = privView.on("load", (e) => {
        if (e.state === "failed") {
          off();
          resolve(e.error?.message ?? "failed");
        } else if (e.state === "complete" && e.url.includes(`:${badPort}`)) {
          off();
          reject(new Error("expected closed port load to fail"));
        }
      });
    });
    failEvent.catch(() => {});
    await privView.navigate(`https://127.0.0.1:${badPort}/`).catch(() => {});
    const failMsg = await within("failed load event", failEvent);
    log(`failed load event: OK (${failMsg})`);

    // 5. Snapshot (non-fatal if hidden view refuses).
    await within("capture", view.capture({ format: "jpeg", scale: 1 })).then(
      (shot) => log(`capture: ${shot.type}, ${shot.size} bytes`),
      (e) => log(`capture of the hidden view: ${e?.message ?? e}`),
    );

    log(`OK ${state.title}`);
  } finally {
    for (const v of viewsToClose) await v.close().catch(() => {});
    await fixture.close();
  }
}
