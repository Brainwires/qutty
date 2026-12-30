/**
 * Screen-Recording / Stream Privacy Mode redaction and deterministic
 * pseudonymization for terminal output, UI banners, and logs.
 *
 * Pure, synchronous, and client-safe (FNV-1a 32-bit hashing, zero async crypto).
 *
 * @module
 */

import { detectSecrets, redactSecretMatches } from "./redact.ts";

export interface StreamPrivacyConfig {
  enabled: boolean;
  maskEmails: boolean;
  maskHostnames: boolean;
  maskTokens: boolean;
  maskPaths: boolean;
}

export const DEFAULT_STREAM_PRIVACY: StreamPrivacyConfig = {
  enabled: false,
  maskEmails: true,
  maskHostnames: true,
  maskTokens: true,
  maskPaths: true,
};

/** Sanitize persisted or untrusted stream privacy configuration. */
export function sanitizeStreamPrivacy(raw: unknown): StreamPrivacyConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_STREAM_PRIVACY };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === "boolean"
      ? obj.enabled
      : DEFAULT_STREAM_PRIVACY.enabled,
    maskEmails: typeof obj.maskEmails === "boolean"
      ? obj.maskEmails
      : DEFAULT_STREAM_PRIVACY.maskEmails,
    maskHostnames: typeof obj.maskHostnames === "boolean"
      ? obj.maskHostnames
      : DEFAULT_STREAM_PRIVACY.maskHostnames,
    maskTokens: typeof obj.maskTokens === "boolean"
      ? obj.maskTokens
      : DEFAULT_STREAM_PRIVACY.maskTokens,
    maskPaths: typeof obj.maskPaths === "boolean"
      ? obj.maskPaths
      : DEFAULT_STREAM_PRIVACY.maskPaths,
  };
}

/**
 * Deterministic 4-hex-char tag derived via 32-bit FNV-1a (XOR-folded to 16 bits).
 * Pure, synchronous, and stable across platforms.
 */
function fnv1aShortHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const folded = ((hash ^ (hash >>> 16)) >>> 0) & 0xffff;
  return folded.toString(16).padStart(4, "0");
}

const ALREADY_MASKED_EMAIL_RE = /^user-[0-9a-f]{4}@masked$/i;
const ALREADY_MASKED_HOST_RE = /^host-[0-9a-f]{4}\.local$/i;
const ALREADY_MASKED_USER_RE = /^user-[0-9a-f]{4}$/i;

/** Deterministically pseudonymize an email address as `user-XXXX@masked`. */
export function anonymizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (ALREADY_MASKED_EMAIL_RE.test(normalized)) return normalized;
  return `user-${fnv1aShortHex(normalized)}@masked`;
}

/** Deterministically pseudonymize a hostname or IP as `host-XXXX.local`. */
export function anonymizeHostname(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (ALREADY_MASKED_HOST_RE.test(normalized)) return normalized;
  return `host-${fnv1aShortHex(normalized)}.local`;
}

const BEARER_TOKEN_RE = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi;
const EXTRA_API_TOKEN_RE =
  /\b(?:sk-(?:ant-|proj-|svcacct-|live_|test_)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;

const POSIX_HOME_PATH_RE = /(\/(?:Users|home)\/)([^/\s\\"'`<>:;,()[\]]+)/g;
const WINDOWS_HOME_PATH_RE = /([A-Za-z]:\\Users\\)([^\\\s"'`<>:;,()[\]]+)/g;

const SSH_URL_RE =
  /(\bssh:\/\/(?:[A-Za-z0-9._-]+@)?)([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)/g;
const SSH_CMD_RE =
  /(\b(?:ssh|sftp)\b(?:(?:\s+-[bcDEeFIiJLlmoOpQRSWw]\s+[^\s;|&]+|\s+-[46AaCfGgKkMNnqstVvXxYy]+|\s+--[A-Za-z0-9-]+(?:=[^\s;|&]+)?)*)\s+(?:[A-Za-z0-9._-]+@)?)([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)/g;
const SCP_TARGET_RE =
  /([A-Za-z0-9._-]+@)([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?=:[/~A-Za-z0-9._-])/g;
const SSH_CONFIG_HOST_RE = /(\bHostName\s+)([A-Za-z0-9._-]+)/g;
const IPV4_RE =
  /(?<![A-Za-z0-9.])((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})(?![A-Za-z0-9.])/g;

const EMAIL_RE =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}\b/g;

function maskTokensInText(text: string): string {
  let out = redactSecretMatches(text, detectSecrets(text), () => "[REDACTED]");
  out = out.replace(BEARER_TOKEN_RE, "$1[REDACTED]");
  out = out.replace(EXTRA_API_TOKEN_RE, "[REDACTED]");
  return out;
}

function maskPathsInText(text: string): string {
  let out = text.replace(
    POSIX_HOME_PATH_RE,
    (_m, prefix: string, user: string) => {
      if (ALREADY_MASKED_USER_RE.test(user)) return `${prefix}${user}`;
      return `${prefix}user-${fnv1aShortHex(user.toLowerCase())}`;
    },
  );
  out = out.replace(
    WINDOWS_HOME_PATH_RE,
    (_m, prefix: string, user: string) => {
      if (ALREADY_MASKED_USER_RE.test(user)) return `${prefix}${user}`;
      return `${prefix}user-${fnv1aShortHex(user.toLowerCase())}`;
    },
  );
  return out;
}

function maskHostnamesInText(text: string): string {
  let out = text.replace(
    SSH_URL_RE,
    (_m, prefix: string, host: string) => `${prefix}${anonymizeHostname(host)}`,
  );
  out = out.replace(
    SSH_CMD_RE,
    (_m, prefix: string, host: string) => `${prefix}${anonymizeHostname(host)}`,
  );
  out = out.replace(
    SCP_TARGET_RE,
    (_m, prefix: string, host: string) => `${prefix}${anonymizeHostname(host)}`,
  );
  out = out.replace(
    SSH_CONFIG_HOST_RE,
    (_m, prefix: string, host: string) => `${prefix}${anonymizeHostname(host)}`,
  );
  out = out.replace(IPV4_RE, (ip) => anonymizeHostname(ip));
  return out;
}

function maskEmailsInText(text: string): string {
  return text.replace(EMAIL_RE, (email) => {
    const at = email.indexOf("@");
    if (at !== -1) {
      const domain = email.slice(at + 1);
      if (ALREADY_MASKED_HOST_RE.test(domain)) {
        // Already masked as an SSH/SCP remote target host.
        return email;
      }
    }
    return anonymizeEmail(email);
  });
}

/**
 * Redact sensitive strings for screen sharing / recording according to `config`.
 * Returns `text` completely untouched when `config.enabled` is `false`.
 */
export function redactForStream(
  text: string,
  config: StreamPrivacyConfig,
): string {
  if (!config.enabled || !text) return text;

  let out = text;
  if (config.maskTokens) {
    out = maskTokensInText(out);
  }
  if (config.maskPaths) {
    out = maskPathsInText(out);
  }
  if (config.maskHostnames) {
    out = maskHostnamesInText(out);
  }
  if (config.maskEmails) {
    out = maskEmailsInText(out);
  }
  return out;
}
