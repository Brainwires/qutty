/**
 * The native web tile engine: Denext's embedded web view (`createWebView` + `attachWebView`,
 * `denext/desktop/window`; runtime 3.0.0-denext.27, WKWebView / CEF on macOS) behind the web
 * tile's {@linkcode WebEngine} interface (lib/web/engine.ts). It shows any http(s) site, never
 * the app's own origin (Denext refuses that too).
 *
 * A native view is a layer above all of the page's HTML, glued to the tile's element. What makes
 * it feel like a tile:
 *
 * - **The snapshot swap** (`setOccluded`). While HTML must show over the tile, the view captures
 *   its page (`capture`, JPEG), shows the picture in the element (an `<img>`), waits one frame
 *   so the picture is painted, and only then hides itself: no blank flash. When it clears the
 *   element is measured again, the view is shown, and the picture goes once the view is back.
 *   The steps run one after another (a chain), each looking at what is wanted by then, so a menu
 *   that opens and closes at once never leaves the view hidden.
 * - **Placement.** `attachWebView` follows the element's size, scrolling and the window, and
 *   (`follow: "frame"`) every frame while a CSS transition or animation moves it. It owns the
 *   view's visibility, so the engine hands it a stand-in whose `setVisible` only records what the
 *   attachment wants ("placed"); the view really shows when it is placed, visible and not
 *   occluded. Any other move that changes no size is the tile's `relayout()` (the attachment's).
 *   The end of an occlusion attaches afresh, so the view shows only once it has been measured
 *   where the element is now.
 * - **Keys.** The engine's forward keys (the workspace's shortcuts and the talk keys,
 *   lib/workspace/keys.ts `forwardAccelerators`) skip the page and come back as `keydown` events
 *   with `forwarded: true`, and their releases as `keyup` (where the runtime reports `keyUp`).
 * - **Focus.** A click in the page reports `focus-change` before the page has the click. Hiding a
 *   view hands the keyboard to the app's page (`reason: "hidden"`; an engine without `blur` gives
 *   no reason, and the engine marks its own hiding), so a view that had it when it was hidden
 *   takes it back when shown again. `blur()` hands the keyboard to the app's page
 *   without activating the app (the view's `blur`). On an engine without `blur` it calls
 *   `focusWindow` instead, unless another view asks for the keyboard in the same turn, and with
 *   another app in front it waits until the window is the active one again (`focusWindow` would
 *   bring it to the front).
 * - **Dictation.** `insertText` runs {@linkcode insertTextScript} in the page (`evaluate`, an
 *   isolated world that shares the DOM; a page's Content-Security-Policy does not refuse it).
 * - **The companion's web tools** read and act on the page through the same `evaluate`, and
 *   picture it with `capture` (lib/web/web-control.ts).
 *
 * Policies: logins persist (the named partition {@linkcode WEB_PARTITION}; a private window's
 * tiles use an in-memory `ephemeral:` one instead, lib/web/private.ts); a popup a page opens on
 * a click opens in a window of its own, as in a browser (`allowPopups: "window"`, where the
 * runtime has `popupWindows`: it shares the tile's partition and keeps `window.opener`, so a
 * site's "Sign in with …" popup hands its result back), while any other popup, a
 * `target="_blank"` link and a ⌘- or middle-click open nothing in the view and are reported
 * (`new-window`: the tile opens them in a new tile; without `popupWindows` every popup is
 * reported, `allowPopups: "deny"`); a download asks
 * where to save it (the OS save panel); camera, microphone, location and notification prompts are
 * refused, unless the tile answers them (below). On macOS WKWebView the view identifies as a
 * standard WebKit browser: the engine's user agent with Safari's `Version/… Safari/…` tokens
 * (lib/web/user-agent.ts, the version from the `links` extension's `safariVersion`); elsewhere
 * the engine's own user agent is kept.
 *
 * Downloads and permission prompts, where the runtime hands them to the app:
 *
 * - **Downloads** (`webViewCapabilities().downloadEvents`): the view is created with
 *   `downloads: "app"`, and each `will-download` item is answered at once with its `saveAs()`
 *   (the OS save panel, what `downloads: "ask"` does on an older runtime) and reported as
 *   `download` events, one per step (lib/web/downloads.ts `WebDownload`), so the tile shows its
 *   download bar. `controlDownload` pauses (`downloadPause`), resumes and cancels one. Showing the
 *   saved file is not the item's `reveal()`: from a page that refuses a file saved through the
 *   save panel, so the tile reveals the item's `path` through the backend (desktop/links.ts).
 * - **Permission prompts** (`permissionRequests`): the view is created with `permissions: "app"`
 *   and its `setPermissionRequestHandler` hands each request to the tile as a
 *   `permission-request` event; the handler's promise waits until the tile calls
 *   `answerPermission` (Denext refuses after 5 minutes on its own, and a page load refuses the
 *   requests of the page it leaves: both come as the raw `permission-request` event's `cancelled`
 *   and go to the tile as `permission-cancelled`). A request nobody listens to is refused, and so
 *   is every request still waiting when the view closes.
 *
 * Elsewhere the view keeps `downloads: "ask"` and `permissions: "deny"`.
 *
 * Everything the runtime does is behind {@linkcode NativeWebViews}, so the tests drive the engine
 * with a fake. Client-safe: nothing runs at import.
 *
 * @module
 */

import {
  attachWebView,
  createWebView,
  type CreateWebViewOptions,
  deleteWebViewCookie,
  focusWindow,
  listWebViewCookies,
  listWebViewExtensions,
  loadWebViewExtension,
  onWindowBlur,
  onWindowFocus,
  openWebViewExtensionPopup,
  removeWebViewExtension,
  respondWebViewExtensionPermission,
  setWebViewExtensionEnabled,
  setWebViewPrivacyPolicy,
  type WebViewCapabilities,
  webViewCapabilities,
  type WebViewDownloadItem,
  type WebViewHandle as DenextWebView,
  type WebViewPermissionRequest,
  type WebViewPrivacyPolicyOptions,
} from "denext/desktop/window";
import { registerNativeWebView } from "./popup-menu-window.ts";
import {
  PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT,
  PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT,
  parseContextMenuVerdict,
  usesPageFirstContextMenuShim,
} from "./context-menu-shim.ts";
import {
  buildVideoHitTestScript,
  parseVideoHitTestResult,
  type WebContextMenuVideo,
} from "./video-context.ts";
import {
  usesWkWebViewCompatShim,
  WKWEBVIEW_COMPAT_INSTALL_SCRIPT,
  WKWEBVIEW_POST_PIP_RECOVERY_SCRIPT,
} from "./wkwebview-compat.ts";
import { shouldSuspendBackgroundPreload } from "./background-tab.ts";
import { initialWebViewBackgroundColor } from "./blank-shield.ts";
import type {
  WebCaptureOptions,
  WebCdpSession,
  WebCookie,
  WebCookieDescriptor,
  WebCookiesApi,
  WebEngine,
  WebExtensionInfo,
  WebExtensionsApi,
  WebMediaCommand,
  WebMediaState,
  WebNowPlaying,
  WebPdfOptions,
  WebPrivacyPolicy,
  WebProcessInfo,
  WebViewEventMap,
  WebViewHandle,
  WebViewState,
} from "./engine.ts";
import type { WebSecurityInfo } from "./security.ts";
import { desktopExtension } from "denext/desktop/client";
import type linksExtension from "../../desktop/links.ts";
import { parseLocalHtmlFileUrl, readAccessUrlForFile } from "./file-url.ts";
import { parseWebUrl } from "./url.ts";
import { webTileUserAgent } from "./user-agent.ts";
import type { WebDownload } from "./downloads.ts";
import { DEFAULT_WEB_PARTITION } from "./profiles.ts";

/**
 * The Default profile's storage partition (lib/web/profiles.ts): persistent, so logins survive a
 * restart. Another profile's web tiles use its own (`profilePartition`).
 */
export const WEB_PARTITION = DEFAULT_WEB_PARTITION;

/**
 * How long a permission request waits for the tile's answer (ms): Denext's own limit, after which
 * it refuses the request whether or not it says so.
 */
const PERMISSION_WAIT_MS = 5 * 60_000;

/** The most forward keys a view takes (Denext's limit). */
export const MAX_FORWARD_KEYS = 64;

