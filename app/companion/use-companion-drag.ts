// Dragging the companion to another corner, the DOM side of lib/companion/drag.ts. The press is on
// the poke target (the bead), with native pointer listeners on it: the pointer is captured on the
// press, so the moves and the release come here even off the face, and a press that stays within
// DRAG_THRESHOLD_PX is the usual click (the poke, the chat). Past it the overlay follows the
// pointer (a `translate` set on it directly, no re-render per move); on release the companion snaps
// to the nearest corner of the tile area (`onDrop`, which saves Settings → Companion → Corner) and
// the click the release would bring is swallowed (`consumeClick`). A cancelled pointer
// (`pointercancel`) puts the companion back.
//
// In the floating companion's own window (app/companion/floating-companion.tsx) a drag moves the
// window instead (`mover`): by the pointer's movement on screen (`screenX` / `screenY`, since the
// page moves with the window), with no corner to snap to. In a dock over a web tile the window moves
// the same way, and the drop goes to the workspace window through the hub, told the point the
// companion was held by (`grab`; app/companion/use-floating-window.ts): that window snaps it to the
// corner of its tile area with {@linkcode dropCorner}, as a drop here does.

import { useEffect, useRef, useState } from "denext";
import type { CompanionCorner } from "../../lib/companion/protocol.ts";
import { cornerIn, isDrag } from "../../lib/companion/drag.ts";
import type { Point } from "../../lib/companion/face-life.ts";

/**
 * The corner a drop at `at` (the page's client coordinates) snaps the companion in `overlay` to:
 * the nearest corner of its offset parent, the tile area (the page where it has none).
 */
export function dropCorner(
  overlay: HTMLElement | null,
  at: Point,
): CompanionCorner {
  const area = overlay?.offsetParent?.getBoundingClientRect() ??
    { left: 0, top: 0, width: innerWidth, height: innerHeight };
  return cornerIn(at, area);
}

/** Whether client point `at` lies over the workspace tab bar (`[data-testid="bar"]`). */
export function isPointOverTabBar(at: Point): boolean {
  if (typeof document === "undefined") return false;
  const bar = document.querySelector<HTMLElement>('[data-testid="bar"]');
  if (!bar) return false;
  const r = bar.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const pad = 4;
  return at.x >= r.left - pad && at.x <= r.right + pad &&
    at.y >= r.top - pad && at.y <= r.bottom + pad;
}

export interface CompanionDragOptions {
  /** The poke target: the press starts on it. */
  readonly target: { readonly current: HTMLElement | null };
  /** Extra drag handle (the glass card behind the companion), if mounted. */
  readonly handle?: { readonly current: HTMLElement | null };
  /** Re-bind listeners when `handle` mounts or unmounts. */
  readonly handleKey?: boolean;
  /** The overlay: it moves while dragged, and its offset parent is the area of the corners. */
  readonly overlay: { readonly current: HTMLElement | null };
  /** The companion was dropped: the corner it snaps to. */
  onDrop(corner: CompanionCorner): void;
  /** Optional drop-zone check (e.g. tab bar): when true on release, `onDropToZone` runs instead. */
  isOverDropZone?(at: Point): boolean;
  /** Fired when drag starts/ends or enters/leaves the drop zone (for tab bar highlight). */
  onDragState?(state: { dragging: boolean; overDropZone: boolean }): void;
  /** Called when released over the drop zone (minimizes companion to tab bar). */
  onDropToZone?(): void;
  /** Move the window rather than the overlay (the floating companion's window). */
  readonly mover?: WindowMover;
}

/** Moves the floating companion's window while its companion is dragged. */
export interface WindowMover {
  /** A drag began. */
  start(): void;
  /** The pointer has moved (`dx`, `dy`) on screen since the press. */
  moveBy(dx: number, dy: number): void;
  /**
   * The drag ended (`cancelled`: put the window back); `grab` is where the companion was held, in
   * the page (where the press began: the page moved with the pointer).
   */
  end(cancelled: boolean, grab: Point): void;
}

