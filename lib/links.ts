/**
 * Clickable links in terminal output, the pure half: what counts as a link in a line of text
 * (URLs, then local paths with an optional `:line[:col]`), where a path points (against the
 * tile's directory and the home folder), and how the configured editor command becomes an argv.
 * lib/terminal-links.ts wires this to xterm.js; desktop/links.ts checks and opens what it finds.
 *
 * Detection rules:
 *
 * - **URLs**: `http://`, `https://`, `file://` and `mailto:` up to whitespace, quotes or `<>`.
 *   Trailing punctuation (`.,;:!?'"*`) is trimmed, and so is a closing bracket that has no
 *   opening one inside the link (`(see https://x.y/a)` → `https://x.y/a`; a Wikipedia
 *   `…/Foo_(bar)` keeps its own pair). An `http(s)` link needs a host, a `mailto:` an address.
 * - **Paths**: absolute (`/…`), home (`~/…`), explicitly relative (`./…`, `../…`) or a bare
 *   relative one that either has a `/` (`src/x.ts`) or a file extension with a letter in it
 *   (`main.rs`, not `1.2.3`). A path needs a letter somewhere, so `12:30`, `3/4` and `1.2.3` are
 *   never candidates. A path inside a URL is not one. Trailing dots are trimmed (end of a
 *   sentence). These are only candidates: a local path is linked when it exists.
 * - **Windows paths**, on every OS (the check for existence sorts them out): a drive path
 *   (`C:\src\a.ts`, `C:/src/a.ts`), a UNC path (`\\server\share\a.txt`), `~\…`, `.\…`, `..\…`,
 *   and a bare relative one with backslashes when its last part has an extension (`src\a.cs`,
 *   not `a\nb`, which is more likely an escape). `file:///C:/…` is a URL like any `file:` one.
 * - **Line and column** after a path: `file:42`, `file:42:7` (compilers, test runners, stack
 *   traces like `at fn (file:42:7)`), `file(42,7)` / `file(42)` (tsc, MSBuild), and Python's
 *   `File "path", line 42`.
 *
 * Client-safe and pure.
 *
 * @module
 */

import { join, normalize } from "@std/path/posix";
import { join as winJoin, normalize as winNormalize } from "@std/path/windows";
import { addressToUrl, isStartPage, START_PAGE } from "./web/url.ts";
import {
  DEFAULT_SEARCH_ENGINE,
  isSearchEngineId,
  sanitizeSearchTemplate,
  type SearchEngineId,
} from "./web/search.ts";
import { type BlockingMode, isBlockingMode } from "./blocking/lists.ts";
import { isAbsolutePath, isWindowsAbsolute } from "./os-path.ts";
import { powershellQuote } from "./hub/launch.ts";

// ---------------------------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------------------------

/** A URL found in a line: `[start, end)` are string offsets into it. */
export interface UrlMatch {
  kind: "url";
  start: number;
  end: number;
  /** The text as printed (trimmed), which is also what is opened. */
  text: string;
}

/** A path found in a line, with the line and column it names (if any). */
export interface PathMatch {
  kind: "path";
  start: number;
  end: number;
  /** The whole linked text, the `:line:col` suffix included. */
  text: string;
  /** The path as printed (`~/x`, `./src/a.ts`, `/etc/hosts`). */
  path: string;
  line?: number;
  col?: number;
}

export type LinkMatch = UrlMatch | PathMatch;

