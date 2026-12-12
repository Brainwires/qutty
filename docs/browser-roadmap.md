# Qutty as a daily-driver web browser: plan

Goal: Qutty's web tiles become a full browser on macOS, Windows and Linux, built
on each system's own engine (WKWebView, WebView2, WebKitGTK; no bundled
Chromium), strong enough for daily use and for Apple's "is it a web browser?"
review of the passkey entitlement (request HPNSZQ83U8).

Owners: **Q** = Qutty, **D** = Denext (laufey / runtime / denext). Qutty agents
run one or two at a time (usage); Denext runs one agent at a time.

What the browser does today is in [browser.md](browser.md).

## Decisions

- **A tile is a tab.** There are no tabs inside a web tile: each page is its own
  tile, and the switcher bar is the tab strip. Cmd/Ctrl+T and W keep meaning new
  tile and close tile everywhere.
- **Tile groups are the tab groups.** They shipped in 0.8.31 for every kind of
  tile (see [tile-groups.md](tile-groups.md)): a page's popups and
  `target="_blank"` links open beside it, in its group.

## Phase 0: in flight

| Item                                                                                      | Owner | State                                            |
| ----------------------------------------------------------------------------------------- | ----- | ------------------------------------------------ |
| Session restore + startup layouts (web tiles reopen on their pages)                       | Q     | shipped (0.8.31)                                 |
| New-user tour                                                                             | Q     | shipped (0.8.28)                                 |
| Tile groups (the tab groups)                                                              | Q     | shipped (0.8.31)                                 |
| Passkeys: Apple entitlement, Qutty passkey provider, Denext provider hook + UV + key APIs | Q+D   | core built; hook in progress at D; Apple pending |
| Real popups (`allowPopups: "window"`)                                                     | D     | queued after the hook                            |
| FedCM                                                                                     | D     | queued after popups                              |

## Phase 1: browser fundamentals (what Apple's reviewers check)

1. **Default browser** (D + Q): waits on Denext.
   - D:
     - register `http`/`https` (and `text/html` files) as URL handlers per OS:
       - macOS `CFBundleURLTypes`, plus document types for HTML
       - Windows `StartMenuInternet` + `Capabilities\URLAssociations` +
         `RegisteredApplications`
       - Linux `.desktop`
         `MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html`
     - deliver open-URL events both while running and on a cold start
     - `isDefaultBrowser()` + `setAsDefaultBrowser()`:
       - macOS `LSSetDefaultHandlerForURLScheme` (shows the system prompt)
       - Windows opens the Default Apps settings page
       - Linux `xdg-settings`
     - a capability flag for all of the above
   - Q:
     - Settings → Browser: "Default browser" status and a button
     - incoming links open in a new web tile in the most recent window, or a new
       window if none (a setting)
     - links Qutty itself opens keep today's Settings → Links rules
2. **Start page and search** (Q): built (Unreleased).
   - **Settings → Browser:**
     - home page: Qutty start page (the default for new installs), a URL, or
       Blank
     - default search engine: Google, DuckDuckGo, Bing, Brave, Kagi, or a custom
       https `…%s…` template
   - **Address bar:** text that isn't an address searches with the default
     engine; "Search <engine> for …" is the first suggestion.
   - **Qutty start page:** a local page, drawn by the tile in Qutty's theme,
     with a search box, bookmarks, most-visited sites (removable) and recent
     history; shown for new web tiles and by Home.
