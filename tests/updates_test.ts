import { assert, assertEquals } from "@std/assert";
import {
  buildUpdateActionPlan,
  compareVersion,
  countPendingUpdates,
  DENEXT_RELEASES_URL,
  FLEET_RELEASES_URL,
  parseDenextCliVersion,
  parseDenextRuntimeJson,
  parsePlistVersion,
  pickFleetReleaseAsset,
  QUTTY_RELEASES_URL,
  type UpdatesSnapshot,
} from "../lib/updates/types.ts";

Deno.test("compareVersion handles standard semver and Denext runtime pre-release suffixes numerically", () => {
  assertEquals(compareVersion("0.8.43", "0.8.44"), -1);
  assertEquals(compareVersion("v4.28.0", "4.28.0"), 0);
  assertEquals(compareVersion("0.2.4", "0.2.3"), 1);

  // Denext runtime versions: numeric suffix comparison (36 > 9, 44 > 36)
  assertEquals(compareVersion("3.0.0-denext.9", "3.0.0-denext.34"), -1);
  assertEquals(compareVersion("3.0.0-denext.34", "3.0.0-denext.36"), -1);
  assertEquals(
    compareVersion("denext-runtime-v3.0.0-denext.44", "3.0.0-denext.44"),
    0,
  );
});

Deno.test("parseDenextRuntimeJson detects independent runtime upgrades without a full Denext CLI release", () => {
  const sample = {
    runtime: { version: "3.0.0-denext.34" },
    bundled: { version: "3.0.0-denext.30" },
    channel: { state: "current", available: "3.0.0-denext.36" },
    revocation: { revoked: false },
  };
  const rt = parseDenextRuntimeJson(sample, "3.0.0-denext.44");
  assertEquals(rt.installed, "3.0.0-denext.34");
  assertEquals(rt.bundled, "3.0.0-denext.30");
  assertEquals(rt.channelAvailable, "3.0.0-denext.36");
  assertEquals(rt.latestPublished, "3.0.0-denext.44");
  assertEquals(rt.revoked, false);
  assertEquals(rt.upgradeAvailable, true);

  // Revoked runtime forces upgradeAvailable even if channel matches
  const revokedRt = parseDenextRuntimeJson({
    runtime: { version: "3.0.0-denext.36" },
    channel: { state: "current", available: "3.0.0-denext.36" },
    revocation: { revoked: true },
  });
  assertEquals(revokedRt.revoked, true);
  assertEquals(revokedRt.upgradeAvailable, true);

  // Project-pin runtime.error falls back to user's default runtime version cleanly
  const pinnedErrRt = parseDenextRuntimeJson({
    runtime: { error: "project pins newer runtime" },
    default: { version: "3.0.0-denext.34" },
    bundled: { version: "3.0.0-denext.30" },
    channel: { state: "current", available: "3.0.0-denext.36" },
  });
  assertEquals(pinnedErrRt.installed, "3.0.0-denext.34");
  assertEquals(pinnedErrRt.channelAvailable, "3.0.0-denext.36");
  assertEquals(pinnedErrRt.upgradeAvailable, true);

  // Newly published runtime under 24h dependency-age hold surfaces as opt-in heldVersion
  const heldRt = parseDenextRuntimeJson(
    {
      runtime: { version: "3.0.0-denext.59" },
      bundled: { version: "3.0.0-denext.59" },
      channel: { state: "current", available: null },
      revocation: { revoked: false },
    },
    "3.0.0-denext.68",
    "3.0.0-denext.68",
  );
  assertEquals(heldRt.installed, "3.0.0-denext.59");
  assertEquals(heldRt.upgradeAvailable, false);
  assertEquals(heldRt.heldVersion, "3.0.0-denext.68");

  // Already running the latest runtime clears heldVersion
  const currentRt = parseDenextRuntimeJson(
    {
      runtime: { version: "3.0.0-denext.68" },
      channel: { state: "current", available: null },
    },
    "3.0.0-denext.68",
    "3.0.0-denext.68",
  );
  assertEquals(currentRt.heldVersion, undefined);
});

