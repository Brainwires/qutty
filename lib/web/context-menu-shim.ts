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
 * Why state lives on `document.documentElement.dataset` (not `window`):
 * - Laufey's macOS `Evaluate()` obtains `[WKContentWorld worldWithName:@"laufey-webview"]` per
 *   call without retaining the world across calls; once ARC releases the temporary world, WebKit
 *   resets that world's `window` global while keeping DOM-attached event listeners and DOM
 *   attributes intact. Storing the install flag and per-click state on
 *   `document.documentElement.dataset` survives across ephemeral `WKContentWorld` evaluations.
 *
 * Fix:
 * - On `WKWebView` (when `caps.contextMenu && caps.evaluate`), Qutty opens the view with
 *   `contextMenu: "native"` so Laufey's capture listener still reports pointer/link/media metadata
 *   WITHOUT calling `e.preventDefault()` before the page sees the event.
 * - Qutty installs a tiny idempotent listener pair via `evaluate`:
 *   1. Capture phase: records whether a YouTube `.ytp-popup.ytp-contextmenu` was already open
 *      (without checking `opacity === "0"`, since YouTube's `ytp-delhi-modern-contextmenu` outer
 *      wrapper can have `opacity: 0` while its inner panel is visible).
 *   2. Bubble phase (after all page listeners):
 *      - If the page did NOT call `e.preventDefault()` (normal page, OR YouTube 2nd right-click):
 *        dismisses any YouTube menu that stayed open (e.g. 2nd right-click directly on the menu),
 *        calls `e.preventDefault()` here to suppress WKWebView's built-in macOS menu, and records
 *        `handled: false` so Qutty opens its own floating browser menu.
 *      - If the page called `e.preventDefault()` AND YouTube's menu was ALREADY open and is still
 *        visible: closes YouTube's menu and records `handled: false` so Qutty opens its browser
 *        menu.
 *      - Otherwise (e.g. YouTube 1st right-click, Google Docs, Figma, Notion): records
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
  /** Exact DOM `MouseEvent.clientX` recorded on capture (CSS viewport pixels), when available. */
  clientX?: number;
  /** Exact DOM `MouseEvent.clientY` recorded on capture (CSS viewport pixels), when available. */
  clientY?: number;
  /** Selected text captured at right-click time (including Shadow DOM / input controls), if any. */
  selectionText?: string;
  /** Whether the right-clicked target (including inside Shadow DOM) is an editable text field. */
  isEditable?: boolean;
}

const YT_MENU_HELPERS = `
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") {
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
`;

/**
 * Classic synchronous script (compatible with WebKit's CSP-bypassing `evaluateJavaScript`
 * fallback in the isolated `laufey-webview` content world) that installs the capture + bubble
 * `contextmenu` listeners once per document, storing state on `document.documentElement.dataset`
 * so it persists even if WebKit releases and recreates the `WKContentWorld` between evaluations.
 */
