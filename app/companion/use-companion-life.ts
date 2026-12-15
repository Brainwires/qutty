// The companion's idle life in the window (Settings → Companion → Lively), the DOM side of
// lib/companion/face-life.ts, which holds every rule: micro-expressions now and then while the
// companion is free, the pupils following the pointer, and a burst of excitement when the pointer
// comes near. Kept thin:
//
// - one passive `pointermove` listener on the window (so it works over the terminals too), which
//   only stores the position and asks for an animation frame;
// - on desktop, when native embedded web views or a dock / floating window would otherwise hide
//   pointer moves from this page's DOM, a lightweight OS pointer poller (`getPointer()` from
//   `denext/desktop/window`) converts screen coordinates into this page's CSS coordinates and feeds
//   the exact same gaze / excitement pipeline;
// - one rAF loop that reads the avatar's box, works out the pupils' offsets and eases them, and
//   writes them as custom properties on the avatar's holder (`--companion-gaze-lx/ly/rx/ry`,
//   drawing units; public/styles.css turns them into transforms on the pupils). It runs while the
//   pointer moves and until the eyes have drifted back, then stops;
// - a timer chain for the micro-expressions, and the excitement's timer, all cleared on unmount.
//
// The window hidden, or in the background for a while (BLUR_SLEEP_MS), puts it all to sleep. While
// the companion is dragged (app/companion/use-companion-drag.ts) it is not free (`mayLiven`): the
// pointer on its face brings no delight and no excitement, and the eyes just keep looking at the
// pointer.

import { useEffect, useRef, useState } from "denext";
import type { Dispatch } from "denext";
import {
  type DesktopPointer,
  getPointer,
  getWindowState,
  onWindowBlur,
  onWindowFocus,
  onWindowStateChange,
  windowCapabilities,
  type WindowState,
} from "denext/desktop/window";
import type { CompanionEvent } from "../../lib/companion/companion-state.ts";
import {
  BLUR_SLEEP_MS,
  easeToward,
  EXCITE_MS,
  EYE_CENTRES,
  following,
  gazeOffset,
  INITIAL_EXCITE,
  type LifeContext,
  mayLiven,
  type MicroExpression,
  near,
  NEUTRAL_PUPILS,
  nextMicro,
  overFace,
  type Point,
  type Sample,
  screenPointerToClient,
  type ScreenRect,
  type Target,
  trackExcitement,
  ZERO,
} from "../../lib/companion/face-life.ts";
import { isTestMode } from "../../lib/test-hooks.ts";
import { COMPANION_VIEWBOX } from "./companion-face.tsx";

/** How the OS pointer (`getPointer()`) supplements DOM `pointermove`. */
export type OsPointerMode = false | "web" | "app" | "any";

export interface CompanionLifeOptions extends Omit<LifeContext, "awake"> {
  /** The element holding the companion's SVG: the gaze offsets are set on it. */
  readonly stage: { readonly current: HTMLElement | null };
  readonly reducedMotion: boolean;
  /** For the excited hop (the companion's `celebrate`), left out with reduced motion. */
  readonly dispatch: Dispatch<CompanionEvent>;
  /**
   * Explicit awake signal for windows whose own DOM focus does not reflect whether the companion is
   * in use (e.g. a non-activating dock window over a web tile, whose `shown` state tracks its
   * workspace window). When omitted, {@linkcode useAwake} tracks this window's visibility & focus.
   */
  readonly active?: boolean;
  /**
   * Follow the OS pointer (`getPointer()`) in addition to DOM `pointermove`, so the eyes still
   * track the cursor over native embedded web views (which swallow DOM pointer events) and outside
   * a dock or floating companion window.
   */
  readonly osPointer?: OsPointerMode;
}

/**
 * What the companion's idle life shows: a micro-expression (or delight) and, briefly, excitement.
 */
export interface CompanionLife {
  readonly expression: MicroExpression | "delighted" | undefined;
  readonly excited: boolean;
}

