import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  parseQuttyDeepLink,
  selectMobileReleaseLane,
  shouldUseMobileShell,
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
});

Deno.test("mobile project: Capacitor config, Fastlane lanes, Privacy manifest, and Fleet CI workflows", () => {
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

  const privacy = Deno.readTextFileSync(
    "mobile/ios/App/App/PrivacyInfo.xcprivacy",
  );
  assertStringIncludes(privacy, "<key>NSPrivacyTracking</key>");
  assertStringIncludes(privacy, "<false/>");

  const releaseYml = Deno.readTextFileSync(".github/workflows/release.yml");
  assertStringIncludes(releaseYml, "mobile_ios=macos-arm64@macos-15");
  assertStringIncludes(releaseYml, "mobile_android=linux-x64@ubuntu-24.04");
  assertStringIncludes(releaseYml, "mobile_ios:");
  assertStringIncludes(releaseYml, "mobile_android:");

  const mobileYml = Deno.readTextFileSync(
    ".github/workflows/mobile-release.yml",
  );
  assertStringIncludes(mobileYml, "pick-runners");
  assertStringIncludes(mobileYml, "ios=macos-arm64@macos-15");
  assertStringIncludes(mobileYml, "android=linux-x64@ubuntu-24.04");
  assertStringIncludes(mobileYml, "ota manifest out");
});
