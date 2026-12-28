/**
 * Universal Chrome-style background tab preloading helpers.
 *
 * When the user opens a link in a background tab ("Open Link in New Tab", Cmd/Ctrl-click,
 * middle-click), native desktop engines preload the page hidden (`visible: false`,
 * `document.visibilityState === "hidden"`, `document.hasFocus() === false`) so its real `<title>`,
 * favicon, and DOM are ready for an instant 0ms switch — while suspending/muting media playback
 * natively at the engine level until the tab is first activated. Zero site-specific hacks.
 *
 * Pure and client-safe (tests/web_background_tab_test.ts).
 *
 * @module
 */

/** Minimal capability slice needed to decide whether background tabs can preload natively. */
export interface BackgroundPreloadEngineCaps {
  engine: string;
}

/** Minimal native capability slice needed to decide whether `setSuspended(true)` is safe during load. */
export interface BackgroundSuspendCaps {
  suspend?: boolean;
  engines?: readonly string[];
}

/**
 * Whether this engine can preload background tabs hidden with native mute/visibility control.
 *
 * - Native desktop web views (`WKWebView`, `WebView2`, `WebKitGTK`, `CEF`) support `visible: false`
 *   and native mute/media suspension, so background tabs preload silently and appear instantaneously
 *   on first activation.
 * - Sandboxed cross-origin `<iframe>` views have no native audio/visibility suspension, so they
 *   stay unmounted until focused.
 */
export function shouldPreloadBackgroundTab(
  caps: BackgroundPreloadEngineCaps,
): boolean {
  return caps.engine === "native";
}

/**
 * Whether `setSuspended(true)` should be applied immediately while a background tab is preloading.
 *
 * - macOS `WKWebView`: `setSuspended(true)` sets `view.hidden = YES` and calls Apple's native
 *   `[WKWebView setAllMediaPlaybackSuspended:YES]`, suspending all `<video>`/`<audio>` playback
 *   while allowing HTML, DOM, `<title>`, and favicon loading to complete in the background.
 * - Linux `WebKitGTK`: `setSuspended(true)` hides the widget and mutes it natively while loading
 *   continues in the background.
 * - Windows `WebView2`: `ICoreWebView2_3::TrySuspend()` freezes the entire renderer process (which
 *   would halt initial page load), while `visible: false` already enforces Chromium's native hidden
 *   visibility state and autoplay deferral, so we use `visible: false` + `setMuted(true)` there.
 */
export function shouldSuspendBackgroundPreload(
  caps: BackgroundSuspendCaps,
): boolean {
  if (caps.suspend !== true) return false;
  if (Array.isArray(caps.engines) && caps.engines.includes("webview2")) {
    return false;
  }
  return true;
}

/**
 * Universal W3C HTMLMediaElement defense-in-depth script: pauses any `<audio>` or `<video>` element
 * that managed to start playing while a tab is still pre-activation in the background.
 * Zero site-specific selectors or heuristics.
 */
export const BACKGROUND_PAUSE_MEDIA_SCRIPT: string = `(() => {
  try {
    let paused = 0;
    for (const el of document.querySelectorAll("audio, video")) {
      if (!el.paused && !el.ended) {
        try { el.pause(); paused++; } catch (_) {}
      }
    }
    return paused;
  } catch (_) {
    return 0;
  }
})()`;
