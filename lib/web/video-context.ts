/**
 * Video element detection, frame capture, and playback controls for Qutty's web tile context menu.
 *
 * Mirrors Chromium's video context-menu capabilities (`Loop`, `Show All Controls`,
 * `Open Video in New Tile`, `Save Video Frame As…`, `Save Video As…`, `Copy Video Frame`,
 * `Copy Video Address`, and `Picture in Picture`) across WKWebView, WebView2, WebKitGTK, and CEF.
 *
 * macOS `WKWebView` compatibility:
 * - Every injected script is a classic synchronous IIFE that reads/writes only DOM properties and
 *   `dataset` attributes (never `window` globals), so it works reliably across Laufey's ephemeral
 *   isolated `WKContentWorld` evaluations.
 *
 * Client-safe: pure strings, types, and helpers; no Deno or Node APIs.
 *
 * @module
 */

import type { DesignElementRect } from "./design-mode.ts";
import { parseWebUrl } from "./url.ts";

/** Maximum pixel dimension for offscreen canvas video frame captures (prevents 8K OOM). */
const MAX_VIDEO_FRAME_DIM = 4096;

/** Metadata for a `<video>` element hit-tested under a web tile right-click. */
export interface WebContextMenuVideo {
  /** Monotonic tag written onto `el.dataset.quttyVideoTarget` to target this exact element. */
  token: string;
  /** Document-order index fallback among visible `<video>` elements. */
  index: number;
  /** Direct HTTP(S) video source URL (omitted for `blob:` / MSE streams, matching Chrome). */
  srcUrl?: string;
  /** Whether `video.loop` is currently enabled. */
  loop: boolean;
  /** Whether native browser controls (`video.controls`) are currently shown. */
  controls: boolean;
  /** Whether `video.muted` is currently enabled. */
  muted: boolean;
  /** Whether `video.paused` is currently true. */
  paused: boolean;
  /** Whether this `<video>` is currently in Picture-in-Picture mode. */
  inPip: boolean;
  /** Whether Picture-in-Picture is supported by the DOM/WebKit for this video. */
  canPip: boolean;
  /** Whether the video has a renderable frame ready to copy or save. */
  hasFrame: boolean;
  /** Native decoded video frame width (0 if unknown). */
  videoWidth: number;
  /** Native decoded video frame height (0 if unknown). */
  videoHeight: number;
  /** Current playback timestamp in seconds. */
  currentTime: number;
  /** Viewport-relative bounding box (used as crop fallback if canvas capture is CORS-tainted). */
  rect: DesignElementRect;
}

/** Result returned by {@linkcode buildVideoCaptureFrameScript}. */
export type VideoFrameCaptureResult =
  | {
    ok: true;
    dataUrl: string;
    width: number;
    height: number;
  }
  | {
    ok: false;
    reason: "tainted" | "empty" | "not-found";
    rect?: DesignElementRect;
  };

/** Shared in-page helper snippet that collects `<video>` elements across open shadow roots and same-origin iframes. */
const COLLECT_VIDEOS_HELPER = `
  const collectVideos = (rootDoc, offsetX, offsetY, out) => {
    const walkRoot = (root) => {
      if (!root || typeof root.querySelectorAll !== "function") return;
      const list = root.querySelectorAll("*");
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (el.tagName === "VIDEO") {
          out.push({ video: el, doc: rootDoc, offsetX, offsetY });
        }
        if (el.shadowRoot) walkRoot(el.shadowRoot);
        if (el.tagName === "IFRAME") {
          try {
            const subDoc = el.contentDocument;
            if (subDoc) {
              const r = el.getBoundingClientRect();
              collectVideos(subDoc, offsetX + r.left, offsetY + r.top, out);
            }
          } catch (_) {}
        }
      }
    };
    walkRoot(rootDoc);
  };
  const findTargetVideo = (token, index) => {
    const all = [];
    collectVideos(document, 0, 0, all);
    if (token) {
      for (let i = 0; i < all.length; i++) {
        if (all[i].video.dataset && all[i].video.dataset.quttyVideoTarget === token) {
          return all[i];
        }
      }
    }
    if (typeof index === "number" && index >= 0 && index < all.length) {
      return all[index];
    }
    return null;
  };
  const readRect = (entry) => {
    const r = entry.video.getBoundingClientRect();
    return {
      x: Math.round(r.left + entry.offsetX),
      y: Math.round(r.top + entry.offsetY),
      width: Math.round(r.width),
      height: Math.round(r.height),
      dpr: typeof window.devicePixelRatio === "number" && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1,
      viewportWidth: window.innerWidth || document.documentElement?.clientWidth || 0,
      viewportHeight: window.innerHeight || document.documentElement?.clientHeight || 0,
    };
  };
`;

