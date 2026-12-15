// A workspace window's half of the companion's dock over a web tile (lib/companion/dock.ts): with
// the companion in the window, whether this system can dock it (`dockSupport` over the runtime's
// window capabilities), the dock asked open while the companion's place is over a native web view
// (`onSpot`, from app/companion/use-companion-dodge.ts), kept inside that web tile's edges
// (lib/companion/dock.ts `dockRect`), and moved as that place moves, closed
// otherwise, and whether it shows the companion now (`docked`), in which case this window's own
// companion stays in its place unseen.
//
// Nothing is asked before the support is known, and a close only once something was asked. Every
// ask is a reaction to a layout change (a look of the dodge); no timer. A look taken in another
// corner than the one asked for (the corner just changed: from Settings, or a drop in the dock)
// asks nothing: the next look, in the new corner, places the dock there or closes it. The
// companion dropped in its dock back in its own corner asks again as it was (`putBack`), which
// moves the dock back from where the drag left it.

import { useCallback, useEffect, useRef, useState } from "denext";
import { windowCapabilities } from "denext/desktop/window";
import type { PtyBackend } from "../lib/pty-client.ts";
import type { CompanionCorner } from "../lib/companion/protocol.ts";
import {
  type CompanionDockRequest,
  dockRect,
  type DockSupport,
  dockSupport,
} from "../lib/companion/dock.ts";
import type { CompanionSpot } from "./companion/use-companion-dodge.ts";

export interface UseCompanionDockOptions {
  backend: PtyBackend | null;
  /** Running in the desktop app (a browser page has no native web view). */
  desktop: boolean;
  /** The companion is drawn in this window (In window, or Floating's fallback). */
  inWindow: boolean;
  corner: CompanionCorner;
}

export interface CompanionDock {
  /** The dock shows the companion: this window's own stays unseen. */
  docked: boolean;
  /** No dock can be had here (known): the companion keeps off the web views instead. */
  avoidWeb: boolean;
  /** Where the companion settles (the dodge's looks). */
  onSpot(spot: CompanionSpot): void;
  /** Put the dock back in its place (its companion was dropped in its own corner). */
  putBack(): void;
}

/** Two asks that would place the dock the same. */
function sameAsk(a: CompanionDockRequest, b: CompanionDockRequest): boolean {
  return a.open === b.open && a.corner === b.corner && a.child === b.child &&
    a.rect?.x === b.rect?.x && a.rect?.y === b.rect?.y &&
    a.rect?.width === b.rect?.width && a.rect?.height === b.rect?.height;
}

/** Two boxes the same to the pixel (or both none). */
function sameBox(a: CompanionSpot["web"], b: CompanionSpot["web"]): boolean {
  if (!a || !b) return a === b;
  return Math.round(a.left) === Math.round(b.left) &&
    Math.round(a.top) === Math.round(b.top) &&
    Math.round(a.right) === Math.round(b.right) &&
    Math.round(a.bottom) === Math.round(b.bottom);
}

export function useCompanionDock(opts: UseCompanionDockOptions): CompanionDock {
  const { backend, desktop, inWindow, corner } = opts;
  const [support, setSupport] = useState<DockSupport | null>(null);
  const [spot, setSpot] = useState<CompanionSpot | null>(null);
  const [docked, setDocked] = useState(false);
  const asked = useRef<CompanionDockRequest>({ open: false });

  // What this system can do (asked once).
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    windowCapabilities().then(
      (caps) => live && setSupport(dockSupport(caps)),
      () => live && setSupport(dockSupport(null)),
    );
    return () => {
      live = false;
    };
  }, [desktop]);

  // Whether the dock shows the companion: asked once, then followed (a replayed event is only a
  // nudge to ask again).
  useEffect(() => {
    if (!backend || !desktop) return;
    let live = true;
    const refresh = () =>
      backend.companionDockState().then(
        (s) => live && setDocked(s.ready),
        () => {},
      );
    void refresh();
    const off = backend.onCompanionDock(() => void refresh());
    return () => {
      live = false;
      off();
    };
  }, [backend, desktop]);

  // Ask for it open where the companion is (over a web view), or closed.
  const wanted = inWindow && support?.ok === true && spot?.overWeb === true;
  const rect = wanted && spot
    ? dockRect(spot.overlay, corner, {
      width: globalThis.innerWidth,
      height: globalThis.innerHeight,
    }, spot.web)
    : null;
  const child = support?.ok === true && support.childWindow === true;
  const ask: CompanionDockRequest = rect
    ? { open: true, rect, corner, ...(child ? { child: true } : {}) }
    : { open: false };
  // A look from before the corner changed: wait for the next.
  const stale = spot !== null && spot.corner !== corner;
  useEffect(() => {
    if (!backend || stale || sameAsk(ask, asked.current)) return;
    asked.current = ask;
    backend.companionDock(ask).catch((e) =>
      console.warn("companion: could not place its dock", e)
    );
  }, [
    backend,
    stale,
    ask.open,
    ask.corner,
    ask.child,
    ask.rect?.x,
    ask.rect?.y,
    ask.rect?.width,
    ask.rect?.height,
  ]);
  // Gone (the window closes, the companion leaves it): the dock goes too.
  useEffect(() => () => {
    if (backend && asked.current.open) {
      backend.companionDock({ open: false }).catch(() => {});
    }
    asked.current = { open: false };
  }, [backend]);

  const putBack = useCallback(() => {
    if (!backend || !asked.current.open) return;
    backend.companionDock(asked.current).catch((e) =>
      console.warn("companion: could not place its dock", e)
    );
  }, [backend]);

  const onSpot = useCallback((next: CompanionSpot) => {
    setSpot((was) =>
      was && was.corner === next.corner && was.overWeb === next.overWeb &&
        Math.round(was.overlay.left) === Math.round(next.overlay.left) &&
        Math.round(was.overlay.top) === Math.round(next.overlay.top) &&
        Math.round(was.overlay.right) === Math.round(next.overlay.right) &&
        Math.round(was.overlay.bottom) === Math.round(next.overlay.bottom) &&
        sameBox(was.web, next.web)
        ? was
        : next
    );
  }, []);

  return {
    docked: inWindow && docked && asked.current.open,
    avoidWeb: support !== null && !support.ok,
    onSpot,
    putBack,
  };
}
