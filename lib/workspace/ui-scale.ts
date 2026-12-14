/**
 * The app chrome's one size: Settings → Appearance → Interface size (Compact, Default, Large,
 * Larger), times the system's text size while "Follow system text size" is on
 * (lib/workspace/os-a11y.ts). The result is `--ui-scale` on <html>, which every px of the chrome
 * in public/styles.css (and the Classic skin) is a multiple of: the switcher bar and its chips,
 * tile headers, toolbar buttons, menus, the Settings dialog, a web tile's address field and
 * bookmarks bar, the Agents panel. Not the terminal's font (Settings → Font) and not the agent
 * chat's text (Settings → Appearance → Chat text, `--chat-size`), which have their own sizes.
 *
 * Scale 1 is Default (13px tile header text, a 32px tile header); Compact is a little tighter,
 * Large (1.2×) and Larger (1.4×) genuinely roomier and easier to read. The system's text size
 * counts for half (macOS's largest text, 124%, adds 12%), so a big system setting enlarges the
 * chrome without doubling up with a step. The sizes the layout code measures by are rounded to
 * whole px here ({@linkcode uiMetrics}) and set on <html> beside the scale, so the CSS and the
 * geometry (lib/layout/scale.ts, lib/workspace/freeform.ts) agree.
 *
 * @module
 */

/** Settings → Appearance → Interface size. */
export type UiSize = "compact" | "default" | "large" | "larger";

/** Every interface size, smallest first (the order the settings panel lists them). */
export const UI_SIZES: readonly UiSize[] = [
  "compact",
  "default",
  "large",
  "larger",
];

/** Each size's scale, 1 being Default (the chrome's px in styles.css). */
export const UI_SIZE_SCALE: Readonly<Record<UiSize, number>> = Object.freeze({
  compact: 0.9,
  default: 1,
  large: 1.2,
  larger: 1.4,
});

/** The scale's bounds once the system text size is applied. */
export const UI_SCALE_RANGE = { min: 0.85, max: 2.2 } as const;

/** The chrome's px at scale 1 (public/styles.css). */
export const BASE_METRICS = Object.freeze({
  /** `.tile-head` (its 1px rule included). */
  headH: 32,
  /** The switcher bar on the top or bottom edge. */
  barH: 38,
  /** The switcher bar on the left or right edge. */
  barW: 216,
});

/** The rounded px the layout code measures by, for one scale. */
export interface UiMetrics {
  scale: number;
  headH: number;
  barH: number;
  barW: number;
}

/** Whether `v` is an interface size. */
export function isUiSize(v: unknown): v is UiSize {
  return typeof v === "string" && (UI_SIZES as readonly string[]).includes(v);
}

/**
 * The chrome's scale: the size's step, times half the system text size's change
 * (`systemTextScale`, 1 the default; 1.24 counts as 1.12) when following it, clamped to {@linkcode UI_SCALE_RANGE} and rounded to 1/1000.
 */
export function uiScale(
  size: UiSize,
  follow: boolean,
  systemTextScale: number | null,
): number {
  const step = UI_SIZE_SCALE[size] ?? UI_SIZE_SCALE.default;
  const sys = follow && typeof systemTextScale === "number" &&
      Number.isFinite(systemTextScale) && systemTextScale > 0
    ? 1 + (systemTextScale - 1) / 2
    : 1;
  const s = Math.min(
    UI_SCALE_RANGE.max,
    Math.max(UI_SCALE_RANGE.min, step * sys),
  );
  return Math.round(s * 1000) / 1000;
}

/** The layout sizes at `scale`, in whole px. */
export function uiMetrics(scale: number): UiMetrics {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    scale: s,
    headH: Math.round(BASE_METRICS.headH * s),
    barH: Math.round(BASE_METRICS.barH * s),
    barW: Math.round(BASE_METRICS.barW * s),
  };
}

/** The Default size's metrics (what styles.css paints before the app has set its own). */
export const DEFAULT_UI_METRICS: Readonly<UiMetrics> = Object.freeze(
  uiMetrics(UI_SIZE_SCALE.default),
);

/** The custom properties the app sets on <html> for `m`. */
export function uiScaleProperties(m: UiMetrics): Record<string, string> {
  return {
    "--ui-scale": String(m.scale),
    "--tile-head-h": `${m.headH}px`,
    "--bar-h": `${m.barH}px`,
    "--bar-w": `${m.barW}px`,
  };
}
