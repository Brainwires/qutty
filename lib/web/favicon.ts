/**
 * Web tiles' favicons, for their chips in the switcher bar: read from the page itself (the native
 * engine's `evaluate`, in the page's isolated world), kept per origin in a synced store
 * (app/web-stores.ts `faviconStore`), shown as a `data:` image. The app page's CSP allows images
 * from `'self'` and `data:` only, and no host learns anything a page it shows did not already
 * fetch: the page's own `fetch` reads the icon it links (`<link rel="icon">`, the shortcut and
 * Apple touch icons), else its origin's `/favicon.ico`, the same request a browser makes. Icons
 * a page cannot read (another origin without CORS) are skipped; the chip shows the globe glyph.
 *
 * The script scales a bitmap icon to 32 px PNG (an ICO's several sizes become one small image);
 * an icon it cannot draw (SVG) is kept as it came, when small. Pure and client-safe
 * (tests/web_favicon_test.ts).
 *
 * @module
 */

import { parseWebUrl } from "./url.ts";

/** The localStorage key of the favicons by origin. */
export const FAVICONS_STORAGE_KEY = "qutty.web.favicons.v1";

/** The most origins kept (the oldest go first). */
const MAX_FAVICONS = 60;
/** The longest favicon kept (a `data:` URL's characters). */
const MAX_FAVICON_CHARS = 16 * 1024;

/** The favicons by origin (`https://example.com`), oldest first. */
export type Favicons = Record<string, string>;

const DATA_URL =
  /^data:image\/(?:png|gif|jpeg|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

/** A favicon from a page or storage: a small base64 `data:` image URL, else `undefined`. */
export function sanitizeFaviconUrl(v: unknown): string | undefined {
  return typeof v === "string" && v.length <= MAX_FAVICON_CHARS &&
      DATA_URL.test(v)
    ? v
    : undefined;
}

/** The origin a web page's favicon is kept under (`undefined`: not an http(s) page). */
export function faviconOrigin(url: string): string | undefined {
  return parseWebUrl(url)?.origin;
}

/** The favicons from storage: known origins, small `data:` images, at most {@linkcode MAX_FAVICONS}. */
export function sanitizeFavicons(raw: unknown): Favicons {
  const out: Favicons = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const entries = Object.entries(raw as Record<string, unknown>)
    .slice(-MAX_FAVICONS);
  for (const [origin, icon] of entries) {
    const url = sanitizeFaviconUrl(icon);
    if (url && faviconOrigin(origin) === origin) out[origin] = url;
  }
  return out;
}

/** `icons` with `origin`'s favicon `url`, the newest (the oldest dropped past the cap). */
export function withFavicon(
  icons: Favicons,
  origin: string,
  url: string,
): Favicons {
  const { [origin]: _old, ...rest } = icons;
  const entries = Object.entries(rest);
  const keep = entries.slice(Math.max(0, entries.length - MAX_FAVICONS + 1));
  return { ...Object.fromEntries(keep), [origin]: url };
}

/** The favicon of web page `url`, when its origin's is known. */
export function faviconFor(
  icons: Favicons,
  url: string | undefined,
): string | undefined {
  const origin = url ? faviconOrigin(url) : undefined;
  return origin ? icons[origin] : undefined;
}

/**
 * The script that reads the page's favicon (run with the view's `evaluate`): a promise of a
 * `data:` URL, or `null`. It never throws.
 */
export const FAVICON_SCRIPT = `(async () => {
  const MAX = ${MAX_FAVICON_CHARS};
  const candidates = [];
  for (const l of document.querySelectorAll("link[rel][href]")) {
    const rel = (l.getAttribute("rel") || "").toLowerCase().split(/\\s+/);
    if (rel.includes("icon") || rel.includes("apple-touch-icon")) {
      candidates.push(l.href);
    }
  }
  candidates.push(new URL("/favicon.ico", location.origin).href);
  const toData = (blob) => new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
    r.onerror = () => resolve(null);
    r.readAsDataURL(blob);
  });
  for (const href of [...new Set(candidates)].slice(0, 4)) {
    try {
      const res = await fetch(href, { credentials: "omit" });
      if (!res.ok) continue;
      const blob = await res.blob();
      if (blob.size === 0 || blob.size > 1048576) continue;
      if (!/^image\\//.test(blob.type) && !/\\.ico(\\?|$)/i.test(href)) continue;
      try {
        const bitmap = await createImageBitmap(blob);
        const c = document.createElement("canvas");
        c.width = 32;
        c.height = 32;
        c.getContext("2d").drawImage(bitmap, 0, 0, 32, 32);
        const url = c.toDataURL("image/png");
        if (url.length <= MAX) return url;
      } catch {}
      if (blob.size <= MAX * 0.7) {
        const url = await toData(blob);
        const type = /^image\\//.test(blob.type) ? blob.type : "image/x-icon";
        if (url) return url.replace(/^data:[^;,]*/, "data:" + type);
      }
    } catch {}
  }
  return null;
})()`;
