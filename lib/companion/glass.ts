/**
 * The glass card behind the companion where it is docked over a web page (Settings → Companion →
 * Glass card behind the companion over web pages; lib/companion/dock.ts): a rounded card the dock's
 * page draws in CSS behind the companion, its buttons, and its bubble or chat box, in the
 * companion's own colours, so it reads on a pure white page and on a dark one alike.
 *
 * - The card ({@linkcode companionGlass}): its fill from the companion's palette, which is the
 *   theme's (the bubble's paper is `--panel`, its wire `--accent`; public/styles.css
 *   `.companion-overlay`), or the look's own colour. A light theme gets a light, nearly opaque
 *   frosted card, a dark theme a dark one; both with a sheen from the top (the glass's highlight),
 *   a hairline edge and a soft drop shadow. Set as `--companion-glass`, `--companion-glass-edge`,
 *   `--companion-glass-sheen` and `--companion-glass-shadow` on the document
 *   ({@linkcode applyCompanionGlass}); the card is the `[data-part="companion-glass"]` skin part,
 *   which a skin may restyle (docs/skins.md). The page's CSS can't blur the web page (another
 *   window draws it; `backdrop-filter` sees nothing behind the dock's window), so the card is
 *   opaque enough to stand without a blur.
 * - A native backdrop under it ({@linkcode glassBackdrop}): macOS vibrancy, only where the
 *   runtime can keep the material active and round its corners ({@linkcode VIBRANCY_STATE_CAP}
 *   and {@linkcode VIBRANCY_CORNER_RADIUS_CAP} both reported by `windowCapabilities()`: the pinned
 *   runtime 3.0.0-denext.39 does on macOS with WKWebView, nowhere else), and only with a Denext
 *   whose `setWindowBackdrop` passes `state` and `cornerRadius` on ({@linkcode GLASS_DENEXT}).
 *   Without either, the runtime draws its material inactive (the dock's window is never key) and
 *   square-cornered, a flat dark rectangle, so the CSS card stands alone.
 *
 * Client-safe and pure.
 *
 * @module
 */

import { type ColorTheme, mixHex, rgbTriplet } from "../workspace/themes.ts";
import { DOCK_CARD_RADIUS } from "./dock.ts";

/**
 * The `windowCapabilities()` flag that says `setWindowBackdrop("vibrancy", { state })` can keep
 * the material active in a window that is never key. Denext's name for it (Denext 4.25, honoured
 * on the runtime's 3.0.0-denext.38 and later); read structurally, so an older Denext's
 * capabilities, without it, read as absent. Update it here if Denext renames it.
 */
export const VIBRANCY_STATE_CAP = "vibrancyState";

/**
 * The `windowCapabilities()` flag that says `setWindowBackdrop("vibrancy", { cornerRadius })`
 * rounds the material's corners. Denext's name for it, as {@linkcode VIBRANCY_STATE_CAP}.
 */
export const VIBRANCY_CORNER_RADIUS_CAP = "vibrancyCornerRadius";

/**
 * The first Denext whose `setWindowBackdrop("vibrancy", …)` passes `state` and `cornerRadius` on
 * to the runtime (4.24's took `material` only, and dropped the rest).
 */
export const GLASS_DENEXT = "4.25.0";

/**
 * Whether Denext `version` (`VERSION` from `denext`) is `min` or later: `major.minor.patch`
 * compared as numbers; a pre-release (`4.25.0-rc.1`) is before its release, and a version that
 * can't be read is not later.
 */
export function denextAtLeast(version: string, min: string): boolean {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(v.trim());
    return m ? { n: [+m[1], +m[2], +m[3]], pre: m[4] !== undefined } : null;
  };
  const a = parse(version);
  const b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a.n[i] !== b.n[i]) return a.n[i] > b.n[i];
  }
  return !a.pre || b.pre;
}

/** The native backdrop behind a dock's page (`setWindowBackdrop`'s arguments). */
export interface GlassBackdrop {
  readonly backdrop: "vibrancy";
  readonly material: "hud" | "popover";
  /** Kept active whether or not the window is key (the dock's never is). */
  readonly state: "active";
  /** The material's corners, as round as the card's (CSS px). */
  readonly cornerRadius: number;
}

/** What {@linkcode glassBackdrop} reads of `windowCapabilities()`. */
export interface GlassCaps {
  /** `windowCapabilities().vibrancy`: macOS vibrancy. */
  readonly vibrancy?: unknown;
  /** `windowCapabilities()[VIBRANCY_STATE_CAP]`. */
  readonly [VIBRANCY_STATE_CAP]?: unknown;
  /** `windowCapabilities()[VIBRANCY_CORNER_RADIUS_CAP]`. */
  readonly [VIBRANCY_CORNER_RADIUS_CAP]?: unknown;
}

/** The slice of `windowCapabilities()` the glass reads, from whatever the runtime reports. */
export function glassCapsOf(caps: unknown): GlassCaps {
  const c = (caps ?? {}) as Record<string, unknown>;
  return {
    vibrancy: c.vibrancy,
    [VIBRANCY_STATE_CAP]: c[VIBRANCY_STATE_CAP],
    [VIBRANCY_CORNER_RADIUS_CAP]: c[VIBRANCY_CORNER_RADIUS_CAP],
  };
}