/**
 * Build a synchronous script that hit-tests `(x, y)` (CSS viewport coordinates) for a `<video>`
 * element, including videos covered by custom player overlays (YouTube, Vimeo, Twitch, X) or
 * nested inside open shadow roots / same-origin iframes.
 */
export function buildVideoHitTestScript(
  x: number,
  y: number,
  token: string,
): string {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  const safeToken = JSON.stringify(token);
  return `(() => {
    const px = ${safeX};
    const py = ${safeY};
    const token = ${safeToken};
    ${COLLECT_VIDEOS_HELPER}
    const all = [];
    collectVideos(document, 0, 0, all);
    if (all.length === 0) return null;

    const isVisible = (v) => {
      const r = v.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const cs = (v.ownerDocument?.defaultView || window).getComputedStyle(v);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };

    const directHits = new Set();
    const walkPoint = (root, lx, ly) => {
      if (!root || typeof root.elementsFromPoint !== "function") return;
      let els = [];
      try { els = root.elementsFromPoint(lx, ly) || []; } catch (_) {}
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (el.tagName === "VIDEO") directHits.add(el);
        if (el.shadowRoot) walkPoint(el.shadowRoot, lx, ly);
      }
    };
    walkPoint(document, px, py);

    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < all.length; i++) {
      const entry = all[i];
      const v = entry.video;
      if (!isVisible(v)) continue;
      const r = v.getBoundingClientRect();
      const left = r.left + entry.offsetX;
      const top = r.top + entry.offsetY;
      const right = left + r.width;
      const bottom = top + r.height;
      const inside = px >= left - 1 && px <= right + 1 && py >= top - 1 && py <= bottom + 1;
      const direct = directHits.has(v);
      if (!inside && !direct) continue;
      let score = 0;
      if (direct) score += 1000;
      if (!v.paused && v.readyState >= 2) score += 100;
      if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) score += 50;
      else if (v.readyState >= 1) score += 10;
      // Tie-break toward later DOM order (higher stacking)
      score += i * 0.001;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return null;

    // Stamp only the winning video so subsequent menu actions target it reliably.
    for (let i = 0; i < all.length; i++) {
      try {
        if (all[i].video.dataset && all[i].video.dataset.quttyVideoTarget) {
          delete all[i].video.dataset.quttyVideoTarget;
        }
      } catch (_) {}
    }
    const chosen = all[bestIdx];
    const v = chosen.video;
    try { v.dataset.quttyVideoTarget = token; } catch (_) {}

    const rawSrc = (typeof v.currentSrc === "string" && v.currentSrc) ||
      (typeof v.src === "string" && v.src) || "";
    const doc = chosen.doc || document;
    const inPip = doc.pictureInPictureElement === v ||
      v.webkitPresentationMode === "picture-in-picture";
    let webkitPip = false;
    try {
      webkitPip = typeof v.webkitSupportsPresentationMode === "function" &&
        v.webkitSupportsPresentationMode("picture-in-picture") === true;
    } catch (_) {}
    const stdPip = doc.pictureInPictureEnabled === true && !v.disablePictureInPicture;
    const rect = readRect(chosen);
    const vw = typeof v.videoWidth === "number" && Number.isFinite(v.videoWidth) ? v.videoWidth : 0;
    const vh = typeof v.videoHeight === "number" && Number.isFinite(v.videoHeight) ? v.videoHeight : 0;
    const ready = typeof v.readyState === "number" ? v.readyState : 0;
    const hasFrame = (ready >= 2 && vw > 0 && vh > 0) ||
      (ready >= 1 && rect.width > 0 && rect.height > 0);

    return {
      token,
      index: bestIdx,
      srcUrl: rawSrc,
      loop: v.loop === true,
      controls: v.controls === true,
      muted: v.muted === true,
      paused: v.paused === true,
      inPip,
      canPip: stdPip || webkitPip,
      hasFrame,
      videoWidth: vw,
      videoHeight: vh,
      currentTime: typeof v.currentTime === "number" && Number.isFinite(v.currentTime)
        ? v.currentTime
        : 0,
      rect,
    };
  })()`;
}

/** Keep only direct HTTP(S) video URLs (drops `blob:`, `data:`, `javascript:`, etc., matching Chrome). */
export function sanitizeDirectVideoUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const parsed = parseWebUrl(raw.trim());
  if (!parsed) return undefined;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  return parsed.href;
}

