// Tests for web tile beforeunload probing ("Leave site?") and instant media
// teardown on tab close (`lib/web/beforeunload.ts` + `lib/web/native-engine.ts`).

import { assert, assertEquals } from "@std/assert";
import {
  BEFOREUNLOAD_PROBE_SCRIPT,
  parseBeforeUnloadResult,
  probeBeforeUnload,
  shouldProbeBeforeUnloadForHistoryStep,
  SILENCE_MEDIA_ON_CLOSE_SCRIPT,
} from "../lib/web/beforeunload.ts";
import {
  createNativeEngine,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
} from "../lib/web/native-engine.ts";

class FakeEvent {
  type: string;
  cancelable: boolean;
  defaultPrevented = false;
  constructor(type: string, init?: { cancelable?: boolean }) {
    this.type = type;
    this.cancelable = Boolean(init?.cancelable);
  }
  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }
}

function makeFakeWindow(
  listener?: (ev: FakeEvent & { returnValue?: unknown }) => void,
  childFrames: unknown[] = [],
) {
  return {
    Event: FakeEvent,
    Object,
    frames: childFrames,
    dispatchEvent(ev: FakeEvent & { returnValue?: unknown }) {
      listener?.(ev);
      return !ev.defaultPrevented;
    },
  };
}

function runProbe(fakeWin: unknown): unknown {
  return new Function("window", `return ${BEFOREUNLOAD_PROBE_SCRIPT};`)(
    fakeWin,
  );
}

Deno.test("beforeunload: unblocked page returns blocked=false", () => {
  const res = runProbe(makeFakeWindow());
  assertEquals(res, { blocked: false });
  assertEquals(parseBeforeUnloadResult(res), false);
});

Deno.test("beforeunload: e.preventDefault() blocks closing", () => {
  const res = runProbe(
    makeFakeWindow((ev) => {
      ev.preventDefault();
    }),
  );
  assertEquals(res, { blocked: true });
  assertEquals(parseBeforeUnloadResult(res), true);
});

Deno.test("beforeunload: empty e.returnValue = '' alone does not block; e.preventDefault() + e.returnValue = '' (YouTube Music) blocks", () => {
  assertEquals(
    runProbe(
      makeFakeWindow((ev) => {
        ev.returnValue = "";
      }),
    ),
    { blocked: false },
  );
  assertEquals(
    runProbe(
      makeFakeWindow((ev) => {
        ev.preventDefault();
        ev.returnValue = "";
      }),
    ),
    { blocked: true },
  );
});

Deno.test("beforeunload: untouched frame without sticky user activation never blocks", () => {
  const win = {
    ...makeFakeWindow((ev) => {
      ev.preventDefault();
    }),
    navigator: { userActivation: { hasBeenActive: false } },
  };
  assertEquals(runProbe(win), { blocked: false });

  const activeWin = {
    ...makeFakeWindow((ev) => {
      ev.preventDefault();
    }),
    navigator: { userActivation: { hasBeenActive: true } },
  };
  assertEquals(runProbe(activeWin), { blocked: true });
});

Deno.test("beforeunload: same-origin native Back/Forward (e.g. YouTube SPA) skips synthetic probe; cross-origin & app:// still probe", () => {
  assertEquals(
    shouldProbeBeforeUnloadForHistoryStep(
      "https://www.youtube.com/watch?v=abc",
      "https://www.youtube.com/",
      true,
    ),
    false,
  );
  assertEquals(
    shouldProbeBeforeUnloadForHistoryStep(
      "https://www.youtube.com/watch?v=abc",
      "https://www.youtube.com/watch?v=abc#t=10",
      false,
    ),
    false,
  );
  assertEquals(
    shouldProbeBeforeUnloadForHistoryStep(
      "https://music.youtube.com/watch?v=abc",
      "https://example.com/",
      true,
    ),
    true,
  );
  assertEquals(
    shouldProbeBeforeUnloadForHistoryStep(
      "https://music.youtube.com/watch?v=abc",
      "app://start",
      false,
    ),
    true,
  );
});

Deno.test("beforeunload: legacy non-empty string returnValue blocks closing", () => {
  const res = runProbe(
    makeFakeWindow((ev) => {
      ev.returnValue = "Changes you made may not be saved.";
    }),
  );
  assertEquals(res, { blocked: true });
});

Deno.test("beforeunload: e.returnValue = false blocks, e.returnValue = true does not", () => {
  assertEquals(
    runProbe(
      makeFakeWindow((ev) => {
        ev.returnValue = false;
      }),
    ),
    { blocked: true },
  );
  assertEquals(
    runProbe(
      makeFakeWindow((ev) => {
        ev.returnValue = true;
      }),
    ),
    { blocked: false },
  );
});

Deno.test("beforeunload: same-origin child iframe handler blocks closing", () => {
  const child = makeFakeWindow((ev) => {
    ev.preventDefault();
  });
  const top = makeFakeWindow(undefined, [child]);
  assertEquals(runProbe(top), { blocked: true });
});

Deno.test("beforeunload: probeBeforeUnload times out cleanly on hung renderer", async () => {
  const blocked = await probeBeforeUnload(
    () => new Promise(() => {}),
    25,
  );
  assertEquals(blocked, false);
});

Deno.test("beforeunload: probeBeforeUnload returns false when evaluate rejects", async () => {
  const blocked = await probeBeforeUnload(
    () => Promise.reject(new Error("CSP blocked")),
    50,
  );
  assertEquals(blocked, false);
});

