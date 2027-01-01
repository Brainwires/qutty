/**
 * Fast startup page-state persistence & instant resume helpers for web tiles.
 *
 * Persists lightweight per-URL playback & scroll state (`mediaTime`, `scrollY`) plus a bounded
 * cache of recent page preview frames so cold-starting Qutty restores:
 * 1. An instant visual frame on the first paint while the native webview initializes; and
 * 2. Exact `<video>` / `<audio>` playback time-index and vertical scroll position across restarts
 *    (universally via standard W3C HTMLMediaElement / Window APIs, zero site-specific hacks).
 *
 * Pure and client-safe (no Deno or Node APIs).
 *
 * @module
 */

import type { SyncStorage } from "./synced.ts";
import { isLocalPage, parseWebUrl } from "./url.ts";

/** `localStorage` key for per-URL media timestamp and scroll position. */
export const PAGE_STATE_STORAGE_KEY = "qutty.web.pageState.v1";

/** `localStorage` key for bounded last-frame preview thumbnails (non-private windows only). */
export const PAGE_PREVIEW_STORAGE_KEY = "qutty.web.pagePreview.v1";

/** Maximum number of URLs retained in the page-state LRU. */
const MAX_PAGE_STATE_ENTRIES = 80;

/** Maximum number of cached startup preview thumbnails kept in localStorage. */
const MAX_PAGE_PREVIEW_ENTRIES = 6;

/** Maximum character length of a single cached preview data URL (~140 KB). */
const MAX_PREVIEW_DATA_URL_CHARS = 150_000;

/** Minimum playback time (seconds) worth saving/restoring. */
const MIN_SAVE_MEDIA_TIME_S = 2;

/** Avoid restoring right at the very end of a finished video (within 3s of duration). */
const END_MARGIN_S = 3;

/** Saved playback and scroll state for a single web URL. */
export interface SavedPageState {
  url: string;
  /** Saved `<video>` / `<audio>` playback position in seconds. */
  mediaTime?: number;
  /** Whether the primary media element was paused when captured. */
  paused?: boolean;
  /** Saved vertical scroll offset in CSS pixels. */
  scrollY?: number;
  /** Epoch milliseconds when this entry was recorded. */
  savedAt: number;
}

/** Saved startup visual preview entry for a web URL. */
interface SavedPagePreview {
  url: string;
  dataUrl: string;
  savedAt: number;
}

/** Untrusted payload returned by {@linkcode CAPTURE_PAGE_STATE_SCRIPT}. */
export interface CapturedPageState {
  mediaTime?: number;
  duration?: number;
  paused?: boolean;
  scrollY?: number;
}

/**
 * Normalize a web URL for page-state lookup: keep scheme + host + path + query and strip `#hash`.
 * Returns `null` for non-http(s) or local pages.
 */
export function normalizePageStateKey(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || isLocalPage(trimmed)) return null;
  const parsed = parseWebUrl(trimmed);
  if (!parsed) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  parsed.hash = "";
  return parsed.href;
}

function readJsonList<T>(
  storage: SyncStorage | null | undefined,
  key: string,
): T[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeJsonList<T>(
  storage: SyncStorage | null | undefined,
  key: string,
  list: readonly T[],
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(list));
  } catch {
    // Quota exceeded or disabled storage: drop oldest half and retry once.
    try {
      const trimmed = list.slice(0, Math.max(1, Math.floor(list.length / 2)));
      storage.setItem(key, JSON.stringify(trimmed));
    } catch { /* ignore */ }
  }
}

/** Read saved media timestamp & scroll position for `rawUrl`, or `null` if none exists. */
export function loadSavedPageState(
  rawUrl: string,
  storage: SyncStorage | null | undefined,
): SavedPageState | null {
  const key = normalizePageStateKey(rawUrl);
  if (!key) return null;
  const list = readJsonList<SavedPageState>(storage, PAGE_STATE_STORAGE_KEY);
  const hit = list.find((e) => e && typeof e.url === "string" && e.url === key);
  if (!hit) return null;
  const mediaTime =
    typeof hit.mediaTime === "number" && Number.isFinite(hit.mediaTime) &&
      hit.mediaTime >= MIN_SAVE_MEDIA_TIME_S
      ? hit.mediaTime
      : undefined;
  const scrollY =
    typeof hit.scrollY === "number" && Number.isFinite(hit.scrollY) &&
      hit.scrollY > 0
      ? Math.round(hit.scrollY)
      : undefined;
  if (mediaTime === undefined && scrollY === undefined) return null;
  return {
    url: key,
    ...(mediaTime !== undefined ? { mediaTime } : {}),
    ...(mediaTime !== undefined && typeof hit.paused === "boolean"
      ? { paused: hit.paused }
      : {}),
    ...(scrollY !== undefined ? { scrollY } : {}),
    savedAt: typeof hit.savedAt === "number" ? hit.savedAt : 0,
  };
}

