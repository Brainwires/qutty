/**
 * CSS compatibility shim for macOS `WKWebView` child web views.
 *
 * Why this exists:
 * - Modern web apps (starting with YouTube's "Search or ask a question" `yt-searchbox`
 *   `<textarea name="search_query" role="combobox">`) use single-line `24px`-tall `<textarea>`
 *   elements styled for Chromium/Blink. At non-100% `pageZoom` (e.g. `125%`) or on focus,
 *   macOS `WKWebView`'s subpixel layout overflows `scrollHeight` by ~1px and triggers both
 *   horizontal and vertical scrollbars, clipping half the text inside the input.
 * - Additionally, YouTube's dark theme (`html[dark][darker-dark-theme]`) omits CSS
 *   `color-scheme: dark`, causing `WKWebView` to paint bright white light-mode scrollbar
 *   tracks and native controls over dark pages.
 *
 * Fix:
 * - On `WKWebView` (when `caps.evaluate` is true), Qutty injects a tiny idempotent
 *   `<style id="__qutty_wkwebview_compat">` (with `adoptedStyleSheets` fallback if a page's
 *   `style-src` CSP blocks inline `<style>`) via the isolated `laufey-webview` content world:
 *   1. Hides scrollbars & horizontal overflow on YouTube's search `<textarea>` and on single-line
 *      `textarea[role="combobox"]` / `textarea[rows="1"]` inputs (vertical wheel/keyboard
 *      scrolling still works when multi-line text is entered).
 *   2. Sets `color-scheme: dark` on YouTube's dark-mode root (`html[dark][darker-dark-theme]`).
 *
 * Client-safe, pure strings & helpers, no runtime APIs.
 *
 * @module
 */

/** Minimal capability slice needed to decide whether to install the WKWebView CSS compat shim. */
export interface WkWebViewCompatCaps {
  evaluate?: boolean;
  engines?: readonly string[];
}

/** Whether this native engine runs on macOS `WKWebView` and supports isolated-world `evaluate`. */
export function usesWkWebViewCompatShim(caps: WkWebViewCompatCaps): boolean {
  return caps.evaluate === true &&
    Array.isArray(caps.engines) && caps.engines.includes("wkwebview");
}

/** DOM element id of the injected `<style>` tag. */
export const WKWEBVIEW_COMPAT_STYLE_ID = "__qutty_wkwebview_compat";

