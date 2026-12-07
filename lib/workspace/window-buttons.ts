/**
 * Where the macOS window buttons (the traffic lights) sit so they line up with the switcher bar:
 * with the bar on top, macOS would keep them at its own fixed spot near the window's top edge
 * while the bar grows with the interface size, so they drift above the chips' middle. The close
 * button's top-left corner, in points, is placed so the buttons' middle is the bar's middle.
 *
 * Pure (tests/window_buttons_test.ts); app/workspace.tsx applies it with Denext's
 * `setWindowButtonPosition`, and `null` (the bar not on top, not macOS) puts macOS's own back.
 *
 * @module
 */

/** The traffic lights' height in points (the 14pt buttons of a standard title bar). */
export const WINDOW_BUTTON_H = 14;

/** Their inset from the window's left edge, in points (as in a standard title bar). */
export const WINDOW_BUTTON_X = 12;

/** Where the buttons go for a bar `barH` px tall at `position`, or `null` for macOS's own spot. */
export function windowButtonPosition(
  mac: boolean,
  position: string,
  barH: number,
): { x: number; y: number } | null {
  if (!mac || position !== "top" || !Number.isFinite(barH) || barH <= 0) {
    return null;
  }
  return {
    x: WINDOW_BUTTON_X,
    y: Math.max(0, Math.round((barH - WINDOW_BUTTON_H) / 2)),
  };
}
