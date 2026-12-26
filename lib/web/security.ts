/**
 * TLS security indicators, X.509 certificate metadata formatting, and certificate error copy
 * for Qutty's web tiles (Denext 4.29.0 `securityInfo`, `security-changed`, `certificate-error`).
 *
 * Pure and client-safe.
 *
 * @module
 */

import { isLocalHtmlFileUrl, localHtmlFilePath } from "./file-url.ts";
import { isAppPage, parseAppPage, parseWebUrl } from "./url.ts";

/** Parsed X.509 certificate metadata (mirrors Denext `WebViewCertificateInfo`). */
export interface WebCertificateInfo {
  subject: string;
  issuer: string;
  validFromMs?: number;
  validToMs?: number;
  sha256Fingerprint: string;
  pem: string;
}

/** Overall transport security state (mirrors Denext `WebViewSecurityState`). */
export type WebSecurityState = "secure" | "insecure" | "mixed" | "unknown";

/** TLS and certificate information for a web tile (mirrors Denext `WebViewSecurityInfo`). */
export interface WebSecurityInfo {
  state: WebSecurityState;
  protocol?: string;
  cipher?: string;
  errors?: string[];
  certificate?: WebCertificateInfo;
  chain?: WebCertificateInfo[];
}

/** Pending or cancelled TLS certificate error event (mirrors Denext `WebViewCertErrorEvent`). */
export interface WebCertError {
  id: number;
  state: "requested" | "cancelled";
  url?: string;
  host?: string;
  isMainFrame?: boolean;
  errors?: string[];
  certificate?: WebCertificateInfo;
  chain?: WebCertificateInfo[];
}

/** Address-bar security badge presentation. */
export interface SecurityBadge {
  kind: "secure" | "insecure" | "mixed" | "local-file" | "app" | "unknown";
  icon: "lock" | "warn" | "page";
  /** Short pill label next to the icon (`undefined` for clean HTTPS lock). */
  shortLabel?: string;
  /** Accessible / popover heading. */
  title: string;
  /** Tooltip / popover subtitle. */
  detail: string;
}

/**
 * Parse an X.509 distinguished name (`"CN=example.com, O=Example Inc, C=US"`) into a map of
 * uppercase keys to values. Tolerates escaped commas and spaces.
 */
export function parseDistinguishedName(dn: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!dn) return out;
  // Split on unescaped commas or slashes (OpenSSL slash-separated DN format).
  const parts: string[] = [];
  let cur = "";
  let escaped = false;
  for (const ch of dn) {
    if (escaped) {
      cur += ch;
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === ",") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const val = part.slice(eq + 1).trim();
    if (key && val && !(key in out)) out[key] = val;
  }
  return out;
}

/** Short display name of a certificate (its `CN`, else `O`, else raw `subject`). */
export function certificateCommonName(
  cert: Pick<WebCertificateInfo, "subject">,
): string {
  const dn = parseDistinguishedName(cert.subject);
  return dn.CN || dn.O || cert.subject || "Unknown certificate";
}

/** Short display name of a certificate's issuer (`CN`, else `O`, else raw `issuer`). */
export function certificateIssuerName(
  cert: Pick<WebCertificateInfo, "issuer">,
): string {
  const dn = parseDistinguishedName(cert.issuer);
  return dn.O || dn.CN || cert.issuer || "Unknown issuer";
}

/** Format a certificate epoch timestamp as a readable UTC date string, or `"Unknown"`. */
export function formatCertDate(ms?: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "Unknown";
  try {
    return new Date(ms).toISOString().replace("T", " ").replace(
      /\.\d{3}Z$/,
      " UTC",
    );
  } catch {
    return "Unknown";
  }
}

/** Validity status of a certificate relative to `nowMs`. */
export function certValidityStatus(
  cert: Pick<WebCertificateInfo, "validFromMs" | "validToMs">,
  nowMs: number = Date.now(),
): "valid" | "expired" | "not_yet_valid" | "unknown" {
  const hasFrom = typeof cert.validFromMs === "number" &&
    Number.isFinite(cert.validFromMs);
  const hasTo = typeof cert.validToMs === "number" &&
    Number.isFinite(cert.validToMs);
  if (!hasFrom && !hasTo) return "unknown";
  if (hasFrom && nowMs < cert.validFromMs!) return "not_yet_valid";
  if (hasTo && nowMs > cert.validToMs!) return "expired";
  return "valid";
}

