/**
 * Web tile URLs: which pages the iframe engine may embed, what the address field turns typed
 * text into, and the header's fallback label. Pure and client-safe.
 *
 * The native engine (lib/web/native-engine.ts, the desktop app) shows any http(s) page but the
 * app's own origin; the limits below are the iframe engine's (the browser demo, a runtime without
 * web views).
 *
 * The iframe engine embeds only loopback and local development hosts, on any port: `localhost`
 * and `127.0.0.1` over http or https, and `*.localhost` and `*.test` over https only. The app page
 * is a secure context (`app://` is registered secure on every engine), so an http frame counts as
 * mixed content unless its host is loopback: an `http://*.test` frame is blocked on every engine,
 * and WebKit may upgrade `http://*.localhost` to https. Those URLs open in the default browser
 * instead (the native engine has no such limit). Most public sites refuse to be
 * framed (`X-Frame-Options`, `frame-ancestors`), so with this engine they open in the default
 * browser. The page's CSP allows exactly these origins ({@linkcode FRAME_SRC}).
 *
 * `[::1]` is left out: a CSP host-source has no IPv6 literal (Chromium reports
 * `http://[::1]:*` as a `frame-src` violation), so the page could not frame it anyway. Such a
 * URL goes to the default browser.
 *
 * @module
 */

import {
  fileUrlLabel,
  isLocalHtmlFileUrl,
  parseLocalHtmlFileUrl,
} from "./file-url.ts";

/** The page a web tile shows, as the workspace keeps and saves it. */
export interface WebPage {
  url: string;
  /** The page's title, when the engine can read it. */
  title?: string;
}

/** The longest URL a web tile keeps (a saved snapshot stays small). */
const MAX_URL = 8192;
/** The longest title a web tile keeps. */
const MAX_TITLE = 300;

/** `raw` as an http(s) URL, or `null`. */
export function parseWebUrl(raw: string): URL | null {
  if (raw.length > MAX_URL) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** A loopback or local development host name (`localhost`, `127.0.0.1`, `*.localhost`, `*.test`). */
export function isDevHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return h === "localhost" || h === "127.0.0.1" ||
    (h.endsWith(".localhost") && h.length > ".localhost".length) ||
    (h.endsWith(".test") && h.length > ".test".length);
}

/** `localhost` or `127.0.0.1`: the hosts an http frame may use inside the secure app page. */
function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return h === "localhost" || h === "127.0.0.1";
}

/**
 * Whether the iframe engine can show `url`: http(s) on a dev host, and never the app's own
 * origin (`appOrigin`, the page's `location.origin`). The iframe is sandboxed with
 * `allow-scripts allow-same-origin`, which would let a same-origin page reach into Qutty's page
 * and its bridge token; under Denext's own runtime the app is at a custom scheme
 * (`app://localhost`) that no URL here can match, but under a stock runtime or the browser demo
 * it is served from `http://127.0.0.1:<port>`.
 */
export function canEmbedInFrame(raw: string, appOrigin?: string): boolean {
  const url = parseWebUrl(raw);
  if (!url || !isDevHost(url.hostname)) return false;
  if (url.username || url.password) return false;
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) return false;
  return appOrigin === undefined || url.origin !== appOrigin;
}

/** The CSP `frame-src` sources that allow what {@linkcode canEmbedInFrame} accepts. */
export const FRAME_SRC: readonly string[] = [
  "http://localhost:*",
  "https://localhost:*",
  "http://127.0.0.1:*",
  "https://127.0.0.1:*",
  "https://*.localhost:*",
  "https://*.test:*",
];

/**
 * What the address field turns typed text into: a full http(s) URL as it is; a bare
 * `localhost:3000/x` or `app.test` gets `http://`, anything else `https://`. `null` for text
 * that is not an address. With `search` on, words that are not an address become a search
 * instead: with the engine `search` names (a URL template with `%s`, lib/web/search.ts), or
 * Google's (`true`).
 *
 * What is an address ({@linkcode looksLikeAddress}): text with a scheme (`https://…`; only http(s)
 * opens), or one token whose host is `localhost`, an IPv4 address, an `[IPv6]` literal, or a
 * dotted name whose last label is a top-level domain (letters, or `xn--`), with an optional port
 * and path. Anything with a space, a single word, `user@host` (an email) and `v1.2` are searches.
 */
export function addressToUrl(
  input: string,
  options: { search?: boolean | string } = {},
): string | null {
  const text = input.trim();
  if (text === "") return null;
  const address = addressOf(text);
  if (address || !options.search) return address;
  const template = typeof options.search === "string"
    ? options.search
    : `${SEARCH_URL}%s`;
  return fillSearchTemplate(template, text);
}