function finiteNumber(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function parseRect(raw: unknown): DesignElementRect | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const x = finiteNumber(r.x, NaN);
  const y = finiteNumber(r.y, NaN);
  const width = finiteNumber(r.width, NaN);
  const height = finiteNumber(r.height, NaN);
  if (
    !Number.isFinite(x) || !Number.isFinite(y) ||
    !Number.isFinite(width) || !Number.isFinite(height) ||
    width <= 0 || height <= 0
  ) {
    return null;
  }
  return {
    x,
    y,
    width,
    height,
    dpr: Math.max(0.5, finiteNumber(r.dpr, 1)),
    viewportWidth: Math.max(0, finiteNumber(r.viewportWidth, 0)),
    viewportHeight: Math.max(0, finiteNumber(r.viewportHeight, 0)),
  };
}

/** Parse an untrusted `evaluate()` result from {@linkcode buildVideoHitTestScript}. */
export function parseVideoHitTestResult(
  value: unknown,
): WebContextMenuVideo | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const r = value as Record<string, unknown>;
  if (typeof r.token !== "string" || !r.token) return undefined;
  const index = finiteNumber(r.index, -1);
  if (index < 0) return undefined;
  const rect = parseRect(r.rect);
  if (!rect) return undefined;
  const srcUrl = sanitizeDirectVideoUrl(r.srcUrl);
  return {
    token: r.token.slice(0, 64),
    index: Math.floor(index),
    ...(srcUrl ? { srcUrl } : {}),
    loop: r.loop === true,
    controls: r.controls === true,
    muted: r.muted === true,
    paused: r.paused === true,
    inPip: r.inPip === true,
    canPip: r.canPip === true,
    hasFrame: r.hasFrame === true,
    videoWidth: Math.max(0, Math.round(finiteNumber(r.videoWidth, 0))),
    videoHeight: Math.max(0, Math.round(finiteNumber(r.videoHeight, 0))),
    currentTime: Math.max(0, finiteNumber(r.currentTime, 0)),
    rect,
  };
}

/** Build a synchronous script that toggles `loop` or `controls` on the targeted `<video>`. */
export function buildVideoTogglePropScript(
  token: string,
  index: number,
  prop: "loop" | "controls",
): string {
  const safeToken = JSON.stringify(token);
  const safeIdx = Math.max(0, Math.floor(index));
  const safeProp = prop === "controls" ? "controls" : "loop";
  return `(() => {
    ${COLLECT_VIDEOS_HELPER}
    const entry = findTargetVideo(${safeToken}, ${safeIdx});
    if (!entry) return null;
    const v = entry.video;
    v.${safeProp} = !v.${safeProp};
    return v.${safeProp} === true;
  })()`;
}

/**
 * Build a synchronous script that captures the current decoded frame of the targeted `<video>`
 * into an offscreen `<canvas>` at native video resolution (clean frame, no player UI overlays).
 *
 * Returns `{ ok: false, reason: "tainted", rect }` if cross-origin CORS prevents `toDataURL`,
 * allowing the caller to fall back cleanly to `view.capture()` + crop.
 */
export function buildVideoCaptureFrameScript(
  token: string,
  index: number,
): string {
  const safeToken = JSON.stringify(token);
  const safeIdx = Math.max(0, Math.floor(index));
  return `(() => {
    ${COLLECT_VIDEOS_HELPER}
    const entry = findTargetVideo(${safeToken}, ${safeIdx});
    if (!entry) return { ok: false, reason: "not-found" };
    const v = entry.video;
    const rect = readRect(entry);
    const vw = typeof v.videoWidth === "number" ? v.videoWidth : 0;
    const vh = typeof v.videoHeight === "number" ? v.videoHeight : 0;
    if (vw <= 0 || vh <= 0 || v.readyState < 2) {
      return { ok: false, reason: "empty", rect };
    }
    const maxDim = ${MAX_VIDEO_FRAME_DIM};
    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const cw = Math.max(1, Math.round(vw * scale));
    const ch = Math.max(1, Math.round(vh * scale));
    try {
      const doc = entry.doc || document;
      const canvas = doc.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { ok: false, reason: "empty", rect };
      ctx.drawImage(v, 0, 0, cw, ch);
      const dataUrl = canvas.toDataURL("image/png");
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) {
        return { ok: false, reason: "empty", rect };
      }
      return { ok: true, dataUrl, width: cw, height: ch };
    } catch (_) {
      return { ok: false, reason: "tainted", rect };
    }
  })()`;
}

