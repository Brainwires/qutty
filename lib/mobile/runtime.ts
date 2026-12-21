// Qutty Mobile runtime & Capacitor bridge helpers (iOS + Android).
//
// Pure helpers are safe in Deno tests and SSR; native Capacitor calls gracefully no-op on
// desktop and regular web browsers so Qutty's desktop app is completely unaffected.

import {
  applyUiUpdate,
  authenticateBiometric,
  haptic,
  hideSplash,
  isBiometricAvailable,
  isNativeShell,
  nativePlatform,
  onBack,
  onDeepLink,
  otaBooted,
  otaStatus,
  prepareUiUpdate,
  setSystemBars,
} from "denext/mobile";

export type MobilePlatform = "ios" | "android" | "web";

export interface QuttyMobileDeepLink {
  kind: "pair" | "remote" | "agent" | "unknown";
  relayUrl?: string;
  roomId?: string;
  secret?: string;
  host?: string;
  tileId?: string;
  rawUrl: string;
}

export interface MobileOtaInfo {
  supported: boolean;
  runningVersion?: string;
  pendingVersion?: string;
  updateAvailable: boolean;
  notes?: string;
  required?: boolean;
  error?: string;
}

/** Detect whether the current host is a native iOS/Android Capacitor shell. */
export function detectMobilePlatform(): MobilePlatform {
  try {
    if (!isNativeShell()) return "web";
    const p = nativePlatform();
    if (p === "ios" || p === "android") return p;
    return "web";
  } catch {
    return "web";
  }
}

/**
 * Determine whether Qutty should open in the touch-first Mobile Shell:
 * - Always true inside native iOS / Android Capacitor shells (unless user toggled full desktop view)
 * - True when previewed explicitly with `?mobile=1`
 * - Always false on desktop macOS / Linux / Windows builds
 */
export function shouldUseMobileShell(opts?: {
  platform?: MobilePlatform;
  search?: string;
  preferDesktopWorkspace?: boolean;
}): boolean {
  if (opts?.preferDesktopWorkspace) return false;
  const search = opts?.search ??
    (typeof location !== "undefined" ? location.search : "");
  if (new URLSearchParams(search).get("mobile") === "1") return true;
  const platform = opts?.platform ?? detectMobilePlatform();
  return platform === "ios" || platform === "android";
}

/**
 * Choose the Fastlane store lane for a git release tag:
 * - Pre-release tags (`v1.0.0-beta.3`, `v1.0.0-alpha.1`, `v1.0.0-rc.1`) → `"beta"`
 *   (TestFlight on iOS, Play Internal track on Android)
 * - Stable tags (`v1.0.0`) → `"release"` (App Store / Play Production)
 */
export function selectMobileReleaseLane(
  tagOrVersion: string,
): "beta" | "release" {
  const clean = tagOrVersion.trim().replace(/^v/i, "");
  return clean.includes("-") ? "beta" : "release";
}

/**
 * Parse a Qutty deep link (`qutty://pair?...`, `qutty://remote?...`, `https://qutty.org/remote?...`)
 * received from a QR scan, universal link, or share sheet.
 */
export function parseQuttyDeepLink(rawUrl: string): QuttyMobileDeepLink {
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    const isCustom = u.protocol === "qutty:";
    const action = isCustom
      ? (u.hostname || u.pathname.replace(/^\/+/, "")).toLowerCase()
      : u.pathname.replace(/^\/+/, "").split("/")[0]?.toLowerCase() ?? "";
    const relayUrl = u.searchParams.get("relay") ?? undefined;
    const roomId = u.searchParams.get("room") ?? undefined;
    const secret = u.searchParams.get("secret") ?? undefined;
    const host = u.searchParams.get("host") ?? undefined;
    const tileId = u.searchParams.get("tile") ?? undefined;

    if (action === "pair" || (roomId && secret)) {
      return { kind: "pair", relayUrl, roomId, secret, host, rawUrl: trimmed };
    }
    if (action === "remote" || host) {
      return {
        kind: "remote",
        relayUrl,
        roomId,
        host,
        tileId,
        rawUrl: trimmed,
      };
    }
    if (action === "agent" || tileId) {
      return { kind: "agent", tileId, host, rawUrl: trimmed };
    }
    return { kind: "unknown", rawUrl: trimmed };
  } catch {
    return { kind: "unknown", rawUrl: trimmed };
  }
}

