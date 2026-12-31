import { assert, assertEquals } from "@std/assert";
import {
  BLANK_SHIELD_INITIAL_TIMEOUT_MS,
  BLANK_SHIELD_NATIVE_BG_INITIAL_TIMEOUT_MS,
  BLANK_SHIELD_NAV_TIMEOUT_MS,
  BLANK_SHIELD_POST_INTERACTIVE_MS,
  blankShieldTimeoutMs,
  createBlankShield,
  initialWebViewBackgroundColor,
  isBlankDocumentUrl,
  isBlankShieldActive,
  isSameDocumentUrl,
  reduceBlankShield,
} from "../lib/web/blank-shield.ts";
import {
  createNativeEngine,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
} from "../lib/web/native-engine.ts";

Deno.test("isSameDocumentUrl ignores #hash fragments and distinguishes different documents", () => {
  assertEquals(
    isSameDocumentUrl(
      "https://example.com/docs?v=1#intro",
      "https://example.com/docs?v=1#api",
    ),
    true,
  );
  assertEquals(
    isSameDocumentUrl(
      "https://example.com/docs",
      "https://example.com/docs#top",
    ),
    true,
  );
  assertEquals(
    isSameDocumentUrl(
      "https://example.com/a",
      "https://example.com/b",
    ),
    false,
  );
  assertEquals(isSameDocumentUrl("", "https://example.com/a"), false);
});

Deno.test("blank-shield hides initial load past blank pre-commit frames and interactive until complete/failed or timeout", () => {
  assertEquals(initialWebViewBackgroundColor(true), "#000000");
  assertEquals(initialWebViewBackgroundColor(false), "#ffffff");
  assertEquals(isBlankDocumentUrl(""), true);
  assertEquals(isBlankDocumentUrl("about:blank"), true);
  assertEquals(isBlankDocumentUrl("https://youtube.com/"), false);

  let st = createBlankShield("https://youtube.com/watch?v=1");
  assertEquals(isBlankShieldActive(st), true);
  assertEquals(blankShieldTimeoutMs(st), BLANK_SHIELD_INITIAL_TIMEOUT_MS);

  // Transient pre-commit `about:blank` / empty-URL complete event right after createWebView must
  // NEVER drop the initial shield (otherwise WKWebView flashes white before the real page loads).
  st = reduceBlankShield(st, {
    type: "load",
    state: "complete",
    url: "about:blank",
  });
  assertEquals(isBlankShieldActive(st), true);
  st = reduceBlankShield(st, { type: "load", state: "complete", url: "" });
  assertEquals(isBlankShieldActive(st), true);

  st = reduceBlankShield(st, { type: "load", state: "loading" });
  assertEquals(isBlankShieldActive(st), true);

  // "interactive" (DOMContentLoaded) keeps shield active for a short CSS/paint grace window.
  st = reduceBlankShield(st, {
    type: "load",
    state: "interactive",
    url: "https://youtube.com/watch?v=1",
  });
  assertEquals(isBlankShieldActive(st), true);
  assertEquals(blankShieldTimeoutMs(st), BLANK_SHIELD_POST_INTERACTIVE_MS);

  // "complete" drops the shield cleanly after CSS & first paint commit.
  st = reduceBlankShield(st, {
    type: "load",
    state: "complete",
    url: "https://youtube.com/watch?v=1",
  });
  assertEquals(isBlankShieldActive(st), false);
  assertEquals(blankShieldTimeoutMs(st), null);

  // Timeout also releases initial or post-interactive shield so slow/streaming pages never stall.
  let slow = createBlankShield("https://slow.example.com/");
  slow = reduceBlankShield(slow, { type: "timeout" });
  assertEquals(isBlankShieldActive(slow), false);
  assertEquals(slow.loading, true);
});

Deno.test("blank-shield fast-reveals on interactive when native dark/light backgroundColor is supported", () => {
  let st = createBlankShield("https://youtube.com/watch?v=fast", true);
  assertEquals(isBlankShieldActive(st), true);
  assertEquals(
    blankShieldTimeoutMs(st),
    BLANK_SHIELD_NATIVE_BG_INITIAL_TIMEOUT_MS,
  );
  assert(
    BLANK_SHIELD_NATIVE_BG_INITIAL_TIMEOUT_MS <
      BLANK_SHIELD_INITIAL_TIMEOUT_MS,
  );

  // Pre-commit about:blank still stays shielded so there is no blank transition.
  st = reduceBlankShield(st, {
    type: "load",
    state: "complete",
    url: "about:blank",
  });
  assertEquals(isBlankShieldActive(st), true);

  // With native dark/light backgroundColor, "interactive" reveals immediately (zero 450ms stall).
  st = reduceBlankShield(st, {
    type: "load",
    state: "interactive",
    url: "https://youtube.com/watch?v=fast",
  });
  assertEquals(isBlankShieldActive(st), false);
  assertEquals(blankShieldTimeoutMs(st), null);

  // Cross-document navigation also fast-reveals on interactive.
  st = reduceBlankShield(st, { type: "navigate", reload: true });
  assertEquals(isBlankShieldActive(st), true);
  st = reduceBlankShield(st, {
    type: "load",
    state: "interactive",
    url: "https://youtube.com/watch?v=fast",
  });
  assertEquals(isBlankShieldActive(st), false);
});

