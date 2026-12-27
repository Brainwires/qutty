/**
 * Progressive Web App (PWA) install support: manifest discovery, data model, scope matching,
 * pure OS app-shim generators (macOS `.app` bundle, Linux `.desktop`, Windows `.lnk` + `.ico`),
 * and standalone PWA window routing (`/pwa?id=...`).
 *
 * Client-safe: pure strings, data structures, and helpers; no Deno or Node APIs.
 *
 * @module
 */

import { hostLabel, parseWebUrl } from "./url.ts";

/** Display mode from a Web App Manifest (W3C AppManifest §display). */
export type PwaDisplayMode =
  | "standalone"
  | "minimal-ui"
  | "fullscreen"
  | "browser";

/** Discovered metadata from a live web page (either a Web App Manifest or page fallback). */
export interface PwaManifestCandidate {
  /** True when the page declared a valid `<link rel="manifest">` that loaded. */
  hasManifest: boolean;
  /** Resolved manifest URL when `hasManifest` is true. */
  manifestUrl?: string;
  /** Preferred short app name (`short_name` -> `name` -> `document.title` -> host). */
  name: string;
  /** Full manifest `name` when distinct from `name`. */
  fullName?: string;
  /** Resolved `start_url` (or the current page URL when installing a generic page as an app). */
  startUrl: string;
  /** Resolved scope URL prefix (always same-origin with `startUrl`). */
  scope: string;
  /** Preferred display mode. */
  display: PwaDisplayMode;
  /** Validated CSS hex/color for the standalone app title bar. */
  themeColor?: string;
  /** Validated CSS hex/color for the initial blank canvas. */
  backgroundColor?: string;
  /** Resolved absolute URL of the chosen icon. */
  iconUrl?: string;
  /** Inlined `data:image/...` icon captured from the page for offline UI and OS icon generation. */
  iconDataUrl?: string;
  /** Hostname of `startUrl`. */
  host: string;
  /** Origin of `startUrl`. */
  origin: string;
}

/** A persisted installed PWA / Web App shortcut in Qutty. */
export interface InstalledPwa {
  /** Stable URL-safe identifier (`pwa_<hex>` or slug+hash). */
  id: string;
  /** User-facing app name (editable during install). */
  name: string;
  /** Launch URL. */
  startUrl: string;
  /** URL scope prefix controlled by this app. */
  scope: string;
  /** Origin of `startUrl`. */
  origin: string;
  /** Hostname of `startUrl`. */
  host: string;
  /** Display mode (`standalone`, `minimal-ui`, `fullscreen`, `browser`). */
  display: PwaDisplayMode;
  /** Theme color for the standalone app header. */
  themeColor?: string;
  /** Background color for initial paint. */
  backgroundColor?: string;
  /** Cached `data:image/png;base64,...` (or SVG/WebP) app icon. */
  iconDataUrl?: string;
  /** Original manifest URL, if installed from a Web App Manifest. */
  manifestUrl?: string;
  /** Browser profile ID whose cookies/storage/passkeys this app shares. */
  profile: string;
  /** Path to the generated native OS shortcut (`.app`, `.desktop`, `.lnk`), if created. */
  osShortcutPath?: string;
  /** Epoch ms when installed. */
  installedAt: number;
  /** Epoch ms when last launched, or `null`. */
  lastLaunchedAt: number | null;
}

/** Input payload for installing a PWA via the `pwa` desktop extension. */
export interface PwaInstallRequest {
  name: string;
  startUrl: string;
  scope?: string;
  display?: PwaDisplayMode;
  themeColor?: string;
  backgroundColor?: string;
  iconDataUrl?: string;
  manifestUrl?: string;
  profile?: string;
  /** Create an OS-level app shortcut (`~/Applications/Qutty Apps/`, `.desktop`, `.lnk`). Default true. */
  createOsShortcut?: boolean;
  /** Open the standalone PWA window immediately after install. Default true. */
  openAfterInstall?: boolean;
}

/** Maximum serialized size of an inlined icon data URL (~512 KB base64). */
const MAX_ICON_DATA_URL = 700_000;
const MAX_NAME_LEN = 120;
const VALID_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SAFE_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\))$/;
const SAFE_ICON_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml|x-icon);base64,[A-Za-z0-9+/=]+$/;

/** CLI flag used by generated OS shortcuts to launch a specific installed PWA. */
export const PWA_LAUNCH_ARG_PREFIX = "--qutty-pwa=";

