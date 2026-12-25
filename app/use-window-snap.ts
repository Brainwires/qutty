// Desktop window edge-snapping, half/quarter screen tiling, keyboard shortcuts, and paired
// side-by-side split resizing ("nub") between adjacent Qutty windows.
//
// Pure geometry lives in lib/workspace/window-snap.ts; desktop multi-window frame RPCs live in
// desktop/session.ts (`windowFrames`, `resizeWindowPair`, `notifyWindowMoved`).

import { useCallback, useEffect, useRef, useState } from "denext";
import {
  currentWindowId,
  getPointer,
  getScreens,
  getWindowState,
  onDisplayChanged,
  onWindowFocus,
  onWindowStateChange,
  setWindowBounds,
  windowCapabilities,
} from "denext/desktop/window";
import type { KeyPlatform } from "../lib/workspace/keys.ts";
import type { WindowSnapSession } from "../lib/session-client.ts";
import {
  boundsNearEqual,
  computeEqualSplitBounds,
  computePairedResizeBounds,
  computeSnapBounds,
  detectPairedWindow,
  detectSnapZone,
  findScreenForBounds,
  findScreenForPoint,
  type PairedSplit,
  type SnapPoint,
  type SnapRect,
  type SnapScreen,
  type SnapZone,
  type WindowSnapAction,
  windowSnapCommandForKey,
} from "../lib/workspace/window-snap.ts";

/** Interactive controls inside a draggable bar that never start a window drag. */
const NO_DRAG_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="menuitem"], [role="tab"], [contenteditable="true"], [data-no-drag], .chip';

export interface UseWindowSnapOptions {
  /** Desktop runtime active (no-op in web/demo builds). */
  readonly desktop: boolean;
  /** Platform key scheme (used for `⌃⌥C` on macOS). */
  readonly platform: KeyPlatform;
  /** Suppress window-snap hotkeys while a modal dialog owns keyboard focus. */
  readonly modalOpen: boolean;
  /** Session RPCs for multi-window frame listing and lockstep paired resizing. */
  readonly session?: WindowSnapSession;
  /** Currently mounted draggable titlebar / strip elements to watch for edge-snap drags. */
  readonly dragElements: readonly (HTMLElement | null)[];
}

export interface WindowSnapController {
  /** Active snap zone preview while dragging a window near a display edge (`null` otherwise). */
  readonly dragZone: SnapZone | null;
  /** Adjacent Qutty window paired beside this one (`null` when unpaired). */
  readonly paired: PairedSplit | null;
  /** Live left-window split ratio (`0..1`) while dragging the center split nub (`null` at rest). */
  readonly dragRatio: number | null;
  /** Whether a pre-snap window frame is saved for "Restore Previous Size". */
  readonly canRestore: boolean;
  /** Snap this window to a zone or restore its pre-snap frame. */
  snap(action: WindowSnapAction): Promise<void>;
  /** Begin dragging the paired center split divider ("nub"). */
  startNubDrag(ev: PointerEvent): void;
  /** Double-clicking the split nub resets both paired windows to an exact 50/50 split. */
  equalizeSplit(): Promise<void>;
}

/** Legacy HiDPI scale factor (matches Denext's `makeWindowDraggable` before `dipGeometry`). */
function legacyScale(): number {
  const ua = globalThis.navigator?.userAgent ?? "";
  const isWin = /^win/i.test(globalThis.navigator?.platform ?? "") ||
    /\bWindows\b/.test(ua);
  const dpr = typeof globalThis.devicePixelRatio === "number" &&
      globalThis.devicePixelRatio > 0
    ? globalThis.devicePixelRatio
    : 1;
  return isWin ? dpr : 1;
}

