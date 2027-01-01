// Regression unit tests for Wave 1B critical UI (`app/`) state-machine bug fixes.
//
// Covers all 8 verified bug groups:
// 1. app/workspace.tsx: complete `hasAnyModalOpen`, stable `KeySequenceMatcher` ref, `cyclePattern` clearing `splitTree`
// 2. app/web-tile.tsx: `wantsPage` (`!covered && !safeBrowsingWarning`), `navigate()` clearing restart timer & crash loop, `terminateUnresponsive()` setting `manualKillRef`, `sleepTab()` refusing focused tab
// 3. app/use-window-snap.ts: `startNubDrag` cleanup on blur/lostpointercapture/pointercancel/unmount + clearing `pending`, titlebar `ActiveDrag` post-release timer cancellation & blur/lostpointercapture cleanup
// 4. app/editor-tile.tsx: `formatActiveFile` updating captured tab path only, `openSeqRef` monotonic guard in `openFile`
// 5. app/vnc-tile.tsx: `VncTcpEventBuffer` buffering early RFB chunks before `remoteVncConnect` resolves
// 6. app/use-voice.ts: `useHoldKey` stabilizing `beforePress` via ref so listeners aren't torn down on render
// 7. app/tile-cluster.tsx & app/use-freeform-drag.ts: `useHtmlOverlay` for swap/gutter drags, `SplitGutters` cleanup & pointerId filtering, `useFreeformDrag` mid-drag cancellation when disabled/tiled
// 8. app/wake-word-setup.tsx, app/use-agents.ts, app/use-floating-companion.ts: unmount mic cleanup, closed-tile catch guard in `AgentStore.open`, cancellation guard across `openPosition()`

import { assert, assertEquals, assertFalse } from "@std/assert";
import { hasAnyModalOpen, type ModalOpenState } from "../app/workspace.tsx";
import { canSleepWebTab, computeWebWantsPage } from "../app/web-tile.tsx";
import {
  attachTitlebarSnapDrag,
  beginNubDragSession,
} from "../app/use-window-snap.ts";
import { applyFormattedTextToTab } from "../app/editor-tile.tsx";
import { VncTcpEventBuffer } from "../app/vnc-tile.tsx";
import { attachHoldKeyListeners } from "../app/use-voice.ts";
import {
  startSplitGutterDrag,
  tileNeedsHtmlOverlay,
} from "../app/tile-cluster.tsx";
import {
  cancelActiveFreeformDrag,
  canFreeformDrag,
  type FreeformTiles,
} from "../app/use-freeform-drag.ts";
import { WakeMicSession } from "../app/wake-word-setup.tsx";
import { AgentStore } from "../app/use-agents.ts";
import { syncFloatingCompanionWindow } from "../app/use-floating-companion.ts";
import { RfbClient } from "../lib/remote/rfb.ts";
import { TabCrashGuard } from "../lib/web/crash-guard.ts";
import { KeySequenceMatcher } from "../lib/user-keybinds.ts";
import type { PairedSplit, SnapScreen } from "../lib/workspace/window-snap.ts";
import type { SplitGutter } from "../lib/layout/split-tree.ts";
import type { PtyBackend } from "../lib/pty-client.ts";

const flush = () => new Promise((r) => setTimeout(r, 0));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Minimal fake DOM target supporting capture-phase listeners + pointer capture tracking. */
class FakePointerTarget {
  #listeners = new Map<
    string,
    Set<{ fn: EventListener; capture: boolean }>
  >();
  captured = new Set<number>();
  released: number[] = [];

  addEventListener(
    type: string,
    fn: EventListener,
    options?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof options === "boolean"
      ? options
      : Boolean(options?.capture);
    let set = this.#listeners.get(type);
    if (!set) this.#listeners.set(type, set = new Set());
    set.add({ fn, capture });
  }

  removeEventListener(
    type: string,
    fn: EventListener,
    options?: boolean | EventListenerOptions,
  ) {
    const capture = typeof options === "boolean"
      ? options
      : Boolean(options?.capture);
    const set = this.#listeners.get(type);
    if (!set) return;
    for (const entry of set) {
      if (entry.fn === fn && entry.capture === capture) {
        set.delete(entry);
        break;
      }
    }
  }