Deno.test("blank-shield shields cross-document navigations and reloads, never SPA or #hash jumps", () => {
  let st = createBlankShield("https://youtube.com/watch?v=1");
  st = reduceBlankShield(st, {
    type: "load",
    state: "complete",
    url: "https://youtube.com/watch?v=1",
  });
  assertEquals(isBlankShieldActive(st), false);

  // SPA pushState (url changes while NOT loading) -> never flickers/hides.
  st = reduceBlankShield(st, {
    type: "url",
    url: "https://youtube.com/watch?v=2",
  });
  assertEquals(isBlankShieldActive(st), false);

  // Hash-only navigation -> never hides.
  st = reduceBlankShield(st, {
    type: "navigate",
    targetUrl: "https://youtube.com/watch?v=2#comments",
  });
  assertEquals(isBlankShieldActive(st), false);

  // Cross-document link click: load("loading") keeps old page until commit ("url"), then shields.
  st = reduceBlankShield(st, { type: "load", state: "loading" });
  assertEquals(isBlankShieldActive(st), false);
  st = reduceBlankShield(st, {
    type: "url",
    url: "https://github.com/Brainwires/qutty",
  });
  assertEquals(isBlankShieldActive(st), true);
  assertEquals(blankShieldTimeoutMs(st), BLANK_SHIELD_NAV_TIMEOUT_MS);

  st = reduceBlankShield(st, {
    type: "load",
    state: "complete",
    url: "https://github.com/Brainwires/qutty",
  });
  assertEquals(isBlankShieldActive(st), false);

  // Explicit reload shields until interactive/complete.
  st = reduceBlankShield(st, { type: "navigate", reload: true });
  assertEquals(isBlankShieldActive(st), true);
  st = reduceBlankShield(st, { type: "load", state: "failed" });
  assertEquals(isBlankShieldActive(st), false);
});

Deno.test("NativeEngine.mount({ visible: false }) keeps raw view hidden until setVisible(true)", async () => {
  const visibleCalls: boolean[] = [];
  let attachSetVisible: ((v: boolean) => Promise<void>) | null = null;
  const raw: RawWebView = {
    setBounds: () => Promise.resolve(),
    setVisible: (v: boolean) => {
      visibleCalls.push(v);
      return Promise.resolve();
    },
    navigate: () => Promise.resolve(),
    back: () => Promise.resolve(),
    forward: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    focus: () => Promise.resolve(),
    blur: () => Promise.resolve(),
    state: () =>
      Promise.resolve({
        id: "wv-blank",
        url: "https://example.com/",
        title: "Example",
        load: "loading",
        canGoBack: false,
        canGoForward: false,
        visible: false,
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        zOrder: 0,
      }),
    capture: () => Promise.resolve(new Blob()),
    evaluate: <T = unknown>(): Promise<T> => Promise.resolve(true as T),
    setZOrder: () => Promise.resolve(),
    setForwardKeys: () => Promise.resolve(),
    setZoom: () => Promise.resolve(),
    getZoom: () => Promise.resolve(1),
    find: () => Promise.resolve(),
    stopFind: () => Promise.resolve(),
    print: () => Promise.resolve(),
    openDevTools: () => Promise.resolve(),
    setPermissionRequestHandler: () => {},
    on: (() => () => {}) as RawWebView["on"],
    close: () => Promise.resolve(),
  };
  const caps: NativeCapabilities = {
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
  };
  const views: NativeWebViews = {
    capabilities: () => Promise.resolve(caps),
    create: () => Promise.resolve(raw),
    attach: (attached) => {
      attachSetVisible = attached.setVisible;
      return { detach: () => {}, relayout: () => {} };
    },
    focusPage: () => Promise.resolve(),
    onWindowActive: () => () => {},
    frame: () => Promise.resolve(),
    scale: () => 1,
    snapshot: () => ({
      element: {} as HTMLElement,
      ready: Promise.resolve(),
      dispose: () => {},
    }),
    userAgent: () => Promise.resolve("Mozilla/5.0"),
  };

  const engine = createNativeEngine(views, caps);
  const view = await engine.mount({} as HTMLElement, "https://example.com/", {
    visible: false,
  });
  // Attachment places the view, yet it stays hidden (no bright-white blank flash!).
  await attachSetVisible!(true);
  assertEquals(visibleCalls, []);

  // Once the document finishes painting, setVisible(true) reveals the native view.
  await view.setVisible(true);
  assertEquals(visibleCalls, [true]);

  // Cross-document navigation shields cleanly without snapshotting.
  await view.setVisible(false);
  assertEquals(visibleCalls, [true, false]);
  await view.close();
});

Deno.test("app/layout.tsx and public/styles.css match system dark/light blank canvas without breaking floating transparency", async () => {
  const layout = await Deno.readTextFile(
    new URL("../app/layout.tsx", import.meta.url),
  );
  const css = await Deno.readTextFile(
    new URL("../public/styles.css", import.meta.url),
  );

  assert(
    layout.includes("prefers-color-scheme:light") &&
      layout.includes("background:#0d1015") &&
      layout.includes("data-floating-menu") &&
      layout.includes("floating-companion"),
    "layout.tsx should paint dark/light pre-CSS blank canvas while preserving transparent floating windows",
  );
  const frameBlock = /\.web-frame\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert(
    !frameBlock.includes("#fff") && frameBlock.includes("#000000"),
    ".web-frame must default to dark #000000 in dark mode (and #ffffff in light mode)",
  );
  const bodyBlock = /\.tile-body\.web-body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert(
    bodyBlock.includes("#000000") &&
      css.includes(':root[data-scheme="light"] .tile-body.web-body'),
    ".tile-body.web-body must match dark=#000000 and light=#ffffff",
  );
});