/** The slice of Denext's `WebViewHandle` the engine drives. */
export type RawWebView =
  & Pick<
    DenextWebView,
    | "setBounds"
    | "setVisible"
    | "navigate"
    | "back"
    | "forward"
    | "reload"
    | "stop"
    | "focus"
    | "blur"
    | "state"
    | "capture"
    | "evaluate"
    | "setZOrder"
    | "setForwardKeys"
    | "setZoom"
    | "getZoom"
    | "find"
    | "stopFind"
    | "print"
    | "openDevTools"
    | "on"
    | "close"
    | "setPermissionRequestHandler"
  >
  & Partial<
    Pick<
      DenextWebView,
      | "loadFile"
      | "securityInfo"
      | "respondToCertificateError"
      | "terminate"
      | "processInfo"
      | "setInspectable"
      | "isInspectable"
      | "printToPdf"
      | "setMuted"
      | "isMuted"
      | "togglePictureInPicture"
      | "mediaState"
      | "enableCdp"
      | "disableCdp"
      | "setSuspended"
      | "isSuspended"
      | "setNowPlaying"
    >
  >;

/** What `attachWebView` drives: the engine's stand-in for the view. */
export type AttachedView = Pick<RawWebView, "setBounds" | "setVisible" | "on">;

/** A view following its element (Denext's `WebViewAttachment`). */
export interface ViewAttachment {
  /** Stop following (the view stays as it is). */
  detach(): void;
  /** Measure the element again at the next frame (a move no event reports). */
  relayout(): void;
}

/** The capabilities the engine reads (the browser features are off when not said). */
export type NativeCapabilities =
  & Pick<
    WebViewCapabilities,
    "supported" | "capture" | "evaluate" | "zOrder" | "forwardKeys"
  >
  & Partial<
    Pick<
      WebViewCapabilities,
      | "engines"
      | "zoom"
      | "find"
      | "print"
      | "devTools"
      | "contextMenu"
      | "blur"
      | "keyUp"
      | "downloadEvents"
      | "downloadPause"
      | "permissionRequests"
      | "popupWindows"
      | "fileUrl"
      | "tlsInfo"
      | "certError"
      | "processLifecycle"
      | "processResponsive"
      | "processInfo"
      | "thirdPartyCookies"
      | "gpcJs"
      | "gpcHeader"
      | "inspectable"
      | "printToPdf"
      | "pictureInPicture"
      | "mediaControls"
      | "mediaSession"
      | "cdp"
      | "cdpNative"
      | "extensions"
      | "suspend"
      | "captureFullPage"
      | "captureClip"
      | "cookies"
      | "isolatedProcess"
      | "backgroundColor"
      | "autoplayPolicy"
      | "mediaPlaybackSuspension"
    >
  >;

/** A page snapshot standing in for its view. */
export interface Snapshot {
  /** The node to put in the tile's element. */
  readonly element: Node;
  /** Resolves once the picture can be painted. */
  readonly ready: Promise<void>;
  /** Take it out of the document and free it. */
  dispose(): void;
}

/** The runtime's web views, as the engine uses them (Denext's, or a fake in the tests). */
export interface NativeWebViews {
  capabilities(): Promise<NativeCapabilities>;
  create(options: CreateWebViewOptions): Promise<RawWebView>;
  /**
   * Keep `view` on `element`, frame by frame while a CSS transition or animation moves it. A new
   * attachment measures at once.
   */
  attach(view: AttachedView, element: HTMLElement): ViewAttachment;
  /**
   * Hand the keyboard to the app's own page (it brings the window to the front): for an engine
   * without the view's `blur`.
   */
  focusPage(): Promise<void>;
  /** Follow whether the window is the active one (called with the state now, then on changes). */
  onWindowActive(fn: (active: boolean) => void): () => void;
  /** The next animation frame. */
  frame(): Promise<void>;
  /** Output pixels per CSS pixel of a snapshot. */
  scale(): number;
  /** A picture of `blob` at `size` (CSS pixels). */
  snapshot(blob: Blob, size: { width: number; height: number }): Snapshot;
  /**
   * The user agent a view is created with (asked once, before the first view), `undefined` to
   * keep the engine's own. Absent: the engine's own.
   */
  userAgent?(): Promise<string | undefined>;
  /** Configure per-partition privacy controls (Denext 4.29.0 `setWebViewPrivacyPolicy`). */
  setPrivacyPolicy?(opts: WebViewPrivacyPolicyOptions): Promise<void>;
  /** Browser extension APIs bound to a storage partition (Denext 4.31.0). */
  extensions?: {
    list(partition: string): Promise<WebExtensionInfo[]>;
    load(partition: string, path: string): Promise<WebExtensionInfo>;
    setEnabled(
      partition: string,
      id: string,
      enabled: boolean,
    ): Promise<void>;
    remove(partition: string, id: string): Promise<void>;
    openPopup(partition: string, id: string, viewId: string): Promise<void>;
    respondPermission(requestId: number, allow: boolean): Promise<void>;
  };
  /** Per-partition cookie inspection and deletion (Denext 4.32.0). */
  cookies?: {
    list(partition: string, domain?: string): Promise<WebCookie[]>;
    delete(partition: string, cookie: WebCookieDescriptor): Promise<number>;
  };
}

const SAFARI_VERSION_CACHE_KEY = "qutty.web.safariVersion.v1";

/**
 * A macOS web tile's user agent: the app page's own (the same engine) with the installed Safari's
 * tokens when it is a bare WKWebView one ({@linkcode webTileUserAgent}), else `undefined`.
 *
 * Uses a cached Safari version from `localStorage` for 0ms synchronous cold-start resolution while
 * quietly refreshing from the `links` desktop extension in the background.
 */
async function denextUserAgent(): Promise<string | undefined> {
  const engineUa = globalThis.navigator?.userAgent ?? "";
  // Not a bare macOS WebKit user agent (WebView2, WebKitGTK, CEF): nothing to ask.
  if (webTileUserAgent(engineUa, "1.0") === undefined) return undefined;
  let cached: string | null = null;
  try {
    cached = globalThis.localStorage?.getItem(SAFARI_VERSION_CACHE_KEY) ?? null;
  } catch { /* ignore */ }
  const refresh = () =>
    desktopExtension<typeof linksExtension>("links")
      .safariVersion({})
      .then((v) => {
        if (v) {
          try {
            globalThis.localStorage?.setItem(SAFARI_VERSION_CACHE_KEY, v);
          } catch { /* ignore */ }
        }
        return v;
      })
      .catch(() => null);
  if (cached) {
    void refresh();
    return webTileUserAgent(engineUa, cached);
  }
  const version = await refresh();
  return version ? webTileUserAgent(engineUa, version) : undefined;
}

let prewarmedCaps: Promise<NativeCapabilities> | undefined;
let prewarmedUa: Promise<string | undefined> | undefined;

/** Start capabilities and user-agent lookups once per window so they overlap with session boot. */
function cachedCapabilities(): Promise<NativeCapabilities> {
  return prewarmedCaps ??= webViewCapabilities();
}

function cachedDenextUserAgent(): Promise<string | undefined> {
  return prewarmedUa ??= denextUserAgent();
}

