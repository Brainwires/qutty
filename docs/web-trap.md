# The web API trap: what Google's sign-in sees in a web tile

Diagnostics only. Nothing here changes what a web tile does: no shims, no
spoofing. The trap records what Google's OAuth sign-in page touches and what
each engine answers, so the fixes can be decided from data.

## How to run it

CI, opt-in (normal CI never loads Google): dispatch `ci.yml` with
`web_trap: true`. Four jobs run on GitHub's images (never the self-hosted
pools), and a report job puts every table below into the run's summary:

| job                      | engine                        | how probes are caught                                                 |
| ------------------------ | ----------------------------- | --------------------------------------------------------------------- |
| Web API trap (wkwebview) | WKWebView, `macos-15`         | snapshot after the page settled (see [Limits](#limits))               |
| Web API trap (webview2)  | WebView2, `windows-2025`      | trap at document start in every frame, over CDP, plus the request log |
| Web API trap (webkitgtk) | WebKitGTK, `ubuntu-24.04`     | snapshot, under `xvfb-run`                                            |
| Web API trap (Chrome)    | Chrome stable, `ubuntu-24.04` | trap over CDP, headless (`--headless=new`) and headful (`xvfb-run`)   |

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

- **WKWebView and WebKitGTK get no document-start trap.** Denext 4.25 has no
  init-script option for a web view, and `evaluate` runs in an isolated world
  (`laufey-webview`) that sees none of the page's globals. For these engines the
  record is the surface after load, in the isolated world and in the page's
  world (a `<script>` carrying the page's CSP nonce; whether Google's CSP and
  Trusted Types let it run is in the record as `main.injection`), and the URLs
  the view went through. The list of what Google probes comes from the Chromium
  runs; the WebKit columns give each engine's answer to the same APIs. A
  document-start trap there needs a Denext option for init scripts in the page
  world (WKUserScript / `webkit_user_content_manager_add_script` already exist
  in Laufey for its own shims).
- No request log for the WebKit engines (no network observation in Denext); the
  headers recorded are those sent to the local page.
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

To be filled from the CI run's report (below).
