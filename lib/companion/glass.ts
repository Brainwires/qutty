/**
 * The blur behind the companion where it is docked over a web page (Settings → Companion → Blur
 * behind the companion over web pages; lib/companion/dock.ts): the native backdrop its dock's
 * window puts behind the page, and the companion's own tint the page lays over it, so the glass
 * reads as the companion's rather than the system's grey.
 *
 * - The backdrop ({@linkcode glassBackdrop}): macOS vibrancy, a heavy material picked by the
 *   theme's scheme (`hud` on a dark theme, `popover` on a light one); on Linux, KWin's blur
 *   (`appCapabilities().windowBlur`; Denext's `"acrylic"` asks the runtime for it); elsewhere none,
 *   and the dock stays the plain transparent window.
 * - The tint ({@linkcode companionGlass}): from the companion's palette, which is the theme's (the
 *   bubble's paper is `--panel`, its wire `--accent`; public/styles.css `.companion-overlay`), so
 *   it follows light and dark and a skin's colours. Set as `--companion-glass` and
 *   `--companion-glass-edge` on the document ({@linkcode applyCompanionGlass}); the glass is the
 *   `[data-part="companion-glass"]` skin part, which a skin may restyle (docs/skins.md).
 *
 * Client-safe and pure.
 *
 * @module
 */

import { type ColorTheme, mixHex, rgbTriplet } from "../workspace/themes.ts";

/** The native backdrop behind a dock's page (`setWindowBackdrop`'s arguments). */
export type GlassBackdrop =
  | { readonly backdrop: "vibrancy"; readonly material: "hud" | "popover" }
  | { readonly backdrop: "acrylic" };

/** What {@linkcode glassBackdrop} reads of `windowCapabilities()` and `appCapabilities()`. */
export interface GlassCaps {
  /** `windowCapabilities().vibrancy`: macOS vibrancy. */
  readonly vibrancy?: unknown;
  /** `appCapabilities().windowBlur`: KWin blurs behind translucent windows (Linux). */
  readonly windowBlur?: unknown;
}

/**
 * The backdrop a dock's window gets on this system, for a theme of `scheme`, or `null` (none: the
 * plain transparent window).
 *
 * - macOS: vibrancy. `hud` on a dark theme: the heaviest, darkest blur AppKit has, made for
 *   panels floating over other content. `popover` on a light one: as heavy a blur, and light
 *   (`hud` stays dark whatever the appearance, which a light tint can't lift).
 * - Linux with KWin's blur: `"acrylic"`, which the runtime turns into KWin's blur behind the
 *   window (its strength is KWin's Blur effect's setting).
 */
export function glassBackdrop(
  caps: GlassCaps | null,
  scheme: ColorTheme["scheme"],
): GlassBackdrop | null {
  if (caps?.vibrancy === true) {
    return {
      backdrop: "vibrancy",
      material: scheme === "dark" ? "hud" : "popover",
    };
  }
  if (caps?.windowBlur === "kwin-x11" || caps?.windowBlur === "kwin-wayland") {
    return { backdrop: "acrylic" };
  }
  return null;
}

/** The companion's tint over the backdrop: CSS colours. */
export interface CompanionGlass {
  /** The fill (`--companion-glass`). */
  readonly tint: string;
  /** The hairline round its edge (`--companion-glass-edge`). */
  readonly edge: string;
}

/** How much of the companion's wire colour is in the tint, and how opaque it is, per scheme. */
const GLASS = {
  dark: { accent: 0.16, alpha: 0.55, edgeAccent: 0.5, edgeAlpha: 0.45 },
  light: { accent: 0.12, alpha: 0.5, edgeAccent: 0.45, edgeAlpha: 0.35 },
} as const;

const HEX = /^#[0-9a-f]{6}$/i;

const rgba = (hex: string, alpha: number) =>
  `rgba(${rgbTriplet(hex)}, ${alpha})`;

/**
 * The companion's tint for `theme`: the bubble's paper (`--panel`) with a little of its wire
 * (`--accent`) in it, half see-through so the blur shows; its edge a hairline nearer the wire.
 * Dark themes take a little more of both, so the glass reads over bright pages. A token that is
 * not `#rrggbb` (a broken skin) falls back to the companion's own teal on paper.
 *
 * @param tint The look's own colour (lib/companion/looks.ts `BuiltinLook.tint`: Bubbles' blue,
 *   Mooey's pink), in place of the theme's accent; none (Cutie, a user look): the accent.
 */
export function companionGlass(
  theme: Pick<ColorTheme, "scheme" | "chrome">,
  tint?: string | null,
): CompanionGlass {
  const g = GLASS[theme.scheme];
  const panel = HEX.test(theme.chrome["--panel"])
    ? theme.chrome["--panel"]
    : "#ffffff";
  const accent = tint && HEX.test(tint)
    ? tint
    : HEX.test(theme.chrome["--accent"])
    ? theme.chrome["--accent"]
    : "#17a08a";
  return {
    tint: rgba(mixHex(accent, panel, g.accent), g.alpha),
    edge: rgba(mixHex(accent, panel, g.edgeAccent), g.edgeAlpha),
  };
}

/** What {@linkcode applyCompanionGlass} needs of the document element (a stub in tests). */
export interface GlassTarget {
  style: { setProperty(name: string, value: string): void };
}

/** Put the tint on the document element: `--companion-glass`, `--companion-glass-edge`. */
export function applyCompanionGlass(
  el: GlassTarget,
  glass: CompanionGlass,
): void {
  el.style.setProperty("--companion-glass", glass.tint);
  el.style.setProperty("--companion-glass-edge", glass.edge);
}
