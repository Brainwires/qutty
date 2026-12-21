// The glass card behind the companion where it is docked over a web page (Settings → Companion →
// Glass card behind the companion over web pages; lib/companion/glass.ts): the dock's page
// (app/companion/floating-companion.tsx with `dock`) draws a rounded card in CSS behind the
// companion, its buttons, and its bubble or chat box while one shows (`[data-part="companion-glass"]`),
// and has its window fitted to it (desktop/companion-dock.ts `fit`).
//
// The page's CSS can't blur the web page: that is drawn by another window, which
// `backdrop-filter` doesn't see. So the card is a tint opaque enough to stand on its own. Its box
// is measured here: round what the page draws (lib/companion/dock.ts `dockCardBox`), as
// `left` / `width` / `height` and `bottom` (`top` in a top corner) on the card, so it stays put as
// the window grows from its corner. The window is cut to the card from the companion's corner,
// with `DOCK_SHADOW_PAD` round it so the card's shadow isn't clipped, and to 1 x 1 while the dock
// is hidden; the page lays the companion out at the dock's whole width meanwhile
// (`--dock-frame-width`), `--dock-pad` + `DOCK_FIT_PAD` in from the window's corner edges, so
// cutting the window never reflows it. Outside the card the window stays fully transparent and
// lets clicks through (app/companion/use-floating-window.ts; the card itself catches them).
//
// A native backdrop under the card (macOS vibrancy): without the two options below the runtime
// draws it inactive (the dock's window is never key) and square, a flat dark rectangle. It is put
// on only where `windowCapabilities()` reports both of lib/companion/glass.ts's `VIBRANCY_STATE_CAP` and
// `VIBRANCY_CORNER_RADIUS_CAP` (Denext's `vibrancyState` and `vibrancyCornerRadius`: runtime
// 3.0.0-denext.38 and later), and the Denext the page runs passes them on (`GLASS_DENEXT`, 4.25.0;
// `VERSION` from `denext`): then it is put on once, when the dock's page is ready (and again when the setting changes),
// never as the dock shows and hides, kept active and rounded like the card, with no shadow room
// (the material covers the whole window, so the card then fills it). In order: the window is
// fitted first, then the backdrop put on; off, the backdrop goes first, then the window covers the
// dock again. A theme of the other scheme changes only the material. No timer anywhere.

import { useEffect, useLayoutEffect, useRef, useState, VERSION } from "denext";
import {
  setWindowBackdrop,
  type WindowBackdropOptions,
  windowCapabilities,
} from "denext/desktop/window";
import {
  type CompanionDockState,
  DOCK_FIT_PAD,
  DOCK_SHADOW_PAD,
  type DockBox,
  dockCardBox,
  dockCardRadius,
  type DockFitExtent,
  dockFitExtent,
  type DockSize,
} from "../../lib/companion/dock.ts";
import {
  type GlassBackdrop,
  glassBackdrop,
  type GlassCaps,
  glassCapsOf,
} from "../../lib/companion/glass.ts";
import type { CompanionCorner } from "../../lib/companion/protocol.ts";
import type { ColorTheme } from "../../lib/workspace/themes.ts";
import type { PtyBackend } from "../../lib/pty-client.ts";
import { DRAGGING, followLayout } from "./use-floating-window.ts";

/** The custom property the dock's overlay takes its width from while its window is fitted. */
const FRAME_WIDTH = "--dock-frame-width";
/** The room the fitted window has round the card (its drop shadow). */
const PAD = "--dock-pad";
/** Horizontal offset of the card's left edge from the overlay's left edge (trimmed by the fitted window). */
const DX = "--dock-dx";
/** Outward vertical bleed of the card past the overlay's corner edge (matches inline glass card). */
const BLEED = "--dock-bleed";
/** The most the card's corners may be rounded for its size (lib/companion/dock.ts). */
const RADIUS_CAP = "--dock-card-radius-cap";

/** The card's attribute once it is laid out (unseen before). */
const PLACED = "data-placed";

/** The card's element under the page's root. */
const CARD = '[data-part="companion-glass"]';

/** The overlay's parts that draw: its children (not the card itself), the stage's own. */
function drawnParts(overlay: Element): Element[] {
  return [...overlay.children].flatMap((e) =>
    e.tagName === "STYLE" || e.getAttribute("data-part") === "companion-glass"
      ? []
      : e.classList.contains("stage")
      ? [...e.children]
      : [e]
  );
}

/** Whether `e` shows anything (an empty bubble slot keeps a few pixels of padding, but no card). */
function showsSomething(e: Element): boolean {
  return e.childElementCount > 0 ||
    (e.textContent ?? "").trim() !== "" ||
    e.classList.contains("companion-status");
}

