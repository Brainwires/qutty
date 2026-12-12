# The browser

Qutty's web tiles are a browser. A tile is a tab: each page is its own tile, the
switcher bar is the tab strip, and [tile groups](tile-groups.md) are the tab
groups. The plan for the rest is in [browser-roadmap.md](browser-roadmap.md).

In the desktop app a web tile is the system's own web view (WKWebView, WebView2,
WebKitGTK) and shows any site. In the browser demo it is a sandboxed iframe that
shows local development pages only; other pages offer the default browser.

## Settings → Links & web → Browser

- **Default browser** (the desktop app): whether Qutty is the system's default
  web browser, and **Make Qutty the default browser** while it is not. macOS
  asks you to confirm; Windows lets only you choose, so the button opens
  Settings → Default apps at Qutty (the status is read again when you come
  back); Linux sets it with `xdg-settings`. The package declares Qutty a browser
  (`desktop.app.webBrowser`: the Info.plist URL and document types, the MSI's
  Default Programs entry, the `.desktop` entry's MimeType), so an unpackaged dev
  run says it cannot be the default.
- **Home page:** what a new web tile and its Home button show.
  - **Qutty start page** (the default for a new install).
  - **A web page…:** any http(s) address.
  - **Blank:** an empty page.

  An install that set a home page before keeps it (it was Google's home page by
  default).
- **Default search engine:** Google, DuckDuckGo, Bing, Brave, Kagi, or
  **Custom…**, an https URL template with `%s` where the words go
  (`https://search.example/?q=%s`). A custom template must be https, have a host
  and no user name or password, have no spaces, and contain `%s`; anything else
  is refused and the last good one is kept. Until one is set, Google searches.
- **Show bookmarks bar** and **Notify when a download finishes**, moved here
  from the Links section (the same settings).

## The address field

What is typed is an address when it has a scheme (`https://…`; only http and
https open), or is one word whose host is `localhost`, an IPv4 address, an
`[IPv6]` address, or a dotted name ending in a real top-level domain (letters,
or `xn--`), with an optional port and path: `deno.com`, `localhost:3000/x`,
`127.0.0.1:8080`, `shop.test`. Everything else searches the default engine:
anything with a space, a single word, `me@example.com`, `v1.2`.

While you type, the first suggestion is "Search <engine> for …" (last when what
you typed is an address), then bookmarks and visited pages.

## Links from other apps

With Qutty as the default browser (or a link opened with it), an http(s) link
another app opens goes to a new web tile in the Qutty window you used last,
which comes to the front. With no window open (Qutty in the tray, say) a new
window opens with it. A link that starts Qutty opens in its first window.

An HTML file opened with Qutty does not open yet: web tiles show http(s) pages
only, and the runtime's web views cannot load a file.

## Popups and links opened in a new tile

- **Popups** a page opens on a click (a site's "Sign in with …", a payment
  window) open in a window of their own, as in a browser: same cookies as the
  tile, and `window.opener` kept, so the popup hands its result back to the page
  and closes. This needs the runtime's popup windows
  (`webViewCapabilities().popupWindows`, runtime 3.0.0-denext.43); on an older
  runtime a popup opens in a new tile instead.
- A popup with no click behind it, past 16 open at once, or a `target="_blank"`
  link opens in a new tile beside the page, in its tile group, which takes the
  focus. A page that asks for many gets one a second.
- **⌘-click (Ctrl-click) or a middle click** on a link opens it in a new tile
  beside the page, in its tile group, in the background: the tile you clicked in
  keeps the focus. With Shift held too, the new tile takes the focus. These are
  never held back, however fast you click.

## The Qutty start page

Drawn by the tile itself, in Qutty's theme, from Qutty's own data: nothing is
fetched for it.

- a search box (the default engine; an address goes to that page)
- **Most visited:** the pages visited most, with their icons. × takes a site off
  the list (its History stays).
- **Bookmarks:** the bookmarks bar's first, then the others.
- **Recent:** the latest pages, and "Show all history…".

A click opens the page in the tile; ⌘-click (Ctrl-click) or a middle click opens
it in a new tile beside it.

It cannot be framed or scripted by a website: it is not a web page at all (its
address, `qutty:start`, is not http or https, so no page can navigate a tile to
it or load it in a frame), it is drawn in Qutty's own page while no web view is
shown, and it shows titles and addresses as text and icons only as checked
`data:` images.

## History

Open it from a web tile's ⋯ menu (History…), Window → History…, Web Browser →
History in the `+` menu, the Back and Forward lists' "Show all history…", or the
start page.

- Pages are grouped by day (Today, Yesterday, then dates), newest first. History
  keeps each page once, with its last visit and how many visits it had.
- Search by title or address.
- × on a row (or Delete) forgets that page.
- **Clear browsing data…:**
  - a time range: the last hour, today, or all time
  - **Browsing history:** clears now. A page last visited in the range is
    forgotten whole. Where the runtime can clear a partition, the web view's own
    history for the range goes too.
  - **Cookies and site data** (cookies, local storage, IndexedDB, service
    workers) and **Cached images and files:** the window's profile's partition,
    for the same range (Denext's `clearBrowsingData`, runtime 3.0.0-denext.43).
    What the engine cannot clear for a range is left as it was, and the panel
    says what. On an older runtime these are disabled, with "needs a runtime
    update" (Qutty asks `webViewCapabilities()` for `clearBrowsingData` each
    time the panel opens).

## Private windows

Shell → New Private Window (⌘⇧N on macOS, Ctrl+Shift+N on Linux, menu only on
Windows), or New Private Window in a web tile's ⋯ menu.

- The window's web tiles browse in a partition of their own,
  `ephemeral:<window id>`, which the runtime keeps in memory only: cookies,
  logins, cache and site storage never reach the disk. The id is a new workspace
  id each time, so no later window ever gets it back, and the runtime drops it
  when the app quits.
- Nothing is recorded: no History, no visit counts, no favicons, no site zoom or
  remembered permission answers. Its workspace is not saved, so it is never
  restored, and closing the window ends it (its shells too) instead of keeping
  it for Reopen Closed Window.
- Downloads still go to Downloads.
- The bar has a violet edge and a "Private" chip, and the window's title ends in
  "— Private".
- Terminals and Coding tiles in a private window work as in any window: privacy
  applies to web pages only.
- It still reads your bookmarks and History (the start page and suggestions show
  them), and a bookmark added there is kept.

## Content blocking

Settings → Links & web → Browser → **Content blocking**:

- **Off** (the default; nothing changes until you pick another).
- **Block trackers:** the EasyPrivacy list.
- **Block ads & trackers:** EasyList and EasyPrivacy.

**It needs a runtime update.** It works with Denext's rule-list API (runtime
3.0.0-denext.44 and the Denext release after 4.26). Before that the choice is
shown disabled with "needs a runtime update". Qutty turns it on when
`webViewCapabilities().contentBlocking` is `true`. It checks when Settings opens
and when a window starts. The runtime then blocks with the engine's own content
blocker: WKWebView's `WKContentRuleListStore`, WebKitGTK's
`WebKitUserContentFilterStore`, and WebView2's request filtering.