Deno.test("beforeunload: parseBeforeUnloadResult handles untrusted values", () => {
  assertEquals(parseBeforeUnloadResult({ blocked: true }), true);
  assertEquals(parseBeforeUnloadResult({ blocked: false }), false);
  assertEquals(parseBeforeUnloadResult({ blocked: "true" }), false);
  assertEquals(parseBeforeUnloadResult(null), false);
  assertEquals(parseBeforeUnloadResult(undefined), false);
  assertEquals(parseBeforeUnloadResult(true), false);
});

Deno.test("silence media: mutes, pauses, detaches src/sources, exits PiP across doc, shadow roots, and iframes", () => {
  const removedSources: string[] = [];
  let pipExited = false;

  const makeMedia = (tagName: "AUDIO" | "VIDEO", withWebkitPip = false) => {
    const attrs = new Map<string, string>([[
      "src",
      "blob:https://music.youtube.com/1",
    ]]);
    const sourceNode = {
      remove() {
        removedSources.push(tagName);
      },
    };
    const m = {
      tagName,
      muted: false,
      volume: 1,
      paused: false,
      loaded: false,
      srcObject: { active: true } as unknown,
      webkitPresentationMode: withWebkitPip ? "picture-in-picture" : "inline",
      webkitModeSet: "" as string,
      pause() {
        this.paused = true;
      },
      webkitSetPresentationMode(mode: string) {
        this.webkitModeSet = mode;
        this.webkitPresentationMode = mode;
      },
      hasAttribute(name: string) {
        return attrs.has(name);
      },
      removeAttribute(name: string) {
        attrs.delete(name);
      },
      querySelectorAll(sel: string) {
        return sel === "source" ? [sourceNode] : [];
      },
      load() {
        this.loaded = true;
      },
    };
    return { m, attrs };
  };

  const mainAudio = makeMedia("AUDIO");
  const shadowVideo = makeMedia("VIDEO", true);
  const iframeAudio = makeMedia("AUDIO");

  const fakeIframeDoc = {
    pictureInPictureElement: null,
    querySelectorAll() {
      return [iframeAudio.m];
    },
  };
  const fakeDoc = {
    pictureInPictureElement: shadowVideo.m,
    exitPictureInPicture() {
      pipExited = true;
      return Promise.resolve();
    },
    querySelectorAll() {
      return [
        mainAudio.m,
        {
          tagName: "DIV",
          shadowRoot: {
            querySelectorAll() {
              return [shadowVideo.m];
            },
          },
        },
        {
          tagName: "IFRAME",
          contentDocument: fakeIframeDoc,
        },
      ];
    },
  };

  const count = new Function(
    "document",
    `return ${SILENCE_MEDIA_ON_CLOSE_SCRIPT};`,
  )(fakeDoc);

  assertEquals(count, 3);
  assert(pipExited, "should exit standard Picture-in-Picture");
  assertEquals(shadowVideo.m.webkitModeSet, "inline");
  for (const { m, attrs } of [mainAudio, shadowVideo, iframeAudio]) {
    assertEquals(m.muted, true);
    assertEquals(m.volume, 0);
    assertEquals(m.paused, true);
    assertEquals(m.srcObject, null);
    assertEquals(attrs.has("src"), false);
    assertEquals(m.loaded, true);
  }
  assertEquals(removedSources, ["AUDIO", "VIDEO", "AUDIO"]);
});

Deno.test("native engine: close() immediately mutes and clears Now Playing when supported", async () => {
  const log: string[] = [];
  const raw = {
    setBounds: () => Promise.resolve(),
    setVisible: () => Promise.resolve(),
    setZOrder: () => Promise.resolve(),
    navigate: () => Promise.resolve(),
    back: () => Promise.resolve(),
    forward: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    focus: () => Promise.resolve(),
    blur: () => Promise.resolve(),
    setMuted: (muted: boolean) => {
      log.push(`setMuted:${muted}`);
      return Promise.resolve();
    },
    setNowPlaying: (info: unknown) => {
      log.push(`setNowPlaying:${info === null ? "null" : "set"}`);
      return Promise.resolve();
    },
    close: () => {
      log.push("close");
      return Promise.resolve();
    },
    on: () => () => {},
  } as unknown as RawWebView;

  const caps: NativeCapabilities = {
    supported: true,
    capture: false,
    evaluate: false,
    zOrder: false,
    forwardKeys: false,
    mediaControls: true,
    mediaSession: true,
  };

  const views: NativeWebViews = {
    onWindowActive: (fn) => {
      fn(true);
      return () => {};
    },
    capabilities: () => Promise.resolve(caps),
    create: () => Promise.resolve(raw),
    attach: () => ({
      detach: () => {},
      relayout: () => {},
    }),
    focusPage: () => Promise.resolve(),
    frame: () => Promise.resolve(),
    scale: () => 2,
    snapshot: () => ({
      element: {} as unknown as Node,
      ready: Promise.resolve(),
      dispose: () => {},
    }),
  };

  const engine = createNativeEngine(views, caps);
  assert(engine !== null);
  const host = {
    clientWidth: 400,
    clientHeight: 300,
    appendChild: () => {},
    removeChild: () => {},
  } as unknown as HTMLElement;
  const view = await engine.mount(host, "https://music.youtube.com");
  await view.close();

  assertEquals(log, [
    "setMuted:true",
    "setNowPlaying:null",
    "close",
  ]);
});
