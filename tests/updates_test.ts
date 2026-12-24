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
