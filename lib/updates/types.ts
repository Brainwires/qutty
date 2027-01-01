// Brainwires Install & Update Manager types, version comparisons, parsers, and verified command builders.
// Covers Qutty itself, Denext CLI + independent Denext Runtime upgrades (`denext runtime upgrade`),
// and Fleet (macOS/Linux/Windows).

import { INSTALL_SCRIPT } from "../install.ts";
import type { AgentProfile } from "../ssh-ui.ts";

export type UpdateOs = "darwin" | "linux" | "windows";

export interface DenextRuntimeStatus {
  /** Currently active Denext runtime version (e.g. `3.0.0-denext.34`). */
  installed?: string;
  /** Runtime version bundled with the installed Denext binary (e.g. `3.0.0-denext.30`). */
  bundled?: string;
  /** Newest runtime offered by Denext's signed runtime channel (e.g. `3.0.0-denext.36`). */
  channelAvailable?: string;
  /**
   * Newer runtime already published on the signed channel (or GitHub) that is still inside
   * Denext's 24-hour dependency-age hold and can be installed immediately via `denext runtime use`.
   */
  heldVersion?: string;
  /** Latest published `denext-runtime-v*` release from `Brainwires/deno` (fallback/informational). */
  latestPublished?: string;
  /** Whether the installed runtime is marked revoked by the signed revocation list. */
  revoked: boolean;
  /** Channel state reported by `denext runtime version --json` (`current`, `stale`, etc.). */
  channelState?: string;
  /** True when `denext runtime upgrade` can upgrade the runtime without a full Denext release. */
  upgradeAvailable: boolean;
}

export interface QuttyUpdateStatus {
  installedVersion: string;
  latestVersion?: string;
  updateAvailable: boolean;
  releaseUrl: string;
  /** Detected macOS Homebrew cask install (`brew upgrade --cask brainwires/tap/qutty`). */
  viaHomebrew: boolean;
  hasBrew: boolean;
}

export interface DenextUpdateStatus {
  installed: boolean;
  binaryPath?: string;
  installedVersion?: string;
  latestVersion?: string;
  /** True when a newer full Denext CLI release exists. */
  updateAvailable: boolean;
  /** Independent Denext runtime status (can upgrade via `denext runtime upgrade` without a CLI release). */
  runtime: DenextRuntimeStatus;
  releaseUrl: string;
}

export interface FleetUpdateStatus {
  installed: boolean;
  installedPath?: string;
  installedVersion?: string;
  latestVersion?: string;
  latestTag?: string;
  updateAvailable: boolean;
  releaseUrl: string;
  /** Matching platform release asset URL if published on the latest release. */
  assetUrl?: string;
  assetName?: string;
  checksumsUrl?: string;
}

export interface UpdatesSnapshot {
  checkedAt: number;
  os: UpdateOs;
  arch: string;
  qutty: QuttyUpdateStatus;
  denext: DenextUpdateStatus;
  fleet: FleetUpdateStatus;
  /** Total pending upgrades across Qutty, Denext CLI, Denext Runtime, and Fleet. */
  pendingCount: number;
  /** Non-fatal network/check note if offline or rate-limited. */
  note?: string;
}

export type UpdateActionKind =
  | "upgrade-qutty"
  | "install-denext"
  | "upgrade-denext-cli"
  | "upgrade-denext-runtime"
  | "upgrade-denext-runtime-latest"
  | "install-fleet"
  | "upgrade-fleet";

export interface UpdateActionPlan {
  kind: UpdateActionKind;
  label: string;
  shell: "sh" | "powershell";
  command: string;
  /** Fallback web URL if no automated command is available on this OS/arch. */
  fallbackUrl?: string;
}

export const QUTTY_RELEASES_URL =
  "https://github.com/Brainwires/qutty/releases/latest";
export const DENEXT_RELEASES_URL =
  "https://github.com/Brainwires/denext/releases/latest";
