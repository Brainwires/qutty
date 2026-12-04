/**
 * The prompt box's `@` file mentions: when the picker opens (an `@word` at the caret), how the
 * tile's files rank for what is typed, what a pick inserts (`@path`, quoted when it has a
 * space), the page's per-folder cache of the file lists (asked of the backend, refreshed cheaply
 * when the box takes the keyboard; no timers), and what each backend gets at send time:
 *
 * - Claude Code reads `@path` in the prompt itself.
 * - Codex's own composer replaces a picked `@path` with the plain path (quoted when it has a
 *   space): {@linkcode plainMentions}.
 * - An ACP agent gets each mentioned file as a `resource_link` content block beside the text
 *   ({@linkcode mentionedPaths}; every ACP agent must take resource links in prompts).
 *
 * The lists themselves come from the backend: `git ls-files` (tracked, plus untracked files that
 * are not ignored) in the tile's folder, else a bounded walk of it.
 *
 * Pure.
 *
 * @module
 */

import { isWindowsAbsolute, toSlashes } from "../os-path.ts";
import { normalizeAgentPath } from "./paths.ts";

/** The `@` word at the caret: where its `@` is and what follows it. */
export interface MentionQuery {
  /** The `@`'s offset in the text. */
  start: number;
  query: string;
}

/**
 * The `@` mention being typed at `caret`: an `@` at the text's start or after whitespace, then no
 * whitespace up to the caret. `undefined`: the picker should not show.
 */
export function mentionQuery(
  text: string,
  caret: number,
): MentionQuery | undefined {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!m) return undefined;
  return { start: before.length - m[2].length - 1, query: m[2] };
}

/** What a picked file inserts: `@path ` (quoted when the path has a space). */
export function mentionText(path: string): string {
  return /\s/.test(path) ? `@"${path}" ` : `@${path} `;
}

/** A file's score for `query` (higher is better; `-1`: no match). */
export function fileScore(path: string, query: string): number {
  if (!query) return 0;
  const p = path.toLowerCase();
  const q = query.toLowerCase();
  const slash = p.lastIndexOf("/");
  const base = p.slice(slash + 1);
  if (base === q) return 1000 - p.length;
  if (base.startsWith(q)) return 800 - p.length;
  if (base.includes(q)) return 600 - p.length;
  if (p.includes(q)) return 400 - p.length;
  // The letters in order: closer together, and more of them in the file name, rank higher.
  let i = 0;
  let gaps = 0;
  let last = -1;
  let inBase = 0;
  for (let j = 0; j < p.length && i < q.length; j++) {
    if (p[j] !== q[i]) continue;
    if (last >= 0) gaps += j - last - 1;
    if (j > slash) inBase++;
    last = j;
    i++;
  }
  if (i < q.length) return -1;
  return 200 + inBase * 4 - gaps - p.length / 10;
}

/** The files matching `query`, best first (at most `limit`); empty query: the first ones. */
export function rankFiles(
  files: readonly string[],
  query: string,
  limit = 50,
): string[] {
  if (!query) return files.slice(0, limit);
  const scored: { f: string; s: number }[] = [];
  for (const f of files) {
    const s = fileScore(f, query);
    if (s >= 0) scored.push({ f, s });
  }
  scored.sort((a, b) => b.s - a.s || a.f.localeCompare(b.f));
  return scored.slice(0, limit).map((x) => x.f);
}

/** The most files a folder's list keeps. */
export const MAX_FILES = 50_000;

/** A folder's file list as the backend gave it. */
export interface FileList {
  /** Paths relative to the folder, `/`-separated. */
  files: string[];
  /** Where they came from: git, or a walk of the folder (`truncated`: it stopped early). */
  source: "git" | "walk";
  truncated?: boolean;
}

/** A list from the backend (untrusted) made safe. */
export function sanitizeFileList(raw: unknown): FileList {
  const r = typeof raw === "object" && raw !== null
    ? raw as Record<string, unknown>
    : {};
  const files = Array.isArray(r.files)
    ? r.files.filter((f): f is string =>
      typeof f === "string" && f.length > 0 && f.length <= 4096 &&
      !f.includes("\0")
    ).slice(0, MAX_FILES)
    : [];
  return {
    files,
    source: r.source === "walk" ? "walk" : "git",
    ...(r.truncated === true ? { truncated: true } : {}),
  };
}

/**
 * `git ls-files -z`'s output (NUL-separated paths) as a list: the paths, each once, in order.
 */
export function parseLsFiles(out: string, max = MAX_FILES): string[] {
  const seen = new Set<string>();
  for (const p of out.split("\0")) {
    if (!p || seen.has(p)) continue;
    seen.add(p);
    if (seen.size >= max) break;
  }
  return [...seen];
}

