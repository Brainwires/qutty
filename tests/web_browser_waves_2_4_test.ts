import { assert, assertEquals } from "@std/assert";
import {
  createNativeEngine,
  mediaCommandScript,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
} from "../lib/web/native-engine.ts";
import { formatProcessCpu } from "../lib/web/security.ts";
import {
  formatNowPlaying,
  hasActiveMedia,
  listActiveMediaTabs,
  onMediaTabsChange,
  registerTabMedia,
  unregisterTabMedia,
} from "../lib/web/media.ts";
import {
  applyExtensionEvent,
  EMPTY_EXTENSION_OVERLAY,
  formatExtensionPermissions,
  resolveExtensionPrompt,
  sanitizeExtensionPath,
  sortExtensions,
} from "../lib/web/extensions.ts";
import type {
  WebCaptureOptions,
  WebCdpSession,
  WebCookie,
  WebExtensionInfo,
  WebMediaCommand,
  WebMediaState,
  WebNowPlaying,
} from "../lib/web/engine.ts";

Deno.test("Browser Wave 2: media helpers and live Now Playing registry", () => {
  assertEquals(hasActiveMedia(null), false);
  assertEquals(
    hasActiveMedia({
      playing: false,
      audible: false,
      muted: false,
      pip: false,
    }),
    false,
  );
  assertEquals(
    hasActiveMedia({ playing: true, audible: true, muted: false, pip: false }),
    true,
  );
  assertEquals(
    formatNowPlaying(
      {
        playing: true,
        audible: true,
        muted: false,
        pip: false,
        title: "Midnight City",
        artist: "M83",
      },
      "YouTube",
    ),
    "M83 — Midnight City",
  );
  assertEquals(
    formatNowPlaying(
      { playing: true, audible: false, muted: true, pip: true },
      "Demo Stream",
    ),
    "Demo Stream",
  );

  let ticks = 0;
  const off = onMediaTabsChange(() => ticks++);
  try {
    registerTabMedia({
      tileId: "t-media-1",
      title: "YouTube",
      url: "https://youtube.com/watch?v=1",
      state: { playing: true, audible: true, muted: false, pip: false },
      toggleMute: () => {},
      togglePip: () => {},
    });
    assertEquals(listActiveMediaTabs().length, 1);
    assert(ticks >= 1);
    unregisterTabMedia("t-media-1");
    assertEquals(listActiveMediaTabs().length, 0);
  } finally {
    off();
    unregisterTabMedia("t-media-1");
  }
});

Deno.test("Browser Wave 4: extension badge, permission prompt, path sanitizer, and sort helpers", () => {
  let state = EMPTY_EXTENSION_OVERLAY;
  state = applyExtensionEvent(state, {
    kind: "action-updated",
    partition: "webview:default",
    extensionId: "ext-1",
    enabled: true,
    badgeText: "4",
    title: "uBlock",
  });
  assertEquals(state.badges["ext-1"]?.badgeText, "4");

  state = applyExtensionEvent(state, {
    kind: "permission-request",
    requestId: 99,
    partition: "webview:default",
    extensionId: "ext-1",
    permissions: ["storage", "tabs"],
    origins: [
      "https://example.com/*",
      "https://github.com/*",
      "https://x.test/*",
    ],
  });
  assertEquals(state.prompts.length, 1);
  const msg = formatExtensionPermissions(state.prompts[0]);
  assert(msg.includes("storage, tabs"));
  assert(msg.includes("+1 more"));

  state = resolveExtensionPrompt(state, 99);
  assertEquals(state.prompts.length, 0);

  assertEquals(sanitizeExtensionPath("  /tmp/my-ext  "), "/tmp/my-ext");
  assertEquals(sanitizeExtensionPath("   "), null);
  assertEquals(sanitizeExtensionPath("/tmp/bad\0ext"), null);

  const sorted = sortExtensions([
    {
      id: "b",
      name: "Zebra",
      version: "1.0",
      enabled: false,
      partition: "webview:default",
      hasPopup: false,
    },
    {
      id: "a",
      name: "Beta",
      version: "1.0",
      enabled: true,
      partition: "webview:default",
      hasPopup: true,
    },
    {
      id: "c",
      name: "Alpha",
      version: "1.0",
      enabled: true,
      partition: "webview:default",
      hasPopup: false,
    },
  ]);
  assertEquals(sorted.map((x) => x.name), ["Alpha", "Beta", "Zebra"]);
});