  dispatch(type: string, ev: Record<string, unknown> = {}) {
    const event = {
      type,
      preventDefault() {},
      stopPropagation() {},
      ...ev,
    } as unknown as Event;
    for (const entry of [...(this.#listeners.get(type) ?? [])]) {
      entry.fn(event);
    }
  }

  listenerCount(type?: string): number {
    if (type !== undefined) return this.#listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const set of this.#listeners.values()) total += set.size;
    return total;
  }

  setPointerCapture(pointerId: number) {
    this.captured.add(pointerId);
  }

  releasePointerCapture(pointerId: number) {
    this.captured.delete(pointerId);
    this.released.push(pointerId);
  }
}

// ---- 1. app/workspace.tsx ---------------------------------------------------------------------

const ALL_MODALS_CLOSED: ModalOpenState = {
  sshDialog: false,
  sshBrowseFor: false,
  ollamaOpen: false,
  forwardsFor: false,
  windowCloseAsking: false,
  webDialog: false,
  installerDialog: false,
  savingLayout: false,
  groupDialog: false,
  helpOpen: false,
  firstRunOpen: false,
  companionStudioOpen: false,
  remoteTakeoverOpen: false,
  sessionSwitcherOpen: false,
  settingsOpen: false,
  paletteOpen: false,
  globalSearchOpen: false,
  rmdOpen: false,
  taskManagerOpen: false,
  arenaOpen: false,
  backupOpen: false,
  remoteDialogOpen: false,
  annotatorOpen: false,
  dictatePromptOpen: false,
  envModalOpen: false,
  inboxOpen: false,
  workflowsOpen: false,
  voiceModeOpen: false,
  issueLauncherOpen: false,
  remoteModalOpen: false,
  agentLaunchDialog: false,
};

Deno.test("Wave 1B #1: hasAnyModalOpen covers every workspace modal/drawer flag", () => {
  assertFalse(hasAnyModalOpen(ALL_MODALS_CLOSED));
  for (
    const key of Object.keys(ALL_MODALS_CLOSED) as (keyof ModalOpenState)[]
  ) {
    assert(
      hasAnyModalOpen({ ...ALL_MODALS_CLOSED, [key]: true }),
      `expected hasAnyModalOpen to return true when ${key} is true`,
    );
  }
});

Deno.test("Wave 1B #1: workspace stabilizes KeySequenceMatcher in ref, clears splitTree on cyclePattern, and keeps Escape for Settings", () => {
  const src = Deno.readTextFileSync(
    new URL("../app/workspace.tsx", import.meta.url),
  );
  // KeySequenceMatcher must be held in a ref populated in its own [platform] effect, not rebuilt
  // inside the keydown effect whenever modalOpen/settingsOpen change.
  assert(
    src.includes(
      "const seqMatcherRef = useRef<KeySequenceMatcher | null>(null);",
    ),
  );
  assert(!src.includes("const seqMatcher = {"));

  // cyclePattern command clears splitTree before dispatching cyclePattern.
  assert(
    /case "cyclePattern":\s+setSplitTree\(null\);\s+return run\(\{ type: "cyclePattern" \}\);/
      .test(src),
  );

  // Escape handler for settingsOpen still executes before modalOpen blocks shortcuts.
  const escIdx = src.indexOf('if (e.key === "Escape" && settingsOpen)');
  const matcherIdx = src.indexOf("const matcher = seqMatcherRef.current;");
  assert(escIdx > 0 && matcherIdx > escIdx);

  // Preserved KeySequenceMatcher completes a multi-step leader chord cleanly.
  const matcher = new KeySequenceMatcher(
    [{ id: "b1", sequence: "Ctrl+A > n", action: "new_terminal" }],
    "mac",
  );
  const first = matcher.feed({
    key: "a",
    code: "KeyA",
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  } as KeyboardEvent);
  assertEquals(first.kind, "pending");
  const second = matcher.feed({
    key: "n",
    code: "KeyN",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  } as KeyboardEvent);
  assertEquals(second.kind, "match");
});

// ---- 2. app/web-tile.tsx ----------------------------------------------------------------------

Deno.test("Wave 1B #2: computeWebWantsPage blocks focus when covered or Safe Browsing interstitial is active", () => {
  const base = {
    native: true,
    focused: true,
    shown: true,
    readerOpen: false,
    httpsWarning: false,
    safeBrowsingWarning: false,
    certError: false,
    crashed: false,
    restarting: false,
    sleeping: false,
    covered: false,
    cycling: false,
  };
  assert(computeWebWantsPage(base));
  assertFalse(computeWebWantsPage({ ...base, covered: true }));
  assertFalse(computeWebWantsPage({ ...base, safeBrowsingWarning: true }));
  assertFalse(computeWebWantsPage({ ...base, httpsWarning: true }));
  assertFalse(computeWebWantsPage({ ...base, readerOpen: true }));
  assertFalse(computeWebWantsPage({ ...base, cycling: true }));
  assertFalse(computeWebWantsPage({ ...base, native: false }));
});

Deno.test("Wave 1B #2: canSleepWebTab refuses to sleep an actively focused tab", () => {
  const bg = {
    isWeb: true,
    local: false,
    url: "https://example.com",
    focused: false,
    alreadySleeping: false,
  };
  assert(canSleepWebTab(bg));
  assertFalse(canSleepWebTab({ ...bg, focused: true }));
  assertFalse(canSleepWebTab({ ...bg, alreadySleeping: true }));
  assertFalse(canSleepWebTab({ ...bg, local: true }));
  assertFalse(canSleepWebTab({ ...bg, url: "" }));
  assertFalse(canSleepWebTab({ ...bg, isWeb: false }));
});

Deno.test("Wave 1B #2: navigate clears restartTimerRef/restarting/crashLoop and terminateUnresponsive sets manualKillRef", () => {
  const src = Deno.readTextFileSync(
    new URL("../app/web-tile.tsx", import.meta.url),
  );
  // navigate() must cancel pending restartTimerRef and clear restarting + crashLoop
  const navStart = src.indexOf("const navigate = useCallback(");
  const navSlice = src.slice(navStart, navStart + 600);
  assert(navSlice.includes("clearTimeout(restartTimerRef.current)"));
  assert(navSlice.includes("restartTimerRef.current = null"));
  assert(navSlice.includes("setRestarting(null)"));
  assert(navSlice.includes("setCrashLoop(null)"));

  // terminateUnresponsive() must mark manualKillRef.current = true before terminate()
  const termStart = src.indexOf("terminateUnresponsive: () => {");
  const termSlice = src.slice(termStart, termStart + 450);
  assert(termSlice.includes("manualKillRef.current = true;"));
  assert(termSlice.includes("manualKillRef.current = false;"));

  // Confirm TabCrashGuard never trips crash loop when manualKill is true.
  const guard = new TabCrashGuard();
  for (let i = 0; i < 6; i++) {
    const decision = guard.recordTermination(
      { reason: "killed" },
      "https://example.com",
      1_000 + i * 100,
      { manualKill: true },
    );
    assertEquals(decision.action, "halt-manual");
  }
});

// ---- 3. app/use-window-snap.ts ----------------------------------------------------------------

const SAMPLE_SCREEN: SnapScreen = {
  id: 1,
  isPrimary: true,
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
};

const SAMPLE_SPLIT: PairedSplit = {
  partnerId: "w2",
  mySide: "left",
  workArea: SAMPLE_SCREEN.workArea,
  splitX: 720,
  gap: 0,
  ratio: 0.5,
  leftBounds: { x: 0, y: 25, width: 720, height: 875 },
  rightBounds: { x: 720, y: 25, width: 720, height: 875 },
};

Deno.test("Wave 1B #3: beginNubDragSession cleans up on blur/lostpointercapture/pointercancel/unmount and drops pending resizePair", async () => {
  // Case A: blur while resizePair is in flight with a queued pending rect -> no post-end resizePair!
  const win = new FakePointerTarget();
  const nub = new FakePointerTarget();
  const firstResize = deferred<boolean>();
  let resizeCalls = 0;
  let notifyCalls = 0;
  let dragging = false;
  let ratio: number | null = null;

  beginNubDragSession({
    pointerId: 7,
    startScreenX: 720,
    scale: 1,
    startSplit: SAMPLE_SPLIT,
    target: nub,
    winTarget: win,
    getSelfId: () => Promise.resolve("w1"),
    sess: {
      resizePair: () => {
        resizeCalls++;
        return resizeCalls === 1 ? firstResize.promise : Promise.resolve(true);
      },
      notifyMoved: () => {
        notifyCalls++;
        return Promise.resolve();
      },
    },
    setNubDragging: (on) => {
      dragging = on;
    },
    setDragRatio: (r) => {
      ratio = r;
    },
    scheduleRefreshPair: () => {},
  });

  await flush();
  assert(dragging);
  assertEquals(ratio, 0.5);

  // Move 1 starts in-flight resizePair #1; Move 2 queues `pending` while #1 is in flight.
  win.dispatch("pointermove", { pointerId: 7, screenX: 760 });
  win.dispatch("pointermove", { pointerId: 7, screenX: 800 });
  assertEquals(resizeCalls, 1);

  // Window blurs mid-drag -> must clean up listeners, unlock nubDragging, and clear pending!
  win.dispatch("blur");
  assertFalse(dragging);
  assertEquals(ratio, null);
  assertEquals(win.listenerCount(), 0);
  assertEquals(nub.listenerCount(), 0);
  assertEquals(notifyCalls, 1);

  // Now resolve the in-flight resize #1: flush() must NOT fire a 2nd resizePair!
  firstResize.resolve(true);
  await flush();
  assertEquals(resizeCalls, 1);

  // Case B: lostpointercapture ignores wrong pointerId, cleans up on matching pointerId.
  const winB = new FakePointerTarget();
  const nubB = new FakePointerTarget();
  let draggingB = false;
  beginNubDragSession({
    pointerId: 11,
    startScreenX: 720,
    scale: 1,
    startSplit: SAMPLE_SPLIT,
    target: nubB,
    winTarget: winB,
    getSelfId: () => Promise.resolve("w1"),
    sess: {
      resizePair: () => Promise.resolve(true),
      notifyMoved: () => Promise.resolve(),
    },
    setNubDragging: (on) => {
      draggingB = on;
    },
    setDragRatio: () => {},
    scheduleRefreshPair: () => {},
  });
  nubB.dispatch("lostpointercapture", { pointerId: 99 });
  assert(draggingB);
  nubB.dispatch("lostpointercapture", { pointerId: 11 });
  assertFalse(draggingB);
  assertEquals(winB.listenerCount(), 0);
  assertEquals(nubB.listenerCount(), 0);

  // Case C: pointercancel cleans up cleanly.
  const winC = new FakePointerTarget();
  let draggingC = false;
  beginNubDragSession({
    pointerId: 3,
    startScreenX: 720,
    scale: 1,
    startSplit: SAMPLE_SPLIT,
    target: null,
    winTarget: winC,
    getSelfId: () => Promise.resolve("w1"),
    sess: {
      resizePair: () => Promise.resolve(true),
      notifyMoved: () => Promise.resolve(),
    },
    setNubDragging: (on) => {
      draggingC = on;
    },
    setDragRatio: () => {},
    scheduleRefreshPair: () => {},
  });
  winC.dispatch("pointercancel", { pointerId: 3 });
  assertFalse(draggingC);
  assertEquals(winC.listenerCount(), 0);

  // Case D: unmount cleanup while getSelfId() is still pending prevents late resizePair.
  const winD = new FakePointerTarget();
  const selfIdDef = deferred<string>();
  let draggingD = false;
  let lateResizes = 0;
  const disposeD = beginNubDragSession({
    pointerId: 5,
    startScreenX: 720,
    scale: 1,
    startSplit: SAMPLE_SPLIT,
    target: null,
    winTarget: winD,
    getSelfId: () => selfIdDef.promise,
    sess: {
      resizePair: () => {
        lateResizes++;
        return Promise.resolve(true);
      },
      notifyMoved: () => Promise.resolve(),
    },
    setNubDragging: (on) => {
      draggingD = on;
    },
    setDragRatio: () => {},
    scheduleRefreshPair: () => {},
  });
  winD.dispatch("pointermove", { pointerId: 5, screenX: 780 });
  disposeD();
  assertFalse(draggingD);
  assertEquals(winD.listenerCount(), 0);
  selfIdDef.resolve("w1");
  await flush();
  assertEquals(lateResizes, 0);
});

Deno.test("Wave 1B #3: attachTitlebarSnapDrag cancels post-release timers on unmount & new drag and cleans up on blur/lostpointercapture", async () => {
  const win = new FakePointerTarget();
  const bar = new FakePointerTarget();
  let zone: string | null = null;
  let applyCount = 0;
  let notifyCount = 0;

  const dispose = attachTitlebarSnapDrag({
    elements: [bar],
    winTarget: win,
    getScale: () => 1,
    getScreens: () => Promise.resolve([SAMPLE_SCREEN]),
    getWindowState: () =>
      Promise.resolve({ bounds: { x: 100, y: 100, width: 800, height: 600 } }),
    getPointer: () => Promise.resolve({ x: 200, y: 120 }),
    setDragZone: (z) => {
      zone = z;
    },
    applySnapBounds: () => {
      applyCount++;
      return Promise.resolve();
    },
    notifyMoved: () => {
      notifyCount++;
      return Promise.resolve();
    },
    scheduleRefreshPair: () => {},
  });

  // Start drag -> move to left edge -> blur must clear zone & active drag.
  bar.dispatch("pointerdown", {
    button: 0,
    pointerId: 1,
    screenX: 200,
    screenY: 120,
    clientX: 100,
    clientY: 20,
  });
  await flush();
  bar.dispatch("pointermove", { pointerId: 1, screenX: 2, screenY: 400 });
  assertEquals(zone, "left");
  win.dispatch("blur");
  assertEquals(zone, null);

  // Start drag -> move to left edge -> lostpointercapture must cancel without snapping.
  bar.dispatch("pointerdown", {
    button: 0,
    pointerId: 2,
    screenX: 200,
    screenY: 120,
    clientX: 100,
    clientY: 20,
  });
  await flush();
  bar.dispatch("pointermove", { pointerId: 2, screenX: 2, screenY: 400 });
  assertEquals(zone, "left");
  bar.dispatch("lostpointercapture", { pointerId: 2 });
  assertEquals(zone, null);

  // Start drag -> move to left edge -> pointerup queues 36ms timer -> new pointerdown cancels it!
  bar.dispatch("pointerdown", {
    button: 0,
    pointerId: 3,
    screenX: 200,
    screenY: 120,
    clientX: 100,
    clientY: 20,
  });
  await flush();
  bar.dispatch("pointermove", { pointerId: 3, screenX: 2, screenY: 400 });
  bar.dispatch("pointerup", { pointerId: 3 });

  // Immediately start a new drag (without moving) -> must cancel the pending 36ms snap timer!
  bar.dispatch("pointerdown", {
    button: 0,
    pointerId: 4,
    screenX: 300,
    screenY: 120,
    clientX: 100,
    clientY: 20,
  });
  await new Promise((r) => setTimeout(r, 60));
  assertEquals(applyCount, 0);

  // Release normal drag (queues 70ms notify timer), then unmount before it fires!
  await flush();
  bar.dispatch("pointermove", { pointerId: 4, screenX: 350, screenY: 200 });
  bar.dispatch("pointerup", { pointerId: 4 });
  dispose();
  assertEquals(win.listenerCount(), 0);
  assertEquals(bar.listenerCount(), 0);
  await new Promise((r) => setTimeout(r, 100));
  assertEquals(applyCount, 0);
  assertEquals(notifyCount, 0);
});

// ---- 4. app/editor-tile.tsx -------------------------------------------------------------------

Deno.test("Wave 1B #4: applyFormattedTextToTab updates only the captured tab path, and openFile guards races with openSeqRef", () => {
  const tabs = [
    { path: "/proj/a.ts", text: "const x=1", dirty: false },
    { path: "/proj/b.ts", text: "const y = 2;", dirty: false },
  ];
  // Formatting was started on /proj/a.ts while user switched active tab to /proj/b.ts.
  const next = applyFormattedTextToTab(tabs, "/proj/a.ts", "const x = 1;\n");
  assertEquals(next[0], {
    path: "/proj/a.ts",
    text: "const x = 1;\n",
    dirty: true,
  });
  assertEquals(next[1], tabs[1]);

  // Verify editor-tile.tsx wires openSeqRef and applies format result by captured targetPath.
  const src = Deno.readTextFileSync(
    new URL("../app/editor-tile.tsx", import.meta.url),
  );
  assert(src.includes("const openSeqRef = useRef(0);"));
  assert(src.includes("const seq = ++openSeqRef.current;"));
  assert(src.includes("if (seq !== openSeqRef.current) return;"));
  assert(src.includes("if (seq === openSeqRef.current) setLoading(false);"));
  assert(
    src.includes("applyFormattedTextToTab(prev, targetPath, res.formatted)"),
  );
});

// ---- 5. app/vnc-tile.tsx ----------------------------------------------------------------------

Deno.test("Wave 1B #5: VncTcpEventBuffer buffers early RFB ServerVersion before bind and completes handshake", () => {
  const sent: Uint8Array[] = [];
  const rfb = new RfbClient({
    shared: true,
    callbacks: {
      send: (bytes) => sent.push(bytes.slice()),
      onPasswordRequired: () => {},
      onReady: () => {},
      onResize: () => {},
      onRawRect: () => {},
      onCopyRect: () => {},
      onError: () => {},
    },
  });

  const errors: string[] = [];
  const buf = new VncTcpEventBuffer((ev) => {
    if (ev.kind === "data" && ev.dataBase64) {
      const bin = atob(ev.dataBase64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      rfb.feed(out);
    } else if (ev.kind === "error") {
      errors.push(ev.message ?? "err");
    }
  });

  // Server sends "RFB 003.008\n" BEFORE remoteVncConnect resolves tcpSessionId!
  const bannerB64 = btoa("RFB 003.008\n");
  buf.push({ sessionId: "other-vnc", kind: "error", message: "wrong session" });
  buf.push({ sessionId: "vnc-1", kind: "data", dataBase64: bannerB64 });
  assertEquals(sent.length, 0);

  // Now remoteVncConnect resolves with "vnc-1": queued banner flushes, wrong session is dropped.
  buf.bind("vnc-1");
  assertEquals(errors, []);
  assertEquals(sent.length, 1);
  assertEquals(new TextDecoder().decode(sent[0]), "RFB 003.008\n");

  // After dispose(), further events are ignored.
  buf.dispose();
  buf.push({ sessionId: "vnc-1", kind: "error", message: "late" });
  assertEquals(errors, []);
});

// ---- 6. app/use-voice.ts ----------------------------------------------------------------------

Deno.test("Wave 1B #6: attachHoldKeyListeners reads beforePress lazily without detaching or cancelling held key", () => {
  const target = new FakePointerTarget();
  let pressed = 0;
  let released = 0;
  let cancelled = 0;
  let prompted = 0;
  let beforePress: (() => boolean) | undefined = () => {
    prompted++;
    return false;
  };

  const cleanup = attachHoldKeyListeners({
    controller: {
      press: () => {
        pressed++;
        return Promise.resolve();
      },
      release: () => {
        released++;
        return Promise.resolve();
      },
      cancel: () => {
        cancelled++;
        return Promise.resolve();
      },
    },
    key: "Mod+Shift+Space",
    platform: "mac",
    dictate: true,
    getBeforePress: () => beforePress,
    target,
  });

  // First press intercepted by beforePress() -> prompts user, does not start recording.
  target.dispatch("keydown", {
    code: "Space",
    key: " ",
    altKey: false,
    shiftKey: true,
    metaKey: true,
    ctrlKey: false,
    repeat: false,
  });
  assertEquals(prompted, 1);
  assertEquals(pressed, 0);

  // Updating beforePress (simulating re-render / confirming dictation) keeps the SAME listeners!
  beforePress = undefined;
  assertEquals(target.listenerCount("keydown"), 1);
  assertEquals(cancelled, 0);

  // Press now succeeds, and even changing beforePress mid-hold does NOT cancel the held key.
  target.dispatch("keydown", {
    code: "Space",
    key: " ",
    altKey: false,
    shiftKey: true,
    metaKey: true,
    ctrlKey: false,
    repeat: false,
  });
  assertEquals(pressed, 1);
  beforePress = () => false;
  assertEquals(cancelled, 0);

  target.dispatch("keyup", { code: "Space", key: " " });
  assertEquals(released, 1);

  cleanup();
  assertEquals(target.listenerCount(), 0);

  // Verify useHoldKey does NOT include beforePress in useEffect deps.
  const src = Deno.readTextFileSync(
    new URL("../app/use-voice.ts", import.meta.url),
  );
  assert(src.includes("const beforePressRef = useRef(beforePress);"));
  assert(src.includes("}, [controller, key, platform, active, dictate]);"));
});

// ---- 7. app/tile-cluster.tsx & app/use-freeform-drag.ts ---------------------------------------

Deno.test("Wave 1B #7: tileNeedsHtmlOverlay includes swap drag, and SplitGutters filters pointerId + cleans up on blur/unmount", () => {
  assert(
    tileNeedsHtmlOverlay({
      nativeWeb: true,
      sliding: false,
      freeformDragging: false,
      swapDragging: true,
      phase: "shown",
    }),
  );
  assertFalse(
    tileNeedsHtmlOverlay({
      nativeWeb: true,
      sliding: false,
      freeformDragging: false,
      swapDragging: false,
      phase: "shown",
    }),
  );
  assertFalse(
    tileNeedsHtmlOverlay({
      nativeWeb: false,
      sliding: true,
      freeformDragging: true,
      swapDragging: true,
      phase: "entering",
    }),
  );
  // Occluded or background-pending tiles behind a foreground view must never trigger a global
  // HTML overlay (prevents snapshot flash / video dimming when opening a link in a new tab).
  assertFalse(
    tileNeedsHtmlOverlay({
      nativeWeb: true,
      sliding: true,
      freeformDragging: false,
      swapDragging: false,
      phase: "entering",
      occluded: true,
    }),
  );
  assertFalse(
    tileNeedsHtmlOverlay({
      nativeWeb: true,
      sliding: true,
      freeformDragging: false,
      swapDragging: false,
      phase: "entering",
      backgroundPending: true,
    }),
  );
  assertFalse(
    tileNeedsHtmlOverlay({
      nativeWeb: true,
      sliding: false,
      freeformDragging: false,
      swapDragging: false,
      phase: "leaving",
      occluded: true,
    }),
  );

  // SplitGutters pointerId filtering + blur + unmount cleanup
  const gutter: SplitGutter = {
    id: "g1",
    axis: "horizontal",
    x: 500,
    y: 0,
    w: 8,
    h: 600,
    ratio: 0.5,
    containerStart: 0,
    containerSpan: 1000,
    minRatio: 0.15,
    maxRatio: 0.85,
  };
  const win = new FakePointerTarget();
  const el = new FakePointerTarget();
  const resizes: number[] = [];
  let ended = 0;

  const stop = startSplitGutterDrag({
    gutter,
    pointerId: 42,
    origin: { left: 0, top: 0 },
    element: el,
    winTarget: win,
    onResize: (_id, ratio) => resizes.push(ratio),
    onEnd: () => ended++,
  });

  // Wrong pointerId is ignored for move, up, cancel, lostpointercapture.
  win.dispatch("pointermove", { pointerId: 99, clientX: 600, clientY: 100 });
  win.dispatch("pointerup", { pointerId: 99 });
  el.dispatch("lostpointercapture", { pointerId: 99 });
  assertEquals(resizes.length, 0);
  assertEquals(ended, 0);

  // Matching pointerId resizes.
  win.dispatch("pointermove", { pointerId: 42, clientX: 600, clientY: 100 });
  assertEquals(resizes.length, 1);

  // Blur ends drag and removes all listeners.
  win.dispatch("blur");
  assertEquals(ended, 1);
  assertEquals(win.listenerCount(), 0);
  assertEquals(el.listenerCount(), 0);
  // Extra unmount stop() is idempotent.
  stop();
  assertEquals(ended, 1);

  // Explicit unmount stop() during an active drag cleans up everything.
  const win2 = new FakePointerTarget();
  const el2 = new FakePointerTarget();
  let ended2 = 0;
  const stop2 = startSplitGutterDrag({
    gutter,
    pointerId: 7,
    origin: { left: 0, top: 0 },
    element: el2,
    winTarget: win2,
    onResize: () => {},
    onEnd: () => ended2++,
  });
  stop2();
  assertEquals(ended2, 1);
  assertEquals(win2.listenerCount(), 0);
  assertEquals(el2.listenerCount(), 0);

  // Verify SplitGutters registers useHtmlOverlay while dragging.
  const src = Deno.readTextFileSync(
    new URL("../app/tile-cluster.tsx", import.meta.url),
  );
  assert(src.includes("useHtmlOverlay(props.nativeWeb && activeId !== null);"));
});

Deno.test("Wave 1B #7: useFreeformDrag cancels active drag and cross-window hover when disabled or leaving freeform", () => {
  const ff: FreeformTiles = {
    bounds: { x: 0, y: 0, w: 1200, h: 800 },
    min: { w: 200, h: 120 },
    z: new Map(),
    occluded: new Set(),
    onRect: () => {},
  };
  assert(canFreeformDrag(true, ff));
  assertFalse(canFreeformDrag(false, ff));
  assertFalse(canFreeformDrag(true, undefined));

  let crossCancelled = 0;
  let stopped = 0;
  let liveCleared = 0;

  // Still allowed -> must NOT cancel.
  assertFalse(
    cancelActiveFreeformDrag({
      enabled: true,
      ff,
      stop: () => stopped++,
      cross: { cancel: () => crossCancelled++ },
      clearLive: () => liveCleared++,
    }),
  );
  assertEquals([crossCancelled, stopped, liveCleared], [0, 0, 0]);

  // Disabled mid-drag -> must cancel cross, stop listeners, and clear live rect.
  assert(
    cancelActiveFreeformDrag({
      enabled: false,
      ff,
      stop: () => stopped++,
      cross: { cancel: () => crossCancelled++ },
      clearLive: () => liveCleared++,
    }),
  );
  assertEquals([crossCancelled, stopped, liveCleared], [1, 1, 1]);

  // Freeform turned off mid-drag (ff === undefined) -> must also cancel!
  assert(
    cancelActiveFreeformDrag({
      enabled: true,
      ff: undefined,
      stop: () => stopped++,
      cross: { cancel: () => crossCancelled++ },
      clearLive: () => liveCleared++,
    }),
  );
  assertEquals([crossCancelled, stopped, liveCleared], [2, 2, 2]);
});

// ---- 8. app/wake-word-setup.tsx, app/use-agents.ts, app/use-floating-companion.ts ------------

Deno.test("Wave 1B #8: WakeMicSession calls sttStop on unmount while recording or mid-start", async () => {
  // Case A: unmount while recording is active
  let stopCalls = 0;
  const sessionA = new WakeMicSession({
    sttStart: () => Promise.resolve(),
    sttStop: () => {
      stopCalls++;
      return Promise.resolve("");
    },
  });
  assert(await sessionA.start());
  assert(sessionA.active);
  sessionA.dispose();
  assertFalse(sessionA.active);
  assertEquals(stopCalls, 1);

  // Case B: unmount while sttStart("local") is still pending
  const startDef = deferred<void>();
  let stopCallsB = 0;
  const sessionB = new WakeMicSession({
    sttStart: () => startDef.promise,
    sttStop: () => {
      stopCallsB++;
      return Promise.resolve("");
    },
  });
  const startPromise = sessionB.start();
  sessionB.dispose();
  assertEquals(stopCallsB, 0);
  startDef.resolve();
  assertFalse(await startPromise);
  assertEquals(stopCallsB, 1);

  // Case C: unmount while idle does NOT call sttStop
  let stopCallsC = 0;
  const sessionC = new WakeMicSession({
    sttStart: () => Promise.resolve(),
    sttStop: () => {
      stopCallsC++;
      return Promise.resolve("");
    },
  });
  sessionC.dispose();
  assertEquals(stopCallsC, 0);
});

Deno.test("Wave 1B #8: AgentStore.open catch does not resurrect a ghost tile closed mid-open", async () => {
  const startDef = deferred<never>();
  const backend = {
    agentStart: () => startDef.promise,
    agentStop: () => Promise.resolve(),
    agentFiles: () => Promise.resolve({ files: [], truncated: false }),
    onAgent: () => () => {},
  } as unknown as PtyBackend;

  const store = new AgentStore(backend, {
    meta: () => {},
    named: () => {},
    turnEnded: () => {},
    output: () => {},
  });

  const openPromise = store.open("t1", {
    title: "Claude",
    chat: { agent: "claude", cwd: "/tmp" },
  });
  assert(store.get("t1") !== undefined);

  // Close tile while agentStart is still pending.
  store.close("t1");
  assertEquals(store.get("t1"), undefined);
  assertEquals(store.summaries().length, 0);

  // Now agentStart rejects: catch must NOT resurrect a ghost "needs" entry!
  startDef.reject(new Error("spawn failed"));
  await openPromise;
  assertEquals(store.get("t1"), undefined);
  assertEquals(store.summaries().length, 0);
});

Deno.test("Wave 1B #8: syncFloatingCompanionWindow cancels stale openPosition() so toggling Floating off cannot re-open window", async () => {
  const calls: { open: boolean; allSpaces?: boolean; position?: unknown }[] =
    [];
  const posDef = deferred<{ x: number; y: number } | null>();
  const backend = {
    companionWindow: (req: {
      open: boolean;
      allSpaces?: boolean;
      position?: { x: number; y: number };
    }) => {
      calls.push(req);
      return Promise.resolve({ open: req.open, ready: req.open });
    },
  };

  // 1. User toggles Floating ON -> resolvePosition (getScreens) is pending.
  const cancelOpen = syncFloatingCompanionWindow({
    backend,
    wants: true,
    allSpaces: false,
    resolvePosition: () => posDef.promise,
  });

  // 2. User immediately toggles Floating OFF before getScreens() resolves.
  cancelOpen();
  const cancelClose = syncFloatingCompanionWindow({
    backend,
    wants: false,
    allSpaces: false,
  });
  await flush();
  assertEquals(calls, [{ open: false, allSpaces: false }]);

  // 3. Stale getScreens() finally resolves -> MUST NOT re-open the floating window!
  posDef.resolve({ x: 1000, y: 600 });
  await flush();
  assertEquals(calls, [{ open: false, allSpaces: false }]);
  cancelClose();
});