/** Parse an untrusted `evaluate()` return value from {@linkcode buildVideoCaptureFrameScript}. */
export function parseVideoFrameCaptureResult(
  value: unknown,
): VideoFrameCaptureResult {
  if (typeof value !== "object" || value === null) {
    return { ok: false, reason: "not-found" };
  }
  const r = value as Record<string, unknown>;
  if (
    r.ok === true && typeof r.dataUrl === "string" &&
    r.dataUrl.startsWith("data:image/png;base64,")
  ) {
    return {
      ok: true,
      dataUrl: r.dataUrl,
      width: Math.max(1, Math.round(finiteNumber(r.width, 1))),
      height: Math.max(1, Math.round(finiteNumber(r.height, 1))),
    };
  }
  const reason = r.reason === "tainted" || r.reason === "empty"
    ? r.reason
    : "not-found";
  const rect = parseRect(r.rect) ?? undefined;
  return { ok: false, reason, ...(rect ? { rect } : {}) };
}

/**
 * Fallback DOM Picture-in-Picture toggle script for engines without native
 * `WebViewHandle.togglePictureInPicture()` support.
 */
export function buildVideoTogglePipScript(
  token: string,
  index: number,
): string {
  const safeToken = JSON.stringify(token);
  const safeIdx = Math.max(0, Math.floor(index));
  return `(() => {
    ${COLLECT_VIDEOS_HELPER}
    const entry = findTargetVideo(${safeToken}, ${safeIdx});
    if (!entry) return false;
    const v = entry.video;
    const doc = entry.doc || document;
    try {
      if (
        typeof v.webkitSupportsPresentationMode === "function" &&
        v.webkitSupportsPresentationMode("picture-in-picture") &&
        typeof v.webkitSetPresentationMode === "function"
      ) {
        const next = v.webkitPresentationMode === "picture-in-picture"
          ? "inline"
          : "picture-in-picture";
        v.webkitSetPresentationMode(next);
        return next === "picture-in-picture";
      }
    } catch (_) {}
    try {
      if (doc.pictureInPictureElement === v && typeof doc.exitPictureInPicture === "function") {
        void doc.exitPictureInPicture().catch(() => {});
        return false;
      }
      if (typeof v.requestPictureInPicture === "function") {
        void v.requestPictureInPicture().catch(() => {});
        return true;
      }
    } catch (_) {}
    return false;
  })()`;
}

/**
 * Trigger a browser download for a direct HTTP(S) video URL from inside the webview so the
 * download inherits the tile's cookies/session and flows into Qutty's Download Manager.
 */
export function buildVideoTriggerDownloadScript(
  srcUrl: string,
  suggestedName: string,
): string {
  const safeUrl = sanitizeDirectVideoUrl(srcUrl);
  if (!safeUrl) return "false";
  return `(() => {
    try {
      const a = document.createElement("a");
      a.href = ${JSON.stringify(safeUrl)};
      a.download = ${JSON.stringify(suggestedName)};
      a.rel = "noopener noreferrer";
      a.style.display = "none";
      (document.body || document.documentElement).appendChild(a);
      a.click();
      a.remove();
      return true;
    } catch (_) {
      return false;
    }
  })()`;
}

/** Format a playback timestamp in seconds as `MMmSSs` or `HHhMMmSSs` for filenames. */
function formatTimestampForFile(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}h${pad(m)}m${pad(s)}s` : `${pad(m)}m${pad(s)}s`;
}

function sanitizeBaseName(raw: string, fallback: string): string {
  const cleaned = raw
    // deno-lint-ignore no-control-regex -- strip control chars from filenames
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 88)
    .trim();
  return cleaned || fallback;
}

/** Suggest a clean `.png` filename for "Save Video Frame As…". */
export function suggestedVideoFrameFilename(
  title: string,
  url: string,
  currentTimeSec?: number,
): string {
  let fallback = "video-frame";
  const parsed = parseWebUrl(url);
  if (parsed?.hostname) {
    fallback = parsed.hostname.replace(/^www\./, "");
  }
  const base = sanitizeBaseName(title, fallback).replace(/\.png$/i, "");
  const ts = currentTimeSec !== undefined
    ? formatTimestampForFile(currentTimeSec)
    : "";
  return ts ? `${base} (${ts}).png` : `${base}.png`;
}

/** Suggest a clean filename for "Save Video As…" given a direct HTTP(S) video URL. */
export function suggestedVideoFilename(srcUrl: string, title: string): string {
  const parsed = parseWebUrl(srcUrl);
  if (parsed) {
    const seg = decodeURIComponent(
      parsed.pathname.split("/").filter(Boolean).pop() ?? "",
    );
    if (seg && /\.[a-z0-9]{2,5}$/i.test(seg)) {
      return sanitizeBaseName(seg, "video.mp4");
    }
  }
  const base = sanitizeBaseName(title, "video");
  return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.mp4`;
}

/** Extract the raw base64 payload from a `data:image/png;base64,...` URL. */
export function dataUrlToBase64Png(dataUrl: string): string | null {
  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix)) return null;
  const payload = dataUrl.slice(prefix.length).trim();
  return payload.length > 0 ? payload : null;
}