Deno.test("NativeEngine Waves 2-4: wires media/PiP, CDP server, and Extensions APIs", async () => {
  let muted = false;
  let pip = false;
  let cdpStopped = false;
  let devToolsMode: string | undefined;
  const loadedExts: WebExtensionInfo[] = [];
  const answeredPerms: Array<[number, boolean]> = [];
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const emit = (k: string, ev: unknown) => {
    for (const fn of listeners.get(k) ?? []) fn(ev);
  };

  const cdpSession: WebCdpSession = {
    wsUrl: "ws://127.0.0.1:9222/devtools/page/1?token=abc",
    httpUrl: "http://127.0.0.1:9222",
    inspectorUrl: "http://127.0.0.1:9222/inspector?token=abc",
    token: "abc",
    native: false,
    unsupportedDomains: ["Profiler"],
  };

  const fakeRaw: RawWebView = {
    setBounds: () => Promise.resolve(),
    setVisible: () => Promise.resolve(),
    navigate: () => Promise.resolve(),
    back: () => Promise.resolve(),
    forward: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    focus: () => Promise.resolve(),
    blur: () => Promise.resolve(),
    state: () =>
      Promise.resolve({
        url: "https://example.com/",
        title: "Example",
        load: "complete",
        canGoBack: false,
        canGoForward: false,
        zOrder: 0,
      }),
    capture: () => Promise.resolve(new Blob()),
    evaluate: <T>() => Promise.resolve(null as T),
    setZOrder: () => Promise.resolve(),
    setForwardKeys: () => Promise.resolve(),
    setZoom: () => Promise.resolve(),
    getZoom: () => Promise.resolve(1),
    find: () => Promise.resolve(),
    stopFind: () => Promise.resolve(),
    print: () => Promise.resolve(),
    openDevTools: (opts) => {
      devToolsMode = opts?.mode;
      return Promise.resolve();
    },
    setMuted: (m) => {
      muted = m;
      return Promise.resolve();
    },
    isMuted: () => Promise.resolve(muted),
    togglePictureInPicture: () => {
      pip = !pip;
      return Promise.resolve(pip);
    },
    mediaState: () =>
      Promise.resolve({
        playing: true,
        audible: !muted,
        muted,
        pip,
        title: "Track 1",
      }),
    enableCdp: () => Promise.resolve(cdpSession),
    disableCdp: () => {
      cdpStopped = true;
      return Promise.resolve();
    },
    setPermissionRequestHandler: () => {},
    on: (ev, fn) => {
      let set = listeners.get(ev);
      if (!set) listeners.set(ev, set = new Set());
      set.add(fn as (e: unknown) => void);
      return () => set!.delete(fn as (e: unknown) => void);
    },
    close: () => Promise.resolve(),
  };

  const caps: NativeCapabilities = {
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    devTools: true,
    pictureInPicture: true,
    mediaControls: true,
    mediaSession: true,
    cdp: true,
    cdpNative: false,
    extensions: true,
  };

  const fakeViews: NativeWebViews = {
    capabilities: () => Promise.resolve(caps),
    create: () => Promise.resolve(fakeRaw),
    attach: () => ({ detach: () => {}, relayout: () => {} }),
    focusPage: () => Promise.resolve(),
    onWindowActive: () => () => {},
    frame: () => Promise.resolve(),
    scale: () => 1,
    snapshot: () => ({
      element: {} as Node,
      ready: Promise.resolve(),
      dispose: () => {},
    }),
    extensions: {
      list: () => Promise.resolve([...loadedExts]),
      load: (partition, path) => {
        const info: WebExtensionInfo = {
          id: "ext-1",
          name: "Demo Ext",
          version: "1.2.0",
          enabled: true,
          partition,
          path,
          hasPopup: true,
        };
        loadedExts.push(info);
        return Promise.resolve(info);
      },
      setEnabled: (_p, id, enabled) => {
        const item = loadedExts.find((e) => e.id === id);
        if (item) item.enabled = enabled;
        return Promise.resolve();
      },
      remove: (_p, id) => {
        const idx = loadedExts.findIndex((e) => e.id === id);
        if (idx >= 0) loadedExts.splice(idx, 1);
        return Promise.resolve();
      },
      openPopup: () => Promise.resolve(),
      respondPermission: (reqId, allow) => {
        answeredPerms.push([reqId, allow]);
        return Promise.resolve();
      },
    },
  };

  const engine = createNativeEngine(
    fakeViews,
    caps,
    "app://localhost",
    "webview:default",
  );
  assertEquals(engine.capabilities.pictureInPicture, true);
  assertEquals(engine.capabilities.mediaControls, true);
  assertEquals(engine.capabilities.mediaSession, true);
  assertEquals(engine.capabilities.cdp, true);
  assertEquals(engine.capabilities.extensions, true);

  const view = await engine.mount({} as HTMLElement, "https://example.com/");

  // Wave 2: Media + PiP
  let lastMedia: WebMediaState | null = null;
  view.on("media-state", (st) => {
    lastMedia = st;
  });
  await view.setMuted!(true);
  assertEquals(await view.isMuted!(), true);
  assertEquals(await view.togglePictureInPicture!(), true);
  emit("media-state", {
    playing: true,
    audible: false,
    muted: true,
    pip: true,
    title: "Live",
  });
  assertEquals((lastMedia as WebMediaState | null)?.pip, true);

  // Wave 3: CDP DevTools
  const sess = await view.enableCdp!();
  assertEquals(sess.wsUrl, cdpSession.wsUrl);
  await view.openDevTools({ mode: "cdp" });
  assertEquals(devToolsMode, "cdp");
  await view.disableCdp!();
  assertEquals(cdpStopped, true);

  // Wave 4: Extensions
  const loaded = await engine.extensions!.load("/tmp/demo-ext");
  assertEquals(loaded.name, "Demo Ext");
  await engine.extensions!.setEnabled("ext-1", false);
  assertEquals((await engine.extensions!.list())[0].enabled, false);
  await engine.extensions!.respondPermission(7, true);
  assertEquals(answeredPerms, [[7, true]]);
  await engine.extensions!.remove("ext-1");
  assertEquals((await engine.extensions!.list()).length, 0);

  await view.close();
});

