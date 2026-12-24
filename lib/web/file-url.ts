/**
 * Scoped local HTML `file://` URLs for native web tiles (Denext 4.29.0 `loadFile` /
 * `CreateWebViewOptions.fileUrl` + `readAccessUrl`).
 *
 * Security invariants:
 * - Only HTML/web document extensions (`.html`, `.htm`, `.xhtml`, `.xht`, `.mhtml`, `.svg`) are
 *   accepted — arbitrary system files like `file:///etc/passwd` are always refused.
 * - Hostname must be empty or `"localhost"` (no remote SMB/UNC hosts).
 * - `readAccessUrlForFile` scopes read access to the file's immediate parent directory so sibling
 *   CSS/JS/images load cleanly, while NEVER widening to the filesystem root (`/`, `/Users`,
 *   `/home`, `/etc`, `/var`, `/tmp`, or Windows drive roots like `C:/` / `C:/Users`). If a file
 *   sits directly inside a shallow/root directory, read access falls back to the file URL itself.
 *
 * Pure and client-safe.
 *
 * @module
 */

/** Longest `file://` URL accepted (matches `lib/web/url.ts`). */
const MAX_FILE_URL = 8192;

/** File extensions a native web tile may render directly from disk. */
const HTML_FILE_EXTS = new Set([
  ".html",
  ".htm",
  ".xhtml",
  ".xht",
  ".mhtml",
  ".svg",
]);

/** Shallow directories that must never be granted directory-wide read access (lowercase). */
const FORBIDDEN_READ_ACCESS_DIRS = new Set([
  "/",
  "/etc",
  "/var",
  "/tmp",
  "/private",
  "/private/tmp",
  "/private/var",
  "/private/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/opt",
  "/system",
  "/library",
  "/applications",
  "/users",
  "/home",
  "/root",
  "/mnt",
  "/volumes",
]);

/** Lowercase extension of `pathname` (including the dot), or empty string. */
function extensionOf(pathname: string): string {
  const base = pathname.slice(pathname.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot).toLowerCase();
}

/**
 * Parse `raw` as a local HTML `file://` URL, or `null` if it is not a safe local HTML file URL.
 *
 * Rejects non-`file:` schemes, remote hosts, NUL bytes, trailing-slash directories, and non-HTML
 * extensions such as `file:///etc/passwd`.
 */
export function parseLocalHtmlFileUrl(raw: string): URL | null {
  if (!raw || raw.length > MAX_FILE_URL || /[\0\r\n]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "file:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "" && host !== "localhost") return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (
    !decoded.startsWith("/") || decoded.endsWith("/") || decoded.includes("\0")
  ) {
    return null;
  }
  if (!HTML_FILE_EXTS.has(extensionOf(decoded))) return null;
  // Normalize `file://localhost/...` to `file:///...` for consistent comparisons and runtime calls.
  if (url.hostname) {
    url = new URL(`file://${url.pathname}${url.search}${url.hash}`);
  }
  return url;
}

/** Whether `raw` is a valid local HTML `file://` URL. */
export function isLocalHtmlFileUrl(raw: string | undefined): boolean {
  return typeof raw === "string" && parseLocalHtmlFileUrl(raw) !== null;
}

/**
 * Convert an absolute local file path (POSIX `/Users/…/index.html` or Windows `C:\…\index.html`)
 * to a normalized `file://` URL, or `null` if it is not a valid local HTML file path.
 */
export function localPathToFileUrl(path: string): string | null {
  const trimmed = path.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return null;
  let posixPath: string;
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    // Windows drive path: `C:\Users\me\a b.html` → `/C:/Users/me/a b.html`
    const normalized = trimmed.replaceAll("\\", "/");
    posixPath = `/${normalized[0].toUpperCase()}${normalized.slice(1)}`;
  } else if (trimmed.startsWith("/")) {
    posixPath = trimmed;
  } else {
    return null;
  }
  const encoded = posixPath
    .split("/")
    .map((seg, i) => {
      // Preserve Windows drive colon (`C:`) as segment 1.
      if (i === 1 && /^[A-Za-z]:$/.test(seg)) return seg;
      return encodeURIComponent(seg);
    })
    .join("/");
  const candidate = `file://${encoded}`;
  return parseLocalHtmlFileUrl(candidate)?.href ?? null;
}

/**
 * Convert a local HTML `file://` URL back to a filesystem path (POSIX or Windows drive path),
 * or `null` if not a local HTML file URL.
 */
export function localHtmlFilePath(raw: string): string | null {
  const url = parseLocalHtmlFileUrl(raw);
  if (!url) return null;
  const decoded = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
}

/**
 * Compute the narrowest safe `readAccessUrl` for a local HTML `file://` URL:
 * - Normally the file's immediate parent directory (`file:///Users/alice/site/`) so sibling
 *   stylesheets, scripts, and images load cleanly.
 * - Never a filesystem root or shallow system/users root (`/`, `/Users`, `/home`, `C:/`,
 *   `C:/Users`) — for those, read access is restricted strictly to the file itself.
 */
export function readAccessUrlForFile(raw: string): string | null {
  const url = parseLocalHtmlFileUrl(raw);
  if (!url) return null;
  // Strip query/hash for the file access grant.
  const cleanFileUrl = `file://${url.pathname}`;
  const slash = url.pathname.lastIndexOf("/");
  if (slash <= 0) return cleanFileUrl;
  const parentEncoded = url.pathname.slice(0, slash);
  const parentDecoded = decodeURIComponent(parentEncoded);
  // Collapse repeated slashes and lowercase so `/TMP`, `//tmp/`, `/USERS/alice`, or
  // `/Users//alice` cannot bypass the forbidden/home directory guard on case-insensitive FSes.
  const parentNorm = parentDecoded.replace(/\/+/g, "/").replace(/\/+$/, "") ||
    "/";
  const parentLower = parentNorm.toLowerCase();

  // Check Windows drive root (`C:`) or `C:/Users` shallow directories.
  if (/^\/[a-z]:$/.test(parentLower)) return cleanFileUrl;
  if (
    /^\/[a-z]:\/(?:users|windows|program files(?: \(x86\))?)$/.test(parentLower)
  ) {
    return cleanFileUrl;
  }
  if (FORBIDDEN_READ_ACCESS_DIRS.has(parentLower)) return cleanFileUrl;
  // Also refuse direct home directories (`/Users/alice`, `/home/alice`) from granting access to
  // the entire home folder if an HTML file sits right at `~/foo.html`.
  if (/^\/(?:users|home)\/[^/]+$/.test(parentLower)) return cleanFileUrl;
  if (/^\/[a-z]:\/users\/[^/]+$/.test(parentLower)) return cleanFileUrl;

  return `file://${parentEncoded.replace(/\/+/g, "/").replace(/\/+$/, "")}/`;
}

/** Short display label for a local HTML `file://` URL (its filename, e.g. `index.html`). */
export function fileUrlLabel(raw: string): string {
  const path = localHtmlFilePath(raw);
  if (!path) return raw.slice(0, 80);
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return (slash >= 0 ? path.slice(slash + 1) : path) || path;
}