/** CSS rules injected into macOS `WKWebView` child web views. */
export const WKWEBVIEW_COMPAT_CSS: string = [
  // YouTube's "Search or ask a question" single-line <textarea> (and focused/zoomed states)
  `yt-searchbox textarea,`,
  `textarea.ytSearchboxComponentInput,`,
  `textarea[name="search_query"][role="combobox"] {`,
  `  scrollbar-width: none !important;`,
  `  overflow-x: hidden !important;`,
  `}`,
  `yt-searchbox textarea::-webkit-scrollbar,`,
  `textarea.ytSearchboxComponentInput::-webkit-scrollbar,`,
  `textarea[name="search_query"][role="combobox"]::-webkit-scrollbar {`,
  `  display: none !important;`,
  `  width: 0 !important;`,
  `  height: 0 !important;`,
  `}`,
  // Single-line combobox / rows="1" auto-growing prompt <textarea>s affected by WKWebView zoom overflow
  `textarea[role="combobox"],`,
  `textarea[rows="1"] {`,
  `  scrollbar-width: none;`,
  `}`,
  `textarea[role="combobox"]::-webkit-scrollbar,`,
  `textarea[rows="1"]::-webkit-scrollbar {`,
  `  display: none;`,
  `  width: 0;`,
  `  height: 0;`,
  `}`,
  // YouTube & YouTube Music popup/context menus & horizontal chip bars:
  // macOS classic 15px scrollbars cause circular horizontal+vertical overflow on tightly-sized
  // dropdowns that assume Chromium's 0px overlay scrollbars.
  `ytmusic-popup-container tp-yt-iron-dropdown,`,
  `ytmusic-popup-container tp-yt-iron-dropdown *,`,
  `ytd-popup-container tp-yt-iron-dropdown,`,
  `ytd-popup-container tp-yt-iron-dropdown *,`,
  `ytmusic-menu-popup-renderer,`,
  `ytmusic-menu-popup-renderer *,`,
  `ytd-menu-popup-renderer,`,
  `ytd-menu-popup-renderer *,`,
  `yt-sheet-view-model,`,
  `yt-list-view-model,`,
  `.ytp-popup.ytp-contextmenu,`,
  `.ytp-popup.ytp-contextmenu .ytp-panel,`,
  `.ytp-popup.ytp-contextmenu .ytp-panel-menu,`,
  `ytmusic-chip-cloud-renderer,`,
  `ytmusic-chip-cloud-renderer *,`,
  `yt-chip-cloud-renderer,`,
  `yt-chip-cloud-renderer * {`,
  `  scrollbar-width: none !important;`,
  `}`,
  `ytmusic-popup-container tp-yt-iron-dropdown::-webkit-scrollbar,`,
  `ytmusic-popup-container tp-yt-iron-dropdown *::-webkit-scrollbar,`,
  `ytd-popup-container tp-yt-iron-dropdown::-webkit-scrollbar,`,
  `ytd-popup-container tp-yt-iron-dropdown *::-webkit-scrollbar,`,
  `ytmusic-menu-popup-renderer::-webkit-scrollbar,`,
  `ytmusic-menu-popup-renderer *::-webkit-scrollbar,`,
  `ytd-menu-popup-renderer::-webkit-scrollbar,`,
  `ytd-menu-popup-renderer *::-webkit-scrollbar,`,
  `yt-sheet-view-model::-webkit-scrollbar,`,
  `yt-list-view-model::-webkit-scrollbar,`,
  `.ytp-popup.ytp-contextmenu::-webkit-scrollbar,`,
  `.ytp-popup.ytp-contextmenu .ytp-panel::-webkit-scrollbar,`,
  `.ytp-popup.ytp-contextmenu .ytp-panel-menu::-webkit-scrollbar,`,
  `ytmusic-chip-cloud-renderer::-webkit-scrollbar,`,
  `ytmusic-chip-cloud-renderer *::-webkit-scrollbar,`,
  `yt-chip-cloud-renderer::-webkit-scrollbar,`,
  `yt-chip-cloud-renderer *::-webkit-scrollbar {`,
  `  display: none !important;`,
  `  width: 0 !important;`,
  `  height: 0 !important;`,
  `}`,
  // YouTube & YouTube Music dark mode omit `color-scheme: dark`, making WKWebView scrollbars bright white
  `html[dark][darker-dark-theme],`,
  `html[dark],`,
  `html:has(ytmusic-app) {`,
  `  color-scheme: dark;`,
  `}`,
  // Suppress macOS WKWebView VisionKit Live Text overlay on paused <video> elements (especially
  // after Picture-in-Picture closes) so native "Copy Image / Share Image..." overlays never
  // hijack player controls or right-click menus while keeping normal page text selectable.
  `video,`,
  `video::-webkit-media-controls,`,
  `video::-webkit-media-controls-panel {`,
  `  -webkit-user-select: none !important;`,
  `  user-select: none !important;`,
  `  -webkit-touch-callout: none !important;`,
  `}`,
].join("\n");