// deno-lint-ignore no-control-regex
const URL_RE = /\b(?:https?:\/\/|file:\/\/|mailto:)[^\s<>"'`\x00-\x1f\x7f]+/gi;
const TRAILING = new Set([".", ",", ";", ":", "!", "?", "'", '"', "*"]);
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function count(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/**
 * `text` without trailing punctuation and without closing brackets that have no opening one in
 * it, repeatedly (`https://x.y/a).` → `https://x.y/a`).
 */
export function trimLinkEnd(text: string): string {
  let out = text;
  for (;;) {
    const last = out.at(-1);
    if (last === undefined) return out;
    const open = CLOSERS[last];
    if (TRAILING.has(last) || (open && count(out, last) > count(out, open))) {
      out = out.slice(0, -1);
      continue;
    }
    return out;
  }
}

/** Whether `text` is a URL Qutty opens: http(s) with a host, file with a path, mailto with an address. */
export function isOpenableUrl(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  switch (url.protocol) {
    case "http:":
    case "https:":
      return url.hostname !== "";
    case "file:":
      return url.pathname.startsWith("/") && url.pathname.length > 1;
    case "mailto:":
      try {
        return /^[^@\s/]+@[^@\s/]+$/.test(decodeURIComponent(url.pathname));
      } catch {
        return false;
      }
    default:
      return false;
  }
}

/** The URLs in `line`, left to right. */
export function findUrls(line: string): UrlMatch[] {
  const out: UrlMatch[] = [];
  for (const m of line.matchAll(URL_RE)) {
    const text = trimLinkEnd(m[0]);
    if (!isOpenableUrl(text)) continue;
    out.push({ kind: "url", start: m.index, end: m.index + text.length, text });
  }
  return out;
}

/** One path segment's characters (letters and digits of any script, `_ . @ + -`). */
const NAME = String.raw`[\p{L}\p{N}_.@+\-]`;
/** A separator: `/`, or Windows' `\`. */
const SEP = String.raw`[\\/]`;
/**
 * A path candidate: a prefixed one (`/`, `~/`, `./`, `../`, a drive `C:\` or `C:/`, a UNC `\\`,
 * and `~\`, `.\`, `..\`) or a bare one, then an optional `:line[:col]` or `(line[,col])`. Not
 * preceded by a name character or a separator, so a match never starts in the middle of a word.
 */
const PATH_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_.@+\-~/\\])` +
    String
      .raw`((?:[A-Za-z]:${SEP}|\\\\(?=${NAME})|(?:~|\.{1,2})${SEP}|\/)(?:${NAME}+(?:${SEP}${NAME}+)*${SEP}?)?|${NAME}+(?:${SEP}${NAME}+)*${SEP}?)` +
    String.raw`(?::(\d{1,7})(?::(\d{1,7}))?|\((\d{1,7})(?:,\s?(\d{1,7}))?\))?`,
  "gu",
);
/** Python's traceback form: `File "/x/y.py", line 42`. */
const PY_RE = /File "([^"\n]+)", line (\d{1,7})/g;

/** Whether a name ends in an extension with a letter in it (`main.rs`, `README.md`, not `1.2.3`). */
const hasExtension = (name: string) =>
  /^[^.].*\.[\p{L}\p{N}]*\p{L}[\p{L}\p{N}]*$/u.test(name);

/** Whether a (trimmed) path-like token is worth checking. */
function isPathCandidate(path: string): boolean {
  if (!/\p{L}/u.test(path)) return false;
  // A drive needs something after its root (`C:\` alone is not a link).
  if (/^[A-Za-z]:[\\/]/.test(path)) return /[^\\/.]/.test(path.slice(3));
  // A UNC path names at least a server and a share.
  if (path.startsWith("\\\\")) return /^\\\\[^\\/]+[\\/][^\\/]+/.test(path);
  if (/^(?:~|\.{1,2})?[\\/]/.test(path)) {
    // A prefix alone (`/`, `~/`, `./`) or a run of slashes is not a path to open.
    return /[^\\/.~]/.test(path) && !path.startsWith("//");
  }
  if (path.includes("/")) return !path.startsWith("-");
  if (!path.includes("\\")) return hasExtension(path);
  // Backslashes without a prefix (`src\a.cs`): only when the file has an extension, so an
  // escape like `a\nb` in printed text is not a candidate.
  return !path.startsWith("-") &&
    hasExtension(path.slice(path.lastIndexOf("\\") + 1));
}

/** Trailing dots off a path (end of a sentence), except a path that is all dots (`..`). */
function trimPathEnd(path: string): string {
  if (/(?:^|[\\/])\.{1,2}$/.test(path)) return path;
  return path.replace(/\.+$/, "");
}

function overlaps(
  a: { start: number; end: number },
  list: readonly { start: number; end: number }[],
): boolean {
  return list.some((b) => a.start < b.end && b.start < a.end);
}

/** The path candidates in `line` outside the given ranges (the URLs), left to right. */
export function findPaths(
  line: string,
  skip: readonly { start: number; end: number }[] = [],
): PathMatch[] {
  const out: PathMatch[] = [];
  for (const m of line.matchAll(PY_RE)) {
    const start = m.index + 'File "'.length;
    const hit: PathMatch = {
      kind: "path",
      start,
      end: start + m[1].length,
      text: m[1],
      path: m[1],
      line: Number(m[2]),
    };
    if (!overlaps(hit, skip)) out.push(hit);
  }
  const taken = [...skip, ...out];
  for (const m of line.matchAll(PATH_RE)) {
    const raw = m[1];
    const hasSuffix = m[2] !== undefined || m[4] !== undefined;
    // With a suffix the path ends where the suffix starts; without one, trim sentence dots.
    const path = hasSuffix ? raw : trimPathEnd(raw);
    if (!isPathCandidate(path)) continue;
    const lineNo = m[2] ?? m[4];
    const colNo = m[3] ?? m[5];
    const text = hasSuffix ? m[0] : path;
    const hit: PathMatch = {
      kind: "path",
      start: m.index,
      end: m.index + text.length,
      text,
      path,
      ...(lineNo !== undefined ? { line: Number(lineNo) } : {}),
      ...(colNo !== undefined ? { col: Number(colNo) } : {}),
    };
    if (!overlaps(hit, taken)) out.push(hit);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Every link candidate in `line`: the URLs, then the paths outside them. */
export function findLinks(line: string): LinkMatch[] {
  const urls = findUrls(line);
  return [...urls, ...findPaths(line, urls)].sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

/**
 * The absolute path `path` names, from `cwd` (the tile's directory) and `home`: `~` and `~/…`
 * from home, absolute as is, relative from `cwd`. Normalized (`..`, `.`, repeated and trailing
 * slashes). `undefined` when it cannot be known: `~user/…`, a relative path without a `cwd`, a
 * NUL or a newline.
 *
 * With `os` `"windows"` the rules are Windows': a drive path (`C:\…`, `C:/…`, and `/C:/…` as a
 * `file:` URL gives it) or a UNC path is absolute, `~\…` is under the home folder, and the
 * result uses backslashes. A path rooted on no drive (`\x`, `/usr/bin`) or relative to one
 * (`C:x`) cannot be placed and gives `undefined`.
 */
export function resolvePath(
  path: string,
  cwd: string | undefined,
  home: string | undefined,
  os: "posix" | "windows" = "posix",
): string | undefined {
  if (path === "" || /[\0\n\r]/.test(path)) return undefined;
  if (os === "windows") return resolveWindowsPath(path, cwd, home);
  let abs: string;
  if (path === "~" || path.startsWith("~/")) {
    if (!home?.startsWith("/")) return undefined;
    abs = join(home, path.slice(1));
  } else if (path.startsWith("~")) {
    return undefined;
  } else if (path.startsWith("/")) {
    abs = path;
  } else {
    if (!cwd?.startsWith("/")) return undefined;
    abs = join(cwd, path);
  }
  const out = normalize(abs);
  return out.length > 1 ? out.replace(/\/+$/, "") : out;
}

/** {@linkcode resolvePath} by Windows' rules. */
function resolveWindowsPath(
  path: string,
  cwd: string | undefined,
  home: string | undefined,
): string | undefined {
  // `file:///C:/x` names `/C:/x`.
  const p = /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
  let abs: string;
  if (p === "~" || /^~[\\/]/.test(p)) {
    if (!home || !isWindowsAbsolute(home)) return undefined;
    abs = winJoin(home, p.slice(1));
  } else if (p.startsWith("~")) {
    return undefined;
  } else if (isWindowsAbsolute(p)) {
    abs = p;
  } else if (/^[\\/]/.test(p) || /^[A-Za-z]:/.test(p)) {
    return undefined;
  } else {
    if (!cwd || !isWindowsAbsolute(cwd)) return undefined;
    abs = winJoin(cwd, p);
  }
  const out = winNormalize(abs);
  // Trailing separators off, except a drive's root (`C:\`).
  return /^[A-Za-z]:\\$/.test(out) ? out : out.replace(/\\+$/, "");
}

