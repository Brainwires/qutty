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
 * that managed to start playing while a tab is still pre-activation in the background, tagging it
 * so first activation can seamlessly resume the deferred playback (matching Chromium's built-in
 * background-tab autoplay deferral). Zero site-specific selectors or heuristics.
 */
export const BACKGROUND_PAUSE_MEDIA_SCRIPT: string = `(() => {
  try {
    let paused = 0;
    const walk = (root, depth) => {
      if (!root || depth > 4 || typeof root.querySelectorAll !== "function") return;
      const list = root.querySelectorAll("*");
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (el.tagName === "AUDIO" || el.tagName === "VIDEO") {
          if (!el.paused && !el.ended) {
            try {
              if (el.dataset) el.dataset.quttyBgDeferredPlay = "1";
              el.pause();
              paused++;
            } catch (_) {}
          }
        }
        if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
        if (el.tagName === "IFRAME") {
          try {
            if (el.contentDocument) walk(el.contentDocument, depth + 1);
          } catch (_) {}
        }
      }
    };
    walk(document, 0);
    return paused;
  } catch (_) {
    return 0;
  }
})()`;

/**
 * Universal W3C HTMLMediaElement resume script evaluated once when a background-opened tab is
 * activated for the very first time (never for startup-restored tabs).
 *
 * Mirrors Chromium's built-in autoplay deferral: resumes any media element whose playback was
 * deferred while the tab preloaded hidden (either tagged by {@linkcode BACKGROUND_PAUSE_MEDIA_SCRIPT}
 * or held back natively by `WKWebView`'s `setAllMediaPlaybackSuspended`), without touching
 * already-playing or ended media. Zero site-specific selectors or hacks.
 */
export const BACKGROUND_RESUME_DEFERRED_MEDIA_SCRIPT: string = `(() => {
  try {
    const media = [];
    const walk = (root, depth) => {
      if (!root || depth > 4 || typeof root.querySelectorAll !== "function") return;
      const list = root.querySelectorAll("*");
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (el.tagName === "AUDIO" || el.tagName === "VIDEO") {
          media.push(el);
        }
        if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
        if (el.tagName === "IFRAME") {
          try {
            if (el.contentDocument) walk(el.contentDocument, depth + 1);
          } catch (_) {}
        }
      }
    };
    walk(document, 0);
    let resumed = 0;
    for (let i = 0; i < media.length; i++) {
      const el = media[i];
      if (el.dataset && el.dataset.quttyBgDeferredPlay === "1") {
        try { delete el.dataset.quttyBgDeferredPlay; } catch (_) {}
        if (el.paused && !el.ended && typeof el.play === "function") {
          try { void el.play().catch(() => {}); resumed++; } catch (_) {}
        }
      }
    }
    if (resumed > 0) return resumed;
    // On engines with native media suspension (e.g. WKWebView setAllMediaPlaybackSuspended),
    // the browser suspended initial playback before JS paused it. Resume the primary visible
    // video/audio whose initial playback was deferred (at start, ready, not ended).
    for (let i = 0; i < media.length; i++) {
      const el = media[i];
      if (!el.paused || el.ended) continue;
      if (typeof el.play !== "function") continue;
      const hasSrc = Boolean(el.currentSrc || el.src);
      const ready = typeof el.readyState === "number" ? el.readyState : 0;
      if (!hasSrc && ready < 1) continue;
      const wantsAutoplay = el.autoplay === true ||
        (el.tagName === "VIDEO" && ready >= 1 && (el.currentTime || 0) < 0.5);
      if (!wantsAutoplay) continue;
      if (el.tagName === "VIDEO" && typeof el.getBoundingClientRect === "function") {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
      }
      try {
        void el.play().catch(() => {});
        resumed++;
        break;
      } catch (_) {}
    }
    return resumed;
  } catch (_) {
    return 0;
  }
})()`;
