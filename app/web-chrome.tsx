// The browser around a web tile's page (app/web-tile.tsx has the page itself):
//
// - The toolbar in the tile's header (`WebToolbar`): Back and Forward (a right click, or a press
//   held until the button fills, lists the pages each goes to), Reload / Stop, Home, the address
//   pill, Open in the default browser, and Downloads (once there are any, in any tile: the
//   Download Manager, app/downloads-dialog.tsx). The pill shows a lock (https) or "Not secure" (http),
//   the page's host emphasized while the field is not being edited, a zoom pill when the page is
//   not at 100% (a click puts it back), and the star (☆ / ★): a click bookmarks the page on the
//   bar and opens its popover (name, folder, Remove). While the field is edited it suggests
//   bookmarks and visited pages (↑/↓ pick, Enter goes, Escape closes the list).
// - Under the header (`WebChrome`): the thin loading bar, the bookmarks bar
//   (app/bookmarks-bar.tsx), the find bar (⌘F, with the native engine: Enter / ⌘G next,
//   Shift+Enter / ⌘⇧G previous, Escape closes), and the page's own right-click menu (the native
//   engine hands it to the tile).
// - Also under the header, where the engine hands them over: the permission bar (a site asks for
//   the camera, the microphone, the location …: Allow / Deny, and Remember, which keeps the answer
//   for that site: Settings → Links → Site permissions lists them) and the download bar (one row
//   per download: its name, a progress bar, Pause / Resume where the runtime can, Cancel, Show in
//   Finder once saved, and a dismiss once it is over; "Show all" on the first opens the Download
//   Manager).
//
// The bars are part of the tile's chrome, above the body, never over it: a native web view draws
// above all HTML, so anything laid over the body would be hidden under the page. Each bar takes
// its height from the body, whose view follows its element (lib/web/native-engine.ts), so the
// page shrinks to make room instead.
//
// Everything that can show over the page (the menus, the suggestions, the popover) registers as
// an HTML overlay, so a native view shows its snapshot meanwhile. No timers: the loading bar and
// the held press are CSS animations.

import { useEffect, useLayoutEffect, useRef, useState } from "denext";
import { readClipboardText } from "../lib/clipboard.ts";
import { addBookmark, bookmarksFor } from "../lib/web/bookmarks.ts";
import { isLocalHtmlFileUrl } from "../lib/web/file-url.ts";
import { securityBadgeOf } from "../lib/web/security.ts";
import {
  APP_SCHEME,
  APPS_PAGE,
  HISTORY_PAGE,
  hostLabel,
  isAppPage,
  parseWebUrl,
} from "../lib/web/url.ts";
import { isInstallablePwaManifest } from "../lib/web/pwa.ts";
import {
  addressSuggestions,
  inlineCompletion,
  type Suggestion,
} from "../lib/web/visits.ts";
import { zoomLabel } from "../lib/web/zoom.ts";
import {
  downloadButtons,
  downloadFraction,
  downloadStatus,
  type WebDownload,
} from "../lib/web/downloads.ts";
import { permissionsLabel } from "../lib/web/site-permissions.ts";
import { formatExtensionPermissions } from "../lib/web/extensions.ts";
import { formatNowPlaying, hasActiveMedia } from "../lib/web/media.ts";
import { BookmarkPopover } from "./bookmark-popover.tsx";
import { DesignModePopover } from "./design-mode-popover.tsx";
import { SiteSettingsPopover } from "./site-settings-popover.tsx";
import { useHtmlOverlay } from "./use-html-overlay.ts";
import { type Anchor, type MenuEntry, PopupMenu } from "./web-menu.tsx";
import { WebIcon, type WebIconName } from "./web-icons.tsx";
import { useIsDefaultBrowser } from "./use-default-browser.ts";
import { addressSummary, type SavedAddress } from "../lib/web/addresses.ts";
import {
  bookmarksStore,
  openWebDialog,
  useAddresses,
  useSynced,
  visitsStore,
} from "./web-stores.ts";
import { focusBodyOf, type WebTileView } from "./web-tile.tsx";
import { useDownloadEntries } from "./use-downloads.ts";

const rectOf = (el: Element): Anchor => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
};

/** A page's label in a menu: its title when History knows it, else its host and path. */
function pageLabel(url: string): string {
  const v = visitsStore.get().visits.find((x) => x.url === url);
  if (v?.title) return v.title;
  const u = parseWebUrl(url);
  return u ? `${u.host}${u.pathname === "/" ? "" : u.pathname}` : url;
}

/** A toolbar button: an icon, its label as the tooltip. */
function ToolButton(props: {
  testid: string;
  label: string;
  icon: WebIconName;
  run(): void;
  disabled?: boolean;
  /** The list a right click (or a held press) shows. */
  menu?(anchor: Anchor): void;
}) {
  const [holding, setHolding] = useState(false);
  const heldRef = useRef(false);
  return (
    <button
      type="button"
      class={`web-btn${holding ? " is-holding" : ""}`}
      data-testid={props.testid}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onPointerDown={(e) => {
        if (props.menu && e.button === 0) {
          heldRef.current = false;
          setHolding(true);
        }
      }}
      onPointerUp={() => setHolding(false)}
      onPointerLeave={() => setHolding(false)}
      onAnimationEnd={(e) => {
        // The held press filled the button: its list opens (the click that follows does not go).
        if (!holding || !props.menu) return;
        setHolding(false);
        heldRef.current = true;
        props.menu(rectOf(e.currentTarget as HTMLElement));
      }}
      onContextMenu={(e) => {
        if (!props.menu) return;
        e.preventDefault();
        props.menu(rectOf(e.currentTarget as HTMLElement));
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (heldRef.current) {
          heldRef.current = false;
          return;
        }
        props.run();
      }}
    >
      <WebIcon name={props.icon} />
    </button>
  );
}

/**
 * The toolbar's browser menu (⋯): New Private Window, History, Clear Browsing Data, the bookmark
 * manager and the Download Manager.
 */
