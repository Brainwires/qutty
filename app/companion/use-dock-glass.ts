// The blur behind the companion where it is docked over a web page (Settings → Companion → Blur
// behind the companion over web pages; lib/companion/glass.ts): the dock's page
// (app/companion/floating-companion.tsx with `dock`) puts a native backdrop behind itself and has
// its window fitted to what it shows (desktop/companion-dock.ts `fit`).
//
// The page's CSS can't blur the web page: that is drawn by another window. So the dock's own
// window gets the backdrop (`setWindowBackdrop`: macOS vibrancy; on Linux, KWin's blur), which
// covers the whole window. To keep it from showing as a frosted rectangle, the window is cut to
// what the page draws (the companion and its buttons, growing to the bubble or the chat box while
// one shows) from the companion's corner, and to 1 x 1 while the dock is hidden; the page lays the
// companion out at the dock's whole width meanwhile (`--dock-frame-width`), so cutting the window
// never reflows it. The companion's tint and rounded edge are the glass element over the
// backdrop (`[data-part="companion-glass"]`).
//
// Turning the backdrop on and off: once, when the dock's page is ready (and again when the setting
// changes), never as the dock shows and hides. On macOS putting vibrancy on or off moves the web
// view into or out of an effect view, so it is not done on every show; hiding cuts the window to
// 1 x 1 instead (desktop/companion-dock.ts), and moving or resizing a window never takes the
// keyboard. In order: the window is fitted first, then the backdrop put on (no frame of a
// full-size frosted window); off, the backdrop goes first, then the window covers the dock again.
// A theme of the other scheme changes only the material. No timer anywhere.

import { useEffect, useLayoutEffect, useRef, useState } from "denext";
import { setWindowBackdrop, windowCapabilities } from "denext/desktop/window";
import { appCapabilities } from "denext/desktop/app";
import {
  type CompanionDockState,
  type DockBox,
  dockFitExtent,
  type DockSize,
} from "../../lib/companion/dock.ts";
import { glassBackdrop, type GlassCaps } from "../../lib/companion/glass.ts";
import type { CompanionCorner } from "../../lib/companion/protocol.ts";
import type { ColorTheme } from "../../lib/workspace/themes.ts";
import type { PtyBackend } from "../../lib/pty-client.ts";
import { followLayout } from "./use-floating-window.ts";

/** The custom property the dock's overlay takes its width from while its window is fitted. */
const FRAME_WIDTH = "--dock-frame-width";

const boxOf = (r: DOMRect): DockBox => ({
  left: r.left,
  top: r.top,
  right: r.right,
  bottom: r.bottom,
});

/** The overlay's parts that draw: its children, the stage's own (the companion, its buttons). */
function drawnParts(overlay: Element): Element[] {
  return [...overlay.children].flatMap((e) =>
    e.tagName === "STYLE"
      ? []
      : e.classList.contains("stage")
      ? [...e.children]
      : [e]
  );
}

/** How much of the dock's rectangle the page under `root` draws now (lib/companion/dock.ts). */
function drawnExtent(
  root: Element,
  corner: CompanionCorner,
  frame: DockSize,
): DockSize | null {
  const overlay = root.querySelector(".companion-overlay");
  if (!overlay) return null;
  return dockFitExtent(
    boxOf(overlay.getBoundingClientRect()),
    drawnParts(overlay).map((e) => boxOf(e.getBoundingClientRect())),
    corner,
    frame,
  );
}

export interface UseDockGlassOptions {
  /** The page's root (the floating companion's). */
  root: { readonly current: HTMLElement | null };
  backend: PtyBackend | null;
  /** This page is a dock. */
  dock: boolean;
  /** The dock's state, from the hub. */
  state: CompanionDockState | null;
  /** Settings → Companion → Blur behind the companion over web pages. */
  enabled: boolean;
  /** The theme's scheme: the macOS material (lib/companion/glass.ts `glassBackdrop`). */
  scheme: ColorTheme["scheme"];
}

export interface DockGlass {
  /** The window is fitted to what the page draws: lay the overlay out at the dock's width. */
  fit: boolean;
  /** The backdrop is behind the page: draw the companion's tint over it. */
  glass: boolean;
}

