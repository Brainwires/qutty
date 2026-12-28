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
import { shouldSuspendBackgroundPreload } from "../lib/web/background-tab.ts";
import {
  localPathToFileUrl,
  readAccessUrlForFile,
} from "../lib/web/file-url.ts";
import { forwardAccelerators } from "../lib/workspace/keys.ts";
import {
  pageScript,
  parsePageAction,
  parsePageRead,
} from "../lib/web/page-script.ts";
import { extractPage } from "../lib/web/extract.ts";
import { fillAddressScript } from "../lib/web/addresses.ts";
import { CLEAR_ORIGIN_DATA_SCRIPT } from "../lib/web/site-permissions.ts";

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
          `<script>document.documentElement.dataset.gpc = String(navigator.globalPrivacyControl);</script>` +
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
    if (path === "/bg-media") {
      // Minimal valid 1-second silent PCM WAV (8kHz, 8-bit mono, 0x80 = silence) so autoplay can
      // be tested universally against a real HTMLMediaElement without making any noise.
      const samples = 8000;
      const wav = new Uint8Array(44 + samples);
      const dv = new DataView(wav.buffer);
      const str = (off: number, s: string) => {
        for (let i = 0; i < s.length; i++) wav[off + i] = s.charCodeAt(i);
      };
      str(0, "RIFF");
      dv.setUint32(4, 36 + samples, true);
      str(8, "WAVE");
      str(12, "fmt ");
      dv.setUint32(16, 16, true);
      dv.setUint16(20, 1, true);
      dv.setUint16(22, 1, true);
      dv.setUint32(24, 8000, true);
      dv.setUint32(28, 8000, true);
      dv.setUint16(32, 1, true);
      dv.setUint16(34, 8, true);
      str(36, "data");
      dv.setUint32(40, samples, true);
      wav.fill(0x80, 44);
      let bin = "";
      for (let i = 0; i < wav.length; i++) bin += String.fromCharCode(wav[i]);
      const dataUrl = `data:audio/wav;base64,${btoa(bin)}`;
      return html(
        `<!doctype html><html><head><title>Background Loaded Title</title></head><body>` +
          `<audio id="bg-audio" autoplay loop src="${dataUrl}"></audio>` +
          `<script>
            window.__bgEvents = [];
            window.__bgInitVis = document.visibilityState;
            window.__bgInitHidden = document.hidden;
            window.__bgInitFocus = document.hasFocus();
            window.addEventListener("focus", () => window.__bgEvents.push("focus"));
            document.addEventListener("visibilitychange", () => window.__bgEvents.push("vis:" + document.visibilityState));
            const a = document.getElementById("bg-audio");
            a.addEventListener("play", () => window.__bgEvents.push("play"));
            a.addEventListener("playing", () => window.__bgEvents.push("playing"));
            a.play().catch(() => {});
          </script></body></html>`,
      );
    }
    if (path === "/compat") {
      return html(
        `<!doctype html><html><head><title>Compat Fixture</title></head><body>` +
          `<form id="addr">` +
          `<input id="f-name" name="name" autocomplete="name" />` +
          `<input id="f-email" name="email" autocomplete="email" />` +
          `<input id="f-street" name="street" autocomplete="street-address" />` +
          `<input id="f-zip" name="zip" autocomplete="postal-code" />` +
          `<input id="f-pw" type="password" name="password" autocomplete="current-password" />` +
          `<input id="f-cc" name="cc" autocomplete="cc-number" />` +
          `<input id="f-otp" name="otp" autocomplete="one-time-code" />` +
          `</form>` +
          `<input id="f-file" type="file" />` +
          `<a id="f-dl" href="/download">Download fixture</a>` +
          `<video id="f-video" muted playsinline></video>` +
          `</body></html>`,
      );
    }
    if (path === "/upload" && req.method === "POST") {
      return req.formData().then(async (fd) => {
        const f = fd.get("file");
        if (!(f instanceof File)) {
          return new Response("missing file", { status: 400 });
        }
        const text = await f.text();
        return Response.json({ name: f.name, size: f.size, text });
      });
    }
    if (path === "/download") {
      return new Response("qutty download smoke payload\n", {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": 'attachment; filename="qutty-smoke.txt"',
          "cache-control": "no-store",
        },
      });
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
        "fileUrl",
        "tlsInfo",
        "certError",
        "processLifecycle",
        "processResponsive",
        "processInfo",
        "thirdPartyCookies",
        "gpcJs",
        "gpcHeader",
        "inspectable",
        "printToPdf",
        "backgroundColor",
        "autoplayPolicy",
        "mediaPlaybackSuspension",
      ].map((k) => `${k}=${caps?.[k] === true}`).join(" ")
    } autofill=${autofillCapabilities().isolatedWorld} fedcm=${fedcmCapabilities().isolatedWorld}`,
  );

  const fixture = await startFixtureServer();
  const page1 = `${fixture.origin}/`;
  const page2 = `${fixture.origin}/page2`;
  const storageUrl = `${fixture.origin}/storage`;
  const compatUrl = `${fixture.origin}/compat`;
  const platform = Deno.build.os === "darwin" ? "mac" : "other";
  const keys = [
    ...new Set([
      ...forwardAccelerators(
        { pttKey: "Mod+Shift+K", dictateKey: "Mod+Shift+D" },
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
        downloads: caps?.downloadEvents === true ? "app" : "ask",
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
        downloads: caps?.downloadEvents === true ? "app" : "ask",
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
    // Verify per-site data clear script clears origin storage & accessible cookies.
    await within(
      "priv clear site data",
      privView.evaluate<boolean>(CLEAR_ORIGIN_DATA_SCRIPT),
    );
    const afterClear = await within(
      "priv storage after clear",
      privView.evaluate<{ ls: string | null; cookie: string }>(
        `({ ls: localStorage.getItem("qutty_priv"), cookie: document.cookie })`,
      ),
    );
    if (
      afterClear.ls !== null || afterClear.cookie.includes("qutty_priv_cookie")
    ) {
      throw new Error(
        `CLEAR_ORIGIN_DATA_SCRIPT failed: ${JSON.stringify(afterClear)}`,
      );
    }
    log("ephemeral partition isolation + site data clear: OK");

    // 3b. Site-compatibility smoke: address autofill (skipping sensitive fields), multipart file
    // upload, media/WebSocket APIs, and download event delivery across all 3 native engines.
    const compatNav = waitForNextLoad(
      view,
      "compat",
      (u) => u === compatUrl,
      log,
    );
    await within("navigate compat", view.navigate(compatUrl));
    await compatNav;
    const filled = await within(
      "address autofill",
      view.evaluate<number>(
        fillAddressScript({
          id: "smoke",
          label: "Home",
          fullName: "Ada Lovelace",
          organization: "",
          email: "ada@example.com",
          phone: "",
          street: "123 Analytical Way",
          street2: "",
          city: "London",
          region: "",
          postalCode: "SW1A 1AA",
          country: "GB",
          updatedAt: 1,
        }),
      ),
    );
    const formVals = await within(
      "read compat form",
      view.evaluate<Record<string, string>>(
        `({` +
          `name: document.getElementById("f-name").value,` +
          `email: document.getElementById("f-email").value,` +
          `street: document.getElementById("f-street").value,` +
          `zip: document.getElementById("f-zip").value,` +
          `pw: document.getElementById("f-pw").value,` +
          `cc: document.getElementById("f-cc").value,` +
          `otp: document.getElementById("f-otp").value,` +
          `media: String(typeof document.getElementById("f-video").canPlayType),` +
          `ws: String(typeof WebSocket),` +
          `})`,
      ),
    );
    if (
      filled < 4 || formVals.name !== "Ada Lovelace" ||
      formVals.email !== "ada@example.com" ||
      formVals.street !== "123 Analytical Way" ||
      formVals.zip !== "SW1A 1AA" ||
      formVals.pw !== "" || formVals.cc !== "" || formVals.otp !== "" ||
      formVals.media !== "function" || formVals.ws !== "function"
    ) {
      throw new Error(
        `compat form check failed (filled=${filled}): ${
          JSON.stringify(formVals)
        }`,
      );
    }
    const uploadResult = await within(
      "file upload round-trip",
      view.evaluate<{ name: string; size: number; text: string }>(
        `(() => {` +
          `const dt = new DataTransfer();` +
          `dt.items.add(new File(["hello upload"], "note.txt", { type: "text/plain" }));` +
          `const inp = document.getElementById("f-file");` +
          `inp.files = dt.files;` +
          `const fd = new FormData();` +
          `fd.append("file", inp.files[0]);` +
          `return fetch("/upload", { method: "POST", body: fd }).then((r) => r.json());` +
          `})()`,
      ),
    );
    if (
      uploadResult.name !== "note.txt" || uploadResult.text !== "hello upload"
    ) {
      throw new Error(`file upload mismatch: ${JSON.stringify(uploadResult)}`);
    }
    if (caps?.downloadEvents === true) {
      const dlSeen = new Promise<{ filename: string }>((resolve) => {
        const off = view.on("will-download", (item) => {
          off();
          const filename = item.filename;
          void item.cancel().catch(() => {});
          resolve({ filename });
        });
      });
      await view.evaluate(`document.getElementById("f-dl").click()`);
      const dl = await within("will-download event", dlSeen);
      if (!dl.filename.includes("qutty-smoke")) {
        throw new Error(`unexpected download filename: ${dl.filename}`);
      }
      log(`download event: OK (${dl.filename})`);
    }
    log("site-compatibility smoke (autofill, upload, media, download): OK");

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

    // 6. Denext 4.29.0 Browser Milestone checks (file://, TLS info, GPC, Inspectable, PDF, Process).
    if (caps?.fileUrl === true) {
      const tmpDir = await Deno.makeTempDir({ prefix: "qutty-file-selftest-" });
      try {
        const htmlPath = `${tmpDir}/index.html`;
        const jsPath = `${tmpDir}/sibling.js`;
        await Deno.writeTextFile(
          jsPath,
          `window.__quttySiblingLoaded = "yes";\n`,
        );
        await Deno.writeTextFile(
          htmlPath,
          `<!doctype html><html><head><title>Local HTML Smoke</title>` +
            `<script src="./sibling.js"></script></head>` +
            `<body><h1>Loaded via native file://</h1></body></html>`,
        );
        const fileUrl = localPathToFileUrl(htmlPath)!;
        const readAccessUrl = readAccessUrlForFile(fileUrl)!;
        const fileView = await within(
          "file:// view",
          win.createWebView({
            fileUrl,
            readAccessUrl,
            bounds: { x: 0, y: 0, width: 640, height: 480 },
            visible: false,
            partition: "ephemeral:selftest-file",
            allowPopups: "deny",
            downloads: "deny",
            permissions: "deny",
          }),
        );
        viewsToClose.push(fileView);
        await waitInitialLoad(fileView, "file:// load", undefined, log);
        const fileTitle = await within(
          "file:// title",
          fileView.evaluate<string>("document.title"),
        );
        const siblingOk = await within(
          "file:// sibling script",
          fileView.evaluate<string>(
            `String(document.querySelector("h1")?.textContent || "")`,
          ),
        );
        if (
          fileTitle !== "Local HTML Smoke" ||
          !siblingOk.includes("Loaded via native file://")
        ) {
          throw new Error(
            `file:// load mismatch: title=${fileTitle} h1=${siblingOk}`,
          );
        }
        log(`file:// native HTML load: OK (${fileTitle})`);
      } finally {
        await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
      }
    }

    if (caps?.tlsInfo === true) {
      const sec = await within("securityInfo", view.securityInfo());
      if (!sec || typeof sec.state !== "string") {
        throw new Error(`bad securityInfo: ${JSON.stringify(sec)}`);
      }
      log(`securityInfo: OK (state=${sec.state})`);
    }

    if (caps?.gpcJs === true || caps?.thirdPartyCookies === true) {
      const gpcView = await within(
        "gpc view",
        win.createWebView({
          url: page1,
          bounds: { x: 0, y: 0, width: 400, height: 300 },
          visible: false,
          partition: "ephemeral:selftest-gpc",
          allowPopups: "deny",
          downloads: "deny",
          permissions: "deny",
          blockThirdPartyCookies: true,
          globalPrivacyControl: true,
        }),
      );
      viewsToClose.push(gpcView);
      await waitInitialLoad(gpcView, "gpc load", (u) => u === page1, log);
      if (caps?.gpcJs === true) {
        // `evaluate()` runs in an isolated content world; read the value the page's main world observed.
        const gpcVal = await within(
          "navigator.globalPrivacyControl",
          gpcView.evaluate<string>(
            "document.documentElement.dataset.gpc || ''",
          ),
        );
        if (gpcVal !== "true") {
          throw new Error(
            `expected page navigator.globalPrivacyControl=true, got ${
              JSON.stringify(gpcVal)
            }`,
          );
        }
      }
      log(`privacy policy (3P cookies + GPC): OK`);
    }

    if (caps?.inspectable === true) {
      await within("setInspectable(true)", view.setInspectable(true));
      const insp = await within("isInspectable", view.isInspectable());
      if (insp !== true) {
        throw new Error(`expected isInspectable()=true, got ${insp}`);
      }
      log(`inspectable in release: OK`);
    }

    if (caps?.printToPdf === true) {
      const pdfBytes = await within(
        "printToPdf",
        view.printToPdf({ printBackground: true }),
      );
      const header = new TextDecoder().decode(pdfBytes.subarray(0, 5));
      if (
        !(pdfBytes instanceof Uint8Array) || pdfBytes.length < 100 ||
        header !== "%PDF-"
      ) {
        throw new Error(
          `invalid PDF output: len=${pdfBytes?.length} header=${
            JSON.stringify(header)
          }`,
        );
      }
      log(`printToPdf: OK (${pdfBytes.length} bytes, header=${header})`);
    }

    if (caps?.processInfo === true) {
      const pinfo = await within("processInfo", view.processInfo());
      log(
        `processInfo: OK (pid=${pinfo.pid ?? "n/a"} mem=${
          pinfo.memoryBytes ?? "n/a"
        })`,
      );
    }

    if (caps?.processLifecycle === true) {
      const doomView = await within(
        "process lifecycle view",
        win.createWebView({
          url: page2,
          bounds: { x: 0, y: 0, width: 400, height: 300 },
          visible: false,
          partition: "ephemeral:selftest-crash",
          allowPopups: "deny",
          downloads: "deny",
          permissions: "deny",
        }),
      );
      viewsToClose.push(doomView);
      await waitInitialLoad(
        doomView,
        "crash view load",
        (u) => u === page2,
        log,
      );
      const termSeen = new Promise<{ reason: string }>((resolve) => {
        const off = doomView.on("process-terminated", (ev) => {
          off();
          resolve({ reason: ev.reason });
        });
      });
      await within("terminate()", doomView.terminate());
      const term = await within("process-terminated event", termSeen);
      // Verify the primary view is completely unaffected (isolated process!).
      const stillAlive = await within(
        "primary view still alive",
        view.evaluate<string>("document.title"),
      );
      if (!stillAlive) {
        throw new Error("primary view was affected by sibling terminate()");
      }
      log(`process isolation + terminate recovery: OK (reason=${term.reason})`);
    }

    // Universal background tab preload check: hidden + media-suspended loads title/DOM without
    // firing window activation or playing media until activated.
    {
      const bgUrl = `${fixture.origin}/bg-media`;
      const bgView = await within(
        "background preload view",
        win.createWebView({
          url: bgUrl,
          bounds: { x: 0, y: 0, width: 640, height: 480 },
          visible: false,
          partition: "ephemeral:selftest-bg",
          ...(caps?.backgroundColor === true
            ? { backgroundColor: "#000000" }
            : {}),
          allowPopups: "deny",
          downloads: "deny",
          permissions: "deny",
        }),
      );
      viewsToClose.push(bgView);
      const bgSuspend = Deno.build.os !== "windows" &&
        Boolean(caps && shouldSuspendBackgroundPreload(caps));
      if (caps?.mediaControls) {
        // WebView2's ICoreWebView2_8 audio controller may still be initializing immediately after
        // createWebView; treat pre-load mute as best-effort (and re-assert after load if needed).
        await bgView.setMuted(true).catch(() => {});
      }
      if (bgSuspend) {
        await within("bg setSuspended(true)", bgView.setSuspended(true));
      }
      await waitInitialLoad(
        bgView,
        "bg view load",
        (u) => u === bgUrl,
        log,
      );
      if (caps?.mediaControls) {
        await bgView.setMuted(true).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 500));
      const bgBefore = JSON.parse(
        await within(
          "bg probe before activation",
          bgView.evaluate<string>(
            `JSON.stringify({
              title: document.title,
              vis: document.visibilityState,
              hidden: document.hidden,
              hasFocus: document.hasFocus(),
              paused: document.getElementById("bg-audio")?.paused,
              currentTime: document.getElementById("bg-audio")?.currentTime,
            })`,
          ),
        ),
      ) as {
        title: string;
        vis: string;
        hidden: boolean;
        hasFocus: boolean;
        paused: boolean;
        currentTime: number;
      };
      if (bgBefore.title !== "Background Loaded Title") {
        throw new Error(
          `background tab failed to preload title: ${JSON.stringify(bgBefore)}`,
        );
      }
      if (bgBefore.hasFocus !== false) {
        throw new Error(
          `background tab must not have focus before activation: ${
            JSON.stringify(bgBefore)
          }`,
        );
      }
      if (bgSuspend) {
        if (bgBefore.vis !== "hidden" || bgBefore.hidden !== true) {
          throw new Error(
            `background tab visibilityState must be hidden before activation: ${
              JSON.stringify(bgBefore)
            }`,
          );
        }
        if (bgBefore.paused !== true || bgBefore.currentTime !== 0) {
          throw new Error(
            `background tab media must not play before activation: ${
              JSON.stringify(bgBefore)
            }`,
          );
        }
      }
      // Now simulate activating the tab (user clicks the tab):
      if (bgSuspend) {
        await within("bg setSuspended(false)", bgView.setSuspended(false));
      }
      if (caps?.mediaControls) {
        await bgView.setMuted(false).catch(() => {});
      }
      await within("bg setVisible(true)", bgView.setVisible(true));
      await new Promise((r) => setTimeout(r, 400));
      const bgAfter = JSON.parse(
        await within(
          "bg probe after activation",
          bgView.evaluate<string>(
            `JSON.stringify({
              vis: document.visibilityState,
              hidden: document.hidden,
            })`,
          ),
        ),
      ) as { vis: string; hidden: boolean };
      if (bgAfter.vis !== "visible" || bgAfter.hidden !== false) {
        throw new Error(
          `background tab visibilityState must become visible on activation: ${
            JSON.stringify(bgAfter)
          }`,
        );
      }
      log(
        `background tab preload + visibility + no-autoplay: OK (engines=${
          JSON.stringify(caps?.engines)
        } suspend=${caps?.suspend} before=${bgBefore.vis}/paused=${bgBefore.paused}/t=${bgBefore.currentTime} -> after=${bgAfter.vis})`,
      );
    }

    log(`OK ${state.title}`);
  } finally {
    for (const v of viewsToClose) await v.close().catch(() => {});
    await fixture.close();
  }
}
