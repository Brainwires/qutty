import { assert, assertEquals } from "@std/assert";
import {
  buildVideoCaptureFrameScript,
  buildVideoHitTestScript,
  buildVideoTogglePipScript,
  buildVideoTogglePropScript,
  buildVideoTriggerDownloadScript,
  dataUrlToBase64Png,
  parseVideoFrameCaptureResult,
  parseVideoHitTestResult,
  sanitizeDirectVideoUrl,
  suggestedVideoFilename,
  suggestedVideoFrameFilename,
} from "../lib/web/video-context.ts";
import {
  PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT,
} from "../lib/web/context-menu-shim.ts";
import {
  createNativeEngine,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
} from "../lib/web/native-engine.ts";
import {
  popupMenuOpenFrom,
  serializeMenuEntries,
} from "../lib/web/popup-menu-window.ts";
import type { WebViewEventMap } from "../lib/web/engine.ts";

interface FakeVideoElement {
  tagName: "VIDEO";
  dataset: Record<string, string>;
  currentSrc: string;
  src: string;
  loop: boolean;
  controls: boolean;
  muted: boolean;
  paused: boolean;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
  disablePictureInPicture?: boolean;
  webkitPresentationMode?: string;
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
  requestPictureInPicture?: () => Promise<unknown>;
  ownerDocument?: unknown;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    width: number;
    height: number;
    right: number;
    bottom: number;
  };
}

function makeVideoEl(
  overrides: Partial<FakeVideoElement> = {},
): FakeVideoElement {
  const rect = {
    left: 50,
    top: 40,
    width: 640,
    height: 360,
    right: 690,
    bottom: 400,
  };
  return {
    tagName: "VIDEO",
    dataset: {},
    currentSrc: "blob:https://www.youtube.com/abc-123",
    src: "",
    loop: false,
    controls: false,
    muted: false,
    paused: false,
    readyState: 4,
    videoWidth: 1920,
    videoHeight: 1080,
    currentTime: 83.4,
    getBoundingClientRect: () => rect,
    ...overrides,
  };
}

function makeFakeDom(opts: {
  videos: FakeVideoElement[];
  elementsAtPoint?: unknown[];
  pictureInPictureEnabled?: boolean;
  pictureInPictureElement?: unknown;
  canvasDataUrl?: string;
  canvasThrows?: boolean;
  displayStyle?: string;
}) {
  const createdAnchors: Array<
    { href: string; download: string; clicked: boolean }
  > = [];
  let exitPipCalled = 0;
  const allElements: unknown[] = [...opts.videos];
  const doc = {
    pictureInPictureEnabled: opts.pictureInPictureEnabled ?? true,
    pictureInPictureElement: opts.pictureInPictureElement ?? null,
    exitPictureInPicture: () => {
      exitPipCalled++;
      doc.pictureInPictureElement = null;
      return Promise.resolve();
    },
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    body: {
      appendChild: (_node: unknown) => {},
    },
    querySelectorAll: (sel: string) => (sel === "*" ? allElements : []),
    elementsFromPoint: (_x: number, _y: number) => opts.elementsAtPoint ?? [],
    createElement: (tag: string) => {
      if (tag === "canvas") {
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: () => {},
          }),
          toDataURL: () => {
            if (opts.canvasThrows) throw new Error("SecurityError: tainted");
            return opts.canvasDataUrl ??
              "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
          },
        };
      }
      const a = {
        href: "",
        download: "",
        rel: "",
        style: { display: "" },
        clicked: false,
        click() {
          a.clicked = true;
        },
        remove() {},
      };
      createdAnchors.push(a);
      return a;
    },
  };
  const win = {
    devicePixelRatio: 2,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({
      display: opts.displayStyle ?? "block",
      visibility: "visible",
    }),
  };
  for (const v of opts.videos) {
    v.ownerDocument = { defaultView: win };
  }
  const run = (script: string): unknown => {
    const fn = new Function("window", "document", `return (${script});`);
    return fn(win, doc);
  };
  return {
    run,
    doc,
    createdAnchors,
    getExitPipCalled: () => exitPipCalled,
  };
}

