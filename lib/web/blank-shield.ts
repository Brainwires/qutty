/**
 * Blank-canvas flash shield for embedded native web views (`WKWebView`, `WebView2`, `WebKitGTK`).
 *
 * Why this exists:
 * - Native web views allocate an opaque white default canvas before a document paints its first
 *   frame, both on initial mount (startup / waking a deferred tab / opening a new URL) and briefly
 *   between cross-document navigations when the engine clears the previous document.
 * - In dark mode, exposing that unrendered white canvas creates a jarring bright-white flash over
 *   Qutty's dark `.web-body` surface.
 *
 * How it works:
 * - A native view mounts hidden (`visible: false`) in phase `"initial"`, letting Qutty's dark/light
 *   `.web-body` canvas stand in cleanly until the page reaches `"interactive"`, `"complete"`, or
 *   `"failed"` (or hits a bounded safety timeout so slow/streaming pages never stall).
 * - After the first paint (`"shown"`), SPA `pushState` navigations and `#hash` jumps never hide the
 *   view. Only real cross-document transitions (explicit navigation/reload, or a `url` commit while
 *   `loading`) briefly shield the blank gap (`"navigating"`) until `"interactive"` / `"complete"` /
 *   `"failed"` or a short safety timeout.
 *
 * Client-safe, pure state machine; no DOM or runtime APIs.
 *
 * @module
 */

import type { WebLoadState } from "./engine.ts";

/** Maximum time (ms) to keep a native view hidden during its initial load before showing progressively. */
export const BLANK_SHIELD_INITIAL_TIMEOUT_MS = 2000;

/** Fast initial timeout (ms) when the engine sets a native dark/light `backgroundColor` directly on the webview. */
export const BLANK_SHIELD_NATIVE_BG_INITIAL_TIMEOUT_MS = 550;

/** Short grace window (ms) after `"interactive"` (DOMContentLoaded) so stylesheets & first paint commit before reveal. */
export const BLANK_SHIELD_POST_INTERACTIVE_MS = 450;

/** Maximum time (ms) to keep a native view hidden during a cross-document navigation transition. */
export const BLANK_SHIELD_NAV_TIMEOUT_MS = 750;

/** Current blank-canvas shield phase. */
export type BlankShieldPhase =
  | "initial"
  | "interactive"
  | "navigating"
  | "shown";

/** Pure state of one native web tile's blank-canvas shield. */
export interface BlankShieldState {
  phase: BlankShieldPhase;
  loading: boolean;
  url: string;
  /** True when the native runtime initializes the webview with matching dark/light `backgroundColor`. */
  nativeBackground?: boolean;
}

/** Input events driving {@linkcode reduceBlankShield}. */
export type BlankShieldEvent =
  | { type: "load"; state: WebLoadState; url?: string }
  | { type: "url"; url: string }
  | { type: "navigate"; targetUrl?: string; reload?: boolean }
  | { type: "timeout" };

/**
 * Default initial background color for a newly instanced web view:
 * pure black in dark mode, pure white in light mode.
 */
export function initialWebViewBackgroundColor(
  isDark: boolean,
): "#000000" | "#ffffff" {
  return isDark ? "#000000" : "#ffffff";
}

/** Whether `url` is empty or the transient pre-commit `about:blank` placeholder document. */
export function isBlankDocumentUrl(url: string | undefined): boolean {
  const trimmed = url?.trim().toLowerCase() ?? "";
  return trimmed === "" || trimmed === "about:blank";
}

/** Strip the `#hash` fragment from a URL for same-document comparison. */
function stripHash(raw: string): string {
  const hash = raw.indexOf("#");
  return hash >= 0 ? raw.slice(0, hash) : raw;
}

/** Whether `a` and `b` point to the same document (differing at most by `#hash` fragment). */
export function isSameDocumentUrl(a: string, b: string): boolean {
  if (!a || !b) return false;
  return stripHash(a) === stripHash(b);
}

/** Create the initial shield state for a newly mounted native web view. */
export function createBlankShield(
  initialUrl: string,
  nativeBackground = false,
): BlankShieldState {
  return {
    phase: "initial",
    loading: true,
    url: initialUrl,
    ...(nativeBackground ? { nativeBackground: true } : {}),
  };
}

/** Whether the native view should stay hidden behind Qutty's blank canvas right now. */
export function isBlankShieldActive(state: BlankShieldState): boolean {
  return state.phase !== "shown";
}

/** Safety timeout (ms) for the current shield phase, or `null` when shown. */
export function blankShieldTimeoutMs(state: BlankShieldState): number | null {
  if (state.phase === "initial") {
    return state.nativeBackground
      ? BLANK_SHIELD_NATIVE_BG_INITIAL_TIMEOUT_MS
      : BLANK_SHIELD_INITIAL_TIMEOUT_MS;
  }
  if (state.phase === "interactive") return BLANK_SHIELD_POST_INTERACTIVE_MS;
  if (state.phase === "navigating") return BLANK_SHIELD_NAV_TIMEOUT_MS;
  return null;
}

/** Pure transition function for {@linkcode BlankShieldState}. */
export function reduceBlankShield(
  state: BlankShieldState,
  event: BlankShieldEvent,
): BlankShieldState {
  const nativeBg = state.nativeBackground === true;
  switch (event.type) {
    case "load": {
      const nextUrl = event.url && !isBlankDocumentUrl(event.url)
        ? event.url
        : state.url;
      if (event.state === "loading") {
        if (state.loading && nextUrl === state.url) return state;
        return { ...state, loading: true, url: nextUrl };
      }
      // Never drop the initial shield for a transient empty / `about:blank` pre-commit frame
      // reported right after `createWebView()` before the real URL commits.
      if (
        state.phase === "initial" &&
        event.state !== "failed" &&
        event.url !== undefined &&
        isBlankDocumentUrl(event.url)
      ) {
        return state;
      }
      // On `"interactive"` (DOMContentLoaded): when the native webview already matches the OS
      // dark/light canvas via `backgroundColor`, reveal immediately for Chrome-speed progressive
      // paint; otherwise hold briefly while CSS & first paint commit.
      if (event.state === "interactive") {
        if (state.phase === "shown") {
          return nextUrl === state.url ? state : { ...state, url: nextUrl };
        }
        if (nativeBg) {
          return { ...state, phase: "shown", loading: true, url: nextUrl };
        }
        return { ...state, phase: "interactive", loading: true, url: nextUrl };
      }
      // `"complete"` or `"failed"`: the document has finished painting (or failed) — reveal it.
      if (
        state.phase === "shown" && !state.loading && nextUrl === state.url
      ) {
        return state;
      }
      return { ...state, phase: "shown", loading: false, url: nextUrl };
    }
    case "navigate": {
      const target = event.targetUrl ?? state.url;
      const crossDoc = event.reload === true || !event.targetUrl ||
        !isSameDocumentUrl(state.url, event.targetUrl);
      if (!crossDoc) return state;
      if (state.phase === "initial") {
        return { ...state, phase: "initial", loading: true, url: target };
      }
      return { ...state, phase: "navigating", loading: true, url: target };
    }
    case "url": {
      if (isBlankDocumentUrl(event.url)) return state;
      if (
        state.loading &&
        state.phase === "shown" &&
        !isSameDocumentUrl(state.url, event.url)
      ) {
        return { phase: "navigating", loading: true, url: event.url };
      }
      if (event.url === state.url) return state;
      return { ...state, url: event.url };
    }
    case "timeout": {
      if (state.phase === "shown") return state;
      return { ...state, phase: "shown" };
    }
  }
}