Deno.test("parseDenextCliVersion, parsePlistVersion, and pickFleetReleaseAsset parse real outputs", () => {
  assertEquals(parseDenextCliVersion("denext 4.24.0 (binary)\n"), "4.24.0");
  assertEquals(
    parsePlistVersion(
      `<plist><dict><key>CFBundleShortVersionString</key><string>0.2.3</string></dict></plist>`,
    ),
    "0.2.3",
  );

  const assets = [
    {
      name: "Fleet-arm64-macos.dmg",
      browser_download_url:
        "https://github.com/Brainwires/fleet/releases/download/v0.2.3/Fleet-arm64-macos.dmg",
    },
    {
      name: "Fleet-x64.deb",
      browser_download_url:
        "https://github.com/Brainwires/fleet/releases/download/v0.2.3/Fleet-x64.deb",
    },
    {
      name: "SHA256SUMS",
      browser_download_url:
        "https://github.com/Brainwires/fleet/releases/download/v0.2.3/SHA256SUMS",
    },
  ];
  const mac = pickFleetReleaseAsset(assets, "darwin", "aarch64");
  assertEquals(mac.assetName, "Fleet-arm64-macos.dmg");
  assert(mac.checksumsUrl?.endsWith("SHA256SUMS"));

  const linux = pickFleetReleaseAsset(assets, "linux", "x86_64");
  assertEquals(linux.assetName, "Fleet-x64.deb");
});

Deno.test("buildUpdateActionPlan builds safe verified commands for Qutty, Denext CLI, Denext Runtime, and Fleet", () => {
  const snap: UpdatesSnapshot = {
    checkedAt: 1,
    os: "darwin",
    arch: "aarch64",
    qutty: {
      installedVersion: "0.8.43",
      latestVersion: "0.8.44",
      updateAvailable: true,
      releaseUrl: QUTTY_RELEASES_URL,
      viaHomebrew: true,
      hasBrew: true,
    },
    denext: {
      installed: true,
      binaryPath: "/Users/dev/.denext/bin/denext",
      installedVersion: "4.28.0",
      latestVersion: "4.28.0",
      updateAvailable: false,
      runtime: {
        installed: "3.0.0-denext.34",
        channelAvailable: "3.0.0-denext.36",
        revoked: false,
        upgradeAvailable: true,
      },
      releaseUrl: DENEXT_RELEASES_URL,
    },
    fleet: {
      installed: false,
      latestVersion: "0.2.3",
      latestTag: "v0.2.3",
      updateAvailable: false,
      releaseUrl: FLEET_RELEASES_URL,
      assetName: "Fleet-arm64-macos.dmg",
      assetUrl:
        "https://github.com/Brainwires/fleet/releases/download/v0.2.3/Fleet-arm64-macos.dmg",
      checksumsUrl:
        "https://github.com/Brainwires/fleet/releases/download/v0.2.3/SHA256SUMS",
    },
    pendingCount: 0,
  };

  // Pending count includes Qutty + independent Denext runtime upgrade (even though Denext CLI is current!)
  assertEquals(countPendingUpdates(snap), 2);

  const rtPlan = buildUpdateActionPlan("upgrade-denext-runtime", snap);
  assertEquals(
    rtPlan?.command,
    '"/Users/dev/.denext/bin/denext" runtime upgrade',
  );

  // Opt-in held runtime plan uses `runtime use <version>` and validates version syntax
  const heldSnap: UpdatesSnapshot = {
    ...snap,
    denext: {
      ...snap.denext,
      runtime: {
        installed: "3.0.0-denext.59",
        heldVersion: "3.0.0-denext.68",
        revoked: false,
        upgradeAvailable: false,
      },
    },
  };
  const heldPlan = buildUpdateActionPlan(
    "upgrade-denext-runtime-latest",
    heldSnap,
  );
  assertEquals(
    heldPlan?.command,
    '"/Users/dev/.denext/bin/denext" runtime use 3.0.0-denext.68',
  );
  const winHeldPlan = buildUpdateActionPlan(
    "upgrade-denext-runtime-latest",
    {
      ...heldSnap,
      os: "windows",
      denext: {
        ...heldSnap.denext,
        binaryPath: "C:\\Users\\dev\\.denext\\bin\\denext.exe",
      },
    },
  );
  assertEquals(
    winHeldPlan?.command,
    '& "C:\\Users\\dev\\.denext\\bin\\denext.exe" runtime use 3.0.0-denext.68',
  );
  const badHeldPlan = buildUpdateActionPlan("upgrade-denext-runtime-latest", {
    ...heldSnap,
    denext: {
      ...heldSnap.denext,
      runtime: { ...heldSnap.denext.runtime, heldVersion: "3.0.0;id" },
    },
  });
  assertEquals(badHeldPlan, null);

  // Older desktop backend fallback: uses latestPublished when heldVersion is omitted
  const legacyHeldPlan = buildUpdateActionPlan(
    "upgrade-denext-runtime-latest",
    {
      ...heldSnap,
      denext: {
        ...heldSnap.denext,
        runtime: {
          installed: "3.0.0-denext.59",
          latestPublished: "3.0.0-denext.68",
          revoked: false,
          upgradeAvailable: false,
        },
      },
    },
  );
  assertEquals(
    legacyHeldPlan?.command,
    '"/Users/dev/.denext/bin/denext" runtime use 3.0.0-denext.68',
  );

  const denextPlan = buildUpdateActionPlan("install-denext", snap);
  assertEquals(
    denextPlan?.command,
    "curl -fsSL https://denext.dev/install.sh | sh",
  );

  const quttyPlan = buildUpdateActionPlan("upgrade-qutty", snap);
  assertEquals(
    quttyPlan?.command,
    "brew update && brew upgrade --cask brainwires/tap/qutty",
  );

  const fleetPlan = buildUpdateActionPlan("install-fleet", snap);
  assert(fleetPlan?.command.includes("Fleet-arm64-macos.dmg"));
  assert(fleetPlan?.command.includes("shasum -a 256 -c"));
  assert(fleetPlan?.command.includes("codesign --verify --deep --strict"));
  assert(
    fleetPlan?.command.includes('{ hdiutil detach "$mnt" -quiet || true; }'),
  );
});