/** The blur behind a dock's companion; see the module comment. */
export function useDockGlass(opts: UseDockGlassOptions): DockGlass {
  const { root, backend, dock, state, enabled, scheme } = opts;
  const [caps, setCaps] = useState<GlassCaps | null>(null);
  const [glass, setGlass] = useState(false);
  /** The backdrop's steps, one after another (on, material, off). */
  const chain = useRef<Promise<void>>(Promise.resolve());
  const run = (step: () => Promise<void>) => {
    chain.current = chain.current.then(step).catch((e) =>
      console.warn("companion: could not change the blur behind it", e)
    );
  };

  // What this system has (asked once, in a dock).
  useEffect(() => {
    if (!dock) return;
    let live = true;
    Promise.all([
      windowCapabilities(),
      appCapabilities().catch(() => null),
    ]).then(
      ([w, a]) =>
        live && setCaps({ vibrancy: w.vibrancy, windowBlur: a?.windowBlur }),
      () => {/* off desktop: no backdrop */},
    );
    return () => {
      live = false;
    };
  }, [dock]);

  const plan = glassBackdrop(caps, scheme);
  const frame = state?.frame ?? null;
  const kind = dock && enabled && backend && state?.ready && frame
    ? plan?.backdrop ?? null
    : null;
  const material = plan?.backdrop === "vibrancy" ? plan.material : null;
  const latest = useRef({ material, corner: state?.corner, frame });
  latest.current = { material, corner: state?.corner, frame };
  const shown = state?.shown === true;
  const shownRef = useRef(shown);
  shownRef.current = shown;

  // The overlay keeps the dock's whole width while the window is cut to less of it.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    if (kind && frame) el.style.setProperty(FRAME_WIDTH, `${frame.width}px`);
    else el.style.removeProperty(FRAME_WIDTH);
  }, [kind, frame?.width]);

  // On: fit the window to what is drawn, then put the backdrop behind it. Off (the setting, the
  // page going): the backdrop first, then the whole dock again.
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (!kind || !backend) return;
    let on = false;
    run(async () => {
      const { corner, frame: f } = latest.current;
      const el = root.current;
      const extent = shownRef.current && el && corner && f
        ? drawnExtent(el, corner, f)
        : null;
      await backend.companionDockFit(
        extent ? { fit: true, extent } : { fit: true },
      );
      const m = latest.current.material;
      on = await setWindowBackdrop(kind, m ? { material: m } : {});
      if (!on) {
        await backend.companionDockFit({ fit: false });
        return;
      }
      applied.current = m;
      setGlass(true);
    });
    return () => {
      setGlass(false);
      run(async () => {
        if (!on) return;
        applied.current = null;
        await setWindowBackdrop("none");
        await backend.companionDockFit({ fit: false });
      });
    };
  }, [kind, backend]);

  // A theme of the other scheme: the other material (the backdrop stays).
  useEffect(() => {
    if (!glass || !material) return;
    run(async () => {
      if (applied.current === null || applied.current === material) return;
      if (await setWindowBackdrop("vibrancy", { material })) {
        applied.current = material;
      }
    });
  }, [glass, material]);

  // Shown: fitted to what is drawn, again as it changes. Hidden, the hub has cut the window.
  const corner = state?.corner;
  useEffect(() => {
    const el = root.current;
    if (!glass || !shown || !backend || !el || !corner || !frame) return;
    let last = "";
    return followLayout(
      el,
      () => {
        const overlay = el.querySelector(".companion-overlay");
        return overlay ? [overlay, ...drawnParts(overlay)] : [];
      },
      () => {
        const extent = drawnExtent(el, corner, frame);
        const key = extent ? `${extent.width}x${extent.height}` : "";
        if (key === last) return;
        last = key;
        backend.companionDockFit(extent ? { fit: true, extent } : { fit: true })
          .catch(() => {});
      },
    );
  }, [glass, shown, backend, corner, frame?.width, frame?.height]);

  return { fit: kind !== null, glass };
}
