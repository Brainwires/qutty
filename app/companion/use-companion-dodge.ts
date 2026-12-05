// Keeping the companion off the prompt boxes and the agent tiles' rails, the DOM side of
// lib/companion/dodge.ts. The overlay rests in its corner of the tile area; where the companion
// (its stage: the face and the buttons beside it) would cover a prompt box (`data-part="composer"`)
// or anything marked `data-companion-avoid`, it moves off it (`--companion-dodge-x` / `-y`, a
// transform the CSS eases). It looks again whenever one of them is added, removed or resized, the
// tile area is resized or a tile's move ends (`transitionend`), at most once a frame. While it is
// dragged it keeps the move it had (so it stays under the pointer) and looks again once it is
// dropped in a corner; never in the floating companion's own window.
//
// Each look also tells where the companion settles (`onSpot`): the overlay's box there, and
// whether the companion is then over a native web view (`data-native-web`, app/web-tile.tsx),
// which draws above all HTML: app/use-companion-dock.ts docks it over the page in a window of its
// own then (lib/companion/dock.ts). Where no dock can be had (`avoidWeb`) the web views are kept
// off like the prompt boxes instead.

import { useEffect, useRef } from "denext";
import {
  type Box,
  dodgeOffset,
  type Offset,
} from "../../lib/companion/dodge.ts";
import { overNativeWeb, webUnder } from "../../lib/companion/dock.ts";

/** What the companion keeps off. */
const AVOID = '[data-part="composer"], [data-companion-avoid]';

/** The native web views (app/web-tile.tsx), drawn above all HTML. */
const WEB = "[data-native-web]";

/** What a look follows: what it keeps off, and the web views. */
const WATCH = `${AVOID}, ${WEB}`;

/** Where the companion settles in its corner (CSS px, the window's client coordinates). */
export interface CompanionSpot {
  /** The corner it was in at this look. */
  readonly corner: string;
  /** The overlay's box (its width, and the corner's edges). */
  readonly overlay: Box;
  /** The companion is over a native web view. */
  readonly overWeb: boolean;
  /** The box of the web view it is over most (the dock keeps inside it), or `null`. */
  readonly web: Box | null;
}

const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
};

/**
 * Where `el` is drawn. A prompt box takes its tile's zoom (CSS `zoom`), and a Chromium before 128
 * (no `currentCSSZoom`) gives a zoomed element's box in its own zoomed px: scaled back here.
 */
const drawnBoxOf = (el: Element): Box => {
  const b = boxOf(el);
  if ("currentCSSZoom" in el) return b;
  const z = parseFloat(getComputedStyle(el).zoom) || 1;
  return z === 1 ? b : {
    left: b.left * z,
    top: b.top * z,
    right: b.right * z,
    bottom: b.bottom * z,
  };
};

const shift = (b: Box, o: Offset): Box => ({
  left: b.left + o.dx,
  top: b.top + o.dy,
  right: b.right + o.dx,
  bottom: b.bottom + o.dy,
});

/** Whether a node added or removed is, or holds, something a look follows. */
const watched = (n: Node): boolean =>
  n instanceof Element && (n.matches(WATCH) || n.querySelector(WATCH) !== null);

/** The move the overlay is set to make now. */
function offsetOf(el: HTMLElement): Offset {
  return {
    dx: parseFloat(el.style.getPropertyValue("--companion-dodge-x")) || 0,
    dy: parseFloat(el.style.getPropertyValue("--companion-dodge-y")) || 0,
  };
}

/** What {@linkcode useCompanionDodge} does beyond the prompt boxes. */
export interface DodgeOptions {
  /** Keep off the native web views too (no dock can be had). */
  readonly avoidWeb?: boolean;
  /** Where the companion settles, at each look. */
  onSpot?(spot: CompanionSpot): void;
}

/**
 * Keep the companion in `overlay` off the prompt boxes while `on` (not `dragging`), and tell
 * where it settles; see the module comment.
 */
export function useCompanionDodge(
  overlay: { readonly current: HTMLElement | null },
  on: boolean,
  dragging: boolean,
  corner: string,
  options: DodgeOptions = {},
): void {
  const spotRef = useRef(options.onSpot);
  spotRef.current = options.onSpot;
  const avoidWeb = options.avoidWeb === true;
  useEffect(() => {
    const el = overlay.current;
    if (!el) return;
    let at = offsetOf(el);
    const set = (o: Offset) => {
      at = o;
      if (o.dx === 0 && o.dy === 0) {
        el.style.removeProperty("--companion-dodge-x");
        el.style.removeProperty("--companion-dodge-y");
        el.removeAttribute("data-dodging");
      } else {
        el.style.setProperty("--companion-dodge-x", `${o.dx}px`);
        el.style.setProperty("--companion-dodge-y", `${o.dy}px`);
        el.setAttribute("data-dodging", "true");
      }
    };
    if (!on) return set({ dx: 0, dy: 0 });
    const area = el.offsetParent;
    if (dragging || !(area instanceof HTMLElement)) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const stage = el.querySelector(".stage");
      if (!stage) return;
      // Where the corner puts it: its box now, less the move it is drawn with (mid-ease, the
      // computed transform is the eased one).
      const shown = getComputedStyle(el).transform;
      const m = shown && shown !== "none"
        ? new DOMMatrixReadOnly(shown)
        : { m41: 0, m42: 0 };
      const drawn: Offset = { dx: m.m41, dy: m.m42 };
      const home = shift(boxOf(stage), { dx: -drawn.dx, dy: -drawn.dy });
      const webs = [...area.querySelectorAll(WEB)].map(boxOf);
      const obstacles = [
        ...[...area.querySelectorAll(AVOID)]
          .filter((n) => !el.contains(n))
          .map(drawnBoxOf),
        ...(avoidWeb ? webs : []),
      ].filter((b) => b.right > b.left && b.bottom > b.top);
      const raw = dodgeOffset(home, obstacles, boxOf(area));
      // Whole pixels, and no move for a pixel or two (the face's own animations nudge its box):
      // a move eases, and a new one each frame would never let it settle.
      const next = { dx: Math.round(raw.dx), dy: Math.round(raw.dy) };
      if (Math.abs(next.dx - at.dx) > 2 || Math.abs(next.dy - at.dy) > 2) {
        set(next);
      }
      spotRef.current?.({
        corner,
        overlay: shift(boxOf(el), {
          dx: at.dx - drawn.dx,
          dy: at.dy - drawn.dy,
        }),
        overWeb: overNativeWeb(shift(home, at), webs),
        web: webUnder(shift(home, at), webs),
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(look);
    };
    const sizes = new ResizeObserver(schedule);
    sizes.observe(area);
    const watch = () =>
      area.querySelectorAll(WATCH).forEach((n) => sizes.observe(n));
    watch();
    const tree = new MutationObserver((records) => {
      if (
        records.some((r) =>
          r.type === "attributes" ||
          [...r.addedNodes].some(watched) || [...r.removedNodes].some(watched)
        )
      ) {
        watch();
        schedule();
      }
    });
    // A web tile's view becomes a native one (`data-native-web`) once its engine is known.
    tree.observe(area, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-native-web"],
    });
    // A tile's move ending (not the companion's own).
    const moved = (e: Event) => {
      if (!(e.target instanceof Node && el.contains(e.target))) schedule();
    };
    area.addEventListener("transitionend", moved);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      tree.disconnect();
      area.removeEventListener("transitionend", moved);
    };
  }, [on, dragging, corner, avoidWeb]);
}
