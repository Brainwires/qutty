/**
 * Page-first `contextmenu` shim for macOS `WKWebView` child web views.
 *
 * Why this exists:
 * - On Chromium/CEF, WebView2, and WebKitGTK, the engine only fires the embedder's `context-menu`
 *   event AFTER the page's DOM `contextmenu` handlers run with `defaultPrevented === false`.
 *   That gives sites like YouTube, Google Docs, Figma, and Notion the first right-click to open
 *   their own custom context menu (calling `e.preventDefault()`), and lets YouTube's built-in
 *   double-right-click behavior close YouTube's menu and open the browser menu on the 2nd click.
 * - On macOS `WKWebView`, Denext/Laufey's `contextMenu: "app"` installs a capture-phase listener
 *   that calls `e.preventDefault()` BEFORE page handlers run and unconditionally emits
 *   `context-menu`.
 *
 * Fix:
 * - On `WKWebView` (when `caps.contextMenu && caps.evaluate`), Qutty opens the view with
 *   `contextMenu: "native"` so Laufey's capture listener still reports pointer/link/media metadata
 *   WITHOUT calling `e.preventDefault()` before the page sees the event.
 * - Qutty installs a tiny idempotent listener pair in WebKit's persistent isolated `WKContentWorld`
 *   (`evaluate`):
 *   1. Capture phase: records whether a YouTube `.ytp-popup.ytp-contextmenu` was already open.
 *   2. Bubble phase (after all page listeners):
 *      - If the page did NOT call `e.preventDefault()` (normal page, OR YouTube 2nd right-click
 *        after YouTube closed its own menu): calls `e.preventDefault()` here to suppress
 *        WKWebView's built-in macOS menu, and reports `handled: false` so Qutty opens its own
 *        floating browser menu.
 *      - If the page called `e.preventDefault()` AND YouTube's menu was ALREADY open and is still
 *        visible (e.g. right-clicking directly on YouTube's menu): closes YouTube's menu and
 *        reports `handled: false` so Qutty opens its browser menu.
 *      - Otherwise (e.g. YouTube 1st right-click, Google Docs, Figma, Notion): reports
 *        `handled: true` so Qutty suppresses its menu and lets the page's custom menu stay open.
 *
 * Client-safe, pure strings & helpers, no runtime APIs.
 *
 * @module
 */

/** Minimal capability slice needed to decide whether to use the WKWebView page-first shim. */
export interface ContextMenuShimCaps {
  contextMenu?: boolean;
  evaluate?: boolean;
  engines?: readonly string[];
}

/**
 * Whether this native engine should use the page-first bubble-phase shim (`contextMenu: "native"`
 * + isolated-world bubble listener) instead of capture-phase `contextMenu: "app"`.
 */
export function usesPageFirstContextMenuShim(
  caps: ContextMenuShimCaps,
): boolean {
  return caps.contextMenu === true && caps.evaluate === true &&
    Array.isArray(caps.engines) && caps.engines.includes("wkwebview");
}

/** Result returned by {@linkcode PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT}. */
export interface PageFirstContextMenuVerdict {
  installed: boolean;
  handled: boolean;
}

/**
 * Classic synchronous script (compatible with WebKit's CSP-bypassing `evaluateJavaScript`
 * fallback in the isolated `laufey-webview` content world) that installs the capture + bubble
 * `contextmenu` listeners once per `window`.
 */
export const PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT: string = `(() => {
  if (window.__quttyCtxInstalled) return true;
  window.__quttyCtxInstalled = true;
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const findOpenYtMenu = () => {
    const list = document.querySelectorAll(".ytp-popup.ytp-contextmenu");
    for (let i = 0; i < list.length; i++) {
      if (isVisible(list[i])) return list[i];
    }
    return null;
  };
  const dismissYtMenu = (el) => {
    try {
      el.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        keyCode: 27,
        bubbles: true,
        cancelable: true,
      }));
    } catch (_) {}
    try {
      if (isVisible(el)) el.style.display = "none";
    } catch (_) {}
  };
  const state = {
    seq: 0,
    bubbled: false,
    prevented: false,
    ytWasOpen: false,
  };
  window.__quttyCtxState = state;
  window.__quttyCtxFindYt = findOpenYtMenu;
  window.__quttyCtxDismissYt = dismissYtMenu;
  window.addEventListener("contextmenu", (e) => {
    if (!e.isTrusted) return;
    state.seq++;
    state.bubbled = false;
    state.prevented = false;
    state.ytWasOpen = findOpenYtMenu() !== null;
  }, true);
  window.addEventListener("contextmenu", (e) => {
    if (!e.isTrusted) return;
    state.bubbled = true;
    if (e.defaultPrevented) {
      const ytOpen = state.ytWasOpen ? findOpenYtMenu() : null;
      if (ytOpen) {
        dismissYtMenu(ytOpen);
        state.prevented = false;
        return;
      }
      state.prevented = true;
    } else {
      state.prevented = false;
      e.preventDefault();
    }
  }, false);
  return true;
})()`;

/**
 * Classic synchronous script queried right after a `context-menu` IPC event arrives from
 * `WKWebView` to learn whether the page handled the right-click itself.
 */
export const PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT: string = `(() => {
  const s = window.__quttyCtxState;
  if (!window.__quttyCtxInstalled || !s) {
    return { installed: false, handled: true };
  }
  if (!s.bubbled && s.ytWasOpen && typeof window.__quttyCtxFindYt === "function") {
    const ytOpen = window.__quttyCtxFindYt();
    if (ytOpen && typeof window.__quttyCtxDismissYt === "function") {
      window.__quttyCtxDismissYt(ytOpen);
      return { installed: true, handled: false };
    }
  }
  return { installed: true, handled: !s.bubbled || s.prevented };
})()`;

/** Parse an untrusted `evaluate()` return value into a typed verdict. */
export function parseContextMenuVerdict(
  value: unknown,
): PageFirstContextMenuVerdict {
  if (typeof value !== "object" || value === null) {
    return { installed: false, handled: false };
  }
  const r = value as Record<string, unknown>;
  return {
    installed: r.installed === true,
    handled: r.handled === true,
  };
}