export const FLEET_RELEASES_URL =
  "https://github.com/Brainwires/fleet/releases/latest";

const SAFE_TAG_RE = /^v?[0-9A-Za-z._-]+$/;
const SAFE_RUNTIME_VER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?$/;
const SAFE_BIN_PATH_RE = /^[A-Za-z0-9_./:\\ -]+$/;
const SAFE_FLEET_ASSET_URL_RE =
  /^https:\/\/github\.com\/Brainwires\/fleet\/releases\/download\/[A-Za-z0-9._/-]+$/;
const SAFE_ASSET_NAME_RE = /^[A-Za-z0-9._-]+$/;

function isSafeFleetDownloadUrl(url: string | undefined): url is string {
  return typeof url === "string" &&
    SAFE_FLEET_ASSET_URL_RE.test(url) &&
    !url.includes("..");
}

function isSafeAssetName(name: string | undefined): name is string {
  return typeof name === "string" &&
    SAFE_ASSET_NAME_RE.test(name) &&
    !name.includes("..");
}

function shSingleQuote(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

/**
 * Compare two versions supporting standard semver (`0.8.44`, `v4.28.0`) AND Denext runtime
 * tags (`3.0.0-denext.34` vs `3.0.0-denext.44`, `denext-runtime-v3.0.0-denext.44`).
 * Returns -1 if `a < b`, 0 if equal, 1 if `a > b`.
 */
export function compareVersion(a: string, b: string): -1 | 0 | 1 {
  const norm = (s: string) =>
    s.trim().replace(/^denext-runtime-v?/i, "").replace(/^v/i, "");
  const [aCore, aPre = ""] = norm(a).split("-", 2);
  const [bCore, bPre = ""] = norm(b).split("-", 2);

  const aNums = aCore.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const bNums = bCore.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(aNums.length, bNums.length);
  for (let i = 0; i < len; i++) {
    const x = aNums[i] ?? 0;
    const y = bNums[i] ?? 0;
    if (x < y) return -1;
    if (x > y) return 1;
  }

  if (aPre === bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;

  const aParts = aPre.split(".");
  const bParts = bPre.split(".");
  const pLen = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < pLen; i++) {
    const x = aParts[i] ?? "";
    const y = bParts[i] ?? "";
    const xNum = /^\d+$/.test(x) ? Number.parseInt(x, 10) : null;
    const yNum = /^\d+$/.test(y) ? Number.parseInt(y, 10) : null;
    if (xNum !== null && yNum !== null) {
      if (xNum < yNum) return -1;
      if (xNum > yNum) return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** Extract clean version from `denext --version` output (e.g. `denext 4.24.0 (binary)` → `4.24.0`). */
export function parseDenextCliVersion(output: string): string | undefined {
  const m = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/.exec(output);
  return m ? m[1] : undefined;
}

/** Parse `denext runtime version --json` output into `DenextRuntimeStatus`. */
export function parseDenextRuntimeJson(
  raw: unknown,
  latestPublished?: string,
  channelHeld?: string,
): DenextRuntimeStatus {
  const base: DenextRuntimeStatus = {
    revoked: false,
    upgradeAvailable: false,
    ...(latestPublished ? { latestPublished } : {}),
  };
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  const rt = (r.runtime && typeof r.runtime === "object")
    ? r.runtime as Record<string, unknown>
    : undefined;
  const def = (r.default && typeof r.default === "object")
    ? r.default as Record<string, unknown>
    : undefined;
  const bun = (r.bundled && typeof r.bundled === "object")
    ? r.bundled as Record<string, unknown>
    : undefined;
  const ch = (r.channel && typeof r.channel === "object")
    ? r.channel as Record<string, unknown>
    : undefined;
  const rev = (r.revocation && typeof r.revocation === "object")
    ? r.revocation as Record<string, unknown>
    : undefined;

  const installed = typeof rt?.version === "string" && rt.version.trim()
    ? rt.version.trim()
    : typeof def?.version === "string" && def.version.trim()
    ? def.version.trim()
    : typeof bun?.version === "string" && bun.version.trim()
    ? bun.version.trim()
    : undefined;
  const bundled = typeof bun?.version === "string" && bun.version.trim()
    ? bun.version.trim()
    : undefined;
  const channelAvailable =
    typeof ch?.available === "string" && ch.available.trim()
      ? ch.available.trim()
      : undefined;
  const channelState = typeof ch?.state === "string" ? ch.state : undefined;
  const revoked = rev?.revoked === true;

  const upgradeAvailable = revoked ||
    Boolean(
      installed && channelAvailable &&
        compareVersion(installed, channelAvailable) < 0,
    );

  const rawHeld = typeof channelHeld === "string" && channelHeld.trim()
    ? channelHeld.trim()
    : typeof ch?.held === "string" && ch.held.trim()
    ? ch.held.trim()
    : latestPublished?.trim();
  const heldCandidate = rawHeld && SAFE_RUNTIME_VER_RE.test(rawHeld)
    ? rawHeld
    : undefined;
  const heldVersion = heldCandidate && installed &&
      compareVersion(installed, heldCandidate) < 0 &&
      (!channelAvailable || compareVersion(channelAvailable, heldCandidate) < 0)
    ? heldCandidate
    : undefined;

  return {
    ...(installed ? { installed } : {}),
    ...(bundled ? { bundled } : {}),
    ...(channelAvailable ? { channelAvailable } : {}),
    ...(heldVersion ? { heldVersion } : {}),
    ...(latestPublished ? { latestPublished } : {}),
    ...(channelState ? { channelState } : {}),
    revoked,
    upgradeAvailable,
  };
}

/** Parse macOS `Info.plist` XML for `CFBundleShortVersionString`. */
export function parsePlistVersion(plistXml: string): string | undefined {
  const m =
    /<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/
      .exec(plistXml);
  return m ? m[1].trim() : undefined;
}

/** Pick the matching Fleet release asset for `(os, arch)`. */
export function pickFleetReleaseAsset(
  assets: readonly { name: string; browser_download_url: string }[],
  os: UpdateOs,
  arch: string,
): { assetName?: string; assetUrl?: string; checksumsUrl?: string } {
  const rawChecksumsUrl = assets.find((a) => a.name === "SHA256SUMS")
    ?.browser_download_url;
  const checksumsUrl = isSafeFleetDownloadUrl(rawChecksumsUrl)
    ? rawChecksumsUrl
    : undefined;
  const isArm = arch === "aarch64" || arch === "arm64";
  const want = os === "darwin"
    ? (isArm
      ? ["Fleet-arm64-macos.dmg", "Fleet-x64-macos.dmg"]
      : ["Fleet-x64-macos.dmg"])
    : os === "linux"
    ? ["Fleet-x64.deb", "Fleet-x64-linux.tar.gz"]
    : ["Fleet-x64-windows.zip"];

  for (const name of want) {
    const found = assets.find((a) => a.name === name);
    if (found && isSafeFleetDownloadUrl(found.browser_download_url)) {
      return {
        assetName: found.name,
        assetUrl: found.browser_download_url,
        ...(checksumsUrl ? { checksumsUrl } : {}),
      };
    }
  }
  return checksumsUrl ? { checksumsUrl } : {};
}

/** Compute the total count of actionable updates in a snapshot. */
export function countPendingUpdates(snap: {
  qutty: QuttyUpdateStatus;
  denext: DenextUpdateStatus;
  fleet: FleetUpdateStatus;
}): number {
  let n = 0;
  if (snap.qutty.updateAvailable) n++;
  if (snap.denext.installed && snap.denext.updateAvailable) n++;
  if (snap.denext.installed && snap.denext.runtime.upgradeAvailable) n++;
  if (snap.fleet.installed && snap.fleet.updateAvailable) n++;
  return n;
}

/**
 * Resolve a newly published Denext runtime that is newer than the installed runtime (and newer
 * than `channelAvailable`, if any) so the UI can offer an opt-in `denext runtime use <version>`
 * upgrade even during the 24-hour dependency-age hold or when talking to an older desktop backend.
 */
export function resolveHeldDenextRuntime(
  runtime: Pick<
    DenextRuntimeStatus,
    "installed" | "channelAvailable" | "heldVersion" | "latestPublished"
  >,
): string | undefined {
  const installed = runtime.installed?.trim();
  if (!installed) return undefined;
  const candidate = runtime.heldVersion?.trim() ||
    runtime.latestPublished?.trim();
  if (!candidate || !SAFE_RUNTIME_VER_RE.test(candidate)) return undefined;
  if (compareVersion(installed, candidate) >= 0) return undefined;
  if (
    runtime.channelAvailable &&
    compareVersion(runtime.channelAvailable, candidate) >= 0
  ) {
    return undefined;
  }
  return candidate;
}

/** Build a safe, transparent terminal command plan for a Brainwires install or upgrade action. */
export function buildUpdateActionPlan(
  kind: UpdateActionKind,
  snap: UpdatesSnapshot,
): UpdateActionPlan | null {
  const { os } = snap;
  if (kind === "install-denext" || kind === "upgrade-denext-cli") {
    const label = kind === "install-denext"
      ? "Install Denext"
      : "Upgrade Denext CLI & Runtime";
    return os === "windows"
      ? {
        kind,
        label,
        shell: "powershell",
        command: "irm https://denext.dev/install.ps1 | iex",
        fallbackUrl: DENEXT_RELEASES_URL,
      }
      : {
        kind,
        label,
        shell: "sh",
        command: "curl -fsSL https://denext.dev/install.sh | sh",
        fallbackUrl: DENEXT_RELEASES_URL,
      };
  }

  if (kind === "upgrade-denext-runtime") {
    const hasSafeBin = Boolean(
      snap.denext.binaryPath && SAFE_BIN_PATH_RE.test(snap.denext.binaryPath),
    );
    const command = os === "windows"
      ? (hasSafeBin
        ? `& "${snap.denext.binaryPath}" runtime upgrade`
        : "denext runtime upgrade")
      : (hasSafeBin
        ? `"${snap.denext.binaryPath}" runtime upgrade`
        : "denext runtime upgrade");
    return {
      kind,
      label: "Upgrade Denext Runtime",
      shell: os === "windows" ? "powershell" : "sh",
      command,
      fallbackUrl: DENEXT_RELEASES_URL,
    };
  }

  if (kind === "upgrade-denext-runtime-latest") {
    const target = resolveHeldDenextRuntime(snap.denext.runtime);
    if (!target) return null;
    const hasSafeBin = Boolean(
      snap.denext.binaryPath && SAFE_BIN_PATH_RE.test(snap.denext.binaryPath),
    );
    const command = os === "windows"
      ? (hasSafeBin
        ? `& "${snap.denext.binaryPath}" runtime use ${target}`
        : `denext runtime use ${target}`)
      : (hasSafeBin
        ? `"${snap.denext.binaryPath}" runtime use ${target}`
        : `denext runtime use ${target}`);
    return {
      kind,
      label: `Use Denext Runtime ${target}`,
      shell: os === "windows" ? "powershell" : "sh",
      command,
      fallbackUrl: DENEXT_RELEASES_URL,
    };
  }

  if (kind === "upgrade-qutty") {
    if (os === "darwin" && snap.qutty.hasBrew) {
      return {
        kind,
        label: "Upgrade Qutty (Homebrew)",
        shell: "sh",
        command: snap.qutty.viaHomebrew
          ? "brew update && brew upgrade --cask brainwires/tap/qutty"
          : "brew tap brainwires/tap && brew install --cask brainwires/tap/qutty",
        fallbackUrl: snap.qutty.releaseUrl,
      };
    }
    return null;
  }

  if (kind === "install-fleet" || kind === "upgrade-fleet") {
    const label = kind === "install-fleet" ? "Install Fleet" : "Upgrade Fleet";
    const tag = snap.fleet.latestTag;
    const assetUrl = snap.fleet.assetUrl;
    const assetName = snap.fleet.assetName;
    const checksumsUrl = snap.fleet.checksumsUrl;
    // Refuse unverified binary installs: require both a validated GitHub release asset URL
    // and a validated SHA256SUMS URL from Brainwires/fleet.
    if (
      !isSafeFleetDownloadUrl(assetUrl) ||
      !isSafeFleetDownloadUrl(checksumsUrl) ||
      !isSafeAssetName(assetName)
    ) {
      return null;
    }
    const grepPat = shSingleQuote(`  ${assetName.replaceAll(".", "\\.")}$`);
    if (
      os === "darwin" && assetName.endsWith(".dmg") &&
      tag && SAFE_TAG_RE.test(tag)
    ) {
      const destDir = snap.fleet.installedPath?.startsWith("/Applications/")
        ? "/Applications"
        : "$HOME/Applications";
      const cmd = [
        'tmp="$(mktemp -d)"',
        `curl -fsSL -o "$tmp/${assetName}" ${shSingleQuote(assetUrl)}`,
        `curl -fsSL -o "$tmp/SHA256SUMS" ${shSingleQuote(checksumsUrl)}`,
        `(cd "$tmp" && grep ${grepPat} SHA256SUMS | shasum -a 256 -c -)`,
        `mnt="$tmp/mnt"`,
        `mkdir -p "$mnt"`,
        `hdiutil attach "$tmp/${assetName}" -mountpoint "$mnt" -nobrowse -quiet`,
        `cp -R "$mnt/Fleet.app" "$tmp/Fleet.app"`,
        `{ hdiutil detach "$mnt" -quiet || true; }`,
        `codesign --verify --deep --strict "$tmp/Fleet.app"`,
        `mkdir -p "${destDir}"`,
        `rm -rf "${destDir}/Fleet.app"`,
        `mv "$tmp/Fleet.app" "${destDir}/Fleet.app"`,
        `rm -rf "$tmp"`,
        `open "${destDir}/Fleet.app"`,
      ].join(" && ");
      return {
        kind,
        label,
        shell: "sh",
        command: cmd,
        fallbackUrl: snap.fleet.releaseUrl,
      };
    }
    if (os === "linux" && assetName.endsWith(".deb")) {
      const cmd = [
        'tmp="$(mktemp -d)"',
        `curl -fsSL -o "$tmp/${assetName}" ${shSingleQuote(assetUrl)}`,
        `curl -fsSL -o "$tmp/SHA256SUMS" ${shSingleQuote(checksumsUrl)}`,
        `(cd "$tmp" && grep ${grepPat} SHA256SUMS | sha256sum -c -)`,
        `sudo apt install -y "$tmp/${assetName}"`,
        `rm -rf "$tmp"`,
      ].join(" && ");
      return {
        kind,
        label,
        shell: "sh",
        command: cmd,
        fallbackUrl: snap.fleet.releaseUrl,
      };
    }
    return null;
  }

  return null;
}

/** Build a visible Qutty host terminal profile to run an `UpdateActionPlan`. */
export function updateActionProfile(plan: UpdateActionPlan): AgentProfile {
  const base = {
    kind: "agent" as const,
    name: plan.label.toLowerCase(),
    label: plan.label,
    plain: true,
    sandbox: false,
  };
  return plan.shell === "powershell"
    ? {
      ...base,
      program: "powershell",
      args: ["-NoProfile", "-Command", plan.command],
    }
    : {
      ...base,
      program: "/bin/sh",
      args: ["-c", INSTALL_SCRIPT, "qutty-update", plan.command, plan.label],
    };
}