- **Per window:** the window's partition (its profile's, or a private window's)
  gets the lists of the mode, and every web tile in it follows them, popups too.
- **Allow ads on this site:** in a web tile's ⋯ menu, or click the shield in the
  address bar. It lets the site and its subdomains through, from the tile's next
  page load. Do it again to block them. The allowed sites are kept, and every
  window shares them.
- **The shield** shows in the address bar while blocking is on for the page. It
  shows the page's blocked count where the runtime reports one (WebView2), or
  just that blocking is on (WKWebView and WebKitGTK cannot count). It is dimmed
  on an allowed site.
- **A list the runtime refuses** is left out, and Settings says which, with the
  rule at fault ("The runtime refused EasyList at rule 1234"). The build checks
  the lists the way the runtime does, so a shipped list should never be.
- Rules the engine keeps but cannot enforce (`block-cookies` on WebView2) are
  logged once.

### The lists

The lists ship with Qutty. They were converted when Qutty was built, and Qutty
never downloads them while it runs.

`scripts/build-blocklists.ts` fetches EasyList and EasyPrivacy at a pinned
revision of github.com/easylist/easylist. It checks each against its pinned
sha256, then converts them into Safari's content-blocker JSON
(`resources/blocklists/`). The same inputs give the same bytes.

| List        | Filters | Converted | Rules  | File size |
| ----------- | ------- | --------- | ------ | --------- |
| EasyList    | 81,536  | 80,089    | 61,679 | 8.1 MB    |
| EasyPrivacy | 56,987  | 56,888    | 56,884 | 7.1 MB    |

