// The floating companion's own window (app/companion/floating-companion.tsx), as its page sets it
// up. The window itself is opened by the app (desktop/companion-window.ts: transparent, frameless,
// non-activating, on top, off the taskbar); here the page:
//
// - clears its background, so the companion stands on the desktop (`data-floating` on <html>);
// - lets clicks through everywhere but the companion, its bubble, its chat box and its buttons
//   (the elements marked `data-companion-hit`): a hit region where the runtime has one
//   (`setHitRegion`, re-sent as they come, go, move and resize), else click-through with pointer
//   forwarding toggled over them, else the whole window catches clicks;
// - keeps where it was dragged to, for the next open (lib/companion/floating.ts; the workspace
//   window that asks for it passes it on, app/use-floating-companion.ts);
// - shows on every Space or only the current one (Settings → Companion → On every Space);
// - moves with the companion when it is dragged (`mover`, for app/companion/use-companion-drag.ts),
//   and keeps where it was dropped;
// - takes the keyboard for the chat box (`takeKeyboard`: the window never takes it by itself);
// - tells the hub it is ready, so the companion's bubbles and questions come here.
//
// As a dock over a web tile (`dock`, desktop/companion-dock.ts) the app places the window, the
// window stays on its Space, the hub is told the dock is ready (`companionDockReady`), and while
// the dock is hidden (`data-dock-hidden` on the root) no click is caught at all. A drag of its
// companion moves the window with the pointer as the floating one's does; on release, once the
// last move is done, the hub is told where the companion was held (`companionDockDrop`) and the
// workspace window snaps it to a corner, which places the dock there (a cancelled drag puts the
// window back). Nothing is kept: the dock's place is its corner's.
//
// Each step is feature-detected through `windowCapabilities()` and skipped where the runtime
// can't. Off desktop (the browser demo) every call rejects and the page just draws the companion;
// in test mode (`?test=1`) the e2e suite may stand in for the window a drag moves
// (`window.__e2eWindow`). The same approach as Denext's examples/companion (lib/window-setup.ts;
// same author, MIT).

import { useEffect, useMemo, useRef, useState } from "denext";
import {
  focusWindow,
  getWindowState,
  setHitRegion,
  setIgnoreMouseEvents,
  setVisibleOnAllWorkspaces,
  setWindowPosition,
  type WindowBounds,
  windowCapabilities,
} from "denext/desktop/window";
import {
  clickThroughPlan,
  FLOAT_POSITION_KEY,
  type FloatPosition,
  HIT_SELECTOR,
  hitRects,
  insideAny,
} from "../../lib/companion/floating.ts";
import type { WindowMover } from "./use-companion-drag.ts";
import type { PtyBackend } from "../../lib/pty-client.ts";
import type { Point } from "../../lib/companion/face-life.ts";
import { isTestMode } from "../../lib/test-hooks.ts";

/** What `windowCapabilities()` reports. */
type Caps = Awaited<ReturnType<typeof windowCapabilities>>;

/** The current rectangles of the click-catching elements under `root` (none while it is hidden). */
function rectsOf(root: Element): WindowBounds[] {
  if (root.hasAttribute(DOCK_HIDDEN)) return [];
  return hitRects(
    [...root.querySelectorAll(HIT_SELECTOR)].map((e) =>
      e.getBoundingClientRect()
    ),
  );
}

/**
 * Call `send` now and whenever what `targets` lists under `root` may have moved: one is added or
 * removed (a bubble opens or closes), resizes, ends an animation (the bubble springs in scaled
 * down, which no resize reports), the dock is hidden or shown, a drag of the companion starts or
 * ends (`data-dragging`), or the window is resized (a dock fitted to what it shows grows from its
 * corner, which moves the page's coordinates). Returns the stop.
 */
export function followLayout(
  root: Element,
  targets: () => Iterable<Element>,
  send: () => void,
): () => void {
  const resized = typeof ResizeObserver === "function"
    ? new ResizeObserver(send)
    : null;
  const observe = () => {
    resized?.disconnect();
    for (const e of targets()) resized?.observe(e);
    send();
  };
  observe();
  const changed = typeof MutationObserver === "function"
    ? new MutationObserver(observe)
    : null;
  changed?.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [DOCK_HIDDEN, DRAGGING],
  });
  const onMotionEnd = (ev: Event) => {
    const target = ev.target as Element | null;
    if (target?.closest(".companion-avatar, .companion-status")) return;
    send();
  };
  root.addEventListener("animationend", onMotionEnd);
  root.addEventListener("transitionend", onMotionEnd);
  globalThis.addEventListener("resize", send);
  return () => {
    resized?.disconnect();
    changed?.disconnect();
    root.removeEventListener("animationend", onMotionEnd);
    root.removeEventListener("transitionend", onMotionEnd);
    globalThis.removeEventListener("resize", send);
  };
}

/** Keep the native hit region on the click-catching elements under `root`. Returns the stop. */
function followRegion(root: Element): () => void {
  return followLayout(
    root,
    () => root.querySelectorAll(HIT_SELECTOR),
    () => void setHitRegion(rectsOf(root)).catch(() => {}),
  );
}

/** Click-through with forwarded pointer moves, caught again while the pointer is over `root`'s hits. */
function followPointer(root: Element): () => void {
  let ignoring = true;
  void setIgnoreMouseEvents(true, { forward: true }).catch(() => {});
  const onMove = (e: PointerEvent) => {
    const over = insideAny(rectsOf(root), e.clientX, e.clientY);
    if (over === !ignoring) return;
    ignoring = !over;
    void setIgnoreMouseEvents(ignoring, { forward: true }).catch(() => {});
  };
  globalThis.addEventListener("pointermove", onMove);
  return () => globalThis.removeEventListener("pointermove", onMove);
}

