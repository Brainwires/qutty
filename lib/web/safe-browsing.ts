/**
 * Local privacy-preserving phishing & malware protection for web tiles (Safe Browsing hash-prefix
 * matching — never sends raw URLs or browsing history over the network).
 *
 * Implements the Google Safe Browsing v4 URL canonicalization and suffix/prefix expression rules:
 * each http(s) URL is normalized into host/path candidate expressions, hashed locally with
 * synchronous SHA-256 (`lib/hub/sha256.ts`), and matched against bundled / locally-supplied
 * threat hash prefixes.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { sha256Hex } from "../hub/sha256.ts";

/** Category of a Safe Browsing threat match. */
export type ThreatKind = "phishing" | "malware" | "unwanted";

/** A local threat hash entry (`prefix`: lowercase hex SHA-256 prefix, 8..64 hex chars). */
export interface ThreatHashEntry {
  readonly prefix: string;
  readonly kind: ThreatKind;
}

/** Warning state shown in a web tile when navigation hits a threat hash. */
export interface SafeBrowsingWarning {
  readonly url: string;
  readonly host: string;
  readonly kind: ThreatKind;
}

/** Standard Safe Browsing verification fixtures hashed locally (never sent over the network). */
const BUILTIN_THREATS: readonly ThreatHashEntry[] = [
  {
    prefix: sha256Hex("testsafebrowsing.appspot.com/s/phishing.html"),
    kind: "phishing",
  },
  {
    prefix: sha256Hex("testsafebrowsing.appspot.com/s/malware.html"),
    kind: "malware",
  },
  {
    prefix: sha256Hex("testsafebrowsing.appspot.com/s/unwanted.html"),
    kind: "unwanted",
  },
  {
    prefix: sha256Hex("ianfette.org/"),
    kind: "malware",
  },
];

const BUILTIN_BY_PREFIX8 = (() => {
  const map = new Map<string, ThreatHashEntry[]>();
  for (const e of BUILTIN_THREATS) {
    const key = e.prefix.slice(0, 8);
    const list = map.get(key) ?? [];
    list.push(e);
    map.set(key, list);
  }
  return map;
})();

/** Canonicalize an http(s) URL per Safe Browsing v4 (`host/path[?query]`), or `null` if non-web. */
export function canonicalizeSafeBrowsingUrl(
  raw: string,
): { host: string; path: string; query: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/\.{2,}/g, ".");
  if (
    !host || host === "localhost" || host === "127.0.0.1" || host === "[::1]"
  ) {
    return null;
  }
  // Normalize path (collapse consecutive slashes; URL constructor already resolves /./ and /../).
  const path = (u.pathname || "/").replace(/\/{2,}/g, "/");
  const query = u.search ? u.search.slice(1) : "";
  return { host, path, query };
}

/**
 * Generate the Safe Browsing v4 host-suffix × path-prefix expressions for `raw` (up to 5 hosts
 * × up to 6 paths = max 30 expressions).
 */
export function safeBrowsingExpressions(raw: string): string[] {
  const c = canonicalizeSafeBrowsingUrl(raw);
  if (!c) return [];

  // Host suffixes: exact host plus up to 4 parent domains (skipping IPv4/IPv6 literals).
  const hosts: string[] = [c.host];
  const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(c.host) || c.host.startsWith("[");
  if (!isIp) {
    const labels = c.host.split(".");
    const start = Math.max(1, labels.length - 5);
    for (let i = start; i < labels.length - 1; i++) {
      const suffix = labels.slice(i).join(".");
      if (!hosts.includes(suffix)) hosts.push(suffix);
    }
  }

  // Path prefixes: full path + query, full path, `/`, and up to 3 intermediate segments.
  const paths: string[] = [];
  const addPath = (p: string) => {
    if (!paths.includes(p)) paths.push(p);
  };
  if (c.query) addPath(`${c.path}?${c.query}`);
  addPath(c.path);
  addPath("/");
  const segments = c.path.split("/").filter(Boolean);
  let cur = "";
  for (let i = 0; i < Math.min(segments.length - 1, 3); i++) {
    cur += `/${segments[i]}`;
    addPath(`${cur}/`);
  }

  const out: string[] = [];
  for (const h of hosts) {
    for (const p of paths) out.push(`${h}${p}`);
  }
  return out;
}

/** Normalized host key for per-session Safe Browsing overrides. */
export function safeBrowsingHostKey(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:"
      ? u.hostname.toLowerCase()
      : "";
  } catch {
    return "";
  }
}

/**
 * Check `url` locally against Safe Browsing SHA-256 hash prefixes. Returns a warning descriptor
 * when matched (and not bypassed in `allowedHosts`), or `null` when safe.
 */
export function checkSafeBrowsing(
  url: string,
  opts?: {
    enabled?: boolean;
    allowedHosts?: ReadonlySet<string>;
    extraThreats?: readonly ThreatHashEntry[];
  },
): SafeBrowsingWarning | null {
  if (opts?.enabled === false) return null;
  const host = safeBrowsingHostKey(url);
  if (!host) return null;
  if (opts?.allowedHosts?.has(host)) return null;

  const expressions = safeBrowsingExpressions(url);
  if (expressions.length === 0) return null;

  const extra = opts?.extraThreats;
  for (const expr of expressions) {
    const hash = sha256Hex(expr);
    const bucket = BUILTIN_BY_PREFIX8.get(hash.slice(0, 8));
    if (bucket) {
      for (const entry of bucket) {
        if (hash.startsWith(entry.prefix)) {
          return { url, host, kind: entry.kind };
        }
      }
    }
    if (extra) {
      for (const entry of extra) {
        const p = entry.prefix.toLowerCase();
        if (p.length >= 8 && hash.startsWith(p)) {
          return { url, host, kind: entry.kind };
        }
      }
    }
  }
  return null;
}

/** User-facing title and description for a Safe Browsing warning interstitial. */
export function safeBrowsingCopy(
  kind: ThreatKind,
): { title: string; detail: string } {
  switch (kind) {
    case "phishing":
      return {
        title: "Deceptive site ahead",
        detail:
          "Attackers on this site may trick you into doing something dangerous like installing software or revealing personal information (passwords, phone numbers, or credit cards).",
      };
    case "malware":
      return {
        title: "Dangerous site ahead (malware)",
        detail:
          "This site may attempt to install harmful programs that steal or delete your information.",
      };
    case "unwanted":
      return {
        title: "The site ahead contains harmful programs",
        detail:
          "Attackers on this site might attempt to trick you into installing programs that harm your browsing experience.",
      };
  }
}
