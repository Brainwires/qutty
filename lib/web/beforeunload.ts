/**
 * Web tile `beforeunload` confirmation probe and instant media teardown helpers.
 *
 * Why both exist:
 * 1. Websites like YouTube Music (while playing), Google Docs, Notion, and GitHub editors register
 *    a DOM `beforeunload` handler (`e.preventDefault(); e.returnValue = "";`) to warn before
 *    closing or navigating away from a tab ("Leave site? Changes you made may not be saved.").
 *    Closing a child `WKWebView` / `WebView2` / `WebKitGTK` directly does not prompt the user, so
 *    Qutty probes `beforeunload` (with a tight timeout so hung pages never block closing) and
 *    presents a native-feeling "Leave site?" modal when a page cancels the event.
 * 2. On macOS `WKWebView`, simply removing/closing a view while `<audio>` or `<video>` is playing
 *    can allow WebKit's `WebContent` process to keep playing buffered CoreAudio audio for 10-15
 *    seconds before tearing down. Explicitly muting, pausing, detaching `src`/`srcObject`, and
 *    reloading empty media elements stops audio output instantaneously (<5 ms).
 *
 * macOS `WKWebView` compatibility:
 * - Both scripts are classic synchronous IIFEs using only DOM APIs (no `WKContentWorld` globals).
 * - `window.dispatchEvent(new Event("beforeunload", { cancelable: true }))` crosses isolated
 *   content worlds to invoke page `addEventListener("beforeunload", ...)` listeners and the
 *   `onbeforeunload` IDL handler; setting `e.preventDefault()`, `e.returnValue = ""`, or
 *   `e.returnValue = false` all flip `ev.defaultPrevented === true`.
 *
 * Client-safe: pure strings and helpers; no Deno or Node APIs.
 *
 * @module
 */

import { isSameDocumentUrl } from "./blank-shield.ts";
import { parseWebUrl } from "./url.ts";

/** Maximum time (ms) to wait for a page's `beforeunload` handler before proceeding anyway. */
const BEFOREUNLOAD_PROBE_TIMEOUT_MS = 250;

/**
 * Whether stepping through tab history (`Back` / `Forward`) should run Qutty's synthetic
 * `beforeunload` probe before invoking the navigation.
 *
 * - Hash-only steps (`isSameDocumentUrl`) never unload the document.
 * - Same-origin native history steps (`v.back()` / `v.forward()`, e.g. YouTube SPA `pushState` /
 *   `popstate`) never fire `beforeunload` in Chrome; skipping the synthetic probe prevents false
 *   "Leave site?" prompts on SPAs while genuine cross-origin or `app://` unmounts still probe.
 */
export function shouldProbeBeforeUnloadForHistoryStep(
  currentUrl: string,
  targetUrl: string,
  canStepNatively: boolean,
): boolean {
  if (!currentUrl || !targetUrl) return false;
  if (isSameDocumentUrl(currentUrl, targetUrl)) return false;
  if (canStepNatively) {
    const cur = parseWebUrl(currentUrl);
    const next = parseWebUrl(targetUrl);
    if (cur && next && cur.origin === next.origin) return false;
  }
  return true;
}

/**
 * Synchronous script that dispatches a cancelable `beforeunload` event on the top window and any
 * same-origin child iframes, returning `{ blocked: true }` if any handler cancels it.
 *
 * Matches the HTML Living Standard & Chromium:
 * - Honors sticky user activation (`navigator.userActivation.hasBeenActive`): an untouched frame
 *   never blocks closing or navigation.
 * - Triggers on `e.preventDefault()`, `e.returnValue = false`, or a non-empty string
 *   `e.returnValue = "..."`. Assigning an empty string `e.returnValue = ""` WITHOUT calling
 *   `e.preventDefault()` does not trigger a false-positive prompt (matching the initial default
 *   `BeforeUnloadEvent.prototype.returnValue === ""`).
 */