/** Persist media timestamp & scroll position for `rawUrl` in a bounded LRU. */
export function savePageState(
  rawUrl: string,
  captured: CapturedPageState,
  storage: SyncStorage | null | undefined,
  now = Date.now(),
): SavedPageState | null {
  const key = normalizePageStateKey(rawUrl);
  if (!key || !storage) return null;

  const duration = typeof captured.duration === "number" &&
      Number.isFinite(captured.duration) &&
      captured.duration > 0
    ? captured.duration
    : undefined;
  let mediaTime = typeof captured.mediaTime === "number" &&
      Number.isFinite(captured.mediaTime) &&
      captured.mediaTime >= MIN_SAVE_MEDIA_TIME_S
    ? Math.round(captured.mediaTime * 10) / 10
    : undefined;
  if (
    mediaTime !== undefined && duration !== undefined &&
    duration - mediaTime <= END_MARGIN_S
  ) {
    mediaTime = undefined;
  }
  const scrollY =
    typeof captured.scrollY === "number" && Number.isFinite(captured.scrollY) &&
      captured.scrollY >= 16
      ? Math.round(captured.scrollY)
      : undefined;

  const prevList = readJsonList<SavedPageState>(storage, PAGE_STATE_STORAGE_KEY)
    .filter((e) => e && typeof e.url === "string" && e.url !== key);

  if (mediaTime === undefined && scrollY === undefined) {
    writeJsonList(storage, PAGE_STATE_STORAGE_KEY, prevList);
    return null;
  }

  const entry: SavedPageState = {
    url: key,
    ...(mediaTime !== undefined ? { mediaTime } : {}),
    ...(mediaTime !== undefined && typeof captured.paused === "boolean"
      ? { paused: captured.paused }
      : {}),
    ...(scrollY !== undefined ? { scrollY } : {}),
    savedAt: now,
  };
  writeJsonList(
    storage,
    PAGE_STATE_STORAGE_KEY,
    [entry, ...prevList].slice(0, MAX_PAGE_STATE_ENTRIES),
  );
  return entry;
}

/** Read a cached cold-start visual preview data URL for `rawUrl`, if available. */
export function loadPagePreview(
  rawUrl: string,
  storage: SyncStorage | null | undefined,
): string | null {
  const key = normalizePageStateKey(rawUrl);
  if (!key) return null;
  const list = readJsonList<SavedPagePreview>(
    storage,
    PAGE_PREVIEW_STORAGE_KEY,
  );
  const hit = list.find((e) => e && typeof e.url === "string" && e.url === key);
  if (
    !hit || typeof hit.dataUrl !== "string" ||
    (!hit.dataUrl.startsWith("data:image/jpeg;base64,") &&
      !hit.dataUrl.startsWith("data:image/webp;base64,") &&
      !hit.dataUrl.startsWith("data:image/png;base64,"))
  ) {
    return null;
  }
  return hit.dataUrl;
}

/** Store a compact cold-start preview image for `rawUrl` in a bounded LRU. */
export function savePagePreview(
  rawUrl: string,
  dataUrl: string,
  storage: SyncStorage | null | undefined,
  now = Date.now(),
): boolean {
  const key = normalizePageStateKey(rawUrl);
  if (!key || !storage) return false;
  if (
    !dataUrl ||
    dataUrl.length > MAX_PREVIEW_DATA_URL_CHARS ||
    (!dataUrl.startsWith("data:image/jpeg;base64,") &&
      !dataUrl.startsWith("data:image/webp;base64,") &&
      !dataUrl.startsWith("data:image/png;base64,"))
  ) {
    return false;
  }
  const prevList = readJsonList<SavedPagePreview>(
    storage,
    PAGE_PREVIEW_STORAGE_KEY,
  ).filter((e) => e && typeof e.url === "string" && e.url !== key);
  const entry: SavedPagePreview = { url: key, dataUrl, savedAt: now };
  writeJsonList(
    storage,
    PAGE_PREVIEW_STORAGE_KEY,
    [entry, ...prevList].slice(0, MAX_PAGE_PREVIEW_ENTRIES),
  );
  return true;
}

