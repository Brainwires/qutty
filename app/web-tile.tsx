// A web tile's insides (the frame — position, phase, header, close — is app/tile-cluster.tsx's,
// shared with the terminals): the toolbar in the header (back, forward, reload / stop, the address
// field, open in the default browser) and the body the engine's view sits in.
//
// The view comes from the engine (lib/web/engine.ts `webEngine()`): in the desktop app a native
// web view that shows any site (lib/web/native-engine.ts), elsewhere a sandboxed iframe that
// shows loopback and local dev pages only. A page the engine cannot show gets a card that opens
// it in the default browser instead.
//
// Focus, iframe: a workspace focus change lands on the tile's body (`focusWebTile`), not inside
// the page, so the window keeps the keyboard shortcuts; a click in the page gives the page the
// keyboard, and the view's `focus-change` event focuses the tile in the workspace (a click inside
// a cross-origin frame never reaches the page's own pointer listeners).
//
// Focus, native: the focused tile's page takes the keyboard, as a terminal does. The workspace's
// shortcuts and the talk keys still work there: the view hands them back (`keydown`,
// `forwarded`) and they are replayed on the window, where the usual listeners take them
// (`replayForwardedKey`), and so are their releases (`keyup`, the engine's `keyUp`), so a talk key
// can be held in a page. An engine without `keyUp` reports presses only: there a replayed key is
// let go at once, and a talk key pressed in a page latches (as a short click on the mic does)
// until the next press. A modifier alone is never forwarded, so while an alt-tab style cycle is
// under way the keyboard stays with the app and the modifier's release ends the cycle. A tile
// that loses the workspace's focus gives the keyboard back (`blur`).
//
// A native view draws above all HTML. While something must show over the tile (a menu, a dialog,
// Settings, a tile on top of it or moving, the companion's bubble: lib/web/overlays.ts) the view
// shows a snapshot of its page instead (`setOccluded`); for what stays over the tile (the
// broadcast banner) it leaves a strip of the body free instead (`inset`). The companion is never
// given a strip: over a web tile it is drawn in a window of its own above the page
// (lib/companion/dock.ts), which finds the native views by `data-native-web`.
//
// Downloads and permission prompts, where the engine hands them over (`capabilities.downloads`,
// `permissionRequests`: the native engine on a runtime with Denext's `downloads: "app"` /
// `permissions: "app"`): each download step comes as a `download` event into the tile's list
// (lib/web/downloads.ts), which the download bar under the header shows; "Show in Finder" reveals
// the saved file through the backend (`revealFile`, desktop/links.ts), never the item's own
// `reveal()` (a page may not reveal a file saved through the save panel). Every step also goes to
// the backend (`reportDownload`, desktop/downloads.ts), which keeps the app-wide list the Download
// Manager shows, and whose Pause / Resume / Cancel come back here (`controlWebDownload`). Each
// permission request
// is answered from what the site was always allowed or denied (lib/web/site-permissions.ts, the
// synced `sitePermissionsStore`), else it waits in the permission bar until Allow or Deny; a page
// load and the view closing drop what still waits (refused).
//
// The browser around the page: the bookmarks bar (app/bookmarks-bar.tsx), the star, the address
// field's suggestions, the find bar, page zoom (remembered per site), the page's right-click menu
// and the Back / Forward lists live in app/web-chrome.tsx; the browser keys (⌘L, ⌘R, ⌘[ …) come
// from the workspace's one key router (lib/workspace/keys.ts `routeKey`) to `runWebCommand`.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "denext";
import { getPointer, getWindowState } from "denext/desktop/window";
import { deferNativeTileFocus } from "../lib/workspace/defer-focus.ts";
import {
  isFocusInTileOrToolbar,
  isFocusInTileToolbar,
} from "../lib/workspace/tile-toolbar.ts";
import type {
  WebCdpSession,
  WebCookie,
  WebCookieDescriptor,
  WebEngine,
  WebLoadState,
  WebMediaState,
  WebPermissionRequest,
  WebProcessInfo,
  WebProcessTerminated,
  WebViewEventMap,
  WebViewHandle,
} from "../lib/web/engine.ts";
import { mediaCommandScript } from "../lib/web/native-engine.ts";
import {
  applyExtensionEvent,
  EMPTY_EXTENSION_OVERLAY,
  type ExtensionOverlayState,
  type ExtensionPermissionPrompt,
  resolveExtensionPrompt,
} from "../lib/web/extensions.ts";
import {
  buildRestorePageStateScript,
  CAPTURE_PAGE_STATE_SCRIPT,
  loadPagePreview,
  loadSavedPageState,
  parseCapturedPageState,
  savePagePreview,
  savePageState,
} from "../lib/web/page-state.ts";
import { writeClipboardText } from "../lib/clipboard.ts";
import { registerTabMedia, unregisterTabMedia } from "../lib/web/media.ts";
import { isLocalHtmlFileUrl, localHtmlFilePath } from "../lib/web/file-url.ts";
import { suggestedPdfFilename } from "../lib/web/pdf.ts";
import {
  type BlankShieldEvent,
  blankShieldTimeoutMs,
  createBlankShield,
  isBlankDocumentUrl,
  isBlankShieldActive,
  isSameDocumentUrl,
  reduceBlankShield,
} from "../lib/web/blank-shield.ts";
import {
  probeBeforeUnload,
  shouldProbeBeforeUnloadForHistoryStep,
  SILENCE_MEDIA_ON_CLOSE_SCRIPT,
} from "../lib/web/beforeunload.ts";
import {
  buildVideoCaptureFrameScript,
  buildVideoTogglePipScript,
  buildVideoTogglePropScript,
  buildVideoTriggerDownloadScript,
  dataUrlToBase64Png,
  parseVideoFrameCaptureResult,
  suggestedVideoFilename,
  suggestedVideoFrameFilename,
  type WebContextMenuVideo,
} from "../lib/web/video-context.ts";
import {
  buildMailtoUrl,
  buildReaderPrintHtml,
  canNativeShare,
  formatMarkdownLink,
  printHtmlDocument,
  readerBlocksToMarkdown,
  shareViaNativeSheet,
} from "../lib/document/print-share.ts";
import {
  certificateCommonName,
  certificateIssuerName,
  formatCertDate,
  formatCertErrorReason,
  type WebCertError,
  type WebSecurityInfo,
} from "../lib/web/security.ts";
import {
  applyDownload,
  dismissDownload,
  type DownloadAction,
  downloadOver,
  revealLabel,
  type WebDownload,
} from "../lib/web/downloads.ts";
import { emojiPickerHint, emojiPickerLabel } from "../lib/os-labels.ts";
import {
  CLEAR_ORIGIN_DATA_SCRIPT,
  decideRequest,
  forgetPermission,
  rememberChoice,
  sitePopupPolicy,
} from "../lib/web/site-permissions.ts";
import {
  canGoBack as trailCanGoBack,
  canGoForward as trailCanGoForward,
  followUrl,
  historyTitleAt,
  jumpToIndex,
  pushUrl,
  setEntryTitle,
  startHistory,
  type WebHistory,
} from "../lib/web/history.ts";
import type { ClosedWebTab } from "../lib/web/closed-tabs.ts";
import { recordVisit, titleVisit } from "../lib/web/visits.ts";
import { ownSiteZoom, setSiteZoom, stepZoom } from "../lib/web/zoom.ts";
import { pageZoom, stepTileZoom } from "../lib/workspace/tile-zoom.ts";
import type { WebKeyCommand } from "../lib/workspace/keys.ts";
import {
  faviconStore,
  openWebDialog,
  recording,
  sitePermissionsStore,
  visitsStore,
  zoomStore,
} from "./web-stores.ts";
import { recordIf } from "../lib/web/private.ts";
import type { BlockingMode } from "../lib/blocking/lists.ts";
import { type BlockingState, useTileBlocking } from "./content-blocking.ts";
import type { SearchOffer } from "../lib/web/visits.ts";
import { StartPage } from "./start-page.tsx";
import { AppHistoryPage } from "./app-history-page.tsx";
import { PwaAppsPage } from "./pwa-apps-page.tsx";
import { ReaderView } from "./reader-view.tsx";
import { SourceView } from "./source-view.tsx";
import {
  CdpInspectorDrawer,
  type InspectorDock,
} from "./cdp-inspector-drawer.tsx";
import type { OpenWhere } from "./bookmarks-bar.tsx";
import {
  buildReaderArticle,
  READER_HTML_SCRIPT,
  type ReaderArticle,
} from "../lib/web/reader.ts";
import { fillAddressScript, type SavedAddress } from "../lib/web/addresses.ts";
import {
  areaOverlays,
  coveredByArea,
  type Insets,
  keepoutInsets,
  onAreaOverlays,
  onOverlays,
} from "../lib/web/overlays.ts";
import {
  addressToUrl,
  APPS_PAGE,
  BLANK_PAGE,
  HISTORY_PAGE,
  hostLabel,
  isAppsPage,
  isHistoryPage,
  isLocalPage,
  isStartPage,
  normalizeAppUrl,
  parseAppDialogUrl,
  START_PAGE,
  type WebPage,
  webTitle,
} from "../lib/web/url.ts";
import {
  buildFallbackPwaCandidate,
  findInstalledPwaForUrl,
  type InstalledPwa,
  parsePwaProbeResult,
  PWA_MANIFEST_PROBE_SCRIPT,
  type PwaManifestCandidate,
} from "../lib/web/pwa.ts";
import {
  httpsOnlyHostKey,
  type HttpsUpgradeWarning,
  upgradeToHttps,
} from "../lib/web/https-only.ts";
import {
  checkSafeBrowsing,
  safeBrowsingCopy,
  safeBrowsingHostKey,
  type SafeBrowsingWarning,
} from "../lib/web/safe-browsing.ts";
import {
  type CrashRecord,
  registerWebTabProcess,
  TabCrashGuard,
  unregisterWebTabProcess,
} from "../lib/web/crash-guard.ts";
import {
  AUDIO_DETECT_SCRIPT,
  formatRssMb,
  loadTabSleepConfig,
  onTabSleepConfig,
  registerWebTabRuntime,
  shouldMountWebView,
  shouldSleepTab,
  type SleepingTabSnapshot,
  type TabSleepConfig,
  unregisterWebTabRuntime,
} from "../lib/web/tab-sleep.ts";
import { WebIcon } from "./web-icons.tsx";
import { useIsDefaultBrowser } from "./use-default-browser.ts";
import { answerNewWindow } from "../lib/web/new-window.ts";
import {
  BACKGROUND_PAUSE_MEDIA_SCRIPT,
  BACKGROUND_RESUME_DEFERRED_MEDIA_SCRIPT,
  shouldPreloadBackgroundTab,
} from "../lib/web/background-tab.ts";
import {
  FAVICON_SCRIPT,
  faviconFor,
  faviconOrigin,
  sanitizeFaviconUrl,
  withFavicon,
} from "../lib/web/favicon.ts";
import {
  cropDataUrlToRect,
  DESIGN_MODE_CLEANUP_SCRIPT,
  DESIGN_MODE_INSTALL_SCRIPT,
  DESIGN_MODE_OFF,
  DESIGN_MODE_POLL_SCRIPT,
  type DesignModeState,
  type DesignModeTarget,
  parseDesignModePollResult,
  reduceDesignMode,
} from "../lib/web/design-mode.ts";

/** The origins whose favicon this window has asked a page for (each once). */
const faviconAsked = new Set<string>();
/** Hosts the user explicitly allowed over unencrypted HTTP for this window session. */
const allowedHttpHosts = new Set<string>();
/** Hosts the user explicitly bypassed past a Safe Browsing warning for this window session. */
const allowedUnsafeHosts = new Set<string>();

function pageStateStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () =>
        resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Read page `url`'s favicon in view `v` into the favicon store, unless its origin has one (or
 * the window is private: it caches none).
 */
function readFavicon(v: WebViewHandle, url: string): void {
  const origin = faviconOrigin(url);
  if (!recording.favicons) return;
  if (!origin || faviconAsked.has(origin) || faviconStore.get()[origin]) {
    return;
  }
  faviconAsked.add(origin);
  void v.evaluate?.(FAVICON_SCRIPT).then((raw) => {
    const icon = sanitizeFaviconUrl(raw);
    if (icon) faviconStore.set(withFavicon(faviconStore.get(), origin, icon));
  }, () => {});
}
import type { TerminalEntry } from "../lib/workspace/store.ts";

/** What the workspace gives web tiles. */
export interface WebTileHooks {
  /** The engine; `null` while the desktop runtime is asked which one it has. */
  engine: WebEngine | null;
  /** The tile's page changed (its URL, or the title the engine read). */
  onPage(id: string, page: WebPage): void;
  /** Open `url` in the default browser (the backend's `linkOpen`). */
  openExternal(url: string): void;
  /** Tile `id`'s view was mounted (`null`: closed); dictation types into it (`insertText`). */
  onView?(id: string, view: WebViewHandle | null): void;
  /**
   * A page asked for a new window (a popup, a `target="_blank"` link, a ⌘- or middle-click where
   * the engine reports one as a new-tab request): open `url` in a web tile beside tile `from`,
   * in its tile group when it has one. `background` (a ⌘- or middle-click): tile `from` keeps
   * the focus.
   */
  openTile?(url: string, from?: string, background?: boolean): void;
  /** Open `url` in a brand-new Qutty window and bring that window forward as normal. */
  openWindow?(url: string): void;
  /**
   * Tile `id` shows a Coding tile login's sign-in page (app/use-agent-tiles.tsx): its bar names
   * the login and offers the system browser instead.
   */
  login?(id: string): { label: string; system(): void } | undefined;
  /** An alt-tab style cycle is under way: the keyboard stays with the app until it ends. */
  cycling?: boolean;
  /**
   * The home page (Settings → Browser → Home page: the start page, a URL, or empty for Blank):
   * the toolbar's Home button goes there.
   */
  home?: string;
  /** The default search engine (Settings → Browser): what words in the address field search. */
  search?: SearchOffer;
  /** Open a private window (Shell → New Private Window); absent where there is none. */
  newPrivateWindow?(): void;
  /** This window is private (lib/web/private.ts): its tiles record nothing. */
  privateWindow?: boolean;
  /** Settings → Browser → "HTTPS-Only Mode" (default off). */
  httpsOnly?: boolean;
  /** Settings → Browser → Phishing & malware protection (default on; local hash prefixes). */
  safeBrowsing?: boolean;
  /** Settings → Browser → Content blocking (default off; app/content-blocking.ts). */
  contentBlocking?: BlockingMode;
  /**
   * The shared zoom level while tiles zoom together (View → "Zoom All Tiles Together"), else
   * `null`: a page without a zoom of its own shows it (lib/workspace/tile-zoom.ts).
   */
  sharedZoom?: number | null;
  /** Set the shared level (⌘= / ⌘- / ⌘0 on a page without a zoom of its own, tiles together). */
  setSharedZoom?(zoom: number): void;
  /** Copy text to the clipboard (the page menu's Copy link, Copy). */
  copy?(text: string): void;
  /** Open the OS's native Emoji & Symbols picker for the active editable input. */
  showEmojiPicker?(): Promise<boolean>;
  /** Show a saved download in Finder (the file manager): the backend's `linkOpen` `reveal`. */
  revealFile?(path: string): void;
  /** A step of one of tile `id`'s downloads, for the app-wide list (desktop/downloads.ts). */
  reportDownload?(id: string, download: WebDownload): void;
  /** The OS, for the words the tile uses ("Show in Finder"). */
  platform?: "mac" | "other" | "win";
  /** Open a local HTML file being previewed in this web tile in Qutty's Built-in Editor. */
  openFileInEditor?(path: string): void;
  /** Save raw PDF bytes from `printToPdf()` via the OS save dialog. */
  savePdf?(bytes: Uint8Array, suggestedName: string): Promise<boolean>;
  /** Save a base64-encoded PNG image (e.g. "Save Video Frame As…") via the OS save dialog. */
  saveImage?(base64Png: string, suggestedName: string): Promise<boolean>;
  /** Copy a base64-encoded PNG image (e.g. "Copy Video Frame") to the OS clipboard. */
  copyImage?(base64Png: string): Promise<boolean>;
  /** Capture a screenshot of web tile `id` and open the visual annotator modal. */
  annotateScreenshot?(id: string): void;
  /** Open Coding/Agent and Terminal tiles available as Design Mode destinations. */
  designModeTargets?: readonly DesignModeTarget[];
  /** Workspace MRU tile order used to default Design Mode to the most recent Coding tile. */
  designModeMru?: readonly string[];
  /** Storage partition for this window's web tiles (used by `app://history` clear browsing data). */
  partition?: string;
  /** Restore a recently closed web tile with its entire saved back/forward history stack. */
  restoreClosedTab?(tab: ClosedWebTab, jumpIndex?: number): void;
  /** Deliver a Design Mode prompt (and optional cropped element PNG data URL) to `targetId`. */
  sendDesignModeToTile?(
    targetId: string,
    prompt: string,
    croppedDataUrl?: string,
  ): boolean;
  /** Currently installed PWAs / Web Apps across Qutty. */
  installedPwas?: readonly InstalledPwa[];
  /** Open the "Install app" modal for a discovered manifest or current page fallback. */
  openPwaInstall?(candidate: PwaManifestCandidate): void;
  /** Launch (or focus) an installed PWA standalone window. */
  launchPwa?(id: string): void;
  /** Uninstall an installed PWA and remove its OS shortcut. */
  uninstallPwa?(id: string): void;
  /** Reveal the Qutty Apps folder in Finder / Explorer / file manager. */
  revealPwaAppsFolder?(): void;
  /** Present a "Leave site?" prompt when a page's `beforeunload` handler blocks navigation. */
  confirmLeaveSite?(req: {
    tileId: string;
    host: string;
    title: string;
    kind: "close" | "navigate" | "reload";
    proceed(): void;
  }): void;
}

/** Where a web tile is, as its frame knows it (app/tile-cluster.tsx). */
export interface WebTileLayout {
  /** Another tile overlaps it from above (the free-form view). */
  occluded: boolean;
  /** Its stacking order among the tiles (its z-index). */
  z: number;
  /** Changes whenever the tile's rect or phase does. */
  key: string;
}

const NO_LAYOUT: WebTileLayout = { occluded: false, z: 1, key: "" };