/**
 * A `file://` URL's local path (`file:///Users/x/a%20b` → `/Users/x/a b`), or `undefined`. A
 * Windows drive URL gives the drive path (`file:///C:/x` → `C:/x`).
 */
export function fileUrlPath(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (u.protocol !== "file:") return undefined;
    const p = decodeURIComponent(u.pathname);
    if (!p.startsWith("/") || p.includes("\0")) return undefined;
    return /^\/[A-Za-z]:\//.test(p) ? p.slice(1) : p;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------------------------

/** What a resolved local path is (desktop/links.ts `resolve`). */
export interface LinkTarget {
  /** The absolute, normalized path. */
  path: string;
  kind: "file" | "dir";
}

/** What `linkOpen` does: a URL in the browser, a file in its default app, a path in the file manager, or macOS Quick Look. */
export type LinkOpenRequest =
  | { kind: "url"; url: string }
  | { kind: "open"; path: string }
  | { kind: "reveal"; path: string }
  | { kind: "quicklook"; path: string };

/** `linkEdit`: run an editor command template on a file. */
export interface LinkEditRequest {
  /** The template (`code -g {file}:{line}:{col}`). */
  command: string;
  /** An absolute path. */
  file: string;
  line?: number;
  col?: number;
}

/** An editor Settings offers when its command is installed. */
export interface EditorPreset {
  id: string;
  label: string;
  /** The command looked up on `PATH` to tell whether it is installed. */
  program: string;
  template: string;
}

export const EDITOR_PRESETS: readonly EditorPreset[] = [
  {
    id: "code",
    label: "VS Code",
    program: "code",
    template: "code -g {file}:{line}:{col}",
  },
  {
    id: "cursor",
    label: "Cursor",
    program: "cursor",
    template: "cursor -g {file}:{line}:{col}",
  },
  {
    id: "zed",
    label: "Zed",
    program: "zed",
    template: "zed {file}:{line}:{col}",
  },
  {
    id: "subl",
    label: "Sublime Text",
    program: "subl",
    template: "subl {file}:{line}:{col}",
  },
  {
    id: "idea",
    label: "IntelliJ IDEA",
    program: "idea",
    template: "idea --line {line} --column {col} {file}",
  },
  {
    // Xcode's command-line opener (macOS; last, so "auto" prefers a code editor).
    id: "xed",
    label: "Xcode",
    program: "xed",
    template: "xed --line {line} {file}",
  },
];

export function editorPreset(id: string): EditorPreset | undefined {
  return EDITOR_PRESETS.find((p) => p.id === id);
}

/** Longest editor command template accepted. */
export const MAX_EDITOR_COMMAND = 300;

/**
 * Split a command template into words: whitespace separates, `"…"` and `'…'` group (no escapes,
 * no expansion of any kind). `undefined` for an unbalanced quote or an empty template.
 */
export function splitCommand(template: string): string[] | undefined {
  const words: string[] = [];
  let cur = "";
  let inWord = false;
  let quote: string | null = null;
  for (const ch of template) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(cur);
      cur = "";
      inWord = false;
    } else {
      cur += ch;
      inWord = true;
    }
  }
  if (quote) return undefined;
  if (inWord) words.push(cur);
  return words.length > 0 ? words : undefined;
}