function browserMenuEntries(
  view: WebTileView,
  addresses: readonly SavedAddress[],
): MenuEntry[] {
  const item = (
    id: string,
    label: string,
    icon: WebIconName,
    run: () => void,
  ): MenuEntry => ({
    kind: "item",
    id,
    label,
    icon: <WebIcon name={icon} size={12} />,
    run,
  });
  const canFillAddress = Boolean(view.url && view.embeddable) &&
    addresses.length > 0;
  return [
    ...(view.newPrivateWindow
      ? [
        item("private", "New Private Window", "lock", view.newPrivateWindow),
        { kind: "sep" as const },
      ]
      : []),
    item(
      "history",
      "History & Recently Closed…",
      "clock",
      () => openWebDialog({ kind: "history" }),
    ),
    item(
      "full-history",
      "Full History (app://history)",
      "clock",
      () => view.openUrl(HISTORY_PAGE, "tile"),
    ),
    item(
      "clear",
      "Clear Browsing Data…",
      "close",
      () => openWebDialog({ kind: "history", clear: true }),
    ),
    { kind: "sep" },
    item(
      "bookmarks",
      "Bookmarks…",
      "star",
      () => openWebDialog({ kind: "bookmarks" }),
    ),
    item(
      "downloads",
      "Downloads…",
      "download",
      () => openWebDialog({ kind: "downloads" }),
    ),
    item(
      "extensions",
      "Extensions…",
      "extension",
      () => openWebDialog({ kind: "extensions" }),
    ),
    item(
      "installed-apps",
      "Installed Apps (app://apps)",
      "apps",
      () => view.openUrl(APPS_PAGE, "tile"),
    ),
    ...(view.url && view.embeddable
      ? [
        { kind: "sep" as const },
        ...(view.installedPwa
          ? [
            item(
              "pwa-open",
              `Open in ${view.installedPwa.name}`,
              "external",
              () => view.launchPwa(view.installedPwa!.id),
            ),
          ]
          : [
            item(
              "pwa-install",
              isInstallablePwaManifest(view.pwaCandidate)
                ? `Install ${view.pwaCandidate!.name}…`
                : "Install Page as App…",
              "installApp",
              view.installCurrentPageAsApp,
            ),
          ]),
        ...(view.can.mediaControls && hasActiveMedia(view.mediaState)
          ? [
            item(
              "media-mute",
              view.mediaState?.muted ? "Unmute Tab" : "Mute Tab",
              view.mediaState?.muted ? "volume" : "mute",
              view.toggleMute,
            ),
          ]
          : []),
        ...(view.can.pictureInPicture && hasActiveMedia(view.mediaState)
          ? [
            item(
              "media-pip",
              view.mediaState?.pip
                ? "Exit Picture-in-Picture"
                : "Picture-in-Picture",
              "pip",
              view.togglePip,
            ),
          ]
          : []),
        view.sleeping
          ? item("wake-tab", "Wake Tab", "reload", view.wakeTab)
          : item("sleep-tab", "Sleep Tab (Save RAM)", "clock", view.sleepTab),
        ...(view.editLocalFile
          ? [
            item(
              "edit-local-file",
              "Edit in Qutty Editor",
              "page",
              view.editLocalFile,
            ),
          ]
          : []),
        item(
          "view-source",
          view.source.status !== "off"
            ? "Close Page Source"
            : "View Page Source",
          "reader",
          view.toggleViewSource,
        ),
        ...(view.annotateScreenshot
          ? [
            item(
              "annotate-screenshot",
              "Annotate Screenshot…",
              "camera",
              view.annotateScreenshot,
            ),
          ]
          : []),
        ...(view.can.evaluate
          ? [
            item(
              "design-mode",
              view.designMode.kind !== "off"
                ? "Exit Design Mode"
                : "Design Mode (Pick Element)",
              "design",
              view.toggleDesignMode,
            ),
          ]
          : []),
        ...(view.can.printToPdf
          ? [
            item(
              "save-pdf",
              view.pdfSaving ? "Saving PDF…" : "Save Page as PDF…",
              "download",
              view.savePdf,
            ),
          ]
          : []),
        ...(view.can.print
          ? [item("print", "Print…", "page", view.print)]
          : []),
        {
          kind: "submenu" as const,
          id: "share-page",
          label: "Share",
          entries: () => [
            ...(view.shareNative
              ? [{
                kind: "item" as const,
                id: "share-native",
                label: "System Share Sheet…",
                run: view.shareNative,
              }]
              : []),
            {
              kind: "item" as const,
              id: "share-copy-link",
              label: "Copy Link",
              run: () => view.copy(view.url),
            },
            {
              kind: "item" as const,
              id: "share-copy-md",
              label: "Copy Markdown Link",
              run: view.copyMarkdownLink,
            },
            {
              kind: "item" as const,
              id: "share-email",
              label: "Email Link…",
              run: view.emailPage,
            },
          ],
        },
        item(
          "cdp-inspector-drawer",
          view.inspectorOpen ? "Close CDP Inspector" : "CDP Inspector Drawer",
          "devtools",
          view.toggleInspector,
        ),
        ...(view.can.cdp
          ? [
            item(
              "cdp-devtools",
              view.cdpLoading
                ? "Starting Chrome DevTools (CDP)…"
                : "Chrome DevTools (CDP)",
              "devtools",
              view.openCdpDevTools,
            ),
          ]
          : []),
        ...(view.can.devTools
          ? [item("inspect", "Inspect Element", "search", view.devTools)]
          : []),
      ]
      : []),
    ...(canFillAddress
      ? [
        { kind: "sep" as const },
        {
          kind: "submenu" as const,
          id: "fill-address",
          label: "Fill Address",
          entries: () =>
            addresses.map((a) => ({
              kind: "item" as const,
              id: `fill-address-${a.id}`,
              label: addressSummary(a),
              run: () => view.fillAddress(a),
            })),
        },
      ]
      : []),
    ...(view.blocking
      ? [
        { kind: "sep" as const },
        item(
          "blocking-site",
          view.blocking.allowed
            ? "Block Ads on This Site"
            : "Allow Ads on This Site",
          "shield",
          view.toggleSiteBlocking,
        ),
      ]
      : []),
  ];
}

/**
 * The address bar's shield while content blocking is on for the page: how many loads were
 * blocked (where the runtime reports it), or just that blocking is on; dimmed on an allowed site.
 * A click lets the site through, or blocks it again.
 */