Deno.test("H12 + M26: updater rejects shell-metacharacter URLs, requires checksums, and quotes Windows PowerShell", () => {
  // Reject non-Brainwires and shell-metacharacter URLs in pickFleetReleaseAsset
  const malicious = [
    {
      name: "Fleet-arm64-macos.dmg",
      browser_download_url:
        "https://github.com/Brainwires/fleet/releases/download/v1/$(touch /tmp/pwn).dmg",
    },
    {
      name: "Fleet-arm64-macos.dmg",
      browser_download_url: "https://evil.example/Fleet-arm64-macos.dmg",
    },
    {
      name: "SHA256SUMS",
      browser_download_url:
        "https://github.com/Brainwires/fleet/releases/download/v1/SHA256SUMS;id",
    },
  ];
  assertEquals(pickFleetReleaseAsset(malicious, "darwin", "aarch64"), {});

  // Missing checksumsUrl refuses Fleet install plan
  const noChecksumsSnap: UpdatesSnapshot = {
    checkedAt: 1,
    os: "darwin",
    arch: "aarch64",
    qutty: {
      installedVersion: "0.8.43",
      latestVersion: "0.8.43",
      updateAvailable: false,
      releaseUrl: QUTTY_RELEASES_URL,
      viaHomebrew: false,
      hasBrew: false,
    },
    denext: {
      installed: true,
      binaryPath: "C:\\Users\\dev\\.denext\\bin\\denext.exe",
      installedVersion: "4.28.0",
      latestVersion: "4.28.0",
      updateAvailable: false,
      runtime: { revoked: false, upgradeAvailable: true },
      releaseUrl: DENEXT_RELEASES_URL,
    },
    fleet: {
      installed: false,
      latestVersion: "0.2.3",
      latestTag: "v0.2.3",
      updateAvailable: false,
      releaseUrl: FLEET_RELEASES_URL,
      assetName: "Fleet-arm64-macos.dmg",
      assetUrl:
        "https://github.com/Brainwires/fleet/releases/download/v0.2.3/Fleet-arm64-macos.dmg",
    },
    pendingCount: 1,
  };
  assertEquals(buildUpdateActionPlan("install-fleet", noChecksumsSnap), null);

  // Tampered assetUrl with shell metacharacters also refuses Fleet install plan
  const injectedSnap: UpdatesSnapshot = {
    ...noChecksumsSnap,
    fleet: {
      ...noChecksumsSnap.fleet,
      assetUrl:
        "https://github.com/Brainwires/fleet/releases/download/v0.2.3/Fleet$(id).dmg",
      checksumsUrl:
        "https://github.com/Brainwires/fleet/releases/download/v0.2.3/SHA256SUMS",
    },
  };
  assertEquals(buildUpdateActionPlan("install-fleet", injectedSnap), null);

  // Windows PowerShell upgrade-denext-runtime uses `& "..."` call operator
  const winSnap: UpdatesSnapshot = { ...noChecksumsSnap, os: "windows" };
  const winRt = buildUpdateActionPlan("upgrade-denext-runtime", winSnap);
  assertEquals(
    winRt?.command,
    '& "C:\\Users\\dev\\.denext\\bin\\denext.exe" runtime upgrade',
  );
});