export const PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT: string = `(() => {
  const root = document.documentElement;
  if (!root) return false;
  if (root.dataset.quttyCtxInstalled === "1") return true;
  root.dataset.quttyCtxInstalled = "1";
  root.dataset.quttyCtxConsumedSeq = "0";
${YT_MENU_HELPERS}
  const writeState = (s) => {
    try {
      const r = document.documentElement;
      if (r) r.dataset.quttyCtxState = JSON.stringify(s);
    } catch (_) {}
  };
  const readSelectedText = (ev) => {
    try {
      const readControl = (el) => {
        if (!el) return "";
        const tag = el.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") {
          const s = el.selectionStart;
          const end = el.selectionEnd;
          if (typeof s === "number" && typeof end === "number" && end > s) {
            return String(el.value || "").slice(s, end);
          }
        }
        return "";
      };
      const walkShadow = (root, depth) => {
        if (!root || depth > 5) return "";
        if (typeof root.getSelection === "function") {
          const t = String(root.getSelection() || "");
          if (t) return t;
        }
        const a = root.activeElement;
        if (a) {
          const ctl = readControl(a);
          if (ctl) return ctl;
          if (a.shadowRoot) {
            const inner = walkShadow(a.shadowRoot, depth + 1);
            if (inner) return inner;
          }
        }
        return "";
      };
      const winSel = typeof window.getSelection === "function"
        ? String(window.getSelection() || "")
        : "";
      if (winSel) return winSel.slice(0, 131072);
      const active = document.activeElement;
      const activeCtl = readControl(active);
      if (activeCtl) return activeCtl.slice(0, 131072);
      if (active && active.shadowRoot) {
        const s = walkShadow(active.shadowRoot, 1);
        if (s) return s.slice(0, 131072);
      }
      const target = typeof ev.composedPath === "function"
        ? ev.composedPath()[0]
        : ev.target;
      if (target && typeof target.getRootNode === "function") {
        const rn = target.getRootNode();
        if (rn && rn !== document) {
          const s = walkShadow(rn, 1);
          if (s) return s.slice(0, 131072);
        }
      }
    } catch (_) {}
    return "";
  };
  const detectEditable = (ev) => {
    try {
      const NON_TEXT_INPUTS = new Set([
        "button", "checkbox", "color", "file", "hidden", "image",
        "radio", "range", "reset", "submit",
      ]);
      const isEditableNode = (node) => {
        if (!node || node.nodeType !== 1) return false;
        const el = node;
        if (el.isContentEditable === true) return true;
        const tag = el.tagName;
        if (tag === "TEXTAREA") return !el.disabled && !el.readOnly;
        if (tag === "INPUT") {
          const t = String(el.type || "text").toLowerCase();
          return !NON_TEXT_INPUTS.has(t) && !el.disabled && !el.readOnly;
        }
        return false;
      };
      const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
      for (let i = 0; i < path.length; i++) {
        if (isEditableNode(path[i])) return true;
      }
      let cur = document.activeElement;
      for (let depth = 0; cur && depth < 6; depth++) {
        if (isEditableNode(cur)) return true;
        cur = cur.shadowRoot ? cur.shadowRoot.activeElement : null;
      }
    } catch (_) {}
    return false;
  };
  const state = {
    seq: 0,
    bubbled: false,
    prevented: false,
    ytWasOpen: false,
    clientX: null,
    clientY: null,
    selectionText: "",
    isEditable: false,
  };
  writeState(state);
  window.addEventListener("contextmenu", (e) => {
    if (!e.isTrusted) return;
    state.seq++;
    state.bubbled = false;
    state.prevented = false;
    state.ytWasOpen = findOpenYtMenu() !== null;
    state.clientX = typeof e.clientX === "number" ? e.clientX : null;
    state.clientY = typeof e.clientY === "number" ? e.clientY : null;
    state.selectionText = readSelectedText(e);
    state.isEditable = detectEditable(e);
    writeState(state);
  }, true);
  window.addEventListener("contextmenu", (e) => {
    if (!e.isTrusted) return;
    state.bubbled = true;
    const ytOpen = state.ytWasOpen ? findOpenYtMenu() : null;
    if (e.defaultPrevented) {
      if (ytOpen) {
        dismissYtMenu(ytOpen);
        state.prevented = false;
        writeState(state);
        return;
      }
      state.prevented = true;
      writeState(state);
    } else {
      if (ytOpen) dismissYtMenu(ytOpen);
      state.prevented = false;
      e.preventDefault();
      writeState(state);
    }
  }, false);
  return true;
})()`;

/**
 * Classic synchronous script queried right after a `context-menu` IPC event arrives from
 * `WKWebView` to learn whether the page handled the right-click itself. Self-contained so it
 * works even when evaluated in a freshly recreated `WKContentWorld`.
 */
export const PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT: string = `(() => {
  const root = document.documentElement;
  if (!root || root.dataset.quttyCtxInstalled !== "1") {
    return { installed: false, handled: true };
  }
  let s = null;
  try {
    s = root.dataset.quttyCtxState ? JSON.parse(root.dataset.quttyCtxState) : null;
  } catch (_) {}
  if (!s) {
    return { installed: false, handled: true };
  }
  const seq = typeof s.seq === "number" ? s.seq : 0;
  const consumed = Number(root.dataset.quttyCtxConsumedSeq || "0");
  if (seq <= 0 || seq <= consumed) {
    return { installed: true, handled: false };
  }
  try {
    root.dataset.quttyCtxConsumedSeq = String(seq);
  } catch (_) {}
${YT_MENU_HELPERS}
  const coords = typeof s.clientX === "number" && typeof s.clientY === "number"
    ? { clientX: s.clientX, clientY: s.clientY }
    : {};
  const selection = typeof s.selectionText === "string" && s.selectionText.length > 0
    ? { selectionText: s.selectionText }
    : {};
  const editable = s.isEditable === true ? { isEditable: true } : {};
  if (!s.bubbled && s.ytWasOpen) {
    const ytOpen = findOpenYtMenu();
    if (ytOpen) {
      dismissYtMenu(ytOpen);
      return { installed: true, handled: false, ...coords, ...selection, ...editable };
    }
  }
  return { installed: true, handled: !s.bubbled || s.prevented, ...coords, ...selection, ...editable };
})()`;

/** Parse an untrusted `evaluate()` return value into a typed verdict. */
export function parseContextMenuVerdict(
  value: unknown,
): PageFirstContextMenuVerdict {
  if (typeof value !== "object" || value === null) {
    return { installed: false, handled: false };
  }
  const r = value as Record<string, unknown>;
  const clientX = typeof r.clientX === "number" && Number.isFinite(r.clientX)
    ? r.clientX
    : undefined;
  const clientY = typeof r.clientY === "number" && Number.isFinite(r.clientY)
    ? r.clientY
    : undefined;
  const selectionText = typeof r.selectionText === "string" &&
      r.selectionText.length > 0
    ? r.selectionText
    : undefined;
  const isEditable = r.isEditable === true ? true : undefined;
  return {
    installed: r.installed === true,
    handled: r.handled === true,
    ...(clientX !== undefined && clientY !== undefined
      ? { clientX, clientY }
      : {}),
    ...(selectionText !== undefined ? { selectionText } : {}),
    ...(isEditable !== undefined ? { isEditable } : {}),
  };
}