/** The desktop pointer API (real `denext/desktop/window`, or `window.__e2ePointer` in test mode). */
interface OsPointerSource {
  capabilities(): Promise<{ readonly pointer?: boolean }>;
  getPointer(): Promise<DesktopPointer | null>;
  getWindowState(): Promise<
    Pick<WindowState, "contentBounds" | "bounds" | "screen">
  >;
  onWindowStateChange?(
    handler: (
      state: Pick<WindowState, "contentBounds" | "bounds" | "screen">,
    ) => void,
  ): () => void;
}

const GAZE_VARS = [
  "--companion-gaze-lx",
  "--companion-gaze-ly",
  "--companion-gaze-rx",
  "--companion-gaze-ry",
] as const;

const [VB_X, VB_Y, VB_W] = COMPANION_VIEWBOX;

/** Poll interval for the OS pointer (ms): ~30 Hz, smoothed at display refresh by `easeToward`. */
const OS_POINTER_POLL_MS = 33;
/** Refresh cached window bounds at most this often while the pointer moves (ms). */
const BOUNDS_REFRESH_MS = 500;
/** Prefer DOM `pointermove` while it has fired within this many ms. */
const DOM_PRECEDENCE_MS = 50;

function pointerSource(): OsPointerSource {
  const stub = isTestMode()
    ? (globalThis as { __e2ePointer?: OsPointerSource }).__e2ePointer
    : undefined;
  return stub ?? {
    capabilities: windowCapabilities,
    getPointer,
    getWindowState,
    onWindowStateChange,
  };
}

/** Whether the window is shown and has not sat in the background for long. */
function useAwake(enabled: boolean, active?: boolean): boolean {
  const [awake, setAwake] = useState(active ?? true);
  useEffect(() => {
    if (!enabled) return;
    if (active !== undefined) {
      setAwake(active);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let useDesktopFocus = false;
    const wake = () => {
      clearTimeout(timer);
      setAwake(document.visibilityState !== "hidden");
    };
    const blur = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setAwake(false), BLUR_SLEEP_MS);
    };
    const onDomBlur = () => {
      // On desktop, focusing a native child web view blurs this page's DOM even while the OS
      // workspace window stays active; let `onWindowBlur` govern sleep there instead.
      if (!useDesktopFocus) blur();
    };
    wake();
    document.addEventListener("visibilitychange", wake);
    globalThis.addEventListener("focus", wake);
    globalThis.addEventListener("blur", onDomBlur);
    let offWinFocus = () => {};
    let offWinBlur = () => {};
    windowCapabilities().then(() => {
      if (!live) return;
      useDesktopFocus = true;
      wake();
      offWinFocus = onWindowFocus(wake);
      offWinBlur = onWindowBlur(blur);
    }, () => {/* off desktop: DOM focus/blur governs awake */});
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      globalThis.removeEventListener("focus", wake);
      globalThis.removeEventListener("blur", onDomBlur);
      offWinFocus();
      offWinBlur();
    };
  }, [enabled, active]);
  return active ?? awake;
}

