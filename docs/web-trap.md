# The web API trap: what Google's sign-in sees in a web tile

Diagnostics only. Nothing here changes what a web tile does: no shims, no
spoofing. The trap records what Google's OAuth sign-in page touches and what
each engine answers, so the fixes can be decided from data.

## How to run it

CI, opt-in (normal CI never loads Google): dispatch `ci.yml` with
`web_trap: true`. Four jobs run on GitHub's images (never the self-hosted
pools), and a report job puts every table below into the run's summary:

| job                      | engine                        | how probes are caught                                                                                     |
| ------------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| Web API trap (wkwebview) | WKWebView, `macos-15`         | snapshot after the page settled (see [Limits](#limits))                                                   |
| Web API trap (webview2)  | WebView2, `windows-2025`      | over CDP when the DevTools port comes up (it did not in CI: [Open items](#open-items)), else the snapshot |
| Web API trap (webkitgtk) | WebKitGTK, `ubuntu-24.04`     | snapshot, under `xvfb-run`                                                                                |
| Web API trap (Chrome)    | Chrome stable, `ubuntu-24.04` | trap over CDP, headless (`--headless=new`) and headful (`xvfb-run`), direct and through a popup           |

Each Qutty job runs the sign-in four times: per popup mode (`deny`, the tiles'
own, and `same-view`; `QUTTY_WEB_TRAP_POPUPS`) and per entry (`direct`, and
`popup`: a local "Sign in with Google" page's `window.open`), one JSON each
(`<engine>-<mode>-<entry>.json`).

Artifacts: `web-trap-wkwebview`, `web-trap-webview2`, `web-trap-webkitgtk`,
`web-trap-chrome` (each run's raw JSON, plus the app's log), and
`web-trap-report` (all of them with `report.md`).

By hand, only where a window may open (on macOS that is the MacBook over ssh,
never the Mac mini):

```sh
HOME=$(mktemp -d) QUTTY_PTY_SELFTEST=webtrap QUTTY_WEB_TRAP_OUT=/tmp/wkwebview.json deno task desktop
deno run -A scripts/web-trap-chrome.ts --chrome "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --out /tmp/chrome.json
deno run --allow-read scripts/web-trap-report.ts /tmp/*.json
```

On Windows, `scripts\windows-selftests.ps1 -Tests webtrap` with
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` (a source
build keeps that variable; a packaged build without DevTools clears it, and the
run falls back to the snapshot).

## An instrumented sign-in (a person at the keyboard)

The CI runs never type, so they stop at Google's identifier page. To see what
happens at the account step and after (the "Something went wrong" page), one
person signs in by hand while the trap records, on a machine where a window may
open (macOS: the MacBook, never the Mac mini):

```sh
git checkout feat/web-api-trap
export DENO_DIR="$HOME/Library/Caches/deno"     # keep the dependency cache
HOME=$(mktemp -d) QUTTY_PTY_SELFTEST=webtrap QUTTY_WEB_TRAP_WATCH=300 \
  QUTTY_WEB_TRAP_URL=https://accounts.google.com/ \
  QUTTY_WEB_TRAP_OUT=/tmp/wkwebview-watch.json deno task desktop
```

A web view opens as a web tile would (same partition and policies, popups
`deny`) on that URL, in a fresh profile (the temporary HOME); sign in in it as
usual within the 300 s. Nothing typed is read: the late trap records each
request's method, URL path and parameter names, status and size (batchexecute
error codes only, never a body), WebAuthn calls with their options and outcome,
and every change of the page's headings with its time (emails masked), so the
moment the error view appears lines up with the requests before it. The JSON is
rewritten every 2 s;
`deno run --allow-read scripts/web-trap-report.ts /tmp/wkwebview-watch.json`
prints its timeline.

## The page

Google's OAuth 2.0 Playground client, a public, stable authorize URL that shows
Google's account chooser / identifier page to a signed-out browser
(`lib/web/trap/record.ts` `TRAP_URL`):

```
https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fdevelopers.google.com%2Foauthplayground
  &prompt=consent&response_type=code&client_id=407408718192.apps.googleusercontent.com
  &scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email&access_type=offline
```

Each run waits 10 s for the page to settle. It never types, never submits, and
stores no cookie, credential, token or challenge: header values outside an
allow-list (user agent, `accept*`, `sec-fetch-*`, client hints…) keep only their
length, cookies and authorization headers only their presence, URL parameters
outside Google's flow and error flags (`authError`, `flowName`, `TL` is
reduced…) only their length.

A run without credentials stops at the identifier page. It sees what Google
decides **before** an account is entered: `disallowed_useragent` (decided on the
authorize request), challenges for the runner's IP, and whatever the page probes
at load. Errors that come later in the flow (after the email, at the password or
passkey step) are out of its reach.

## What is recorded

- **Probes** (CDP engines): every touch of the wrapped APIs, first occurrence
  plus a count, with the result's type, whether it was `undefined`, whether it
  threw, a coarse value, the frame and the calling script. Covered: every
  `Navigator.prototype` getter, `NavigatorUAData` and `getHighEntropyValues`,
  `PublicKeyCredential`'s static methods, `navigator.credentials.get` / `create`
  (their options: `rpId`, `allowCredentials` count, `userVerification`, `hints`,
  `mediation`, `timeout`, extensions; never ids or challenges) and how they
  ended, `Permissions.query`, `Notification.permission`, `indexedDB` / `caches`
  / `localStorage` / `sessionStorage`, `matchMedia` queries, `screen.*`, window
  metrics, `Intl` resolved options, canvas, WebGL (`getParameter` with
  `UNMASKED_*` named) and audio fingerprint calls, `document.hasStorageAccess` /
  `requestStorageAccess`, `window.external`, `window.chrome`'s subkeys
  (`chrome.webview` among them, through a Proxy), `Object.keys` /
  `getOwnPropertyNames` / `getOwnPropertyDescriptor` / `hasOwnProperty` /
  `Reflect.has` on `navigator`, `window`, `Navigator.prototype` and
  `PublicKeyCredential`, and every `Function.prototype.toString` of a wrapper
  (the page checking for native code).
- **Surface** (every engine): the value of each of those APIs after the page
  settled, WebAuthn first: `PublicKeyCredential`,
  `isUserVerifyingPlatformAuthenticatorAvailable()`,
  `isConditionalMediationAvailable()`, `getClientCapabilities()`, and two
  **active probes**: `navigator.credentials.get` for `rpId: "google.com"` with
  an empty credential list and a random challenge, conditional and modal, each
  aborted after 3 s, with the error's name, message and time. Then the bridge
  tells: `window.webkit.messageHandlers.__laufeyWebViewConsole` /
  `__laufeyWebViewContextMenu`, whether `console.log`, `Clipboard.readText` and
  `Function.prototype.toString` are native, `chrome.webview`, unusual window
  globals.
- **Requests** (CDP engines): every request with its status or network error,
  redirects, and the headers really sent (client hints included); headers to a
  local blank page for every engine.
- **The page**: final URL (and every URL the view went through), title,
  headings, Google's error markers, and a verdict: `blocked`
  (`disallowed_useragent`, "This browser or app may not be secure", "Couldn't
  sign you in", `/signin/rejected`, `/signin/oauth/error`), `challenge`, `error`
  ("Something went wrong"), `signin` (the identifier field is there) or
  `unknown`.

- **The late trap** (WKWebView, WebKitGTK, and WebView2 without CDP): the same
  trap, installed in the page's world as soon as each document lets it (a
  nonce'd `<script>`, tried every 250 ms), so it records everything the page
  does from then on, but not what ran before it.
- **A timeline** (every engine with a trap): each request made through `fetch`,
  XHR or `sendBeacon` (method, origin and path with parameter names and
  `rpcids`, status, size, and the numeric codes of a batchexecute `["er", …]`
  envelope; never a body) and each change of the page's headings, with its time.

### Keeping the trap invisible

Wrappers keep the original's `name`, `length`, property attributes and
non-constructibility; `Function.prototype.toString` answers the original's text
for each wrapper and for itself. The log lives in a closure; the harness reads
it by dispatching a `CustomEvent` of a secret type on `document`.
`Runtime.enable` is never sent (pages detect it through the console serializer).
What the trap does not hide: its frames in a page's own `new Error().stack`, and
a `window.chrome` whose subkeys go through a Proxy. `'x' in navigator` and plain
reads of `window.PublicKeyCredential` / `window.chrome` / `window.webkit` (data
properties) are not trapped; the surface has their values.

## Limits

- **WKWebView and WebKitGTK get no document-start trap** (they get the late
  trap). Denext 4.25 has no init-script option for a web view, and `evaluate`
  runs in an isolated world (`laufey-webview`) that sees none of the page's
  globals. For these engines the record is the surface after load, in the page's
  world (a `<script>` carrying the page's CSP nonce, through a Trusted Types
  policy where the page enforces them; `main.injection` in the record says
  whether it ran), and the URLs the view went through. The list of what Google
  probes comes from the Chromium runs; the WebKit columns give each engine's
  answer to the same APIs. A document-start trap there needs a Denext option for
  init scripts in the page world (WKUserScript /
  `webkit_user_content_manager_add_script` already exist in Laufey for its own
  shims).
- No request log for the WebKit engines (no network observation in Denext), and
  WebView2's CDP endpoint did not come up in CI (see [Open items](#open-items)).
- No user gesture can be given through Denext: popups opened by the self-test
  are script-opened.
- GitHub's runners are datacenter IPs: a `challenge` verdict may be about the
  IP, not the engine.

## What the runtime itself shows a page (from Laufey's source)

Not a guess: these are in `laufey/webview/src/child_webview_*.{mm,cc}` at the
runtime Denext 4.25 ships, and the surface checks each one.

| engine    | in the page's world                                                                                                                                                                                                                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WKWebView | `window.webkit.messageHandlers.__laufeyWebViewConsole` and `__laufeyWebViewContextMenu` (WKUserScripts at document start, page world); `console.log/info/warn/error/debug` replaced by JS functions (their `toString` is not native); `Clipboard.prototype.read` / `readText` replaced (clipboard reads are off by default) |
| WebKitGTK | `window.webkit.messageHandlers.__laufeyWebViewConsole`; the console methods replaced as on macOS                                                                                                                                                                                                                            |
| WebView2  | no script; `IsWebMessageEnabled = FALSE` and `AreHostObjectsAllowed = FALSE`, so no `chrome.webview` is expected                                                                                                                                                                                                            |

None of the three sets a user agent of its own (Qutty passes none), so each
engine's default UA goes out. WKWebView's default lacks Safari's
`Version/… Safari/…` tokens.

## WebAuthn in each engine (sources)

One dimension among the others, not a conclusion about the "Something went
wrong" page.

**WKWebView (macOS).** Without an entitlement, WebKit lets a WKWebView use
WebAuthn only for relying parties in the app's associated domains, so
`google.com` is refused, and the availability checks answer `false` too:

- WebKit bug [250912](https://bugs.webkit.org/show_bug.cgi?id=250912): "In
  WKWebView, we only allow passkeys to be used if it's in an entitled web
  browser or has matching associated domain."
- Commit [259253@main](https://commits.webkit.org/259253@main):
  "isConditionalMediationAvailable and
  isUserVerifyingPlatformAuthenticatorAvailable now check if either the client
  is an entitled web browser or the relying party is in the client's associated
  domains and return false if neither are true."
- The entitlement
  [`com.apple.developer.web-browser.public-key-credential`](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.web-browser.public-key-credential)
  (macOS 13.3+) "lets your app make registration and assertion requests for
  passkeys and security keys for any relying party identifier". It is a managed
  capability granted on request (the
  [macOS Browsers Passkeys form](https://developer.apple.com/contact/request/macos-browsers-passkeys/),
  Account Holder only) for apps that "can act as a user's web browser" and
  declare the http / https schemes in Info.plist. A Developer ID app can have
  it, with an embedded provisioning profile: Firefox does
  ([Mozilla bug 1856067](https://bugzilla.mozilla.org/show_bug.cgi?id=1856067),
  shipped in Firefox 121). Whether it also needs
  `com.apple.developer.web-browser`: unconfirmed.
- The exact DOMException for the refusal: `NotAllowedError` by WebKit's source;
  the active probe records what this engine really answers.

**WebView2 (Windows).** WebAuthn is on by default through the Windows WebAuthn
API (Windows Hello, security keys, phone): Google OAuth inside WebView2 shows
Windows' passkey prompt
([WebView2Feedback #5460](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5460)).
Known rough edges: passkey autofill
([#5740](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5740)),
`isUserVerifyingPlatformAuthenticatorAvailable()` false over remote desktop
([#5663](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5663)). None
of the settings Laufey sets (web messages and host objects off, DevTools, a
profile per partition) is documented to affect it, and WebAuthn never reaches
`PermissionRequested` (no such
[`CoreWebView2PermissionKind`](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2permissionkind)).
`--disable-features=WebAuthenticationUseNativeWinApi` would switch it to
Chromium's own security-key UI
([#2265](https://github.com/MicrosoftEdge/WebView2Feedback/issues/2265)); Laufey
does not pass it.

**WebKitGTK (Linux).** Not in any released WebKitGTK, Ubuntu 24.04's included:
`ENABLE_WEB_AUTHN` is `PRIVATE OFF` in `WebKitFeatures.cmake` and GTK's options
never turn it on (2.44 to 2.52), and `PublicKeyCredential.idl` is
`Conditional=WEB_AUTHN`, so `PublicKeyCredential` does not exist. WebKit main
has just made it buildable for GTK
([327730@main](https://commits.webkit.org/327730@main)) behind a preference that
is off by default and with a stub that rejects `NotSupportedError`. Laufey's own
passkey path (USB keys through libwebauthn, laufey/docs/passkeys.md) is for the
app's code, not for pages in a web view.

## Results

Run [47524807662](https://github.com/Brainwires/qutty/actions/runs/47524807662)
(artifacts `web-trap-wkwebview`, `web-trap-webview2`, `web-trap-webkitgtk`,
`web-trap-chrome`, `web-trap-report`; the full side-by-side tables are
`report.md` in `web-trap-report`). Earlier runs 47517522977, 47519143870 and
47521253632 gave the same values. GitHub's images: Chrome 158 (Linux), WebView2
158.0.4370.45 (Windows Server 2025), WKWebView (macOS 15, arm64), WebKitGTK 4.1
(Ubuntu 24.04).

This is evidence, not a diagnosis. Without credentials the runs stop at Google's
identifier page; the "Something went wrong" page the user saw comes later in the
flow (after the email), so no run reached it.

### WKWebView, direct: the user's path

The user's failing sign-in loaded accounts.google.com directly in a web tile on
macOS, so this is the run that matters most (`wkwebview-deny-direct.json`):

- Google's server put it in the `GeneralOAuthLite` flow (`continue` =
  `/signin/oauth/legacy/consent`, an extra "Developer info" heading), the flow
  headless Chrome gets; headful Chrome, WebView2 and WebKitGTK got
  `GeneralOAuthFlow` (`/signin/oauth/v3/consent`).
- The page reached the identifier page (`signin`); no error page, no failed
  request.
- WebAuthn: `isConditionalMediationAvailable()` is `false` (Chrome, WebView2:
  `true`), and a `credentials.get` for `google.com` is refused at once with
  `NotAllowedError` ("not allowed by the user agent or the platform in the
  current context").
- The late trap was in the page's world 0.6 s after the view first reported the
  URL (before that the document was still `about:blank`). From then on the page
  read `navigator.webdriver`, `platform`, `hardwareConcurrency`,
  `maxTouchPoints`, `screen.*`, `devicePixelRatio`, the time zone offset and
  `isSecureContext`, and asked `permissions.query({ name: "notifications" })`
  (rejected with a TypeError, as on the other engines); it made no request in
  its 10 s. The WebAuthn checks Chrome's trace shows ran before the trap was in.
- Bridges in its page world: `webkit.messageHandlers.__laufeyWebViewConsole` and
  `__laufeyWebViewContextMenu`, non-native `console.*` and `Clipboard.readText`.

**How far an anonymous run gets:** the identifier page, on every engine. Past it
Google needs an email; the account step, the challenge step
(`/v3/signin/challenge/*`, batchexecute calls) and the "Something went wrong"
view come after it, so the error view cannot appear in these runs. The
instrumented run above records exactly that stretch.

### Requests around the identifier page (timeline)

From the late trap (WebKit engines) and the CDP trap (Chrome), after each was
in:

| engine         | requests seen                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| Chrome headful | 2 × `sendBeacon play.google.com/log`, `POST /v3/signin/_/AccountsSignInUi/browserinfo` → 200 (91 bytes)    |
| WebView2       | 2 × `sendBeacon play.google.com/log` (and Google's conditional `credentials.get`, caught by the late trap) |
| WKWebView      | none in 10 s after the trap was in                                                                         |
| WebKitGTK      | 2 × `sendBeacon play.google.com/log`, `POST /v3/signin/_/AccountsSignInUi/browserinfo` → 200 (91 bytes)    |

No 4xx/5xx and no batchexecute error envelope in any of them.

### Verdicts

Every run reached Google's identifier page (verdict `signin`): no
`disallowed_useragent`, no "This browser or app may not be secure", no
`/signin/rejected`, no challenge, and no request that failed or answered 4xx/5xx
in the CDP runs' request logs.

| engine                    | direct, `deny` | direct, `same-view` | via popup, `deny`             | via popup, `same-view`                                  |
| ------------------------- | -------------- | ------------------- | ----------------------------- | ------------------------------------------------------- |
| Chrome headful / headless | signin         | (n/a)               | signin (a real popup)         | (n/a)                                                   |
| WebView2                  | signin         | signin              | signin (in the separate view) | the popup replaced the page during the click's evaluate |
| WKWebView                 | signin         | signin              | signin (in the separate view) | signin (the popup replaced the opener page)             |
| WebKitGTK                 | signin         | signin              | signin (in the separate view) | signin (the popup replaced the opener page)             |

### Google picks a different flow for some engines, before any page script runs

The authorize URL redirects to the identifier page with a `flowName` and a
`continue` URL chosen by Google's server, so from the first request alone (its
headers):

| engine              | `flowName`         | `continue`                     | headings                 |
| ------------------- | ------------------ | ------------------------------ | ------------------------ |
| Chrome headful      | `GeneralOAuthFlow` | `/signin/oauth/v3/consent`     | Sign in                  |
| Chrome **headless** | `GeneralOAuthLite` | `/signin/oauth/legacy/consent` | Sign in / Developer info |
| WebView2            | `GeneralOAuthFlow` | `/signin/oauth/v3/consent`     | Sign in                  |
| **WKWebView**       | `GeneralOAuthLite` | `/signin/oauth/legacy/consent` | Sign in / Developer info |
| WebKitGTK           | `GeneralOAuthFlow` | `/signin/oauth/v3/consent`     | Sign in                  |

WKWebView was put in the same "Lite" / legacy-consent flow as headless Chrome,
in every run and in both entries (direct and popup).

### What Google's page probes (Chrome headful, document-start trap)

154 distinct probes. The WebAuthn sequence, all from gstatic's
`boq-identity.AccountsSignInUi` script, on load:

1. `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()` →
   `false` (the runner)
2. `PublicKeyCredential.isConditionalMediationAvailable()` → `true` (called
   twice)
3. `navigator.credentials.get({ mediation: "conditional", signal, publicKey: { rpId: "google.com",
   timeout: 600000, extensions: [prf], challenge: 98 bytes } })`,
   left pending (passkey autofill)

plus `getOwnPropertyDescriptor` checks of
`PublicKeyCredential.getClientCapabilities`,
`parse{Creation,Request}OptionsFromJSON` and the `signal*` methods, and
`NavigatorUAData.getHighEntropyValues(["platform", "platformVersion", "architecture", "model",
"uaFullVersion"])`.
Other probed APIs: `navigator.userAgent`, `userAgentData` (brands, mobile),
`webdriver`, `cookieEnabled`, `credentials`, `mediaDevices.enumerateDevices()`,
`platform`, `doNotTrack`, `gpu`, `keyboard`, `screen.*`, window metrics,
`document.visibilityState` / `referrer`, a `matchMedia` resolution query, and
descriptor checks of `window.chrome` and `window.external`.

Headless Chrome recorded a subset of these in the same 10 s: no
`credentials.get`, no `getHighEntropyValues`, 8 requests against headful's 24.

### What each engine answers to what Google probed

The WebKit values are from the page's world (the nonce'd `<script>` ran on every
engine: `main.injection` = "with the page's nonce", through a Trusted Types
policy where the page enforces them).

| API (probed by Google)                            | Chrome                                                                                                      | WebView2                                              | WKWebView                                                                                                               | WebKitGTK                                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `PublicKeyCredential`                             | present                                                                                                     | present                                               | present                                                                                                                 | **missing**                                                               |
| `isUserVerifyingPlatformAuthenticatorAvailable()` | false                                                                                                       | false                                                 | false                                                                                                                   | missing                                                                   |
| `isConditionalMediationAvailable()`               | true                                                                                                        | true                                                  | **false**                                                                                                               | missing                                                                   |
| `getClientCapabilities()`                         | conditionalGet true, …                                                                                      | conditionalGet true, …                                | conditionalGet, hybridTransport, passkeyPlatformAuthenticator all **true**                                              | missing                                                                   |
| our `credentials.get` (conditional, google.com)   | "A request is already pending" (Google's)                                                                   | "A request is already pending" (Google's)             | **NotAllowedError**: "not allowed by the user agent or the platform in the current context" (8–36 ms)                   | n/a                                                                       |
| our `credentials.get` (modal)                     | "already pending"                                                                                           | "already pending"                                     | NotAllowedError: "The document is not focused."                                                                         | n/a                                                                       |
| `navigator.userAgent`                             | `… Chrome/158.0.0.0 Safari/537.36`                                                                          | `… Chrome/158 Safari/537.36 Edg/158.0.0.0`            | `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)`, **no `Version/… Safari/…`** | `… AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15` |
| `navigator.userAgentData.brands`                  | Chromium, Google Chrome                                                                                     | Microsoft Edge, Chromium, **Microsoft Edge WebView2** | missing                                                                                                                 | missing                                                                   |
| `navigator.webdriver`                             | true (the CDP launch)                                                                                       | false                                                 | false                                                                                                                   | false                                                                     |
| `navigator.vendor`                                | Google Inc.                                                                                                 | Google Inc.                                           | Apple Computer, Inc.                                                                                                    | Apple Computer, Inc.                                                      |
| `window.chrome` keys                              | loadTimes, csi, app, setSyncEncryptionKeys, setClientEncryptionKeys, addTrustedSyncEncryptionRecoveryMethod | loadTimes, csi, app, **webview**                      | missing                                                                                                                 | missing                                                                   |
| `window.external`                                 | [External]                                                                                                  | [External]                                            | missing                                                                                                                 | missing                                                                   |
| `navigator.gpu`, `keyboard`, `doNotTrack`         | present                                                                                                     | present                                               | missing                                                                                                                 | missing                                                                   |
| `window.outerWidth` × `outerHeight`               | 1000 × 760                                                                                                  | 1000 × 760                                            | **0 × 0**                                                                                                               | 1600 × 1000                                                               |
| `document.hasFocus()`                             | true                                                                                                        | false                                                 | false                                                                                                                   | false                                                                     |
| `Notification.permission`                         | default                                                                                                     | default                                               | default                                                                                                                 | default                                                                   |
| `document.hasStorageAccess()`                     | true                                                                                                        | true                                                  | true                                                                                                                    | true                                                                      |

### Bridges the runtime puts in the page's world

| tell                                                | Chrome | WebView2                                                    | WKWebView | WebKitGTK |
| --------------------------------------------------- | ------ | ----------------------------------------------------------- | --------- | --------- |
| `chrome.webview` (postMessage, addEventListener…)   | no     | **yes**, although Laufey sets `IsWebMessageEnabled = FALSE` | no        | no        |
| `webkit.messageHandlers.__laufeyWebViewConsole`     | no     | no                                                          | **yes**   | **yes**   |
| `webkit.messageHandlers.__laufeyWebViewContextMenu` | no     | no                                                          | **yes**   | no        |
| `console.log` native                                | yes    | yes                                                         | **no**    | **no**    |
| `Clipboard.prototype.readText` native               | yes    | yes                                                         | **no**    | yes       |

### Popups: what a "Sign in with Google" popup gets in a web tile

Denext 4.25's `allowPopups` takes only `"deny"`, `"same-view"` and `"browser"`
(`CreateWebViewOptions.allowPopups`), and Laufey's docs/webviews.md: "No second
view is ever created for a popup: the page's `window.open()` returns `null`."
There is no mode that keeps a popup as a child view with an opener, so a run
"with popups allowed" (as a browser does) is not possible on this runtime. The
web tiles use `deny` and open the refused URL in a tile of their own
(app/web-tile.tsx, `new-window`).

| run (popup entry)                  | `window.open` returned                  | `new-window`      | the sign-in loaded in                   | its `window.opener` | messages to the opener |
| ---------------------------------- | --------------------------------------- | ----------------- | --------------------------------------- | ------------------- | ---------------------- |
| Chrome (user gesture)              | a window                                | (n/a)             | the popup                               | **set**             | none (no sign-in)      |
| WebView2, `deny`                   | `null`                                  | `popup` + the URL | a separate view (tile)                  | `null`              | none                   |
| WKWebView, `deny`                  | `null`                                  | `popup` + the URL | a separate view (tile)                  | `null`              | none                   |
| WebKitGTK, `deny`                  | `null`                                  | `tab` + the URL   | a separate view (tile)                  | `null`              | none                   |
| WKWebView / WebKitGTK, `same-view` | `null`                                  | none              | the same view (the opener page is gone) | `null`              | none                   |
| WebView2, `same-view`              | (the page was replaced during the call) | none              | the same view                           | n/a                 | none                   |

Without a user gesture (Denext can't give one) a plain `window.open` from the
page returned `null` on every engine, Chrome included; in `deny` mode the view
still reported `new-window` for it.

### Facts per engine (from the runtimes' code and vendor docs, not from these runs)

| engine    | WebAuthn in web content                                                                                                                                                                                                                                | popups                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| WKWebView | Only RPs in the app's associated domains unless the app has `com.apple.developer.web-browser.public-key-credential`; with it, any RP; no other restriction applies (Denext's review). See [WebAuthn in each engine](#webauthn-in-each-engine-sources). | `deny` / `same-view` / `browser`; never a child view |
| WebView2  | On by default, through `webauthn.dll` (Windows Hello, security keys, phone); not disabled by any setting Laufey uses (Denext's review).                                                                                                                | same                                                 |
| WebKitGTK | None: not built (`ENABLE_WEB_AUTHN` off; WebKit bug [205350](https://bugs.webkit.org/show_bug.cgi?id=205350), as Denext's review cites it); `PublicKeyCredential` is missing (confirmed by the runs).                                                  | same                                                 |

### Likely tells, ranked by the evidence (hypotheses for the user to decide)

1. **WKWebView's user agent** has no `Version/… Safari/…` tokens, and Google's
   server put WKWebView in the same `GeneralOAuthLite` / legacy-consent flow as
   headless Chrome, before any script ran. Headful Chrome, WebView2 and
   WebKitGTK (whose UA has the Safari tokens) got `GeneralOAuthFlow`.
2. **WebAuthn on WKWebView**: `isConditionalMediationAvailable()` answers
   `false` (Chrome and WebView2: `true`) while `getClientCapabilities()` claims
   conditional get, hybrid and a platform authenticator; a `credentials.get` for
   `google.com` is refused with `NotAllowedError` at once. Google's page asks
   exactly these on load and starts a conditional `credentials.get` where
   allowed. Consistent with WebKit's rule for WKWebView without the browser
   entitlement.
3. **Popups lose their opener** in every engine: `window.open` returns `null`
   and the URL opens in a separate tile with `window.opener === null`. Any
   sign-in that ends by posting back to its opener (GIS / gapi.auth2 popup mode,
   as on third-party sites) cannot complete. For a sign-in started on
   accounts.google.com directly this does not apply.
4. **Bridge objects in the page's world**: `chrome.webview` on WebView2 (despite
   web messages off), `webkit.messageHandlers.__laufeyWebView*` and non-native
   `console.*` on WKWebView / WebKitGTK, and non-native `Clipboard.readText` on
   WKWebView.
5. **WebView2's own brand** in `navigator.userAgentData.brands` (and
   `Sec-CH-UA`): `"Microsoft Edge
   WebView2"`; and `window.chrome` without the
   `setSyncEncryptionKeys` family Chrome exposes on accounts.google.com.
6. **Window geometry on WKWebView**: `outerWidth` / `outerHeight` 0.
7. **No WebAuthn at all on WebKitGTK** (`PublicKeyCredential` missing): any
   passkey step fails there.

Not tells here: `navigator.webdriver` (false in every Qutty engine; true only in
the CDP-launched Chrome baseline), `Notification.permission`, storage access
(`hasStorageAccess()` true everywhere).

### Open items

- **The "Something went wrong" page itself**: it needs a real account (email
  entered, then the password / passkey step), which these runs never do. The
  trap records everything up to the identifier page; the next step is the
  [instrumented sign-in](#an-instrumented-sign-in-a-person-at-the-keyboard) on
  the user's MacBook, typed by the user (not done here: no credentials).
- **WebView2 under CDP did not come up**: the app process has
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` and
  `LAUFEY_INSPECTABLE=1`, but the `msedgewebview2.exe` browser process was
  started without the flag (its command line is in the record's
  `cdp diagnostics` note). WebView2's values above are therefore its page-world
  surface, not a document-start trace; Chrome's trace stands in for the probe
  list.
- **WebKit document-start trap**: needs a Denext option for page-world init
  scripts.
- **The local page's request headers** came back empty inside the desktop app (0
  requests logged while the page loaded); the user agents above come from
  `navigator.userAgent`.
- **WebKit views report the local page loaded while the document is still
  `about:blank`** (the opener log's `page` at the click): seen on WKWebView and
  WebKitGTK.