/**
 * Resting bounds of `.companion-bead` inside `squash`, computed from each leaf SVG shape's local
 * `getBBox()` mapped through the SVG's `viewBox`. Immune to CSS transforms/animations on the head
 * or ears (head tilt `rotate: 8deg`, Puppy/Kitten ear wiggles, hop, stretch, listening scale), so
 * the glass card never flickers in width while the companion animates.
 */
function restingBeadBox(
  squash: Element,
  origin: { left: number; top: number },
): DockBox | null {
  const svg = squash.querySelector<SVGSVGElement>("svg.companion-avatar");
  const bead = squash.querySelector<SVGGraphicsElement>(".companion-bead");
  if (!svg || !bead) return null;
  const sr = svg.getBoundingClientRect();
  const vb = svg.viewBox?.baseVal;
  if (
    !vb || vb.width <= 0 || vb.height <= 0 || sr.width <= 0 || sr.height <= 0
  ) {
    const r = bead.getBoundingClientRect();
    return {
      left: r.left - origin.left,
      top: r.top - origin.top,
      right: r.right - origin.left,
      bottom: r.bottom - origin.top,
    };
  }
  const leaves = bead.matches("path, circle, ellipse, rect, polygon, polyline")
    ? [bead]
    : [
      ...bead.querySelectorAll<SVGGraphicsElement>(
        "path, circle, ellipse, rect, polygon, polyline",
      ),
    ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const leaf of leaves) {
    if (leaf.closest("defs, clipPath")) continue;
    try {
      const b = leaf.getBBox();
      if (b.width <= 0 && b.height <= 0) continue;
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.width);
      maxY = Math.max(maxY, b.y + b.height);
    } catch { /* unrendered shape */ }
  }
  if (!Number.isFinite(minX)) return null;
  const sx = sr.width / vb.width;
  const sy = sr.height / vb.height;
  return {
    left: sr.left + (minX - vb.x) * sx - origin.left,
    top: sr.top + (minY - vb.y) * sy - origin.top,
    right: sr.left + (maxX - vb.x) * sx - origin.left,
    bottom: sr.top + (maxY - vb.y) * sy - origin.top,
  };
}

/**
 * Boxes of the overlay's drawn parts, optionally shifted by `origin` (for in-window overlay-local
 * placement). Also includes the resting SVG `.companion-bead` bounds inside `.squash` so looks
 * with wide ears, horns, or whiskers extending past the SVG viewBox (Puppy, Mooey, Kitten) stay
 * inside the card without flickering during head/ear animations.
 */
function partBoxes(
  overlay: Element,
  origin: { left: number; top: number } = { left: 0, top: 0 },
): DockBox[] {
  const toBox = (r: DOMRect): DockBox => ({
    left: r.left - origin.left,
    top: r.top - origin.top,
    right: r.right - origin.left,
    bottom: r.bottom - origin.top,
  });
  const boxes: DockBox[] = [];
  for (const e of drawnParts(overlay).filter(showsSomething)) {
    const r = toBox(e.getBoundingClientRect());
    if (e.classList.contains("squash")) {
      boxes.push({
        left: r.left - 8,
        top: r.top - 4,
        right: r.right,
        bottom: r.bottom,
      });
      const beadBox = restingBeadBox(e, origin);
      if (beadBox) {
        boxes.push({
          left: beadBox.left - 8,
          top: beadBox.top - 4,
          right: beadBox.right,
          bottom: beadBox.bottom,
        });
      }
    } else if (e.classList.contains("companion-card-rail")) {
      boxes.push({
        left: r.left,
        top: r.top - 4,
        right: r.right + 6,
        bottom: r.bottom,
      });
    } else {
      boxes.push(r);
    }
  }
  return boxes;
}

/** What the page under `root` draws now, in overlay-local CSS px (same origin as `useInlineGlass`). */
function measure(
  root: Element,
): {
  view: DockBox;
  overlay: DOMRect;
  parts: DockBox[];
} | null {
  const overlay = root.querySelector(".companion-overlay");
  if (!overlay) return null;
  const doc = root.ownerDocument.documentElement;
  const o = overlay.getBoundingClientRect();
  return {
    view: { left: 0, top: 0, right: doc.clientWidth, bottom: doc.clientHeight },
    overlay: o,
    parts: partBoxes(overlay, o),
  };
}

/** How much of the dock's rectangle the page under `root` draws now (lib/companion/dock.ts). */
function drawnExtent(
  root: Element,
  corner: CompanionCorner,
  frame: DockSize,
): DockFitExtent | null {
  const m = measure(root);
  return m ? dockFitExtent(m.overlay.height, m.parts, corner, frame) : null;
}

