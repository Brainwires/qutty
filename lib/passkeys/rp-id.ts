/**
 * Which relying party id (rpId) an origin may claim, and which origins may use WebAuthn at all.
 *
 * An rpId is the origin's host or a registrable-domain suffix of it (HTML's "is a registrable
 * domain suffix of or is equal to"): `accounts.google.com` may claim `google.com`, never `com`
 * (a public suffix) and never `evil.com`. The public suffixes come from the Public Suffix List
 * as shipped in the `tldts` npm package (its ICANN and private sections: `github.io` is a suffix
 * too), which is updated by bumping the dependency.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { parse } from "tldts";

const PSL = { allowPrivateDomains: true } as const;

/**
 * The host of a serialized web origin WebAuthn may run on: https, or http on `localhost` (for
 * testing). `null` for anything else (http elsewhere, an opaque origin, a string that is not an
 * origin as the engine serializes one).
 */
export function webauthnOriginHost(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  if (url.protocol === "https:") return url.hostname;
  if (url.protocol === "http:" && url.hostname === "localhost") {
    return url.hostname;
  }
  return null;
}

/**
 * `rpId` as a host in its canonical form (lower case, punycode), or `null` when it is not a bare
 * host name in that form already: no scheme, port, path or user, no upper case. The rpId is
 * hashed byte for byte into every assertion, so a spelling the relying party's server would not
 * hash the same way is refused rather than normalized.
 */
function canonicalHost(rpId: string): string | null {
  if (!rpId || /[\s/\\?#@:[\]]/.test(rpId)) return null;
  try {
    const url = new URL(`https://${rpId}/`);
    return url.hostname === rpId ? rpId : null;
  } catch {
    return null;
  }
}

/**
 * Whether a page on `host` (an origin's host, as the URL parser gives it) may use `rpId`:
 * equal, or a registrable-domain suffix that is not a public suffix. An IP address is not a
 * domain, so it has no rpId at all (WebAuthn asks for a "valid domain").
 */
export function rpIdAllowed(host: string, rpId: string): boolean {
  if (!host || canonicalHost(rpId) === null) return false;
  const own = parse(host, PSL);
  const claimed = parse(rpId, PSL);
  if (own.isIp || claimed.isIp) return false;
  if (rpId === host) return true;
  if (!host.endsWith(`.${rpId}`)) return false;
  // A public suffix, by its own entry in the list or as (a parent of) the host's suffix.
  if (claimed.publicSuffix === rpId) return false;
  const suffix = own.publicSuffix;
  if (!suffix || suffix === rpId || suffix.endsWith(`.${rpId}`)) return false;
  return true;
}