/**
 * The argv an editor command template runs for a file: `{file}`, `{line}` and `{col}` are
 * replaced inside words, never re-split, so a path with spaces, quotes or `;` stays one argument
 * and nothing reaches a shell. Without a line, `:{line}` / `:{col}` / `,{col}` disappear and a
 * bare `{line}` / `{col}` becomes `1`; a template without `{file}` gets the file as its last
 * argument. `undefined` when the template is unusable (empty, unbalanced quotes, a placeholder in
 * the program word, too long) or the file is not an absolute path (so it can never look like an
 * option).
 */
export function editorArgv(
  template: string,
  target: { file: string; line?: number; col?: number },
): string[] | undefined {
  if (template.length > MAX_EDITOR_COMMAND || /[\0\n\r]/.test(template)) {
    return undefined;
  }
  const { file } = target;
  if (!isAbsolutePath(file) || /[\0\n\r]/.test(file)) return undefined;
  const words = splitCommand(template.trim());
  if (!words || words[0] === "" || /[{}]/.test(words[0])) return undefined;
  const line = validNumber(target.line);
  const col = line === undefined ? undefined : validNumber(target.col);
  const fill = (word: string) => {
    let w = word;
    if (line === undefined) w = w.replaceAll(":{line}", "");
    if (col === undefined) {
      w = w.replaceAll(":{col}", "").replaceAll(",{col}", "");
    }
    // One pass, so a `{line}` inside the file name is left alone.
    return w.replace(
      /\{(file|line|col)\}/g,
      (_, key: string) =>
        key === "file" ? file : String((key === "line" ? line : col) ?? 1),
    );
  };
  const argv = [words[0], ...words.slice(1).map(fill)];
  if (!words.slice(1).some((w) => w.includes("{file}"))) argv.push(file);
  return argv;
}