/** A web tile's view as its header and body draw it. */
export interface WebTileView {
  /** The element the engine's view follows. */
  hostRef: { current: HTMLDivElement | null };
  url: string;
  load: WebLoadState;
  canGoBack: boolean;
  canGoForward: boolean;
  /** The engine can show the page (else the body offers the default browser). */
  embeddable: boolean;
  /** The tile shows the blank page (lib/web/url.ts `BLANK_PAGE`): drawn here, empty. */
  blank: boolean;
  /** The tile shows the Qutty start page (`START_PAGE`): drawn here (app/start-page.tsx). */
  startPage: boolean;
  /** The tile shows the full chronological History page (`app://history`). */
  historyPage: boolean;
  /** The tile shows the Installed Apps page (`app://apps`). */
  appsPage: boolean;
  /** Discovered Web App Manifest candidate for the current page, if any. */
  pwaCandidate: PwaManifestCandidate | null;
  /** Installed PWA whose scope matches the current page, if any. */
  installedPwa: InstalledPwa | null;
  /** All installed PWAs (rendered by `app://apps`). */
  installedPwas: readonly InstalledPwa[];
  /** Open the "Install app" dialog for the current web page (manifest or generic shortcut). */
  installCurrentPageAsApp(): void;
  /** Launch an installed PWA standalone window. */
  launchPwa(id: string): void;
  /** Uninstall an installed PWA. */
  uninstallPwa(id: string): void;
  /** Reveal the Qutty Apps folder in the OS file manager. */
  revealPwaAppsFolder?: () => void;
  /** Storage partition for this window's web tiles. */
  partition?: string;
  /** Restore a recently closed web tile with its full saved back/forward history stack. */
  restoreClosedTab?(tab: ClosedWebTab, jumpIndex?: number): void;
  /** The default search engine, for the address field's first suggestion and the start page. */
  search: SearchOffer;
  /** Open a private window (absent: none can be opened here). */
  newPrivateWindow: (() => void) | undefined;
  /** This window is private. */
  privateWindow: boolean;
  /** The engine is not known yet: nothing is offered. */
  pending: boolean;
  /** The engine is the native one (it shows any site). */
  native: boolean;
  /** Why the page could not be opened, when the engine refused it. */
  failed: string;
  /** The room the view leaves for what stays over the tile (`null`: none). */
  inset: Insets | null;
  /** Cached cold-start preview frame shown behind the native webview until first paint. */
  startupPreview: string | null;
  navigate(input: string): boolean;
  /** Go to the home page (Settings → Links). */
  home(): void;
  /** Whether there is a home page this tile can show. */
  hasHome: boolean;
  back(): void;
  forward(): void;
  reload(): void;
  stop(): void;
  openExternal(): void;
  /** The page's title (empty when the engine cannot read it). */
  title: string;
  /** A Coding tile login's sign-in page: the login's name and the system browser instead. */
  login: { label: string; system(): void } | undefined;
  /** Open `url` here (the tile takes the focus), in a new web tile, or in the default browser. */
  openUrl(url: string, where: OpenWhere): void;
  /** The page's zoom (1: 100%). */
  zoom: number;
  zoomBy(dir: 1 | -1): void;
  zoomReset(): void;
  /** Reload past the cache. */
  reloadHard(): void;
  /** What the engine can do beyond showing the page. */
  can: {
    zoom: boolean;
    find: boolean;
    print: boolean;
    printToPdf: boolean;
    devTools: boolean;
    tlsInfo: boolean;
    processInfo: boolean;
    pictureInPicture: boolean;
    mediaControls: boolean;
    mediaSession: boolean;
    cdp: boolean;
    cdpNative: boolean;
    extensions: boolean;
    capture: boolean;
    captureFullPage: boolean;
    evaluate: boolean;
    cookies: boolean;
    suspend: boolean;
  };
  /** List partition cookies (including `HttpOnly`, Denext 4.32.0). */
  listCookies?: (domain?: string) => Promise<WebCookie[]>;
  /** Delete one cookie from this tile's partition (Denext 4.32.0). */
  deleteCookie?: (cookie: WebCookieDescriptor) => Promise<number>;
  /** Capture this web tile's page and open the visual screenshot annotator. */
  annotateScreenshot?: () => void;
  /** Browser Design Mode state machine (`off` | `picking` | `captured`). */
  designMode: DesignModeState;
  /** Toggle Design Mode on/off. */
  toggleDesignMode(): void;
  /** Cancel Design Mode (closing any picker overlay or captured popover). */
  cancelDesignMode(): void;
  /** Return from the captured popover to picking another element. */
  repickDesignMode(): void;
  /** Available target Coding/Agent and Terminal tiles for Design Mode handoff. */
  designModeTargets: readonly DesignModeTarget[];
  /** Workspace MRU tile IDs for selecting the default target tile. */
  designModeMru: readonly string[];
  /** Deliver a Design Mode prompt (and optional cropped PNG data URL) to `targetId`. */
  sendDesignModeToTile?: (
    targetId: string,
    prompt: string,
    croppedDataUrl?: string,
  ) => boolean;
  /** Live media playback, mute, PiP, and MediaSession metadata (Browser Wave 2). */
  mediaState: WebMediaState | null;
  toggleMute(): void;
  togglePip(): void;
  /** Video context-menu actions (Chrome-parity controls for right-clicked `<video>` elements). */
  toggleVideoLoop(video: WebContextMenuVideo): void;
  toggleVideoControls(video: WebContextMenuVideo): void;
  saveVideoFrame(video: WebContextMenuVideo): void;
  copyVideoFrame(video: WebContextMenuVideo): void;
  saveVideo(video: WebContextMenuVideo): void;
  toggleVideoPip(video: WebContextMenuVideo): void;
  /** Active loopback CDP DevTools session (Browser Wave 3). */
  cdpSession: WebCdpSession | null;
  cdpLoading: boolean;
  openCdpDevTools(): void;
  openCdpInspectorTile(): void;
  stopCdp(): void;
  /** Built-in docked CDP Network, Console & Storage Inspector Drawer. */
  inspectorOpen: boolean;
  toggleInspector(): void;
  closeInspector(): void;
  blurPage(): void;
  relayoutView(): void;
  /** Pending browser extension permission prompt (Browser Wave 4). */
  extensionPrompt: ExtensionPermissionPrompt | null;
  answerExtensionPermission(allow: boolean): void;
  /** Runtime native view id (used for extension action popups). */
  nativeViewId?: string;
  print(): void;
  /** Open OS native Share Sheet for this page (when supported by runtime). */
  shareNative?(): void;
  /** Copy page URL as Markdown `[Title](url)`. */
  copyMarkdownLink(): void;
  /** Open default email client prefilled with this page's title and URL. */
  emailPage(): void;
  /** Render the current page to PDF bytes and open the OS save dialog. */
  savePdf(): void;
  /** `true` while a PDF export is in flight. */
  pdfSaving: boolean;
  devTools(): void;
  /** Live TLS / certificate metadata reported by the native engine (Denext 4.29.0). */
  securityInfo: WebSecurityInfo | null;
  /** Pending interceptable TLS certificate error (shows the interstitial). */
  certError: WebCertError | null;
  /** Refuse the pending certificate error and return to safety. */
  certErrorBack(): void;
  /** Explicitly bypass the pending certificate error for this navigation. */
  certErrorProceed(): void;
  /** Renderer process termination state (`null` while alive). */
  crashed: WebProcessTerminated | null;
  /** Active crash-loop circuit breaker state when repeated crashes halt auto-restart. */
  crashLoop: {
    recentCrashes: number;
    windowMs: number;
    history: readonly CrashRecord[];
  } | null;
  /** Active automatic process restart state (during backoff before remounting a fresh process). */
  restarting: {
    attempt: number;
    maxAttempts: number;
    reason: WebProcessTerminated["reason"];
  } | null;
  /** Transient banner confirming an isolated tab process was automatically restarted. */
  recoveredNotice: string | null;
  /** Cancel a pending automatic restart and stay on the crash recovery card. */
  cancelAutoRestart(): void;
  /** Dismiss the post-recovery notice banner. */
  dismissRecoveredNotice(): void;
  /** Recreate this tile's isolated native webview after a renderer crash. */
  reloadCrashed(): void;
  /** Navigate to Home / Start Page after a renderer crash. */
  goHomeAfterCrash(): void;
  /** Renderer process is currently hung / unresponsive. */
  unresponsive: boolean;
  /** Dismiss the unresponsive banner and keep waiting. */
  waitUnresponsive(): void;
  /** Terminate the hung renderer process and reload cleanly. */
  terminateUnresponsive(): void;
  /** Latest renderer process info (PID / resident memory), if supported. */
  processInfo: WebProcessInfo | null;
  /** Query fresh renderer process info (called when opening Site Settings). */
  refreshProcessInfo(): void;
  /** Snapshot while this tab is hibernated by Memory Saver (`null` while awake). */
  sleeping: SleepingTabSnapshot | null;
  /** Whether unmuted media audio is currently playing in this tab. */
  playingAudio: boolean;
  /** Hibernate this tab, disposing its renderer view while preserving its URL and title. */
  sleepTab(): void;
  /** Wake this tab from hibernation and reload its saved URL. */
  wakeTab(): void;
  /** When viewing a local HTML `file://` page, open it in Qutty's Built-in Editor. */
  editLocalFile?: () => void;
  /** The find bar: open, its text, and the matches the engine reported. */
  find: FindState;
  setFind(patch: Partial<FindState>): void;
  /** Bumped by each ⌘F: the find field takes the keyboard (again). */
  findFocus: number;
  /** Open the find bar (⌘F), its field taking the keyboard. */
  openFind(): void;
  /** Find `find.text` again, forward or back. */
  findNext(dir: 1 | -1): void;
  closeFind(): void;
  /** The star's popover is open (⌘D or the star). */
  starOpen: boolean;
  setStarOpen(open: boolean): void;
  /** The page asked for its context menu (the tile draws it), in viewport pixels. */
  pageMenu: PageMenu | null;
  closePageMenu(): void;
  /** The pages Back and Forward go to, nearest first. */
  backList: string[];
  forwardList: string[];
  /** Rich Back/Forward menu entries (URL + saved title), nearest first. */
  backEntries: { url: string; title: string }[];
  forwardEntries: { url: string; title: string }[];
  /** Go `n` steps through the history (negative: back). */
  goBy(n: number): void;
  /** Copy text to the clipboard. */
  copy(text: string): void;
  /** Type `text` into the page's focused field. */
  insertText(text: string): void;
  /** Native OS Emoji & Symbols picker action for editable page inputs (macOS / Windows). */
  emojiPicker?: { label: string; hint?: string; open(): void };
  /** Give the keyboard back to the tile's page. */
  focusPage(): void;
  /** The page's downloads (the download bar), newest last. */
  downloads: readonly WebDownload[];
  /** The engine pauses and resumes downloads. */
  downloadPause: boolean;
  /** A download bar button on download `id`. */
  downloadAction(id: number, action: DownloadAction): void;
  /** What the button that shows a saved download says ("Show in Finder" on macOS). */
  revealLabel: string;
  /** The permission request the permission bar asks about (the first waiting), or `null`. */
  permissionPrompt: WebPermissionRequest | null;
  /** Answer it (`remember`: the site keeps the answer for each permission it asked for). */
  answerPermission(allow: boolean, remember: boolean): void;
  /** Distraction-free Reader view (app/reader-view.tsx). */
  reader: ReaderState;
  /** Enter or exit Reader view for the current page. */
  toggleReader(): void;
  /** Read-only View Page Source overlay (app/source-view.tsx). */
  source: SourceState;
  /** Enter or exit View Page Source for the current page. */
  toggleViewSource(): void;
  /** HTTPS-Only upgrade failed: warn before falling back to unencrypted HTTP. */
  httpsWarning: HttpsUpgradeWarning | null;
  /** Go back from the HTTPS-Only warning without loading the HTTP site. */
  httpsWarningBack(): void;
  /** Allow this host over HTTP for this window session and load the original HTTP URL. */
  httpsWarningContinue(): void;
  /** Safe Browsing match: block loading and warn before proceeding. */
  safeBrowsingWarning: SafeBrowsingWarning | null;
  /** Leave the blocked phishing/malware URL and go back to safety. */
  safeBrowsingBack(): void;
  /** Bypass the Safe Browsing warning for this host in this window session. */
  safeBrowsingProceed(): void;
  /** What the address bar's shield shows (`null`: content blocking is not on for this page). */
  blocking: BlockingState | null;
  /** "Allow ads on this site", or block them again. */
  toggleSiteBlocking(): void;
  /** Fill matching address fields in the current page on explicit user click. */
  fillAddress(address: SavedAddress): void;
  /** Clear storage, accessible cookies, and saved site settings for the current origin. */
  clearSiteData(): Promise<boolean>;
}

/** Reader mode state for a web tile. */
export type ReaderState =
  | { status: "off" }
  | { status: "loading" }
  | { status: "ready"; article: ReaderArticle }
  | { status: "empty"; reason: string };

/** View Page Source state for a web tile. */
export type SourceState =
  | { status: "off" }
  | { status: "loading" }
  | { status: "ready"; html: string }
  | { status: "error"; reason: string };

const READER_OFF: ReaderState = { status: "off" };
const SOURCE_OFF: SourceState = { status: "off" };

/** The find bar's state. */
export interface FindState {
  open: boolean;
  text: string;
  matches: number;
  active: number;
}

/** The page's context menu, where it was asked for and what is under the pointer. */
export type PageMenu = WebViewEventMap["context-menu"];

const NO_FIND: FindState = { open: false, text: "", matches: 0, active: 0 };

/** The search a tile offers without Settings' (Google's). */
const DEFAULT_SEARCH_OFFER: SearchOffer = {
  template: "https://www.google.com/search?q=%s",
  label: "Google",
};

/** The selector of web tile `id`'s body. */
const bodyOf = (id: string) =>
  `[data-testid="tile"][data-id="${CSS.escape(id)}"] [data-testid="web-body"]`;

/** The native views by tile id: how `focusWebTile` gives a page the keyboard. */
const pageFocus = new Map<string, () => void>();

/** What each mounted web tile does with a browser command. */
const webCommands = new Map<string, (cmd: WebKeyCommand) => void>();
/** How each mounted web tile goes to a URL (the bookmark manager, History). */
const webNavigators = new Map<string, (url: string) => void>();
/** How each mounted web tile pauses, resumes or cancels one of its downloads. */
const webDownloadControls = new Map<
  string,
  (id: number, action: "pause" | "resume" | "cancel") => void
>();
/** How each mounted web tile toggles and reports mute state (for the tab context menu). */
const webMuteControls = new Map<
  string,
  { toggle(): void; isMuted(): boolean }
>();
/** How each mounted web tile checks `beforeunload` before closing. */
const webBeforeUnloadProbes = new Map<string, () => Promise<boolean>>();
/** How each mounted web tile immediately silences all playing media before close. */
const webMediaSilencers = new Map<string, () => void>();

/**
 * Probe whether mounted web tile `id` has a `beforeunload` handler that wants to warn the user
 * before closing ("Leave site?"). Returns `false` when not mounted, sleeping, or local.
 */
export function probeWebTileBeforeUnload(id: string): Promise<boolean> {
  const probe = webBeforeUnloadProbes.get(id);
  return probe ? probe() : Promise.resolve(false);
}

/** Immediately mute and pause all playing media inside web tile `id` before closing it. */
export function silenceWebTileMedia(id: string): void {
  webMediaSilencers.get(id)?.();
}

/** Toggle audio mute on mounted web tile `id`; `false` when not mounted or unsupported. */
export function toggleWebTileMute(id: string): boolean {
  const ctl = webMuteControls.get(id);
  if (!ctl) return false;
  ctl.toggle();
  return true;
}

/** Whether mounted web tile `id` is currently muted. */
export function isWebTileMuted(id: string): boolean {
  return webMuteControls.get(id)?.isMuted() === true;
}

/**
 * Pause, resume or cancel download `download` of web tile `id` (the Download Manager, through the
 * backend); `false` when it is not a mounted web tile here.
 */
export function controlWebDownload(
  id: string,
  download: number,
  action: "pause" | "resume" | "cancel",
): boolean {
  const fn = webDownloadControls.get(id);
  fn?.(download, action);
  return !!fn;
}

/**
 * Run browser command `cmd` (lib/workspace/keys.ts `routeKey`) on web tile `id`; `false` when
 * it is not a mounted web tile.
 */
export function runWebCommand(id: string, cmd: WebKeyCommand): boolean {
  const fn = webCommands.get(id);
  fn?.(cmd);
  return !!fn;
}

/** Show `url` in web tile `id`; `false` when it is not a mounted web tile. */
export function navigateWebTile(id: string, url: string): boolean {
  const fn = webNavigators.get(id);
  fn?.(url);
  return !!fn;
}

/** The address field of web tile `id`, focused with its text selected (⌘L). */
function focusAddressOf(id: string): void {
  const esc = CSS.escape(id);
  const field = document.querySelector<HTMLInputElement>(
    `[data-testid="workspace-toolbar"][data-tile-id="${esc}"] [data-testid="web-address"]`,
  ) ?? document.querySelector<HTMLInputElement>(
    `[data-testid="tile"][data-id="${esc}"] [data-testid="web-address"]`,
  );
  field?.focus();
  field?.select();
}

/**
 * Give web tile `id` the keyboard: its body, and with the native engine its page (the shortcuts
 * come back from there). Focus already inside the tile (its page after a click there, its
 * address field) stays where it is.
 */
export function focusWebTile(id: string): void {
  const body = document.querySelector<HTMLElement>(bodyOf(id));
  const root = body?.closest("[data-testid=tile]");
  if (isFocusInTileOrToolbar(id, document.activeElement, root)) {
    // The body has it (not the address field or workspace toolbar): the page may still want it.
    if (document.activeElement === body) pageFocus.get(id)?.();
    return;
  }
  body?.focus({ preventScroll: true });
  pageFocus.get(id)?.();
}

/** Move the keyboard from a control in a web tile's header to the tile's body. */
export function focusBodyOf(el: Element, tileId?: string): void {
  const barId = el.closest<HTMLElement>("[data-testid=workspace-toolbar]")
    ?.dataset.tileId;
  const resolvedId = tileId ?? barId;
  const tile = el.closest<HTMLElement>("[data-testid=tile]") ??
    (resolvedId
      ? document.querySelector<HTMLElement>(
        `[data-testid=tile][data-id="${CSS.escape(resolvedId)}"]`,
      )
      : null);
  tile?.querySelector<HTMLElement>("[data-testid=web-body]")
    ?.focus({ preventScroll: true });
  const id = tile?.dataset.id ?? resolvedId;
  if (id) pageFocus.get(id)?.();
}

/**
 * A key the page handed back (one of the engine's forward keys), replayed on the window where
 * the workspace's and the talk keys' listeners are: a press, or its release. `releases`: the
 * engine reports releases (`keyUp`); without, a press is let go at once.
 */
function replayForwardedKey(
  e: WebViewEventMap["keydown"] | WebViewEventMap["keyup"],
  type: "keydown" | "keyup",
  releases: boolean,
  target: Pick<EventTarget, "dispatchEvent"> = globalThis,
): void {
  const init: KeyboardEventInit = {
    key: e.key,
    code: e.code,
    altKey: e.altKey,
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    shiftKey: e.shiftKey,
    repeat: type === "keydown" && "repeat" in e && e.repeat,
    bubbles: true,
    cancelable: true,
  };
  target.dispatchEvent(new KeyboardEvent(type, init));
  if (type === "keydown" && !releases) {
    target.dispatchEvent(
      new KeyboardEvent("keyup", { ...init, repeat: false }),
    );
  }
}

