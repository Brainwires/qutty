import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  isValidMobilePeerEndpoint,
  parseQuttyDeepLink,
  redactPeerEndpoint,
  sanitizePeersForStorage,
  selectMobileReleaseLane,
  shouldUseMobileShell,
  verifyMobileBiometric,
} from "../lib/mobile/runtime.ts";

Deno.test("mobile runtime: shell gating, release lane selection, and deep-link parsing", () => {
  // Desktop web / packaged desktop never opens the mobile shell unless ?mobile=1 is requested.
  assertEquals(shouldUseMobileShell({ platform: "web", search: "" }), false);
  assertEquals(
    shouldUseMobileShell({ platform: "web", search: "?mobile=1" }),
    true,
  );
  assertEquals(shouldUseMobileShell({ platform: "ios", search: "" }), true);
  assertEquals(shouldUseMobileShell({ platform: "android", search: "" }), true);
  assertEquals(
    shouldUseMobileShell({
      platform: "ios",
      search: "",
      preferDesktopWorkspace: true,
    }),
    false,
  );

  // Tag → Fastlane lane routing
  assertEquals(selectMobileReleaseLane("v1.0.0-beta.3"), "beta");
  assertEquals(selectMobileReleaseLane("1.0.0-alpha.1"), "beta");
  assertEquals(selectMobileReleaseLane("v1.0.0-rc.1"), "beta");
  assertEquals(selectMobileReleaseLane("v1.0.0"), "release");
  assertEquals(selectMobileReleaseLane("1.2.3"), "release");

  // Deep-link parsing (QR pairing, universal remote links, agent focus)
  const pair = parseQuttyDeepLink(
    "qutty://pair?relay=wss://relay.qutty.org&room=abc123&secret=topsecret&host=Mac-mini",
  );
  assertEquals(pair.kind, "pair");
  assertEquals(pair.relayUrl, "wss://relay.qutty.org");
  assertEquals(pair.roomId, "abc123");
  assertEquals(pair.secret, "topsecret");
  assertEquals(pair.host, "Mac-mini");

  const universal = parseQuttyDeepLink(
    "https://qutty.org/remote?host=prod-box&tile=t4",
  );
  assertEquals(universal.kind, "remote");
  assertEquals(universal.host, "prod-box");
  assertEquals(universal.tileId, "t4");

  const agent = parseQuttyDeepLink("qutty://agent?tile=claude-7");
  assertEquals(agent.kind, "agent");
  assertEquals(agent.tileId, "claude-7");

  assertEquals(parseQuttyDeepLink("not a url").kind, "unknown");

  // Strict deep-link origin, protocol & relay validation
  assertEquals(
    parseQuttyDeepLink(
      "https://evil.example/pair?relay=wss://relay.qutty.org&room=a&secret=b",
    ).kind,
    "unknown",
  );
  assertEquals(
    parseQuttyDeepLink("http://qutty.org/remote?host=prod-box").kind,
    "unknown",
  );
  assertEquals(
    parseQuttyDeepLink("https://qutty.org.evil.com/remote?host=prod-box").kind,
    "unknown",
  );
  assertEquals(
    parseQuttyDeepLink("https://user:pass@qutty.org/remote?host=prod-box").kind,
    "unknown",
  );
  assertEquals(
    parseQuttyDeepLink("https://qutty.org:8443/remote?host=prod-box").kind,
    "unknown",
  );
  assertEquals(parseQuttyDeepLink("javascript:alert(1)").kind, "unknown");
  assertEquals(
    parseQuttyDeepLink(
      "qutty://pair?relay=http://evil.example&room=a&secret=b",
    ).kind,
    "unknown",
  );
  assertEquals(
    parseQuttyDeepLink(
      "qutty://pair?relay=ws://evil.example&room=a&secret=b",
    ).kind,
    "unknown",
  );
  assertEquals(
    parseQuttyDeepLink(
      "qutty://pair?relay=ws://192.168.1.5:8789&room=a&secret=b",
    ).kind,
    "pair",
  );
});

Deno.test("mobile runtime: fail-closed biometrics", async () => {
  // Web / non-native always fails closed
  assertEquals(await verifyMobileBiometric("Unlock"), false);
  assertEquals(
    await verifyMobileBiometric("Unlock", {
      detectPlatform: () => "web",
      checkAvailable: () => Promise.resolve({ available: true }),
      authenticate: () => Promise.resolve(),
    }),
    false,
  );

  // Native shell with biometrics unavailable fails closed
  assertEquals(
    await verifyMobileBiometric("Unlock", {
      detectPlatform: () => "ios",
      checkAvailable: () => Promise.resolve({ available: false }),
      authenticate: () => Promise.resolve(),
    }),
    false,
  );

  // Native shell when availability probe throws fails closed
  assertEquals(
    await verifyMobileBiometric("Unlock", {
      detectPlatform: () => "android",
      checkAvailable: () => Promise.reject(new Error("plugin error")),
      authenticate: () => Promise.resolve(),
    }),
    false,
  );

  // Native shell when user cancels / auth rejects fails closed
  assertEquals(
    await verifyMobileBiometric("Unlock", {
      detectPlatform: () => "ios",
      checkAvailable: () => Promise.resolve({ available: true }),
      authenticate: () => Promise.reject(new Error("cancelled")),
    }),
    false,
  );

  // Native shell when available and authenticate resolves succeeds
  assertEquals(
    await verifyMobileBiometric("Unlock", {
      detectPlatform: () => "ios",
      checkAvailable: () => Promise.resolve({ available: true }),
      authenticate: () => Promise.resolve(),
    }),
    true,
  );
});