/** Apply `extent`'s overlay positioning offsets on `root` so the card aligns flush with the fitted window. */
function applyExtentVars(root: HTMLElement, extent: DockFitExtent): void {
  root.style.setProperty(DX, `${extent.dx ?? 0}px`);
  root.style.setProperty(BLEED, `${extent.bleed ?? DOCK_FIT_PAD}px`);
}

/**
 * Lay the card under `root` round what the page draws (`native`: it fills the window, under the
 * backdrop, and the CSS does that).
 */
function placeCard(
  root: Element,
  corner: CompanionCorner,
  native: boolean,
): void {
  const card = root.querySelector<HTMLElement>(CARD);
  if (!card) return;
  const m = native ? null : measure(root);
  const box = m ? dockCardBox(m.parts) : null;
  const s = card.style;
  if (!box || !m) {
    for (const p of ["left", "top", "bottom", "width", "height"]) {
      s.removeProperty(p);
    }
    s.removeProperty(RADIUS_CAP);
    card.removeAttribute(PLACED);
    return;
  }
  const left = m.overlay.left + box.left;
  const top = m.overlay.top + box.top;
  const bottom = m.overlay.top + box.bottom;
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  s.left = `${left}px`;
  s.width = `${width}px`;
  s.height = `${height}px`;
  if (corner.startsWith("top")) {
    s.top = `${top - m.view.top}px`;
    s.removeProperty("bottom");
  } else {
    s.bottom = `${m.view.bottom - bottom}px`;
    s.removeProperty("top");
  }
  s.setProperty(RADIUS_CAP, `${dockCardRadius(width, height)}px`);
  card.setAttribute(PLACED, "true");
}

/** `setWindowBackdrop`'s options for `plan`. */
function backdropOptions(plan: GlassBackdrop): WindowBackdropOptions {
  return {
    material: plan.material,
    state: plan.state,
    cornerRadius: plan.cornerRadius,
  };
}

export interface UseDockGlassOptions {
  /** The page's root (the floating companion's). */
  root: { readonly current: HTMLElement | null };
  backend: PtyBackend | null;
  /** This page is a dock. */
  dock: boolean;
  /** The dock's state, from the hub. */
  state: CompanionDockState | null;
  /** Incremented on each `shown: true` hub event so batched hide→show still re-fits the window. */
  shownSeq?: number;
  /** Settings → Companion → Glass card behind the companion over web pages. */
  enabled: boolean;
  /** The theme's scheme: the macOS material (lib/companion/glass.ts `glassBackdrop`). */
  scheme: ColorTheme["scheme"];
}

export interface DockGlass {
  /** The window is fitted to the card: lay the overlay out at the dock's width, inset. */
  fit: boolean;
  /** Draw the card. */
  glass: boolean;
  /** A native backdrop is behind the page: the card fills the window over it. */
  native: boolean;
}