/** What the engine said when it refused a page, in words. */
function failureText(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "limit") return "Too many web tiles are open in this window.";
  if (code === "not_allowed_url") return "This address can't be opened here.";
  return err instanceof Error ? err.message : String(err);
}

const sameInsets = (a: Insets | null, b: Insets | null) =>
  a === b ||
  (!!a && !!b && a.top === b.top && a.right === b.right &&
    a.bottom === b.bottom && a.left === b.left);

interface ViewState {
  url: string;
  load: WebLoadState;
  canGoBack: boolean;
  canGoForward: boolean;
}

/**
 * Memory Saver lifecycle + live audio/RAM telemetry for a single web tile.
 * Kept separate from `useWebTile` to preserve crisp separation of concerns.
 */
function useWebTabSleep(opts: {
  id: string;
  isWeb: boolean;
  focused: boolean;
  cycling: boolean;
  local: boolean;
  initialDeferred: boolean;
  deferredReason?: "restored" | "background";
  url: string;
  title: string;
  engine: WebEngine | null;
  mountedView: WebViewHandle | null;
  processInfo: WebProcessInfo | null;
  setProcessInfo(info: WebProcessInfo): void;
  onBeforeSleep(savedUrl: string): void;
  onWake(savedUrl?: string): void;
}): {
  sleeping: SleepingTabSnapshot | null;
  playingAudio: boolean;
  sleepTab(): void;
  wakeTab(): void;
  clearSleep(): void;
} {
  const [sleeping, setSleeping] = useState<SleepingTabSnapshot | null>(() => {
    if (!opts.initialDeferred || !opts.isWeb || opts.local || !opts.url) {
      return null;
    }
    const origin = faviconOrigin(opts.url);
    const favicon = origin ? faviconStore.get()[origin] : undefined;
    return {
      tileId: opts.id,
      url: opts.url,
      title: opts.title || hostLabel(opts.url) || "Web Tab",
      ...(favicon ? { favicon } : {}),
      sleptAt: Date.now(),
      reason: opts.deferredReason ?? "restored",
    };
  });
  const [playingAudio, setPlayingAudio] = useState(false);
  const [config, setConfig] = useState<TabSleepConfig>(() =>
    loadTabSleepConfig()
  );
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const sleepingRef = useRef(sleeping);
  sleepingRef.current = sleeping;
  const audioRef = useRef(playingAudio);
  audioRef.current = playingAudio;
  const lastActiveRef = useRef(Date.now());
  const prevFocusedRef = useRef(opts.focused);
  const prevDeferredRef = useRef(opts.initialDeferred);

  useEffect(() => onTabSleepConfig(setConfig), []);

  // If an existing tile id is replaced by a deferred restored web tile (e.g. reopening a saved
  // workspace), defer it immediately instead of keeping the old web view active.
  useEffect(() => {
    const wasDeferred = prevDeferredRef.current;
    prevDeferredRef.current = opts.initialDeferred;
    if (
      !wasDeferred && opts.initialDeferred && !opts.focused && opts.isWeb &&
      !opts.local && opts.url && sleepingRef.current === null
    ) {
      const origin = faviconOrigin(opts.url);
      const favicon = origin ? faviconStore.get()[origin] : undefined;
      optsRef.current.onBeforeSleep(opts.url);
      setPlayingAudio(false);
      setSleeping({
        tileId: opts.id,
        url: opts.url,
        title: opts.title || hostLabel(opts.url) || "Web Tab",
        ...(favicon ? { favicon } : {}),
        sleptAt: Date.now(),
        reason: opts.deferredReason ?? "restored",
      });
    }
  }, [
    opts.initialDeferred,
    opts.deferredReason,
    opts.focused,
    opts.isWeb,
    opts.local,
    opts.url,
    opts.id,
    opts.title,
  ]);

  const sleepTab = useCallback(() => {
    const cur = optsRef.current;
    if (
      !canSleepWebTab({
        isWeb: cur.isWeb,
        local: cur.local,
        url: cur.url,
        focused: cur.focused,
        alreadySleeping: sleepingRef.current !== null,
      })
    ) return;
    const origin = faviconOrigin(cur.url);
    const favicon = origin ? faviconStore.get()[origin] : undefined;
    const rss = cur.processInfo?.memoryBytes;
    const snap: SleepingTabSnapshot = {
      tileId: cur.id,
      url: cur.url,
      title: cur.title || hostLabel(cur.url) || "Web Tab",
      ...(favicon ? { favicon } : {}),
      sleptAt: Date.now(),
      ...(rss && rss > 0 ? { savedRssBytes: rss } : {}),
      reason: "idle",
    };
    cur.onBeforeSleep(cur.url);
    setPlayingAudio(false);
    setSleeping(snap);
  }, []);

  const wakeTab = useCallback(() => {
    const snap = sleepingRef.current;
    if (!snap) return;
    lastActiveRef.current = Date.now();
    optsRef.current.onWake(snap.url);
    setSleeping(null);
  }, []);

  const clearSleep = useCallback(() => {
    if (!sleepingRef.current) return;
    lastActiveRef.current = Date.now();
    optsRef.current.onWake(undefined);
    setSleeping(null);
  }, []);

  // Track activity timestamps and auto-wake before paint when a background sleeping/deferred tab
  // becomes focused (skipping transient focus previews during Ctrl+Tab cycling).
  useLayoutEffect(() => {
    const wasFocused = prevFocusedRef.current;
    prevFocusedRef.current = opts.focused;
    if (opts.focused) {
      lastActiveRef.current = Date.now();
      if (!opts.cycling && sleepingRef.current) wakeTab();
    } else if (wasFocused) {
      lastActiveRef.current = Date.now();
    }
  }, [opts.focused, opts.cycling, wakeTab]);

  // Poll renderer RAM and active audio playback while awake.
  useEffect(() => {
    const v = opts.mountedView;
    const eng = opts.engine;
    if (!opts.isWeb || !v || sleeping !== null) {
      setPlayingAudio(false);
      return;
    }
    let live = true;
    const poll = () => {
      if (eng?.capabilities.processInfo && v.processInfo) {
        void v.processInfo().then(
          (info) => live && optsRef.current.setProcessInfo(info),
          () => {},
        );
      }
      if (eng?.capabilities.evaluate && v.evaluate) {
        void v.evaluate(AUDIO_DETECT_SCRIPT).then(
          (res) => live && setPlayingAudio(res === true),
          () => {},
        );
      }
    };
    const initial = setTimeout(poll, 2_000);
    const interval = setInterval(poll, 15_000);
    return () => {
      live = false;
      clearTimeout(initial);
      clearInterval(interval);
    };
  }, [opts.isWeb, opts.mountedView, opts.engine, sleeping]);

  // Periodically check Memory Saver auto-sleep eligibility for inactive background web tabs.
  useEffect(() => {
    if (!opts.isWeb || !config.enabled || sleeping !== null || opts.local) {
      return;
    }
    const check = () => {
      const cur = optsRef.current;
      if (
        shouldSleepTab(
          {
            tileId: cur.id,
            isWeb: true,
            focused: cur.focused,
            lastActiveAt: lastActiveRef.current,
            playingAudio: audioRef.current,
            pinned: false,
            sleeping: sleepingRef.current !== null,
            url: cur.url,
          },
          config,
          Date.now(),
        )
      ) {
        sleepTab();
      }
    };
    const timer = setInterval(check, 30_000);
    return () => clearInterval(timer);
  }, [opts.isWeb, opts.local, config, sleeping, sleepTab]);

  // Keep the global web-tab runtime registry synced for SwitcherBar, chip menus, and Settings.
  useEffect(() => {
    if (!opts.isWeb) return;
    registerWebTabRuntime({
      tileId: opts.id,
      url: opts.url,
      title: opts.title,
      sleeping,
      ...(opts.processInfo?.memoryBytes
        ? { rssBytes: opts.processInfo.memoryBytes }
        : {}),
      playingAudio,
      lastActiveAt: lastActiveRef.current,
      sleep: sleepTab,
      wake: wakeTab,
    });
    return () => unregisterWebTabRuntime(opts.id);
  }, [
    opts.isWeb,
    opts.id,
    opts.url,
    opts.title,
    opts.processInfo?.memoryBytes,
    sleeping,
    playingAudio,
    sleepTab,
    wakeTab,
  ]);

  const effectiveSleeping = opts.focused && !opts.cycling ? null : sleeping;

  return {
    sleeping: effectiveSleeping,
    playingAudio,
    sleepTab,
    wakeTab,
    clearSleep,
  };
}

/**
 * The view of web tile `entry` (`null` for a terminal tile): mounts the engine's view in
 * `hostRef` while the page is one the engine can show, and follows its events.
 */
