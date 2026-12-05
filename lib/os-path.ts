/**
 * Path shapes of both OS families, as plain string checks: a POSIX absolute path (`/x`), a
 * Windows drive path (`C:\x`, `C:/x`) or a UNC path (`\\server\share\x`). Pure and client-safe:
 * the page and the desktop side both use it, and nothing depends on the OS it runs on, so a
 * Windows path is understood on a Mac test machine too.
 *
 * @module
 */

/** A Windows absolute path: a drive letter with a separator (`C:\`, `C:/`) or a UNC `\\server\…`. */
export function isWindowsAbsolute(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\/]/.test(path);
}

/** An absolute path of either family: `/…`, `C:\…`, `C:/…` or `\\server\…`. */
export function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || isWindowsAbsolute(path);
}

/** `path` with every backslash as a slash (`C:\a\b` → `C:/a/b`): one separator to compare and split on. */
export function toSlashes(path: string): string {
  return path.replaceAll("\\", "/");
}

/**
 * `parts` joined onto `base` with the separator `base` already uses: a backslash when it is a
 * Windows path written with backslashes, else a slash. Trailing separators of `base` are dropped.
 */
export function joinLike(base: string, ...parts: string[]): string {
  const sep = isWindowsAbsolute(base) && base.includes("\\") ? "\\" : "/";
  const head = base.length > 1 ? base.replace(/[\\/]+$/, "") : base;
  return [head === "/" ? "" : head, ...parts].join(sep);
}

/** The folder `path` is in, by either separator (`/a/b` → `/a`, `C:\a\b` → `C:\a`, `/a` → `/`). */
export function parentDir(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (at < 0) return trimmed;
  const head = trimmed.slice(0, at);
  // `C:\a` → `C:\` (a drive's root keeps its separator), `/a` → `/`.
  if (/^[A-Za-z]:$/.test(head)) return `${head}${trimmed[at]}`;
  return head || trimmed[at];
}