function BlockingShield(props: { view: WebTileView }) {
  const { view } = props;
  const b = view.blocking;
  if (!b) return null;
  const what = b.mode === "ads" ? "Ads and trackers" : "Trackers";
  const title = b.allowed
    ? `${what} are allowed on this site. Click to block them again.`
    : `${what} are blocked${
      b.count === null ? "" : ` (${b.count} on this page)`
    }. Click to allow ads on this site.`;
  return (
    <button
      type="button"
      class={`web-shield${b.allowed ? " is-allowed" : ""}`}
      data-testid="web-shield"
      data-allowed={b.allowed ? "true" : "false"}
      aria-label={title}
      aria-pressed={!b.allowed}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        view.toggleSiteBlocking();
      }}
    >
      <WebIcon name="shield" size={12} filled={!b.allowed} />
      {b.count !== null && b.count > 0 && (
        <span class="web-shield-count" data-testid="web-shield-count">
          {b.count > 999 ? "999+" : b.count}
        </span>
      )}
    </button>
  );
}

/** The browser navigation toolbar (Back / Forward / Reload / Home / URL pill / actions). */
function WebToolbar(props: { view: WebTileView }) {
  const { view } = props;
  const isDefaultBrowser = useIsDefaultBrowser();
  const loading = view.load === "loading";
  const [navMenu, setNavMenu] = useState<
    { dir: -1 | 1; anchor: Anchor } | null
  >(null);
  const [toolsMenu, setToolsMenu] = useState<Anchor | null>(null);
  const addresses = useAddresses();
  const navEntries = navMenu?.dir === -1
    ? view.backEntries
    : view.forwardEntries;
  return (
    <span
      class="web-toolbar"
      data-testid="web-toolbar"
      data-part="web-toolbar"
    >
      <ToolButton
        testid="web-back"
        label="Back"
        icon="back"
        run={view.back}
        disabled={!view.canGoBack}
        menu={(anchor) => setNavMenu({ dir: -1, anchor })}
      />
      <ToolButton
        testid="web-forward"
        label="Forward"
        icon="forward"
        run={view.forward}
        disabled={!view.canGoForward}
        menu={(anchor) => setNavMenu({ dir: 1, anchor })}
      />
      {loading && view.embeddable
        ? (
          <ToolButton
            testid="web-stop"
            label="Stop"
            icon="stop"
            run={view.stop}
          />
        )
        : (
          <ToolButton
            testid="web-reload"
            label="Reload"
            icon="reload"
            run={view.reload}
            disabled={!view.embeddable}
          />
        )}
      <ToolButton
        testid="web-home"
        label="Home"
        icon="home"
        run={view.home}
        disabled={!view.hasHome}
      />
      <AddressField view={view} />
      {view.can.mediaControls && hasActiveMedia(view.mediaState) && (
        <ToolButton
          testid="web-mute"
          label={view.mediaState?.muted ? "Unmute tab" : "Mute tab"}
          icon={view.mediaState?.muted ? "mute" : "volume"}
          run={view.toggleMute}
        />
      )}
      {view.can.pictureInPicture &&
        (view.mediaState?.playing || view.mediaState?.pip) && (
        <ToolButton
          testid="web-pip"
          label={view.mediaState?.pip
            ? "Exit Picture-in-Picture"
            : "Picture-in-Picture"}
          icon="pip"
          run={view.togglePip}
        />
      )}
      {view.can.extensions && (
        <ToolButton
          testid="web-extensions-button"
          label="Extensions"
          icon="extension"
          run={() => openWebDialog({ kind: "extensions" })}
        />
      )}
      {view.can.evaluate && view.embeddable && (
        <button
          type="button"
          class={`web-btn${view.designMode.kind !== "off" ? " is-active" : ""}`}
          data-testid="web-design-mode-btn"
          aria-label={view.designMode.kind !== "off"
            ? "Exit Design Mode"
            : "Design Mode — Pick Element"}
          aria-pressed={view.designMode.kind !== "off"}
          title={view.designMode.kind !== "off"
            ? "Exit Design Mode (⌘⇧E)"
            : "Design Mode — Pick an element to send to Coding Agent (⌘⇧E)"}
          onClick={(e) => {
            e.stopPropagation();
            view.toggleDesignMode();
          }}
        >
          <WebIcon name="design" />
        </button>
      )}
      <button
        type="button"
        class={`web-btn${view.inspectorOpen ? " is-active" : ""}`}
        data-testid="web-inspector-btn"
        aria-label={view.inspectorOpen
          ? "Close CDP Inspector"
          : "Open CDP Inspector"}
        aria-pressed={view.inspectorOpen}
        title={view.inspectorOpen
          ? "Close CDP Inspector (⌘⌥I)"
          : "Open CDP Inspector (⌘⌥I)"}
        onClick={(e) => {
          e.stopPropagation();
          view.toggleInspector();
        }}
      >
        <WebIcon name="devtools" />
      </button>
      {!isDefaultBrowser && (
        <ToolButton
          testid="web-external"
          label="Open in default browser"
          icon="external"
          run={view.openExternal}
        />
      )}
      {view.annotateScreenshot && (
        <ToolButton
          testid="web-screenshot"
          label="Annotate Screenshot"
          icon="camera"
          run={view.annotateScreenshot}
        />
      )}
      <DownloadsButton />
      <button
        type="button"
        class="web-btn"
        data-testid="web-tools"
        aria-label="Browser menu"
        aria-haspopup="menu"
        title="Browser menu"
        onClick={(e) => {
          e.stopPropagation();
          setToolsMenu(rectOf(e.currentTarget as HTMLElement));
        }}
      >
        <WebIcon name="more" />
      </button>
      {toolsMenu && (
        <PopupMenu
          at={toolsMenu}
          label="Browser menu"
          testid="web-tools-menu"
          entries={browserMenuEntries(view, addresses.items)}
          onClose={() => setToolsMenu(null)}
        />
      )}
      {navMenu && (
        <PopupMenu
          at={navMenu.anchor}
          label={navMenu.dir === -1 ? "Back" : "Forward"}
          testid="web-nav-menu"
          entries={[
            ...navEntries.slice(0, 15).map((entry, i): MenuEntry => ({
              kind: "item",
              id: `${i}`,
              label: entry.title || pageLabel(entry.url),
              title: entry.url,
              icon: <WebIcon name="page" size={12} />,
              run: () => view.goBy(navMenu.dir * (i + 1)),
            })),
            { kind: "sep" },
            {
              kind: "item",
              id: "history",
              label: "Show full history (app://history)",
              icon: <WebIcon name="clock" size={12} />,
              run: () => view.openUrl(HISTORY_PAGE, "tile"),
            },
            {
              kind: "item",
              id: "recently-closed",
              label: "Recently closed tabs…",
              icon: <WebIcon name="page" size={12} />,
              run: () => openWebDialog({ kind: "history" }),
            },
          ]}
          onClose={() => setNavMenu(null)}
        />
      )}
    </span>
  );
}