/** Drive OS window edge-snapping, keyboard tiling, and the paired side-by-side split nub. */
export function useWindowSnap(
  opts: UseWindowSnapOptions,
): WindowSnapController {
  const { desktop, platform, modalOpen, session } = opts;
  const [dragZone, setDragZone] = useState<SnapZone | null>(null);
  const [paired, setPaired] = useState<PairedSplit | null>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [canRestore, setCanRestore] = useState(false);

  const restoreBoundsRef = useRef<SnapRect | null>(null);
  const pairedRef = useRef<PairedSplit | null>(null);
  pairedRef.current = paired;
  const sessionRef = useRef<WindowSnapSession | undefined>(session);
  sessionRef.current = session;
  const scaleRef = useRef<number>(legacyScale());
  const nubDraggingRef = useRef(false);
  const nubCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    nubCleanupRef.current?.();
  }, []);

  // Calibrate screen-coordinate scale once (Denext 4.32+ reports `dipGeometry: true` => scale 1).
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    void windowCapabilities().then((caps) => {
      if (live && caps.dipGeometry) scaleRef.current = 1;
    }, () => {});
    return () => {
      live = false;
    };
  }, [desktop]);

  // Refresh paired-window detection from current window frame + sibling Qutty windows.
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const refreshPairNow = useCallback(async () => {
    const sess = sessionRef.current;
    if (!desktop || !sess || nubDraggingRef.current) return;
    try {
      const [myId, state, screens, frames] = await Promise.all([
        currentWindowId(),
        getWindowState(),
        getScreens(),
        sess.frames(),
      ]);
      if (
        !state || state.fullscreen || state.minimized || !state.bounds ||
        screens.length === 0
      ) {
        setPaired(null);
        return;
      }
      const screen: SnapScreen | null = state.screen ??
        findScreenForBounds(screens, state.bounds);
      if (!screen) {
        setPaired(null);
        return;
      }
      const next = detectPairedWindow(myId, state.bounds, frames, screen);
      setPaired((prev) => {
        if (prev === null && next === null) return prev;
        if (
          prev && next &&
          prev.partnerId === next.partnerId &&
          prev.mySide === next.mySide &&
          prev.splitX === next.splitX &&
          prev.gap === next.gap &&
          boundsNearEqual(prev.leftBounds, next.leftBounds, 1) &&
          boundsNearEqual(prev.rightBounds, next.rightBounds, 1)
        ) {
          return prev;
        }
        return next;
      });
    } catch {
      // Runtime without screens/window-state API: stay cleanly unpaired.
    }
  }, [desktop]);

  const scheduleRefreshPair = useCallback((delayMs = 80) => {
    if (refreshTimerRef.current !== undefined) {
      clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = undefined;
      void refreshPairNow();
    }, delayMs);
  }, [refreshPairNow]);

  useEffect(() => {
    if (!desktop || !session) {
      setPaired(null);
      return;
    }
    scheduleRefreshPair(120);
    const offState = onWindowStateChange(() => scheduleRefreshPair(90));
    const offFocus = onWindowFocus(() => scheduleRefreshPair(60));
    const offDisplay = onDisplayChanged(() => scheduleRefreshPair(120));
    const offFrames = session.onFramesChanged(() => scheduleRefreshPair(60));
    const onResize = () => scheduleRefreshPair(100);
    globalThis.addEventListener("resize", onResize);
    return () => {
      offState();
      offFocus();
      offDisplay();
      offFrames();
      globalThis.removeEventListener("resize", onResize);
      if (refreshTimerRef.current !== undefined) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = undefined;
      }
    };
  }, [desktop, session, scheduleRefreshPair]);

  /** Apply a target snap rect (with race guard against in-flight titlebar drags). */
  const applySnapBounds = useCallback(
    async (
      target: SnapRect,
      saveOrigin?: SnapRect | null,
      clearRestore = false,
    ) => {
      if (clearRestore) {
        restoreBoundsRef.current = null;
        setCanRestore(false);
      } else if (saveOrigin && !restoreBoundsRef.current) {
        restoreBoundsRef.current = saveOrigin;
        setCanRestore(true);
      }
      await setWindowBounds(target);
      void sessionRef.current?.notifyMoved().catch(() => {});
      scheduleRefreshPair(70);
    },
    [scheduleRefreshPair],
  );

  // Programmatic snap (Window menu, Command Palette, keyboard shortcuts).
  const snap = useCallback(async (action: WindowSnapAction) => {
    if (!desktop) return;
    if (action === "restore") {
      const prev = restoreBoundsRef.current;
      if (!prev) return;
      await applySnapBounds(prev, null, true);
      return;
    }
    try {
      const [state, screens] = await Promise.all([
        getWindowState(),
        getScreens(),
      ]);
      const screen: SnapScreen | null = state.screen ??
        (state.bounds ? findScreenForBounds(screens, state.bounds) : null) ??
        screens.find((s) => s.isPrimary) ??
        screens[0] ??
        null;
      if (!screen) return;
      const target = computeSnapBounds(action, screen);
      await applySnapBounds(target, state.bounds, false);
    } catch {
      // Ignore if runtime cannot move/resize this window (e.g. Wayland).
    }
  }, [desktop, applySnapBounds]);

  // Watch draggable titlebar/strip elements for edge-snapping on release.
  const el0 = opts.dragElements[0] ?? null;
  const el1 = opts.dragElements[1] ?? null;
  useEffect(() => {
    if (!desktop) return;
    const els = [el0, el1].filter((e): e is HTMLElement => e !== null);
    if (els.length === 0) return;
    return attachTitlebarSnapDrag({
      elements: els,
      getScale: () => scaleRef.current,
      getScreens,
      getWindowState,
      getPointer,
      setDragZone,
      applySnapBounds,
      notifyMoved: () => sessionRef.current?.notifyMoved(),
      scheduleRefreshPair,
    });
  }, [desktop, el0, el1, applySnapBounds, scheduleRefreshPair]);

  // Global keyboard shortcuts: Ctrl+Alt+←/→/↑/↓/⌫ (plus ⌃⌥C on macOS).
  useEffect(() => {
    if (!desktop || modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const action = windowSnapCommandForKey(e, platform);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      void snap(action);
    };
    globalThis.addEventListener("keydown", onKeyDown, true);
    return () => globalThis.removeEventListener("keydown", onKeyDown, true);
  }, [desktop, modalOpen, platform, snap]);

  // Dragging the paired split divider ("nub") resizes BOTH adjacent windows in lockstep.
  const startNubDrag = useCallback((ev: PointerEvent) => {
    const startSplit = pairedRef.current;
    const sess = sessionRef.current;
    if (!desktop || !startSplit || !sess || ev.button !== 0) return;

    ev.preventDefault();
    ev.stopPropagation();
    nubCleanupRef.current?.();

    const target = ev.currentTarget as HTMLElement | null;
    const cleanup = beginNubDragSession({
      pointerId: ev.pointerId,
      startScreenX: ev.screenX,
      scale: scaleRef.current,
      startSplit,
      target,
      getSelfId: currentWindowId,
      sess,
      setNubDragging: (on) => {
        nubDraggingRef.current = on;
      },
      setDragRatio,
      scheduleRefreshPair,
      onDone: () => {
        if (nubCleanupRef.current === cleanup) nubCleanupRef.current = null;
      },
    });
    nubCleanupRef.current = cleanup;
  }, [desktop, scheduleRefreshPair]);

  const equalizeSplit = useCallback(async () => {
    const split = pairedRef.current;
    const sess = sessionRef.current;
    if (!desktop || !split || !sess) return;
    try {
      const myId = await currentWindowId();
      const res = computeEqualSplitBounds(split);
      const leftId = split.mySide === "left" ? myId : split.partnerId;
      const rightId = split.mySide === "right" ? myId : split.partnerId;
      await sess.resizePair({
        leftId,
        left: res.left,
        rightId,
        right: res.right,
      });
      await sess.notifyMoved().catch(() => {});
      scheduleRefreshPair(70);
    } catch { /* ignore */ }
  }, [desktop, scheduleRefreshPair]);

  return {
    dragZone,
    paired,
    dragRatio,
    canRestore,
    snap,
    startNubDrag,
    equalizeSplit,
  };
}