Deno.test("buildVideoHitTestScript detects video under YouTube overlay div and drops blob: srcUrl", () => {
  const video = makeVideoEl({
    currentSrc: "blob:https://www.youtube.com/550e8400",
    loop: true,
    controls: false,
    webkitSupportsPresentationMode: (m) => m === "picture-in-picture",
  });
  const overlayDiv = { tagName: "DIV" };
  const dom = makeFakeDom({
    videos: [video],
    elementsAtPoint: [overlayDiv],
  });

  const raw = dom.run(buildVideoHitTestScript(200, 150, "v1"));
  const parsed = parseVideoHitTestResult(raw);
  assert(parsed !== undefined);
  assertEquals(parsed.token, "v1");
  assertEquals(parsed.index, 0);
  // blob: MSE stream -> srcUrl omitted (disables Open/Save/Copy Address like Chrome)
  assertEquals(parsed.srcUrl, undefined);
  assertEquals(parsed.loop, true);
  assertEquals(parsed.controls, false);
  assertEquals(parsed.inPip, false);
  assertEquals(parsed.canPip, true);
  assertEquals(parsed.hasFrame, true);
  assertEquals(parsed.videoWidth, 1920);
  assertEquals(parsed.videoHeight, 1080);
  assertEquals(parsed.rect.x, 50);
  assertEquals(parsed.rect.y, 40);
  assertEquals(parsed.rect.width, 640);
  assertEquals(parsed.rect.height, 360);
  assertEquals(video.dataset.quttyVideoTarget, "v1");
});

Deno.test("buildVideoHitTestScript keeps direct HTTPS video URL and returns null when clicking outside", () => {
  const video = makeVideoEl({
    currentSrc: "https://cdn.example.com/media/demo-clip.mp4",
    loop: false,
    controls: true,
    webkitPresentationMode: "picture-in-picture",
  });
  const dom = makeFakeDom({ videos: [video], elementsAtPoint: [] });

  const hit = parseVideoHitTestResult(
    dom.run(buildVideoHitTestScript(100, 100, "v2")),
  );
  assert(hit !== undefined);
  assertEquals(hit.srcUrl, "https://cdn.example.com/media/demo-clip.mp4");
  assertEquals(hit.controls, true);
  assertEquals(hit.inPip, true);

  const miss = parseVideoHitTestResult(
    dom.run(buildVideoHitTestScript(10, 10, "v3")),
  );
  assertEquals(miss, undefined);
});

Deno.test("buildVideoTogglePropScript flips loop and controls on targeted video", () => {
  const v0 = makeVideoEl({ loop: false, controls: false });
  const v1 = makeVideoEl({ loop: false, controls: true });
  v1.dataset.quttyVideoTarget = "tok-9";
  const dom = makeFakeDom({ videos: [v0, v1] });

  assertEquals(dom.run(buildVideoTogglePropScript("tok-9", 1, "loop")), true);
  assertEquals(v1.loop, true);
  assertEquals(v0.loop, false);

  assertEquals(
    dom.run(buildVideoTogglePropScript("tok-9", 1, "controls")),
    false,
  );
  assertEquals(v1.controls, false);
});

Deno.test("buildVideoCaptureFrameScript returns PNG data URL or tainted fallback rect", () => {
  const video = makeVideoEl({
    videoWidth: 1280,
    videoHeight: 720,
    readyState: 4,
  });
  video.dataset.quttyVideoTarget = "cap-1";

  const okDom = makeFakeDom({ videos: [video] });
  const okRes = parseVideoFrameCaptureResult(
    okDom.run(buildVideoCaptureFrameScript("cap-1", 0)),
  );
  assertEquals(okRes.ok, true);
  if (okRes.ok) {
    assertEquals(okRes.width, 1280);
    assertEquals(okRes.height, 720);
    assertEquals(dataUrlToBase64Png(okRes.dataUrl), "iVBORw0KGgoAAAANSUhEUg==");
  }

  const taintedDom = makeFakeDom({ videos: [video], canvasThrows: true });
  const taintedRes = parseVideoFrameCaptureResult(
    taintedDom.run(buildVideoCaptureFrameScript("cap-1", 0)),
  );
  assertEquals(taintedRes.ok, false);
  if (!taintedRes.ok) {
    assertEquals(taintedRes.reason, "tainted");
    assertEquals(taintedRes.rect?.width, 640);
    assertEquals(taintedRes.rect?.height, 360);
  }
});

