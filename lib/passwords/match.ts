/**
 * Which saved passwords a page may be offered, and where a password is saved for.
 *
 * A password is saved for an **origin** (scheme, host and port: `https://accounts.example.com`)
 * and filed under its **signon realm**, the host's registrable domain (`example.com`) from the
 * Public Suffix List as shipped in `tldts` (ICANN and private sections, so `alice.github.io` and
 * `bob.github.io` are two sites). A page is offered:
 *
 * 1. the passwords saved for its exact origin, then
 * 2. those saved for another origin of the same realm and the same scheme (a subdomain, a parent
 *    domain, another port).
 *
 * http and https never mix: a password saved on https is never offered to an http page, nor the
 * other way round. A look-alike (`example.com.evil.net`, `examp1e.com`, `xn--exmple-cua.com`) has
 * its own realm, so it is offered nothing of the real site's.
 *
 * The page's origin is always an {@linkcode EngineOrigin} (lib/passkeys/engine-origin.ts): what the
 * web engine says the frame is, never what the page said.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { getDomain, parse } from "tldts";
import type { EngineOrigin } from "../passkeys/engine-origin.ts";

const PSL = { allowPrivateDomains: true } as const;

/** A web origin passwords are saved for: http or https only. */
export interface SiteOrigin {
  scheme: "http" | "https";
  /** The host as the URL parser gives it (lower case, punycode). */
  host: string;
  /** The origin, serialized (`https://example.com:8443`). */
  origin: string;
  /** The registrable domain, or the host itself when it has none (an IP, `localhost`). */
  realm: string;
}

/**
 * The registrable domain of `host` (`accounts.google.co.uk` → `google.co.uk`); the host itself for
 * an IP address, a single label (`localhost`) or a public suffix.
 */
export function signonRealm(host: string): string {
  const h = host.replace(/^\[|\]$/g, "");
  if (parse(h, PSL).isIp) return h;
  return getDomain(h, PSL) ?? h;
}

/**
 * `raw` (a URL or an origin) as the origin a password is saved for, or `null` for anything but
 * an http(s) URL with a host. A user name or password in the URL is dropped with the path.
 */
export function siteOrigin(raw: string): SiteOrigin | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname) return null;
  return {
    scheme: url.protocol === "https:" ? "https" : "http",
    host: url.hostname,
    origin: url.origin,
    realm: signonRealm(url.hostname),
  };
}

/** What {@linkcode matchLogins} needs of a saved password. */
export interface Matchable {
  origin: string;
  lastUsedAt: number | null;
  updatedAt: number;
}

/** How a saved password matched the page. */
export type MatchKind = "exact" | "realm";

/** One saved password a page may be offered. */
export interface LoginMatch<E extends Matchable> {
  entry: E;
  kind: MatchKind;
}

/** Most recently used (else changed) first. */
const recency = (e: Matchable) => e.lastUsedAt ?? e.updatedAt;

/**
 * The saved passwords a page on `page` may be offered: its exact origin's first, then its
 * realm's of the same scheme, each most recently used first. Empty for a page that is not http(s).
 */
export function matchLogins<E extends Matchable>(
  entries: readonly E[],
  page: EngineOrigin,
): LoginMatch<E>[] {
  const site = siteOrigin(page.origin);
  // The engine serializes an origin exactly: anything else (a path, an opaque origin) is not one.
  if (!site || site.origin !== page.origin) return [];
  const exact: E[] = [];
  const realm: E[] = [];
  for (const entry of entries) {
    const saved = siteOrigin(entry.origin);
    if (!saved || saved.scheme !== site.scheme) continue;
    if (saved.origin === site.origin) exact.push(entry);
    else if (saved.realm === site.realm) realm.push(entry);
  }
  const byRecency = (a: E, b: E) => recency(b) - recency(a);
  return [
    ...exact.sort(byRecency).map((entry) => ({
      entry,
      kind: "exact" as const,
    })),
    ...realm.sort(byRecency).map((entry) => ({
      entry,
      kind: "realm" as const,
    })),
  ];
}