/** Where `addressToUrl` sends words that are not an address, when no engine is named. */
export const SEARCH_URL = "https://www.google.com/search?q=";

/** `template` with every `%s` replaced by `query`, URL-encoded. */
export function fillSearchTemplate(template: string, query: string): string {
  return template.replaceAll("%s", encodeURIComponent(query));
}

/** Whether the address field takes `input` as an address (else, words to search for). */
export function looksLikeAddress(input: string): boolean {
  const text = input.trim();
  return text !== "" && addressOf(text) !== null;
}

/** A dotted name's last label: letters (`com`, `test`, `localhost`) or punycode (`xn--p1ai`). */
const TLD = /^(?:\p{L}{2,63}|xn--[a-z0-9-]{1,59})$/u;
/** One label of a host name. */
const LABEL = /^[\p{L}\p{N}_](?:[\p{L}\p{N}_-]{0,61}[\p{L}\p{N}_])?$/u;

/** Whether `host` (no port) is a host a typed address may name. */
function isHostLike(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "localhost") return true;
  if (/^\[[0-9a-f:.]+\]$/.test(h)) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) {
    return h.split(".").every((n) => Number(n) <= 255);
  }
  const labels = h.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return false;
  return TLD.test(labels.at(-1)!);
}

function addressOf(text: string): string | null {
  if (/\s/.test(text)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    return parseWebUrl(text)?.href ?? parseLocalHtmlFileUrl(text)?.href ?? null;
  }
  // `localhost:3000` parses as a URL with the scheme `localhost:`: anything with a colon before
  // the first slash that is not `//` is a host and port here, not a scheme.
  const hostPort = text.split(/[/?#]/)[0];
  // `me@example.com` is an email (a search), not credentials for a site.
  if (hostPort.includes("@")) return null;
  const host = hostPort.replace(/:\d{1,5}$/, "");
  if (!isHostLike(host)) return null;
  const scheme = isDevHost(host) ? "http" : "https";
  return parseWebUrl(`${scheme}://${text}`)?.href ?? null;
}

/** The header's label for a page whose title is unknown: its host (or filename for local HTML). */
export function hostLabel(raw: string): string {
  if (isLocalHtmlFileUrl(raw)) return fileUrlLabel(raw);
  return parseWebUrl(raw)?.host ?? raw.slice(0, 80);
}

/**
 * The blank page a new web tile shows when the home page is Blank (lib/web/start-page.ts): the
 * tile draws it itself, styled as an empty page, and no engine loads it.
 */
export const BLANK_PAGE = "about:blank";

/** Whether `url` is {@linkcode BLANK_PAGE}. */
function isBlankPage(url: string | undefined): boolean {
  return url === BLANK_PAGE;
}

/**
 * The Qutty start page (app/start-page.tsx): drawn by the tile itself from the app's own stores,
 * never loaded by an engine. Not an http(s) URL, so no page can navigate a tile to it, frame it
 * or script it: only the app's own Home button, new tiles and Settings reach it.
 */
export const START_PAGE = "qutty:start";

/** Whether `url` is {@linkcode START_PAGE}. */
export function isStartPage(url: string | undefined): boolean {
  return url === START_PAGE;
}

/** Whether `url` is one of the pages a tile draws itself (the blank page, the start page). */
export function isLocalPage(url: string | undefined): boolean {
  return isBlankPage(url) || isStartPage(url);
}

/** What a blank page's tile and chip are called. */
const BLANK_TITLE = "New Tab";
/** What the start page's tile and chip are called. */
const START_TITLE = "Start Page";

/** A stored or reported page, checked: an http(s) URL, a local HTML `file://` URL, or a local page. */
export function sanitizeWebPage(v: unknown): WebPage | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  if (isBlankPage(r.url as string)) return { url: BLANK_PAGE };
  if (isStartPage(r.url as string)) return { url: START_PAGE };
  if (
    typeof r.url !== "string" ||
    (!parseWebUrl(r.url) && !parseLocalHtmlFileUrl(r.url))
  ) return undefined;
  const title = typeof r.title === "string"
    // deno-lint-ignore no-control-regex -- control characters are what it strips
    ? r.title.replace(/[\0-\x1f]/g, " ").trim().slice(0, MAX_TITLE)
    : "";
  return { url: r.url, ...(title ? { title } : {}) };
}

/** The header title of a web tile: the page's title, else its host. */
export function webTitle(page: WebPage): string {
  if (isBlankPage(page.url)) return BLANK_TITLE;
  if (isStartPage(page.url)) return START_TITLE;
  return page.title || hostLabel(page.url);
}