Deno.test("buildVideoTogglePipScript toggles WebKit and W3C PiP cleanly", () => {
  let mode = "inline";
  const wkVideo = makeVideoEl({
    webkitSupportsPresentationMode: (m) => m === "picture-in-picture",
    webkitSetPresentationMode: (next) => {
      mode = next;
    },
  });
  Object.defineProperty(wkVideo, "webkitPresentationMode", {
    get: () => mode,
    configurable: true,
  });
  wkVideo.dataset.quttyVideoTarget = "pip-wk";
  const wkDom = makeFakeDom({ videos: [wkVideo] });
  assertEquals(wkDom.run(buildVideoTogglePipScript("pip-wk", 0)), true);
  assertEquals(mode, "picture-in-picture");
  assertEquals(wkDom.run(buildVideoTogglePipScript("pip-wk", 0)), false);
  assertEquals(mode, "inline");

  let reqCalled = 0;
  const stdVideo = makeVideoEl({
    requestPictureInPicture: () => {
      reqCalled++;
      return Promise.resolve({});
    },
  });
  stdVideo.dataset.quttyVideoTarget = "pip-std";
  const stdDom = makeFakeDom({ videos: [stdVideo] });
  assertEquals(stdDom.run(buildVideoTogglePipScript("pip-std", 0)), true);
  assertEquals(reqCalled, 1);

  stdDom.doc.pictureInPictureElement = stdVideo;
  assertEquals(stdDom.run(buildVideoTogglePipScript("pip-std", 0)), false);
  assertEquals(stdDom.getExitPipCalled(), 1);
});

Deno.test("buildVideoTriggerDownloadScript and filename/URL sanitizers work safely", () => {
  assertEquals(
    sanitizeDirectVideoUrl("blob:https://youtube.com/123"),
    undefined,
  );
  assertEquals(sanitizeDirectVideoUrl("javascript:alert(1)"), undefined);
  assertEquals(
    sanitizeDirectVideoUrl("https://cdn.example.com/clip.mp4"),
    "https://cdn.example.com/clip.mp4",
  );

  assertEquals(
    suggestedVideoFrameFilename(
      "Never Gonna Give You Up - YouTube",
      "https://youtube.com/watch?v=1",
      83.9,
    ),
    "Never Gonna Give You Up - YouTube (01m23s).png",
  );
  assertEquals(
    suggestedVideoFrameFilename("Live Stream", "https://example.com", 3665),
    "Live Stream (01h01m05s).png",
  );
  assertEquals(
    suggestedVideoFilename(
      "https://cdn.example.com/videos/demo_clip.webm?token=1",
      "Demo",
    ),
    "demo_clip.webm",
  );
  assertEquals(
    suggestedVideoFilename(
      "https://cdn.example.com/stream/42",
      "My Cool Video",
    ),
    "My Cool Video.mp4",
  );

  const dom = makeFakeDom({ videos: [] });
  assertEquals(
    dom.run(
      buildVideoTriggerDownloadScript("https://cdn.example.com/a.mp4", "a.mp4"),
    ),
    true,
  );
  assertEquals(dom.createdAnchors.length, 1);
  assertEquals(dom.createdAnchors[0].href, "https://cdn.example.com/a.mp4");
  assertEquals(dom.createdAnchors[0].download, "a.mp4");
  assertEquals(dom.createdAnchors[0].clicked, true);
  assertEquals(
    buildVideoTriggerDownloadScript("blob:https://youtube.com/x", "x.mp4"),
    "false",
  );
});