/** Minimal pointer-event target surface for titlebar & nub drag controllers. */
interface PointerTargetLike {
  addEventListener(
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListener,
    options?: boolean | EventListenerOptions,
  ): void;
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
}

/**
 * Attach titlebar edge-snap drag listeners with full cleanup on `blur`, `lostpointercapture`,
 * `pointercancel`, unmount, and cancellation of pending post-release timers when a new drag starts
 * or the controller tears down.
 */
export function attachTitlebarSnapDrag(opts: {
  elements: readonly PointerTargetLike[];
  winTarget?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  getScale: () => number;
  getScreens: () => Promise<readonly SnapScreen[]>;
  getWindowState: () => Promise<{ bounds?: SnapRect | null } | null>;
  getPointer: () => Promise<{ x: number; y: number } | null>;
  setDragZone: (zone: SnapZone | null) => void;
  applySnapBounds: (
    target: SnapRect,
    saveOrigin?: SnapRect | null,
    clearRestore?: boolean,
  ) => Promise<void>;
  notifyMoved: () => Promise<void> | undefined;
  scheduleRefreshPair: (delayMs?: number) => void;
}): () => void {
  const winTarget = opts.winTarget ?? globalThis;

  interface ActiveDrag {
    id: number;
    startScreenX: number;
    startScreenY: number;
    startClientX: number;
    startClientY: number;
    startPointer: SnapPoint | null;
    originBounds: SnapRect | null;
    screens: SnapScreen[];
    moved: boolean;
    zone: SnapZone | null;
    screen: SnapScreen | null;
  }

  let live = true;
  let drag: ActiveDrag | null = null;
  let postReleaseTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelPostReleaseTimer = () => {
    if (postReleaseTimer !== undefined) {
      clearTimeout(postReleaseTimer);
      postReleaseTimer = undefined;
    }
  };

  const cancelActiveDrag = () => {
    if (!drag) return;
    drag = null;
    opts.setDragZone(null);
  };

  const onDown = (e: Event) => {
    const ev = e as PointerEvent;
    if (ev.button !== 0) return;
    const target = ev.target as { closest?: (s: string) => unknown } | null;
    if (target?.closest?.(NO_DRAG_SELECTOR)) return;

    // A new drag supersedes any pending post-release snap/notify timer from the prior drag.
    cancelPostReleaseTimer();

    const cur: ActiveDrag = {
      id: ev.pointerId,
      startScreenX: ev.screenX,
      startScreenY: ev.screenY,
      startClientX: ev.clientX,
      startClientY: ev.clientY,
      startPointer: null,
      originBounds: null,
      screens: [],
      moved: false,
      zone: null,
      screen: null,
    };
    drag = cur;

    void Promise.all([
      opts.getScreens().catch(() => [] as SnapScreen[]),
      opts.getWindowState().catch(() => null),
      opts.getPointer().catch(() => null),
    ]).then(([screens, state, ptr]) => {
      if (!live || drag !== cur) return;
      cur.screens = [...screens];
      cur.originBounds = state?.bounds ?? null;
      if (ptr && Number.isFinite(ptr.x) && Number.isFinite(ptr.y)) {
        cur.startPointer = { x: ptr.x, y: ptr.y };
      } else if (cur.originBounds) {
        cur.startPointer = {
          x: cur.originBounds.x + cur.startClientX,
          y: cur.originBounds.y + cur.startClientY,
        };
      }
    });
  };

  const onMove = (e: Event) => {
    const ev = e as PointerEvent;
    const cur = drag;
    if (!cur || ev.pointerId !== cur.id) return;
    const scale = opts.getScale();
    const dx = (ev.screenX - cur.startScreenX) * scale;
    const dy = (ev.screenY - cur.startScreenY) * scale;
    if (!cur.moved && Math.hypot(dx, dy) >= 8) cur.moved = true;
    if (!cur.moved || !cur.startPointer || cur.screens.length === 0) return;

    const pt: SnapPoint = {
      x: cur.startPointer.x + dx,
      y: cur.startPointer.y + dy,
    };
    const screen = findScreenForPoint(cur.screens, pt);
    const zone = screen ? detectSnapZone(pt, screen) : null;
    cur.screen = screen;
    if (zone !== cur.zone) {
      cur.zone = zone;
      opts.setDragZone(zone);
    }
  };

  const finishDrag = (e: Event, cancelled: boolean) => {
    const ev = e as PointerEvent;
    const cur = drag;
    if (!cur || ev.pointerId !== cur.id) return;
    drag = null;
    opts.setDragZone(null);
    if (cancelled || !cur.moved) return;

    cancelPostReleaseTimer();
    if (cur.zone && cur.screen) {
      const target = computeSnapBounds(cur.zone, cur.screen);
      const origin = cur.originBounds;
      // Let Denext's `makeWindowDraggable` flush its final in-flight `setWindowPosition`
      // before committing the snapped frame so it cannot overwrite our bounds.
      postReleaseTimer = setTimeout(() => {
        postReleaseTimer = undefined;
        if (!live) return;
        void opts.applySnapBounds(target, origin, false).catch(() => {});
      }, 36);
    } else {
      // Normal reposition finished: notify siblings so any previously paired nub updates.
      postReleaseTimer = setTimeout(() => {
        postReleaseTimer = undefined;
        if (!live) return;
        void opts.notifyMoved()?.catch(() => {});
        opts.scheduleRefreshPair(50);
      }, 70);
    }
  };

  const onUp = (e: Event) => finishDrag(e, false);
  const onCancel = (e: Event) => finishDrag(e, true);
  const onLostCapture = (e: Event) => finishDrag(e, true);
  const onBlur = () => cancelActiveDrag();

  for (const el of opts.elements) {
    el.addEventListener("pointerdown", onDown, true);
    el.addEventListener("pointermove", onMove, true);
    el.addEventListener("pointerup", onUp, true);
    el.addEventListener("pointercancel", onCancel, true);
    el.addEventListener("lostpointercapture", onLostCapture);
  }
  winTarget.addEventListener("blur", onBlur);

  return () => {
    live = false;
    cancelPostReleaseTimer();
    for (const el of opts.elements) {
      el.removeEventListener("pointerdown", onDown, true);
      el.removeEventListener("pointermove", onMove, true);
      el.removeEventListener("pointerup", onUp, true);
      el.removeEventListener("pointercancel", onCancel, true);
      el.removeEventListener("lostpointercapture", onLostCapture);
    }
    winTarget.removeEventListener("blur", onBlur);
    drag = null;
    opts.setDragZone(null);
  };
}