/** Denext's web views. */
export const denextWebViews: NativeWebViews = {
  capabilities: () => cachedCapabilities(),
  create: (options) => createWebView(options),
  userAgent: cachedDenextUserAgent,
  setPrivacyPolicy: (options) => setWebViewPrivacyPolicy(options),
  extensions: {
    list: (partition) => listWebViewExtensions(partition),
    load: (partition, path) => loadWebViewExtension(partition, path),
    setEnabled: (partition, id, enabled) =>
      setWebViewExtensionEnabled(partition, id, enabled),
    remove: (partition, id) => removeWebViewExtension(partition, id),
    openPopup: (partition, id, viewId) =>
      openWebViewExtensionPopup(partition, id, viewId),
    respondPermission: (requestId, allow) =>
      respondWebViewExtensionPermission(requestId, allow),
  },
  cookies: {
    list: (partition, domain) => listWebViewCookies(partition, domain),
    delete: (partition, cookie) => deleteWebViewCookie(partition, cookie),
  },
  // `attachWebView` calls only `setBounds`, `setVisible` and `on("closed")` on its handle.
  attach: (view, element) =>
    attachWebView(view as unknown as DenextWebView, element, {
      follow: "frame",
    }),
  focusPage: () => focusWindow(),
  onWindowActive: (fn) => {
    fn(globalThis.document?.visibilityState !== "hidden");
    const offFocus = onWindowFocus(() => fn(true));
    const offBlur = onWindowBlur(() => fn(false));
    return () => {
      offFocus();
      offBlur();
    };
  },
  frame: () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  scale: () => Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1)),
  // A `data:` URL, which the page's CSP allows for images (`img-src 'self' data:`); a `blob:`
  // URL would be refused.
  snapshot: (blob, size) => {
    const img = document.createElement("img");
    img.className = "web-snapshot";
    img.alt = "";
    img.draggable = false;
    img.setAttribute("data-testid", "web-snapshot");
    img.style.width = `${size.width}px`;
    img.style.height = `${size.height}px`;
    const ready = new Promise<void>((resolve) => {
      const reader = new FileReader();
      reader.onerror = () => resolve();
      reader.onload = () => {
        img.src = String(reader.result);
        img.decode().then(resolve, () => resolve());
      };
      reader.readAsDataURL(blob);
    });
    return { element: img, ready, dispose: () => img.remove() };
  },
};

/**
 * Whether the native engine shows `url`: any http(s) page but the app's own origin, plus local
 * HTML `file://` URLs when `allowFileUrls` is enabled (Denext 4.29.0 `fileUrl` capability).
 */
export function canEmbedNatively(
  raw: string,
  appOrigin?: string,
  allowFileUrls = false,
): boolean {
  if (allowFileUrls && parseLocalHtmlFileUrl(raw)) return true;
  const url = parseWebUrl(raw);
  return !!url && (appOrigin === undefined || url.origin !== appOrigin);
}

/**
 * The script that types `text` into the page's focused editable element, as
 * `insertIntoDocument` (lib/web/engine.ts) does for a same-origin frame: it follows the focus
 * into shadow roots and same-origin frames, then `execCommand("insertText")` (the page's undo
 * history and input event), else `setRangeText` and an input event. It evaluates to `true` when
 * the text went in, `false` when nothing editable has the focus. Self-contained: it runs in the
 * page's isolated world.
 */
export function insertTextScript(text: string): string {
  return `(() => {
  const text = ${JSON.stringify(text)};
  const RANGE = ["text", "search", "url", "tel", "password"];
  let doc = document;
  let el = doc.activeElement;
  for (let i = 0; i < 16 && el; i++) {
    if (el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
      continue;
    }
    const frame = String(el.tagName).toUpperCase();
    if (frame === "IFRAME" || frame === "FRAME") {
      let inner = null;
      try { inner = el.contentDocument; } catch (_) { /* cross-origin */ }
      if (inner && inner.activeElement) {
        doc = inner;
        el = inner.activeElement;
        continue;
      }
    }
    break;
  }
  if (!el) return false;
  const tag = String(el.tagName).toUpperCase();
  const type = String(el.type || "text").toLowerCase();
  const ranged = tag === "TEXTAREA" || (tag === "INPUT" && RANGE.includes(type));
  const field = ranged || (tag === "INPUT" && type === "email");
  if (!el.isContentEditable && !(field && !el.disabled && !el.readOnly)) return false;
  try {
    if (doc.execCommand("insertText", false, text)) return true;
  } catch (_) { /* not supported: the fallback below */ }
  if (!ranged) return false;
  const start = el.selectionStart == null ? el.value.length : el.selectionStart;
  const end = el.selectionEnd == null ? start : el.selectionEnd;
  el.setRangeText(text, start, end, "end");
  const view = doc.defaultView || globalThis;
  const Input = view.InputEvent || globalThis.InputEvent;
  el.dispatchEvent(
    Input
      ? new Input("input", { bubbles: true, inputType: "insertText", data: text })
      : new Event("input", { bubbles: true }),
  );
  return true;
})()`;
}

/**
 * Isolated-world script translating an OS hardware media key / Now Playing remote command
 * (`"media-command"`, Denext 4.32.0) into playback actions on the page's active `<video>`/`<audio>`.
 */
export function mediaCommandScript(cmd: WebMediaCommand): string {
  return `(() => {
  const cmd = ${JSON.stringify(cmd.command)};
  const pos = ${
    typeof cmd.positionSec === "number" && Number.isFinite(cmd.positionSec)
      ? cmd.positionSec
      : "null"
  };
  const els = Array.from(document.querySelectorAll("video, audio"));
  const target = els.find((el) => !el.paused && !el.ended) || els[0];
  if (!target) return false;
  if (cmd === "play") { void target.play().catch(() => {}); return true; }
  if (cmd === "pause") { target.pause(); return true; }
  if (cmd === "toggle") {
    if (target.paused || target.ended) void target.play().catch(() => {});
    else target.pause();
    return true;
  }
  if (cmd === "stop") { target.pause(); try { target.currentTime = 0; } catch (_) {} return true; }
  if (cmd === "seek" && typeof pos === "number") {
    try { target.currentTime = Math.max(0, pos); } catch (_) {}
    return true;
  }
  return false;
})()`;
}

/** A plain copy of download `item` as it is now (its fields are live). */
function downloadOf(item: WebViewDownloadItem): WebDownload {
  return {
    id: item.id,
    url: item.url,
    filename: item.filename,
    ...(item.mimeType ? { mimeType: item.mimeType } : {}),
    ...(typeof item.totalBytes === "number"
      ? { totalBytes: item.totalBytes }
      : {}),
    receivedBytes: item.receivedBytes,
    state: item.state,
    ...(item.path ? { path: item.path } : {}),
    paused: item.paused === true,
    canResume: item.canResume === true,
  };
}

/** What the views of one engine share. */
interface Shared {
  readonly views: NativeWebViews;
  readonly caps: NativeCapabilities;
  forwardKeys: string[];
  privacyPolicy: WebPrivacyPolicy | null;
  /** A view gave the keyboard up: the app's page gets it unless a view takes it this turn. */
  releaseKeyboard(): void;
  /** A view takes the keyboard. */
  takeKeyboard(): void;
}

type Listeners = { [K in keyof WebViewEventMap]?: Set<(ev: never) => void> };

/** NativeView's open/closing/closed lifecycle. */
type NativeViewLifecycle =
  | { kind: "open" }
  | { kind: "closing"; promise: Promise<void> }
  | { kind: "closed" };

/** Attachment measurement state for the native layer. */
type PlacementState =
  | { kind: "measuring"; placed: boolean }
  | { kind: "ready"; placed: boolean };

/** Snapshot-swap occlusion state. */
type OcclusionState =
  | { kind: "clear" }
  | { kind: "occluded" }
  | { kind: "remeasuring" };

/** Native layer presentation and snapshot state. */
interface PresentationState {
  visible: boolean;
  occlusion: OcclusionState;
  placement: PlacementState;
  surface: "hidden" | "shown";
  shot: Snapshot | null;
}

/**
 * Keyboard focus state of a native view.
 * - `unfocused`: page does not have the keyboard and does not want it.
 * - `want-focus`: page should take the keyboard once shown (either `focus()` was called or the
 *   view was hidden while focused).
 * - `focused`: page currently holds the keyboard.
 * - `hiding-focused`: on an engine without `blur` (and so without focus reasons), the view is
 *   being hidden while focused, so the focus loss that follows is our own.
 * - `blurring`: `blur()` was called while focused; awaiting the runtime's `focus-change(false)`.
 */
type FocusState =
  | { kind: "unfocused" }
  | { kind: "want-focus" }
  | { kind: "focused" }
  | { kind: "hiding-focused" }
  | { kind: "blurring" };

/** Keyboard handoff state shared across the native engine's views (engines without `blur`). */
type KeyboardHandoff =
  | { kind: "page" }
  | { kind: "view" }
  | { kind: "pending-page" }
  | { kind: "owed-page" };