/** Boot native mobile chrome (dark status bar, OTA boot confirm, hide splash, deep links & back). */
export function initMobileShellRuntime(opts: {
  onDeepLinkUrl?: (link: QuttyMobileDeepLink) => void;
  onAndroidBack?: () => boolean;
}): () => void {
  const cleanups: Array<() => void> = [];
  const platform = detectMobilePlatform();
  if (platform === "web") return () => {};

  void setSystemBars({ style: "dark" }).catch(() => {});
  void otaBooted().catch(() => {});
  void hideSplash().catch(() => {});

  if (opts.onDeepLinkUrl) {
    try {
      const off = onDeepLink((ev) => {
        opts.onDeepLinkUrl?.(parseQuttyDeepLink(ev.url));
      });
      if (typeof off === "function") cleanups.push(off);
    } catch { /* ignore outside native shell */ }
  }

  if (platform === "android" && opts.onAndroidBack) {
    try {
      const off = onBack(() => {
        opts.onAndroidBack?.();
      });
      if (typeof off === "function") cleanups.push(off);
    } catch { /* ignore */ }
  }

  return () => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch { /* ignore */ }
    }
  };
}

/** Light tactile feedback on iOS / Android (no-op on web/desktop). */
export function mobileHaptic(
  kind: "light" | "medium" | "selection" | "success" = "light",
): void {
  if (detectMobilePlatform() === "web") return;
  try {
    void haptic(kind);
  } catch { /* ignore */ }
}

/** Read current Denext OTA status and optionally stage an OTA update from `baseUrl`. */
export async function inspectMobileOta(
  baseUrl?: string,
): Promise<MobileOtaInfo> {
  if (detectMobilePlatform() === "web") {
    return { supported: false, updateAvailable: false };
  }
  try {
    const status = await otaStatus();
    const info: MobileOtaInfo = {
      supported: status !== null,
      runningVersion: status?.current ?? status?.bundled ?? undefined,
      pendingVersion: status?.staged ?? status?.pending ?? undefined,
      updateAvailable: Boolean(status?.staged),
    };
    if (baseUrl?.trim()) {
      const prep = await prepareUiUpdate({ baseUrl: baseUrl.trim() });
      if (prep.kind === "ready") {
        return {
          ...info,
          supported: true,
          updateAvailable: true,
          pendingVersion: prep.version,
          notes: prep.notes ?? undefined,
          required: prep.required,
        };
      }
      if (prep.kind === "error") {
        return { ...info, error: prep.reason };
      }
    }
    return info;
  } catch (e) {
    return {
      supported: true,
      updateAvailable: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Apply a staged Denext OTA UI update (preparing first if `version` is not yet staged). */
export async function applyMobileOtaUpdate(
  baseUrl: string,
  stagedVersion?: string,
): Promise<{ ok: boolean; error?: string }> {
  if (detectMobilePlatform() === "web") {
    return {
      ok: false,
      error: "OTA updates are only available in the mobile app.",
    };
  }
  try {
    let version = stagedVersion;
    if (!version) {
      const prep = await prepareUiUpdate({ baseUrl: baseUrl.trim() });
      if (prep.kind === "ready") {
        version = prep.version;
      } else if (prep.kind === "current") {
        return { ok: true };
      } else if (prep.kind === "error") {
        return { ok: false, error: prep.reason };
      } else {
        return { ok: false, error: `OTA update ${prep.kind}.` };
      }
    }
    const res = await applyUiUpdate(version);
    if (res.kind === "error") {
      return { ok: false, error: res.reason };
    }
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Prompt Face ID / Touch ID / Android Biometrics when unlocking sensitive remote hosts. */
export async function verifyMobileBiometric(reason: string): Promise<boolean> {
  if (detectMobilePlatform() === "web") return true;
  try {
    const avail = await isBiometricAvailable();
    if (!avail) return true;
    const res = await authenticateBiometric({ reason });
    return Boolean(res);
  } catch {
    return false;
  }
}