/** What the overlay needs to know of a drag. */
export interface CompanionDrag {
  /** A drag is under way (past the threshold). */
  readonly dragging: boolean;
  /** True (once) for the click that ends a drag: the poke must ignore it. */
  consumeClick(): boolean;
}

/** One press on the companion. */
interface Press {
  readonly id: number;
  readonly start: Point;
  /** Where it began on screen (a window drag goes by the screen). */
  readonly screen: Point;
  dragging: boolean;
}

/** Dragging the companion; see the module comment. */
export function useCompanionDrag(opts: CompanionDragOptions): CompanionDrag {
  const swallow = useRef(false);
  const [dragging, setDragging] = useState(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const els: HTMLElement[] = [];
    if (opts.target.current) els.push(opts.target.current);
    if (opts.handle?.current && opts.handle.current !== opts.target.current) {
      els.push(opts.handle.current);
    }
    if (els.length === 0) return;
    let press: Press | null = null;
    let overZone = false;
    let clear: ReturnType<typeof setTimeout> | undefined;
    const move = (dx: number, dy: number) => {
      if (optsRef.current.mover) return;
      const el = optsRef.current.overlay.current;
      if (!el) return;
      if (dx === 0 && dy === 0) el.style.removeProperty("translate");
      else el.style.setProperty("translate", `${dx}px ${dy}px`);
    };
    /** The press is over: put the overlay back in its corner's place; whether it was a drag. */
    const end = (cancelled = true) => {
      const was = press?.dragging === true;
      const grab = press?.start ?? { x: 0, y: 0 };
      press = null;
      overZone = false;
      move(0, 0);
      if (was) {
        optsRef.current.mover?.end(cancelled, grab);
        optsRef.current.onDragState?.({ dragging: false, overDropZone: false });
        setDragging(false);
      }
      return was;
    };
    const mine = (e: PointerEvent) => press?.id === e.pointerId;

    const onDown = (e: PointerEvent) => {
      swallow.current = false;
      if (!e.isPrimary || e.button !== 0) return;
      const hit = e.currentTarget as HTMLElement | null;
      press = {
        id: e.pointerId,
        start: { x: e.clientX, y: e.clientY },
        screen: { x: e.screenX, y: e.screenY },
        dragging: false,
      };
      hit?.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!press || !mine(e)) return;
      const at = { x: e.clientX, y: e.clientY };
      const mover = optsRef.current.mover;
      if (!press.dragging) {
        if (!isDrag(press.start, at)) return;
        press.dragging = true;
        mover?.start();
        setDragging(true);
        overZone = optsRef.current.isOverDropZone?.(at) ?? false;
        optsRef.current.onDragState?.({
          dragging: true,
          overDropZone: overZone,
        });
      } else {
        const nextOver = optsRef.current.isOverDropZone?.(at) ?? false;
        if (nextOver !== overZone) {
          overZone = nextOver;
          optsRef.current.onDragState?.({
            dragging: true,
            overDropZone: overZone,
          });
        }
      }
      if (mover) {
        mover.moveBy(e.screenX - press.screen.x, e.screenY - press.screen.y);
      } else move(at.x - press.start.x, at.y - press.start.y);
    };
    const onUp = (e: PointerEvent) => {
      if (!mine(e)) return;
      if (!end(false)) return;
      // The click this release brings comes in the same task; nothing later is swallowed.
      swallow.current = true;
      clearTimeout(clear);
      clear = setTimeout(() => swallow.current = false, 0);
      if (optsRef.current.mover) return;
      const at = { x: e.clientX, y: e.clientY };
      if (
        optsRef.current.isOverDropZone?.(at) && optsRef.current.onDropToZone
      ) {
        optsRef.current.onDropToZone();
        return;
      }
      optsRef.current.onDrop(
        dropCorner(optsRef.current.overlay.current, at),
      );
    };
    const onCancel = (e: PointerEvent) => {
      if (mine(e)) end();
    };

    for (const el of els) {
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onCancel);
    }
    return () => {
      for (const el of els) {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onCancel);
      }
      clearTimeout(clear);
      end();
    };
  }, [opts.handleKey]);

  return {
    dragging,
    consumeClick() {
      const was = swallow.current;
      swallow.current = false;
      return was;
    },
  };
}
