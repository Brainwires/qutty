# The browser

Qutty's web tiles are a browser. A tile is a tab: each page is its own tile, the
switcher bar is the tab strip, and [tile groups](tile-groups.md) are the tab
groups. The plan for the rest is in [browser-roadmap.md](browser-roadmap.md).

In the desktop app a web tile is the system's own web view (WKWebView, WebView2,
WebKitGTK) and shows any site. In the browser demo it is a sandboxed iframe that
shows local development pages only; other pages offer the default browser.

## Settings → Links & web → Browser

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
    forgotten whole.
  - **Cookies and site data** and **Cached images and files:** disabled, with
    "needs a runtime update". Denext 4.25.3 cannot clear a web view partition
    yet. Qutty checks for the runtime's `clearWebViewData` function (and that
    `webViewCapabilities()` does not say `clearData: false`) each time the panel
    opens, and turns these on once it is there. The runtime clears the partition
    whole, whatever the range.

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

## Saved passwords

Settings → Passwords & passkeys → Passwords. Qutty is the password manager of
its web tiles.

- **Where they live.** Each password is in the OS secure store (the macOS
  Keychain, the Windows credential vault, the Linux Secret Service), in the
  `passwords` extension's own namespace, which no page can read. The list of
  sites, user names, dates and notes is `passwords.json` in the app-support
  folder, and never holds a password.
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

Autofill in web tiles waits for the runtime's autofill hook (form detection and
fill in an isolated world); the list, import, export, generator and save logic
are in place for it.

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
- `lib/passwords/`: saved passwords: the store and vault (`store.ts`), matching
  (`match.ts`), the generator, CSV import and export (`csv.ts`), the reuse
  check, the save flow (`flow.ts`), autofill (`autofill.ts`) and the autofill
  hook's wire format (`hook.ts`, the one file to adjust when the hook ships).
  `desktop/passwords.ts` is the extension; `app/password-settings.tsx` the
  Settings section.
- `app/start-page.tsx`, `app/history-dialog.tsx`, `app/browser-settings.tsx`.