Deno.test("signed app-update manifest merge, monotonic sequence, and ECDSA P-256 verification", async () => {
  const {
    mergeAndSignAppUpdates,
    QUTTY_APP_UPDATE_MANIFEST_URL,
    QUTTY_UI_OTA_FEED_URL,
    QUTTY_UPDATE_PUBLIC_KEY,
    signAppUpdateEnvelope,
    verifyAppUpdateEnvelope,
  } = await import("../lib/updates/config.ts");
  const { formatUpdateBadge, pickPrimaryUpdate } = await import(
    "../app/use-app-updater.ts"
  );
  const toB64 = (buf: ArrayBuffer) =>
    btoa(String.fromCharCode(...new Uint8Array(buf)));

  assert(
    QUTTY_APP_UPDATE_MANIFEST_URL.startsWith("https://updates.qutty.org/"),
  );
  assert(QUTTY_UI_OTA_FEED_URL.startsWith("https://updates.qutty.org/"));
  assert(QUTTY_UPDATE_PUBLIC_KEY.length > 60);

  // Generate an ephemeral P-256 keypair to test signing, merging, and tamper rejection.
  const kp = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const privBase64 = toB64(
    await crypto.subtle.exportKey("pkcs8", kp.privateKey),
  );
  const pubBase64 = toB64(await crypto.subtle.exportKey("spki", kp.publicKey));

  const armPayload = {
    schema: 1 as const,
    app: "org.qutty.Qutty",
    version: "1.0.0-beta.12",
    platforms: {
      "aarch64-apple-darwin-webview": {
        url:
          "https://github.com/Brainwires/qutty/releases/download/v1.0.0-beta.12/arm.tar.gz",
        sha256: "a".repeat(64),
        size: 1234,
        kind: "bundle" as const,
      },
    },
    publishedAt: "2026-12-24T00:00:00.000Z",
    expiresAt: "2027-03-24T00:00:00.000Z",
    sequence: 100,
  };
  const x64Payload = {
    ...armPayload,
    platforms: {
      "x86_64-apple-darwin-webview": {
        url:
          "https://github.com/Brainwires/qutty/releases/download/v1.0.0-beta.12/x64.tar.gz",
        sha256: "b".repeat(64),
        size: 5678,
        kind: "bundle" as const,
      },
    },
    sequence: 105,
  };

  const armEnv = await signAppUpdateEnvelope(armPayload, privBase64);
  const verifiedArm = await verifyAppUpdateEnvelope(armEnv, pubBase64);
  assertEquals(verifiedArm.version, "1.0.0-beta.12");

  const merged = await mergeAndSignAppUpdates({
    partials: [armPayload, x64Payload],
    privateKeyPem: privBase64,
    publicKey: pubBase64,
    previousSequence: 200,
    releaseNotes: "In-app updater + UI OTA",
    expiresInDays: 90,
    now: new Date("2026-12-24T12:00:00.000Z"),
  });
  assertEquals(
    Object.keys(merged.payload.platforms).sort(),
    ["aarch64-apple-darwin-webview", "x86_64-apple-darwin-webview"],
  );
  assert(merged.payload.sequence > 200);
  assertEquals(merged.payload.releaseNotes, "In-app updater + UI OTA");
  const verifiedMerged = await verifyAppUpdateEnvelope(
    merged.envelope,
    pubBase64,
  );
  assertEquals(verifiedMerged.sequence, merged.payload.sequence);

  // Tampered payload fails verification.
  let threw = false;
  try {
    await verifyAppUpdateEnvelope(
      {
        ...merged.envelope,
        signed: merged.envelope.signed.replace("beta.12", "beta.99"),
      },
      pubBase64,
    );
  } catch {
    threw = true;
  }
  assert(threw, "tampered envelope must be rejected");

  // UI helper selection prefers full app over UI overlay.
  const uiUp = {
    target: "ui" as const,
    version: "abcdef123456",
    required: false,
    notes: null,
  };
  const appUp = {
    target: "app" as const,
    version: "1.0.0-beta.12",
    required: false,
    notes: "Hi",
  };
  assertEquals(pickPrimaryUpdate([uiUp, appUp]), appUp);
  assertEquals(formatUpdateBadge(appUp), "v1.0.0-beta.12");
  assertEquals(formatUpdateBadge(uiUp), "UI update (abcdef12)");
});