/**
 * Synchronous universal W3C script that captures the primary `<video>` / `<audio>` playback
 * timestamp and document scroll offset across the document, open shadow roots, and same-origin
 * iframes. Zero site-specific selectors.
 */
export const CAPTURE_PAGE_STATE_SCRIPT: string = `(() => {
  try {
    let best = null;
    let bestScore = -1;
    const walk = (root, depth) => {
      if (!root || depth > 4 || typeof root.querySelectorAll !== "function") return;
      const list = root.querySelectorAll("*");
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (el.tagName === "VIDEO" || el.tagName === "AUDIO") {
          const ct = typeof el.currentTime === "number" && Number.isFinite(el.currentTime)
            ? el.currentTime : 0;
          const dur = typeof el.duration === "number" && Number.isFinite(el.duration)
            ? el.duration : 0;
          const ready = typeof el.readyState === "number" ? el.readyState : 0;
          if (ct > 0 || ready >= 1) {
            let score = 0;
            if (el.tagName === "VIDEO") score += 10;
            if (!el.paused && !el.ended) score += 100;
            if (ct > 2) score += 50;
            if (dur > 0) score += 5;
            if (score > bestScore) {
              bestScore = score;
              best = {
                mediaTime: ct,
                duration: dur,
                paused: el.paused === true,
              };
            }
          }
        }
        if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
        if (el.tagName === "IFRAME") {
          try {
            if (el.contentDocument) walk(el.contentDocument, depth + 1);
          } catch (_) {}
        }
      }
    };
    walk(document, 0);
    const scrollY = typeof window.scrollY === "number" && Number.isFinite(window.scrollY)
      ? Math.round(window.scrollY)
      : (document.documentElement ? Math.round(document.documentElement.scrollTop || 0) : 0);
    return {
      ...(best || {}),
      scrollY,
    };
  } catch (_) {
    return null;
  }
})()`;

/** Parse an untrusted `evaluate()` return value from {@linkcode CAPTURE_PAGE_STATE_SCRIPT}. */
export function parseCapturedPageState(
  value: unknown,
): CapturedPageState | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  const mediaTime =
    typeof r.mediaTime === "number" && Number.isFinite(r.mediaTime) &&
      r.mediaTime >= 0
      ? r.mediaTime
      : undefined;
  const duration =
    typeof r.duration === "number" && Number.isFinite(r.duration) &&
      r.duration > 0
      ? r.duration
      : undefined;
  const paused = typeof r.paused === "boolean" ? r.paused : undefined;
  const scrollY = typeof r.scrollY === "number" && Number.isFinite(r.scrollY) &&
      r.scrollY >= 0
    ? r.scrollY
    : undefined;
  if (mediaTime === undefined && scrollY === undefined) return null;
  return {
    ...(mediaTime !== undefined ? { mediaTime } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(paused !== undefined ? { paused } : {}),
    ...(scrollY !== undefined ? { scrollY } : {}),
  };
}

/**
 * Build a universal W3C script that restores a saved playback time-index (`mediaTime`) and
 * vertical scroll offset (`scrollY`) after a tab is restored at startup.
 *
 * - Waits cleanly for SPAs (e.g. YouTube) to mount and hydrate `<video>` metadata up to 8s.
 * - Only seeks if the player is not already near `mediaTime` (within 2s) and cancels immediately
 *   if the user interacts/seeks manually.
 * - If `keepPaused` is true (startup-restored tab), keeps the video paused at the restored frame
 *   so multiple videos never auto-blast on startup.
 */
