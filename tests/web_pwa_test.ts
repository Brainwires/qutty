// Unit tests for Qutty PWA install support (`lib/web/pwa.ts`, `desktop/pwa.ts`,
// and `app://apps` URL normalization in `lib/web/url.ts`).

import { assert, assertEquals } from "@std/assert";
import {
  buildFallbackPwaCandidate,
  buildLinuxPwaDesktopEntry,
  buildMacPwaInfoPlist,
  buildMacPwaLauncherScript,
  decodePngDataUrl,
  extractPwaLaunchId,
  findInstalledPwaForUrl,
  type InstalledPwa,
  isInstallablePwaManifest,
  isPwaWindowKey,
  parsePwaProbeResult,
  PWA_LAUNCH_ARG_PREFIX,
  pwaIdFromScope,
  pwaWindowKey,
  pwaWindowUrl,
  safePwaFilename,
  sanitizeInstalledPwa,
  wrapPngAsIco,
} from "../lib/web/pwa.ts";
import {
  APPS_PAGE,
  isAppsPage,
  isLocalPage,
  normalizeAppUrl,
  webTitle,
} from "../lib/web/url.ts";
import { PwaService } from "../desktop/pwa.ts";

// Minimal valid 1x1 PNG header + IHDR chunk (33 bytes) for ICO/data URL tests.
const TINY_PNG = new Uint8Array([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0x00,
  0x00,
  0x00,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52,
  0x00,
  0x00,
  0x01,
  0x00, // width = 256
  0x00,
  0x00,
  0x01,
  0x00, // height = 256
  0x08,
  0x06,
  0x00,
  0x00,
  0x00,
  0x5c,
  0x72,
  0xa8,
  0x66,
]);

function toPngDataUrl(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `data:image/png;base64,${btoa(bin)}`;
}

Deno.test("pwa: parsePwaProbeResult validates manifest, enforces same-origin start_url & scope, and sanitizes colors", () => {
  const iconDataUrl = toPngDataUrl(TINY_PNG);
  const candidate = parsePwaProbeResult(
    {
      hasManifest: true,
      manifestUrl: "https://music.youtube.com/manifest.webmanifest",
      name: "YouTube Music",
      fullName: "YouTube Music Web Player",
      startUrl: "https://music.youtube.com/?source=pwa",
      scope: "https://music.youtube.com/",
      display: "standalone",
      themeColor: "#030303",
      backgroundColor: "javascript:alert(1)",
      iconUrl: "https://music.youtube.com/img/favicon_144.png",
      iconDataUrl,
    },
    "https://music.youtube.com/watch?v=abc",
    "Song - YouTube Music",
  );
  assert(candidate !== null);
  assertEquals(candidate.hasManifest, true);
  assertEquals(isInstallablePwaManifest(candidate), true);
  assertEquals(candidate.name, "YouTube Music");
  assertEquals(candidate.fullName, "YouTube Music Web Player");
  assertEquals(candidate.startUrl, "https://music.youtube.com/?source=pwa");
  assertEquals(candidate.scope, "https://music.youtube.com/");
  assertEquals(candidate.themeColor, "#030303");
  assertEquals(candidate.backgroundColor, undefined);
  assertEquals(candidate.iconDataUrl, iconDataUrl);
  assertEquals(candidate.host, "music.youtube.com");

  // Cross-origin start_url & scope from a malicious manifest are rejected back to page origin.
  const cross = parsePwaProbeResult(
    {
      hasManifest: true,
      manifestUrl: "https://evil.example/manifest.json",
      name: "Spoof",
      startUrl: "https://evil.example/phish",
      scope: "https://evil.example/",
    },
    "https://app.example/dashboard",
  );
  assert(cross !== null);
  assertEquals(cross.origin, "https://app.example");
  assertEquals(cross.startUrl, "https://app.example/dashboard");
  assertEquals(cross.scope, "https://app.example/");
});

Deno.test("pwa: fallback candidate for generic pages is not auto-marked as manifest-installable", () => {
  const fallback = buildFallbackPwaCandidate(
    "https://news.ycombinator.com/",
    "Hacker News",
  );
  assert(fallback !== null);
  assertEquals(fallback.hasManifest, false);
  assertEquals(isInstallablePwaManifest(fallback), false);
  assertEquals(fallback.name, "Hacker News");
  assertEquals(fallback.scope, "https://news.ycombinator.com/");
});

Deno.test("pwa: findInstalledPwaForUrl matches longest same-origin scope", () => {
  const rootApp: InstalledPwa = {
    id: "example-root",
    name: "Example",
    startUrl: "https://example.com/",
    scope: "https://example.com/",
    origin: "https://example.com",
    host: "example.com",
    display: "standalone",
    profile: "default",
    installedAt: 1,
    lastLaunchedAt: null,
  };
  const docsApp: InstalledPwa = {
    ...rootApp,
    id: "example-docs",
    name: "Example Docs",
    startUrl: "https://example.com/docs/",
    scope: "https://example.com/docs/",
  };
  assertEquals(
    findInstalledPwaForUrl([rootApp, docsApp], "https://example.com/docs/intro")
      ?.id,
    "example-docs",
  );
  assertEquals(
    findInstalledPwaForUrl([rootApp, docsApp], "https://example.com/blog")?.id,
    "example-root",
  );
  assertEquals(
    findInstalledPwaForUrl([rootApp, docsApp], "https://other.com/docs/intro"),
    null,
  );
});