Deno.test("resolveRelaunchSpec builds safe detached relaunch commands per OS and skips dev deno", async () => {
  const { resolveRelaunchSpec } = await import("../desktop/updates.ts");

  // Bare deno dev invocations must not spawn a stray deno process.
  assertEquals(
    resolveRelaunchSpec("darwin", "/opt/homebrew/bin/deno", {}, 123),
    null,
  );
  assertEquals(
    resolveRelaunchSpec("windows", "C:\\deno\\deno.exe", {}, 123),
    null,
  );
  assertEquals(resolveRelaunchSpec("darwin", "", {}, 123), null);
  assertEquals(
    resolveRelaunchSpec(
      "darwin",
      "/Applications/Qutty.app/Contents/MacOS/laufey_webview",
      {},
      0,
    ),
    null,
  );

  // macOS .app bundle resolves to /usr/bin/open on the .app bundle path.
  const mac = resolveRelaunchSpec(
    "darwin",
    "/Applications/Qutty.app/Contents/MacOS/laufey_webview",
    {},
    4242,
  );
  assert(mac !== null);
  assertEquals(mac.cmd, "/bin/sh");
  assertEquals(mac.args[3], "4242");
  assertEquals(mac.args[4], "/Applications/Qutty.app");

  // Linux AppImage prefers APPIMAGE over mounted tmp execPath.
  const linuxAppImage = resolveRelaunchSpec(
    "linux",
    "/tmp/.mount_QuttyXYZ/usr/bin/laufey_webview",
    { APPIMAGE: "/home/user/Apps/Qutty.AppImage" },
    777,
  );
  assert(linuxAppImage !== null);
  assertEquals(linuxAppImage.cmd, "/bin/sh");
  assertEquals(linuxAppImage.args[3], "777");
  assertEquals(linuxAppImage.args[4], "/home/user/Apps/Qutty.AppImage");

  // Windows uses cmd.exe start on the packaged executable.
  const win = resolveRelaunchSpec(
    "windows",
    "C:\\Program Files\\Qutty\\Qutty.exe",
    {},
    999,
  );
  assert(win !== null);
  assertEquals(win.cmd, "cmd.exe");
  assert(win.args[1].includes("C:\\Program Files\\Qutty\\Qutty.exe"));
});