Deno.test("mobile runtime: strict peer endpoint validation and secret redaction", () => {
  assertEquals(isValidMobilePeerEndpoint("wss://relay.qutty.org"), true);
  assertEquals(isValidMobilePeerEndpoint("ws://192.168.1.10:8789"), true);
  assertEquals(isValidMobilePeerEndpoint("mac-mini.tail123.ts.net"), true);
  assertEquals(isValidMobilePeerEndpoint("studio.local:8789"), true);
  assertEquals(isValidMobilePeerEndpoint("192.168.1.42"), true);

  assertEquals(isValidMobilePeerEndpoint(""), false);
  assertEquals(isValidMobilePeerEndpoint(".."), false);
  assertEquals(isValidMobilePeerEndpoint("foo.bar/../../etc"), false);
  assertEquals(isValidMobilePeerEndpoint("http://evil.example"), false);
  assertEquals(isValidMobilePeerEndpoint("ws://public.example"), false);
  assertEquals(isValidMobilePeerEndpoint("javascript:alert(1).x"), false);
  assertEquals(isValidMobilePeerEndpoint("host.local:99999"), false);
  assertEquals(isValidMobilePeerEndpoint("999.1.2.3"), false);

  const redacted = redactPeerEndpoint(
    "wss://user:pass@relay.qutty.org/ws?room=r1&secret=s3cr3t&token=tok1",
  );
  assertEquals(redacted.sanitized, "wss://relay.qutty.org/ws?room=r1");
  assertEquals(typeof redacted.secret, "string");
  assertStringIncludes(redacted.secret!, "s3cr3t");

  const { peers: cleaned, extractedSecrets } = sanitizePeersForStorage([
    {
      id: "peer-1",
      name: "Mac",
      os: "macos",
      endpoint: "wss://relay.qutty.org/?secret=my-bearer-token",
      transport: "webrtc-rtci",
      online: true,
      isLeader: true,
      lastSeenAt: 1,
      tiles: [],
    },
  ]);
  assertEquals(cleaned[0].endpoint, "wss://relay.qutty.org/");
  assertEquals(extractedSecrets.length, 1);
  assertEquals(extractedSecrets[0].peerId, "peer-1");
  assertEquals(extractedSecrets[0].secret, "my-bearer-token");
});

Deno.test("mobile project: Capacitor config, Fastlane lanes, Privacy manifest, and hardened CI workflows", () => {
  const cap = JSON.parse(
    Deno.readTextFileSync("mobile/capacitor.config.json"),
  );
  assertEquals(cap.appId, "org.qutty.Qutty");
  assertEquals(cap.appName, "Qutty");
  assertEquals(cap.webDir, "../out");
  assertEquals(cap.android.allowMixedContent, false);

  const appfile = Deno.readTextFileSync("mobile/fastlane/Appfile");
  assertStringIncludes(appfile, 'app_identifier("org.qutty.Qutty")');
  assertStringIncludes(appfile, 'package_name("org.qutty.Qutty")');

  const fastfile = Deno.readTextFileSync("mobile/fastlane/Fastfile");
  assertStringIncludes(fastfile, "platform :ios");
  assertStringIncludes(fastfile, "platform :android");
  assertStringIncludes(fastfile, "upload_to_testflight");
  assertStringIncludes(fastfile, "upload_to_play_store");
  assertStringIncludes(fastfile, "asc_key_is_base64?");

  const infoPlist = Deno.readTextFileSync("mobile/ios/App/App/Info.plist");
  assertStringIncludes(infoPlist, "<key>DenextOtaOrigins</key>");
  assertStringIncludes(infoPlist, "<string>https://qutty.org</string>");

  const manifest = Deno.readTextFileSync(
    "mobile/android/app/src/main/AndroidManifest.xml",
  );
  assertStringIncludes(manifest, 'android:allowBackup="false"');
  assertStringIncludes(manifest, 'android:usesCleartextTraffic="false"');
  assertStringIncludes(
    manifest,
    'android:name="dev.denext.ota.ORIGINS" android:value="https://qutty.org"',
  );

  const stringsXml = Deno.readTextFileSync(
    "mobile/android/app/src/main/res/values/strings.xml",
  );
  assertStringIncludes(
    stringsXml,
    '<string name="custom_url_scheme">qutty</string>',
  );

  const gradleProps = Deno.readTextFileSync(
    "mobile/android/gradle/wrapper/gradle-wrapper.properties",
  );
  assertStringIncludes(gradleProps, "distributionSha256Sum=");

  const privacy = Deno.readTextFileSync(
    "mobile/ios/App/App/PrivacyInfo.xcprivacy",
  );
  assertStringIncludes(privacy, "<key>NSPrivacyTracking</key>");
  assertStringIncludes(privacy, "<false/>");

  const releaseYml = Deno.readTextFileSync(".github/workflows/release.yml");
  assertStringIncludes(releaseYml, "mobile_android=linux-x64@ubuntu-24.04");
  assertStringIncludes(releaseYml, "mobile_ios:");
  assertStringIncludes(releaseYml, "mobile_android:");
  assertStringIncludes(releaseYml, "npm ci --no-audit --no-fund");
  assertStringIncludes(releaseYml, "--lock ../deno.lock --frozen");

  const mobileYml = Deno.readTextFileSync(
    ".github/workflows/mobile-release.yml",
  );
  assertStringIncludes(mobileYml, "pick-runners");
  assertStringIncludes(mobileYml, "runs-on: macos-15");
  assertStringIncludes(mobileYml, "android=linux-x64@ubuntu-24.04");
  assertStringIncludes(mobileYml, "ota manifest");
  assertStringIncludes(mobileYml, '--platform "$PLATFORM"');
  assertStringIncludes(mobileYml, "npm ci --no-audit --no-fund");
});
