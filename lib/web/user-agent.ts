/**
 * The user agent of a macOS web tile: the standard WebKit browser identity, as Safari and other
 * WebKit browsers (Orion) send it. Pure and client-safe.
 *
 * WKWebView's own user agent is `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)
 * AppleWebKit/605.1.15 (KHTML, like Gecko)`: no `Version/… Safari/…` tokens, which a WebKit browser
 * adds through `applicationNameForUserAgent`. Google puts that bare string in its Lite sign-in
 * flow (docs/web-trap.md). A web tile on macOS appends `Version/<Safari major.minor>
 * Safari/605.1.15` to it (Denext's `createWebView` `userAgent`, WKWebView's `customUserAgent`), with
 * the version of the Safari installed on the Mac. Nothing else of the engine's identity changes.
 *
 * Windows (WebView2's Edge identity) and Linux (WebKitGTK, which sends the Safari tokens itself)
 * are left alone: {@linkcode webTileUserAgent} answers `undefined` for any user agent that is not a
 * bare macOS WebKit one.
 *
 * @module
 */

/** The `Safari/` token every WebKit browser on macOS sends (frozen, as `AppleWebKit/` is). */
const SAFARI_WEBKIT_TOKEN = "605.1.15";

/** The Safari version when neither Safari's nor the OS's version can be read. */
export const FALLBACK_SAFARI_VERSION = "26.0";

/** Safari's bundle, whose `CFBundleShortVersionString` is its version. */
export const SAFARI_INFO_PLIST = "/Applications/Safari.app/Contents/Info.plist";

/** The OS's version (`ProductVersion`). */
export const SYSTEM_VERSION_PLIST =
  "/System/Library/CoreServices/SystemVersion.plist";

/** `<major>.<minor>` of a dotted version (`18.3.1` → `18.3`, `26` → `26.0`), else `undefined`. */
function majorMinor(version: string | undefined): string | undefined {
  const m = /^(\d{1,3})(?:\.(\d{1,3}))?(?:\.\d{1,4})*$/.exec(
    version?.trim() ?? "",
  );
  return m ? `${Number(m[1])}.${Number(m[2] ?? 0)}` : undefined;
}

/** The string value of `key` in an XML property list, if it has one. */
export function plistString(xml: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(
    `<key>\\s*${escaped}\\s*</key>\\s*<string>([^<]*)</string>`,
  ).exec(xml);
  return m?.[1];
}

/** Safari's version (`<major>.<minor>`) from its `Info.plist`, if it is there and sane. */
export function parseSafariVersion(infoPlist: string): string | undefined {
  return majorMinor(plistString(infoPlist, "CFBundleShortVersionString"));
}

/**
 * The Safari version a macOS release ships with (`ProductVersion`): Safari 26 and later share the
 * OS's version, macOS 11 to 15 shipped Safari 14 to 18. `undefined` for anything older or not a
 * version.
 */
export function safariVersionForMacOS(
  productVersion: string,
): string | undefined {
  const v = majorMinor(productVersion);
  if (!v) return undefined;
  const major = Number(v.split(".")[0]);
  if (major >= 26) return v;
  if (major >= 11 && major <= 15) return `${major + 3}.0`;
  return undefined;
}

/**
 * The Safari version for the user agent, from `read` (a file's text, `undefined` when it cannot
 * be read): Safari's `Info.plist`, else the OS's version mapped to its Safari, else
 * {@linkcode FALLBACK_SAFARI_VERSION}.
 */
export function resolveSafariVersion(
  read: (path: string) => string | undefined,
): string {
  const safari = read(SAFARI_INFO_PLIST);
  const fromSafari = safari === undefined
    ? undefined
    : parseSafariVersion(safari);
  if (fromSafari) return fromSafari;
  const system = read(SYSTEM_VERSION_PLIST);
  const product = system === undefined
    ? undefined
    : plistString(system, "ProductVersion");
  return (product && safariVersionForMacOS(product)) ??
    FALLBACK_SAFARI_VERSION;
}

/** A bare macOS WebKit user agent: WKWebView's, with nothing after `(KHTML, like Gecko)`. */
const BARE_MAC_WEBKIT =
  /^Mozilla\/5\.0 \(Macintosh; [^()]*\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\)$/;

/**
 * The user agent a web tile sends: `engineUserAgent` (the engine's own, as the app's page sees it)
 * with `Version/<safariVersion> Safari/605.1.15` appended when it is a bare macOS WebKit one;
 * `undefined` (keep the engine's own) for any other engine, an already complete user agent, or a
 * Safari version that is not `<major>.<minor>`.
 */
export function webTileUserAgent(
  engineUserAgent: string,
  safariVersion: string,
): string | undefined {
  const ua = engineUserAgent.trim();
  if (!BARE_MAC_WEBKIT.test(ua)) return undefined;
  if (!/^\d{1,3}\.\d{1,3}$/.test(safariVersion)) return undefined;
  return `${ua} Version/${safariVersion} Safari/${SAFARI_WEBKIT_TOKEN}`;
}