export function buildRestorePageStateScript(opts: {
  mediaTime?: number;
  scrollY?: number;
  keepPaused?: boolean;
}): string {
  const targetTime =
    typeof opts.mediaTime === "number" && Number.isFinite(opts.mediaTime) &&
      opts.mediaTime >= MIN_SAVE_MEDIA_TIME_S
      ? Math.round(opts.mediaTime * 10) / 10
      : 0;
  const targetScrollY =
    typeof opts.scrollY === "number" && Number.isFinite(opts.scrollY) &&
      opts.scrollY >= 16
      ? Math.round(opts.scrollY)
      : 0;
  const keepPaused = opts.keepPaused === true;
  if (targetTime <= 0 && targetScrollY <= 0) return "false";

  return `(() => {
    const targetTime = ${targetTime};
    const targetScrollY = ${targetScrollY};
    const keepPaused = ${keepPaused ? "true" : "false"};
    let mediaDone = targetTime <= 0;
    let scrollDone = targetScrollY <= 0;
    let userActed = false;
    const deadline = Date.now() + 8000;

    const markActed = () => { userActed = true; };
    try {
      window.addEventListener("pointerdown", markActed, { once: true, capture: true });
      window.addEventListener("keydown", markActed, { once: true, capture: true });
    } catch (_) {}

    const tryScroll = () => {
      if (scrollDone || userActed) return true;
      try {
        const curY = typeof window.scrollY === "number" ? window.scrollY : 0;
        if (Math.abs(curY - targetScrollY) <= 8) {
          scrollDone = true;
          return true;
        }
        const docH = document.documentElement ? document.documentElement.scrollHeight : 0;
        if (docH >= targetScrollY + 100 || document.readyState === "complete") {
          window.scrollTo(0, targetScrollY);
          if (Math.abs((window.scrollY || 0) - targetScrollY) <= 24 || document.readyState === "complete") {
            scrollDone = true;
          }
        }
      } catch (_) {
        scrollDone = true;
      }
      return scrollDone;
    };

    const findPrimaryMedia = () => {
      const all = [];
      const walk = (root, depth) => {
        if (!root || depth > 4 || typeof root.querySelectorAll !== "function") return;
        const list = root.querySelectorAll("*");
        for (let i = 0; i < list.length; i++) {
          const el = list[i];
          if (el.tagName === "VIDEO" || el.tagName === "AUDIO") all.push(el);
          if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
          if (el.tagName === "IFRAME") {
            try { if (el.contentDocument) walk(el.contentDocument, depth + 1); } catch (_) {}
          }
        }
      };
      walk(document, 0);
      return all.find((el) => el.tagName === "VIDEO" && (el.currentSrc || el.src || el.readyState >= 1)) ||
        all.find((el) => el.currentSrc || el.src || el.readyState >= 1) ||
        all[0] || null;
    };

    const trySeek = () => {
      if (mediaDone || userActed) return true;
      const el = findPrimaryMedia();
      if (!el) return false;
      const ready = typeof el.readyState === "number" ? el.readyState : 0;
      if (ready < 1) return false;
      const dur = typeof el.duration === "number" && Number.isFinite(el.duration) ? el.duration : 0;
      if (dur > 0 && targetTime >= dur - 2) {
        mediaDone = true;
        return true;
      }
      const cur = typeof el.currentTime === "number" && Number.isFinite(el.currentTime) ? el.currentTime : 0;
      if (Math.abs(cur - targetTime) > 2) {
        try { el.currentTime = targetTime; } catch (_) {}
      }
      if (keepPaused && !el.paused) {
        try { el.pause(); } catch (_) {}
      }
      mediaDone = true;
      return true;
    };

    let observer = null;
    let timer = null;
    const cleanup = () => {
      if (observer) { try { observer.disconnect(); } catch (_) {} observer = null; }
      if (timer) { try { clearInterval(timer); } catch (_) {} timer = null; }
      try {
        document.removeEventListener("loadedmetadata", tick, true);
        document.removeEventListener("canplay", tick, true);
      } catch (_) {}
    };
    const tick = () => {
      const s = tryScroll();
      const m = trySeek();
      if ((s && m) || userActed || Date.now() >= deadline) {
        cleanup();
      }
    };

    tick();
    if ((!mediaDone || !scrollDone) && !userActed) {
      try {
        if (typeof MutationObserver === "function" && document.documentElement) {
          observer = new MutationObserver(tick);
          observer.observe(document.documentElement, { childList: true, subtree: true });
        }
      } catch (_) {}
      try {
        document.addEventListener("loadedmetadata", tick, true);
        document.addEventListener("canplay", tick, true);
      } catch (_) {}
      if (typeof setInterval === "function") {
        timer = setInterval(tick, 180);
      }
    }
    return true;
  })()`;
}
