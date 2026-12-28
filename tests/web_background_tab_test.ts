// Unit tests for universal Chrome-style background tab preloading
// (`lib/web/background-tab.ts` + `lib/web/native-engine.ts`).

import { assertEquals } from "@std/assert";
import {
  BACKGROUND_PAUSE_MEDIA_SCRIPT,
  shouldPreloadBackgroundTab,
  shouldSuspendBackgroundPreload,
} from "../lib/web/background-tab.ts";
import {
  createNativeEngine,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
} from "../lib/web/native-engine.ts";

function fakeNativeEnv(caps: NativeCapabilities) {
  const calls: string[] = [];
  const raw = {
    setBounds: () => Promise.resolve(),
    setVisible: (v: boolean) => {
      calls.push(`setVisible(${v})`);
      return Promise.resolve();
    },
    setMuted: (m: boolean) => {
      calls.push(`setMuted(${m})`);
      return Promise.resolve();
    },
    isMuted: () => Promise.resolve(false),
    setSuspended: (s: boolean) => {
      calls.push(`setSuspended(${s})`);
      return Promise.resolve();
    },
    isSuspended: () => Promise.resolve(false),
    navigate: () => Promise.resolve(),
    back: () => Promise.resolve(),
    forward: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    focus: () => {
      calls.push("focus()");
      return Promise.resolve();
    },
    blur: () => Promise.resolve(),
    state: () =>
      Promise.resolve({
        url: "https://example.org/",
        title: "Example",
        load: "complete" as const,
        canGoBack: false,
        canGoForward: false,
      }),
    capture: () => Promise.resolve(new Blob()),
    evaluate: () => Promise.resolve(null),
    setZOrder: () => Promise.resolve(),
    setForwardKeys: () => Promise.resolve(),
    setZoom: () => Promise.resolve(),
    getZoom: () => Promise.resolve(1),
    find: () => Promise.resolve(),
    stopFind: () => Promise.resolve(),
    print: () => Promise.resolve(),
    openDevTools: () => Promise.resolve(),
    close: () => Promise.resolve(),
    on: () => () => {},
  } as unknown as RawWebView;

  const views: NativeWebViews = {
    capabilities: () => Promise.resolve(caps),
    create: (opts) => {
      calls.push(`create(visible=${opts.visible})`);
      return Promise.resolve(raw);
    },
    attach: () => ({ relayout: () => {}, detach: () => {} }),
    focusPage: () => Promise.resolve(),
    onWindowActive: () => () => {},
    frame: () => Promise.resolve(),
    scale: () => 1,
    snapshot: () => ({
      element: {} as Node,
      ready: Promise.resolve(),
      dispose: () => {},
    }),
  };

  return { calls, engine: createNativeEngine(views, caps) };
}

Deno.test("background-tab: engine preload and suspend capability decisions are universal and OS-accurate", () => {
  assertEquals(shouldPreloadBackgroundTab({ engine: "native" }), true);
  assertEquals(shouldPreloadBackgroundTab({ engine: "iframe" }), false);

  assertEquals(
    shouldSuspendBackgroundPreload({ suspend: true, engines: ["wkwebview"] }),
    true,
  );
  assertEquals(
    shouldSuspendBackgroundPreload({ suspend: true, engines: ["webkitgtk"] }),
    true,
  );
  // Missing engines array with suspend:true still suspends safely (only WebView2 is excluded).
  assertEquals(
    shouldSuspendBackgroundPreload({ suspend: true }),
    true,
  );
  // WebView2's TrySuspend freezes initial load; Chromium's visible:false + setMuted handles it.
  assertEquals(
    shouldSuspendBackgroundPreload({ suspend: true, engines: ["webview2"] }),
    false,
  );
  assertEquals(
    shouldSuspendBackgroundPreload({ suspend: false, engines: ["wkwebview"] }),
    false,
  );
  assertEquals(BACKGROUND_PAUSE_MEDIA_SCRIPT.includes("audio, video"), true);
});

Deno.test("background-tab: native mount with background:true mutes and suspends WKWebView before returning", async () => {
  const { calls, engine } = fakeNativeEnv({
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    mediaControls: true,
    suspend: true,
    engines: ["wkwebview"],
  });

  const view = await engine.mount(
    {} as HTMLElement,
    "https://example.org/watch",
    { visible: false, background: true },
  );
  assertEquals(calls, [
    "create(visible=false)",
    "setMuted(true)",
    "setSuspended(true)",
  ]);
  await view.close();
});

Deno.test("background-tab: native mount with background:true on WebView2 mutes without freezing initial load via TrySuspend", async () => {
  const { calls, engine } = fakeNativeEnv({
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    mediaControls: true,
    suspend: true,
    engines: ["webview2"],
  });

  const view = await engine.mount(
    {} as HTMLElement,
    "https://example.org/watch",
    { visible: false, background: true },
  );
  assertEquals(calls, ["create(visible=false)", "setMuted(true)"]);
  await view.close();
});
