// The app chrome's size and the OS accessibility settings it follows (lib/workspace/ui-scale.ts,
// lib/workspace/os-a11y.ts), applied to <html>:
//
// - `--ui-scale` and the whole-px sizes the layout code measures by (`--tile-head-h`, `--bar-h`,
//   `--bar-w`), from Settings → Appearance → Interface size, times the system text size while
//   "Follow system text size" is on; `data-ui-size` names the size;
// - `data-contrast="more"` while the OS asks for more contrast (the `prefers-contrast: more`
//   media query, or the backend's reading where the web view does not report it), and
//   `data-transparency="reduce"` likewise for reduced transparency. public/styles.css strengthens
//   the chrome's lines and text, and makes its translucent surfaces opaque, under them. Forced
//   colours (Windows high contrast) is CSS's own `forced-colors: active`.
//
// The backend is read at load and whenever the window gains focus (the OS settings are changed
// in another app, which takes the focus away); the media queries have change listeners. Nothing
// polls.

import { useEffect, useLayoutEffect, useState } from "denext";
import type { PtyBackend } from "../lib/pty-client.ts";
import { type OsA11y, UNKNOWN_A11Y } from "../lib/workspace/os-a11y.ts";
import {
  DEFAULT_UI_METRICS,
  type UiMetrics,
  uiMetrics,
  uiScale,
  uiScaleProperties,
  type UiSize,
} from "../lib/workspace/ui-scale.ts";

/** The metrics last applied to <html>: what the layout hooks measure the chrome by. */
let live: UiMetrics = { ...DEFAULT_UI_METRICS };

/** The chrome's current metrics (a tile header's height, the bar's), as last applied. */
export function liveUiMetrics(): UiMetrics {
  return live;
}

function useMediaQuery(query: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = globalThis.matchMedia?.(query);
    if (!mq) return;
    setOn(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setOn(e.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [query]);
  return on;
}

export interface UiScaleState {
  metrics: UiMetrics;
  /** The OS's reading (all `null` in a browser or before the first answer). */
  os: OsA11y;
  /** More contrast, from the media query or the OS. */
  highContrast: boolean;
  /** Reduced transparency, from the media query or the OS. */
  reduceTransparency: boolean;
}

export function useUiScale(opts: {
  backend: PtyBackend | null;
  size: UiSize;
  follow: boolean;
}): UiScaleState {
  const { backend, size, follow } = opts;
  const [os, setOs] = useState<OsA11y>({ ...UNKNOWN_A11Y });

  useEffect(() => {
    if (!backend?.osA11y) return;
    let alive = true;
    const read = () => {
      backend.osA11y().then((r) => {
        if (!alive) return;
        setOs((prev) =>
          prev.textScale === r.textScale &&
            prev.highContrast === r.highContrast &&
            prev.reduceTransparency === r.reduceTransparency &&
            prev.reduceMotion === r.reduceMotion
            ? prev
            : r
        );
      }, () => {});
    };
    read();
    globalThis.addEventListener("focus", read);
    return () => {
      alive = false;
      globalThis.removeEventListener("focus", read);
    };
  }, [backend]);

  const mqContrast = useMediaQuery("(prefers-contrast: more)");
  const mqTransparency = useMediaQuery(
    "(prefers-reduced-transparency: reduce)",
  );
  const highContrast = mqContrast || os.highContrast === true;
  const reduceTransparency = mqTransparency || os.reduceTransparency === true;

  const scale = uiScale(size, follow, os.textScale);
  const metrics = uiMetrics(scale);
  const { headH, barH, barW } = metrics;

  // A layout effect, so the sizes are in place before the first paint after a change.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const m = { scale, headH, barH, barW };
    for (const [k, v] of Object.entries(uiScaleProperties(m))) {
      root.style.setProperty(k, v);
    }
    root.dataset.uiSize = size;
    live = m;
  }, [scale, headH, barH, barW, size]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (highContrast) root.dataset.contrast = "more";
    else delete root.dataset.contrast;
    if (reduceTransparency) root.dataset.transparency = "reduce";
    else delete root.dataset.transparency;
  }, [highContrast, reduceTransparency]);

  return { metrics, os, highContrast, reduceTransparency };
}
