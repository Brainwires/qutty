/**
 * Ghostty-parity Terminal UX, Visual & Protocol Settings (synced across windows via localStorage).
 *
 * Kept separate from the main workspace reducer to keep settings modular and pure:
 * - Copy-on-select, mouse-hide-while-typing, unfocused-tile dimming opacity
 * - Gated OSC 52 clipboard policy (`write-only` / `allow` / `deny`)
 * - OSC 9;4 progress bars & long-running command completion alert threshold
 * - Zero-config shell integration auto-injection toggle
 * - Terminal background opacity, native macOS window vibrancy, and custom background image
 *
 * Client-safe and pure.
 *
 * @module
 */

import { syncedStore } from "./web/synced.ts";
import type { Osc52Policy } from "./terminal-protocols.ts";

export type BgImageFit = "cover" | "contain" | "fill";

export interface TerminalUxConfig {
  /** Automatically copy terminal selections to clipboard on mouse release. */
  readonly copyOnSelect: boolean;
  /** Hide the mouse pointer over a terminal tile while typing; reveal on mouse move. */
  readonly mouseHideWhileTyping: boolean;
  /** Opacity applied to unfocused terminal tiles (0.5..1.0; 1.0 = no dimming). */
  readonly unfocusedDimOpacity: number;
  /** OSC 52 clipboard access policy (`write-only` default, `allow`, or `deny`). */
  readonly osc52Policy: Osc52Policy;
  /** Render OSC 9;4 progress bars on tile headers and tab chips. */
  readonly progressBarEnabled: boolean;
  /** Seconds before an unfocused shell command triggers a completion notification (0 = off). */
  readonly commandNotifySec: number;
  /** Automatically inject lightweight OSC 133/7 shell hooks for zsh, bash, and fish. */
  readonly shellAutoInject: boolean;
  /** Terminal background opacity (0.45..1.0; 1.0 = opaque). */
  readonly bgOpacity: number;
  /** Enable native behind-window blur / vibrancy on supported platforms (macOS). */
  readonly nativeVibrancy: boolean;
  /** Optional terminal background image URL (`data:image/...` or `file://` / `https://`). */
  readonly bgImageUrl: string;
  /** Opacity of the terminal background image (0.04..0.6). */
  readonly bgImageOpacity: number;
  /** Background image sizing mode. */
  readonly bgImageFit: BgImageFit;
}

export const DEFAULT_TERMINAL_UX: TerminalUxConfig = {
  copyOnSelect: false,
  mouseHideWhileTyping: true,
  unfocusedDimOpacity: 1,
  osc52Policy: "write-only",
  progressBarEnabled: true,
  commandNotifySec: 15,
  shellAutoInject: true,
  bgOpacity: 1,
  nativeVibrancy: false,
  bgImageUrl: "",
  bgImageOpacity: 0.18,
  bgImageFit: "cover",
};

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** Validate a terminal background image URL (only `data:image/`, `https://`, or `http://`). */
export function sanitizeBgImageUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const s = raw.trim().slice(0, 2_000_000);
  if (!s) return "";
  if (
    /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i.test(s)
  ) {
    return s;
  }
  if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
  return "";
}

export function sanitizeTerminalUx(raw: unknown): TerminalUxConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_TERMINAL_UX;
  const o = raw as Record<string, unknown>;
  const osc52Policy: Osc52Policy =
    o.osc52Policy === "allow" || o.osc52Policy === "deny" ||
      o.osc52Policy === "write-only"
      ? o.osc52Policy
      : DEFAULT_TERMINAL_UX.osc52Policy;
  const bgImageFit: BgImageFit =
    o.bgImageFit === "contain" || o.bgImageFit === "fill" ||
      o.bgImageFit === "cover"
      ? o.bgImageFit
      : DEFAULT_TERMINAL_UX.bgImageFit;
  return {
    copyOnSelect: typeof o.copyOnSelect === "boolean"
      ? o.copyOnSelect
      : DEFAULT_TERMINAL_UX.copyOnSelect,
    mouseHideWhileTyping: typeof o.mouseHideWhileTyping === "boolean"
      ? o.mouseHideWhileTyping
      : DEFAULT_TERMINAL_UX.mouseHideWhileTyping,
    unfocusedDimOpacity: clamp(
      o.unfocusedDimOpacity,
      0.5,
      1,
      DEFAULT_TERMINAL_UX.unfocusedDimOpacity,
    ),
    osc52Policy,
    progressBarEnabled: typeof o.progressBarEnabled === "boolean"
      ? o.progressBarEnabled
      : DEFAULT_TERMINAL_UX.progressBarEnabled,
    commandNotifySec: Math.round(
      clamp(o.commandNotifySec, 0, 600, DEFAULT_TERMINAL_UX.commandNotifySec),
    ),
    shellAutoInject: typeof o.shellAutoInject === "boolean"
      ? o.shellAutoInject
      : DEFAULT_TERMINAL_UX.shellAutoInject,
    bgOpacity: clamp(o.bgOpacity, 0.45, 1, DEFAULT_TERMINAL_UX.bgOpacity),
    nativeVibrancy: typeof o.nativeVibrancy === "boolean"
      ? o.nativeVibrancy
      : DEFAULT_TERMINAL_UX.nativeVibrancy,
    bgImageUrl: sanitizeBgImageUrl(o.bgImageUrl),
    bgImageOpacity: clamp(
      o.bgImageOpacity,
      0.04,
      0.6,
      DEFAULT_TERMINAL_UX.bgImageOpacity,
    ),
    bgImageFit,
  };
}

const TERMINAL_UX_STORAGE_KEY = "qutty.terminal-ux.v1";

export const terminalUxStore = syncedStore<TerminalUxConfig>(
  TERMINAL_UX_STORAGE_KEY,
  sanitizeTerminalUx,
);