/** The root's attribute while a dock is hidden: it draws nothing and catches no click. */
export const DOCK_HIDDEN = "data-dock-hidden";

/** The companion overlay's attribute while its companion is dragged. */
export const DRAGGING = "data-dragging";

/** Keep where the window was dropped, for its next open. */
function savePosition(at: FloatPosition): void {
  try {
    globalThis.localStorage?.setItem(FLOAT_POSITION_KEY, JSON.stringify(at));
  } catch { /* no storage: it starts in the corner again */ }
}

/** The window calls a drag makes (`denext/desktop/window`'s, or the e2e suite's stand-in). */
interface DragWindow {
  getWindowState(): Promise<{ readonly bounds: WindowBounds | null }>;
  setWindowPosition(x: number, y: number): Promise<void>;
}

/** The page's window, as a drag moves it: in test mode, `window.__e2eWindow` where it is set. */
function dragWindow(): DragWindow {
  const stub = isTestMode()
    ? (globalThis as { __e2eWindow?: DragWindow }).__e2eWindow
    : undefined;
  return stub ?? { getWindowState, setWindowPosition };
}

/**
 * Moves the window by a drag of its companion; see the module comment. `dropped` runs once a drag
 * that was not cancelled is over and its last move is done: `last`, where the window was moved
 * (`null`: it was not), and `grab`, where the companion was held in the page.
 */
function windowMover(
  dropped: (last: FloatPosition | null, grab: Point) => void,
): WindowMover {
  let origin: WindowBounds | null = null;
  let last: FloatPosition | null = null;
  let inFlight = false;
  let next: FloatPosition | null = null;
  /** What waits for the moves under way to be done. */
  const settled: (() => void)[] = [];
  const flush = () => {
    if (inFlight) return;
    if (!next) {
      for (const fn of settled.splice(0)) fn();
      return;
    }
    const at = next;
    next = null;
    inFlight = true;
    dragWindow().setWindowPosition(at.x, at.y).catch(() => {}).finally(() => {
      inFlight = false;
      flush();
    });
  };
  const go = (at: FloatPosition) => {
    next = at;
    flush();
  };
  return {
    start() {
      origin = null;
      last = null;
      dragWindow().getWindowState().then(
        (s) => origin = s.bounds,
        () => {},
      );
    },
    moveBy(dx, dy) {
      if (!origin) return;
      last = { x: Math.round(origin.x + dx), y: Math.round(origin.y + dy) };
      go(last);
    },
    end(cancelled, grab) {
      if (cancelled) {
        if (origin) go({ x: origin.x, y: origin.y });
      } else {
        const at = last;
        settled.push(() => dropped(at, grab));
        flush();
      }
      origin = null;
    },
  };
}

/** What the floating page gets from {@linkcode useFloatingWindow}. */
export interface FloatingWindow {
  /** Moves the window when the companion is dragged. */
  readonly mover: WindowMover;
  /** Give the window the keyboard (the chat box). */
  takeKeyboard(): void;
}

/**
 * Set the page's window up as the floating companion; see the module comment.
 *
 * @param root The page's root: the elements under it marked `data-companion-hit` catch clicks.
 * @param backend The hub, told the page is ready.
 * @param allSpaces Settings → Companion → On every Space.
 * @param dock The window is a dock over a web tile (desktop/companion-dock.ts).
 */
export function useFloatingWindow(
  root: { readonly current: HTMLElement | null },
  backend: PtyBackend | null,
  allSpaces: boolean,
  dock = false,
): FloatingWindow {
  const caps = useRef<Caps | null>(null);
  const [ready, setReady] = useState(false);
  const backendRef = useRef(backend);
  backendRef.current = backend;

  useEffect(() => {
    document.documentElement.dataset.floating = "true";
    let stop = () => {};
    let live = true;
    windowCapabilities().then((c) => {
      if (!live) return;
      caps.current = c;
      const el = root.current;
      const plan = clickThroughPlan(c);
      if (el && plan === "region") stop = followRegion(el);
      if (el && plan === "forward") stop = followPointer(el);
      setReady(true);
    }, () => {/* off desktop: the companion is drawn in the page */});
    return () => {
      live = false;
      stop();
    };
  }, []);

  // On every Space, or the current one only (a dock: its window's).
  useEffect(() => {
    if (!ready || !caps.current?.visibleOnAllWorkspaces) return;
    void setVisibleOnAllWorkspaces(allSpaces && !dock).catch(() => {});
  }, [ready, allSpaces, dock]);

  // The hub sends the bubbles and questions here once the page is up (a dock's page tells it
  // itself, app/companion/floating-companion.tsx).
  useEffect(() => {
    if (!backend || dock) return;
    void backend.companionWindowReady().catch(() => {});
  }, [backend, dock]);

  return useMemo(() => ({
    // Floating: kept where it was dropped. A dock: the workspace window snaps it to a corner.
    mover: windowMover(
      dock
        ? (_last, grab) =>
          void backendRef.current?.companionDockDrop(grab).catch(() => {})
        : (last) => {
          if (last) savePosition(last);
        },
    ),
    takeKeyboard: () => {
      if (dock && backendRef.current) {
        void backendRef.current.companionDockFocus().then(
          (focused) => {
            if (!focused) void focusWindow().catch(() => {});
          },
          () => void focusWindow().catch(() => {}),
        );
        return;
      }
      void focusWindow().catch(() => {});
    },
  }), []);
}