/** The address pill: security, the field (host emphasized), suggestions, zoom, the star. */
function AddressField(props: { view: WebTileView }) {
  const { view } = props;
  const bookmarks = useSynced(bookmarksStore);
  const visits = useSynced(visitsStore);
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [pick, setPick] = useState(-1);
  // Inline URL completion is only offered on forward typing at the end (never after Backspace/Delete).
  const [allowComplete, setAllowComplete] = useState(false);
  // Escape closed the list: it stays closed until the text changes.
  const [listClosed, setListClosed] = useState(false);
  // A click that focuses the field selects its text (the mouseup would undo the selection).
  const selectedOnFocus = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const starRef = useRef<HTMLButtonElement | null>(null);
  const secRef = useRef<HTMLButtonElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const [starId, setStarId] = useState<string | null>(null);
  const [siteOpen, setSiteOpen] = useState(false);

  const url = view.url;
  const parsed = parseWebUrl(url);
  const isLocalFile = isLocalHtmlFileUrl(url);
  const badge = securityBadgeOf(url, view.securityInfo);
  const marked = bookmarksFor(bookmarks, url);
  const suggestions: Suggestion[] = editing && draft !== null && !listClosed
    ? addressSuggestions(draft, bookmarks, visits, view.search, 8)
    : [];
  const completion = editing && allowComplete && pick < 0 && draft !== null
    ? inlineCompletion(draft, suggestions)
    : null;
  const shownValue = completion
    ? `${completion.prefix}${completion.suffix}`
    : (draft ?? url);

  // Sync the DOM input value and select the inline completion suffix (the virtual DOM skips
  // writing `.value` when consecutive matching keystrokes produce the exact same completed URL).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || !completion || document.activeElement !== el) return;
    const full = `${completion.prefix}${completion.suffix}`;
    if (el.value !== full) el.value = full;
    el.setSelectionRange(completion.prefix.length, full.length);
  }, [completion?.prefix, completion?.suffix]);

  // Navigating away from an http(s) or local HTML file page closes site settings.
  useEffect(() => {
    if (!parsed && !isLocalFile && siteOpen) setSiteOpen(false);
  }, [parsed === null && !isLocalFile, siteOpen]);

  // ⌘D or the star: the page is bookmarked (on the bar) and its popover opens.
  useEffect(() => {
    if (!view.starOpen) {
      setStarId(null);
      return;
    }
    const was = bookmarksFor(bookmarksStore.get(), url)[0];
    if (was) return setStarId(was.id);
    const made = addBookmark(bookmarksStore.get(), {
      title: view.title || hostLabel(url),
      url,
    });
    if (!made.id) return view.setStarOpen(false);
    bookmarksStore.set(made.bookmarks);
    setStarId(made.id);
  }, [view.starOpen]);

  const go = (text: string, field: HTMLInputElement) => {
    // Going somewhere gives the keyboard back to the tile, as a browser does.
    if (view.navigate(text)) {
      setDraft(null);
      setPick(-1);
      setAllowComplete(false);
      focusBodyOf(field);
    }
  };

  const isApp = isAppPage(url);
  const showHost = !editing && (parsed || isApp) && draft === null;
  const host = parsed?.host ?? (isApp ? url.slice(APP_SCHEME.length) : "");
  const hostAt = showHost && host ? url.indexOf(host) : -1;

  return (
    <span
      class={`web-omnibox${editing ? " is-editing" : ""}`}
      data-testid="web-omnibox"
      ref={pillRef}
    >
      {badge && (
        <button
          type="button"
          ref={secRef}
          class={`web-security${
            badge.kind === "insecure"
              ? " is-insecure"
              : badge.kind === "mixed"
              ? " is-mixed"
              : badge.kind === "local-file"
              ? " is-file"
              : badge.kind === "app"
              ? " is-app"
              : ""
          }${siteOpen ? " is-open" : ""}`}
          data-testid="web-security"
          data-secure={badge.kind === "secure" || badge.kind === "app"
            ? "true"
            : "false"}
          data-security-state={badge.kind}
          aria-label={badge.kind === "app"
            ? "Qutty internal page"
            : "Site settings"}
          aria-haspopup={badge.kind === "app" ? undefined : "dialog"}
          aria-expanded={badge.kind === "app" ? undefined : siteOpen}
          title={badge.kind === "app"
            ? `${badge.title} — ${badge.detail}`
            : `${badge.title} — ${badge.detail} Click for site & certificate info`}
          onClick={(e) => {
            e.stopPropagation();
            if (badge.kind === "app") return;
            if (!siteOpen) view.refreshProcessInfo();
            setSiteOpen((open) => !open);
          }}
        >
          <WebIcon name={badge.icon} size={11} />
          {badge.shortLabel && (
            <span class="web-security-label">{badge.shortLabel}</span>
          )}
        </button>
      )}
      <span class="web-address-wrap">
        <input
          ref={inputRef}
          type="text"
          class={`web-address${hostAt >= 0 ? " is-pretty" : ""}`}
          data-testid="web-address"
          data-part="web-address"
          aria-label="Address"
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls="web-suggest"
          aria-autocomplete="both"
          spellcheck={false}
          autocomplete="off"
          value={shownValue}
          onFocus={(e) => {
            (e.target as HTMLInputElement).select();
            selectedOnFocus.current = true;
            setEditing(true);
          }}
          onMouseUp={(e) => {
            if (selectedOnFocus.current) e.preventDefault();
            selectedOnFocus.current = false;
          }}
          onInput={(e) => {
            const el = e.target as HTMLInputElement;
            const ev = e as unknown as InputEvent;
            const next = el.value;
            const deleting = typeof ev.inputType === "string" &&
              ev.inputType.startsWith("delete");
            const atEnd = el.selectionStart === next.length &&
              el.selectionEnd === next.length;
            setDraft(next);
            setPick(-1);
            setListClosed(false);
            setAllowComplete(!deleting && !ev.isComposing && atEnd);
          }}
          onBlur={() => {
            setDraft(null);
            setEditing(false);
            setPick(-1);
            setAllowComplete(false);
            setListClosed(false);
            selectedOnFocus.current = false;
          }}
          onKeyDown={(e) => {
            const field = e.target as HTMLInputElement;
            if (e.key === "ArrowDown" && suggestions.length) {
              e.preventDefault();
              setAllowComplete(false);
              setPick((p) => (p + 1) % suggestions.length);
            } else if (e.key === "ArrowUp" && suggestions.length) {
              e.preventDefault();
              setAllowComplete(false);
              setPick((p) => (p <= 0 ? suggestions.length - 1 : p - 1));
            } else if (
              (e.key === "ArrowRight" || e.key === "End") && completion
            ) {
              // Accepting the inline completion moves the caret to the end without navigating.
              setDraft(`${completion.prefix}${completion.suffix}`);
              setAllowComplete(false);
            } else if (e.key === "Enter") {
              e.preventDefault();
              const target = pick >= 0
                ? suggestions[pick]?.url
                : completion?.url ?? draft ?? url;
              go(target ?? url, field);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (suggestions.length || completion) {
                setListClosed(true);
                setAllowComplete(false);
                setPick(-1);
                return;
              }
              // As in a browser: Escape stops a load; it also gives the keyboard back.
              if (view.load === "loading") view.stop();
              setDraft(null);
              focusBodyOf(field);
            }
          }}
        />
        {hostAt >= 0 && (
          <span class="web-address-pretty" aria-hidden="true">
            <span class="web-address-dim">{url.slice(0, hostAt)}</span>
            <span class="web-address-host">{host}</span>
            <span class="web-address-dim">
              {url.slice(hostAt + host.length)}
            </span>
          </span>
        )}
      </span>
      <BlockingShield view={view} />
      {view.zoom !== 1 && (
        <button
          type="button"
          class="web-zoom"
          data-testid="web-zoom"
          title="Zoom: click for actual size"
          onClick={(e) => {
            e.stopPropagation();
            view.zoomReset();
          }}
        >
          {zoomLabel(view.zoom)}
        </button>
      )}
      {parsed && view.embeddable && (
        <button
          type="button"
          class={`web-reader-btn${
            view.reader.status !== "off" ? " is-on" : ""
          }`}
          data-testid="web-reader-btn"
          aria-label={view.reader.status !== "off"
            ? "Exit Reader view"
            : "Show Reader view"}
          aria-pressed={view.reader.status !== "off"}
          title={view.reader.status !== "off"
            ? "Exit Reader view"
            : "Show Reader view"}
          onClick={(e) => {
            e.stopPropagation();
            view.toggleReader();
          }}
        >
          <WebIcon name="reader" size={13} />
        </button>
      )}
      {parsed && view.embeddable && view.installedPwa && (
        <button
          type="button"
          class="web-pwa-btn is-installed"
          data-testid="web-pwa-open"
          aria-label={`Open in ${view.installedPwa.name}`}
          title={`Open in ${view.installedPwa.name}`}
          onClick={(e) => {
            e.stopPropagation();
            view.launchPwa(view.installedPwa!.id);
          }}
        >
          <WebIcon name="external" size={13} />
        </button>
      )}
      {parsed && view.embeddable && !view.installedPwa &&
        isInstallablePwaManifest(view.pwaCandidate) && (
        <button
          type="button"
          class="web-pwa-btn"
          data-testid="web-pwa-install"
          aria-label={`Install ${view.pwaCandidate!.name}`}
          title={`Install ${view.pwaCandidate!.name}…`}
          onClick={(e) => {
            e.stopPropagation();
            view.installCurrentPageAsApp();
          }}
        >
          <WebIcon name="installApp" size={13} />
        </button>
      )}
      {parsed && (
        <button
          type="button"
          ref={starRef}
          class={`web-star${marked.length ? " is-on" : ""}`}
          data-testid="web-star"
          aria-label={marked.length ? "Edit bookmark" : "Bookmark this page"}
          aria-pressed={marked.length > 0}
          title={marked.length ? "Edit bookmark" : "Bookmark this page"}
          onClick={(e) => {
            e.stopPropagation();
            view.setStarOpen(!view.starOpen);
          }}
        >
          <WebIcon name="star" size={13} filled={marked.length > 0} />
        </button>
      )}
      {suggestions.length > 0 && pillRef.current && (
        <Suggestions
          anchor={rectOf(pillRef.current)}
          items={suggestions}
          pick={pick}
          onGo={(s) => {
            const field = pillRef.current?.querySelector("input");
            if (field) go(s.url, field);
          }}
        />
      )}
      {siteOpen && badge && secRef.current && (
        <SiteSettingsPopover
          view={view}
          anchor={rectOf(secRef.current)}
          toggleRef={secRef}
          onClose={() => {
            setSiteOpen(false);
            view.focusPage();
          }}
        />
      )}
      {view.starOpen && starId && starRef.current && (
        <BookmarkPopover
          target={{ mode: "star", id: starId }}
          anchor={rectOf(starRef.current)}
          onClose={() => {
            view.setStarOpen(false);
            view.focusPage();
          }}
        />
      )}
    </span>
  );
}

