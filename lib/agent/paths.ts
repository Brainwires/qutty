/**
 * The Coding tiles' file paths, of both OS families: made absolute against the session's folder,
 * normalized (`.`, `..`, repeated separators), and compared. A path's family is its shape, not
 * the OS this runs on (lib/os-path.ts), so the Windows rules run in the unit tests of any OS:
 *
 * - **POSIX** (`/x`): `/` separators, compared case-sensitively.
 * - **Windows**: a drive path (`C:\x`, `C:/x`), a UNC path (`\\server\share\x`), or either behind
 *   the `\\?\` prefix (`\\?\C:\x`, `\\?\UNC\server\share\x`). Both separators count; the result
 *   is written with `\` and an upper-case drive letter, and compared without regard to ASCII case
 *   (NTFS's default). `..` never climbs above the root (the drive, or `\\server\share`). A
 *   drive-relative (`C:x`) or root-relative (`\x`) path is not absolute and has no folder to be
 *   taken from.
 *
 * `strict` (the permission rules, lib/agent/permission-rules.ts) refuses what Windows would read
 * differently from the text: a `\\?\` path with `/`, `.` or `..` in it (the prefix turns
 * normalization off, so `..` would not mean the parent), a `\\.\` device path, a segment with
 * `:` (an alternate data stream: `a.txt::$DATA` is `a.txt`) or a character Windows forbids in a
 * name, and a segment that ends in `.` or a space (Windows drops those: `src.` is `src`).
 *
 * Pure and client-safe.
 *
 * @module
 */

/** A parsed absolute path. */
interface Parsed {
  /** `""` (POSIX), `C:` (a drive), `\\server\share` (UNC). */
  root: string;
  parts: string[];
  windows: boolean;
}