export function useWebTile(
  entry: TerminalEntry,
  focused: boolean,
  /** The tile is displayed (not parked with `display: none`, where nothing takes focus). */
  shown: boolean,
  hooks: WebTileHooks | undefined,
  onFocus: (id: string) => void,
  layout: WebTileLayout = NO_LAYOUT,
): WebTileView | null {
  const page = entry.web;
  const id = entry.id;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<WebViewHandle | null>(null);
  const blankShieldRef = useRef<((ev: BlankShieldEvent) => void) | null>(null);
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const focusRef = useRef({ focused, onFocus });
  focusRef.current = { focused, onFocus };
  // The URL the view should show: the saved page at first, then whatever the address field asks.
  const initialUpgrade = upgradeToHttps(
    page?.url ?? "",
    hooks?.httpsOnly === true,
    allowedHttpHosts,
  );
  const initialSafeHit = checkSafeBrowsing(initialUpgrade.url, {
    enabled: hooks?.safeBrowsing !== false,
    allowedHosts: allowedUnsafeHosts,
  });
  const [target, setTarget] = useState(
    initialSafeHit ? "" : initialUpgrade.url,
  );
  const pendingUpgradeRef = useRef<
    { httpsUrl: string; httpUrl: string } | null
  >(
    initialUpgrade.upgradedFrom
      ? { httpsUrl: initialUpgrade.url, httpUrl: initialUpgrade.upgradedFrom }
      : null,
  );
  const [httpsWarning, setHttpsWarning] = useState<HttpsUpgradeWarning | null>(
    null,
  );
  const [safeBrowsingWarning, setSafeBrowsingWarning] = useState<
    SafeBrowsingWarning | null
  >(initialSafeHit);
  const [securityInfo, setSecurityInfo] = useState<WebSecurityInfo | null>(
    null,
  );
  const [certError, setCertError] = useState<WebCertError | null>(null);
  const [crashed, setCrashed] = useState<WebProcessTerminated | null>(null);
  const [crashLoop, setCrashLoop] = useState<
    {
      recentCrashes: number;
      windowMs: number;
      history: readonly CrashRecord[];
    } | null
  >(null);
  const [restarting, setRestarting] = useState<
    {
      attempt: number;
      maxAttempts: number;
      reason: WebProcessTerminated["reason"];
    } | null
  >(null);
  const [recoveredNotice, setRecoveredNotice] = useState<string | null>(null);
  const [unresponsive, setUnresponsive] = useState(false);
  const [processInfo, setProcessInfo] = useState<WebProcessInfo | null>(null);
  const [mediaState, setMediaState] = useState<WebMediaState | null>(null);
  const [cdpSession, setCdpSession] = useState<WebCdpSession | null>(null);
  const cdpSessionRef = useRef<WebCdpSession | null>(null);
  cdpSessionRef.current = cdpSession;
  const [cdpLoading, setCdpLoading] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const inspectorOpenRef = useRef(false);
  inspectorOpenRef.current = inspectorOpen;
  const [designMode, setDesignMode] = useState<DesignModeState>(
    DESIGN_MODE_OFF,
  );
  const designModeRef = useRef<DesignModeState>(DESIGN_MODE_OFF);
  designModeRef.current = designMode;
  const designCaptureSeqRef = useRef(0);
  const [extOverlay, setExtOverlay] = useState<ExtensionOverlayState>(
    EMPTY_EXTENSION_OVERLAY,
  );
  const [pdfSaving, setPdfSaving] = useState(false);
  const crashGuardRef = useRef(new TabCrashGuard());
  const manualKillRef = useRef(false);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stableTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTerminatedRef = useRef<WebProcessTerminated | null>(null);
  // Bumped to cleanly recreate the isolated native webview after a renderer crash.
  const [mountGen, setMountGen] = useState(0);
  const engine = hooks?.engine ?? null;
  const native = engine?.capabilities.drawsAboveHtml === true;
  const initialLocal = isLocalPage(initialUpgrade.url);
  // On native desktop engines, background-opened tabs preload hidden with media suspended so
  // their real title, favicon, and DOM are ready immediately on tab switch (Chrome behavior).
  // On non-native iframe engines without native mute/suspend, stay unmounted until focused.
  const canPreloadBackground = Boolean(
    engine && shouldPreloadBackgroundTab(engine.capabilities),
  );
  const initialDeferred = Boolean(
    !focused && !initialLocal && initialUpgrade.url && !initialSafeHit &&
      (entry.webDeferred ||
        (entry.webBackgroundPending && !canPreloadBackground)),
  );
  const [view, setView] = useState<ViewState>({
    url: initialUpgrade.url,
    load: initialDeferred || initialLocal ? "complete" : "loading",
    canGoBack: false,
    canGoForward: false,
  });
  const [failed, setFailed] = useState("");
  // The mounted view (state, so content blocking follows it; `viewRef` is what the calls use).
  const [mountedView, setMountedView] = useState<WebViewHandle | null>(null);
  const blocking = useTileBlocking(
    mountedView,
    view.url,
    view.load,
    hooks?.contentBlocking ?? "off",
    native,
  );
  // The blank page and the start page are drawn here: no engine loads them.
  const local = isLocalPage(target);
  const embeddable = !!engine && !!target && !local && !failed &&
    engine.canEmbed(target);
  const isWeb = page !== undefined;
  const backgroundPending = Boolean(
    entry.webBackgroundPending && !focused && !local && target &&
      canPreloadBackground,
  );
  const backgroundPendingRef = useRef(backgroundPending);
  backgroundPendingRef.current = backgroundPending;
  const prevBackgroundPendingRef = useRef(backgroundPending);
  const blankShieldActiveRef = useRef(false);
  const userMutedRef = useRef(false);
  const [startupPreview, setStartupPreview] = useState<string | null>(() => {
    if (
      !recording.history || !initialUpgrade.url || initialLocal ||
      initialSafeHit || entry.webBackgroundPending
    ) {
      return null;
    }
    return loadPagePreview(initialUpgrade.url, pageStateStorage());
  });
  const pendingStateRestoreUrlRef = useRef<string | null>(
    recording.history && initialUpgrade.url && !initialLocal && !initialSafeHit
      ? initialUpgrade.url
      : null,
  );
  const lastPreviewCaptureAtRef = useRef(0);
  const prevPlayingForSaveRef = useRef(false);
  const { sleeping, playingAudio, sleepTab, wakeTab, clearSleep } =
    useWebTabSleep({
      id,
      isWeb,
      focused,
      cycling: hooks?.cycling === true,
      local,
      initialDeferred,
      deferredReason: entry.webDeferredReason ??
        (entry.webBackgroundPending ? "background" : undefined),
      url: view.url || target,
      title: page?.title ?? "",
      engine,
      mountedView,
      processInfo,
      setProcessInfo,
      onBeforeSleep: (savedUrl) => {
        if (savedUrl) setTarget(savedUrl);
        if (engine?.capabilities.suspend && viewRef.current?.setSuspended) {
          void viewRef.current.setSuspended(true).catch(() => {});
        }
      },
      onWake: (savedUrl) => {
        if (savedUrl) setTarget(savedUrl);
        if (!viewRef.current) {
          setView((s) => ({ ...s, load: "loading" }));
        }
        if (engine?.capabilities.suspend && viewRef.current?.setSuspended) {
          void viewRef.current.setSuspended(false).catch(() => {});
        }
      },
    });
  const nativeSuspend = engine?.capabilities.suspend === true;
  const activeEmbeddable = shouldMountWebView({
    embeddable,
    sleeping: sleeping !== null,
    nativeSuspend,
    alreadyMounted: mountedView !== null,
  });

  // What must show over a native view: the open overlays (anywhere), and the area overlays over
  // this tile's body. The iframe hears only of the tiles on top of it, which it ignores.
  const [overlaysOpen, setOverlaysOpen] = useState(false);
  const [areaTick, setAreaTick] = useState(0);
  const [areaCovered, setAreaCovered] = useState(false);
  const [inset, setInset] = useState<Insets | null>(null);
  useEffect(() => {
    if (!native) return;
    const offCount = onOverlays((n) => setOverlaysOpen(n > 0));
    const offAreas = onAreaOverlays(() => setAreaTick((n) => n + 1));
    return () => {
      offCount();
      offAreas();
      setOverlaysOpen(false);
      setAreaCovered(false);
      setInset(null);
    };
  }, [native]);
  // Measured when the tile has settled (an overlay is open while it moves) and when an area
  // overlay changes.
  useEffect(() => {
    const body = hostRef.current?.parentElement;
    if (!native || !body) return;
    const r = body.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    const areas = areaOverlays();
    setAreaCovered(coveredByArea(box, areas));
    const next = keepoutInsets(box, areas);
    const none = !next.top && !next.right && !next.bottom && !next.left;
    setInset((was) => {
      const now = none ? null : next;
      return sameInsets(was, now) ? was : now;
    });
  }, [native, layout.key, overlaysOpen, areaTick, embeddable]);
  const [reader, setReader] = useState<ReaderState>(READER_OFF);
  const readerRef = useRef<ReaderState>(READER_OFF);
  readerRef.current = reader;
  const readerSeqRef = useRef(0);
  const [source, setSource] = useState<SourceState>(SOURCE_OFF);
  const sourceRef = useRef<SourceState>(SOURCE_OFF);
  sourceRef.current = source;
  const sourceSeqRef = useRef(0);
  const closeReader = useCallback(() => {
    readerSeqRef.current++;
    if (readerRef.current.status !== "off") setReader(READER_OFF);
    sourceSeqRef.current++;
    if (sourceRef.current.status !== "off") setSource(SOURCE_OFF);
  }, []);
  const cleanupDesignOverlay = useCallback(() => {
    const v = viewRef.current;
    if (v?.evaluate) {
      void v.evaluate(DESIGN_MODE_CLEANUP_SCRIPT).catch(() => {});
    }
  }, []);
  const cancelDesignMode = useCallback(() => {
    designCaptureSeqRef.current++;
    cleanupDesignOverlay();
    setDesignMode((cur) => reduceDesignMode(cur, { type: "cancel" }));
  }, [cleanupDesignOverlay]);
  const toggleDesignMode = useCallback(() => {
    if (!engine?.capabilities.evaluate || !viewRef.current?.evaluate) return;
    if (designModeRef.current.kind !== "off") {
      cancelDesignMode();
      return;
    }
    closeReader();
    designCaptureSeqRef.current++;
    setDesignMode((cur) => reduceDesignMode(cur, { type: "start" }));
  }, [engine, cancelDesignMode, closeReader]);
  const repickDesignMode = useCallback(() => {
    if (!engine?.capabilities.evaluate || !viewRef.current?.evaluate) return;
    designCaptureSeqRef.current++;
    setDesignMode((cur) => reduceDesignMode(cur, { type: "repick" }));
  }, [engine]);
  const readerOpen = reader.status !== "off" || source.status !== "off";
  const covered = layout.occluded || backgroundPending || readerOpen ||
    httpsWarning !== null || safeBrowsingWarning !== null ||
    certError !== null || crashed !== null || restarting !== null ||
    sleeping !== null || (native && (overlaysOpen || areaCovered));
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const zRef = useRef(layout.z);
  zRef.current = layout.z;
  /** The page should have the keyboard (native): the tile is focused, shown, uncovered, and no cycle runs. */
  const wantsPage = computeWebWantsPage({
    native,
    focused,
    shown,
    readerOpen,
    httpsWarning: httpsWarning !== null,
    safeBrowsingWarning: safeBrowsingWarning !== null,
    certError: certError !== null,
    crashed: crashed !== null,
    restarting: restarting !== null,
    sleeping: sleeping !== null,
    covered,
    cycling: hooks?.cycling === true,
  });
  const wantsPageRef = useRef(wantsPage);
  wantsPageRef.current = wantsPage;
  const popupAt = useRef(0);
  const [zoom, setZoomState] = useState(1);
  const zoomRef = useRef(1);
  const [find, setFindState] = useState<FindState>(NO_FIND);
  const [starOpen, setStarOpen] = useState(false);
  const [pageMenu, setPageMenu] = useState<PageMenu | null>(null);
  const [downloads, setDownloads] = useState<readonly WebDownload[]>([]);
  const downloadsRef = useRef(downloads);
  downloadsRef.current = downloads;
  // The permission requests waiting for an answer, oldest first (the bar asks about the first).
  const [prompts, setPrompts] = useState<readonly WebPermissionRequest[]>([]);
  const promptsRef = useRef(prompts);
  promptsRef.current = prompts;
  // The tile's own copy of the view's back/forward list (the native view keeps its own and
  // tells only whether it can go back): what the Back and Forward menus list, and what gets
  // saved on close & restored on reopen so Back/Forward work across the full restored stack.
  const [trail, setTrail] = useState<WebHistory>(() =>
    page?.history ?? startHistory(page?.url ?? "", page?.title)
  );
  const trailRef = useRef(trail);
  trailRef.current = trail;
  const stepRef = useRef(0);
  // Pending jump into restored/non-native history (`goBy`): preserves forward entries on `url`.
  const trailJumpRef = useRef<number | null>(null);
  // On first mount of a restored tab, absorb redirect URL updates without dropping forward stack.
  const initialRestoredMountRef = useRef(
    Boolean(page?.history && page.history.entries.length > 1),
  );
  // How many back/forward steps the currently mounted web view itself has natively.
  const nativeBackRef = useRef(0);
  const nativeFwdRef = useRef(0);
  const urlRef = useRef(page?.url ?? "");
  const sharedZoom = hooks?.sharedZoom ?? null;
  const sharedRef = useRef(sharedZoom);
  sharedRef.current = sharedZoom;
  /** The zoom `url` shows: its site's own, else the shared level (tiles together), else 100%. */
  const zoomOf = (url: string, sites = zoomStore.get()) =>
    pageZoom(ownSiteZoom(sites, url), sharedRef.current);

  /** Put the view at `factor` (the page's site remembers it when `remember`). */
  const applyZoom = useCallback((factor: number, remember: boolean) => {
    const v = viewRef.current;
    if (!v || !engine?.capabilities.zoom) return;
    // A private window remembers no site's zoom.
    if (remember && recording.siteSettings) {
      zoomStore.set(setSiteZoom(zoomStore.get(), urlRef.current, factor));
    }
    if (Math.abs(factor - zoomRef.current) < 1e-3) return;
    zoomRef.current = factor;
    setZoomState(factor);
    void v.setZoom(factor).catch((err) =>
      console.warn("web tile: zoom refused", err)
    );
  }, [engine]);

  // Mount the view when the page is one the engine can show; sleeping or non-embeddable pages close it.
  useEffect(() => {
    const host = hostRef.current;
    if (!engine || !host || !activeEmbeddable || viewRef.current) return;
    let live = true;
    const offs: (() => void)[] = [];
    let cancelDeferredFocus: (() => void) | null = null;
    offs.push(() => {
      cancelDeferredFocus?.();
      cancelDeferredFocus = null;
    });
    const mountedInBackground = backgroundPendingRef.current;
    void engine.mount(
      host,
      target,
      native ? { visible: false, background: mountedInBackground } : undefined,
    )
      .then((v) => {
        if (!live) return void v.close();
        viewRef.current = v;
        setMountedView(v);
        nativeBackRef.current = 0;
        nativeFwdRef.current = 0;
        hooksRef.current?.onView?.(id, v);
        // If the user already switched to this tab while the background mount was in flight,
        // release the engine-level mute & media suspension immediately.
        if (mountedInBackground && !backgroundPendingRef.current) {
          void v.setSuspended?.(false).catch(() => {});
          void v.setMuted?.(userMutedRef.current).catch(() => {});
        }
        if (native) {
          const nativeBg = engine.capabilities.backgroundColor === true;
          let shield = createBlankShield(target, nativeBg);
          let shieldTimer: ReturnType<typeof setTimeout> | null = null;
          let revealRaf: number | null = null;
          let lastShielded = true;
          blankShieldActiveRef.current = isBlankShieldActive(shield);
          const clearShieldTimers = () => {
            if (shieldTimer !== null) {
              clearTimeout(shieldTimer);
              shieldTimer = null;
            }
            if (revealRaf !== null) {
              globalThis.cancelAnimationFrame?.(revealRaf);
              revealRaf = null;
            }
          };
          const armShieldTimer = (st: typeof shield) => {
            if (shieldTimer !== null) {
              clearTimeout(shieldTimer);
              shieldTimer = null;
            }
            const ms = blankShieldTimeoutMs(st);
            if (ms !== null) {
              shieldTimer = setTimeout(() => {
                shieldTimer = null;
                dispatchShield({ type: "timeout" });
              }, ms);
            }
          };
          const dispatchShield = (ev: BlankShieldEvent) => {
            if (!live) return;
            const next = reduceBlankShield(shield, ev);
            if (next === shield) return;
            shield = next;
            const active = isBlankShieldActive(next);
            blankShieldActiveRef.current = active;
            if (active) {
              if (revealRaf !== null) {
                globalThis.cancelAnimationFrame?.(revealRaf);
                revealRaf = null;
              }
              if (!lastShielded) {
                lastShielded = true;
                void v.setVisible(false);
              }
              armShieldTimer(next);
            } else {
              if (shieldTimer !== null) {
                clearTimeout(shieldTimer);
                shieldTimer = null;
              }
              // Never reveal a preloading background tab before its first activation.
              if (lastShielded && !backgroundPendingRef.current) {
                lastShielded = false;
                const reveal = () => {
                  revealRaf = null;
                  if (
                    !live || isBlankShieldActive(shield) ||
                    backgroundPendingRef.current
                  ) return;
                  void v.setVisible(true);
                  setStartupPreview(null);
                };
                if (
                  !nativeBg &&
                  typeof globalThis.requestAnimationFrame === "function"
                ) {
                  revealRaf = globalThis.requestAnimationFrame(() => {
                    revealRaf = globalThis.requestAnimationFrame(reveal);
                  });
                } else {
                  reveal();
                }
              }
            }
          };
          armShieldTimer(shield);
          blankShieldRef.current = dispatchShield;
          offs.push(() => {
            clearShieldTimers();
            if (blankShieldRef.current === dispatchShield) {
              blankShieldRef.current = null;
            }
          });
        }
        const report = (
          patch: Partial<WebPage>,
          historyOverride?: WebHistory,
        ) => {
          const hist = historyOverride ?? trailRef.current;
          void v.state().then((s) =>
            hooksRef.current?.onPage(id, {
              url: s.url,
              ...(s.title ? { title: s.title } : {}),
              ...patch,
              history: hist,
            })
          );
        };
        offs.push(
          v.on("url", (e) => {
            blankShieldRef.current?.({ type: "url", url: e.url });
            setView((s) => ({
              ...s,
              url: e.url,
              canGoBack: e.canGoBack,
              canGoForward: e.canGoForward,
            }));
            urlRef.current = e.url;
            closeReader();
            if (designModeRef.current.kind !== "off") cancelDesignMode();
            let nextTrail = trailRef.current;
            if (trailJumpRef.current !== null) {
              const idx = trailJumpRef.current;
              trailJumpRef.current = null;
              const jumped = jumpToIndex(nextTrail, idx);
              const entries = [...jumped.entries];
              if (idx >= 0 && idx < entries.length) entries[idx] = e.url;
              nextTrail = {
                entries,
                index: jumped.index,
                ...(jumped.titles ? { titles: jumped.titles } : {}),
              };
              nativeBackRef.current = 0;
              nativeFwdRef.current = 0;
            } else if (initialRestoredMountRef.current) {
              initialRestoredMountRef.current = false;
              const entries = [...nextTrail.entries];
              if (nextTrail.index >= 0 && nextTrail.index < entries.length) {
                entries[nextTrail.index] = e.url;
              }
              nextTrail = {
                entries,
                index: nextTrail.index,
                ...(nextTrail.titles ? { titles: nextTrail.titles } : {}),
              };
            } else if (stepRef.current !== 0) {
              const step = stepRef.current;
              const dir = Math.sign(step);
              stepRef.current = step - dir;
              if (dir < 0) {
                nativeBackRef.current = Math.max(0, nativeBackRef.current - 1);
                nativeFwdRef.current += 1;
              } else {
                nativeFwdRef.current = Math.max(0, nativeFwdRef.current - 1);
                nativeBackRef.current += 1;
              }
              nextTrail = followUrl(nextTrail, e.url, dir);
            } else {
              const prevUrl = nextTrail.entries[nextTrail.index];
              nextTrail = pushUrl(nextTrail, e.url);
              if (prevUrl && prevUrl !== e.url) {
                nativeBackRef.current += 1;
                nativeFwdRef.current = 0;
              }
            }
            trailRef.current = nextTrail;
            setTrail(nextTrail);
            report({ url: e.url }, nextTrail);
            // A site's zoom comes back with it.
            applyZoom(zoomOf(e.url), false);
          }),
          v.on("load", (e) => {
            blankShieldRef.current?.({
              type: "load",
              state: e.state,
              ...(e.url ? { url: e.url } : {}),
            });
            setView((s) => ({ ...s, load: e.state }));
            // A new page: what the old one asked for is refused (the runtime does so too).
            if (e.state === "loading") dropPrompts(v);
            if (e.state === "failed" && pendingUpgradeRef.current) {
              const pending = pendingUpgradeRef.current;
              pendingUpgradeRef.current = null;
              setHttpsWarning({
                httpUrl: pending.httpUrl,
                httpsUrl: pending.httpsUrl,
                host: hostLabel(pending.httpUrl),
                ...(e.error?.message ? { error: e.error.message } : {}),
              });
            }
            // Defense-in-depth for preloading background tabs: re-apply mute after WebView2's
            // async init and keep any HTMLMediaElements paused on engines without native suspend.
            if (
              backgroundPendingRef.current &&
              (e.state === "interactive" || e.state === "complete")
            ) {
              void v.setMuted?.(true).catch(() => {});
              if (
                !engine.capabilities.suspend && engine.capabilities.evaluate &&
                v.evaluate
              ) {
                void v.evaluate(BACKGROUND_PAUSE_MEDIA_SCRIPT).catch(() => {});
              }
            }
            // Restore saved playback time-index & scroll position on startup/reopen once DOM is
            // interactive, universally via W3C HTMLMediaElement / Window APIs.
            if (
              pendingStateRestoreUrlRef.current &&
              !backgroundPendingRef.current &&
              (e.state === "interactive" || e.state === "complete") &&
              engine.capabilities.evaluate && v.evaluate
            ) {
              const restoreUrl = e.url || urlRef.current ||
                pendingStateRestoreUrlRef.current;
              pendingStateRestoreUrlRef.current = null;
              const saved = loadSavedPageState(restoreUrl, pageStateStorage());
              if (saved) {
                const script = buildRestorePageStateScript({
                  ...(saved.mediaTime !== undefined
                    ? { mediaTime: saved.mediaTime }
                    : {}),
                  ...(saved.scrollY !== undefined
                    ? { scrollY: saved.scrollY }
                    : {}),
                  keepPaused: saved.paused !== false,
                });
                if (script !== "false") {
                  void v.evaluate(script).catch(() => {});
                }
              }
            }
            if (e.state === "complete" && e.url) {
              pendingUpgradeRef.current = null;
              // A private window records no visit (lib/web/private.ts).
              recordIf(
                recording.history,
                visitsStore,
                (h) => recordVisit(h, { url: e.url! }, Date.now()),
              );
              // Its chip's favicon, read from the page once per origin.
              if (engine.capabilities.evaluate) readFavicon(v, e.url);
              // Refresh live TLS / certificate info on load completion.
              if (engine.capabilities.tlsInfo && v.securityInfo) {
                void v.securityInfo().then(
                  (info) => live && setSecurityInfo(info),
                  () => {},
                );
              }
              // Refresh isolated process PID/memory for Task Manager & schedule crash-guard reset.
              if (engine.capabilities.processInfo && v.processInfo) {
                void v.processInfo().then(
                  (info) => live && setProcessInfo(info),
                  () => {},
                );
              }
              if (stableTimerRef.current !== null) {
                clearTimeout(stableTimerRef.current);
              }
              stableTimerRef.current = setTimeout(() => {
                stableTimerRef.current = null;
                crashGuardRef.current.markHealthy();
              }, crashGuardRef.current.config.stableResetMs);
            }
          }),
          v.on("security-changed", (info) => {
            if (live) setSecurityInfo(info);
          }),
          v.on("certificate-error", (ev) => {
            if (!live) return;
            if (ev.state === "requested") setCertError(ev);
            else {
              setCertError((cur) => (cur && cur.id === ev.id ? null : cur));
            }
          }),
          v.on("process-terminated", (ev) => {
            if (!live) return;
            setUnresponsive(false);
            setCertError(null);
            lastTerminatedRef.current = ev;
            if (stableTimerRef.current !== null) {
              clearTimeout(stableTimerRef.current);
              stableTimerRef.current = null;
            }
            const manualKill = manualKillRef.current;
            manualKillRef.current = false;
            const destUrl = urlRef.current || target;
            const decision = crashGuardRef.current.recordTermination(
              ev,
              destUrl,
              Date.now(),
              { manualKill },
            );
            if (decision.action === "auto-restart") {
              setCrashed(null);
              setCrashLoop(null);
              setRestarting({
                attempt: decision.attempt,
                maxAttempts: decision.maxAttempts,
                reason: ev.reason,
              });
              if (restartTimerRef.current !== null) {
                clearTimeout(restartTimerRef.current);
              }
              restartTimerRef.current = setTimeout(() => {
                restartTimerRef.current = null;
                setRestarting(null);
                if (destUrl) setTarget(destUrl);
                setMountGen((n) => n + 1);
                setRecoveredNotice(
                  `Tab process restarted automatically (${decision.attempt}/${decision.maxAttempts})`,
                );
                if (noticeTimerRef.current !== null) {
                  clearTimeout(noticeTimerRef.current);
                }
                noticeTimerRef.current = setTimeout(() => {
                  noticeTimerRef.current = null;
                  setRecoveredNotice(null);
                }, 6_000);
              }, decision.delayMs);
            } else if (decision.action === "halt-crash-loop") {
              setRestarting(null);
              setCrashLoop({
                recentCrashes: decision.recentCrashes,
                windowMs: decision.windowMs,
                history: decision.history,
              });
              setCrashed(ev);
            } else {
              setRestarting(null);
              setCrashLoop(null);
              setCrashed(ev);
            }
          }),
          v.on("responsive", (ev) => {
            if (live) setUnresponsive(!ev.responsive);
          }),
          v.on("media-state", (st) => {
            if (!live) return;
            // While a background-preloading tab has never been activated, suppress audio/Now
            // Playing and keep any attempted media playback suspended/paused universally.
            if (backgroundPendingRef.current) {
              if (st.playing || st.audible) {
                void v.setMuted?.(true).catch(() => {});
                if (engine.capabilities.evaluate && v.evaluate) {
                  void v.evaluate(BACKGROUND_PAUSE_MEDIA_SCRIPT).catch(
                    () => {},
                  );
                }
              }
              return;
            }
            setMediaState(st);
          }),
          v.on("extension-event", (ev) => {
            if (live) setExtOverlay((cur) => applyExtensionEvent(cur, ev));
          }),
          v.on("title", (e) => {
            if (e.title) {
              const nextTrail = setEntryTitle(trailRef.current, e.title);
              if (nextTrail !== trailRef.current) {
                trailRef.current = nextTrail;
                setTrail(nextTrail);
              }
              report({ title: e.title }, nextTrail);
              recordIf(
                recording.history,
                visitsStore,
                (h) => titleVisit(h, urlRef.current, e.title),
              );
            } else {
              report({});
            }
          }),
          v.on("find-result", (e) =>
            setFindState((f) => ({
              ...f,
              matches: e.matches,
              active: e.activeMatch,
            }))),
          v.on("context-menu", (e) => {
            const r = host.getBoundingClientRect();
            setPageMenu({ ...e, x: r.left + e.x, y: r.top + e.y });
          }),
          v.on("focus-change", (e) => {
            const f = focusRef.current;
            if (!e.focused || f.focused) {
              cancelDeferredFocus?.();
              cancelDeferredFocus = null;
              return;
            }
            // Defer focus transfer while the primary mouse button is still held down so dragging
            // links, images, or text out of an inactive native web tile into the active tile does
            // not flip the tiles mid-drag.
            cancelDeferredFocus?.();
            cancelDeferredFocus = deferNativeTileFocus({
              getPointer: () =>
                native ? getPointer().catch(() => null) : Promise.resolve(null),
              getWindowRect: () =>
                native
                  ? getWindowState().catch(() => null)
                  : Promise.resolve(null),
              getTileRect: () => host.getBoundingClientRect(),
              getViewport: () => ({
                width: globalThis.innerWidth || 0,
                height: globalThis.innerHeight || 0,
              }),
              onCommit: () => {
                cancelDeferredFocus = null;
                if (!live) return;
                const cur = focusRef.current;
                if (!cur.focused) cur.onFocus(id);
              },
              onCancel: () => {
                cancelDeferredFocus = null;
                if (!live) return;
                // The user dragged out of this inactive web tile onto another tile: give keyboard
                // focus back so the inactive web view does not hold it.
                if (!focusRef.current.focused) {
                  void viewRef.current?.blur?.().catch(() => {});
                }
              },
            });
          }),
          v.on("keydown", (e) => {
            if (e.forwarded) {
              replayForwardedKey(e, "keydown", engine.capabilities.keyUp);
            }
          }),
          v.on("keyup", (e) => replayForwardedKey(e, "keyup", true)),
          v.on("download", (d) => {
            setDownloads((list) => applyDownload(list, d));
            hooksRef.current?.reportDownload?.(id, d);
          }),
          v.on("permission-request", (req) => {
            const said = decideRequest(
              sitePermissionsStore.get(),
              req.origin,
              req.permissions,
            );
            if (said !== "ask") v.answerPermission?.(req.id, said === "allow");
            else setPrompts((list) => [...list, req]);
          }),
          v.on(
            "permission-cancelled",
            (e) => setPrompts((list) => list.filter((r) => r.id !== e.id)),
          ),
          v.on("new-window", (e) => {
            // Honor per-site Pop-ups Block in Site Settings (background ⌘/middle-clicks still open).
            if (
              e.disposition !== "background-tab" &&
              sitePopupPolicy(
                  sitePermissionsStore.get(),
                  urlRef.current,
                ) === "deny"
            ) {
              return;
            }
            // A popup or a ⌘- / middle-clicked link opens beside the tile, in a tile of its own
            // (a ⌘-click's in the background); a page that asks for many gets one a second
            // (lib/web/new-window.ts).
            const { tile, popupAt: at } = answerNewWindow(
              e,
              Date.now(),
              popupAt.current,
            );
            popupAt.current = at;
            if (tile) {
              hooksRef.current?.openTile?.(tile.url, id, tile.background);
            }
          }),
        );
        void v.state().then((s) => {
          if (!live) return;
          setView({ ...s });
          urlRef.current = s.url;
          applyZoom(zoomOf(s.url), false);
          if (
            (s.load === "complete" || s.load === "failed") &&
            !isBlankDocumentUrl(s.url)
          ) {
            blankShieldRef.current?.({
              type: "load",
              state: s.load,
              url: s.url,
            });
          }
        });
        if (engine.capabilities.tlsInfo && v.securityInfo) {
          void v.securityInfo().then(
            (info) => live && setSecurityInfo(info),
            () => {},
          );
        }
        if (
          (engine.capabilities.mediaSession ||
            engine.capabilities.mediaControls ||
            engine.capabilities.pictureInPicture) && v.mediaState
        ) {
          void v.mediaState().then(
            (st) => live && setMediaState(st),
            () => {},
          );
        }
        if (
          (engine.capabilities.mediaSession ||
            engine.capabilities.mediaControls) &&
          engine.capabilities.evaluate && v.evaluate
        ) {
          offs.push(
            v.on("media-command", (cmd) => {
              void v.evaluate?.(mediaCommandScript(cmd)).catch(() => {});
            }),
          );
        }
        void v.setZOrder(zRef.current);
        if (coveredRef.current) void v.setOccluded(true);
        if (engine.capabilities.drawsAboveHtml) {
          pageFocus.set(id, () => {
            if (wantsPageRef.current) void v.focus();
          });
          offs.push(() => void pageFocus.delete(id));
          const header = host.closest("[data-testid=tile]")
            ?.querySelector("header");
          if (
            wantsPageRef.current &&
            !header?.contains(document.activeElement) &&
            !isFocusInTileToolbar(id, document.activeElement)
          ) void v.focus();
        }
      }, (err) => {
        if (live) setFailed(failureText(err));
      });
    return () => {
      live = false;
      for (const off of offs) off();
      zoomRef.current = 1;
      // The view closes: its waiting requests are refused and its downloads end (the runtime
      // ends them; the app-wide list hears it from here, since the view says nothing more).
      setPrompts([]);
      const ended = downloadsRef.current.filter((d) => !downloadOver(d)).map((
        d,
      ): WebDownload => ({ ...d, state: "cancelled", paused: false }));
      for (const d of ended) hooksRef.current?.reportDownload?.(id, d);
      if (ended.length) {
        setDownloads((list) => ended.reduce(applyDownload, list));
      }
      if (viewRef.current) {
        const closing = viewRef.current;
        hooksRef.current?.onView?.(id, null);
        viewRef.current = null;
        // Immediately silence native audio mixer & detach HTMLMediaElements so WebKit's
        // WebContent process never continues playing buffered audio after the tab closes.
        void closing.setMuted?.(true).catch(() => {});
        void closing.setNowPlaying?.(null).catch(() => {});
        if (engine.capabilities.evaluate && closing.evaluate) {
          void Promise.race([
            closing.evaluate(SILENCE_MEDIA_ON_CLOSE_SCRIPT).catch(() => {}),
            new Promise<void>((resolve) => setTimeout(resolve, 80)),
          ]).finally(() => void closing.close());
        } else {
          void closing.close();
        }
      }
      setMountedView(null);
      setSecurityInfo(null);
      setCertError(null);
      setUnresponsive(false);
      setProcessInfo(null);
      setMediaState(null);
      setCdpSession(null);
      setExtOverlay(EMPTY_EXTENSION_OVERLAY);
    };
    // `target` is read at mount only: later navigations go through the view.
    // `mountGen` bumps on crash recovery to cleanly remount a fresh isolated process.
  }, [engine, activeEmbeddable, id, mountGen]);

  // Focused from the workspace (the bar, a shortcut, the cycle): the keyboard goes to the body,
  // and with the native engine on to the page. Never steal focus from the tile's own toolbar
  // (e.g. the URL bar in `.workspace-toolbar`) or re-trigger when an overlay flips `wantsPage`.
  useEffect(() => {
    if (!isWeb || !focused || !shown) return;
    const root = hostRef.current?.closest("[data-testid=tile]");
    if (root && !isFocusInTileOrToolbar(id, document.activeElement, root)) {
      focusWebTile(id);
    }
  }, [focused, shown, isWeb, id]);

  // Hand keyboard focus to the native web view whenever the page wants it, and release it as
  // soon as an overlay (URL suggestions, popover, modal) or focus change takes over.
  useEffect(() => {
    if (!isWeb || !native || !wantsPage) return;
    if (
      document.activeElement ===
        hostRef.current?.closest("[data-testid=web-body]")
    ) {
      void viewRef.current?.focus();
    }
    return () => void viewRef.current?.blur();
  }, [isWeb, native, wantsPage]);

  // When a background-preloading tab is activated for the first time, release native media
  // suspension & background mute, reveal the already-loaded view before paint, and resume any
  // deferred autoplay media (matching Chrome's background-tab autoplay deferral).
  useLayoutEffect(() => {
    const wasBg = prevBackgroundPendingRef.current;
    prevBackgroundPendingRef.current = backgroundPending;
    if (wasBg && !backgroundPending) {
      const v = viewRef.current;
      if (v) {
        const resumeP = v.setSuspended
          ? v.setSuspended(false).catch(() => {})
          : Promise.resolve();
        void v.setMuted?.(userMutedRef.current).catch(() => {});
        if (!blankShieldActiveRef.current) {
          void v.setVisible(true).catch(() => {});
          setStartupPreview(null);
        }
        if (v.evaluate && engine?.capabilities.evaluate) {
          void resumeP.then(() => {
            if (viewRef.current !== v || backgroundPendingRef.current) return;
            void v.evaluate!(BACKGROUND_RESUME_DEFERRED_MEDIA_SCRIPT).catch(
              () => {},
            );
            setTimeout(() => {
              if (viewRef.current !== v || backgroundPendingRef.current) return;
              void v.evaluate!(BACKGROUND_RESUME_DEFERRED_MEDIA_SCRIPT).catch(
                () => {},
              );
            }, 150);
          });
        }
      }
    }
  }, [backgroundPending, engine]);

  // Covered by HTML that must show over it: the view hears of it, and again once it is mounted.
  useEffect(() => {
    void viewRef.current?.setOccluded(covered);
  }, [covered]);
  useEffect(() => {
    void viewRef.current?.setZOrder(layout.z);
  }, [layout.z]);
  // The tile moved: a move that changes no size is not seen by the view's own tracking.
  useEffect(() => {
    viewRef.current?.relayout();
  }, [layout.key]);

  /** Refuse every waiting permission request of view `v` (its page left), and drop the bar. */
  function dropPrompts(v: WebViewHandle): void {
    for (const req of promptsRef.current) v.answerPermission?.(req.id, false);
    promptsRef.current = [];
    setPrompts([]);
  }

  /**
   * Answer the first waiting request; remembered, the others the answer now covers are answered
   * too (the same site asking again for what was just allowed or denied).
   */
  const answerPermission = (allow: boolean, remember: boolean) => {
    const [req, ...rest] = promptsRef.current;
    const v = viewRef.current;
    if (!req) return;
    v?.answerPermission?.(req.id, allow);
    let stored = sitePermissionsStore.get();
    // A private window answers for this time only: it remembers nothing.
    if (remember && recording.siteSettings) {
      stored = rememberChoice(
        stored,
        req.origin,
        req.permissions,
        allow ? "allow" : "deny",
      );
      sitePermissionsStore.set(stored);
    }
    const left = rest.filter((r) => {
      const said = decideRequest(stored, r.origin, r.permissions);
      if (said === "ask") return true;
      v?.answerPermission?.(r.id, said === "allow");
      return false;
    });
    promptsRef.current = left;
    setPrompts(left);
  };

  const downloadActionRef = useRef<
    (id: number, action: DownloadAction) => void
  >(() => {});
  const downloadAction = (id: number, action: DownloadAction) => {
    if (action === "dismiss") {
      return setDownloads((list) => dismissDownload(list, id));
    }
    if (action === "reveal") {
      const path = downloads.find((d) => d.id === id)?.path;
      if (path) hooksRef.current?.revealFile?.(path);
      return;
    }
    void viewRef.current?.controlDownload?.(id, action).catch((err) =>
      console.warn(`web tile: the download did not ${action}`, err)
    );
  };

  const navigate = useCallback((input: string): boolean => {
    clearSleep();
    closeReader();
    setStartupPreview(null);
    pendingStateRestoreUrlRef.current = null;
    if (designModeRef.current.kind !== "off") cancelDesignMode();
    if (restartTimerRef.current !== null) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    setRestarting(null);
    setCrashLoop(null);
    setHttpsWarning(null);
    setCertError(null);
    setCrashed(null);
    setUnresponsive(false);
    pendingUpgradeRef.current = null;
    const text = input.trim();
    const dialogKind = parseAppDialogUrl(text);
    if (dialogKind) {
      openWebDialog({ kind: dialogKind });
      return true;
    }
    const normalizedLocal = normalizeAppUrl(text) ??
      (isLocalPage(text) ? text : null);
    if (normalizedLocal) {
      // Built-in local page (`app://start`, `app://history`, `about:blank`): drawn here, so a
      // mounted view closes (the mount effect follows `embeddable`).
      guardNavigationRef.current(() => {
        initialRestoredMountRef.current = false;
        nativeBackRef.current = 0;
        nativeFwdRef.current = 0;
        const nextTrail = pushUrl(
          trailRef.current,
          normalizedLocal,
          webTitle({ url: normalizedLocal }),
        );
        trailRef.current = nextTrail;
        setTrail(nextTrail);
        urlRef.current = normalizedLocal;
        setFailed("");
        setTarget(normalizedLocal);
        setView({
          url: normalizedLocal,
          load: "complete",
          canGoBack: false,
          canGoForward: false,
        });
        hooksRef.current?.onPage(id, {
          url: normalizedLocal,
          history: nextTrail,
        });
      }, "navigate");
      return true;
    }
    // Words that are not an address search with the default engine (Settings → Browser). With
    // the iframe engine the results page opens in the default browser (the tile's card).
    const resolved = addressToUrl(input, {
      search: hooksRef.current?.search?.template ?? true,
    });
    if (!resolved) return false;
    const upgraded = upgradeToHttps(
      resolved,
      hooksRef.current?.httpsOnly === true,
      allowedHttpHosts,
    );
    const url = upgraded.url;
    const threat = checkSafeBrowsing(url, {
      enabled: hooksRef.current?.safeBrowsing !== false,
      allowedHosts: allowedUnsafeHosts,
    });
    if (threat) {
      setSafeBrowsingWarning(threat);
      return true;
    }
    setSafeBrowsingWarning(null);
    const performNavigate = () => {
      if (upgraded.upgradedFrom) {
        pendingUpgradeRef.current = {
          httpsUrl: url,
          httpUrl: upgraded.upgradedFrom,
        };
      }
      initialRestoredMountRef.current = false;
      const v = viewRef.current;
      if (v && engine?.canEmbed(url)) {
        blankShieldRef.current?.({ type: "navigate", targetUrl: url });
        // It refuses only a URL that is not http(s), which `addressToUrl` never returns.
        void v.navigate(url).catch((err) =>
          console.warn("web tile: navigation refused", err)
        );
      } else {
        // A page the engine cannot show (or the first one it can after one it could not): the
        // view is (re)mounted, or the card offers the default browser.
        const nextTrail = pushUrl(trailRef.current, url);
        trailRef.current = nextTrail;
        setTrail(nextTrail);
        urlRef.current = url;
        setFailed("");
        setTarget(url);
        setView({
          url,
          load: "loading",
          canGoBack: false,
          canGoForward: false,
        });
        hooksRef.current?.onPage(id, { url, history: nextTrail });
      }
    };
    if (isSameDocumentUrl(urlRef.current || target, url)) {
      performNavigate();
    } else {
      guardNavigationRef.current(performNavigate, "navigate");
    }
    return true;
  }, [engine, id, target]);

  // Another tile (or window) zoomed this site: follow.
  useEffect(() => {
    if (!engine?.capabilities.zoom) return;
    return zoomStore.subscribe((z) =>
      applyZoom(zoomOf(urlRef.current, z), false)
    );
  }, [engine, applyZoom]);
  // The shared level changed, or tiles stopped zooming together: follow.
  useEffect(() => {
    if (engine?.capabilities.zoom) applyZoom(zoomOf(urlRef.current), false);
  }, [engine, applyZoom, sharedZoom]);

  const goBy = useCallback((n: number) => {
    if (n === 0) return;
    const curTrail = trailRef.current;
    const targetIdx = Math.max(
      0,
      Math.min(curTrail.entries.length - 1, curTrail.index + n),
    );
    const curUrl = urlRef.current || target;
    const destUrl = targetIdx !== curTrail.index
      ? curTrail.entries[targetIdx]
      : "";
    const canStepNativeNow = Boolean(
      viewRef.current && destUrl && !isLocalPage(destUrl) &&
        (n < 0
          ? Math.abs(n) <= nativeBackRef.current
          : n <= nativeFwdRef.current),
    );
    const needsProbe = destUrl
      ? shouldProbeBeforeUnloadForHistoryStep(curUrl, destUrl, canStepNativeNow)
      : false;
    const performGo = () => {
      clearSleep();
      closeReader();
      const latestTrail = trailRef.current;
      const latestIdx = Math.max(
        0,
        Math.min(latestTrail.entries.length - 1, latestTrail.index + n),
      );
      const v = viewRef.current;
      if (latestIdx === latestTrail.index) {
        // Fallback to native view history if the view has steps beyond our tracked trail.
        if (!v) return;
        blankShieldRef.current?.({ type: "navigate" });
        stepRef.current = n;
        void (async () => {
          for (let i = 0; i < Math.abs(n); i++) {
            await (n < 0 ? v.back() : v.forward()).catch(() => {});
          }
        })();
        return;
      }
      const targetUrl = latestTrail.entries[latestIdx];
      const canStepNatively = Boolean(
        v && !isLocalPage(targetUrl) &&
          (n < 0
            ? Math.abs(n) <= nativeBackRef.current
            : n <= nativeFwdRef.current),
      );
      if (canStepNatively && v) {
        blankShieldRef.current?.({ type: "navigate", targetUrl });
        stepRef.current = n;
        void (async () => {
          for (let i = 0; i < Math.abs(n); i++) {
            await (n < 0 ? v.back() : v.forward()).catch(() => {});
          }
        })();
        return;
      }
      // Restored tab history or stepping to/from an `app://` page: jump `trail` directly without
      // truncating forward entries and load the destination page.
      const nextTrail = jumpToIndex(latestTrail, latestIdx);
      trailRef.current = nextTrail;
      setTrail(nextTrail);
      nativeBackRef.current = 0;
      nativeFwdRef.current = 0;
      initialRestoredMountRef.current = false;
      urlRef.current = targetUrl;
      const savedTitle = historyTitleAt(nextTrail, latestIdx);
      if (isLocalPage(targetUrl)) {
        setFailed("");
        setTarget(targetUrl);
        setView({
          url: targetUrl,
          load: "complete",
          canGoBack: false,
          canGoForward: false,
        });
        hooksRef.current?.onPage(id, {
          url: targetUrl,
          ...(savedTitle ? { title: savedTitle } : {}),
          history: nextTrail,
        });
        return;
      }
      trailJumpRef.current = latestIdx;
      if (v && engine?.canEmbed(targetUrl)) {
        blankShieldRef.current?.({ type: "navigate", targetUrl });
        void v.navigate(targetUrl).catch((err) =>
          console.warn("web tile: history restore navigation refused", err)
        );
      } else {
        setFailed("");
        setTarget(targetUrl);
        setView({
          url: targetUrl,
          load: "loading",
          canGoBack: false,
          canGoForward: false,
        });
        hooksRef.current?.onPage(id, {
          url: targetUrl,
          ...(savedTitle ? { title: savedTitle } : {}),
          history: nextTrail,
        });
      }
    };
    if (!needsProbe) {
      performGo();
    } else {
      guardNavigationRef.current(performGo, "navigate");
    }
  }, [engine, id, target]);
  // Tiles zooming together: a page without a zoom of its own steps the shared level; one with
  // its own steps that, and Actual Size forgets it (the page joins the shared level again).
  const together = () =>
    sharedRef.current !== null &&
    ownSiteZoom(zoomStore.get(), urlRef.current) === undefined;
  const zoomBy = (dir: 1 | -1) => {
    const shared = sharedRef.current;
    if (shared !== null && together()) {
      return hooksRef.current?.setSharedZoom?.(stepTileZoom(shared, dir));
    }
    applyZoom(stepZoom(zoomRef.current, dir), true);
  };
  const zoomReset = () => {
    if (sharedRef.current === null) return applyZoom(1, true);
    if (together()) return hooksRef.current?.setSharedZoom?.(1);
    zoomStore.set(setSiteZoom(zoomStore.get(), urlRef.current, 1));
  };
  const closeFind = () => {
    setFindState(NO_FIND);
    void viewRef.current?.stopFind().catch(() => {});
  };
  const findNext = (dir: 1 | -1) => {
    const text = findRef.current.text;
    if (!text) return;
    void viewRef.current?.find(text, { forward: dir === 1 }).catch((err) =>
      console.warn("web tile: find refused", err)
    );
  };
  const findRef = useRef(find);
  findRef.current = find;
  const can = {
    zoom: !!engine?.capabilities.zoom,
    find: !!engine?.capabilities.find,
    print: !!engine?.capabilities.print,
    printToPdf: !!engine?.capabilities.printToPdf,
    devTools: !!engine?.capabilities.devTools ||
      !!engine?.capabilities.inspectable,
    tlsInfo: !!engine?.capabilities.tlsInfo,
    processInfo: !!engine?.capabilities.processInfo,
    pictureInPicture: !!engine?.capabilities.pictureInPicture,
    mediaControls: !!engine?.capabilities.mediaControls,
    mediaSession: !!engine?.capabilities.mediaSession,
    cdp: !!engine?.capabilities.cdp && hooks?.privateWindow !== true,
    cdpNative: !!engine?.capabilities.cdpNative,
    extensions: !!engine?.capabilities.extensions,
    capture: !!engine?.capabilities.capture,
    captureFullPage: !!engine?.capabilities.captureFullPage,
    evaluate: !!engine?.capabilities.evaluate,
    cookies: !!engine?.capabilities.cookies && !!engine?.cookies,
    suspend: !!engine?.capabilities.suspend,
  };
  const toggleMute = useCallback(() => {
    const v = viewRef.current;
    if (!v?.setMuted) return;
    const nextMuted = !(mediaState?.muted === true);
    userMutedRef.current = nextMuted;
    setMediaState((cur) =>
      cur
        ? { ...cur, muted: nextMuted }
        : { playing: false, audible: false, muted: nextMuted, pip: false }
    );
    void v.setMuted(nextMuted).catch(() => {});
  }, [mediaState?.muted]);
  const togglePip = useCallback(() => {
    const v = viewRef.current;
    if (!v?.togglePictureInPicture) return;
    void v.togglePictureInPicture().then((pip) => {
      setMediaState((cur) =>
        cur
          ? { ...cur, pip }
          : { playing: true, audible: false, muted: false, pip }
      );
    }).catch(() => {});
  }, []);
  const toggleVideoLoop = useCallback((video: WebContextMenuVideo) => {
    const v = viewRef.current;
    if (!v?.evaluate || !engine?.capabilities.evaluate) return;
    void v.evaluate(
      buildVideoTogglePropScript(video.token, video.index, "loop"),
    ).catch((err) => console.warn("web tile: toggle video loop failed", err));
  }, [engine]);
  const toggleVideoControls = useCallback((video: WebContextMenuVideo) => {
    const v = viewRef.current;
    if (!v?.evaluate || !engine?.capabilities.evaluate) return;
    void v.evaluate(
      buildVideoTogglePropScript(video.token, video.index, "controls"),
    ).catch((err) =>
      console.warn("web tile: toggle video controls failed", err)
    );
  }, [engine]);
  const captureVideoFrameDataUrl = useCallback(
    async (video: WebContextMenuVideo): Promise<string | null> => {
      const v = viewRef.current;
      if (!v) return null;
      let cropRect = video.rect;
      if (v.evaluate && engine?.capabilities.evaluate) {
        try {
          const raw = await v.evaluate(
            buildVideoCaptureFrameScript(video.token, video.index),
          );
          const res = parseVideoFrameCaptureResult(raw);
          if (res.ok) return res.dataUrl;
          if (res.rect) cropRect = res.rect;
        } catch {
          // Fall through to viewport capture + crop.
        }
      }
      if (!v.capture || !engine?.capabilities.capture) return null;
      try {
        const shotBlob = await Promise.race([
          v.capture({ format: "png", scale: 1 }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
        if (!shotBlob) return null;
        const blobUrl = URL.createObjectURL(shotBlob);
        try {
          return await cropDataUrlToRect(blobUrl, cropRect);
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      } catch {
        return null;
      }
    },
    [engine],
  );
  const saveVideoFrame = useCallback((video: WebContextMenuVideo) => {
    const filename = suggestedVideoFrameFilename(
      page?.title ?? "",
      urlRef.current || target,
      video.currentTime,
    );
    void captureVideoFrameDataUrl(video).then(async (dataUrl) => {
      if (!dataUrl) return;
      const base64 = dataUrlToBase64Png(dataUrl);
      if (!base64) return;
      const saver = hooksRef.current?.saveImage;
      if (saver) {
        await saver(base64, filename);
        return;
      }
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }).catch((err) => console.warn("web tile: Save Video Frame failed", err));
  }, [captureVideoFrameDataUrl, page?.title, target]);
  const copyVideoFrame = useCallback((video: WebContextMenuVideo) => {
    void captureVideoFrameDataUrl(video).then(async (dataUrl) => {
      if (!dataUrl) return;
      const base64 = dataUrlToBase64Png(dataUrl);
      if (!base64) return;
      const copier = hooksRef.current?.copyImage;
      if (copier) {
        const ok = await copier(base64);
        if (ok) return;
      }
      const clip = globalThis.navigator?.clipboard;
      const ClipItem = globalThis.ClipboardItem;
      if (!clip?.write || !ClipItem) return;
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      await clip.write([
        new ClipItem({ "image/png": new Blob([bytes], { type: "image/png" }) }),
      ]);
    }).catch((err) => console.warn("web tile: Copy Video Frame failed", err));
  }, [captureVideoFrameDataUrl]);
  const saveVideo = useCallback((video: WebContextMenuVideo) => {
    if (!video.srcUrl) return;
    const v = viewRef.current;
    if (!v?.evaluate || !engine?.capabilities.evaluate) return;
    const filename = suggestedVideoFilename(video.srcUrl, page?.title ?? "");
    void v.evaluate(buildVideoTriggerDownloadScript(video.srcUrl, filename))
      .catch((err) => console.warn("web tile: Save Video failed", err));
  }, [engine, page?.title]);
  const toggleVideoPip = useCallback((video: WebContextMenuVideo) => {
    const v = viewRef.current;
    if (!v) return;
    const wasInPip = video.inPip || mediaState?.pip === true;
    const fallbackDomPip = () => {
      if (!v.evaluate || !engine?.capabilities.evaluate) return;
      void v.evaluate(buildVideoTogglePipScript(video.token, video.index))
        .then((res) => {
          if (typeof res === "boolean") {
            setMediaState((cur) =>
              cur ? { ...cur, pip: res } : {
                playing: !video.paused,
                audible: !video.muted,
                muted: video.muted,
                pip: res,
              }
            );
          }
        })
        .catch(() => {});
    };
    if (v.togglePictureInPicture && engine?.capabilities.pictureInPicture) {
      void v.togglePictureInPicture().then((pip) => {
        if (!wasInPip && !pip) {
          fallbackDomPip();
          return;
        }
        setMediaState((cur) =>
          cur ? { ...cur, pip } : {
            playing: !video.paused,
            audible: !video.muted,
            muted: video.muted,
            pip,
          }
        );
      }).catch(() => fallbackDomPip());
      return;
    }
    fallbackDomPip();
  }, [engine, mediaState?.pip]);
  const openCdpDevTools = useCallback(() => {
    const v = viewRef.current;
    if (!v || hooks?.privateWindow) return;
    if (v.enableCdp) {
      setCdpLoading(true);
      void v.enableCdp().then((sess) => {
        setCdpSession(sess);
        void v.openDevTools({ mode: "cdp" }).catch(() => {
          if (sess.inspectorUrl) {
            hooksRef.current?.openTile?.(sess.inspectorUrl, id);
          }
        });
      }).catch((err) => console.warn("web tile: CDP enable failed", err))
        .finally(() => setCdpLoading(false));
      return;
    }
    void v.openDevTools({ mode: "cdp" }).catch(() => {});
  }, [hooks?.privateWindow, id]);
  const openCdpInspectorTile = useCallback(() => {
    if (cdpSession?.inspectorUrl) {
      hooksRef.current?.openTile?.(cdpSession.inspectorUrl, id);
    }
  }, [cdpSession?.inspectorUrl, id]);
  const stopCdp = useCallback(() => {
    setCdpSession(null);
    void viewRef.current?.disableCdp?.().catch(() => {});
  }, []);
  const relayoutView = useCallback(() => {
    viewRef.current?.relayout();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => viewRef.current?.relayout());
    }
  }, []);
  const blurPage = useCallback(() => {
    void viewRef.current?.blur();
  }, []);
  const toggleInspector = useCallback(() => {
    const next = !inspectorOpenRef.current;
    setInspectorOpen(next);
    if (next) {
      const v = viewRef.current;
      if (
        v?.enableCdp && !cdpSessionRef.current && engine?.capabilities.cdp &&
        hooksRef.current?.privateWindow !== true
      ) {
        setCdpLoading(true);
        void v.enableCdp()
          .then((sess) => setCdpSession(sess))
          .catch(() => {})
          .finally(() => setCdpLoading(false));
      }
    }
    relayoutView();
  }, [engine, relayoutView]);
  const closeInspector = useCallback(() => {
    setInspectorOpen(false);
    relayoutView();
  }, [relayoutView]);
  const answerExtensionPermission = useCallback((allow: boolean) => {
    const first = extOverlay.prompts[0];
    if (!first) return;
    setExtOverlay((cur) => resolveExtensionPrompt(cur, first.requestId));
    void engine?.extensions?.respondPermission(first.requestId, allow).catch(
      () => {},
    );
  }, [extOverlay.prompts, engine]);

  useEffect(() => {
    if (!isWeb) return;
    const v = viewRef.current;
    if (!mediaState || backgroundPending) {
      unregisterTabMedia(id);
      if (v?.setNowPlaying) void v.setNowPlaying(null).catch(() => {});
      return;
    }
    const label = page?.title || hostLabel(view.url || target) || "Web Tab";
    registerTabMedia({
      tileId: id,
      title: label,
      url: view.url || target,
      state: mediaState,
      toggleMute,
      togglePip,
    });
    if (v?.setNowPlaying) {
      const active = mediaState.playing || mediaState.audible;
      void v.setNowPlaying(
        active
          ? {
            title: mediaState.title || label,
            ...(mediaState.artist ? { artist: mediaState.artist } : {}),
            ...(mediaState.artwork ? { artwork: mediaState.artwork } : {}),
            playing: mediaState.playing,
            active: true,
          }
          : null,
      ).catch(() => {});
    }
    return () => {
      unregisterTabMedia(id);
      if (viewRef.current?.setNowPlaying) {
        void viewRef.current.setNowPlaying(null).catch(() => {});
      }
    };
  }, [
    isWeb,
    id,
    page?.title,
    view.url,
    target,
    mediaState,
    backgroundPending,
    toggleMute,
    togglePip,
    toggleVideoLoop,
    toggleVideoControls,
    saveVideoFrame,
    copyVideoFrame,
    saveVideo,
    toggleVideoPip,
  ]);
  const savePdf = useCallback(() => {
    const v = viewRef.current;
    const saver = hooksRef.current?.savePdf;
    if (!v?.printToPdf || !engine?.capabilities.printToPdf || !saver) return;
    setPdfSaving(true);
    const filename = suggestedPdfFilename(
      page?.title ?? "",
      urlRef.current || target,
    );
    void v.printToPdf({ printBackground: true })
      .then((bytes) => saver(bytes, filename))
      .catch((err) => console.warn("web tile: Save Page as PDF failed", err))
      .finally(() => setPdfSaving(false));
  }, [engine, page?.title, target]);
  const refreshProcessInfo = useCallback(() => {
    const v = viewRef.current;
    if (!v?.processInfo || !engine?.capabilities.processInfo) return;
    void v.processInfo().then(
      (info) => setProcessInfo(info),
      () => {},
    );
  }, [engine]);
  const reloadCrashed = useCallback(() => {
    if (restartTimerRef.current !== null) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    crashGuardRef.current.resetForManualReload();
    const dest = urlRef.current || target;
    setCrashed(null);
    setCrashLoop(null);
    setRestarting(null);
    setUnresponsive(false);
    setCertError(null);
    if (dest) setTarget(dest);
    setMountGen((n) => n + 1);
  }, [target]);

  const cancelAutoRestart = useCallback(() => {
    if (restartTimerRef.current !== null) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    setRestarting(null);
    setCrashed(lastTerminatedRef.current ?? { reason: "crash" });
  }, []);

  const terminateManual = useCallback(() => {
    const v = viewRef.current;
    manualKillRef.current = true;
    if (v?.terminate && engine?.capabilities.processLifecycle) {
      void v.terminate().catch(() => {
        manualKillRef.current = false;
        setCrashed({ reason: "killed" });
      });
    } else {
      manualKillRef.current = false;
      setCrashed({ reason: "killed" });
    }
  }, [engine]);

  // Clean up crash-guard timers on tile unmount.
  useEffect(() => {
    return () => {
      if (restartTimerRef.current !== null) {
        clearTimeout(restartTimerRef.current);
      }
      if (stableTimerRef.current !== null) {
        clearTimeout(stableTimerRef.current);
      }
      if (noticeTimerRef.current !== null) {
        clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Keep Qutty's live Task Manager process registry synchronized for this web tile.
  useEffect(() => {
    if (!isWeb) return;
    const snap = crashGuardRef.current.snapshot(Date.now(), {
      unresponsive,
      restarting: restarting !== null,
      stopped: sleeping !== null || (crashed !== null && crashLoop === null),
    });
    registerWebTabProcess({
      tileId: id,
      title: page?.title || hostLabel(view.url || target) || "Web Tab",
      url: view.url || target,
      isolated: native && !!engine?.capabilities.processLifecycle,
      processInfo,
      health: snap.health,
      totalCrashes: snap.totalCrashes,
      autoRestarts: snap.autoRestarts,
      loopTripped: snap.loopTripped,
      restart: reloadCrashed,
      terminate: terminateManual,
      refreshInfo: refreshProcessInfo,
    });
    return () => unregisterWebTabProcess(id);
  }, [
    isWeb,
    id,
    page?.title,
    view.url,
    target,
    native,
    engine,
    processInfo,
    unresponsive,
    restarting,
    sleeping,
    crashed,
    crashLoop,
    reloadCrashed,
    terminateManual,
    refreshProcessInfo,
  ]);
  // Design Mode picking lifecycle: inject hover/click picker, poll `documentElement.dataset`,
  // capture & crop element screenshot on click, and clean up overlay on exit/navigation/unmount.
  useEffect(() => {
    const v = mountedView;
    if (
      designMode.kind !== "picking" || !v?.evaluate ||
      !engine?.capabilities.evaluate
    ) {
      return;
    }
    let active = true;
    let polling = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const seq = ++designCaptureSeqRef.current;

    void v.evaluate(DESIGN_MODE_INSTALL_SCRIPT).catch(() => {
      if (active) setDesignMode(DESIGN_MODE_OFF);
    });

    const stopPolling = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const pollOnce = async () => {
      if (!active || polling || !v.evaluate) return;
      polling = true;
      try {
        const raw = await v.evaluate(DESIGN_MODE_POLL_SCRIPT);
        if (!active || designCaptureSeqRef.current !== seq) return;
        const result = parseDesignModePollResult(raw);
        if (result.kind === "pending") return;
        stopPolling();
        if (result.kind === "cancelled") {
          void v.evaluate(DESIGN_MODE_CLEANUP_SCRIPT).catch(() => {});
          setDesignMode((cur) => reduceDesignMode(cur, { type: "cancel" }));
          return;
        }
        // Capture full viewport screenshot while the native view is still visible & unoccluded
        // (the click handler already removed the highlight overlay synchronously).
        let shotBlob: Blob | null = null;
        if (engine.capabilities.capture && v.capture) {
          try {
            shotBlob = await Promise.race([
              v.capture({ format: "png", scale: 1 }),
              new Promise<null>((resolve) =>
                setTimeout(() => resolve(null), 1500)
              ),
            ]);
          } catch {
            shotBlob = null;
          }
        }
        if (!active || designCaptureSeqRef.current !== seq) return;
        setDesignMode((cur) =>
          reduceDesignMode(cur, { type: "captured", capture: result.capture })
        );
        if (shotBlob) {
          const blobUrl = URL.createObjectURL(shotBlob);
          try {
            const cropped = await cropDataUrlToRect(
              blobUrl,
              result.capture.rect,
            );
            if (cropped && designCaptureSeqRef.current === seq) {
              setDesignMode((cur) =>
                reduceDesignMode(cur, {
                  type: "updateScreenshot",
                  croppedDataUrl: cropped,
                })
              );
            }
          } finally {
            URL.revokeObjectURL(blobUrl);
          }
        }
      } catch {
        // Transient evaluate failure while page is navigating; next poll or url event resolves it.
      } finally {
        polling = false;
      }
    };

    timer = setInterval(() => void pollOnce(), 120);

    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelDesignMode();
      }
    };
    globalThis.addEventListener("keydown", onWindowKeyDown, true);

    return () => {
      active = false;
      stopPolling();
      globalThis.removeEventListener("keydown", onWindowKeyDown, true);
      void v.evaluate?.(DESIGN_MODE_CLEANUP_SCRIPT).catch(() => {});
    };
  }, [designMode.kind, mountedView, engine, cancelDesignMode]);

  // Cancel Design Mode if the tile is hidden, closed, or enters sleep/crash.
  useEffect(() => {
    if (
      designMode.kind !== "off" &&
      (!mountedView || sleeping !== null || crashed !== null)
    ) {
      cancelDesignMode();
    }
  }, [designMode.kind, mountedView, sleeping, crashed, cancelDesignMode]);

  const reloadHard = () => {
    if (sleeping) {
      wakeTab();
      return;
    }
    guardNavigationRef.current(() => {
      blankShieldRef.current?.({ type: "navigate", reload: true });
      void viewRef.current?.reload({ ignoreCache: true });
    }, "reload");
  };
  const runCommand = (cmd: WebKeyCommand) => {
    const v = viewRef.current;
    // A native page that has the keyboard hands it back first: a field of the tile's (the
    // address, find, the star's popover) is about to take it.
    const toChrome = () => void v?.blur();
    switch (cmd.kind) {
      case "focusAddress":
        toChrome();
        return focusAddressOf(id);
      case "reload":
        return guardNavigationRef.current(() => {
          blankShieldRef.current?.({ type: "navigate", reload: true });
          void v?.reload(
            cmd.ignoreCache ? { ignoreCache: true } : undefined,
          );
        }, "reload");
      case "stop":
        blankShieldRef.current?.({ type: "timeout" });
        return void v?.stop();
      case "back":
        return goBy(-1);
      case "forward":
        return goBy(1);
      case "bookmark":
        toChrome();
        return setStarOpen((o) => !o);
      case "find":
        if (!can.find) return;
        toChrome();
        setFindState((f) => ({ ...f, open: true }));
        // The field takes the keyboard once it renders (app/web-chrome.tsx).
        findFocusTick.current++;
        return;
      case "findNext":
        return findNext(cmd.dir);
      case "zoom":
        return zoomBy(cmd.dir);
      case "zoomReset":
        return zoomReset();
      case "print":
        if (readerRef.current.status === "ready") {
          const art = readerRef.current.article;
          printHtmlDocument(
            buildReaderPrintHtml({
              title: art.title,
              description: art.description,
              url: art.url,
              host: art.host,
              readingMinutes: art.readingMinutes,
              markdown: readerBlocksToMarkdown(art.blocks),
            }),
          );
          return;
        }
        if (can.print) {
          void v?.print().catch((e) => console.warn("web tile: print", e));
        }
        return;
      case "devTools":
        toChrome();
        toggleInspector();
        return;
      case "designMode":
        toChrome();
        toggleDesignMode();
        return;
    }
  };
  const findFocusTick = useRef(0);
  const runRef = useRef(runCommand);
  runRef.current = runCommand;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  downloadActionRef.current = downloadAction;
  const checkBeforeUnload = useCallback((): Promise<boolean> => {
    const v = viewRef.current;
    const curUrl = urlRef.current || target;
    if (
      !v?.evaluate || !engine?.capabilities.evaluate || sleeping !== null ||
      !curUrl || isLocalPage(curUrl)
    ) {
      return Promise.resolve(false);
    }
    return probeBeforeUnload((script) => v.evaluate!(script));
  }, [engine, sleeping, target]);

  const silenceMediaNow = useCallback((muteView = true) => {
    const v = viewRef.current;
    if (!v) return;
    if (muteView) void v.setMuted?.(true).catch(() => {});
    void v.setNowPlaying?.(null).catch(() => {});
    if (engine?.capabilities.evaluate && v.evaluate) {
      void v.evaluate(SILENCE_MEDIA_ON_CLOSE_SCRIPT).catch(() => {});
    }
  }, [engine]);

  const guardNavigation = useCallback(
    (proceed: () => void, kind: "navigate" | "reload" = "navigate") => {
      const confirm = hooksRef.current?.confirmLeaveSite;
      const v = viewRef.current;
      const curUrl = urlRef.current || target;
      if (
        !confirm || !v?.evaluate || !engine?.capabilities.evaluate ||
        sleeping !== null || !curUrl || isLocalPage(curUrl)
      ) {
        proceed();
        return;
      }
      void checkBeforeUnload().then((blocked) => {
        if (!blocked) {
          proceed();
          return;
        }
        confirm({
          tileId: id,
          host: hostLabel(curUrl) || curUrl,
          title: page?.title || hostLabel(curUrl) || "This page",
          kind,
          proceed: () => {
            silenceMediaNow(false);
            proceed();
          },
        });
      });
    },
    [
      checkBeforeUnload,
      engine,
      id,
      page?.title,
      silenceMediaNow,
      sleeping,
      target,
    ],
  );
  const guardNavigationRef = useRef<
    (proceed: () => void, kind?: "navigate" | "reload") => void
  >((proceed) => proceed());
  guardNavigationRef.current = guardNavigation;

  const toggleMuteRef = useRef(toggleMute);
  toggleMuteRef.current = toggleMute;
  const mediaMutedRef = useRef(mediaState?.muted === true);
  mediaMutedRef.current = mediaState?.muted === true;
  const checkBeforeUnloadRef = useRef(checkBeforeUnload);
  checkBeforeUnloadRef.current = checkBeforeUnload;
  const silenceMediaNowRef = useRef(silenceMediaNow);
  silenceMediaNowRef.current = silenceMediaNow;
  useEffect(() => {
    if (!isWeb) return;
    webCommands.set(id, (cmd) => runRef.current(cmd));
    webNavigators.set(id, (u) => void navigateRef.current(u));
    webDownloadControls.set(
      id,
      (download, action) => downloadActionRef.current(download, action),
    );
    webMuteControls.set(id, {
      toggle: () => toggleMuteRef.current(),
      isMuted: () => mediaMutedRef.current,
    });
    webBeforeUnloadProbes.set(id, () => checkBeforeUnloadRef.current());
    webMediaSilencers.set(id, () => silenceMediaNowRef.current(true));
    return () => {
      webCommands.delete(id);
      webNavigators.delete(id);
      webDownloadControls.delete(id);
      webMuteControls.delete(id);
      webBeforeUnloadProbes.delete(id);
      webMediaSilencers.delete(id);
    };
  }, [id, isWeb]);

  const [pwaCandidate, setPwaCandidate] = useState<
    PwaManifestCandidate | null
  >(null);
  const pwaProbedUrlRef = useRef<string>("");

  // Probe the page's `<link rel="manifest">` and icons after load completes so the URL bar
  // shows the Install App icon for installable PWAs (and has cached icon bytes ready).
  useEffect(() => {
    const curUrl = view.url || target;
    if (
      !isWeb || !embeddable || sleeping !== null || !curUrl ||
      isLocalPage(curUrl)
    ) {
      pwaProbedUrlRef.current = "";
      setPwaCandidate(null);
      return;
    }
    if (view.load !== "complete") return;
    const v = mountedView;
    if (!v?.evaluate || !engine?.capabilities.evaluate) {
      setPwaCandidate(buildFallbackPwaCandidate(curUrl, page?.title));
      return;
    }
    if (pwaProbedUrlRef.current === curUrl) return;
    pwaProbedUrlRef.current = curUrl;
    let alive = true;
    void v.evaluate(PWA_MANIFEST_PROBE_SCRIPT).then((raw) => {
      if (!alive) return;
      setPwaCandidate(parsePwaProbeResult(raw, curUrl, page?.title));
    }, () => {
      if (!alive) return;
      setPwaCandidate(buildFallbackPwaCandidate(curUrl, page?.title));
    });
    return () => {
      alive = false;
    };
  }, [
    isWeb,
    embeddable,
    sleeping,
    view.url,
    view.load,
    target,
    mountedView,
    engine,
    page?.title,
  ]);

  const capturePageStateNow = useCallback((includePreview: boolean) => {
    if (!recording.history || !isWeb || backgroundPendingRef.current) return;
    const v = viewRef.current;
    const activeUrl = urlRef.current || target;
    if (!v || !activeUrl || isLocalPage(activeUrl)) return;
    const storage = pageStateStorage();
    if (!storage) return;
    if (engine?.capabilities.evaluate && v.evaluate) {
      void v.evaluate(CAPTURE_PAGE_STATE_SCRIPT).then((raw) => {
        const parsed = parseCapturedPageState(raw);
        if (parsed) savePageState(activeUrl, parsed, storage);
      }).catch(() => {});
    }
    if (
      includePreview && focused && shown && !coveredRef.current &&
      !blankShieldActiveRef.current && engine?.capabilities.capture &&
      v.capture
    ) {
      const now = Date.now();
      if (now - lastPreviewCaptureAtRef.current < 10_000) return;
      lastPreviewCaptureAtRef.current = now;
      void v.capture({ format: "jpeg", quality: 0.65, scale: 0.5 })
        .then((blob) => blobToDataUrl(blob))
        .then((dataUrl) => {
          if (dataUrl) savePagePreview(activeUrl, dataUrl, storage);
        })
        .catch(() => {});
    }
  }, [engine, focused, isWeb, shown, target]);

  // Save playback time-index immediately whenever media pauses (e.g. pausing a video before quit).
  useEffect(() => {
    const isPlaying = mediaState?.playing === true;
    const wasPlaying = prevPlayingForSaveRef.current;
    prevPlayingForSaveRef.current = isPlaying;
    if (wasPlaying && !isPlaying) {
      capturePageStateNow(true);
    }
  }, [mediaState?.playing, capturePageStateNow]);

  // Periodically snapshot playback time-index, scroll position, and a compact preview while active,
  // and capture once on tab blur / window hide so cold restarts resume instantaneously.
  useEffect(() => {
    if (!isWeb || !mountedView || !recording.history) return;
    if (!focused) return;
    const interval = setInterval(() => {
      capturePageStateNow(true);
    }, 15_000);
    const onHide = () => capturePageStateNow(false);
    globalThis.addEventListener?.("pagehide", onHide);
    globalThis.addEventListener?.("beforeunload", onHide);
    return () => {
      clearInterval(interval);
      globalThis.removeEventListener?.("pagehide", onHide);
      globalThis.removeEventListener?.("beforeunload", onHide);
      capturePageStateNow(true);
    };
  }, [isWeb, mountedView, focused, capturePageStateNow]);

  if (!page) return null;
  // Start Page & Blank keep the address field empty and ready to type; explicit `app://` pages
  // like `app://history` and `app://apps` display their canonical `app://` URL in the address bar.
  const historyPage = isHistoryPage(target);
  const appsPage = isAppsPage(target);
  const url = historyPage
    ? HISTORY_PAGE
    : appsPage
    ? APPS_PAGE
    : local
    ? ""
    : embeddable
    ? view.url || target
    : target;
  const installedPwas = hooks?.installedPwas ?? [];
  const installedPwa = findInstalledPwaForUrl(installedPwas, url);
  const installCurrentPageAsApp = () => {
    const open = hooksRef.current?.openPwaInstall;
    if (!open || !url || isLocalPage(url)) return;
    const candidate = pwaCandidate ??
      buildFallbackPwaCandidate(
        url,
        page.title,
        faviconFor(faviconStore.get(), url),
      );
    if (candidate) open(candidate);
  };
  const home = hooks?.home;
  const copy = (text: string) => {
    if (hooksRef.current?.copy) return hooksRef.current.copy(text);
    void writeClipboardText(text);
  };
  const backIndices = Array.from(
    { length: trail.index },
    (_, k) => trail.index - 1 - k,
  );
  const forwardIndices = Array.from(
    { length: Math.max(0, trail.entries.length - 1 - trail.index) },
    (_, k) => trail.index + 1 + k,
  );
  const backList = backIndices.map((idx) => trail.entries[idx]);
  const forwardList = forwardIndices.map((idx) => trail.entries[idx]);
  const backEntries = backIndices.map((idx) => ({
    url: trail.entries[idx],
    title: historyTitleAt(trail, idx),
  }));
  const forwardEntries = forwardIndices.map((idx) => ({
    url: trail.entries[idx],
    title: historyTitleAt(trail, idx),
  }));
  const readPageHtml = async (targetUrl: string): Promise<string> => {
    const v = viewRef.current;
    if (v?.evaluate && engine?.capabilities.evaluate) {
      const raw = await v.evaluate(READER_HTML_SCRIPT);
      if (typeof raw === "string" && raw.trim()) return raw;
    }
    const res = await fetch(targetUrl);
    return res.ok ? await res.text() : "";
  };
  return {
    hostRef,
    url,
    load: activeEmbeddable ? view.load : "complete",
    canGoBack: (activeEmbeddable && view.canGoBack) || trailCanGoBack(trail),
    canGoForward: (activeEmbeddable && view.canGoForward) ||
      trailCanGoForward(trail),
    embeddable,
    blank: target === BLANK_PAGE,
    startPage: isStartPage(target),
    historyPage,
    appsPage,
    pwaCandidate,
    installedPwa,
    installedPwas,
    installCurrentPageAsApp,
    launchPwa: (pwaId) => hooksRef.current?.launchPwa?.(pwaId),
    uninstallPwa: (pwaId) => hooksRef.current?.uninstallPwa?.(pwaId),
    ...(hooks?.revealPwaAppsFolder
      ? { revealPwaAppsFolder: hooks.revealPwaAppsFolder }
      : {}),
    ...(hooks?.partition ? { partition: hooks.partition } : {}),
    ...(hooks?.restoreClosedTab
      ? { restoreClosedTab: hooks.restoreClosedTab }
      : {}),
    search: hooks?.search ?? DEFAULT_SEARCH_OFFER,
    newPrivateWindow: hooks?.newPrivateWindow,
    privateWindow: hooks?.privateWindow === true,
    pending: engine === null,
    native,
    failed,
    inset,
    startupPreview,
    navigate,
    home: () => {
      const to = hooksRef.current?.home;
      if (to) navigate(to);
    },
    hasHome: !!home &&
      (isStartPage(home) || native || !!engine?.canEmbed(home)),
    back: () => goBy(-1),
    forward: () => goBy(1),
    reload: () => {
      if (sleeping) {
        wakeTab();
        return;
      }
      closeReader();
      if (designModeRef.current.kind !== "off") cancelDesignMode();
      blankShieldRef.current?.({ type: "navigate", reload: true });
      void viewRef.current?.reload();
    },
    stop: () => {
      blankShieldRef.current?.({ type: "timeout" });
      void viewRef.current?.stop();
    },
    openExternal: () => {
      if (url) hooksRef.current?.openExternal(url);
    },
    title: page.title ?? "",
    login: hooks?.login?.(id),
    openUrl: (to, where) => {
      if (where === "browser") return hooksRef.current?.openExternal(to);
      if (where === "window") {
        if (hooksRef.current?.openWindow) {
          return hooksRef.current.openWindow(to);
        }
        if (hooksRef.current?.openTile) {
          return hooksRef.current.openTile(to, id, false);
        }
      }
      if (where === "background" && hooksRef.current?.openTile) {
        return hooksRef.current.openTile(to, id, true);
      }
      if (where === "tile" && hooksRef.current?.openTile) {
        return hooksRef.current.openTile(to, id, false);
      }
      navigate(to);
      if (!focusRef.current.focused) focusRef.current.onFocus(id);
    },
    zoom,
    zoomBy,
    zoomReset,
    reloadHard,
    can,
    ...(engine?.cookies && engine.capabilities.cookies
      ? {
        listCookies: (domain?: string) => engine.cookies!.list(domain),
        deleteCookie: (cookie: WebCookieDescriptor) =>
          engine.cookies!.delete(cookie),
      }
      : {}),
    mediaState,
    toggleMute,
    togglePip,
    toggleVideoLoop,
    toggleVideoControls,
    saveVideoFrame,
    copyVideoFrame,
    saveVideo,
    toggleVideoPip,
    cdpSession,
    cdpLoading,
    openCdpDevTools,
    openCdpInspectorTile,
    stopCdp,
    inspectorOpen,
    toggleInspector,
    closeInspector,
    blurPage,
    relayoutView,
    extensionPrompt: extOverlay.prompts[0] ?? null,
    answerExtensionPermission,
    ...(mountedView?.nativeId ? { nativeViewId: mountedView.nativeId } : {}),
    print: () => runCommand({ kind: "print" }),
    ...(canNativeShare()
      ? {
        shareNative: () => {
          void shareViaNativeSheet({
            title: page?.title || url,
            url,
          });
        },
      }
      : {}),
    copyMarkdownLink: () => {
      copy(formatMarkdownLink(page?.title || url, url));
    },
    emailPage: () => {
      const t = page?.title || url;
      const mailto = buildMailtoUrl({
        subject: t,
        body: `${page?.title ? `${page.title}\n` : ""}${url}`,
      });
      globalThis.open?.(mailto, "_blank");
    },
    savePdf,
    pdfSaving,
    devTools: () => {
      if (can.devTools) {
        void viewRef.current?.openDevTools().catch((e) =>
          console.warn("web tile: DevTools", e)
        );
      }
    },
    securityInfo,
    certError,
    certErrorBack: () => {
      const err = certError;
      setCertError(null);
      if (err) {
        void viewRef.current?.respondToCertificateError?.(err.id, false)
          .catch(() => {});
      }
      if (embeddable && view.canGoBack) goBy(-1);
      else navigate(hooksRef.current?.home || START_PAGE);
    },
    certErrorProceed: () => {
      const err = certError;
      setCertError(null);
      if (err) {
        void viewRef.current?.respondToCertificateError?.(err.id, true)
          .catch((e) => console.warn("web tile: cert bypass refused", e));
      }
    },
    crashed,
    crashLoop,
    restarting,
    recoveredNotice,
    cancelAutoRestart,
    dismissRecoveredNotice: () => setRecoveredNotice(null),
    reloadCrashed,
    goHomeAfterCrash: () => {
      crashGuardRef.current.resetForManualReload();
      setCrashed(null);
      setCrashLoop(null);
      setRestarting(null);
      navigate(hooksRef.current?.home || START_PAGE);
    },
    unresponsive,
    waitUnresponsive: () => setUnresponsive(false),
    terminateUnresponsive: () => {
      setUnresponsive(false);
      const v = viewRef.current;
      if (v?.terminate && engine?.capabilities.processLifecycle) {
        manualKillRef.current = true;
        void v.terminate().catch(() => {
          manualKillRef.current = false;
          reloadCrashed();
        });
      } else {
        reloadCrashed();
      }
    },
    processInfo,
    refreshProcessInfo,
    sleeping,
    playingAudio,
    sleepTab,
    wakeTab,
    ...(isLocalHtmlFileUrl(url) && hooks?.openFileInEditor
      ? {
        editLocalFile: () => {
          const p = localHtmlFilePath(url);
          if (p) hooksRef.current?.openFileInEditor?.(p);
        },
      }
      : {}),
    ...(embeddable && can.capture && hooks?.annotateScreenshot
      ? {
        annotateScreenshot: () => hooksRef.current?.annotateScreenshot?.(id),
      }
      : {}),
    designMode,
    toggleDesignMode,
    cancelDesignMode,
    repickDesignMode,
    designModeTargets: hooks?.designModeTargets ?? [],
    designModeMru: hooks?.designModeMru ?? [],
    ...(hooks?.sendDesignModeToTile
      ? { sendDesignModeToTile: hooks.sendDesignModeToTile }
      : {}),
    find: { ...find, open: find.open && can.find },
    findFocus: findFocusTick.current,
    setFind: (patch) => {
      setFindState((f) => ({ ...f, ...patch }));
      if (patch.text !== undefined) {
        if (patch.text) {
          void viewRef.current?.find(patch.text).catch(() => {});
        } else void viewRef.current?.stopFind().catch(() => {});
      }
    },
    findNext,
    openFind: () => runCommand({ kind: "find" }),
    closeFind,
    starOpen,
    setStarOpen,
    pageMenu,
    closePageMenu: () => setPageMenu(null),
    backList,
    forwardList,
    backEntries,
    forwardEntries,
    goBy,
    copy,
    insertText: (text) => void viewRef.current?.insertText(text),
    ...(() => {
      const plat = hooks?.platform ?? "mac";
      const label = hooks?.showEmojiPicker ? emojiPickerLabel(plat) : null;
      if (!label) return {};
      const hint = emojiPickerHint(plat);
      return {
        emojiPicker: {
          label,
          ...(hint ? { hint } : {}),
          open: () => {
            const v = viewRef.current;
            const focusPromise = v && wantsPageRef.current
              ? v.focus(true)
              : Promise.resolve();
            void focusPromise.finally(() => {
              // Give AppKit/WebView2 a tick after the popup menu closes and native child focus
              // settles so the OS character palette anchors at the active input caret.
              setTimeout(() => {
                void hooksRef.current?.showEmojiPicker?.().catch(() => {});
              }, 30);
            });
          },
        },
      };
    })(),
    downloads,
    downloadPause: !!engine?.capabilities.downloadPause,
    downloadAction,
    revealLabel: revealLabel(hooks?.platform ?? "mac"),
    permissionPrompt: prompts[0] ?? null,
    blocking: embeddable ? blocking.state : null,
    toggleSiteBlocking: blocking.toggleSite,
    fillAddress: (address) => {
      const v = viewRef.current;
      if (v?.evaluate && engine?.capabilities.evaluate) {
        void v.evaluate(fillAddressScript(address)).catch(() => {});
      }
    },
    clearSiteData: async () => {
      const curUrl = urlRef.current || target;
      const v = viewRef.current;
      if (v?.evaluate && engine?.capabilities.evaluate) {
        try {
          await v.evaluate(CLEAR_ORIGIN_DATA_SCRIPT);
        } catch { /* best effort */ }
      }
      if (!hooksRef.current?.privateWindow && curUrl) {
        sitePermissionsStore.set(
          forgetPermission(sitePermissionsStore.get(), curUrl),
        );
      }
      zoomReset();
      return true;
    },
    answerPermission,
    reader,
    toggleReader: () => {
      if (readerRef.current.status !== "off") {
        closeReader();
        const v = viewRef.current;
        if (v && native && focused && shown) void v.focus();
        return;
      }
      if (!embeddable || !url) return;
      sourceSeqRef.current++;
      if (sourceRef.current.status !== "off") setSource(SOURCE_OFF);
      const seq = ++readerSeqRef.current;
      const targetUrl = url;
      const fallbackTitle = page.title ?? "";
      setReader({ status: "loading" });
      void readPageHtml(targetUrl).then((html) => {
        if (readerSeqRef.current !== seq) return;
        const article = buildReaderArticle(html, targetUrl, fallbackTitle);
        setReader(
          article ? { status: "ready", article } : {
            status: "empty",
            reason: "Nothing readable was found on this page.",
          },
        );
      }, () => {
        if (readerSeqRef.current !== seq) return;
        setReader({
          status: "empty",
          reason: "Could not read this page for Reader view.",
        });
      });
    },
    source,
    toggleViewSource: () => {
      if (sourceRef.current.status !== "off") {
        closeReader();
        const v = viewRef.current;
        if (v && native && focused && shown) void v.focus();
        return;
      }
      if (!embeddable || !url) return;
      readerSeqRef.current++;
      if (readerRef.current.status !== "off") setReader(READER_OFF);
      const seq = ++sourceSeqRef.current;
      const targetUrl = url;
      setSource({ status: "loading" });
      void readPageHtml(targetUrl).then((html) => {
        if (sourceSeqRef.current !== seq) return;
        setSource(
          html
            ? { status: "ready", html }
            : { status: "error", reason: "No source available for this page." },
        );
      }, () => {
        if (sourceSeqRef.current !== seq) return;
        setSource({
          status: "error",
          reason: "Could not read page source.",
        });
      });
    },
    httpsWarning,
    httpsWarningBack: () => {
      setHttpsWarning(null);
      if (embeddable && view.canGoBack) goBy(-1);
      else navigate(hooksRef.current?.home || START_PAGE);
    },
    httpsWarningContinue: () => {
      if (!httpsWarning) return;
      const key = httpsOnlyHostKey(httpsWarning.httpUrl);
      if (key) allowedHttpHosts.add(key);
      const original = httpsWarning.httpUrl;
      setHttpsWarning(null);
      navigate(original);
    },
    safeBrowsingWarning,
    safeBrowsingBack: () => {
      setSafeBrowsingWarning(null);
      if (embeddable && view.canGoBack) goBy(-1);
      else navigate(hooksRef.current?.home || START_PAGE);
    },
    safeBrowsingProceed: () => {
      if (!safeBrowsingWarning) return;
      const key = safeBrowsingHostKey(safeBrowsingWarning.url);
      if (key) allowedUnsafeHosts.add(key);
      const dest = safeBrowsingWarning.url;
      setSafeBrowsingWarning(null);
      navigate(dest);
    },
    focusPage: () => {
      const v = viewRef.current;
      if (v && wantsPageRef.current) void v.focus();
    },
  };
}

/** A web tile's body: the engine's view, or the card for a page it cannot show. */
export function WebBody(props: { view: WebTileView }) {
  const { view } = props;
  const isDefaultBrowser = useIsDefaultBrowser();
  const [inspectorDock, setInspectorDock] = useState<InspectorDock>("bottom");
  const inset = view.inset;
  useEffect(() => {
    view.relayoutView();
  }, [view.inspectorOpen, inspectorDock, view.relayoutView]);
  return (
    <div
      class={`tile-body web-body${
        view.inspectorOpen
          ? ` is-inspector-open is-inspector-${inspectorDock}`
          : ""
      }`}
      data-testid="web-body"
      data-embeddable={view.embeddable ? "true" : "false"}
      data-load={view.load}
      tabIndex={-1}
    >
      <div class="web-stage">
        {/* The engine's own element: nothing else renders into it. */}
        <div
          class="web-view"
          ref={view.hostRef}
          data-native-web={view.native && view.embeddable && !view.sleeping
            ? "true"
            : undefined}
          style={inset
            ? {
              top: `${inset.top}px`,
              right: `${inset.right}px`,
              bottom: `${inset.bottom}px`,
              left: `${inset.left}px`,
            }
            : undefined}
        />
        {view.startupPreview && (
          <img
            class="web-startup-preview"
            data-testid="web-startup-preview"
            src={view.startupPreview}
            alt=""
            aria-hidden="true"
          />
        )}
        {view.blank && (
          <div
            class="web-blank"
            data-testid="web-blank"
            aria-label="Blank page"
          />
        )}
        {view.startPage && <StartPage view={view} />}
        {view.historyPage && <AppHistoryPage view={view} />}
        {view.appsPage && <PwaAppsPage view={view} />}
        {view.reader.status !== "off" && <ReaderView view={view} />}
        {view.source.status !== "off" && <SourceView view={view} />}
        {view.safeBrowsingWarning && (() => {
          const copy = safeBrowsingCopy(view.safeBrowsingWarning.kind);
          return (
            <div
              class="web-https-warning web-safe-browsing-warning"
              data-testid="safe-browsing-warning"
              role="alertdialog"
              aria-label={copy.title}
            >
              <div class="web-https-warning-card">
                <div class="web-https-warning-head">
                  <WebIcon name="warn" size={18} />
                  <h2>{copy.title}</h2>
                </div>
                <p>
                  <strong>{view.safeBrowsingWarning.host}</strong> —{" "}
                  {copy.detail}
                </p>
                <div class="web-https-warning-actions">
                  <button
                    type="button"
                    class="btn-primary"
                    data-testid="safe-browsing-back"
                    onClick={view.safeBrowsingBack}
                  >
                    Back to safety
                  </button>
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="safe-browsing-proceed"
                    onClick={view.safeBrowsingProceed}
                  >
                    Proceed anyway (unsafe)
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
        {view.httpsWarning && (
          <div
            class="web-https-warning"
            data-testid="web-https-warning"
            role="alertdialog"
            aria-label="HTTPS-Only Mode warning"
          >
            <div class="web-https-warning-card">
              <div class="web-https-warning-head">
                <WebIcon name="warn" size={18} />
                <h2>HTTPS-Only Mode: Secure connection unavailable</h2>
              </div>
              <p>
                <strong>{view.httpsWarning.host}</strong>{" "}
                does not support a secure HTTPS connection. Information you
                enter or view on an unencrypted HTTP page can be seen by others
                on the network.
              </p>
              {view.httpsWarning.error && (
                <p class="web-https-warning-err">{view.httpsWarning.error}</p>
              )}
              <div class="web-https-warning-actions">
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="https-warning-back"
                  onClick={view.httpsWarningBack}
                >
                  Go Back
                </button>
                <button
                  type="button"
                  class="btn-quiet"
                  data-testid="https-warning-continue"
                  onClick={view.httpsWarningContinue}
                >
                  Continue to HTTP Site
                </button>
              </div>
            </div>
          </div>
        )}
        {view.recoveredNotice && (
          <div
            class="web-recovered-banner"
            data-testid="web-recovered-banner"
            role="status"
          >
            <span>{view.recoveredNotice}</span>
            <button
              type="button"
              class="btn-quiet"
              onClick={view.dismissRecoveredNotice}
            >
              Dismiss
            </button>
          </div>
        )}
        {view.certError && <CertErrorCard view={view} />}
        {view.restarting && (
          <div
            class="web-https-warning web-crashed"
            data-testid="web-restarting"
            role="status"
          >
            <div class="web-https-warning-card">
              <div class="web-https-warning-head">
                <WebIcon name="warn" size={18} />
                <h2>Restarting isolated tab process…</h2>
              </div>
              <p>
                This tab's renderer process exited (
                <code>{view.restarting.reason}</code>). Spawning a fresh
                isolated process automatically (attempt{" "}
                {view.restarting.attempt} of{" "}
                {view.restarting.maxAttempts}). Your other tabs were not
                affected.
              </p>
              <div class="web-https-warning-actions">
                <button
                  type="button"
                  class="btn-quiet"
                  data-testid="web-restarting-cancel"
                  onClick={view.cancelAutoRestart}
                >
                  Stop Auto-Restart
                </button>
              </div>
            </div>
          </div>
        )}
        {view.crashed && <CrashRecoveryCard view={view} />}
        {view.sleeping && (
          <SleepingTabCard snapshot={view.sleeping} onWake={view.wakeTab} />
        )}
        {!view.embeddable && !view.blank && !view.startPage &&
          !view.historyPage && !view.pending && !view.sleeping && (
          <div class="web-notice" data-testid="web-notice">
            {view.native
              ? (
                <p>
                  <strong>{hostLabel(view.url)}</strong>{" "}
                  can't be shown in a tile.{view.failed
                    ? ` ${view.failed}`
                    : ""}
                </p>
              )
              : (
                <p>
                  <strong>{hostLabel(view.url)}</strong>{" "}
                  can't be shown in a tile yet: Qutty tiles show local
                  development pages (localhost, *.localhost, *.test) for now.
                </p>
              )}
            {!isDefaultBrowser && (
              <button
                type="button"
                class="btn-primary"
                data-testid="web-notice-open"
                onClick={view.openExternal}
              >
                Open in default browser
              </button>
            )}
          </div>
        )}
      </div>
      {view.inspectorOpen && (
        <CdpInspectorDrawer
          view={view}
          dock={inspectorDock}
          onDockChange={setInspectorDock}
        />
      )}
    </div>
  );
}

/** TLS certificate error interstitial (Denext 4.29.0 `certificate-error`). */
function CertErrorCard(props: { view: WebTileView }) {
  const { view } = props;
  const err = view.certError!;
  const [advanced, setAdvanced] = useState(false);
  const host = err.host || (err.url ? hostLabel(err.url) : "this site");
  const copy = formatCertErrorReason(err.errors);
  const cert = err.certificate;
  return (
    <div
      class="web-https-warning web-cert-warning"
      data-testid="cert-error-warning"
      role="alertdialog"
      aria-label="Certificate error"
    >
      <div class="web-https-warning-card">
        <div class="web-https-warning-head">
          <WebIcon name="warn" size={18} />
          <h2>{copy.headline}</h2>
        </div>
        <p>
          <strong>{host}</strong> — {copy.detail}
        </p>
        <div class="web-cert-error-tags" data-testid="cert-error-tags">
          {copy.tags.map((t) => <code class="web-cert-tag" key={t}>{t}</code>)}
        </div>
        <div class="web-https-warning-actions">
          <button
            type="button"
            class="btn-primary"
            data-testid="cert-error-back"
            onClick={view.certErrorBack}
          >
            Back to safety
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="cert-error-advanced-toggle"
            aria-expanded={advanced}
            onClick={() => setAdvanced((v) => !v)}
          >
            {advanced ? "Hide advanced" : "Advanced"}
          </button>
        </div>
        {advanced && (
          <div class="web-cert-advanced" data-testid="cert-error-advanced">
            {cert && (
              <dl class="web-cert-grid">
                <dt>Subject</dt>
                <dd>{certificateCommonName(cert)}</dd>
                <dt>Issuer</dt>
                <dd>{certificateIssuerName(cert)}</dd>
                <dt>Valid</dt>
                <dd>
                  {formatCertDate(cert.validFromMs)} →{" "}
                  {formatCertDate(cert.validToMs)}
                </dd>
                <dt>SHA-256</dt>
                <dd class="web-cert-fp">{cert.sha256Fingerprint}</dd>
              </dl>
            )}
            <button
              type="button"
              class="btn-quiet is-danger"
              data-testid="cert-error-proceed"
              onClick={view.certErrorProceed}
            >
              Proceed to {host} (unsafe)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Crisp Memory Saver placeholder shown while a web tab's renderer view is disposed. */
function SleepingTabCard(props: {
  snapshot: SleepingTabSnapshot;
  onWake(): void;
}) {
  const { snapshot, onWake } = props;
  const isDeferred = snapshot.reason === "restored" ||
    snapshot.reason === "background";
  // Deferred tabs (startup-restored or opened in background) stay quietly unloaded until first
  // activated — never show a modal card or "Load Tab" button.
  if (isDeferred) {
    return (
      <div
        class="web-sleeping is-deferred"
        data-testid="web-sleeping"
        data-reason={snapshot.reason}
        onClick={onWake}
      />
    );
  }
  const freed = formatRssMb(snapshot.savedRssBytes);
  const headline = "Tab sleeping to save RAM - Click to wake";
  return (
    <div
      class="web-sleeping"
      data-testid="web-sleeping"
      data-reason={snapshot.reason ?? "idle"}
      role="button"
      tabIndex={0}
      aria-label={headline}
      onClick={onWake}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onWake();
        }
      }}
    >
      <div class="web-sleeping-card">
        <div class="web-sleeping-icon" aria-hidden="true">
          💤
        </div>
        <h2 class="web-sleeping-title">
          {headline}
        </h2>
        <p class="web-sleeping-meta">
          <strong>{snapshot.title}</strong>
          {snapshot.url && (
            <span class="web-sleeping-host">· {hostLabel(snapshot.url)}</span>
          )}
        </p>
        {freed && (
          <div class="web-sleeping-ram" data-testid="web-sleeping-ram">
            ~{freed} renderer memory freed
          </div>
        )}
        <div class="web-sleeping-actions">
          <button
            type="button"
            class="btn-primary"
            data-testid="web-sleeping-wake"
            onClick={(e) => {
              e.stopPropagation();
              onWake();
            }}
          >
            Wake Tab
          </button>
        </div>
      </div>
    </div>
  );
}

/** Chrome-style crash recovery card for a single isolated web tile process. */
function CrashRecoveryCard(props: { view: WebTileView }) {
  const { view } = props;
  const crash = view.crashed!;
  const loop = view.crashLoop;
  const headline = loop
    ? "Crash Loop Detected — Auto-Restart Paused"
    : "Aw, Snap! This page ran into a problem";
  const detail = loop
    ? `This tab's isolated process crashed ${loop.recentCrashes} times within ${
      Math.round(loop.windowMs / 1000)
    }s. Automatic restart has been paused so it cannot spin your CPU. Your other tiles were not affected.`
    : crash.reason === "memory"
    ? "This page ran out of memory and its isolated process was closed. Your other tiles were not affected."
    : crash.reason === "killed"
    ? "This page's isolated renderer process was ended. Your other tiles were not affected."
    : "Something went wrong while displaying this page. Because each web tile runs in its own isolated process, your other tiles were not affected.";
  return (
    <div
      class="web-https-warning web-crashed"
      data-testid="web-crashed"
      data-reason={crash.reason}
      data-crash-loop={loop ? "true" : "false"}
      role="alertdialog"
      aria-label={loop ? "Crash loop detected" : "Page crashed"}
    >
      <div class="web-https-warning-card">
        <div class="web-https-warning-head">
          <WebIcon name="warn" size={18} />
          <h2>{headline}</h2>
        </div>
        <p>{detail}</p>
        <p class="web-https-warning-err">
          Reason: <code>{crash.reason}</code>
          {crash.exitCode !== undefined ? ` (exit code ${crash.exitCode})` : ""}
        </p>
        {loop && loop.history.length > 0 && (
          <div class="web-crash-history" data-testid="web-crash-history">
            {loop.history.slice(-4).map((h, i) => (
              <div key={`${h.at}-${i}`} class="web-crash-history-row">
                <code>{new Date(h.at).toLocaleTimeString()}</code>
                <span>{h.reason}</span>
                <span>
                  {h.autoRestarted ? "auto-restarted" : "halted"}
                </span>
              </div>
            ))}
          </div>
        )}
        <div class="web-https-warning-actions">
          <button
            type="button"
            class="btn-primary"
            data-testid="web-crashed-reload"
            onClick={view.reloadCrashed}
          >
            {loop ? "Reload Anyway" : "Reload Page"}
          </button>
          {loop && (
            <button
              type="button"
              class="btn-quiet"
              data-testid="web-crashed-clear-reload"
              onClick={() =>
                void view.clearSiteData().finally(() => view.reloadCrashed())}
            >
              Clear Site Data &amp; Reload
            </button>
          )}
          <button
            type="button"
            class="btn-quiet"
            data-testid="web-crashed-home"
            onClick={view.goHomeAfterCrash}
          >
            Go Home
          </button>
        </div>
      </div>
    </div>
  );
}

/** Whether a web tile is eligible to be put to sleep (never while actively focused). */
export function canSleepWebTab(opts: {
  isWeb: boolean;
  local: boolean;
  url: string;
  focused: boolean;
  alreadySleeping: boolean;
}): boolean {
  return opts.isWeb && !opts.local && Boolean(opts.url) && !opts.focused &&
    !opts.alreadySleeping;
}

/** Whether a native web view should own keyboard focus (never when covered or showing Safe Browsing). */
export function computeWebWantsPage(opts: {
  native: boolean;
  focused: boolean;
  shown: boolean;
  readerOpen: boolean;
  httpsWarning: boolean;
  safeBrowsingWarning: boolean;
  certError: boolean;
  crashed: boolean;
  restarting: boolean;
  sleeping: boolean;
  covered: boolean;
  cycling: boolean;
}): boolean {
  return opts.native && opts.focused && opts.shown && !opts.readerOpen &&
    !opts.httpsWarning && !opts.safeBrowsingWarning && !opts.certError &&
    !opts.crashed && !opts.restarting && !opts.sleeping && !opts.covered &&
    !opts.cycling;
}
