/**
 * HTTPS-Only mode for web tiles (Settings → Links & web → Browser): upgrades `http://`
 * navigations to `https://` and warns before falling back to an unencrypted connection when
 * HTTPS fails. Loopback hosts (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`) are exempt so
 * local development servers keep working.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { parseWebUrl } from "./url.ts";

/** Warning shown when an HTTPS-Only upgrade fails and the user may fall back to HTTP. */
export interface HttpsUpgradeWarning {
  /** The original unencrypted `http://` URL. */
  httpUrl: string;
  /** The `https://` URL that was tried and failed. */
  httpsUrl: string;
  /** Display host (e.g. `legacy.example.com`). */
  host: string;
  /** Engine error text, when reported. */
  error?: string;
}

/** Whether `hostname` is a local loopback address (exempt from HTTPS-Only upgrades). */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(h);
}

/** Normalized host key (`host`, lower-case) for session-scoped HTTP exceptions, or `""`. */
export function httpsOnlyHostKey(url: string): string {
  const parsed = parseWebUrl(url);
  return parsed ? parsed.host.toLowerCase() : "";
}

/**
 * Apply HTTPS-Only mode to `url`. When `enabled` is true and `url` is a non-loopback `http://`
 * URL whose host is not in `allowedHosts`, returns the upgraded `https://` URL alongside
 * `upgradedFrom` (the original `http://` href). Otherwise returns `{ url }` unchanged.
 */
export function upgradeToHttps(
  url: string,
  enabled: boolean,
  allowedHosts: ReadonlySet<string>,
): { url: string; upgradedFrom?: string } {
  if (!enabled) return { url };
  const parsed = parseWebUrl(url);
  if (!parsed || parsed.protocol !== "http:") return { url };
  if (isLoopbackHost(parsed.hostname)) return { url };
  if (allowedHosts.has(parsed.host.toLowerCase())) return { url };
  const upgraded = new URL(parsed.href);
  upgraded.protocol = "https:";
  if (upgraded.port === "80") upgraded.port = "";
  return { url: upgraded.href, upgradedFrom: parsed.href };
}