Deno.test("NativeEngine enriches context-menu events with hit-tested video metadata on WKWebView and CEF", async () => {
  const sampleVideoHit = {
    token: "v1",
    index: 0,
    srcUrl: "blob:https://www.youtube.com/123",
    loop: false,
    controls: false,
    muted: false,
    paused: false,
    inPip: false,
    canPip: true,
    hasFrame: true,
    videoWidth: 1920,
    videoHeight: 1080,
    currentTime: 42,
    rect: {
      x: 10,
      y: 20,
      width: 640,
      height: 360,
      dpr: 2,
      viewportWidth: 1280,
      viewportHeight: 800,
    },
  };

  function makeEngineHarness(caps: NativeCapabilities) {
    const handlers: Record<string, ((e: unknown) => void)[]> = {};
    const evals: string[] = [];
    const raw: RawWebView = {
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
          id: "wv-1",
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          title: "Video",
          load: "complete",
          canGoBack: false,
          canGoForward: false,
          visible: true,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          zOrder: 0,
        }),
      capture: () => Promise.resolve(new Blob()),
      evaluate: <T = unknown>(script: string): Promise<T> => {
        evals.push(script);
        if (script === PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT) {
          return Promise.resolve({
            installed: true,
            handled: false,
            clientX: 250,
            clientY: 180,
          } as T);
        }
        if (script.includes("quttyVideoTarget")) {
          return Promise.resolve(sampleVideoHit as T);
        }
        return Promise.resolve(true as T);
      },
      setZOrder: () => Promise.resolve(),
      setForwardKeys: () => Promise.resolve(),
      setZoom: () => Promise.resolve(),
      getZoom: () => Promise.resolve(1),
      find: () => Promise.resolve(),
      stopFind: () => Promise.resolve(),
      print: () => Promise.resolve(),
      openDevTools: () => Promise.resolve(),
      setPermissionRequestHandler: () => {},
      on: ((event: string, fn: (e: unknown) => void) => {
        (handlers[event] ??= []).push(fn);
        return () => {};
      }) as RawWebView["on"],
      close: () => Promise.resolve(),
    };
    const views: NativeWebViews = {
      capabilities: () => Promise.resolve(caps),
      create: () => Promise.resolve(raw),
      attach: () => ({ detach: () => {}, relayout: () => {} }),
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
    return {
      engine: createNativeEngine(views, caps),
      evals,
      emitRaw: (e: unknown) => {
        for (const fn of handlers["context-menu"] ?? []) fn(e);
      },
    };
  }

  for (const engineName of ["wkwebview", "cef"] as const) {
    const h = makeEngineHarness({
      supported: true,
      capture: true,
      evaluate: true,
      zOrder: true,
      forwardKeys: true,
      contextMenu: true,
      engines: [engineName],
    });
    const view = await h.engine.mount({} as HTMLElement, "https://youtube.com");
    const menus: WebViewEventMap["context-menu"][] = [];
    view.on("context-menu", (e) => menus.push(e));
    h.emitRaw({ x: 100, y: 120, isEditable: false });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assertEquals(menus.length, 1);
    assert(menus[0].video !== undefined);
    assertEquals(menus[0].video.canPip, true);
    assertEquals(menus[0].video.hasFrame, true);
    assertEquals(menus[0].video.srcUrl, undefined);
    // On WKWebView, hit test uses DOM clientX/clientY from the shim verdict.
    if (engineName === "wkwebview") {
      assert(
        h.evals.some((s) =>
          s.includes("const px = 250;") && s.includes("const py = 180;")
        ),
      );
    }
    await view.close();
  }
});

Deno.test("PopupMenu serialization and IPC validation preserve checked state on toggle items", () => {
  const bundle = serializeMenuEntries([
    {
      kind: "item",
      id: "video-loop",
      label: "Loop",
      checked: true,
      run: () => {},
    },
    {
      kind: "item",
      id: "video-pip",
      label: "Picture in Picture",
      checked: false,
      run: () => {},
    },
    { kind: "item", id: "inspect", label: "Inspect Element", run: () => {} },
  ]);
  assertEquals(
    bundle.entries[0].kind === "item" && bundle.entries[0].checked,
    true,
  );
  assertEquals(
    bundle.entries[1].kind === "item" && bundle.entries[1].checked,
    false,
  );
  assertEquals(
    bundle.entries[2].kind === "item" && "checked" in bundle.entries[2],
    false,
  );

  const parsed = popupMenuOpenFrom({
    openId: 7,
    at: { x: 100, y: 200 },
    entries: bundle.entries,
    label: "Page",
    testid: "web-page-menu",
    viewport: { width: 1200, height: 800 },
  });
  assert(typeof parsed !== "string");
  assertEquals(
    parsed.entries[0].kind === "item" && parsed.entries[0].checked,
    true,
  );
  assertEquals(
    parsed.entries[1].kind === "item" && parsed.entries[1].checked,
    false,
  );
});