/** A micro-expression now and then while `active`; none otherwise. */
function useMicroExpressions(
  active: boolean,
  reducedMotion: boolean,
): MicroExpression | undefined {
  const [expression, setExpression] = useState<MicroExpression | undefined>();
  const last = useRef<MicroExpression | null>(null);
  useEffect(() => {
    setExpression(undefined);
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const step = nextMicro(last.current, reducedMotion);
      timer = setTimeout(() => {
        last.current = step.expression;
        setExpression(step.expression);
        timer = setTimeout(() => {
          setExpression(undefined);
          schedule();
        }, step.durationMs);
      }, step.delayMs);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [active, reducedMotion]);
  return expression;
}

/** The companion's box on screen: its bead's centre and size, and the eyes' centres, in px. */
function measure(svg: Element) {
  const box = svg.getBoundingClientRect();
  const unit = box.width / VB_W;
  const at = (p: Point): Point => ({
    x: box.left + (p.x - VB_X) * unit,
    y: box.top + (p.y - VB_Y) * unit,
  });
  const bead = at({ x: 80, y: 76 });
  const target: Target = {
    cx: bead.x,
    cy: bead.y,
    size: Math.max(box.width, box.height),
  };
  return { unit, target, eyes: EYE_CENTRES.map(at) as [Point, Point] };
}

/**
 * Poll the OS pointer (`getPointer()`) and convert moves into viewport coordinates for
 * `onClientMove`, skipping while DOM `pointermove` is actively firing. Returns the cleanup.
 */
function subscribeOsPointer(
  mode: Exclude<OsPointerMode, false>,
  lastDomMoveAt: () => number,
  onClientMove: (x: number, y: number) => void,
  onLeave: () => void,
): () => void {
  const source = pointerSource();
  let live = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let bounds: ScreenRect | null = null;
  let scaleFactor: number | null = null;
  let boundsAt = 0;
  let boundsInFlight = false;
  let initialized = false;
  let wasOutside = false;
  let lastOs: Point | null = null;

  const applyState = (
    s: Pick<WindowState, "contentBounds" | "bounds" | "screen"> | null,
  ) => {
    const rect = s?.contentBounds ?? s?.bounds ?? null;
    if (rect) {
      bounds = rect;
      boundsAt = performance.now();
    }
    if (s?.screen?.scaleFactor) scaleFactor = s.screen.scaleFactor;
  };
  const refreshBounds = () => {
    if (!live || boundsInFlight) return;
    boundsInFlight = true;
    source.getWindowState().then(
      (s) => live && applyState(s),
      () => {},
    ).finally(() => {
      boundsInFlight = false;
    });
  };

  let offState = () => {};
  const onResize = () => refreshBounds();

  const poll = async () => {
    if (!live) return;
    try {
      // In a workspace window, skip OS polling when no native web view is mounted (e.g. Start Page).
      if (mode === "web" && !document.querySelector("[data-native-web]")) {
        initialized = false;
        wasOutside = false;
        lastOs = null;
        return;
      }
      const p = await source.getPointer();
      if (!live || !p) return;
      if (mode !== "any" && p.window === null) {
        initialized = true;
        if (!wasOutside) {
          wasOutside = true;
          lastOs = null;
          onLeave();
        }
        return;
      }
      if (!bounds) {
        refreshBounds();
        return;
      }
      if (!initialized) {
        initialized = true;
        lastOs = { x: p.x, y: p.y };
        return;
      }
      if (!wasOutside && lastOs && lastOs.x === p.x && lastOs.y === p.y) return;
      wasOutside = false;
      lastOs = { x: p.x, y: p.y };
      const now = performance.now();
      if (now - boundsAt >= BOUNDS_REFRESH_MS) refreshBounds();
      if (now - lastDomMoveAt() < DOM_PRECEDENCE_MS) return;
      const pt = screenPointerToClient(
        p,
        bounds,
        { width: globalThis.innerWidth, height: globalThis.innerHeight },
        scaleFactor,
      );
      if (pt) onClientMove(pt.x, pt.y);
    } catch {
      /* transient IPC error: try again on the next tick */
    } finally {
      if (live) timer = setTimeout(() => void poll(), OS_POINTER_POLL_MS);
    }
  };

  source.capabilities().then((caps) => {
    if (!live || !caps?.pointer) return;
    offState = source.onWindowStateChange?.((s) => applyState(s)) ?? (() => {});
    globalThis.addEventListener("resize", onResize);
    refreshBounds();
    void poll();
  }, () => {/* off desktop or runtime without getPointer */});

  return () => {
    live = false;
    clearTimeout(timer);
    offState();
    globalThis.removeEventListener("resize", onResize);
  };
}

/** The companion's idle life; see the module comment. */
export function useCompanionLife(opts: CompanionLifeOptions): CompanionLife {
  const { lively, reducedMotion } = opts;
  const osPointer = opts.osPointer ?? false;
  const awake = useAwake(lively, opts.active);
  const free = mayLiven({ ...opts, awake });
  const [excited, setExcited] = useState(false);
  const [hover, setHover] = useState(false);
  // The eyes are on the pointer: no micro-expression then (a glance would fight the gaze).
  const [watching, setWatching] = useState(false);
  const micro = useMicroExpressions(free, reducedMotion);

  // The pointer loop reads the latest of these without being set up again.
  const live = useRef({ free, reducedMotion, dispatch: opts.dispatch });
  live.current = { free, reducedMotion, dispatch: opts.dispatch };

  // Something to say, a voice turn, thinking or a drag ends the excitement at once.
  const interrupted = opts.message || opts.voice || opts.busy ||
    opts.dragging === true;
  useEffect(() => {
    if (interrupted) setExcited(false);
  }, [interrupted]);

  useEffect(() => {
    const stage = opts.stage.current;
    if (!lively || !awake || !stage) return;
    let pointer: Sample | null = null;
    let fresh = false;
    let frame = 0;
    let lastFrame = 0;
    let lastDomMove = 0;
    let gaze: [Point, Point] = [ZERO, ZERO];
    let tracker = INITIAL_EXCITE;
    let hovering = false;
    let looking = false;
    let calm: ReturnType<typeof setTimeout> | undefined;

    let written = "";
    /** Set the gaze offsets, when they changed (a resting gaze writes nothing). */
    const write = (next: [Point, Point]) => {
      const values = [next[0].x, next[0].y, next[1].x, next[1].y].map((v) =>
        `${v.toFixed(2)}px`
      );
      const key = values.join();
      if (key === written) return;
      written = key;
      GAZE_VARS.forEach((name, i) => stage.style.setProperty(name, values[i]));
    };
    const setHovering = (on: boolean) => {
      if (on === hovering) return;
      hovering = on;
      setHover(on);
    };
    const excite = () => {
      setExcited(true);
      if (!live.current.reducedMotion) {
        live.current.dispatch({ type: "say", mood: "excited" });
      }
      clearTimeout(calm);
      calm = setTimeout(() => setExcited(false), EXCITE_MS);
    };

    const tick = (now: number) => {
      frame = 0;
      const svg = stage.querySelector("svg.companion-avatar");
      if (!svg) return;
      const { unit, target, eyes } = measure(svg);
      if (pointer && fresh) {
        fresh = false;
        const step = trackExcitement(
          tracker,
          pointer,
          target,
          live.current.free,
        );
        tracker = step.tracker;
        if (step.fire) excite();
        setHovering(overFace(pointer, target));
      }
      const look = pointer !== null && following(pointer.t, performance.now());
      if (look !== looking) {
        looking = look;
        setWatching(look);
      }
      const goal: [Point, Point] = look
        ? [
          gazeOffset(eyes[0], NEUTRAL_PUPILS[0], pointer!, unit),
          gazeOffset(eyes[1], NEUTRAL_PUPILS[1], pointer!, unit),
        ]
        : [ZERO, ZERO];
      const dt = lastFrame ? now - lastFrame : 16;
      lastFrame = now;
      const next: [Point, Point] = live.current.reducedMotion ? goal : [
        easeToward(gaze[0], goal[0], dt),
        easeToward(gaze[1], goal[1], dt),
      ];
      const settled = near(next[0], goal[0]) && near(next[1], goal[1]);
      gaze = settled ? goal : next;
      write(gaze);
      // Keep going while the eyes follow or drift back; then rest until the pointer moves.
      if (look || !settled) frame = requestAnimationFrame(tick);
      else lastFrame = 0;
    };
    const feedPointer = (x: number, y: number) => {
      pointer = { x, y, t: performance.now() };
      fresh = true;
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const onMove = (e: PointerEvent) => {
      lastDomMove = performance.now();
      feedPointer(e.clientX, e.clientY);
    };
    const onLeave = () => {
      lastDomMove = 0;
      setHovering(false);
    };

    globalThis.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    const stopOs = osPointer
      ? subscribeOsPointer(
        osPointer,
        () => lastDomMove,
        feedPointer,
        () => setHovering(false),
      )
      : () => {};
    return () => {
      stopOs();
      globalThis.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      cancelAnimationFrame(frame);
      clearTimeout(calm);
      for (const name of GAZE_VARS) stage.style.removeProperty(name);
      setHover(false);
      setWatching(false);
      setExcited(false);
    };
  }, [lively, awake, osPointer]);

  return {
    expression: !free
      ? undefined
      : hover
      ? "delighted"
      : watching
      ? undefined
      : micro,
    excited,
  };
}
