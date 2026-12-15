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

/** The `@` mentions in a prompt: `@path` or `@"path with spaces"` (with optional `:line` or `:start-end`). */
const MENTION = /(^|\s)@(?:"([^"\n]+)"|([^\s"@]+))(?::(\d+)(?:-(\d+))?)?/g;

/** Built-in rich context mentions that expand to live workspace attachments at send time. */
export type ContextMentionKind = "terminal" | "diff" | "changes";

export interface ContextMentionSpec {
  kind: ContextMentionKind;
  token: string;
  label: string;
  detail: string;
}

const CONTEXT_MENTIONS: readonly ContextMentionSpec[] = [
  {
    kind: "terminal",
    token: "@terminal",
    label: "@terminal",
    detail: "Attach recent output from your active terminal tile",
  },
  {
    kind: "diff",
    token: "@diff",
    label: "@diff",
    detail: "Attach this session's current file diffs",
  },
  {
    kind: "changes",
    token: "@changes",
    label: "@changes",
    detail: "Attach a summary + diff of this session's pending edits",
  },
];

/** Filter rich context mentions matching `query` (case-insensitive substring/prefix). */
export function matchContextMentions(query: string): ContextMentionSpec[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...CONTEXT_MENTIONS];
  return CONTEXT_MENTIONS.filter((m) =>
    m.kind.includes(q) || m.detail.toLowerCase().includes(q)
  );
}

/** Detect rich context mentions (`@terminal`, `@diff`, `@changes`) referenced in `text`. */
export function extractContextMentions(text: string): ContextMentionKind[] {
  const found: ContextMentionKind[] = [];
  for (
    const m of text.matchAll(
      /(^|\s)@(terminal|diff|changes)(?=$|[\s,.;:!?)\]}])/gi,
    )
  ) {
    const k = m[2].toLowerCase() as ContextMentionKind;
    if (!found.includes(k)) found.push(k);
  }
  return found;
}

/** Parsed `@file[:start[-end]]` mention reference. */
export interface MentionRef {
  path: string;
  startLine?: number;
  endLine?: number;
}

/**
 * Parse a raw mention target such as `src/app.ts:10-45`, `src/app.ts:42`, or `C:\a\b.ts:8-12`
 * into its path and optional 1-based line range.
 */
export function parseMentionRef(raw: string): MentionRef {
  const cleaned = raw.replace(/[,;:!?)]+$/, "");
  const m = /^(.*?):(\d+)(?:-(\d+))?$/.exec(cleaned);
  if (m && m[1] && !/^[A-Za-z]$/.test(m[1])) {
    const startLine = Number(m[2]);
    const endLine = m[3] ? Number(m[3]) : undefined;
    if (startLine > 0) {
      return {
        path: m[1],
        startLine,
        ...(endLine && endLine >= startLine ? { endLine } : {}),
      };
    }
  }
  return { path: cleaned };
}

/** Whether `s` looks like a file path (not `@agent-x`, `@terminal`, or an e-mail's tail). */
function pathLike(s: string): boolean {
  const base = parseMentionRef(s).path;
  if (
    base === "terminal" || base === "diff" || base === "changes" ||
    base.startsWith("agent-")
  ) {
    return false;
  }
  return /[./]/.test(base) && !/^https?:/.test(base);
}

/** The file paths a prompt mentions (`@src/a.ts`, `@src/a.ts:10-20`, `@"my notes.md"`), each once. */
export function mentionedPaths(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MENTION)) {
    const raw = m[2] ?? m[3] ?? "";
    const parsed = parseMentionRef(raw);
    if (parsed.path && pathLike(parsed.path) && !out.includes(parsed.path)) {
      out.push(parsed.path);
    }
  }
  return out;
}

/** All parsed `@file[:line[-end]]` references in `text`, in order (preserving line ranges). */
export function mentionedRefs(text: string): MentionRef[] {
  const out: MentionRef[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(MENTION)) {
    const raw = m[2] ?? m[3] ?? "";
    const parsed = parseMentionRef(raw);
    if (!parsed.path || !pathLike(parsed.path)) continue;
    const startLine = m[4] ? Number(m[4]) : parsed.startLine;
    const endLine = m[5] ? Number(m[5]) : parsed.endLine;
    const ref: MentionRef = {
      path: parsed.path,
      ...(startLine && startLine > 0 ? { startLine } : {}),
      ...(endLine && startLine && endLine >= startLine ? { endLine } : {}),
    };
    const key = `${ref.path}:${ref.startLine ?? ""}-${ref.endLine ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(ref);
    }
  }
  return out;
}

/** The prompt with its `@path` mentions as plain paths (preserving `:line-range`): Codex. */
export function plainMentions(text: string): string {
  return text.replace(
    MENTION,
    (
      all,
      lead: string,
      quoted?: string,
      bare?: string,
      start?: string,
      end?: string,
    ) => {
      const p = quoted ?? bare ?? "";
      if (!pathLike(p)) return all;
      const suffix = start ? `:${start}${end ? `-${end}` : ""}` : "";
      return `${lead}${quoted ? `"${quoted}"` : bare}${suffix}`;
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