export const BEFOREUNLOAD_PROBE_SCRIPT: string = `(() => {
  const probeWindow = (win) => {
    try {
      if (
        win.navigator &&
        win.navigator.userActivation &&
        win.navigator.userActivation.hasBeenActive === false
      ) {
        return false;
      }
      const ev = new win.Event("beforeunload", { cancelable: true });
      let customReturnValue = "";
      try {
        win.Object.defineProperty(ev, "returnValue", {
          configurable: true,
          get() {
            return customReturnValue;
          },
          set(v) {
            customReturnValue = v === undefined || v === null ? "" : String(v);
            if (v === false || (typeof v === "string" && v.length > 0)) {
              ev.preventDefault();
            }
          },
        });
      } catch (_) {}
      win.dispatchEvent(ev);
      if (ev.defaultPrevented) return true;
    } catch (_) {}
    return false;
  };
  const walkFrames = (win, depth) => {
    if (!win || depth > 4) return false;
    if (probeWindow(win)) return true;
    try {
      const frames = win.frames;
      const len = frames ? Math.min(frames.length, 16) : 0;
      for (let i = 0; i < len; i++) {
        try {
          if (walkFrames(frames[i], depth + 1)) return true;
        } catch (_) {}
      }
    } catch (_) {}
    return false;
  };
  return { blocked: walkFrames(window, 0) };
})()`;

/**
 * Synchronous script that immediately mutes, pauses, and detaches every `<audio>` and `<video>`
 * element across the document, open shadow roots, and same-origin iframes (and exits PiP),
 * preventing WebKit `WebContent` CoreAudio streams from lingering after a tab closes.
 */
export const SILENCE_MEDIA_ON_CLOSE_SCRIPT: string = `(() => {
  let count = 0;
  const silenceMedia = (m) => {
    count++;
    try { m.muted = true; } catch (_) {}
    try { m.volume = 0; } catch (_) {}
    try { m.pause(); } catch (_) {}
    try {
      if (typeof m.webkitSetPresentationMode === "function" &&
          m.webkitPresentationMode === "picture-in-picture") {
        m.webkitSetPresentationMode("inline");
      }
    } catch (_) {}
    try { m.srcObject = null; } catch (_) {}
    try {
      if (m.hasAttribute && m.hasAttribute("src")) m.removeAttribute("src");
      const sources = m.querySelectorAll ? m.querySelectorAll("source") : [];
      for (let i = 0; i < sources.length; i++) sources[i].remove();
      if (typeof m.load === "function") m.load();
    } catch (_) {}
  };
  const walkDoc = (doc, depth) => {
    if (!doc || depth > 4) return;
    try {
      if (doc.pictureInPictureElement && typeof doc.exitPictureInPicture === "function") {
        void doc.exitPictureInPicture().catch(() => {});
      }
    } catch (_) {}
    const walkRoot = (root) => {
      if (!root || typeof root.querySelectorAll !== "function") return;
      const list = root.querySelectorAll("*");
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (el.tagName === "AUDIO" || el.tagName === "VIDEO") {
          silenceMedia(el);
        }
        if (el.shadowRoot) walkRoot(el.shadowRoot);
        if (el.tagName === "IFRAME") {
          try {
            if (el.contentDocument) walkDoc(el.contentDocument, depth + 1);
          } catch (_) {}
        }
      }
    };
    walkRoot(doc);
  };
  walkDoc(document, 0);
  return count;
})()`;

/** Parse an untrusted `evaluate()` return value from {@linkcode BEFOREUNLOAD_PROBE_SCRIPT}. */
export function parseBeforeUnloadResult(value: unknown): boolean {
  return typeof value === "object" && value !== null &&
    (value as Record<string, unknown>).blocked === true;
}

/**
 * Run {@linkcode BEFOREUNLOAD_PROBE_SCRIPT} with a strict timeout ceiling so hung/unresponsive
 * tabs never block closing or navigation.
 */
export async function probeBeforeUnload(
  evaluate: (script: string) => Promise<unknown>,
  timeoutMs = BEFOREUNLOAD_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const raw = await Promise.race([
      evaluate(BEFOREUNLOAD_PROBE_SCRIPT).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          timer = null;
          resolve(null);
        }, Math.max(10, timeoutMs));
      }),
    ]);
    return parseBeforeUnloadResult(raw);
  } catch {
    return false;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