/**
 * The native backdrop a dock's window gets on this system, for a theme of `scheme`, or `null`
 * (none: the CSS card alone, in the plain transparent window).
 *
 * Only macOS vibrancy, and only where the runtime reports all three of `vibrancy`,
 * {@linkcode VIBRANCY_STATE_CAP} and {@linkcode VIBRANCY_CORNER_RADIUS_CAP}, and Denext `denext`
 * passes the last two on ({@linkcode GLASS_DENEXT} or later): then a heavy material picked by the
 * scheme (`hud` on a dark theme, `popover` on a light one), kept active, its corners as round as
 * the card's. The pinned runtime (3.0.0-denext.39) reports all three on macOS with WKWebView;
 * Windows, Linux and macOS with CEF report none, so there this is `null`.
 *
 * @param denext The Denext the page runs (`VERSION` from `denext`).
 */
export function glassBackdrop(
  caps: GlassCaps | null,
  scheme: ColorTheme["scheme"],
  denext: string,
): GlassBackdrop | null {
  if (
    caps?.vibrancy !== true || caps[VIBRANCY_STATE_CAP] !== true ||
    caps[VIBRANCY_CORNER_RADIUS_CAP] !== true ||
    !denextAtLeast(denext, GLASS_DENEXT)
  ) {
    return null;
  }
  return {
    backdrop: "vibrancy",
    material: scheme === "dark" ? "hud" : "popover",
    state: "active",
    cornerRadius: DOCK_CARD_RADIUS,
  };
}

/** The companion's glass card: CSS values. */
export interface CompanionGlass {
  /** The fill (`--companion-glass`). */
  readonly tint: string;
  /** The hairline round its edge (`--companion-glass-edge`). */
  readonly edge: string;
  /** The highlight from its top, over the fill (`--companion-glass-sheen`, a CSS image). */
  readonly sheen: string;
  /** Its drop shadow and inner top highlight (`--companion-glass-shadow`, a `box-shadow`). */
  readonly shadow: string;
}

/**
 * Per scheme: how much of the companion's wire colour is in the fill and how opaque it is; the
 * edge's colour (`edgeTo`: what the wire is mixed with) and opacity; the sheen's and the shadow's.
 * The shadows reach at most 12px past the card (lib/companion/dock.ts `DOCK_SHADOW_PAD`).
 */
const GLASS = {
  dark: {
    accent: 0.14,
    alpha: 0.62,
    edgeAccent: 0.3,
    edgeTo: "#ffffff",
    edgeAlpha: 0.22,
    sheen:
      "linear-gradient(180deg, rgba(255, 255, 255, 0.1) 0%, rgba(255, 255, 255, 0) 45%)",
    shadow:
      "inset 0 1px 0 rgba(255, 255, 255, 0.1), 0 5px 10px -3px rgba(0, 0, 0, 0.45), 0 1px 3px rgba(0, 0, 0, 0.3)",
  },
  light: {
    accent: 0.1,
    alpha: 0.74,
    edgeAccent: 0.45,
    edgeTo: null,
    edgeAlpha: 0.4,
    sheen:
      "linear-gradient(180deg, rgba(255, 255, 255, 0.6) 0%, rgba(255, 255, 255, 0) 45%)",
    shadow:
      "inset 0 1px 0 rgba(255, 255, 255, 0.7), 0 5px 10px -3px rgba(0, 0, 0, 0.22), 0 1px 3px rgba(0, 0, 0, 0.1)",
  },
} as const;

const HEX = /^#[0-9a-f]{6}$/i;

const rgba = (hex: string, alpha: number) =>
  `rgba(${rgbTriplet(hex)}, ${alpha})`;

/**
 * The companion's glass card for `theme`: the bubble's paper (`--panel`) with a little of its wire
 * (`--accent`) in it; on a light theme a light card, 74% opaque, on a dark theme a dark one, 62%;
 * its edge a hairline (nearer the wire on a light theme, a faint light rim on a dark one), a sheen
 * from the top and a soft shadow. A token that is not `#rrggbb` (a broken skin) falls back to the
 * companion's own teal on paper.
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
    edge: rgba(mixHex(accent, g.edgeTo ?? panel, g.edgeAccent), g.edgeAlpha),
    sheen: g.sheen,
    shadow: g.shadow,
  };
}

/** What {@linkcode applyCompanionGlass} needs of the document element (a stub in tests). */
export interface GlassTarget {
  style: { setProperty(name: string, value: string): void };
}

/**
 * Put the card's look on the document element: `--companion-glass`, `--companion-glass-edge`,
 * `--companion-glass-sheen`, `--companion-glass-shadow`.
 */
export function applyCompanionGlass(
  el: GlassTarget,
  glass: CompanionGlass,
): void {
  el.style.setProperty("--companion-glass", glass.tint);
  el.style.setProperty("--companion-glass-edge", glass.edge);
  el.style.setProperty("--companion-glass-sheen", glass.sheen);
  el.style.setProperty("--companion-glass-shadow", glass.shadow);
}