**What converts:**

- **Network filters:** `||domain^`, `|…|`, `*` and `^`, with these options:
  - `$third-party` / `$~third-party`
  - `$domain=` with includes or excludes, but not both (Safari takes one or the
    other)
  - resource types and their negations: `script`, `image`, `stylesheet`,
    `xmlhttprequest`, `subdocument`, `media`, `font`, `popup`, `websocket`,
    `ping`, `other`
  - `$match-case`
  - `subdocument` (frames) as a `document` rule, only where it cannot match the
    top-level page: a third-party one, or one on other sites (`$domain=`) than
    its own host. The runtime refuses `load-context`, so a first-party frame
    filter is skipped, or its frames part dropped when it names other types too
    (counted as `partial`).
- **Exceptions:** `@@` filters, as `ignore-previous-rules` placed after
  everything else. `@@||site^$document` turns blocking off on that site.
- **Element hiding:** `##selector`, `domain##selector`, `~domain##selector` and
  `#@#` exceptions, as `css-display-none`. Selectors with the same domains share
  a rule, up to 100 per rule.

Patterns become the limited regex Safari's format accepts: no `|`, no `{n}`.

**What is skipped:** anything the format cannot express. Each skip is counted by
reason in `lib/blocking/bundled.ts`:

- regex filters
- `$csp`, `$redirect`, `$removeparam`, `$generichide`, `$document` blocks and
  similar modifiers
- scriptlets (`##+js(…)`)
- extended CSS (`#?#`, `:has-text()`, `:-abp-…`, `:upward()` …)
- CSS injection
- HTML filters
- wildcard domains (`google.*`)
- non-ASCII patterns
- first-party frame filters (`subdocument-first-party`)
- what the runtime would refuse: a selector over 8 KB, a pattern over 4 KB

The build checks every list the way the runtime does
(`lib/blocking/rules-check.ts`: no `load-context`, `if-frame-url`,
`request-method`, `notify`, `redirect`, `modify-headers` or unknown field) and
writes none that fails.

A list over Safari's 150,000 rules is split into parts, and every part ends with
all the exceptions.

**Licence:** EasyList and EasyPrivacy are by The EasyList authors
(https://easylist.to/). They are dual licensed under GPLv3 (or later) and CC
BY-SA 3.0 (or later). Qutty uses them under CC BY-SA 3.0. The converted lists
are adaptations, distributed under that same licence with attribution (NOTICE,
`resources/blocklists/NOTICE.txt`). Qutty's own code stays MIT.

To move the pins:

1. Put a newer gh-pages commit in `SOURCES`.
2. Run `deno run -A scripts/build-blocklists.ts --print-hashes`.
3. Put the new sha256s in.
4. Run the script again, and commit what it writes.

## Profiles

Separate web identities, like Chrome's and Edge's profiles. Settings → Links &
web → Profiles lists them: add one, rename it, pick its colour, open a window
with it, or delete it.

- **Default** is always there and is your existing data: the partition web tiles
  always used (`qutty-web`) and the stores' existing keys. Nothing moves, so an
  existing install sees no change until it adds a profile. Default cannot be
  deleted.
- **Per profile:** cookies, logins and site data (a persistent partition,
  `persist:profile-<id>`), History and visit counts, bookmarks, favicons, the
  sites taken off the start page, remembered permission answers and site zoom.
  Downloads, settings, search engine and home page are shared.
- **A window has a profile.** Window → New Window: <profile> (shown once there
  is more than Default) or "Open window" in Settings opens one; its web tiles
  use the profile. The bar has the profile's colour on its edge and a chip with
  its name. Shell → New Window and ⌘N open a Default window.
- **It comes back.** The profile is saved with the window's workspace (a
  relaunch, Reopen Closed Window, the Dock and the Workspaces menu bring the
  window back with it) and with a layout saved from the window (Window → Open
  Layout opens it in that profile).
- **Moving a web tile** to a window with another profile reloads its page in
  that profile, as moving one between a private and a normal window does.