/** Route URL of a standalone PWA window inside Qutty. */
export function pwaWindowUrl(id: string): string {
  return `/pwa?id=${encodeURIComponent(id)}`;
}

/** Denext window key for a standalone PWA window (ensures one window per app, refocusing on relaunch). */
export function pwaWindowKey(id: string): string {
  return `pwa:${id}`;
}

/** Whether a Denext window key belongs to a standalone PWA window. */
export function isPwaWindowKey(key: string | undefined): boolean {
  return typeof key === "string" && key.startsWith("pwa:") && key.length > 4;
}

/** Extract a PWA id from CLI argv (`--qutty-pwa=<id>`), or `null`. */
export function extractPwaLaunchId(args: readonly string[]): string | null {
  for (const arg of args) {
    if (!arg.startsWith(PWA_LAUNCH_ARG_PREFIX)) continue;
    const id = arg.slice(PWA_LAUNCH_ARG_PREFIX.length).trim();
    if (isValidPwaId(id)) return id;
  }
  return null;
}

/** Validate a PWA identifier. */
export function isValidPwaId(id: unknown): id is string {
  return typeof id === "string" && VALID_ID_RE.test(id);
}

/** Sanitize a CSS color string (`#rgb`, `#rrggbb`, `rgb(...)`, `rgba(...)`), else `undefined`. */
export function sanitizePwaColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return SAFE_COLOR_RE.test(trimmed) ? trimmed : undefined;
}

/** Sanitize a `data:image/...;base64,...` icon URL, else `undefined`. */
export function sanitizePwaIconDataUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > MAX_ICON_DATA_URL) {
    return undefined;
  }
  const trimmed = raw.trim();
  return SAFE_ICON_DATA_URL_RE.test(trimmed) ? trimmed : undefined;
}

/** Normalize a manifest `display` value. */
export function sanitizePwaDisplay(raw: unknown): PwaDisplayMode {
  if (
    raw === "standalone" || raw === "minimal-ui" || raw === "fullscreen" ||
    raw === "browser"
  ) {
    return raw;
  }
  return "standalone";
}

/** Clean an untrusted app name (strip control chars, collapse whitespace, cap length). */
export function cleanPwaName(raw: unknown, fallback = "Web App"): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LEN);
  return cleaned || fallback;
}

