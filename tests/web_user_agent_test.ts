// A macOS web tile's user agent (lib/web/user-agent.ts): Safari's version from its Info.plist,
// the OS-version fallback, and the composed string, which only a bare WKWebView user agent gets.

import { assertEquals } from "@std/assert";
import {
  FALLBACK_SAFARI_VERSION,
  parseSafariVersion,
  plistString,
  resolveSafariVersion,
  SAFARI_INFO_PLIST,
  safariVersionForMacOS,
  SYSTEM_VERSION_PLIST,
  webTileUserAgent,
} from "../lib/web/user-agent.ts";

const WKWEBVIEW =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";

const plist = (entries: Record<string, string>) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleIdentifier</key>
\t<string>com.apple.Safari</string>
${
    Object.entries(entries).map(([k, v]) =>
      `\t<key>${k}</key>\n\t<string>${v}</string>`
    ).join("\n")
  }
\t<key>CFBundleVersion</key>
\t<string>21622.2.11.11.9</string>
</dict>
</plist>
`;

Deno.test("user agent: Safari's version from its Info.plist, as major.minor", () => {
  assertEquals(
    parseSafariVersion(plist({ CFBundleShortVersionString: "26.1" })),
    "26.1",
  );
  assertEquals(
    parseSafariVersion(plist({ CFBundleShortVersionString: "18.3.1" })),
    "18.3",
  );
  assertEquals(
    parseSafariVersion(plist({ CFBundleShortVersionString: "27" })),
    "27.0",
  );
  assertEquals(
    parseSafariVersion(plist({ CFBundleShortVersionString: " 17.6 " })),
    "17.6",
  );
});

Deno.test("user agent: an Info.plist without a sane version gives none", () => {
  assertEquals(parseSafariVersion(plist({})), undefined);
  assertEquals(parseSafariVersion(""), undefined);
  assertEquals(
    parseSafariVersion(plist({ CFBundleShortVersionString: "beta" })),
    undefined,
  );
  assertEquals(
    parseSafariVersion(plist({ CFBundleShortVersionString: "18.x" })),
    undefined,
  );
  assertEquals(
    parseSafariVersion(plist({ CFBundleShortVersionString: "1234.5" })),
    undefined,
  );
  // The bundle version is not the short version.
  assertEquals(
    plistString(plist({}), "CFBundleVersion"),
    "21622.2.11.11.9",
  );
});

Deno.test("user agent: the Safari a macOS release ships with", () => {
  assertEquals(safariVersionForMacOS("26.1"), "26.1");
  assertEquals(safariVersionForMacOS("27.2.1"), "27.2");
  assertEquals(safariVersionForMacOS("15.7.2"), "18.0");
  assertEquals(safariVersionForMacOS("14.6"), "17.0");
  assertEquals(safariVersionForMacOS("11.0.1"), "14.0");
  assertEquals(safariVersionForMacOS("10.15.7"), undefined);
  assertEquals(safariVersionForMacOS("nope"), undefined);
});

Deno.test("user agent: Safari's plist first, then the OS's version, then the fallback", () => {
  const files = (map: Record<string, string>) => (path: string) => map[path];
  assertEquals(
    resolveSafariVersion(files({
      [SAFARI_INFO_PLIST]: plist({ CFBundleShortVersionString: "26.2" }),
      [SYSTEM_VERSION_PLIST]: plist({ ProductVersion: "15.7" }),
    })),
    "26.2",
  );
  // No Safari (or an unreadable plist): the OS's version.
  assertEquals(
    resolveSafariVersion(files({
      [SYSTEM_VERSION_PLIST]: plist({ ProductVersion: "15.7" }),
    })),
    "18.0",
  );
  assertEquals(
    resolveSafariVersion(files({
      [SAFARI_INFO_PLIST]: "garbage",
      [SYSTEM_VERSION_PLIST]: plist({ ProductVersion: "26.0.1" }),
    })),
    "26.0",
  );
  // Neither: the fixed fallback.
  assertEquals(resolveSafariVersion(files({})), FALLBACK_SAFARI_VERSION);
  assertEquals(
    resolveSafariVersion(files({
      [SYSTEM_VERSION_PLIST]: plist({ ProductVersion: "10.14" }),
    })),
    FALLBACK_SAFARI_VERSION,
  );
});

Deno.test("user agent: WKWebView's gets Safari's tokens", () => {
  assertEquals(
    webTileUserAgent(WKWEBVIEW, "26.1"),
    `${WKWEBVIEW} Version/26.1 Safari/605.1.15`,
  );
  assertEquals(
    webTileUserAgent(`${WKWEBVIEW} `, "18.3"),
    `${WKWEBVIEW} Version/18.3 Safari/605.1.15`,
  );
});

Deno.test("user agent: every other engine keeps its own", () => {
  // WebKitGTK already sends the tokens.
  assertEquals(
    webTileUserAgent(
      "Mozilla/5.0 (X11; Ubuntu; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15",
      "26.1",
    ),
    undefined,
  );
  // WebView2 (Edge).
  assertEquals(
    webTileUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
      "26.1",
    ),
    undefined,
  );
  // CEF on macOS.
  assertEquals(
    webTileUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
      "26.1",
    ),
    undefined,
  );
  // Safari itself, or a WKWebView whose app already names itself.
  assertEquals(
    webTileUserAgent(`${WKWEBVIEW} Version/26.1 Safari/605.1.15`, "26.1"),
    undefined,
  );
  assertEquals(webTileUserAgent(`${WKWEBVIEW} MyApp/1.0`, "26.1"), undefined);
  // An iPhone's WebKit is not the Mac's.
  assertEquals(
    webTileUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)",
      "26.1",
    ),
    undefined,
  );
  assertEquals(webTileUserAgent("", "26.1"), undefined);
});

Deno.test("user agent: a Safari version that is not major.minor changes nothing", () => {
  assertEquals(webTileUserAgent(WKWEBVIEW, ""), undefined);
  assertEquals(webTileUserAgent(WKWEBVIEW, "26"), undefined);
  assertEquals(webTileUserAgent(WKWEBVIEW, "26.1.2"), undefined);
  assertEquals(webTileUserAgent(WKWEBVIEW, "26.1 Evil/1"), undefined);
});
