/**
 * The sites content blocking lets through: "Allow ads on this site" in a web tile's ⋯ menu and
 * the address bar's shield. Kept by host (without `www.`), and a site covers its subdomains:
 * allowing `example.com` lets `news.example.com` through too. Stored on its own localStorage key
 * ({@linkcode ALLOWED_SITES_STORAGE_KEY}) and synced across windows (lib/web/synced.ts), like the
 * per-site zoom.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { parseWebUrl } from "../web/url.ts";

/** The localStorage key; bump the suffix when the shape changes incompatibly. */
export const ALLOWED_SITES_STORAGE_KEY = "qutty.web-blocking-allowed.v1";

/** The most sites remembered (the oldest go first). */
const MAX_ALLOWED_SITES = 1000;

/** The sites let through, oldest first. */
export interface AllowedSites {
  readonly hosts: readonly string[];
}

export const NO_ALLOWED_SITES: AllowedSites = { hosts: [] };

/** A host as it is kept: lower case, without a trailing dot or a leading `www.`. */
function hostKey(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, "");
  return h.startsWith("www.") && h.length > 4 ? h.slice(4) : h;
}

/** The site page `url` is on (`""`: not an http(s) page). */
export function siteOf(url: string): string {
  const parsed = parseWebUrl(url);
  return parsed ? hostKey(parsed.hostname) : "";
}

/** The allowed entry that covers page `url` (its site or a parent domain), if any. */
export function allowedEntryFor(
  a: AllowedSites,
  url: string,
): string | undefined {
  const site = siteOf(url);
  if (!site) return undefined;
  return a.hosts.find((h) => site === h || site.endsWith(`.${h}`));
}

/** Whether content blocking lets page `url` through. */
export function isSiteAllowed(a: AllowedSites, url: string): boolean {
  return allowedEntryFor(a, url) !== undefined;
}

/**
 * Let page `url`'s site through (`allowed`), or block it again: the entry that covers it goes
 * (a parent domain's too, so the page is blocked as asked). Unchanged: the same object.
 */
export function setSiteAllowed(
  a: AllowedSites,
  url: string,
  allowed: boolean,
): AllowedSites {
  const site = siteOf(url);
  if (!site || isSiteAllowed(a, url) === allowed) return a;
  if (!allowed) {
    return {
      hosts: a.hosts.filter((h) => !(site === h || site.endsWith(`.${h}`))),
    };
  }
  const hosts = [...a.hosts, site];
  return { hosts: hosts.slice(Math.max(0, hosts.length - MAX_ALLOWED_SITES)) };
}

/** A stored or synced list, checked. */
export function sanitizeAllowedSites(raw: unknown): AllowedSites {
  const src = raw && typeof raw === "object"
    ? (raw as { hosts?: unknown }).hosts
    : undefined;
  if (!Array.isArray(src)) return NO_ALLOWED_SITES;
  const hosts: string[] = [];
  for (const h of src.slice(-MAX_ALLOWED_SITES)) {
    if (typeof h !== "string" || h.length > 253) continue;
    const key = hostKey(h);
    if (!/^[a-z0-9.:[\]-]+$/.test(key) || hosts.includes(key)) continue;
    hosts.push(key);
  }
  return { hosts };
}