/** Safe filesystem basename for `.app` / `.lnk` / `.desktop` shortcuts. */
export function safePwaFilename(name: string): string {
  const cleaned = cleanPwaName(name, "Web App")
    .replace(/[/\\:*?"<>|]/g, " ")
    .replace(/^\.+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "Web App";
}

/** Derive a deterministic, URL-safe ID from a normalized start URL / scope. */
export function pwaIdFromScope(scopeOrUrl: string): string {
  const parsed = parseWebUrl(scopeOrUrl);
  const canonical = parsed
    ? `${parsed.origin}${parsed.pathname}`.toLowerCase()
    : scopeOrUrl.toLowerCase();
  // FNV-1a 64-bit split into two 32-bit hashes for compact deterministic slug+hash.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  const hostSlug = (parsed?.hostname ?? "app")
    .replace(/^www\./i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "app";
  const hash = h1.toString(36).padStart(7, "0").slice(0, 7) +
    h2.toString(36).padStart(7, "0").slice(0, 7);
  return `${hostSlug}-${hash}`;
}

/** Resolve a manifest `scope` so it is always same-origin with `startUrl` and valid. */
export function resolvePwaScope(startUrl: string, rawScope?: string): string {
  const start = parseWebUrl(startUrl);
  if (!start) return startUrl;
  if (rawScope) {
    try {
      const candidate = new URL(rawScope, start.href);
      if (candidate.origin === start.origin) {
        return `${candidate.origin}${candidate.pathname}`;
      }
    } catch {
      // Ignore malformed scope.
    }
  }
  return `${start.origin}/`;
}

/**
 * Find the best matching installed PWA for `url` (longest same-origin `scope` prefix match),
 * or `null` when no installed PWA covers `url`.
 */
export function findInstalledPwaForUrl(
  apps: readonly InstalledPwa[],
  url: string | undefined,
): InstalledPwa | null {
  if (!url) return null;
  const parsed = parseWebUrl(url);
  if (!parsed) return null;
  const normalized = `${parsed.origin}${parsed.pathname}`;
  let best: InstalledPwa | null = null;
  for (const app of apps) {
    if (app.origin !== parsed.origin) continue;
    if (!normalized.startsWith(app.scope)) continue;
    if (!best || app.scope.length > best.scope.length) {
      best = app;
    }
  }
  return best;
}

/** Whether `candidate` qualifies for the automatic URL-bar "Install App" icon. */
export function isInstallablePwaManifest(
  candidate: PwaManifestCandidate | null | undefined,
): boolean {
  if (!candidate || !candidate.hasManifest) return false;
  return parseWebUrl(candidate.startUrl) !== null && candidate.name.length > 0;
}

/** Validate and normalize a persisted {@linkcode InstalledPwa} record. */
export function sanitizeInstalledPwa(raw: unknown): InstalledPwa | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isValidPwaId(r.id)) return null;
  const start = typeof r.startUrl === "string" ? parseWebUrl(r.startUrl) : null;
  if (!start) return null;
  const scope = resolvePwaScope(
    start.href,
    typeof r.scope === "string" ? r.scope : undefined,
  );
  const name = cleanPwaName(r.name, hostLabel(start.href) || "Web App");
  const themeColor = sanitizePwaColor(r.themeColor);
  const backgroundColor = sanitizePwaColor(r.backgroundColor);
  const iconDataUrl = sanitizePwaIconDataUrl(r.iconDataUrl);
  const manifestUrl = typeof r.manifestUrl === "string" &&
      parseWebUrl(r.manifestUrl)
    ? r.manifestUrl
    : undefined;
  const profile = typeof r.profile === "string" && r.profile.trim()
    ? r.profile.trim().slice(0, 64)
    : "default";
  const osShortcutPath = typeof r.osShortcutPath === "string" &&
      r.osShortcutPath.trim()
    ? r.osShortcutPath.trim().slice(0, 1024)
    : undefined;
  const installedAt =
    typeof r.installedAt === "number" && Number.isFinite(r.installedAt)
      ? r.installedAt
      : 0;
  const lastLaunchedAt =
    typeof r.lastLaunchedAt === "number" && Number.isFinite(r.lastLaunchedAt)
      ? r.lastLaunchedAt
      : null;
  return {
    id: r.id,
    name,
    startUrl: start.href,
    scope,
    origin: start.origin,
    host: start.hostname,
    display: sanitizePwaDisplay(r.display),
    ...(themeColor ? { themeColor } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(iconDataUrl ? { iconDataUrl } : {}),
    ...(manifestUrl ? { manifestUrl } : {}),
    profile,
    ...(osShortcutPath ? { osShortcutPath } : {}),
    installedAt,
    lastLaunchedAt,
  };
}

/** Sort installed PWAs: most recently launched (or installed) first, then alphabetical. */
export function sortInstalledPwas(
  apps: readonly InstalledPwa[],
): InstalledPwa[] {
  return [...apps].sort((a, b) => {
    const ta = a.lastLaunchedAt ?? a.installedAt;
    const tb = b.lastLaunchedAt ?? b.installedAt;
    if (tb !== ta) return tb - ta;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Async script evaluated inside a web tile after load to inspect `<link rel="manifest">`,
 * fetch the Web App Manifest (with page credentials so authenticated apps like YouTube Music
 * work), pick the best icon, and rasterize it into a <=256px PNG data URL for Qutty UI and
 * native OS `.icns`/`.ico`/`.png` shortcut generation.
 *
 * Returns a plain JSON-serializable object (or `null` on non-http(s) documents).
 */
export const PWA_MANIFEST_PROBE_SCRIPT: string = `(async () => {
  try {
    const loc = window.location;
    if (!loc || (loc.protocol !== "https:" && loc.protocol !== "http:")) return null;

    const abs = (u, base) => {
      try { return new URL(u, base || loc.href).href; } catch (_) { return ""; }
    };
    const meta = (name) => {
      const el = document.querySelector('meta[name="' + name + '"]');
      return el ? (el.getAttribute("content") || "").trim() : "";
    };
    const parseSize = (sizes) => {
      if (!sizes || typeof sizes !== "string") return 0;
      if (sizes.toLowerCase().includes("any")) return 512;
      let best = 0;
      const parts = sizes.split(/\\s+/);
      for (const p of parts) {
        const m = /^(\\d+)x(\\d+)$/i.exec(p);
        if (m) best = Math.max(best, Math.min(Number(m[1]), Number(m[2])));
      }
      return best;
    };
    const pickBestIcon = (icons, base) => {
      if (!Array.isArray(icons) || icons.length === 0) return "";
      let bestUrl = "";
      let bestScore = -1;
      for (const ic of icons) {
        if (!ic || typeof ic.src !== "string" || !ic.src.trim()) continue;
        const url = abs(ic.src, base);
        if (!url) continue;
        const sz = parseSize(ic.sizes || "");
        const purpose = String(ic.purpose || "any").toLowerCase();
        const type = String(ic.type || "").toLowerCase();
        let score = sz > 0 ? Math.min(sz, 512) : 64;
        if (sz >= 128 && sz <= 512) score += 200;
        if (type.includes("png")) score += 60;
        else if (type.includes("svg")) score += 45;
        else if (type.includes("webp")) score += 30;
        if (purpose.includes("monochrome") && !purpose.includes("any")) score -= 120;
        if (score > bestScore) {
          bestScore = score;
          bestUrl = url;
        }
      }
      return bestUrl;
    };
    const pageIcons = () => {
      const links = Array.from(document.querySelectorAll('link[rel*="icon"]'));
      return links.map((l) => ({
        src: l.getAttribute("href") || "",
        sizes: l.getAttribute("sizes") || (
          (l.getAttribute("rel") || "").toLowerCase().includes("apple-touch-icon")
            ? "180x180"
            : ""
        ),
        type: l.getAttribute("type") || "",
      }));
    };
    const toPngDataUrl = async (url) => {
      if (!url) return "";
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        let blob;
        try {
          const res = await fetch(url, { credentials: "include", signal: ctrl.signal });
          if (!res.ok) return "";
          blob = await res.blob();
        } finally {
          clearTimeout(timer);
        }
        if (!blob || blob.size === 0 || blob.size > 4 * 1024 * 1024) return "";
        const objUrl = URL.createObjectURL(blob);
        try {
          const img = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = reject;
            i.src = objUrl;
          });
          const w = img.naturalWidth || img.width || 128;
          const h = img.naturalHeight || img.height || 128;
          const side = Math.max(64, Math.min(256, Math.max(w, h)));
          const canvas = document.createElement("canvas");
          canvas.width = side;
          canvas.height = side;
          const ctx = canvas.getContext("2d");
          if (!ctx) return "";
          ctx.drawImage(img, 0, 0, side, side);
          const dataUrl = canvas.toDataURL("image/png");
          return dataUrl.length <= 650000 ? dataUrl : "";
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      } catch (_) {
        return "";
      }
    };

    const manifestEl = document.querySelector('link[rel="manifest"]');
    const manifestHref = manifestEl ? (manifestEl.getAttribute("href") || "").trim() : "";
    const manifestUrl = manifestHref ? abs(manifestHref, loc.href) : "";
    let manifest = null;
    if (manifestUrl) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        try {
          const res = await fetch(manifestUrl, { credentials: "include", signal: ctrl.signal });
          if (res.ok) {
            const text = await res.text();
            if (text.length <= 512 * 1024) {
              const parsed = JSON.parse(text);
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                manifest = parsed;
              }
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch (_) {}
    }

    const base = manifestUrl || loc.href;
    const rawStart = manifest && typeof manifest.start_url === "string"
      ? abs(manifest.start_url, base)
      : loc.href;
    const rawScope = manifest && typeof manifest.scope === "string"
      ? abs(manifest.scope, base)
      : "";
    const iconUrl = (manifest && pickBestIcon(manifest.icons, base)) ||
      pickBestIcon(pageIcons(), loc.href) ||
      abs("/favicon.ico", loc.origin);
    const iconDataUrl = await toPngDataUrl(iconUrl);

    const shortName = manifest && typeof manifest.short_name === "string"
      ? manifest.short_name.trim()
      : "";
    const fullName = manifest && typeof manifest.name === "string"
      ? manifest.name.trim()
      : "";
    const fallbackTitle = meta("application-name") ||
      meta("apple-mobile-web-app-title") ||
      (document.title || "").trim() ||
      loc.hostname;

    return {
      hasManifest: Boolean(manifest && (shortName || fullName)),
      manifestUrl: manifest ? manifestUrl : "",
      name: shortName || fullName || fallbackTitle,
      fullName: fullName || "",
      startUrl: rawStart || loc.href,
      scope: rawScope,
      display: manifest && typeof manifest.display === "string"
        ? manifest.display.trim().toLowerCase()
        : "standalone",
      themeColor: (manifest && typeof manifest.theme_color === "string"
        ? manifest.theme_color.trim()
        : "") || meta("theme-color"),
      backgroundColor: manifest && typeof manifest.background_color === "string"
        ? manifest.background_color.trim()
        : "",
      iconUrl,
      iconDataUrl,
    };
  } catch (_) {
    return null;
  }
})()`;

/** Parse untrusted output from {@linkcode PWA_MANIFEST_PROBE_SCRIPT} into a validated candidate. */
export function parsePwaProbeResult(
  raw: unknown,
  fallbackUrl: string,
  fallbackTitle?: string,
): PwaManifestCandidate | null {
  const fallback = parseWebUrl(fallbackUrl);
  if (!fallback) return null;
  const r = raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null;

  const candidateStart = r && typeof r.startUrl === "string"
    ? parseWebUrl(r.startUrl)
    : null;
  // Security: a manifest's start_url must remain on the same origin as the current page.
  const start = candidateStart && candidateStart.origin === fallback.origin
    ? candidateStart
    : fallback;

  const scope = resolvePwaScope(
    start.href,
    r && typeof r.scope === "string" ? r.scope : undefined,
  );
  const host = start.hostname;
  const defaultName = cleanPwaName(
    fallbackTitle,
    host.replace(/^www\./i, "") || "Web App",
  );
  const name = cleanPwaName(r?.name, defaultName);
  const fullNameRaw = typeof r?.fullName === "string"
    ? cleanPwaName(r.fullName, "")
    : "";
  const fullName = fullNameRaw && fullNameRaw !== name
    ? fullNameRaw
    : undefined;
  const manifestUrl = r && typeof r.manifestUrl === "string" &&
      parseWebUrl(r.manifestUrl)
    ? r.manifestUrl
    : undefined;
  const themeColor = sanitizePwaColor(r?.themeColor);
  const backgroundColor = sanitizePwaColor(r?.backgroundColor);
  const iconUrl = r && typeof r.iconUrl === "string" && parseWebUrl(r.iconUrl)
    ? r.iconUrl
    : undefined;
  const iconDataUrl = sanitizePwaIconDataUrl(r?.iconDataUrl);

  return {
    hasManifest: Boolean(r?.hasManifest === true && manifestUrl),
    ...(manifestUrl ? { manifestUrl } : {}),
    name,
    ...(fullName ? { fullName } : {}),
    startUrl: start.href,
    scope,
    display: sanitizePwaDisplay(r?.display),
    ...(themeColor ? { themeColor } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(iconDataUrl ? { iconDataUrl } : {}),
    host,
    origin: start.origin,
  };
}

/** Build a fallback candidate for "Install Page as App…" on any site without a manifest. */
export function buildFallbackPwaCandidate(
  url: string,
  title?: string,
  iconDataUrl?: string,
): PwaManifestCandidate | null {
  const parsed = parseWebUrl(url);
  if (!parsed) return null;
  const cleanIcon = sanitizePwaIconDataUrl(iconDataUrl);
  return {
    hasManifest: false,
    name: cleanPwaName(
      title,
      parsed.hostname.replace(/^www\./i, "") || "Web App",
    ),
    startUrl: parsed.href,
    scope: `${parsed.origin}/`,
    display: "standalone",
    ...(cleanIcon ? { iconDataUrl: cleanIcon } : {}),
    host: parsed.hostname,
    origin: parsed.origin,
  };
}

// --- Pure OS App-Shim Builders (macOS .app, Linux .desktop, Windows .ico/.lnk) ---------------

function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function shSingleQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** Generate `Contents/Info.plist` for a macOS `~/Applications/Qutty Apps/<Name>.app` shim. */
export function buildMacPwaInfoPlist(
  pwa: Pick<InstalledPwa, "id" | "name">,
): string {
  const bundleId = `org.qutty.Qutty.pwa.${
    pwa.id.replace(/[^a-z0-9.-]/gi, "-")
  }`;
  const displayName = xmlEscape(pwa.name);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${displayName}</string>
  <key>CFBundleExecutable</key>
  <string>launch</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${xmlEscape(bundleId)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${displayName}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

/**
 * Generate the POSIX `Contents/MacOS/launch` script for a macOS PWA `.app` bundle.
 *
 * Writes an atomic launch trigger for a running Qutty instance AND activates `/Applications/Qutty.app`
 * (or the custom app bundle path) with `--qutty-pwa=<id>` so Spotlight, Launchpad, and Dock clicks
 * work seamlessly whether Qutty is already running or cold-starting.
 */
export function buildMacPwaLauncherScript(
  pwa: Pick<InstalledPwa, "id">,
  quttyAppPath: string,
  triggerFilePath: string,
): string {
  const qTrigger = shSingleQuote(triggerFilePath);
  const qApp = shSingleQuote(quttyAppPath);
  const qId = shSingleQuote(pwa.id);
  return `#!/bin/sh
set -eu
TRIGGER=${qTrigger}
mkdir -p "$(dirname "$TRIGGER")"
NOW_MS="$(python3 -c 'import time; print(int(time.time()*1000))' 2>/dev/null || echo "$(date +%s)000")"
TMP="$TRIGGER.$$.tmp"
printf '{"id":"%s","at":%s}\n' ${qId} "$NOW_MS" > "$TMP"
mv -f "$TMP" "$TRIGGER"
if [ -d ${qApp} ]; then
  exec /usr/bin/open -a ${qApp} --args ${
    shSingleQuote(`${PWA_LAUNCH_ARG_PREFIX}${pwa.id}`)
  }
else
  exec /usr/bin/open -b org.qutty.Qutty --args ${
    shSingleQuote(`${PWA_LAUNCH_ARG_PREFIX}${pwa.id}`)
  }
fi
`;
}

/** Generate a freedesktop `.desktop` entry for Linux (`~/.local/share/applications/`). */
export function buildLinuxPwaDesktopEntry(
  pwa: Pick<InstalledPwa, "id" | "name" | "startUrl">,
  execPath: string,
  iconPath?: string,
): string {
  const escapeVal = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
  const quotedExec = execPath.includes(" ") ? `"${execPath}"` : execPath;
  const lines = [
    "[Desktop Entry]",
    "Version=1.0",
    "Type=Application",
    `Name=${escapeVal(pwa.name)}`,
    `Comment=${escapeVal(pwa.startUrl)}`,
    `Exec=${quotedExec} ${PWA_LAUNCH_ARG_PREFIX}${pwa.id}`,
    ...(iconPath ? [`Icon=${escapeVal(iconPath)}`] : []),
    "Terminal=false",
    "Categories=Network;WebBrowser;",
    "StartupNotify=true",
    "StartupWMClass=org.qutty.Qutty",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Wrap raw PNG bytes in a valid single-image Windows `.ico` container (supported since Windows Vista).
 * Returns `null` if `pngBytes` does not look like a PNG image.
 */
export function wrapPngAsIco(pngBytes: Uint8Array): Uint8Array | null {
  if (
    pngBytes.length < 24 ||
    pngBytes[0] !== 0x89 || pngBytes[1] !== 0x50 ||
    pngBytes[2] !== 0x4e || pngBytes[3] !== 0x47
  ) {
    return null;
  }
  const view = new DataView(
    pngBytes.buffer,
    pngBytes.byteOffset,
    pngBytes.byteLength,
  );
  const w = view.getUint32(16, false);
  const h = view.getUint32(20, false);
  const out = new Uint8Array(6 + 16 + pngBytes.length);
  const outView = new DataView(out.buffer);
  // ICONDIR
  outView.setUint16(0, 0, true); // reserved
  outView.setUint16(2, 1, true); // type = ICO
  outView.setUint16(4, 1, true); // count = 1
  // ICONDIRENTRY
  out[6] = w >= 256 ? 0 : w;
  out[7] = h >= 256 ? 0 : h;
  out[8] = 0; // palette
  out[9] = 0; // reserved
  outView.setUint16(10, 1, true); // color planes
  outView.setUint16(12, 32, true); // bits per pixel
  outView.setUint32(14, pngBytes.length, true); // image size
  outView.setUint32(18, 22, true); // image offset (6 + 16)
  out.set(pngBytes, 22);
  return out;
}

/** Decode base64 PNG bytes from a `data:image/png;base64,...` data URL, or `null`. */
export function decodePngDataUrl(
  dataUrl: string | undefined,
): Uint8Array | null {
  if (!dataUrl) return null;
  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix)) return null;
  try {
    const bin = atob(dataUrl.slice(prefix.length));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.length >= 24 ? bytes : null;
  } catch {
    return null;
  }
}
