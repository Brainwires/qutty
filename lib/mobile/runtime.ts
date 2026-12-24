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
  onAppResume,
  onBack,
  onDeepLink,
  otaBooted,
  otaStatus,
  prepareUiUpdate,
  secureStore,
  setPrivacyScreen,
  setSystemBars,
} from "denext/mobile";
import type { RemoteMachinePeer } from "../remote/hub-sync.ts";
import { isValidRelayUrl } from "../remote/webrtc-signaling.ts";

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

const TRUSTED_DEEP_LINK_HOST = "qutty.org";
const PEER_SECRET_KEY_PREFIX = "qutty.mobile.peerSecret.";
const SENSITIVE_QUERY_KEYS = new Set([
  "secret",
  "token",
  "auth",
  "key",
  "password",
]);
const STRICT_HOSTNAME_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

function hasControlOrWhitespace(s: string): boolean {
  if (/\s/.test(s)) return true;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Strictly validate a mobile peer endpoint:
 * - If it includes a URL scheme (`://`), it must pass `isValidRelayUrl` (`wss://` or LAN/local `ws://`).
 * - Otherwise it must be a strict RFC-1123 multi-label hostname or IPv4 address (with optional `:port`).
 */
export function isValidMobilePeerEndpoint(rawEndpoint: string): boolean {
  const trimmed = rawEndpoint.trim();
  if (!trimmed || trimmed.length > 256 || hasControlOrWhitespace(trimmed)) {
    return false;
  }
  if (trimmed.includes("://")) {
    return isValidRelayUrl(trimmed);
  }
  if (/[/?#@\\]/.test(trimmed)) return false;
  const colonIdx = trimmed.lastIndexOf(":");
  let host = trimmed;
  if (colonIdx !== -1) {
    const portStr = trimmed.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portStr)) return false;
    const port = Number(portStr);
    if (port < 1 || port > 65535) return false;
    host = trimmed.slice(0, colonIdx);
  }
  if (!host || host.length > 253) return false;
  return isValidIpv4(host) || STRICT_HOSTNAME_RE.test(host);
}

/**
 * Redact embedded credentials and sensitive query parameters (`secret`, `token`, `auth`, `key`,
 * `password`) from a peer endpoint before persisting peer metadata to plain `localStorage`.
 */
export function redactPeerEndpoint(
  endpoint: string,
): { sanitized: string; secret?: string } {
  const trimmed = endpoint.trim();
  if (!trimmed.includes("://")) {
    return { sanitized: trimmed };
  }
  try {
    const u = new URL(trimmed);
    const extracted: Record<string, string> = {};
    if (u.username) {
      extracted.username = u.username;
      u.username = "";
    }
    if (u.password) {
      extracted.password = u.password;
      u.password = "";
    }
    for (const key of [...u.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        const val = u.searchParams.get(key);
        if (val) extracted[key.toLowerCase()] = val;
        u.searchParams.delete(key);
      }
    }
    const keys = Object.keys(extracted);
    if (keys.length === 0) return { sanitized: trimmed };
    const secret = keys.length === 1 && keys[0] === "secret"
      ? extracted.secret
      : JSON.stringify(extracted);
    return { sanitized: u.toString(), secret };
  } catch {
    return { sanitized: trimmed };
  }
}

/** Strip secrets/credentials from all peer endpoints before writing to `localStorage`. */
export function sanitizePeersForStorage(
  peers: readonly RemoteMachinePeer[],
): {
  peers: RemoteMachinePeer[];
  extractedSecrets: Array<{ peerId: string; secret: string }>;
} {
  const extractedSecrets: Array<{ peerId: string; secret: string }> = [];
  const sanitized = peers.map((peer) => {
    const { sanitized: cleanEndpoint, secret } = redactPeerEndpoint(
      peer.endpoint,
    );
    if (secret) {
      extractedSecrets.push({ peerId: peer.id, secret });
    }
    return cleanEndpoint === peer.endpoint
      ? peer
      : { ...peer, endpoint: cleanEndpoint };
  });
  return { peers: sanitized, extractedSecrets };
}

/**
 * Parse a Qutty deep link (`qutty://pair?...`, `qutty://remote?...`, `https://qutty.org/remote?...`)
 * received from a QR scan, universal link, or share sheet.
 *
 * Strictly enforces either the custom `qutty:` protocol or `https://qutty.org` (default port, no
 * embedded userinfo), and validates any `relay` parameter with `isValidRelayUrl`.
 */
export function parseQuttyDeepLink(rawUrl: string): QuttyMobileDeepLink {
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    const isCustom = u.protocol === "qutty:";
    const isTrustedUniversal = u.protocol === "https:" &&
      u.hostname.toLowerCase() === TRUSTED_DEEP_LINK_HOST &&
      u.port === "" &&
      u.username === "" &&
      u.password === "";
    if (!isCustom && !isTrustedUniversal) {
      return { kind: "unknown", rawUrl: trimmed };
    }

    const action = isCustom
      ? (u.hostname || u.pathname.replace(/^\/+/, "")).toLowerCase()
      : u.pathname.replace(/^\/+/, "").split("/")[0]?.toLowerCase() ?? "";
    const rawRelay = u.searchParams.get("relay")?.trim();
    if (
      rawRelay !== undefined && rawRelay !== "" && !isValidRelayUrl(rawRelay)
    ) {
      return { kind: "unknown", rawUrl: trimmed };
    }
    const relayUrl = rawRelay || undefined;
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

export interface BiometricVerifyDeps {
  detectPlatform?: () => MobilePlatform;
  checkAvailable?: () => Promise<{ available: boolean } | null | undefined>;
  authenticate?: (opts: { reason: string }) => Promise<void>;
}

/**
 * Prompt Face ID / Touch ID / Android Biometrics when unlocking sensitive remote hosts.
 * Fails closed (`false`) whenever biometrics are unavailable, unsupported, cancelled, or error.
 */
export async function verifyMobileBiometric(
  reason: string,
  deps?: BiometricVerifyDeps,
): Promise<boolean> {
  const platform = (deps?.detectPlatform ?? detectMobilePlatform)();
  if (platform === "web") return false;
  try {
    const avail = await (deps?.checkAvailable ?? isBiometricAvailable)();
    if (!avail?.available) return false;
    await (deps?.authenticate ?? authenticateBiometric)({ reason });
    return true;
  } catch {
    return false;
  }
}

/**
 * Persist a sensitive peer secret / bearer token in Denext's native Keychain / Android Keystore
 * (`DenextSettingsPlugin.biometricSecretSet` when `requireBiometric` is true, else `SecureStorage`).
 * Never writes secrets to plain `localStorage` or web IndexedDB.
 */
export async function saveMobilePeerSecret(
  peerId: string,
  secret: string,
  opts?: { requireBiometric?: boolean },
): Promise<boolean> {
  if (!peerId || !secret || detectMobilePlatform() === "web") return false;
  const key = `${PEER_SECRET_KEY_PREFIX}${peerId}`;
  try {
    if (opts?.requireBiometric) {
      await secureStore.set(key, secret, { requireBiometric: true });
    } else {
      await secureStore.set(key, secret, {
        accessibility: "whenUnlockedThisDeviceOnly",
      });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Read a peer secret from Denext's native Keychain / Android Keystore.
 * Returns `{ status: "ok", value }` when found (prompting biometrics natively if biometric-gated),
 * `{ status: "missing" }` when no secret is stored, or `{ status: "denied" }` when authentication
 * fails or is cancelled.
 */
export async function loadMobilePeerSecret(
  peerId: string,
  reason: string,
): Promise<
  | { status: "ok"; value: string }
  | { status: "missing" }
  | { status: "denied" }
> {
  if (!peerId || detectMobilePlatform() === "web") {
    return { status: "missing" };
  }
  const key = `${PEER_SECRET_KEY_PREFIX}${peerId}`;
  try {
    const value = await secureStore.get(key, {
      reason,
      allowDeviceCredential: true,
    });
    return typeof value === "string"
      ? { status: "ok", value }
      : { status: "missing" };
  } catch {
    return { status: "denied" };
  }
}

/** Delete a peer's stored secret from Denext's native Keychain / Android Keystore. */
export async function deleteMobilePeerSecret(peerId: string): Promise<void> {
  if (!peerId || detectMobilePlatform() === "web") return;
  try {
    await secureStore.delete(`${PEER_SECRET_KEY_PREFIX}${peerId}`);
  } catch { /* ignore */ }
}

/** Toggle the native OS privacy curtain (hides screen contents in the app switcher). */
export function setMobilePrivacyScreen(enabled: boolean): void {
  if (detectMobilePlatform() === "web") return;
  try {
    void setPrivacyScreen(enabled).catch(() => {});
  } catch { /* ignore */ }
}

interface CapacitorAppPluginHandle {
  remove?: () => Promise<void> | void;
}

interface CapacitorAppPlugin {
  addListener?: (
    eventName: "appStateChange",
    cb: (state: { isActive: boolean }) => void,
  ) => Promise<CapacitorAppPluginHandle> | CapacitorAppPluginHandle;
}

/**
 * Subscribe to app background / foreground transitions across both Capacitor's `App` plugin
 * (`appStateChange`) and standard `visibilitychange` / Denext `onAppResume` lifecycle events.
 */
export function onMobileAppStateChange(opts: {
  onBackground?: () => void;
  onResume?: (awayMs: number) => void;
}): () => void {
  const cleanups: Array<() => void> = [];

  if (opts.onResume) {
    cleanups.push(onAppResume(opts.onResume));
  }

  if (opts.onBackground && typeof document !== "undefined") {
    const onVis = () => {
      if (document.visibilityState === "hidden") opts.onBackground?.();
    };
    const onPause = () => opts.onBackground?.();
    document.addEventListener("visibilitychange", onVis);
    document.addEventListener("pause", onPause);
    cleanups.push(() => {
      document.removeEventListener("visibilitychange", onVis);
      document.removeEventListener("pause", onPause);
    });
  }

  const capApp = (globalThis as {
    Capacitor?: { Plugins?: { App?: CapacitorAppPlugin } };
  }).Capacitor?.Plugins?.App;
  if (capApp && typeof capApp.addListener === "function") {
    let disposed = false;
    let handle: CapacitorAppPluginHandle | undefined;
    let backgroundedAt: number | null = null;
    try {
      const maybePromise = capApp.addListener("appStateChange", (state) => {
        if (disposed) return;
        if (!state.isActive) {
          backgroundedAt ??= Date.now();
          opts.onBackground?.();
        } else if (backgroundedAt !== null) {
          const awayMs = Math.max(0, Date.now() - backgroundedAt);
          backgroundedAt = null;
          opts.onResume?.(awayMs);
        }
      });
      if (
        maybePromise &&
        typeof (maybePromise as Promise<CapacitorAppPluginHandle>).then ===
          "function"
      ) {
        void (maybePromise as Promise<CapacitorAppPluginHandle>).then((h) => {
          if (disposed) void h?.remove?.();
          else handle = h;
        }).catch(() => {});
      } else {
        handle = maybePromise as CapacitorAppPluginHandle;
      }
      cleanups.push(() => {
        disposed = true;
        try {
          void handle?.remove?.();
        } catch { /* ignore */ }
      });
    } catch { /* ignore outside native shell */ }
  }

  return () => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch { /* ignore */ }
    }
  };
}