/** The address field's suggestions, under the pill. */
function Suggestions(props: {
  anchor: Anchor;
  items: Suggestion[];
  pick: number;
  onGo(s: Suggestion): void;
}) {
  useHtmlOverlay();
  const a = props.anchor;
  return (
    <div
      class="web-suggest"
      id="web-suggest"
      role="listbox"
      aria-label="Suggestions"
      data-testid="web-suggest"
      style={{
        left: `${a.left}px`,
        top: `${a.bottom + 3}px`,
        width: `${Math.max(280, a.right - a.left)}px`,
      }}
    >
      {props.items.map((s, i) => (
        <div
          key={s.url}
          role="option"
          aria-selected={i === props.pick}
          class={`web-suggest-row${i === props.pick ? " is-active" : ""}`}
          data-testid="web-suggest-row"
          data-kind={s.kind}
          data-url={s.url}
          // Kept in the field: the press must not blur it before the click.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onGo(s)}
        >
          <WebIcon
            name={s.kind === "bookmark"
              ? "star"
              : s.kind === "search"
              ? "search"
              : "clock"}
            size={12}
          />
          <span class="web-suggest-title">{s.title || hostLabel(s.url)}</span>
          {s.kind !== "search" && <span class="web-suggest-url">{s.url}</span>}
        </div>
      ))}
    </div>
  );
}