/** A name character Windows forbids (besides the separators), or a control character. */
// deno-lint-ignore no-control-regex
const WIN_BAD_CHAR = /[<>:"|?*\x00-\x1f]/;

/** The root of a Windows absolute path and the rest (`undefined`: not one, or refused). */
function winRoot(
  path: string,
  strict: boolean,
): { root: string; rest: string } | undefined {
  let p = path;
  // `\\?\`: the path as the file system gets it, no normalization.
  const verbatim = /^\\\\\?\\/.exec(p);
  if (verbatim) {
    p = p.slice(4);
    if (strict && (p.includes("/") || /(^|\\)\.{1,2}(\\|$)/.test(p))) {
      return undefined;
    }
    const unc = /^UNC\\(.*)$/i.exec(p);
    if (unc) p = `\\\\${unc[1]}`;
    else if (!/^[A-Za-z]:\\/.test(p)) return undefined;
  } else if (/^\\\\\.\\/.test(p)) {
    // `\\.\`: the device namespace (`\\.\C:\x`, `\\.\pipe\x`).
    if (strict) return undefined;
    p = p.slice(4);
    if (!/^[A-Za-z]:[\\/]/.test(p)) return undefined;
  }
  const drive = /^([A-Za-z]):[\\/](.*)$/s.exec(p);
  if (drive) return { root: `${drive[1].toUpperCase()}:`, rest: drive[2] };
  const unc = /^\\[\\/]([^\\/]+)[\\/]+([^\\/]+)(.*)$/s.exec(p);
  if (unc) return { root: `\\\\${unc[1]}\\${unc[2]}`, rest: unc[3] };
  return undefined;
}

/** `rest`'s segments with `.` and `..` resolved (`..` stops at the root). */
function resolveParts(
  rest: string,
  windows: boolean,
  strict: boolean,
  base: string[] = [],
): string[] | undefined {
  const out = [...base];
  for (const seg of rest.split(windows ? /[\\/]/ : "/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      out.pop();
      continue;
    }
    if (
      windows && strict && (WIN_BAD_CHAR.test(seg) || /[. ]$/.test(seg))
    ) return undefined;
    out.push(seg);
  }
  return out;
}

/** `path` parsed as an absolute path (`undefined`: not absolute, or refused). */
function parseAbs(path: string, strict: boolean): Parsed | undefined {
  if (path.includes("\0")) return undefined;
  const win = winRoot(path, strict);
  if (win) {
    const parts = resolveParts(win.rest, true, strict);
    return parts && { root: win.root, parts, windows: true };
  }
  // A Windows-looking path that is not absolute (`C:x`, `\x`, `\\?\` of something else).
  if (/^[A-Za-z]:/.test(path) || path.startsWith("\\")) return undefined;
  if (!path.startsWith("/")) return undefined;
  const parts = resolveParts(path, false, strict);
  return parts && { root: "", parts, windows: false };
}

/** `path` parsed, a relative one taken from `cwd` (`undefined`: it cannot be made absolute). */
function parse(
  path: string,
  cwd: string | undefined,
  strict: boolean,
): Parsed | undefined {
  if (!path) return undefined;
  const abs = parseAbs(path, strict);
  if (abs) return abs;
  if (/^[A-Za-z]:/.test(path) || /^[\\/]/.test(path) || !cwd) return undefined;
  const base = parseAbs(cwd, strict);
  if (!base) return undefined;
  const parts = resolveParts(
    path,
    base.windows,
    strict,
    base.parts,
  );
  return parts && { ...base, parts };
}

/** A parsed path as text. */
function format(p: Parsed): string {
  if (!p.windows) return `/${p.parts.join("/")}`;
  if (p.root.endsWith(":")) return `${p.root}\\${p.parts.join("\\")}`;
  return [p.root, ...p.parts].join("\\");
}

/**
 * `path` absolute and normalized, a relative one taken from `cwd`; `undefined` when it cannot be
 * made absolute (or, `strict`, when Windows could read it otherwise: see the module docs).
 */
export function normalizeAgentPath(
  path: string,
  cwd?: string,
  strict = false,
): string | undefined {
  const p = parse(path, cwd, strict);
  return p && format(p);
}

/** ASCII lower case (NTFS folds case; a non-ASCII letter must match exactly here). */
const asciiLower = (s: string) =>
  s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/** Two normalized paths' segments compared: `-1` path is not under `dir`, else how many deeper. */
function depthUnder(path: string, dir: string): number {
  const p = parseAbs(path, false);
  const d = parseAbs(dir, false);
  if (!p || !d || p.windows !== d.windows) return -1;
  const eq = p.windows
    ? (a: string, b: string) => asciiLower(a) === asciiLower(b)
    : (a: string, b: string) => a === b;
  if (!eq(p.root, d.root) || p.parts.length < d.parts.length) return -1;
  for (let i = 0; i < d.parts.length; i++) {
    if (!eq(p.parts[i], d.parts[i])) return -1;
  }
  return p.parts.length - d.parts.length;
}

/** Whether two normalized absolute paths name the same file (Windows: ignoring ASCII case). */
export function samePath(a: string, b: string): boolean {
  return depthUnder(a, b) === 0;
}

/** Whether normalized `path` is strictly inside normalized folder `dir`. */
export function isStrictlyUnder(path: string, dir: string): boolean {
  return depthUnder(path, dir) > 0;
}

/** The folder a normalized absolute path is in (a root is its own). */
export function parentOf(path: string): string {
  const p = parseAbs(path, false);
  if (!p) return path;
  return format({ ...p, parts: p.parts.slice(0, -1) });
}

/**
 * Normalized `path` relative to normalized folder `root`, with `/` separators (`.` for the folder
 * itself); `undefined` when it is not inside.
 */
export function relativeTo(path: string, root: string): string | undefined {
  const depth = depthUnder(path, root);
  if (depth < 0) return undefined;
  if (depth === 0) return ".";
  const p = parseAbs(path, false)!;
  return p.parts.slice(p.parts.length - depth).join("/");
}