function validNumber(n: number | undefined): number | undefined {
  return n !== undefined && Number.isInteger(n) && n > 0 && n < 1e8
    ? n
    : undefined;
}

/**
 * The argv of "$EDITOR in a new tile": `/bin/sh` with a fixed script that runs `$VISUAL` /
 * `$EDITOR` (asked of the login shell when the app's own environment has neither, as a
 * Finder-started app's does not), else `vi`, with `+line` and the file as its own arguments.
 * The file is never part of the script.
 */
export function editorTileArgs(file: string, line?: number): string[] {
  const script = [
    'ed="${VISUAL:-$EDITOR}"',
    'if [ -z "$ed" ]; then ed=$("${SHELL:-/bin/sh}" -l -i -c ' +
    "'printenv VISUAL || printenv EDITOR' 2>/dev/null </dev/null | tail -n 1); fi",
    // Unquoted on purpose: `EDITOR="code -w"` is a command with an argument.
    'exec ${ed:-vi} "$@"',
  ].join("\n");
  const n = validNumber(line);
  return ["-c", script, "qutty-edit", ...(n ? [`+${n}`] : []), file];
}

/**
 * "$EDITOR in a new tile" on Windows, which has no `/bin/sh`: Windows PowerShell (always there)
 * runs `%VISUAL%` / `%EDITOR%` (split at spaces: `code -w` is a command with an argument) with
 * `+line` and the file, else Microsoft Edit (`edit`, Windows 11), else Notepad. The script goes in
 * as `-EncodedCommand` (UTF-16LE, base64), so no command-line quoting is involved; the file is in
 * it as a PowerShell literal string (no expansion).
 */