/**
 * Workspace-level browser toolbar (rendered above the tile stage whenever a web tile is focused):
 * fixed-position navigation buttons and URL bar so dynamic page titles in tile headers never shift
 * controls left or right, keeping an exact single-row height across every tile kind.
 */
export function WorkspaceBrowserToolbar(props: { view: WebTileView }) {
  const { view } = props;
  return (
    <div
      class="workspace-web-bar-inner"
      data-testid="workspace-web-bar-inner"
    >
      <div class="workspace-web-nav-row">
        <WebToolbar view={view} />
      </div>
    </div>
  );
}

/**
 * Under a web tile's header: the loading bar, permission bar, find bar, download bar, and
 * contextual page notices (navigation buttons, URL bar, and bookmarks bar live at the top of
 * the workspace in {@linkcode WorkspaceBrowserToolbar} and `.workspace-bookmarks-bar`).
 */
export function WebChrome(props: { view: WebTileView }) {
  const { view } = props;
  return (
    <div class="web-chrome" data-testid="web-chrome" data-part="web-chrome">
      <div
        class="web-progress"
        data-testid="web-progress"
        data-load={view.embeddable ? view.load : "complete"}
        aria-hidden="true"
      />
      {view.login && <LoginBar login={view.login} />}
      {view.unresponsive && !view.crashed && <UnresponsiveBar view={view} />}
      {view.mediaState && (view.mediaState.title || view.mediaState.pip) && (
        <NowPlayingBar view={view} />
      )}
      {view.cdpSession && <CdpBar view={view} />}
      {view.designMode.kind === "picking" && <DesignModeBar view={view} />}
      {view.designMode.kind === "captured" && (
        <DesignModePopover view={view} capture={view.designMode.capture} />
      )}
      {view.extensionPrompt && (
        <ExtensionPermissionBar
          key={view.extensionPrompt.requestId}
          view={view}
        />
      )}
      {view.permissionPrompt && (
        <PermissionBar key={view.permissionPrompt.id} view={view} />
      )}
      {view.find.open && <FindBar view={view} />}
      {view.downloads.length > 0 && <DownloadBar view={view} />}
      {view.pageMenu && <PageContextMenu view={view} />}
    </div>
  );
}

function FindBar(props: { view: WebTileView }) {
  const { view } = props;
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [view.findFocus]);
  const close = () => {
    view.closeFind();
    const el = ref.current;
    if (el) focusBodyOf(el);
  };
  const f = view.find;
  return (
    <div class="web-find" role="search" data-testid="web-find">
      <WebIcon name="search" size={12} />
      <input
        type="text"
        ref={ref}
        class="web-find-field"
        data-testid="web-find-field"
        aria-label="Find in page"
        placeholder="Find in page"
        spellcheck={false}
        autocomplete="off"
        value={f.text}
        onInput={(e) =>
          view.setFind({ text: (e.target as HTMLInputElement).value })}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            view.findNext(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      />
      <span class="web-find-count" data-testid="web-find-count">
        {f.text
          ? (f.matches ? `${f.active} of ${f.matches}` : "No matches")
          : ""}
      </span>
      <button
        type="button"
        class="web-btn"
        aria-label="Previous match"
        title="Previous match"
        disabled={!f.matches}
        onClick={() => view.findNext(-1)}
      >
        <WebIcon name="up" size={12} />
      </button>
      <button
        type="button"
        class="web-btn"
        aria-label="Next match"
        title="Next match"
        disabled={!f.matches}
        onClick={() => view.findNext(1)}
      >
        <WebIcon name="down" size={12} />
      </button>
      <button
        type="button"
        class="web-btn"
        data-testid="web-find-close"
        aria-label="Close find bar"
        title="Close"
        onClick={close}
      >
        <WebIcon name="close" size={12} />
      </button>
    </div>
  );
}

/** A site asks for permissions: who, what in plain words, Allow / Deny and Remember. */
/**
 * A Coding tile login's sign-in page (app/use-agent-tiles.tsx): what it is, and the system
 * browser instead (a Google sign-in refuses embedded browsers). The tile closes by itself once
 * the login finishes.
 */
function LoginBar(props: { login: { label: string; system(): void } }) {
  return (
    <div
      class="web-permission web-login"
      role="status"
      data-testid="web-login"
    >
      <WebIcon name="external" size={12} />
      <span class="web-permission-text">
        Signing in for{" "}
        <strong>{props.login.label}</strong>; this tile closes when it is done.
      </span>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-login-system"
        onClick={props.login.system}
      >
        Open in system browser instead
      </button>
    </div>
  );
}

function NowPlayingBar(props: { view: WebTileView }) {
  const { view } = props;
  const st = view.mediaState!;
  return (
    <div
      class="web-permission web-media-bar"
      role="status"
      data-testid="web-media-bar"
    >
      <WebIcon name={st.muted ? "mute" : "volume"} size={12} />
      <span class="web-permission-text">
        <strong>{st.pip ? "Picture-in-Picture" : "Now Playing"}:</strong>{" "}
        {formatNowPlaying(st, view.title)}
      </span>
      {view.can.mediaControls && (
        <button
          type="button"
          class="web-bar-btn"
          data-testid="web-media-mute"
          onClick={view.toggleMute}
        >
          {st.muted ? "Unmute" : "Mute"}
        </button>
      )}
      {view.can.pictureInPicture && (
        <button
          type="button"
          class="web-bar-btn"
          data-testid="web-media-pip"
          onClick={view.togglePip}
        >
          {st.pip ? "Exit PiP" : "PiP"}
        </button>
      )}
    </div>
  );
}

function DesignModeBar(props: { view: WebTileView }) {
  const { view } = props;
  return (
    <div
      class="web-permission web-design-bar"
      role="status"
      data-testid="web-design-bar"
    >
      <WebIcon name="design" size={12} />
      <span class="web-permission-text">
        <strong>Design Mode</strong>{" "}
        — Hover any element and click to inspect &amp; send to Coding Agent ·
        Press <kbd>Esc</kbd> to cancel.
      </span>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-design-cancel"
        onClick={view.cancelDesignMode}
      >
        Cancel
      </button>
    </div>
  );
}