const VIDEO_LAYER_REFRESH_SNIPPET = `
  const refreshVideoLayers = () => {
    const videos = [];
    const walk = (root) => {
      if (!root || typeof root.querySelectorAll !== "function") return;
      const list = root.querySelectorAll("*");
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (el.tagName === "VIDEO") videos.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
        if (el.tagName === "IFRAME") {
          try {
            if (el.contentDocument) walk(el.contentDocument);
          } catch (_) {}
        }
      }
    };
    walk(document);
    let refreshed = 0;
    for (let i = 0; i < videos.length; i++) {
      const v = videos[i];
      try {
        if (
          v.webkitPresentationMode === "picture-in-picture" &&
          typeof v.webkitSetPresentationMode === "function"
        ) {
          v.webkitSetPresentationMode("inline");
        }
      } catch (_) {}
      try {
        const prevTransform = v.style ? v.style.transform : "";
        const prevWillChange = v.style ? v.style.willChange : "";
        if (v.style) {
          v.style.willChange = "transform";
          v.style.transform = prevTransform
            ? prevTransform + " translateZ(0)"
            : "translateZ(0)";
          void v.offsetHeight;
          const restore = () => {
            try {
              v.style.transform = prevTransform;
              v.style.willChange = prevWillChange;
            } catch (_) {}
          };
          if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(restore);
          } else {
            restore();
          }
        }
        refreshed++;
      } catch (_) {}
    }
    try {
      const sel = typeof window.getSelection === "function"
        ? window.getSelection()
        : null;
      if (sel && sel.rangeCount > 0) {
        const anchor = sel.anchorNode;
        const el = anchor && anchor.nodeType === 1
          ? anchor
          : anchor && anchor.parentElement;
        if (!el || (typeof el.closest === "function" && el.closest("video, .html5-video-player"))) {
          sel.removeAllRanges();
        }
      }
    } catch (_) {}
    return refreshed;
  };
`;

/**
 * Classic synchronous script evaluated after Picture-in-Picture exits on macOS `WKWebView`
 * (especially when returning to a web tile that was hidden while PiP closed) to clear stuck
 * VisionKit/Live Text overlays and force WebKit's compositing & hit-test layer back inline.
 */
export const WKWEBVIEW_POST_PIP_RECOVERY_SCRIPT: string = `(() => {
${VIDEO_LAYER_REFRESH_SNIPPET}
  return refreshVideoLayers();
})()`;

/**
 * Classic synchronous script (compatible with WebKit's CSP-bypassing isolated `laufey-webview`
 * content world) that installs {@linkcode WKWEBVIEW_COMPAT_CSS} and the PiP-exit video layer
 * recovery listener once per document.
 */
export const WKWEBVIEW_COMPAT_INSTALL_SCRIPT: string = `(() => {
  const ID = ${JSON.stringify(WKWEBVIEW_COMPAT_STYLE_ID)};
  const CSS = ${JSON.stringify(WKWEBVIEW_COMPAT_CSS)};
  const root = document.documentElement;
  const installPipHook = () => {
    if (!root || !root.dataset || root.dataset.quttyPipRecoveryInstalled === "1") return;
    if (typeof document.addEventListener !== "function") return;
    root.dataset.quttyPipRecoveryInstalled = "1";
${VIDEO_LAYER_REFRESH_SNIPPET}
    let pendingVisibleRefresh = false;
    const onPipExit = () => {
      if (document.visibilityState === "hidden") {
        pendingVisibleRefresh = true;
        return;
      }
      refreshVideoLayers();
      if (typeof setTimeout === "function") setTimeout(refreshVideoLayers, 120);
    };
    document.addEventListener("leavepictureinpicture", onPipExit, true);
    document.addEventListener("webkitpresentationmodechanged", (e) => {
      const target = e && e.target;
      if (
        target && target.tagName === "VIDEO" &&
        target.webkitPresentationMode !== "picture-in-picture"
      ) {
        onPipExit();
      }
    }, true);
    document.addEventListener("visibilitychange", () => {
      if (pendingVisibleRefresh && document.visibilityState === "visible") {
        pendingVisibleRefresh = false;
        refreshVideoLayers();
        if (typeof setTimeout === "function") setTimeout(refreshVideoLayers, 120);
      }
    }, true);
  };
  installPipHook();
  if (document.getElementById(ID) || root?.dataset?.quttyWkCompatAdopted === "1") return true;
  const host = document.head || root;
  if (!host) return false;
  try {
    const s = document.createElement("style");
    s.id = ID;
    s.textContent = CSS;
    host.appendChild(s);
    if (s.sheet) return true;
    s.remove();
  } catch (_) {}
  try {
    if (typeof CSSStyleSheet === "function" && Array.isArray(document.adoptedStyleSheets)) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      if (root?.dataset) root.dataset.quttyWkCompatAdopted = "1";
      return true;
    }
  } catch (_) {}
  return false;
})()`;