export function editorTileCommandWindows(
  file: string,
  line?: number,
): { program: string; args: string[] } {
  const n = validNumber(line);
  const script = [
    "$ed = $env:VISUAL; if (-not $ed) { $ed = $env:EDITOR }",
    `$file = ${powershellQuote(file)}`,
    "if ($ed) {",
    "  $w = -split $ed; $rest = @($w | Select-Object -Skip 1)",
    `  & $w[0] @rest ${n ? `'+${n}' ` : ""}$file`,
    "} elseif (Get-Command edit -ErrorAction SilentlyContinue) {",
    "  & edit $file",
    "} else {",
    "  & notepad.exe $file",
    "}",
  ].join("\n");
  return {
    program: "powershell.exe",
    args: ["-NoLogo", "-NoProfile", "-EncodedCommand", utf16leBase64(script)],
  };
}

/** `s` as UTF-16LE, base64: what PowerShell's `-EncodedCommand` takes. */
export function utf16leBase64(s: string): string {
  let bin = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    bin += String.fromCharCode(c & 0xff, c >> 8);
  }
  return btoa(bin);
}

// ---------------------------------------------------------------------------------------------
// Settings → Links
// ---------------------------------------------------------------------------------------------

/** Settings → Links, persisted with the workspace settings (lib/workspace/store.ts). */
export interface LinkSettings {
  /**
   * What opens a file printed with a line (`src/x.ts:42`): `auto` (the first installed editor
   * preset, else the file's default app), `default` (the default app, line ignored), `tile`
   * (`$EDITOR` in a new tile), `custom` (`command`), or an {@linkcode EDITOR_PRESETS} id.
   */
  editor: string;
  /** The custom command template (`custom`). */
  command: string;
  /**
   * Where a ⌘-clicked web link opens: `tile` (a Qutty web tile beside the terminal, when the
   * engine can show the page: any site with the native engine, local dev pages with the iframe;
   * lib/web/engine.ts) or `browser` (always the default browser).
   */
  web: WebLinkTarget;
  /**
   * Settings → Browser → Home page (the toolbar's Home, the `+` menu's "Web page"): the Qutty
   * start page (`START_PAGE`), an http(s) URL, or empty for Blank (lib/web/start-page.ts).
   */
  home: string;
  /** Whether web tiles show the bookmarks bar under their toolbar (app/bookmarks-bar.tsx). */
  bookmarksBar: boolean;
  /**
   * "Notify when a download finishes": a system notification when a web tile's download
   * finishes or fails while Qutty is in the background (desktop/downloads.ts).
   */
  notifyDownloads: boolean;
  /** Settings → Browser → Default search engine (lib/web/search.ts). */
  search: SearchEngineId;
  /** Its custom URL template (`search: "custom"`), checked; empty: none yet. */
  searchCustom: string;
  /**
   * Settings → Browser → "HTTPS-Only Mode": upgrade non-loopback `http://` navigations to
   * `https://` and warn before falling back (lib/web/https-only.ts).
   */
  httpsOnly: boolean;
  /**
   * Settings → Browser → "Warn about deceptive & dangerous sites": local Safe Browsing
   * hash-prefix protection before loading web tiles (lib/web/safe-browsing.ts).
   */
  safeBrowsing: boolean;
  /**
   * Settings → Browser → Content blocking (lib/blocking/): off (the default), trackers, or ads
   * and trackers. Offered only where the runtime can block (lib/blocking/engine.ts).
   */
  contentBlocking: BlockingMode;
  /**
   * Settings → Browser → "Block third-party cookies" (default on): per-partition third-party
   * cookie blocking (Denext 4.29.0 `setWebViewPrivacyPolicy`).
   */
  blockThirdPartyCookies: boolean;
  /**
   * Settings → Browser → "Send Global Privacy Control (GPC)" (default on): sets
   * `navigator.globalPrivacyControl = true` and `Sec-GPC: 1` where supported.
   */
  globalPrivacyControl: boolean;
}