Deno.test("pwa: routing, CLI argv extraction, and filename sanitization", () => {
  const id = pwaIdFromScope("https://music.youtube.com/");
  assert(id.startsWith("music-youtube-com-"));
  assertEquals(pwaWindowUrl(id), `/pwa?id=${id}`);
  assertEquals(pwaWindowKey(id), `pwa:${id}`);
  assertEquals(isPwaWindowKey(pwaWindowKey(id)), true);
  assertEquals(isPwaWindowKey("main"), false);
  assertEquals(
    extractPwaLaunchId(["--foo", `${PWA_LAUNCH_ARG_PREFIX}${id}`, "bar"]),
    id,
  );
  assertEquals(extractPwaLaunchId(["--qutty-pwa=../evil"]), null);
  assertEquals(
    safePwaFilename('YouTube / Music: "Live"*?'),
    "YouTube Music Live",
  );
});

Deno.test("pwa: macOS Info.plist, launch script, Linux .desktop, and Windows .ico builders", () => {
  const pwa = {
    id: "music-youtube-com-abc1234",
    name: 'YouTube & "Music"',
    startUrl: "https://music.youtube.com/",
  };
  const plist = buildMacPwaInfoPlist(pwa);
  assert(plist.includes("<string>YouTube &amp; &quot;Music&quot;</string>"));
  assert(
    plist.includes(
      "<string>org.qutty.Qutty.pwa.music-youtube-com-abc1234</string>",
    ),
  );
  assert(plist.includes("<string>launch</string>"));

  const launch = buildMacPwaLauncherScript(
    pwa,
    "/Applications/Qutty.app",
    "/Users/test/.config/qutty/pwa-launch.json",
  );
  assert(launch.startsWith("#!/bin/sh\n"));
  assert(launch.includes("--qutty-pwa=music-youtube-com-abc1234"));
  assert(launch.includes("/Applications/Qutty.app"));

  const desktop = buildLinuxPwaDesktopEntry(
    pwa,
    "/usr/bin/qutty",
    "/home/test/.local/share/icons/hicolor/256x256/apps/qutty-pwa-music.png",
  );
  assert(
    desktop.includes(
      "Exec=/usr/bin/qutty --qutty-pwa=music-youtube-com-abc1234",
    ),
  );
  assert(desktop.includes("StartupWMClass=org.qutty.Qutty"));

  const decoded = decodePngDataUrl(toPngDataUrl(TINY_PNG));
  assert(decoded !== null);
  assertEquals(decoded.length, TINY_PNG.length);
  const ico = wrapPngAsIco(decoded);
  assert(ico !== null);
  assertEquals(ico.length, 22 + TINY_PNG.length);
  assertEquals(ico[2], 1); // ICO type
  assertEquals(ico[6], 0); // 256 encoded as 0 per ICO spec
  assertEquals(ico[7], 0);
});

Deno.test("pwa: app://apps URL normalization and title", () => {
  assertEquals(normalizeAppUrl("app://apps"), APPS_PAGE);
  assertEquals(normalizeAppUrl("chrome://apps"), APPS_PAGE);
  assertEquals(normalizeAppUrl("qutty://apps/"), APPS_PAGE);
  assertEquals(isAppsPage(APPS_PAGE), true);
  assertEquals(isLocalPage(APPS_PAGE), true);
  assertEquals(webTitle({ url: APPS_PAGE }), "Installed Apps");
  assertEquals(sanitizeInstalledPwa({ id: "bad/../id" }), null);
});

Deno.test("pwa: PwaService installs, persists, launches, and uninstalls cleanly", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-pwa-test-" });
  try {
    const emitted: InstalledPwa[][] = [];
    const opened: string[] = [];
    const svc = new PwaService({
      appSupportDir: dir,
      emit: (apps) => emitted.push(apps),
      openWindow: (pwa) => {
        opened.push(pwa.id);
        return true;
      },
    });
    assertEquals(await svc.list(), []);

    const installed = await svc.install({
      name: "YouTube Music",
      startUrl: "https://music.youtube.com/",
      themeColor: "#030303",
      iconDataUrl: toPngDataUrl(TINY_PNG),
      createOsShortcut: false,
      openAfterInstall: true,
    });
    assertEquals(installed.name, "YouTube Music");
    assertEquals(opened, [installed.id]);
    assertEquals(emitted.length, 1);

    // Reload from disk in a fresh service instance to verify persistence.
    const svc2 = new PwaService({
      appSupportDir: dir,
      emit: () => {},
      openWindow: (pwa) => {
        opened.push(`reloaded:${pwa.id}`);
        return true;
      },
    });
    const loaded = await svc2.list();
    assertEquals(loaded.length, 1);
    assertEquals(loaded[0].id, installed.id);
    assertEquals(loaded[0].themeColor, "#030303");

    assertEquals(await svc2.launch(installed.id), true);
    assertEquals(opened[1], `reloaded:${installed.id}`);

    assertEquals(await svc2.uninstall(installed.id), true);
    assertEquals(await svc2.list(), []);
    assertEquals(await svc2.get(installed.id), null);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});