function CdpBar(props: { view: WebTileView }) {
  const { view } = props;
  const sess = view.cdpSession!;
  const [copied, setCopied] = useState(false);
  return (
    <div
      class="web-permission web-cdp-bar"
      role="status"
      data-testid="web-cdp-bar"
    >
      <WebIcon name="devtools" size={12} />
      <span class="web-permission-text">
        <strong>
          CDP {sess.native ? "Native" : "Bridge"}
        </strong>{" "}
        <code>{sess.httpUrl}</code>
      </span>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-cdp-copy"
        onClick={() => {
          view.copy(sess.wsUrl);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        }}
      >
        {copied ? "Copied WS" : "Copy WS URL"}
      </button>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-cdp-drawer-toggle"
        onClick={view.toggleInspector}
      >
        {view.inspectorOpen ? "Hide Drawer" : "Inspector Drawer"}
      </button>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-cdp-inspector"
        onClick={view.openCdpInspectorTile}
      >
        Open Inspector Tile
      </button>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-cdp-stop"
        onClick={view.stopCdp}
      >
        Stop CDP
      </button>
    </div>
  );
}

function ExtensionPermissionBar(props: { view: WebTileView }) {
  const { view } = props;
  const req = view.extensionPrompt!;
  return (
    <div
      class="web-permission"
      role="alertdialog"
      aria-label="Extension permission request"
      data-testid="web-ext-permission"
    >
      <WebIcon name="extension" size={12} />
      <span class="web-permission-text">
        Extension <strong>{req.extensionId}</strong> requests{" "}
        {formatExtensionPermissions(req)}.
      </span>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-ext-permission-deny"
        onClick={() => view.answerExtensionPermission(false)}
      >
        Deny
      </button>
      <button
        type="button"
        class="web-bar-btn is-primary"
        data-testid="web-ext-permission-allow"
        onClick={() => view.answerExtensionPermission(true)}
      >
        Allow
      </button>
    </div>
  );
}

function PermissionBar(props: { view: WebTileView }) {
  const { view } = props;
  const req = view.permissionPrompt!;
  const [remember, setRemember] = useState(false);
  return (
    <div
      class="web-permission"
      role="alertdialog"
      aria-label="Permission request"
      data-testid="web-permission"
      data-origin={req.origin}
    >
      <WebIcon name="warn" size={12} />
      <span class="web-permission-text" title={req.permissions.join(", ")}>
        <strong>{hostLabel(req.origin)}</strong> wants to{" "}
        {permissionsLabel(req.permissions)}.
      </span>
      <label class="web-permission-remember">
        <input
          type="checkbox"
          data-testid="web-permission-remember"
          checked={remember}
          onChange={(e) => setRemember((e.target as HTMLInputElement).checked)}
        />
        Remember
      </label>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-permission-deny"
        onClick={() => view.answerPermission(false, remember)}
      >
        Deny
      </button>
      <button
        type="button"
        class="web-bar-btn is-primary"
        data-testid="web-permission-allow"
        onClick={() => view.answerPermission(true, remember)}
      >
        Allow
      </button>
    </div>
  );
}

/** The toolbar's Downloads button: shown once any web tile has downloaded something. */
function DownloadsButton() {
  const any = useDownloadEntries().length > 0;
  if (!any) return null;
  return (
    <ToolButton
      testid="web-downloads-button"
      label="Downloads"
      icon="download"
      run={() => openWebDialog({ kind: "downloads" })}
    />
  );
}

/** The page's downloads, one small row each. */
function DownloadBar(props: { view: WebTileView }) {
  const { view } = props;
  return (
    <div
      class="web-downloads"
      data-testid="web-downloads"
      data-part="web-downloads"
    >
      {view.downloads.map((d, i) => (
        <DownloadRow
          key={d.id}
          view={view}
          item={d}
          showAll={i === 0}
        />
      ))}
    </div>
  );
}