/** Folder names a walk never goes into (dependencies, builds, version control). */
export const WALK_SKIP = new Set([
  ".git",
  "node_modules",
  ".hg",
  ".svn",
  "target",
  "dist",
  "build",
  ".next",
  ".venv",
  "__pycache__",
]);

/** How long a folder's list counts as fresh: a refresh before then asks nothing. */
export const FRESH_MS = 5_000;

/**
 * The page's file lists, one per folder: `get` asks the backend once and shares the answer;
 * `refresh` (the prompt box took the keyboard) asks again unless the list is fresh.
 */
export class MentionFiles {
  #fetch: (cwd: string) => Promise<FileList>;
  #now: () => number;
  #lists = new Map<
    string,
    { list?: FileList; at: number; pending?: Promise<FileList> }
  >();

  constructor(fetch: (cwd: string) => Promise<FileList>, now = Date.now) {
    this.#fetch = fetch;
    this.#now = now;
  }

  /** The list folder `cwd` had last (`undefined`: never asked). */
  peek(cwd: string): FileList | undefined {
    return this.#lists.get(cwd)?.list;
  }

  /** Folder `cwd`'s list: the one kept, else asked for. */
  get(cwd: string): Promise<FileList> {
    const e = this.#lists.get(cwd);
    if (e?.list) return Promise.resolve(e.list);
    return this.#ask(cwd);
  }

  /** Ask again for `cwd`'s list unless it is fresh (or being asked for). */
  refresh(cwd: string): Promise<FileList> | undefined {
    const e = this.#lists.get(cwd);
    if (e?.pending) return e.pending;
    if (e?.list && this.#now() - e.at < FRESH_MS) return undefined;
    return this.#ask(cwd);
  }

  #ask(cwd: string): Promise<FileList> {
    const e = this.#lists.get(cwd);
    if (e?.pending) return e.pending;
    const pending = this.#fetch(cwd).then(
      (list) => {
        this.#lists.set(cwd, { list, at: this.#now() });
        return list;
      },
      (err) => {
        const old = this.#lists.get(cwd);
        if (old?.list) {
          this.#lists.set(cwd, { list: old.list, at: old.at });
          return old.list;
        }
        this.#lists.delete(cwd);
        throw err;
      },
    );
    this.#lists.set(cwd, {
      ...(e?.list ? { list: e.list } : {}),
      at: e?.at ?? 0,
      pending,
    });
    return pending;
  }
}

/** The `@` mentions in a prompt: `@path` or `@"path with spaces"` at a word's start. */
const MENTION = /(^|\s)@(?:"([^"\n]+)"|([^\s"@]+))/g;

/** Whether `s` looks like a file path (not `@agent-x` or an e-mail's tail). */
function pathLike(s: string): boolean {
  return !s.startsWith("agent-") && /[./]/.test(s) && !/^https?:/.test(s);
}

/** The file paths a prompt mentions (`@src/a.ts`, `@"my notes.md"`), each once, in order. */
export function mentionedPaths(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MENTION)) {
    const p = (m[2] ?? m[3] ?? "").replace(/[,;:!?)]+$/, "");
    if (p && pathLike(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

/** The prompt with its `@path` mentions as plain paths (quoted when they have a space): Codex. */
export function plainMentions(text: string): string {
  return text.replace(
    MENTION,
    (all, lead: string, quoted?: string, bare?: string) => {
      const p = quoted ?? bare ?? "";
      if (!pathLike(p)) return all;
      return `${lead}${quoted ? `"${quoted}"` : bare}`;
    },
  );
}

/**
 * A mentioned path's `file://` URI, from the tile's folder: `file:///w/app/x.ts`; on Windows
 * `file:///C:/w/app/x.ts` (the drive as it is, each segment encoded) or, for a UNC folder,
 * `file://server/share/x.ts`. A mention is written with `/` (git's paths); a Windows folder
 * takes it either way.
 */
export function fileUri(path: string, cwd: string): string {
  const abs = normalizeAgentPath(path, cwd) ?? path;
  const enc = (parts: string[]) => parts.map(encodeURIComponent).join("/");
  if (isWindowsAbsolute(abs)) {
    const parts = toSlashes(abs).split("/");
    // `//server/share/x` splits as "", "", "server", …; `C:/x` as "C:", "x".
    return parts[0] === ""
      ? `file://${parts[2]}/${enc(parts.slice(3))}`
      : `file:///${parts[0]}/${enc(parts.slice(1))}`;
  }
  return `file://${enc(abs.split("/"))}`;
}