- **Deleting** asks first. It deletes the profile's History, bookmarks,
  favicons, permissions and zoom, and its files in the app-support folder
  (`profiles/<id>/`), and the runtime clears its partition whole: cookies, site
  data, the cache and the web view's history (`clearBrowsingData`, runtime
  3.0.0-denext.43). On an older runtime they stay on disk, unused, and Settings
  says so. The profile a window uses cannot be deleted from that window; other
  windows using it keep their tiles.
- A private window is private whatever profile it came from: it uses an
  in-memory partition and records nothing.

## Passkeys

Qutty is the passkey provider of its web tiles, like 1Password or Bitwarden in a
browser, the same on macOS, Windows and Linux. A site's "Create a passkey" or
"Sign in with a passkey" in a web tile asks Qutty (Denext 4.26's WebAuthn
provider hook, runtime 3.0.0-denext.42 or later).

- **You confirm first.** Qutty's own dialog, in the tile's window, names the
  site and the account: "Create passkey", or "Sign in" with a button per
  account. Cancel is the default. Then the OS verifies you (Touch ID or your
  password, Windows Hello; on Linux the passkey is signed with user presence
  only, unless the site requires verification, which then fails). The site sees
  "user verified" only when the OS said so.
- **Where the key lives.** The OS makes the passkey's private key: in the Secure
  Enclave (Mac) or the TPM (Windows) where Qutty can, and then it never leaves
  this device; otherwise as a software key the OS keeps from other apps (the
  Keychain, the Windows key storage, the Linux Secret Service). Settings →
  Passwords & passkeys shows each passkey's protection: Secure Enclave, TPM or
  Software. Passkeys are not synced to other devices.
- **Per profile.** A web tile uses its window's profile's passkeys. Deleting a
  profile deletes its passkeys and their keys.
- **"Offer Qutty passkeys in web tiles"** (Settings → Passwords & passkeys, on
  by default). Off, every request goes to the web engine's own WebAuthn.