/** Human-readable explanation for TLS certificate error codes from Denext / platform engines. */
export function formatCertErrorReason(
  codes?: readonly string[],
): { headline: string; detail: string; tags: string[] } {
  const list = (codes ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean);
  const unique = [...new Set(list)];
  if (unique.length === 0) {
    return {
      headline: "Certificate verification failed",
      detail:
        "This server could not prove its identity. Its security certificate is not trusted by your operating system.",
      tags: ["certificate_error"],
    };
  }
  const has = (needle: string) => unique.some((c) => c.includes(needle));
  if (has("expired") || has("date")) {
    return {
      headline: "This site's security certificate has expired",
      detail:
        "The certificate is no longer valid, or your device's clock is incorrect. Attackers could intercept information sent to this site.",
      tags: unique,
    };
  }
  if (has("name_mismatch") || has("hostname") || has("common_name")) {
    return {
      headline: "This certificate does not match the site's address",
      detail:
        "The server presented a certificate issued for a different domain name. This may indicate a misconfiguration or an attacker intercepting your connection.",
      tags: unique,
    };
  }
  if (has("revoked")) {
    return {
      headline: "This site's security certificate was revoked",
      detail:
        "The certificate authority revoked this certificate. Do not trust or enter sensitive information on this page.",
      tags: unique,
    };
  }
  if (has("self_signed") || has("untrusted") || has("authority")) {
    return {
      headline: "This site's certificate is not from a trusted authority",
      detail:
        "The certificate is self-signed or issued by an unrecognized authority. Your connection may not be private.",
      tags: unique,
    };
  }
  if (has("weak")) {
    return {
      headline: "This site uses a weak security certificate",
      detail:
        "The certificate uses a cryptographic algorithm or key length that is no longer considered secure.",
      tags: unique,
    };
  }
  return {
    headline: "Your connection is not private",
    detail:
      "The server's security certificate failed verification. Information you send or view on this site could be intercepted.",
    tags: unique,
  };
}

/** Compute the address-bar security indicator badge from `url` and live engine `info`. */
export function securityBadgeOf(
  url: string,
  info?: WebSecurityInfo | null,
): SecurityBadge | null {
  if (isAppPage(url)) {
    const kind = parseAppPage(url);
    return {
      kind: "app",
      icon: "page",
      shortLabel: "App",
      title: "Qutty internal page",
      detail: kind === "history"
        ? "Built-in Qutty History page rendered locally."
        : "Built-in Qutty page rendered locally.",
    };
  }
  if (isLocalHtmlFileUrl(url)) {
    const path = localHtmlFilePath(url) ?? url;
    return {
      kind: "local-file",
      icon: "page",
      shortLabel: "File",
      title: "Local file",
      detail: `Loaded directly from ${path}`,
    };
  }
  const parsed = parseWebUrl(url);
  if (!parsed) return null;

  const isHttps = parsed.protocol === "https:";
  const state: WebSecurityState = info?.state && info.state !== "unknown"
    ? info.state
    : isHttps
    ? "secure"
    : "insecure";

  const tlsSummary = [info?.protocol, info?.cipher].filter(Boolean).join(" · ");

  if (state === "secure" && isHttps) {
    return {
      kind: "secure",
      icon: "lock",
      title: "Connection is secure",
      detail: tlsSummary
        ? `Encrypted connection (${tlsSummary}).`
        : "Your connection to this site is encrypted (HTTPS).",
    };
  }
  if (state === "mixed") {
    return {
      kind: "mixed",
      icon: "warn",
      shortLabel: "Mixed",
      title: "Connection is not fully secure",
      detail:
        "Parts of this page (such as images or scripts) were loaded over an unencrypted connection.",
    };
  }
  return {
    kind: "insecure",
    icon: "warn",
    shortLabel: "Not secure",
    title: "Connection is not secure",
    detail: isHttps && info?.errors?.length
      ? `Certificate warning (${info.errors.join(", ")}).`
      : "Information sent on this page is not encrypted.",
  };
}

/** Format resident process memory bytes for display (e.g. `48.2 MB`). */
export function formatProcessMemory(bytes?: number): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Format per-tab renderer CPU utilization percentage (Denext 4.32.0+, e.g. `4.2%`). */
export function formatProcessCpu(cpuPercent?: number): string | null {
  if (
    typeof cpuPercent !== "number" || !Number.isFinite(cpuPercent) ||
    cpuPercent < 0
  ) {
    return null;
  }
  return `${cpuPercent.toFixed(1)}%`;
}