/**
 * Drive one paired-window split nub drag session, cleaning up on `pointerup`, `pointercancel`,
 * `blur`, `lostpointercapture`, or explicit teardown (unmount), and clearing `pending` so no
 * `resizePair` RPC can fire after drag end.
 */
export function beginNubDragSession(opts: {
  pointerId: number;
  startScreenX: number;
  scale: number;
  startSplit: PairedSplit;
  target: PointerTargetLike | null;
  winTarget?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  getSelfId: () => Promise<string>;
  sess: Pick<WindowSnapSession, "resizePair" | "notifyMoved">;
  setNubDragging: (dragging: boolean) => void;
  setDragRatio: (ratio: number | null) => void;
  scheduleRefreshPair: (delayMs?: number) => void;
  onDone?: () => void;
}): () => void {
  const winTarget = opts.winTarget ?? globalThis;
  const { pointerId, startScreenX, scale, startSplit, target, sess } = opts;

  try {
    target?.setPointerCapture?.(pointerId);
  } catch { /* ignore */ }

  opts.setNubDragging(true);
  opts.setDragRatio(startSplit.ratio);

  const selfIdPromise = opts.getSelfId().catch(() => null);
  let selfId: string | null = null;
  void selfIdPromise.then((id) => {
    selfId = id;
  });

  let ended = false;
  let inFlight = false;
  let pending: { left: SnapRect; right: SnapRect } | null = null;

  const flush = () => {
    if (ended || inFlight || !pending || !selfId) return;
    const next = pending;
    pending = null;
    inFlight = true;
    const leftId = startSplit.mySide === "left" ? selfId : startSplit.partnerId;
    const rightId = startSplit.mySide === "right"
      ? selfId
      : startSplit.partnerId;
    sess.resizePair({
      leftId,
      left: next.left,
      rightId,
      right: next.right,
    }).catch(() => {}).finally(() => {
      inFlight = false;
      flush();
    });
  };

  const finish = (notify: boolean) => {
    if (ended) return;
    ended = true;
    pending = null;
    winTarget.removeEventListener("pointermove", onMove, true);
    winTarget.removeEventListener("pointerup", onPointerEnd, true);
    winTarget.removeEventListener("pointercancel", onPointerEnd, true);
    winTarget.removeEventListener("blur", onBlur);
    target?.removeEventListener("lostpointercapture", onLostCapture);
    try {
      target?.releasePointerCapture?.(pointerId);
    } catch { /* ignore */ }
    opts.setNubDragging(false);
    opts.setDragRatio(null);
    opts.onDone?.();
    if (notify) {
      void sess.notifyMoved().catch(() => {});
      opts.scheduleRefreshPair(80);
    }
  };

  const onMove = (e: Event) => {
    const me = e as PointerEvent;
    if (ended || me.pointerId !== pointerId) return;
    const dx = (me.screenX - startScreenX) * scale;
    const res = computePairedResizeBounds(
      startSplit,
      startSplit.splitX + dx,
    );
    opts.setDragRatio(res.ratio);
    pending = { left: res.left, right: res.right };
    if (!selfId) {
      void selfIdPromise.then((id) => {
        selfId = id;
        flush();
      });
    } else {
      flush();
    }
  };

  const onPointerEnd = (e: Event) => {
    const ue = e as PointerEvent;
    if (ue.pointerId !== pointerId) return;
    finish(true);
  };

  const onBlur = () => finish(true);

  const onLostCapture = (e: Event) => {
    const le = e as PointerEvent;
    if (le.pointerId !== pointerId) return;
    finish(true);
  };

  winTarget.addEventListener("pointermove", onMove, true);
  winTarget.addEventListener("pointerup", onPointerEnd, true);
  winTarget.addEventListener("pointercancel", onPointerEnd, true);
  winTarget.addEventListener("blur", onBlur);
  target?.addEventListener("lostpointercapture", onLostCapture);

  return () => finish(false);
}