/**
 * The home page until the user picks one: the Qutty start page. Earlier releases defaulted to
 * Google's home page; a saved setting keeps whatever it was.
 */
export const DEFAULT_HOME_PAGE = START_PAGE;

/** Settings → Links → "Open web links in". */
export type WebLinkTarget = "tile" | "browser";

export const DEFAULT_LINKS: LinkSettings = {
  editor: "auto",
  command: "",
  web: "tile",
  home: DEFAULT_HOME_PAGE,
  bookmarksBar: true,
  notifyDownloads: true,
  search: DEFAULT_SEARCH_ENGINE,
  searchCustom: "",
  httpsOnly: false,
  safeBrowsing: true,
  contentBlocking: "off",
  blockThirdPartyCookies: true,
  globalPrivacyControl: true,
};

const EDITOR_CHOICES = new Set(["auto", "default", "tile", "custom"]);

/** `raw` (from storage or a patch) onto `base`, each field checked. */
export function sanitizeLinks(
  raw: unknown,
  base: LinkSettings = DEFAULT_LINKS,
): LinkSettings {
  const out = { ...base };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Partial<Record<keyof LinkSettings, unknown>>;
  if (
    typeof r.editor === "string" &&
    (EDITOR_CHOICES.has(r.editor) || editorPreset(r.editor))
  ) out.editor = r.editor;
  if (typeof r.command === "string") {
    out.command = r.command.replace(/[\0\r\n]/g, "").slice(
      0,
      MAX_EDITOR_COMMAND,
    );
  }
  if (r.web === "tile" || r.web === "browser") out.web = r.web;
  if (typeof r.bookmarksBar === "boolean") out.bookmarksBar = r.bookmarksBar;
  if (typeof r.notifyDownloads === "boolean") {
    out.notifyDownloads = r.notifyDownloads;
  }
  if (typeof r.httpsOnly === "boolean") out.httpsOnly = r.httpsOnly;
  if (typeof r.safeBrowsing === "boolean") out.safeBrowsing = r.safeBrowsing;
  if (typeof r.home === "string") {
    out.home = r.home.trim() === ""
      ? ""
      : isStartPage(r.home.trim())
      ? START_PAGE
      : addressToUrl(r.home.slice(0, 2048)) ?? out.home;
  }
  if (isSearchEngineId(r.search)) out.search = r.search;
  if (typeof r.searchCustom === "string") {
    // Cleared: none; junk keeps the last good one.
    out.searchCustom = r.searchCustom.trim() === ""
      ? ""
      : sanitizeSearchTemplate(r.searchCustom) ?? out.searchCustom;
  }
  if (isBlockingMode(r.contentBlocking)) {
    out.contentBlocking = r.contentBlocking;
  }
  if (typeof r.blockThirdPartyCookies === "boolean") {
    out.blockThirdPartyCookies = r.blockThirdPartyCookies;
  }
  if (typeof r.globalPrivacyControl === "boolean") {
    out.globalPrivacyControl = r.globalPrivacyControl;
  }
  return out;
}

/** How a file with a line opens, given the settings and the installed editor presets. */
export type EditorChoice =
  | { kind: "command"; command: string }
  | { kind: "tile" }
  | { kind: "default" };

export function editorChoice(
  settings: Pick<LinkSettings, "editor" | "command">,
  installed: readonly string[],
): EditorChoice {
  switch (settings.editor) {
    case "default":
      return { kind: "default" };
    case "tile":
      return { kind: "tile" };
    case "custom":
      return settings.command.trim()
        ? { kind: "command", command: settings.command.trim() }
        : { kind: "default" };
    case "auto": {
      const first = EDITOR_PRESETS.find((p) => installed.includes(p.id));
      return first
        ? { kind: "command", command: first.template }
        : { kind: "default" };
    }
    default: {
      const preset = editorPreset(settings.editor);
      return preset
        ? { kind: "command", command: preset.template }
        : { kind: "default" };
    }
  }
}