- **Not yet:** the autofill picker (conditional mediation), so a site that only
  offers passkeys in its username field's autofill shows none; it says so to the
  page (`isConditionalMediationAvailable()` is `false`). Your iCloud Keychain
  passkeys (Google's, for example) need Apple's browser entitlement, which Qutty
  does not have yet; passkeys Qutty made work without it.

## Saved passwords

Settings → Passwords & passkeys → Passwords. Qutty is the password manager of
its web tiles.

- **Where they live.** Each password is in the OS secure store (the macOS
  Keychain, the Windows credential vault, the Linux Secret Service), in the
  `passwords` extension's own namespace, which no page can read. The list of
  sites, user names, dates and notes is `passwords.json` in the app-support
  folder, and never holds a password.
- **Per profile.** A web tile uses its window's profile's passwords, and
  Settings lists the window's profile's. Each profile's values have their own
  keys in the secure store; deleting a profile deletes them.
- **Which site gets which.** A page is offered the passwords saved for its exact
  origin first, then those of the same site (the registrable domain, from the
  Public Suffix List: `accounts.example.com` and `example.com`). http and https
  never mix, and a look-alike domain is another site. The page's origin is the
  web engine's, never what the page says.
- **Filling needs you.** A password is filled only when you click the key in a
  field or pick an account in the chooser. It is never filled on its own when a
  page loads: an injected or invisible form on a site you trust would otherwise
  collect it with nobody at the keyboard. There is no setting to change that.
- **Hints.** `autocomplete="new-password"` fields are offered a strong generated
  password (20 characters by default, no look-alike characters, within the
  field's `minlength`, `maxlength` and `pattern`); `one-time-code` fields are
  left alone.
- **Saving.** After you sign in, Qutty asks "Save password for <site>?" with
  Save, Never for this site, and Not now; a changed password asks to update. The
  Never list is in Settings. "Offer to save passwords" turns the question off.
- **Private windows** never save and never ask to; saved passwords can still be
  filled there.
- **Reveal, copy and export** ask first, in the OS's own dialog. Export writes a
  plain-text CSV (Chrome's format, which every manager imports), behind a strong
  warning; OS user verification (Touch ID, Windows Hello) is added when the
  runtime can ask for it.
- **Import** reads CSV exports of Chrome, Edge, Safari, Firefox, 1Password (7
  and 8) and Bitwarden, told apart by their header. A preview counts what is
  new, updated or already saved, and lists the lines it skips; nothing is saved
  until you press Import. Then Qutty offers to move the CSV, which holds every
  password in plain text, to the Trash.
- **Reuse check.** Passwords used on more than one site are marked. The check
  runs on this computer only; nothing is sent anywhere.

**Autofill needs a runtime update:** Denext's autofill hook (runtime
3.0.0-denext.44 and the Denext release after 4.26). The runtime finds the login
forms and draws the key icon and the account chooser (labels only); Qutty only
decides. Qutty installs it only where the hook's script runs in an isolated
world, which page script cannot reach: macOS (forms in cross-origin frames too,
each by its frame's own origin) and Linux (forms in same-site frames). Windows
comes later. Settings → Passwords & passkeys says which applies. An answer the
runtime refuses is logged, and its fill is not tried again.

## For developers

- `lib/web/url.ts`: the address heuristics (`addressToUrl`, `looksLikeAddress`)
  and the local pages (`START_PAGE`, the blank page).
- `lib/web/search.ts`: the engines and custom templates.
- `lib/web/start-page.ts`: `newWebTileUrl` (the one hook for what a new tile
  opens) and the start page's lists.
- `lib/web/visits.ts`: History, its suggestions (`addressSuggestions`), days and
  clearing ranges.
- `lib/web/private.ts`: private windows: the query, the partition, what is
  recorded (`webRecording`, `recordIf`).
- `lib/web/clear-data.ts`: the clear-data capability gate.
- `lib/blocking/`: content blocking.
  - `abp.ts`: the filter converter.
  - `lists.ts`: modes, splitting and the setting's text.
  - `sites.ts`: allowed sites.
  - `blocker.ts`: compiles each list once, applies lists per partition, reports
    refused lists.
  - `rules-check.ts`: the runtime's strict list checks (the build and the tests'
    fake runtime use them).
  - `plugin.ts`: serves `resources/blocklists/` at `/blocklists/`.
  - `engine.ts`: the one file that talks to Denext's rule-list API (`compile`,
    `setPartition`, `allowSites`, `blockedCount`) and the capability gate.
- `app/content-blocking.ts`: the window hook (its partition's lists), the tile
  hook (allowed sites, the shield's state) and Settings' refused lists.
- `lib/web/profiles.ts`: profiles: the list (`sanitizeProfiles`), the partition
  (`profilePartition`), and the `profiles/<id>/` namespace every per-profile
  store uses: localStorage keys (`profileStorageKey`), secure-store keys
  (`profileSecretKey`, for saved passwords and passkeys) and app-support files
  (`profileFilePath`). Default's names are the existing ones.
- `lib/web/synced.ts` `profileSyncedStore` and `app/web-stores.ts`: the stores
  keyed by the window's profile (`getWindowProfile`, `setWindowProfile`).
- `desktop/profiles.ts`: `profiles.json` and a deleted profile's files;
  `ProfileKeeper.onDeleted` lets a feature that keeps secrets per profile wipe
  them.
- Passkeys: `lib/passkeys/` (the ceremonies, the store, the hook's wire format),
  `desktop/passkeys.ts` (the extension: a service per profile, the window
  profiles, the Settings methods) and `desktop/passkeys-platform.ts` (the 4.26
  hook's request and answer mapping, `host.authenticator` as the key vault and
  the user verifier, key tags `profileSecretKey(profile, "passkey.<id>")` with
  `/` as `.`).
- `app/start-page.tsx`, `app/history-dialog.tsx`, `app/browser-settings.tsx`,
  `app/profile-settings.tsx`, `app/use-profiles.ts`.

- `lib/passwords/`: saved passwords: the store and vault (`store.ts`), matching
  (`match.ts`), the generator, CSV import and export (`csv.ts`), the reuse
  check, the save flow (`flow.ts`), autofill (`autofill.ts`) and the autofill
  hook's events and answers (`hook.ts`, Denext's final contract).
  `desktop/passwords.ts` is the extension (a service per profile, the window
  profiles, `installAutofill`: the capability gate, routing by window,
  refusals); `app/password-settings.tsx` the Settings section. Value keys are
  `profileSecretKey(profile, "password.<id>")`, with an index per profile so a
  deleted profile's values can be wiped.