function DownloadRow(
  props: { view: WebTileView; item: WebDownload; showAll: boolean },
) {
  const { view, item: d } = props;
  const can = downloadButtons(d, view.downloadPause);
  const fraction = downloadFraction(d);
  const act = (action: Parameters<WebTileView["downloadAction"]>[1]) => () =>
    view.downloadAction(d.id, action);
  const text = (
    testid: string,
    label: string,
    run: () => void,
  ) => (
    <button
      type="button"
      class="web-bar-btn"
      data-testid={testid}
      onClick={run}
    >
      {label}
    </button>
  );
  return (
    <div
      class="web-download"
      data-testid="web-download"
      data-state={d.state}
      data-paused={d.paused ? "true" : "false"}
    >
      <span class="web-download-name" title={d.path ?? d.filename}>
        {d.filename || "download"}
      </span>
      {(d.state === "progressing" || d.state === "requested") && (
        <span
          class={`web-download-meter${
            fraction === null ? " is-indeterminate" : ""
          }`}
          role="progressbar"
          aria-label={`Downloading ${d.filename}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={fraction === null
            ? undefined
            : Math.round(fraction * 100)}
        >
          <span
            class="web-download-fill"
            style={fraction === null
              ? undefined
              : { width: `${fraction * 100}%` }}
          />
        </span>
      )}
      <span class="web-download-status" data-testid="web-download-status">
        {downloadStatus(d)}
      </span>
      {can.pause && text("web-download-pause", "Pause", act("pause"))}
      {can.resume && text("web-download-resume", "Resume", act("resume"))}
      {can.cancel && text("web-download-cancel", "Cancel", act("cancel"))}
      {can.reveal &&
        text("web-download-reveal", view.revealLabel, act("reveal"))}
      {props.showAll && (
        <button
          type="button"
          class="web-download-all"
          data-testid="web-downloads-all"
          title="Every download, in the Download Manager"
          onClick={() => openWebDialog({ kind: "downloads" })}
        >
          Show all
        </button>
      )}
      {can.dismiss && (
        <button
          type="button"
          class="web-btn"
          data-testid="web-download-dismiss"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={act("dismiss")}
        >
          <WebIcon name="close" size={12} />
        </button>
      )}
    </div>
  );
}

/** The page's right-click menu (the native engine hands it to the tile). */
function PageContextMenu(props: { view: WebTileView }) {
  const { view } = props;
  const isDefaultBrowser = useIsDefaultBrowser();
  const m = view.pageMenu!;
  const entries: MenuEntry[] = [];
  const item = (
    id: string,
    label: string,
    run: () => void,
    disabled = false,
    checked?: boolean,
    hint?: string,
  ) =>
    entries.push({
      kind: "item",
      id,
      label,
      run,
      disabled,
      ...(typeof checked === "boolean" ? { checked } : {}),
      ...(hint ? { hint } : {}),
    });
  const sep = () => {
    if (entries.length && entries[entries.length - 1].kind !== "sep") {
      entries.push({ kind: "sep" });
    }
  };
  if (m.isEditable && view.emojiPicker) {
    const picker = view.emojiPicker;
    item(
      "emoji-picker",
      picker.label,
      picker.open,
      false,
      undefined,
      picker.hint,
    );
    sep();
  }
  const link = m.linkUrl && parseWebUrl(m.linkUrl) ? m.linkUrl : undefined;
  if (link) {
    item(
      "link-tile",
      "Open Link in New Tab",
      () => view.openUrl(link, "background"),
    );
    item(
      "link-window",
      "Open Link in New Window",
      () => view.openUrl(link, "window"),
    );
    if (!isDefaultBrowser) {
      item(
        "link-browser",
        "Open Link in Default Browser",
        () => view.openUrl(link, "browser"),
      );
    }
    item("link-copy", "Copy Link Address", () => view.copy(link));
    sep();
  }
  if (m.video) {
    const video = m.video;
    const videoUrl = video.srcUrl && parseWebUrl(video.srcUrl)
      ? video.srcUrl
      : undefined;
    const inPip = video.inPip || view.mediaState?.pip === true;
    const canPip = video.canPip || view.can.pictureInPicture;
    const canCaptureFrame = video.hasFrame &&
      (view.can.evaluate || view.can.capture);
    item(
      "video-loop",
      "Loop",
      () => view.toggleVideoLoop(video),
      !view.can.evaluate,
      video.loop,
    );
    item(
      "video-controls",
      "Show All Controls",
      () => view.toggleVideoControls(video),
      !view.can.evaluate,
      video.controls,
    );
    sep();
    item(
      "video-open-tile",
      "Open Video in New Tab",
      () => videoUrl && view.openUrl(videoUrl, "background"),
      !videoUrl,
    );
    item(
      "video-save-frame",
      "Save Video Frame As…",
      () => view.saveVideoFrame(video),
      !canCaptureFrame,
    );
    item(
      "video-save",
      "Save Video As…",
      () => view.saveVideo(video),
      !videoUrl,
    );
    item(
      "video-copy-frame",
      "Copy Video Frame",
      () => view.copyVideoFrame(video),
      !canCaptureFrame,
    );
    item(
      "video-copy-address",
      "Copy Video Address",
      () => videoUrl && view.copy(videoUrl),
      !videoUrl,
    );
    item(
      "video-pip",
      "Picture in Picture",
      () => view.toggleVideoPip(video),
      !canPip,
      inPip,
    );
    sep();
  }
  const image = m.imageUrl && parseWebUrl(m.imageUrl) ? m.imageUrl : undefined;
  if (image) {
    item(
      "image-tile",
      "Open Image in New Tab",
      () => view.openUrl(image, "background"),
    );
    item("image-copy", "Copy Image Address", () => view.copy(image));
    sep();
  }
  if (m.selectionText) {
    item("copy", "Copy", () => view.copy(m.selectionText!));
  }
  if (m.isEditable) {
    item("paste", "Paste", () => {
      void readClipboardText().then((text) => {
        if (text) view.insertText(text);
        else if (text === null) {
          console.warn("web tile: the clipboard refused");
        }
      });
    });
  }
  if (!m.video) {
    sep();
    item("back", "Back", view.back, !view.canGoBack);
    item("forward", "Forward", view.forward, !view.canGoForward);
    item("reload", "Reload", view.reload);
    sep();
    item("bookmark", "Bookmark this page…", () => view.setStarOpen(true));
    if (view.can.find) item("find", "Find in Page…", view.openFind);
    if (view.annotateScreenshot) {
      item(
        "annotate-screenshot",
        "Annotate Screenshot…",
        view.annotateScreenshot,
      );
    }
    if (view.can.evaluate && view.embeddable) {
      item(
        "design-mode",
        view.designMode.kind !== "off"
          ? "Exit Design Mode"
          : "Design Mode (Pick Element)",
        view.toggleDesignMode,
      );
    }
    if (view.can.printToPdf) {
      item("save-pdf", "Save Page as PDF…", view.savePdf);
    }
    if (view.can.print) item("print", "Print…", view.print);
    item("share-copy-md", "Copy Markdown Link", view.copyMarkdownLink);
    item("share-email", "Email Link…", view.emailPage);
    if (view.shareNative) item("share-native", "Share…", view.shareNative);
  }
  if (view.can.devTools) {
    sep();
    item("inspect", "Inspect Element", view.devTools);
  }
  // Never leave a trailing separator if e.g. devTools is hidden.
  if (entries.length && entries[entries.length - 1].kind === "sep") {
    entries.pop();
  }
  return (
    <PopupMenu
      at={{ x: m.x, y: m.y }}
      label="Page"
      testid="web-page-menu"
      entries={entries}
      onClose={view.closePageMenu}
    />
  );
}

/** Banner shown when a web tile's isolated renderer process becomes unresponsive. */
function UnresponsiveBar(props: { view: WebTileView }) {
  const { view } = props;
  return (
    <div
      class="web-permission web-unresponsive"
      role="alertdialog"
      aria-label="Page unresponsive"
      data-testid="web-unresponsive"
    >
      <WebIcon name="warn" size={12} />
      <span class="web-permission-text">
        <strong>Page unresponsive.</strong>{" "}
        You can wait for it to become responsive or reload its isolated process.
      </span>
      <button
        type="button"
        class="web-bar-btn"
        data-testid="web-unresponsive-wait"
        onClick={view.waitUnresponsive}
      >
        Wait
      </button>
      <button
        type="button"
        class="web-bar-btn is-primary"
        data-testid="web-unresponsive-terminate"
        onClick={view.terminateUnresponsive}
      >
        Reload Process
      </button>
    </div>
  );
}