Deno.test("Denext 4.32.1 (API 72): isolatedProcess, suspend/resume, CPU%, fullPage/clip capture, per-cookie API & Now Playing", async () => {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  let suspended = false;
  let lastNowPlaying: WebNowPlaying | null = null;
  let lastCaptureOpts: WebCaptureOptions | undefined;
  let createdIsolated: boolean | undefined;
  let cookies: WebCookie[] = [
    {
      name: "sid",
      value: "abc123",
      domain: "example.com",
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      session: true,
    },
  ];

  const emit = (ev: string, payload: unknown) => {
    for (const fn of listeners.get(ev) ?? []) fn(payload);
  };

  const fakeRaw: RawWebView = {
    setBounds: () => Promise.resolve(),
    setVisible: () => Promise.resolve(),
    navigate: () => Promise.resolve(),
    back: () => Promise.resolve(),
    forward: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    focus: () => Promise.resolve(),
    blur: () => Promise.resolve(),
    state: () =>
      Promise.resolve({
        url: "https://example.com/",
        title: "Example",
        load: "complete",
        canGoBack: false,
        canGoForward: false,
        zOrder: 0,
      }),
    capture: (opts) => {
      lastCaptureOpts = opts;
      return Promise.resolve(new Blob(["png"]));
    },
    evaluate: <T = unknown>() => Promise.resolve(true as T),
    setZOrder: () => Promise.resolve(),
    setForwardKeys: () => Promise.resolve(),
    setZoom: () => Promise.resolve(),
    getZoom: () => Promise.resolve(1),
    find: () => Promise.resolve(),
    stopFind: () => Promise.resolve(),
    print: () => Promise.resolve(),
    openDevTools: () => Promise.resolve(),
    setPermissionRequestHandler: () => {},
    processInfo: () =>
      Promise.resolve({
        pid: 4242,
        memoryBytes: 64 * 1024 * 1024,
        cpuPercent: 3.75,
      }),
    setSuspended: (s) => {
      suspended = s;
      return Promise.resolve();
    },
    isSuspended: () => Promise.resolve(suspended),
    setNowPlaying: (meta) => {
      lastNowPlaying = meta;
      return Promise.resolve();
    },
    on: ((ev: string, fn: (e: unknown) => void) => {
      const set = listeners.get(ev) ?? new Set();
      set.add(fn);
      listeners.set(ev, set);
      return () => set.delete(fn);
    }) as RawWebView["on"],
    close: () => Promise.resolve(),
  };

  const caps: NativeCapabilities = {
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    processInfo: true,
    mediaSession: true,
    mediaControls: true,
    suspend: true,
    captureFullPage: true,
    captureClip: true,
    cookies: true,
    isolatedProcess: true,
  };

  const views: NativeWebViews = {
    capabilities: () => Promise.resolve(caps),
    create: (opts) => {
      createdIsolated = opts.isolatedProcess;
      return Promise.resolve(fakeRaw);
    },
    attach: () => ({ detach() {}, relayout() {} }),
    focusPage: () => Promise.resolve(),
    onWindowActive: () => () => {},
    frame: () => Promise.resolve(),
    scale: () => 2,
    snapshot: () => ({
      element: {} as Node,
      ready: Promise.resolve(),
      dispose() {},
    }),
    cookies: {
      list: (_partition, domain) =>
        Promise.resolve(
          domain ? cookies.filter((c) => c.domain.endsWith(domain)) : cookies,
        ),
      delete: (_partition, desc) => {
        const before = cookies.length;
        cookies = cookies.filter(
          (c) => !(c.name === desc.name && c.domain === desc.domain),
        );
        return Promise.resolve(before - cookies.length);
      },
    },
  };

  const engine = createNativeEngine(views, caps, "http://app.local");
  assertEquals(engine.capabilities.suspend, true);
  assertEquals(engine.capabilities.captureFullPage, true);
  assertEquals(engine.capabilities.captureClip, true);
  assertEquals(engine.capabilities.cookies, true);
  assertEquals(engine.capabilities.isolatedProcess, true);

  const view = await engine.mount({} as HTMLElement, "https://example.com/");
  assertEquals(createdIsolated, true);

  // Suspend & resume
  await view.setSuspended!(true);
  assertEquals(await view.isSuspended!(), true);
  await view.setSuspended!(false);
  assertEquals(await view.isSuspended!(), false);

  // Per-tab CPU%
  const pInfo = await view.processInfo!();
  assertEquals(pInfo.cpuPercent, 3.75);
  assertEquals(formatProcessCpu(pInfo.cpuPercent), "3.8%");
  assertEquals(formatProcessCpu(undefined), null);
  assertEquals(formatProcessCpu(-1), null);

  // Full-page & clipped capture
  await view.capture!({
    format: "png",
    fullPage: true,
    clip: { x: 10, y: 20, width: 300, height: 200 },
  });
  assertEquals(lastCaptureOpts?.fullPage, true);
  assertEquals(lastCaptureOpts?.clip?.width, 300);

  // Per-cookie inspection & deletion (including HttpOnly)
  const listed = await engine.cookies!.list("example.com");
  assertEquals(listed.length, 1);
  assertEquals(listed[0].httpOnly, true);
  const removed = await engine.cookies!.delete({
    name: "sid",
    domain: "example.com",
    path: "/",
  });
  assertEquals(removed, 1);
  assertEquals((await engine.cookies!.list("example.com")).length, 0);

  // OS Now Playing & hardware media keys
  await view.setNowPlaying!({ title: "Track 1", playing: true, active: true });
  assertEquals((lastNowPlaying as WebNowPlaying | null)?.title, "Track 1");
  const cmds: WebMediaCommand[] = [];
  view.on("media-command", (c) => cmds.push(c));
  emit("media-command", { command: "toggle" });
  emit("media-command", { command: "seek", positionSec: 42 });
  assertEquals(cmds, [{ command: "toggle" }, {
    command: "seek",
    positionSec: 42,
  }]);
  assert(mediaCommandScript({ command: "toggle" }).includes("target.pause()"));
  assert(
    mediaCommandScript({ command: "seek", positionSec: 42 }).includes("42"),
  );

  await view.close();
});