/** One native web view on a tile's element. */
class NativeView implements WebViewHandle {
  readonly #raw: RawWebView;
  readonly #host: HTMLElement;
  readonly #shared: Shared;
  readonly #listeners: Listeners = {};
  readonly #offs: (() => void)[] = [];
  #attachment: ViewAttachment | null = null;
  #lifecycle: NativeViewLifecycle = { kind: "open" };
  #presentation: PresentationState = {
    visible: true,
    occlusion: { kind: "clear" },
    placement: { kind: "ready", placed: false },
    surface: "hidden",
    shot: null,
  };
  #chain: Promise<void> = Promise.resolve();
  #focus: FocusState = { kind: "unfocused" };
  #z: number | undefined;
  /** Monotonic sequence for async WKWebView page-first context-menu checks. */
  #ctxSeq = 0;
  /** Whether this view currently has an active Picture-in-Picture session. */
  #inPip = false;
  /** Set when PiP exits while the WKWebView is hidden so returning to the tile refreshes video hit-testing. */
  #needsPipLayerRefresh = false;
  /** The downloads still going (until their `done`). */
  readonly #downloads = new Map<number, WebViewDownloadItem>();
  /** The permission requests waiting for the tile's answer. */
  readonly #permissions = new Map<number, (allow: boolean) => void>();
  /** Popup windows opened by this page (`allowPopups: "window"`), closed with this view. */
  readonly #popups = new Map<
    Pick<DenextWebView, "close" | "on">,
    () => void
  >();

  get #isClosed(): boolean {
    return this.#lifecycle.kind !== "open";
  }

  /** The runtime's id for the view (Denext's `WebViewHandle.id`): content blocking applies by it. */
  get nativeId(): string | undefined {
    const id = (this.#raw as { id?: unknown }).id;
    return typeof id === "string" ? id : undefined;
  }

  constructor(
    raw: RawWebView,
    host: HTMLElement,
    shared: Shared,
    initialVisible = true,
  ) {
    this.#raw = raw;
    this.#host = host;
    this.#shared = shared;
    this.#presentation.visible = initialVisible;
    this.#offs.push(
      raw.on("title", (e) => this.#emit("title", { title: e.title })),
      raw.on("url", (e) => {
        if (usesPageFirstContextMenuShim(this.#shared.caps)) {
          this.#ensureContextMenuShim();
        }
        if (usesWkWebViewCompatShim(this.#shared.caps)) {
          this.#ensureWkWebViewCompat();
        }
        this.#emit("url", {
          url: e.url,
          canGoBack: e.canGoBack,
          canGoForward: e.canGoForward,
        });
      }),
      raw.on("load", (e) => {
        if (e.state === "interactive" || e.state === "complete") {
          if (usesPageFirstContextMenuShim(this.#shared.caps)) {
            this.#ensureContextMenuShim();
          }
          if (usesWkWebViewCompatShim(this.#shared.caps)) {
            this.#ensureWkWebViewCompat();
          }
        }
        this.#emit("load", {
          state: e.state,
          url: e.url,
          ...(e.error ? { error: e.error } : {}),
        });
      }),
      raw.on(
        "focus-change",
        (e) => this.#onFocus(e.focused === true, e.reason),
      ),
      raw.on("new-window", (e) => {
        // A popup open in a window of its own (`allowPopups: "window"`) is tracked so it closes
        // when its opener tile closes (and dropped once it closes on its own).
        if (e.disposition === "popup-window") {
          if (e.webView) this.#trackPopup(e.webView);
          return;
        }
        this.#emit("new-window", { url: e.url, disposition: e.disposition });
      }),
      raw.on("keydown", (e) =>
        this.#emit("keydown", {
          key: e.key,
          code: e.code,
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          repeat: e.repeat,
          forwarded: e.forwarded,
        })),
      raw.on("keyup", (e) =>
        this.#emit("keyup", {
          key: e.key,
          code: e.code,
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          forwarded: true,
        })),
      raw.on("find-result", (e) =>
        this.#emit("find-result", {
          matches: e.matches,
          activeMatch: e.activeMatch,
        })),
      raw.on("context-menu", (e) => {
        const payload: WebViewEventMap["context-menu"] = {
          x: e.x,
          y: e.y,
          isEditable: e.isEditable === true,
          ...(e.linkUrl ? { linkUrl: e.linkUrl } : {}),
          ...(e.imageUrl ? { imageUrl: e.imageUrl } : {}),
          ...(e.selectionText ? { selectionText: e.selectionText } : {}),
        };
        if (usesPageFirstContextMenuShim(this.#shared.caps)) {
          void this.#onPageFirstContextMenu(payload);
          return;
        }
        if (this.#shared.caps.evaluate) {
          void this.#onContextMenuWithVideoHitTest(payload);
          return;
        }
        this.#emit("context-menu", payload);
      }),
      raw.on("closed", () => this.#finish()),
    );
    if (usesPageFirstContextMenuShim(shared.caps)) {
      this.#ensureContextMenuShim();
    }
    if (usesWkWebViewCompatShim(shared.caps)) {
      this.#ensureWkWebViewCompat();
    }
    if (shared.caps.downloadEvents) {
      this.#offs.push(
        raw.on("will-download", (item) => this.#onDownload(item)),
      );
    }
    if (shared.caps.permissionRequests) {
      raw.setPermissionRequestHandler((req) => this.#onPermission(req));
      this.#offs.push(raw.on("permission-request", (e) => {
        if (e.state === "cancelled") this.#dropPermission(e.id);
      }));
    }
    if (shared.caps.tlsInfo) {
      this.#offs.push(
        raw.on("security-changed", (e) => this.#emit("security-changed", e)),
      );
    }
    if (shared.caps.certError) {
      this.#offs.push(
        raw.on("certificate-error", (e) => this.#emit("certificate-error", e)),
      );
    }
    if (shared.caps.processLifecycle) {
      this.#offs.push(
        raw.on(
          "process-terminated",
          (e) =>
            this.#emit("process-terminated", {
              reason: e.reason,
              ...(e.exitCode !== undefined ? { exitCode: e.exitCode } : {}),
            }),
        ),
      );
    }
    if (shared.caps.processResponsive) {
      this.#offs.push(
        raw.on(
          "responsive",
          (e) =>
            this.#emit("responsive", { responsive: e.responsive === true }),
        ),
      );
    }
    if (
      shared.caps.mediaSession || shared.caps.mediaControls ||
      shared.caps.pictureInPicture
    ) {
      this.#offs.push(
        raw.on("media-state", (e) => {
          if (e && typeof e === "object") {
            const nextPip = (e as { pip?: unknown }).pip === true;
            if (this.#inPip && !nextPip) {
              this.#markPipExited();
            }
            this.#inPip = nextPip;
            this.#emit("media-state", e);
          }
        }),
        raw.on("media-command", (e) => {
          if (e && typeof e === "object") {
            this.#emit("media-command", e);
          }
        }),
      );
    }
    if (shared.caps.extensions) {
      this.#offs.push(
        raw.on("extension-event", (e) => {
          if (e && typeof e === "object") {
            this.#emit("extension-event", e);
          }
        }),
      );
    }
    this.#attach();
  }

  /** A download the runtime handed over: the save panel decides it, the tile follows it. */
  #onDownload(item: WebViewDownloadItem): void {
    if (this.#isClosed) return;
    this.#downloads.set(item.id, item);
    const report = (patch: Partial<WebDownload> = {}) => {
      if (!this.#isClosed) {
        this.#emit("download", { ...downloadOf(item), ...patch });
      }
    };
    const offUpdated = item.on("updated", () => report());
    const offDone = item.on("done", (done) => {
      offUpdated();
      offDone();
      this.#downloads.delete(item.id);
      report({
        state: done.state,
        ...(done.path ? { path: done.path } : {}),
        ...(done.reason ? { reason: done.reason } : {}),
        paused: false,
      });
    });
    report();
    item.saveAs().catch((err) => {
      // The runtime took no answer (the download ended meanwhile): `done` says how.
      console.warn("web tile: the download was not saved", err);
    });
  }

  /** A page's permission request: the tile answers it (`answerPermission`), or nobody does. */
  #onPermission(req: WebViewPermissionRequest): Promise<boolean> {
    if (this.#isClosed || !this.#listeners["permission-request"]?.size) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(
        () => this.#dropPermission(req.id),
        PERMISSION_WAIT_MS,
      );
      this.#permissions.set(req.id, (allow) => {
        clearTimeout(timer);
        resolve(allow);
      });
      this.#emit("permission-request", {
        id: req.id,
        origin: req.origin,
        permissions: [...req.permissions],
        ...(req.frame
          ? {
            frame: {
              isMain: req.frame.isMain,
              ...(req.frame.origin ? { origin: req.frame.origin } : {}),
            },
          }
          : {}),
      });
    });
  }

  /** Request `id` went away unanswered: refused, and the tile drops its prompt. */
  #dropPermission(id: number): void {
    const resolve = this.#permissions.get(id);
    if (!resolve) return;
    this.#permissions.delete(id);
    resolve(false);
    this.#emit("permission-cancelled", { id });
  }

  answerPermission(id: number, allow: boolean): void {
    const resolve = this.#permissions.get(id);
    if (!resolve) return;
    this.#permissions.delete(id);
    resolve(allow === true);
  }

  controlDownload(
    id: number,
    action: "pause" | "resume" | "cancel",
  ): Promise<void> {
    const item = this.#downloads.get(id);
    if (this.#isClosed || !item) return Promise.resolve();
    if (action === "cancel") return item.cancel();
    if (!this.#shared.caps.downloadPause) {
      return Promise.reject(new Error("this runtime cannot pause downloads"));
    }
    return action === "pause" ? item.pause() : item.resume();
  }

  #emit<K extends keyof WebViewEventMap>(event: K, ev: WebViewEventMap[K]) {
    for (const fn of [...(this.#listeners[event] ?? [])]) {
      (fn as (e: WebViewEventMap[K]) => void)(ev);
    }
  }

  #onFocus(focused: boolean, reason?: "hidden" | "blur"): void {
    if (this.#isClosed) return;
    if (focused) {
      this.#focus = { kind: "focused" };
      this.#shared.takeKeyboard();
    } else if (
      this.#focus.kind === "hiding-focused" ||
      (reason === "hidden" &&
        (this.#focus.kind === "focused" || this.#focus.kind === "want-focus"))
    ) {
      // Hidden (under a snapshot, parked), it takes the keyboard back when it shows again.
      this.#focus = { kind: "want-focus" };
    } else {
      this.#focus = { kind: "unfocused" };
    }
    this.#emit("focus-change", { focused });
  }

  /** A fresh attachment: it measures the element and sets the bounds on the next frame. */
  #attach(resetPlaced = false): void {
    this.#attachment?.detach();
    this.#presentation.placement = {
      kind: "measuring",
      placed: resetPlaced ? false : this.#presentation.placement.placed,
    };
    this.#attachment = this.#shared.views.attach({
      setBounds: (b) => this.#raw.setBounds(b),
      setVisible: (visible) => {
        this.#presentation.placement = { kind: "ready", placed: visible };
        return this.#sync();
      },
      on: (event, fn) => this.#raw.on(event, fn),
    }, this.#host);
  }

  #wanted(): boolean {
    return (
      this.#presentation.placement.placed &&
      this.#presentation.visible &&
      this.#presentation.occlusion.kind !== "occluded"
    );
  }

  /** Bring the native view in line with what is wanted, after whatever step is running. */
  #sync(): Promise<void> {
    if (this.#isClosed) return this.#chain;
    this.#chain = this.#chain.then(() => this.#step()).catch((err) => {
      if (!this.#isClosed) {
        console.warn("web tile: the view did not follow", err);
      }
    });
    return this.#chain;
  }

  async #step(): Promise<void> {
    if (this.#isClosed) return;
    if (this.#presentation.occlusion.kind === "remeasuring") {
      this.#presentation.occlusion = { kind: "clear" };
      // Hidden: it shows only once the new attachment has put it where the element is now.
      this.#attach(this.#presentation.surface === "hidden");
    }
    if (this.#wanted() && this.#presentation.surface === "hidden") {
      await this.#raw.setVisible(true);
      this.#presentation.surface = "shown";
      if (this.#focus.kind === "hiding-focused") {
        this.#focus = { kind: "focused" };
      }
      if (this.#focus.kind === "want-focus" && !this.#isClosed) {
        await this.#raw.focus().catch(() => {});
      }
      if (this.#needsPipLayerRefresh && !this.#isClosed) {
        this.#recoverAfterPipExit();
      }
    } else if (!this.#wanted() && this.#presentation.surface === "shown") {
      if (
        this.#presentation.occlusion.kind === "occluded" &&
        this.#shared.caps.capture
      ) {
        await this.#snapshot();
      }
      // It may have cleared while the page was captured: then the view just stays.
      if (!this.#isClosed && !this.#wanted()) {
        // Focus reasons come with the view's `blur` (the same runtime feature).
        if (!this.#shared.caps.blur && this.#focus.kind === "focused") {
          this.#focus = { kind: "hiding-focused" };
        }
        await this.#raw.setVisible(false);
        this.#presentation.surface = "hidden";
      }
    }
    if (
      this.#isClosed ||
      (this.#presentation.occlusion.kind !== "occluded" &&
        this.#presentation.placement.kind !== "measuring")
    ) {
      this.#dropShot();
    }
  }

  /** Put a picture of the page in the element and let it paint. */
  async #snapshot(): Promise<void> {
    const views = this.#shared.views;
    try {
      const blob = await this.#raw.capture({
        format: "jpeg",
        quality: 85,
        scale: views.scale(),
      });
      if (this.#isClosed || this.#presentation.occlusion.kind !== "occluded") {
        return;
      }
      const shot = views.snapshot(blob, {
        width: this.#host.clientWidth,
        height: this.#host.clientHeight,
      });
      await shot.ready;
      if (this.#isClosed || this.#presentation.occlusion.kind !== "occluded") {
        return shot.dispose();
      }
      this.#dropShot();
      this.#presentation.shot = shot;
      this.#host.append(shot.element);
      await views.frame();
      if (this.#isClosed) this.#dropShot();
    } catch (err) {
      // No picture: the view still hides, so the HTML above it shows.
      console.warn("web tile: no snapshot of the page", err);
    }
  }

  #dropShot(): void {
    this.#presentation.shot?.dispose();
    this.#presentation.shot = null;
  }

  navigate(url: string): Promise<void> {
    const fileUrl = this.#shared.caps.fileUrl
      ? parseLocalHtmlFileUrl(url)
      : null;
    if (fileUrl) {
      const readAccess = readAccessUrlForFile(fileUrl.href);
      if (!readAccess || !this.#raw.loadFile) {
        return Promise.reject(new Error("local file loading is not available"));
      }
      return this.#raw.loadFile(fileUrl.href, readAccess);
    }
    const parsed = parseWebUrl(url);
    if (!parsed) return Promise.reject(new Error("not an http(s) URL"));
    return this.#raw.navigate(parsed.href);
  }

  back(): Promise<void> {
    return this.#raw.back();
  }

  forward(): Promise<void> {
    return this.#raw.forward();
  }

  reload(options?: { ignoreCache?: boolean }): Promise<void> {
    return this.#raw.reload(options);
  }

  stop(): Promise<void> {
    return this.#raw.stop();
  }

  setVisible(visible: boolean): Promise<void> {
    this.#presentation.visible = visible;
    return this.#sync();
  }

  setOccluded(occluded: boolean): Promise<void> {
    const isOccluded = this.#presentation.occlusion.kind === "occluded";
    if (occluded === isOccluded) return this.#chain;
    this.#presentation.occlusion = occluded
      ? { kind: "occluded" }
      : { kind: "remeasuring" };
    return this.#sync();
  }

  setZOrder(z: number): Promise<void> {
    if (this.#isClosed || !this.#shared.caps.zOrder || z === this.#z) {
      return Promise.resolve();
    }
    this.#z = z;
    return this.#raw.setZOrder(z).catch(() => {});
  }

  relayout(): void {
    // Occluded: the end of the occlusion measures.
    if (
      !this.#isClosed && this.#presentation.occlusion.kind !== "occluded"
    ) {
      this.#attachment?.relayout();
    }
  }

  focus(force = false): Promise<void> {
    if (this.#isClosed) return Promise.resolve();
    this.#shared.takeKeyboard();
    if (
      !force &&
      (this.#focus.kind === "focused" || this.#focus.kind === "hiding-focused")
    ) {
      return Promise.resolve();
    }
    if (!force && this.#focus.kind === "blurring") {
      this.#focus = { kind: "focused" };
      return Promise.resolve();
    }
    this.#focus = { kind: "want-focus" };
    // Hidden: it takes the keyboard when it shows.
    if (this.#presentation.surface !== "shown") return Promise.resolve();
    return this.#raw.focus().catch(() => {});
  }

  blur(): Promise<void> {
    if (this.#isClosed) {
      if (this.#focus.kind === "want-focus") {
        this.#focus = { kind: "unfocused" };
      }
      return Promise.resolve();
    }
    switch (this.#focus.kind) {
      case "unfocused":
        return Promise.resolve();
      case "want-focus":
        this.#focus = { kind: "unfocused" };
        return Promise.resolve();
      case "focused":
      case "hiding-focused":
      case "blurring":
        this.#focus = { kind: "blurring" };
        if (this.#shared.caps.blur) return this.#raw.blur().catch(() => {});
        this.#shared.releaseKeyboard();
        return Promise.resolve();
    }
  }

  async insertText(text: string): Promise<boolean> {
    if (this.#isClosed || !this.#shared.caps.evaluate) return false;
    try {
      return await this.#raw.evaluate<unknown>(insertTextScript(text)) === true;
    } catch {
      // The view closed, or the page's document refused the script.
      return false;
    }
  }

  evaluate(script: string): Promise<unknown> {
    if (this.#isClosed) return Promise.reject(new Error("the view is closed"));
    if (!this.#shared.caps.evaluate) {
      return Promise.reject(new Error("this runtime cannot evaluate"));
    }
    return this.#raw.evaluate<unknown>(script);
  }

  capture(opts: WebCaptureOptions): Promise<Blob> {
    if (this.#isClosed) return Promise.reject(new Error("the view is closed"));
    if (!this.#shared.caps.capture) {
      return Promise.reject(new Error("this runtime cannot capture"));
    }
    return this.#raw.capture(opts);
  }

  async state(): Promise<WebViewState> {
    const s = await this.#raw.state();
    return {
      url: s.url,
      title: s.title,
      load: s.load,
      canGoBack: s.canGoBack,
      canGoForward: s.canGoForward,
    };
  }

  setZoom(factor: number): Promise<void> {
    if (this.#isClosed) return Promise.resolve();
    return this.#raw.setZoom(Math.min(5, Math.max(0.25, factor)));
  }

  getZoom(): Promise<number> {
    return this.#isClosed ? Promise.resolve(1) : this.#raw.getZoom();
  }

  find(text: string, opts?: { forward?: boolean }): Promise<void> {
    if (this.#isClosed) return Promise.resolve();
    return this.#raw.find(text, opts);
  }

  stopFind(): Promise<void> {
    return this.#isClosed ? Promise.resolve() : this.#raw.stopFind();
  }

  print(): Promise<void> {
    return this.#isClosed ? Promise.resolve() : this.#raw.print();
  }

  async openDevTools(opts?: { mode?: "native" | "cdp" }): Promise<void> {
    if (this.#isClosed) return;
    if (this.#shared.caps.inspectable && this.#raw.setInspectable) {
      await this.#raw.setInspectable(true).catch(() => {});
    }
    if (opts !== undefined) await this.#raw.openDevTools(opts);
    else await this.#raw.openDevTools();
  }

  setMuted(muted: boolean): Promise<void> {
    if (
      this.#isClosed || !this.#shared.caps.mediaControls || !this.#raw.setMuted
    ) {
      return Promise.resolve();
    }
    return this.#raw.setMuted(muted);
  }

  isMuted(): Promise<boolean> {
    if (
      this.#isClosed || !this.#shared.caps.mediaControls || !this.#raw.isMuted
    ) {
      return Promise.resolve(false);
    }
    return this.#raw.isMuted();
  }

  togglePictureInPicture(): Promise<boolean> {
    if (
      this.#isClosed || !this.#shared.caps.pictureInPicture ||
      !this.#raw.togglePictureInPicture
    ) {
      return Promise.resolve(false);
    }
    return this.#raw.togglePictureInPicture().then((pip) => {
      if (this.#inPip && !pip) {
        this.#markPipExited();
      }
      this.#inPip = pip;
      return pip;
    });
  }

  mediaState(): Promise<WebMediaState> {
    if (this.#isClosed || !this.#raw.mediaState) {
      return Promise.resolve({
        playing: false,
        audible: false,
        muted: false,
        pip: false,
      });
    }
    return this.#raw.mediaState();
  }

  enableCdp(): Promise<WebCdpSession> {
    if (this.#isClosed) return Promise.reject(new Error("the view is closed"));
    if (!this.#shared.caps.cdp || !this.#raw.enableCdp) {
      return Promise.reject(
        new Error("CDP DevTools requires Denext 4.31+ with allowCdp enabled"),
      );
    }
    return this.#raw.enableCdp();
  }

  disableCdp(): Promise<void> {
    if (this.#isClosed || !this.#raw.disableCdp) return Promise.resolve();
    return this.#raw.disableCdp();
  }

  setSuspended(suspended: boolean): Promise<void> {
    if (
      this.#isClosed || !this.#shared.caps.suspend || !this.#raw.setSuspended
    ) {
      return Promise.resolve();
    }
    return this.#raw.setSuspended(suspended);
  }

  isSuspended(): Promise<boolean> {
    if (
      this.#isClosed || !this.#shared.caps.suspend || !this.#raw.isSuspended
    ) {
      return Promise.resolve(false);
    }
    return this.#raw.isSuspended();
  }

  setNowPlaying(metadata: WebNowPlaying | null): Promise<void> {
    if (
      this.#isClosed ||
      (!this.#shared.caps.mediaSession && !this.#shared.caps.mediaControls) ||
      !this.#raw.setNowPlaying
    ) {
      return Promise.resolve();
    }
    return this.#raw.setNowPlaying(metadata);
  }

  securityInfo(): Promise<WebSecurityInfo> {
    if (
      this.#isClosed || !this.#shared.caps.tlsInfo || !this.#raw.securityInfo
    ) {
      return Promise.resolve({ state: "unknown" });
    }
    return this.#raw.securityInfo();
  }

  respondToCertificateError(id: number, allow: boolean): Promise<void> {
    if (
      this.#isClosed || !this.#shared.caps.certError ||
      !this.#raw.respondToCertificateError
    ) {
      return Promise.resolve();
    }
    return this.#raw.respondToCertificateError(id, allow);
  }

  terminate(): Promise<void> {
    if (
      this.#isClosed || !this.#shared.caps.processLifecycle ||
      !this.#raw.terminate
    ) {
      return Promise.resolve();
    }
    return this.#raw.terminate();
  }

  processInfo(): Promise<WebProcessInfo> {
    if (
      this.#isClosed || !this.#shared.caps.processInfo || !this.#raw.processInfo
    ) {
      return Promise.resolve({});
    }
    return this.#raw.processInfo();
  }

  setInspectable(inspectable: boolean): Promise<void> {
    if (
      this.#isClosed || !this.#shared.caps.inspectable ||
      !this.#raw.setInspectable
    ) {
      return Promise.resolve();
    }
    return this.#raw.setInspectable(inspectable);
  }

  printToPdf(opts?: WebPdfOptions): Promise<Uint8Array> {
    if (this.#isClosed) return Promise.reject(new Error("the view is closed"));
    if (!this.#shared.caps.printToPdf || !this.#raw.printToPdf) {
      return Promise.reject(new Error("this runtime cannot export PDF"));
    }
    return this.#raw.printToPdf(opts);
  }

  setForwardKeys(keys: string[]): void {
    if (this.#isClosed) return;
    void this.#raw.setForwardKeys(keys).catch((err) =>
      console.warn("web tile: forward keys refused", err)
    );
  }

  on<K extends keyof WebViewEventMap>(
    event: K,
    fn: (ev: WebViewEventMap[K]) => void,
  ): () => void {
    const set = (this.#listeners[event] ??= new Set()) as Set<
      (ev: WebViewEventMap[K]) => void
    >;
    set.add(fn);
    return () => void set.delete(fn);
  }

  /** Track a popup window opened by this view (or one of its popups) so it closes with it. */
  #trackPopup(popup: Pick<DenextWebView, "close" | "on">): void {
    if (this.#isClosed) {
      void popup.close().catch(() => {});
      return;
    }
    if (this.#popups.has(popup)) return;
    const offNested = popup.on("new-window", (e) => {
      if (e.disposition === "popup-window" && e.webView) {
        this.#trackPopup(e.webView);
      }
    });
    const offClosed = popup.on("closed", () => {
      this.#popups.delete(popup);
      offNested();
      offClosed();
    });
    this.#popups.set(popup, () => {
      offNested();
      offClosed();
    });
  }

  /** Install the isolated-world bubble-phase context-menu shim on WKWebView (idempotent). */
  #ensureContextMenuShim(): void {
    if (this.#isClosed) return;
    void this.#raw.evaluate(PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT).catch(
      () => {},
    );
  }

  /** Install the isolated-world WKWebView CSS compatibility shim (idempotent). */
  #ensureWkWebViewCompat(): void {
    if (this.#isClosed) return;
    void this.#raw.evaluate(WKWEBVIEW_COMPAT_INSTALL_SCRIPT).catch(() => {});
  }

  /** Schedule or immediately run post-PiP video compositing & context-menu recovery on WKWebView. */
  #markPipExited(): void {
    if (this.#isClosed || !usesWkWebViewCompatShim(this.#shared.caps)) return;
    if (this.#presentation.surface === "shown") {
      this.#recoverAfterPipExit();
    } else {
      this.#needsPipLayerRefresh = true;
    }
  }

  /** Re-sync WKWebView bounds, context-menu shim, and inline video compositing layers after PiP exits. */
  #recoverAfterPipExit(): void {
    this.#needsPipLayerRefresh = false;
    if (this.#isClosed) return;
    this.relayout();
    this.#ensureWkWebViewCompat();
    if (usesPageFirstContextMenuShim(this.#shared.caps)) {
      this.#ensureContextMenuShim();
    }
    void this.#raw.evaluate(WKWEBVIEW_POST_PIP_RECOVERY_SCRIPT).catch(() => {});
  }

  /** Probe whether a `<video>` element sits under `(x, y)` in CSS viewport coordinates. */
  async #hitTestVideoAt(
    x: number,
    y: number,
    seq: number,
  ): Promise<WebContextMenuVideo | undefined> {
    if (this.#isClosed || !this.#shared.caps.evaluate) return undefined;
    try {
      const raw = await this.#raw.evaluate(
        buildVideoHitTestScript(x, y, `v${seq}`),
      );
      if (this.#isClosed || seq !== this.#ctxSeq) return undefined;
      return parseVideoHitTestResult(raw);
    } catch {
      return undefined;
    }
  }

  /** On non-WKWebView engines with `evaluate`, enrich `context-menu` with `<video>` metadata. */
  async #onContextMenuWithVideoHitTest(
    payload: WebViewEventMap["context-menu"],
  ): Promise<void> {
    const seq = ++this.#ctxSeq;
    const video = await this.#hitTestVideoAt(payload.x, payload.y, seq);
    if (this.#isClosed || seq !== this.#ctxSeq) return;
    this.#emit("context-menu", video ? { ...payload, video } : payload);
  }

  /**
   * On macOS WKWebView (`contextMenu: "native"` + isolated-world bubble shim), check whether the
   * page itself handled `contextmenu` (e.g. YouTube 1st right-click, Google Docs, Figma) before
   * opening Qutty's browser context menu, and enrich with `<video>` metadata when right-clicking a
   * video.
   */
  async #onPageFirstContextMenu(
    payload: WebViewEventMap["context-menu"],
  ): Promise<void> {
    const seq = ++this.#ctxSeq;
    try {
      const raw = await this.#raw.evaluate(
        PAGE_FIRST_CONTEXT_MENU_QUERY_SCRIPT,
      );
      if (this.#isClosed || seq !== this.#ctxSeq) return;
      const verdict = parseContextMenuVerdict(raw);
      if (!verdict.installed) {
        this.#ensureContextMenuShim();
      }
      if (verdict.handled) return;
      const hitX = verdict.clientX ?? payload.x;
      const hitY = verdict.clientY ?? payload.y;
      const video = await this.#hitTestVideoAt(hitX, hitY, seq);
      if (this.#isClosed || seq !== this.#ctxSeq) return;
      const selectionText = payload.selectionText || verdict.selectionText;
      const isEditable = payload.isEditable || verdict.isEditable === true;
      this.#emit("context-menu", {
        ...payload,
        ...(selectionText ? { selectionText } : {}),
        ...(isEditable ? { isEditable: true } : {}),
        ...(video ? { video } : {}),
      });
    } catch {
      if (this.#isClosed || seq !== this.#ctxSeq) return;
      this.#emit("context-menu", payload);
    }
  }

  /** The view is gone (its `close()`, or its window closed): `closed` once, then nothing. */
  #finish(): void {
    if (this.#lifecycle.kind === "closed") return;
    this.#lifecycle = { kind: "closed" };
    this.#presentation.surface = "hidden";
    this.#focus = { kind: "unfocused" };
    this.#attachment?.detach();
    this.#attachment = null;
    for (const off of this.#offs.splice(0)) off();
    for (const [popup, off] of this.#popups) {
      off();
      void popup.close().catch(() => {});
    }
    this.#popups.clear();
    // What still waits is refused (the runtime ends the downloads: `done` with `cancelled`).
    for (const resolve of this.#permissions.values()) resolve(false);
    this.#permissions.clear();
    this.#downloads.clear();
    this.#dropShot();
    this.#emit("closed", {});
    for (const k of Object.keys(this.#listeners)) {
      delete this.#listeners[k as keyof WebViewEventMap];
    }
  }

  close(): Promise<void> {
    if (this.#lifecycle.kind === "closed") return Promise.resolve();
    if (this.#lifecycle.kind === "closing") return this.#lifecycle.promise;
    // Immediately silence native audio mixer & clear OS Now Playing so closing a media tab
    // (e.g. YouTube Music on WKWebView) never leaves audio playing while the view tears down.
    if (this.#shared.caps.mediaControls && this.#raw.setMuted) {
      void this.#raw.setMuted(true).catch(() => {});
    }
    if (this.#shared.caps.mediaSession && this.#raw.setNowPlaying) {
      void this.#raw.setNowPlaying(null).catch(() => {});
    }
    const promise = this.#chain
      .catch(() => {})
      .then(async () => {
        if (this.#lifecycle.kind === "closed") return;
        await this.#raw.close().catch(() => {});
        this.#finish();
      });
    this.#lifecycle = { kind: "closing", promise };
    this.#chain = promise;
    return promise;
  }
}

/**
 * The native engine over `views`, whose capabilities are `caps` (`supported`). `appOrigin` is
 * the page's own origin, which it never shows. `partition` is the views' storage: the persistent
 * {@linkcode WEB_PARTITION}, a profile's own (lib/web/profiles.ts), or a private window's
 * in-memory one (lib/web/private.ts).
 */
export function createNativeEngine(
  views: NativeWebViews,
  caps: NativeCapabilities,
  appOrigin?: string,
  partition: string = WEB_PARTITION,
): WebEngine {
  const live = new Set<NativeView>();
  // Asked once; a failure keeps the engine's own user agent.
  let userAgent: Promise<string | undefined> | undefined;
  const viewUserAgent = () =>
    userAgent ??= (views.userAgent?.() ?? Promise.resolve(undefined)).catch(
      () => undefined,
    );
  // Handing the keyboard to the page brings the window to the front, so it waits while another
  // app is in front (a tile may lose the focus then: an agent's tile closing) and is done when
  // the window is the active one again.
  let windowActive = true;
  let keyboard: KeyboardHandoff = { kind: "page" };
  const giveToPage = () => void views.focusPage().catch(() => {});
  views.onWindowActive((now) => {
    windowActive = now;
    if (!now || keyboard.kind !== "owed-page") return;
    keyboard = { kind: "page" };
    giveToPage();
  });
  const applyPrivacyPolicy = (policy: WebPrivacyPolicy): Promise<void> => {
    if (
      !views.setPrivacyPolicy ||
      (!caps.thirdPartyCookies && !caps.gpcJs && !caps.gpcHeader)
    ) return Promise.resolve();
    return views.setPrivacyPolicy({
      partition,
      ...(caps.thirdPartyCookies
        ? { blockThirdPartyCookies: policy.blockThirdPartyCookies }
        : {}),
      ...(caps.gpcJs || caps.gpcHeader
        ? { globalPrivacyControl: policy.globalPrivacyControl }
        : {}),
    });
  };
  const shared: Shared = {
    views,
    caps,
    forwardKeys: [],
    privacyPolicy: null,
    releaseKeyboard() {
      if (keyboard.kind === "pending-page") return;
      keyboard = { kind: "pending-page" };
      // After this turn: a tile that takes the focus in the same render asks for it first.
      queueMicrotask(() => {
        if (keyboard.kind !== "pending-page") return;
        if (windowActive) {
          keyboard = { kind: "page" };
          giveToPage();
        } else {
          keyboard = { kind: "owed-page" };
        }
      });
    },
    takeKeyboard() {
      keyboard = { kind: "view" };
    },
  };
  return {
    capabilities: {
      engine: "native",
      drawsAboveHtml: true,
      readsPage: true,
      capture: caps.capture,
      evaluate: caps.evaluate,
      forwardKeys: caps.forwardKeys,
      keyUp: caps.forwardKeys && caps.keyUp === true,
      zoom: caps.zoom === true,
      find: caps.find === true,
      print: caps.print === true,
      devTools: caps.devTools === true,
      contextMenu: caps.contextMenu === true,
      downloads: caps.downloadEvents === true,
      downloadPause: caps.downloadEvents === true &&
        caps.downloadPause === true,
      permissionRequests: caps.permissionRequests === true,
      fileUrl: caps.fileUrl === true,
      tlsInfo: caps.tlsInfo === true,
      certError: caps.certError === true,
      processLifecycle: caps.processLifecycle === true,
      processResponsive: caps.processResponsive === true,
      processInfo: caps.processInfo === true,
      thirdPartyCookies: caps.thirdPartyCookies === true,
      gpcJs: caps.gpcJs === true,
      gpcHeader: caps.gpcHeader === true,
      inspectable: caps.inspectable === true,
      printToPdf: caps.printToPdf === true,
      pictureInPicture: caps.pictureInPicture === true,
      mediaControls: caps.mediaControls === true,
      mediaSession: caps.mediaSession === true,
      cdp: caps.cdp === true,
      cdpNative: caps.cdpNative === true,
      extensions: caps.extensions === true,
      suspend: caps.suspend === true,
      captureFullPage: caps.captureFullPage === true,
      captureClip: caps.captureClip === true,
      cookies: caps.cookies === true,
      isolatedProcess: caps.isolatedProcess === true,
      backgroundColor: caps.backgroundColor === true,
    },
    ...(views.extensions
      ? {
        extensions: {
          list: () => views.extensions!.list(partition),
          load: (path) => views.extensions!.load(partition, path),
          setEnabled: (id, enabled) =>
            views.extensions!.setEnabled(partition, id, enabled),
          remove: (id) => views.extensions!.remove(partition, id),
          openPopup: (id, viewId) =>
            views.extensions!.openPopup(partition, id, viewId),
          respondPermission: (requestId, allow) =>
            views.extensions!.respondPermission(requestId, allow),
        } satisfies WebExtensionsApi,
      }
      : {}),
    ...(views.cookies
      ? {
        cookies: {
          list: (domain) => views.cookies!.list(partition, domain),
          delete: (cookie) => views.cookies!.delete(partition, cookie),
        } satisfies WebCookiesApi,
      }
      : {}),
    canEmbed: (url) => canEmbedNatively(url, appOrigin, caps.fileUrl === true),
    setForwardKeys(keys) {
      shared.forwardKeys = [...new Set(keys)].slice(0, MAX_FORWARD_KEYS);
      if (!caps.forwardKeys) return;
      for (const view of live) view.setForwardKeys(shared.forwardKeys);
    },
    async setPrivacyPolicy(policy) {
      shared.privacyPolicy = { ...policy };
      await applyPrivacyPolicy(shared.privacyPolicy);
    },
    async mount(host, url, opts) {
      const keys = shared.forwardKeys;
      const ua = await viewUserAgent();
      const fileUrl = caps.fileUrl === true ? parseLocalHtmlFileUrl(url) : null;
      const readAccessUrl = fileUrl ? readAccessUrlForFile(fileUrl.href) : null;
      const targetOpts: Pick<
        CreateWebViewOptions,
        "url" | "fileUrl" | "readAccessUrl"
      > = fileUrl && readAccessUrl
        ? { fileUrl: fileUrl.href, readAccessUrl }
        : { url };
      const policy = shared.privacyPolicy;
      const isDarkScheme = (() => {
        const scheme = globalThis.document?.documentElement?.dataset?.scheme;
        if (scheme === "light") return false;
        if (scheme === "dark") return true;
        return globalThis.matchMedia?.("(prefers-color-scheme: dark)")
          ?.matches ?? true;
      })();
      const initialBg = initialWebViewBackgroundColor(isDarkScheme);
      const raw = await views.create({
        ...targetOpts,
        // The attachment puts it on the element; hidden until then.
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        visible: false,
        partition,
        // Denext API 73: match the native webview's initial unrendered canvas to dark/light mode
        // (`#000000` in dark mode, `#ffffff` in light mode) so new webviews never flash white.
        ...(caps.backgroundColor === true
          ? { backgroundColor: initialBg }
          : {}),
        // A page's popup in a window of its own, as in a browser (an OAuth popup keeps its
        // `window.opener`); elsewhere it is reported and the tile opens it in a new tile.
        allowPopups: caps.popupWindows ? "window" : "deny",
        // The tile follows downloads and answers permission prompts where the runtime lets it.
        downloads: caps.downloadEvents ? "app" : "ask",
        permissions: caps.permissionRequests ? "app" : "deny",
        // On WKWebView, open with `contextMenu: "native"` + Qutty's isolated-world bubble shim so
        // pages like YouTube get the 1st right-click cleanly (and double right-click opens Qutty's
        // browser menu). Elsewhere (CEF/WebView2/WebKitGTK), `contextMenu: "app"` already fires
        // after DOM `contextmenu` handlers finish.
        ...(caps.contextMenu
          ? {
            contextMenu: usesPageFirstContextMenuShim(caps)
              ? ("native" as const)
              : ("app" as const),
          }
          : {}),
        ...(caps.forwardKeys ? { forwardKeys: keys } : {}),
        // macOS WKWebView: the standard WebKit browser identity (lib/web/user-agent.ts).
        ...(ua ? { userAgent: ua } : {}),
        // Release-build Inspect Element / Web Inspector (desktop.webViews.allowInspectable: true).
        ...(caps.inspectable ? { inspectable: true } : {}),
        // Per-view privacy overrides matching the active partition policy.
        ...(policy && caps.thirdPartyCookies
          ? { blockThirdPartyCookies: policy.blockThirdPartyCookies }
          : {}),
        ...(policy && (caps.gpcJs || caps.gpcHeader)
          ? { globalPrivacyControl: policy.globalPrivacyControl }
          : {}),
        // Strict per-tab OS process isolation (Denext 4.32.0: unrelated tabs never coalesce).
        ...(caps.isolatedProcess ? { isolatedProcess: true } : {}),
      });
      // Universal background tab preloading: mute & suspend media natively right away so the page
      // loads its title, favicon, and DOM in the background without playing audio or firing
      // visible/focus activation until the user switches to the tab.
      if (opts?.background === true) {
        if (caps.mediaControls && raw.setMuted) {
          await raw.setMuted(true).catch(() => {});
        }
        if (shouldSuspendBackgroundPreload(caps) && raw.setSuspended) {
          await raw.setSuspended(true).catch(() => {});
        }
      }
      const view = new NativeView(
        raw,
        host,
        shared,
        opts?.background === true ? false : opts?.visible !== false,
      );
      live.add(view);
      const unregisterLive = registerNativeWebView();
      // The keys were set while the view was being created (the first tiles of a restored
      // workspace mount before the workspace names its shortcuts).
      if (caps.forwardKeys && shared.forwardKeys !== keys) {
        view.setForwardKeys(shared.forwardKeys);
      }
      // Privacy policy changed while `views.create()` was in flight: re-sync the partition policy.
      if (
        shared.privacyPolicy !== policy && shared.privacyPolicy !== null
      ) {
        void applyPrivacyPolicy(shared.privacyPolicy).catch(() => {});
      }
      view.on("closed", () => {
        live.delete(view);
        unregisterLive();
      });
      return view;
    },
  };
}