3. **Tabs:** settled as tiles (see [Decisions](#decisions)); nothing to build
   inside a web tile.
4. **History page** (Q + small D): Q built (Unreleased); D queued.
   - Q: a full History view, searchable and grouped by day, with deletion of
     single entries or the last hour, today or all time; opened from a web
     tile's ⋯ menu and Window → History….
   - D: "clear browsing data" per partition (cookies, cache, site storage) on
     each engine. Qutty's "Clear browsing data…" shows those choices disabled
     ("needs a runtime update") and turns them on when the runtime exports
     `clearWebViewData` (lib/web/clear-data.ts).
5. **Private windows** (Q): built (Unreleased).
   - Shell → New Private Window (⌘⇧N): web tiles in an in-memory
     `ephemeral:<window id>` partition, no history, visits or favicons recorded,
     no session saved, a violet bar edge and "Private" chip, "Private" in the
     window title
   - downloads still saved
   - the partition is never reused, and the runtime drops it when the app quits
6. **Session restore for web tiles:** done in Phase 0's startup-layouts work.

Exit check for Phase 1:

- **Default browser:** Qutty can be made the default browser on all three OSes.
- **A link clicked in Mail opens in Qutty.**
- **Address bar:** typing words searches.
- **Pages:** new pages start on the start page.
- **Tiles as tabs, history and private windows:** all work.
- **Restart:** restores everything.

The Apple narrative then becomes: Qutty is a full browser.

## Phase 2: daily driver

1. **Passkeys complete** (Phase 0): the Qutty provider on all three OSes, iCloud
   Keychain once entitled, Windows Hello, and Linux security keys / phone.
2. **Saved passwords** (Q, on the passkey provider's secure store and provider
   hook)
   - save prompt on login, autofill on login fields, password generator
   - import from Chrome, Safari, Firefox and 1Password CSV exports
   - the same confirmation and OS-verification gate as passkeys
   - D: generalise the provider hook to an isolated-world autofill hook (form
     detection plus fill)
3. **Content blocking** (D + Q): Q built (Unreleased); D queued.
   - D: one rule-list API using Safari's content-blocker JSON format:
     - WKWebView: `WKContentRuleListStore`
     - WebKitGTK: `WebKitUserContentFilterStore`
     - WebView2: `WebResourceRequested` filtering
   - Q: a built-in list compiled at build time, a toggle per site, and a counter
     in the address bar. It lights up when the runtime exports
     `compileContentRules` / `setContentRules` (lib/blocking/engine.ts).
4. **Real popups + FedCM** (Phase 0, D): Qutty switches web tiles to `"window"`
   popups on the day they land.
5. **Web platform completeness** (D verifies per engine; Q adds the UI)
   - website notifications (the Notification API to OS notifications, with
     permission per site)
   - fullscreen video
   - camera, mic, location and screen-sharing prompts (site permissions exist;
     verify on each engine)
   - certificate error page
   - HTTPS-only option
   - autoplay policy
   - PDF viewing (native on WKWebView and WebView2; pdf.js if WebKitGTK lacks
     it)
6. **Profiles** (Q): built (Unreleased; see [browser.md](browser.md#profiles)):
   a partition, History, bookmarks, favicons, permissions and zoom per profile.
   Passwords and passkeys adopt the `profiles/<id>/…` namespace when they merge.
   D: deleting a profile needs `clearWebViewData` (or a partition removal) to
   drop its cookies and site data.

## Phase 3: later or optional

Reader mode (Readability), page translation, sync between devices,
WebExtensions. Apple doesn't require any of them; revisit after Phase 2.

## Order of execution

1. Phase 0: startup layouts, the tour and tile groups are done.
2. Send Denext the Phase 1 asks (default browser, clear-data) now, queued after
   its passkey hook, so it isn't idle when that lands.
3. Q: start page, search engine, History page, private windows (this phase's
   first train, Unreleased).
4. Q: default-browser routing and the Settings UI. Starts when D's URL-handler
   API lands.
5. Q: the clear-data choices light up the day D's clear-data call lands (no
   Qutty change if it has the expected shape).
6. Phase 2 in the order above as D's pieces land (passkeys, then popups, then
   FedCM, then autofill hook and content blocking). Each Q item ships the day
   its D piece arrives.
7. Every item ships as its own release when green; qutty.org and the install
   follow each one.
8. When Phase 1 is out, prepare the Apple follow-up describing the browser
   feature set, sent if Apple asks or rejects.