/** The glass card behind a dock's companion; see the module comment. */
export function useDockGlass(opts: UseDockGlassOptions): DockGlass {
  const { root, backend, dock, state, shownSeq = 0, enabled, scheme } = opts;
  const [caps, setCaps] = useState<GlassCaps | null>(null);
  const [native, setNative] = useState(false);
  /** The runtime said no to the backdrop: the card alone from now. */
  const [refused, setRefused] = useState(false);
  /** The window's steps, one after another (fit, backdrop on, material, off). */
  const chain = useRef<Promise<void>>(Promise.resolve());
  const run = (step: () => Promise<void>) => {
    chain.current = chain.current.then(step).catch((e) =>
      console.warn("companion: could not change the glass behind it", e)
    );
  };

  // What this system has (asked once, in a dock).
  useEffect(() => {
    if (!dock) return;
    let live = true;
    windowCapabilities().then(
      (w) => live && setCaps(glassCapsOf(w)),
      () => {/* off desktop: no backdrop */},
    );
    return () => {
      live = false;
    };
  }, [dock]);

  const frame = state?.frame ?? null;
  const card = dock && enabled && backend !== null && state?.ready === true &&
    frame !== null;
  const plan = card && !refused ? glassBackdrop(caps, scheme, VERSION) : null;
  const kind = plan?.backdrop ?? null;
  const material = plan?.material ?? null;
  // Room for the card's shadow, but none under a backdrop (the material fills the window).
  const pad = kind ? 0 : DOCK_SHADOW_PAD;
  const latest = useRef({ material, corner: state?.corner, frame, pad, plan });
  latest.current = { material, corner: state?.corner, frame, pad, plan };
  const shown = state?.shown === true;
  const shownRef = useRef(shown);
  shownRef.current = shown;

  // The overlay keeps the dock's whole width while the window is cut to the card's exact bounds.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    if (card && frame) {
      el.style.setProperty(FRAME_WIDTH, `${frame.width}px`);
      el.style.setProperty(PAD, `${pad}px`);
      if (!el.style.getPropertyValue(BLEED)) {
        el.style.setProperty(BLEED, `${DOCK_FIT_PAD}px`);
      }
    } else {
      el.style.removeProperty(FRAME_WIDTH);
      el.style.removeProperty(PAD);
      el.style.removeProperty(DX);
      el.style.removeProperty(BLEED);
    }
  }, [card, frame?.width, pad]);

  // On: fit the window to the card, then (where the runtime can) put the backdrop behind it. Off
  // (the setting, the page going): the backdrop first, then the whole dock again.
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (!card || !backend) return;
    let on = false;
    run(async () => {
      const { corner, frame: f, pad: p, plan: b } = latest.current;
      const el = root.current;
      const extent = shownRef.current && el && corner && f
        ? drawnExtent(el, corner, f)
        : null;
      if (el && extent) applyExtentVars(el, extent);
      await backend.companionDockFit(
        extent ? { fit: true, extent, pad: p } : { fit: true, pad: p },
      );
      if (!kind || !b) return;
      on = await setWindowBackdrop(kind, backdropOptions(b));
      if (!on) {
        setRefused(true);
        return;
      }
      applied.current = b.material;
      setNative(true);
    });
    return () => {
      setNative(false);
      run(async () => {
        if (on) {
          applied.current = null;
          await setWindowBackdrop("none");
        }
        await backend.companionDockFit({ fit: false });
      });
    };
  }, [card, kind, backend]);

  // A theme of the other scheme: the other material (the backdrop stays).
  useEffect(() => {
    const b = latest.current.plan;
    if (!native || !material || !b) return;
    run(async () => {
      if (applied.current === null || applied.current === material) return;
      if (await setWindowBackdrop("vibrancy", backdropOptions(b))) {
        applied.current = material;
      }
    });
  }, [native, material]);

  // Shown: the card laid round what is drawn and the window fitted to it, again as it changes.
  // Hidden, the hub has cut the window.
  const corner = state?.corner;
  useEffect(() => {
    const el = root.current;
    if (!card || !shown || !backend || !el || !corner || !frame) return;
    let last = "";
    return followLayout(
      el,
      () => {
        const overlay = el.querySelector(".companion-overlay");
        return overlay ? [overlay, ...drawnParts(overlay)] : [];
      },
      () => {
        // The window follows the pointer while its companion is dragged: a fit or offset change
        // would shift the companion under the pointer. The drag's end looks again.
        if (el.querySelector(`.companion-overlay[${DRAGGING}]`)) {
          placeCard(el, corner, native);
          return;
        }
        const extent = drawnExtent(el, corner, frame);
        if (extent) applyExtentVars(el, extent);
        placeCard(el, corner, native);
        const key = extent
          ? `${extent.dx ?? 0},${
            extent.bleed ?? 0
          },${extent.width}x${extent.height}+${pad}`
          : "";
        const shrunk = globalThis.innerWidth <= 2 ||
          globalThis.innerHeight <= 2;
        if (key === last && !shrunk) return;
        last = key;
        backend.companionDockFit(
          extent ? { fit: true, extent, pad } : { fit: true, pad },
        ).catch(() => {});
      },
    );
  }, [
    card,
    shown,
    shownSeq,
    backend,
    corner,
    frame?.width,
    frame?.height,
    pad,
    native,
  ]);

  return { fit: card, glass: card, native };
}

/**
 * Lay the in-window glass card (`cardRef`) round what `overlayRef` draws (relative to the overlay,
 * so dragging and dodging move both together). Keeps the same look as the web-tile dock's card.
 */
export function useInlineGlass(
  overlayRef: { readonly current: HTMLElement | null },
  cardRef: { readonly current: HTMLElement | null },
  enabled: boolean,
): void {
  useEffect(() => {
    const overlay = overlayRef.current;
    const card = cardRef.current;
    if (!enabled || !overlay || !card) return;
    const place = () => {
      const o = overlay.getBoundingClientRect();
      const box = dockCardBox(partBoxes(overlay, o));
      const s = card.style;
      if (!box) {
        for (const p of ["left", "top", "width", "height"]) {
          s.removeProperty(p);
        }
        s.removeProperty(RADIUS_CAP);
        card.removeAttribute(PLACED);
        return;
      }
      const width = box.right - box.left;
      const height = box.bottom - box.top;
      s.left = `${box.left}px`;
      s.top = `${box.top}px`;
      s.width = `${width}px`;
      s.height = `${height}px`;
      s.setProperty(RADIUS_CAP, `${dockCardRadius(width, height)}px`);
      card.setAttribute(PLACED, "true");
    };
    return followLayout(
      overlay,
      () => [overlay, ...drawnParts(overlay)],
      place,
    );
  }, [enabled]);
}
