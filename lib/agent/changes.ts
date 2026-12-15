/**
 * An agent session's file changes, from its transcript's tool rows (`Edit`, `MultiEdit`, `Write`
 * that finished): per file, the changes in order with their diffs, and how to take them back.
 * The agent tile's Changes tab draws them (app/agent-tile.tsx); the backend reverts them
 * (`revertFiles`, with the file system passed in: desktop/hub.ts, the demo's in lib/agent/demo.ts).
 *
 * Reverting only takes back what the session changed:
 *
 * - when the file is still exactly as the session's last change left it and the content before
 *   its first change is known (Claude Code's `originalFile`, or a write that created it), that
 *   content is put back (a created file is removed);
 * - otherwise each edit is undone in reverse order (its `new_string` back to its `old_string`),
 *   which leaves changes made by anyone else elsewhere in the file alone; when an edit's text is
 *   no longer there (or a whole-file write cannot be undone), nothing is written and the reason
 *   is reported;
 * - a change known only as a diff (Codex's file changes) is undone by applying its diff in
 *   reverse: each hunk's new lines, found where the hunk says (or the nearest place they still
 *   are), go back to its old lines; a file the change created is removed once nothing else is
 *   left in it. When a hunk's lines are no longer there, nothing is written.
 *
 * Only files inside the session's folder can be reverted.
 *
 * Pure (the file system comes in through {@linkcode RevertFs}).
 *
 * @module
 */

import type { ToolDetail } from "./adapter.ts";
import type { Row } from "./transcript.ts";
import { isStrictlyUnder, normalizeAgentPath, relativeTo } from "./paths.ts";

type ToolRow = Extract<Row, { type: "tool" }>;

/** The tools whose rows change a file. */
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write"]);

/** One edit of `old_string` to `new_string` (`replace_all`: every occurrence). */
export interface TextEdit {
  oldText: string;
  newText: string;
  all: boolean;
}

/** One change a tool call made to a file. */
export interface FileChange {
  /** The tool row's id. */
  rowId: string;
  tool: "Edit" | "MultiEdit" | "Write";
  /** The edits (`Edit`, `MultiEdit`). */
  edits: TextEdit[];
  /** The file's whole new content (`Write`). */
  content?: string;
  /** Its diff, when the agent reported one. */
  patch?: ToolDetail["patch"];
  /** The file before this change (`null`: it did not exist), when known. */
  original?: string | null;
}

/** A file the session changed. */
export interface ChangedFile {
  /** The absolute path. */
  path: string;
  changes: FileChange[];
  /** Lines added and removed, over all its changes. */
  added: number;
  removed: number;
  /** The session created it (its first change wrote a new file). */
  created: boolean;
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;

/**
 * `path` made absolute against `cwd`, with `.` and `..` resolved (a Windows path too: either
 * separator, written with `\\`; lib/agent/paths.ts). A path that cannot be made absolute comes
 * back as it was given.
 */
export function absPath(path: string, cwd?: string): string {
  return normalizeAgentPath(path, cwd) ?? path;
}

/**
 * Whether `path` is inside folder `dir` (both absolute; a Windows path's case is ignored, either
 * separator).
 */
export function isInside(path: string, dir: string): boolean {
  return isStrictlyUnder(absPath(path), absPath(dir));
}

function editsOf(row: ToolRow): TextEdit[] {
  const i = row.input ?? {};
  if (row.name === "Edit") {
    const oldText = str(i.old_string), newText = str(i.new_string);
    return oldText !== undefined && newText !== undefined
      ? [{ oldText, newText, all: i.replace_all === true }]
      : [];
  }
  if (row.name === "MultiEdit" && Array.isArray(i.edits)) {
    return i.edits.flatMap((e) => {
      if (typeof e !== "object" || e === null) return [];
      const r = e as Record<string, unknown>;
      const oldText = str(r.old_string), newText = str(r.new_string);
      return oldText !== undefined && newText !== undefined
        ? [{ oldText, newText, all: r.replace_all === true }]
        : [];
    });
  }
  return [];
}

function countPatch(patch: ToolDetail["patch"]): [number, number] {
  let added = 0, removed = 0;
  for (const h of patch ?? []) {
    for (const l of h.lines) {
      if (l.startsWith("+")) added++;
      else if (l.startsWith("-")) removed++;
    }
  }
  return [added, removed];
}

const lineCount = (s: string) =>
  s === "" ? 0 : s.split("\n").length - (s.endsWith("\n") ? 1 : 0);

/** A change's lines added and removed (its patch, else its edits or written lines). */
function changeCounts(c: FileChange): [number, number] {
  if (c.patch?.length) return countPatch(c.patch);
  if (c.tool === "Write") return [lineCount(c.content ?? ""), 0];
  let added = 0, removed = 0;
  for (const e of c.edits) {
    added += lineCount(e.newText) || (e.newText ? 1 : 0);
    removed += lineCount(e.oldText) || (e.oldText ? 1 : 0);
  }
  return [added, removed];
}

/**
 * The files a finished edit row changed (absolute): its `file_path`, or each file of a change to
 * several (Codex's). `[]` for any other row.
 */
export function editedPaths(r: Row, cwd?: string): string[] {
  if (r.type !== "tool" || !EDIT_TOOLS.has(r.name) || r.status !== "done") {
    return [];
  }
  const many = (r.detail?.files ?? []).map((f) => f?.path).filter((
    p,
  ): p is string => typeof p === "string" && p !== "");
  const raw = many.length > 0 ? many : [str(r.input?.file_path) ?? ""];
  return [...new Set(raw.filter(Boolean).map((p) => absPath(p, cwd)))];
}

/**
 * The files the session changed, in the order of their first change: the finished `Edit`,
 * `MultiEdit` and `Write` rows. `after` leaves out, per path, the changes up to and including a
 * row id (what was accepted or reverted already).
 */
export function sessionChanges(
  rows: readonly Row[],
  cwd?: string,
  after: Readonly<Record<string, string>> = {},
): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  const skipping = new Map(Object.entries(after));
  for (const r of rows) {
    if (r.type !== "tool" || !EDIT_TOOLS.has(r.name) || r.status !== "done") {
      continue;
    }
    // A change to several files (Codex): each file with its own diff, nothing to undo it with.
    const parts: { raw: string; change: FileChange }[] = r.detail?.files
        ?.length
      ? r.detail.files.filter((f) =>
        typeof f?.path === "string" && Array.isArray(f.patch)
      ).map((f) => ({
        raw: f.path,
        change: {
          rowId: r.id,
          tool: "Edit",
          edits: [],
          patch: f.patch,
          // A file the change added did not exist before (its revert removes it).
          ...(isCreation(f.patch) ? { original: null } : {}),
        },
      }))
      : [];
    if (parts.length === 0) {
      const raw = str(r.input?.file_path);
      if (!raw) continue;
      // A new file known only as its diff (Codex's): it did not exist before.
      const created = r.detail?.original === undefined &&
        r.name === "Write" && typeof r.input?.content !== "string" &&
        isCreation(r.detail?.patch);
      parts.push({
        raw,
        change: {
          rowId: r.id,
          tool: r.name as FileChange["tool"],
          edits: editsOf(r),
          ...(r.name === "Write" && typeof r.input?.content === "string"
            ? { content: r.input.content }
            : {}),
          ...(r.detail?.patch?.length ? { patch: r.detail.patch } : {}),
          ...(r.detail?.original !== undefined
            ? { original: r.detail.original }
            : created
            ? { original: null }
            : {}),
        },
      });
    }
    for (const { raw, change } of parts) {
      if (!raw) continue;
      const path = absPath(raw, cwd);
      if (skipping.has(path)) {
        if (skipping.get(path) === r.id) skipping.delete(path);
        continue;
      }
      let file = files.get(path);
      if (!file) {
        file = {
          path,
          changes: [],
          added: 0,
          removed: 0,
          created: change.original === null,
        };
        files.set(path, file);
      }
      file.changes.push(change);
      const [a, d] = changeCounts(change);
      file.added += a;
      file.removed += d;
    }
  }
  return [...files.values()];
}

/** `text` with `e` applied (`undefined` when its old text is not there). */
function applyEdit(text: string, e: TextEdit): string | undefined {
  if (e.oldText === "") return undefined;
  if (!text.includes(e.oldText)) return undefined;
  return e.all
    ? text.split(e.oldText).join(e.newText)
    : text.replace(e.oldText, () => e.newText);
}

/** The file after change `c`, from the content before it (`undefined`: unknown). */
function afterChange(
  c: FileChange,
  before: string | null | undefined,
): string | undefined {
  if (c.tool === "Write") return c.content;
  if (before === null || before === undefined) return undefined;
  let text = before;
  for (const e of c.edits) {
    const next = applyEdit(text, e);
    if (next === undefined) return undefined;
    text = next;
  }
  return text;
}

/** Whether a diff creates its file (one hunk from line 0, every line added). */
function isCreation(patch: ToolDetail["patch"]): boolean {
  return !!patch && patch.length === 1 && patch[0].oldStart === 0 &&
    patch[0].lines.length > 0 &&
    patch[0].lines.every((l) => l.startsWith("+"));
}

/**
 * `text` with `patch` taken back: each hunk (last first) has its new lines (context and `+`)
 * replaced with its old ones (context and `-`), found at the hunk's line or the nearest place they
 * still are. `undefined` when a hunk's lines are not in the text.
 */
export function unapplyPatch(
  text: string,
  patch: NonNullable<ToolDetail["patch"]>,
): string | undefined {
  const lines = text.split("\n");
  for (let h = patch.length - 1; h >= 0; h--) {
    const hunk = patch[h];
    const newer: string[] = [];
    const older: string[] = [];
    for (const l of hunk.lines) {
      const sign = l[0];
      const body = l.slice(1);
      if (sign === "+") newer.push(body);
      else if (sign === "-") older.push(body);
      else {
        newer.push(sign === " " ? body : l);
        older.push(sign === " " ? body : l);
      }
    }
    const want = Math.max(0, hunk.newStart - 1);
    if (newer.length === 0) {
      // Only removals: they go back after line `newStart`.
      lines.splice(Math.min(hunk.newStart, lines.length), 0, ...older);
      continue;
    }
    const at = findBlock(lines, newer, want);
    if (at < 0) return undefined;
    lines.splice(at, newer.length, ...older);
  }
  return lines.join("\n");
}

/** Where `block` is in `lines`, nearest `near` first (-1: nowhere). */
function findBlock(lines: readonly string[], block: string[], near: number) {
  const fits = (i: number) =>
    i >= 0 && i + block.length <= lines.length &&
    block.every((b, j) => lines[i + j] === b);
  for (let d = 0; d <= lines.length; d++) {
    if (fits(near - d)) return near - d;
    if (d > 0 && fits(near + d)) return near + d;
  }
  return -1;
}

/** What reverting a file comes to: its content to write (`null`: remove it), or why not. */
export type RevertPlan =
  | { ok: true; content: string | null }
  | { ok: false; reason: string };

/**
 * How to take `changes` (one file's, oldest first) back, given the file as it is now (`null`:
 * it does not exist).
 */
export function revertPlan(
  changes: readonly FileChange[],
  current: string | null,
): RevertPlan {
  if (changes.length === 0) return { ok: false, reason: "nothing to revert" };
  // 1. Still as the session left it, and its content before is known: put that back.
  const first = changes[0];
  if (first.original !== undefined) {
    let text: string | null | undefined = first.original;
    for (const c of changes) {
      // A later change's own `original` is the truth for what came before it.
      if (c !== first && c.original !== undefined) text = c.original;
      text = afterChange(c, text);
      if (text === undefined) break;
    }
    if (text !== undefined && text === current) {
      return { ok: true, content: first.original };
    }
  }
  // 2. Undo each edit, newest first, where its text still is.
  if (current === null) {
    return { ok: false, reason: "the file is gone" };
  }
  let text = current;
  for (let i = changes.length - 1; i >= 0; i--) {
    const c = changes[i];
    // Known only as a diff (Codex's changes): the diff applied in reverse.
    if (c.edits.length === 0 && c.content === undefined && c.patch?.length) {
      const back = unapplyPatch(text, c.patch);
      if (back === undefined) {
        return {
          ok: false,
          reason: "the file changed since the agent's change",
        };
      }
      text = back;
      continue;
    }
    if (c.tool === "Write") {
      return {
        ok: false,
        reason: "the file changed since the agent wrote it",
      };
    }
    if (c.edits.length === 0) {
      return {
        ok: false,
        reason: "the agent's change is not known well enough to undo",
      };
    }
    for (let j = c.edits.length - 1; j >= 0; j--) {
      const e = c.edits[j];
      const back = applyEdit(text, {
        oldText: e.newText,
        newText: e.oldText,
        all: e.all,
      });
      if (back === undefined) {
        return {
          ok: false,
          reason: "the file changed since the agent's edit",
        };
      }
      text = back;
    }
  }
  // A file the session created, with nothing else in it now: removed.
  if (first.original === null && text === "") {
    return { ok: true, content: null };
  }
  return { ok: true, content: text };
}

/** Reference to a single hunk (`patch[index]` or `edits[index]`) inside one tool row. */
export interface RevertHunkRef {
  rowId: string;
  index: number;
}

/**
 * How to take a single hunk of `changes` back, leaving sibling hunks and unrelated edits in
 * `current` untouched.
 */
export function revertHunkPlan(
  changes: readonly FileChange[],
  hunk: RevertHunkRef,
  current: string | null,
): RevertPlan {
  const change = changes.find((c) => c.rowId === hunk.rowId);
  if (!change) {
    return { ok: false, reason: "hunk not found in session changes" };
  }
  if (hunk.index < 0 || !Number.isInteger(hunk.index)) {
    return { ok: false, reason: "invalid hunk index" };
  }
  if (change.patch && change.patch.length > 0) {
    const target = change.patch[hunk.index];
    if (!target) return { ok: false, reason: "hunk not found in patch" };
    if (current === null) return { ok: false, reason: "the file is gone" };
    const back = unapplyPatch(current, [target]);
    if (back === undefined) {
      return {
        ok: false,
        reason: "the file changed since this hunk was applied",
      };
    }
    if (change.original === null && back === "") {
      return { ok: true, content: null };
    }
    return { ok: true, content: back };
  }
  if (change.edits.length > 0) {
    const e = change.edits[hunk.index];
    if (!e) return { ok: false, reason: "edit hunk not found" };
    if (current === null) return { ok: false, reason: "the file is gone" };
    const back = applyEdit(current, {
      oldText: e.newText,
      newText: e.oldText,
      all: e.all,
    });
    if (back === undefined) {
      return {
        ok: false,
        reason: "the file changed since this edit was applied",
      };
    }
    return { ok: true, content: back };
  }
  if (change.tool === "Write" && hunk.index === 0) {
    return revertPlan([change], current);
  }
  return {
    ok: false,
    reason: "this hunk is not known well enough to undo individually",
  };
}

/** The file system a revert reads and writes (absolute paths). */
export interface RevertFs {
  /** The file's text, `null` when it does not exist. */
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
}

/** One file (or hunk) of a revert: which, and how it went. */
export interface RevertResult {
  path: string;
  ok: boolean;
  /** Why it was not reverted. */
  reason?: string;
  /** The last change reverted (its row id), when a whole file was reverted. */
  through?: string;
  /** The individual hunk key (`${rowId}:${index}`), when a single hunk was reverted. */
  hunkKey?: string;
}

/** What to revert: a file (optionally a single hunk), and the changes already accepted. */
export interface RevertTarget {
  path: string;
  after?: string;
  hunk?: RevertHunkRef;
}

/**
 * Revert `targets` to before the session's changes (`rows`, in folder `cwd`): only files the
 * session changed, inside `cwd`. Each target on its own (one that cannot be reverted is left as
 * it is and says why). When `target.hunk` is set, only that single hunk is undone.
 */
export async function revertFiles(
  rows: readonly Row[],
  cwd: string,
  targets: readonly RevertTarget[],
  fs: RevertFs,
): Promise<RevertResult[]> {
  const out: RevertResult[] = [];
  for (const target of targets) {
    const path = absPath(target.path, cwd);
    const file = sessionChanges(
      rows,
      cwd,
      target.after ? { [path]: target.after } : {},
    ).find((f) => f.path === path);
    if (!file) {
      out.push({ path, ok: false, reason: "not changed by this session" });
      continue;
    }
    // Strictly: a Windows path Windows could read otherwise is never written (lib/agent/paths.ts).
    if (
      !isInside(path, cwd) ||
      normalizeAgentPath(target.path, cwd, true) === undefined
    ) {
      out.push({ path, ok: false, reason: "outside the session's folder" });
      continue;
    }
    try {
      const current = await fs.read(path);
      const plan = target.hunk
        ? revertHunkPlan(file.changes, target.hunk, current)
        : revertPlan(file.changes, current);
      if (!plan.ok) {
        out.push({ path, ok: false, reason: plan.reason });
        continue;
      }
      if (plan.content === null) await fs.remove(path);
      else await fs.write(path, plan.content);
      out.push(
        target.hunk
          ? {
            path,
            ok: true,
            hunkKey: `${target.hunk.rowId}:${target.hunk.index}`,
          }
          : { path, ok: true, through: file.changes.at(-1)!.rowId },
      );
    } catch (e) {
      out.push({
        path,
        ok: false,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return out;
}

/** A path relative to `cwd` when inside it (the Changes tab's labels). */
export function shortPath(path: string, cwd?: string): string {
  if (!cwd) return path;
  const rel = relativeTo(path, absPath(cwd));
  return rel && rel !== "." ? rel : path;
}

/** The first new line a file's changes touch (where "Open in editor" goes). */
export function firstLine(file: ChangedFile): number | undefined {
  for (const c of file.changes) {
    const h = c.patch?.[0];
    if (h) return Math.max(1, h.newStart);
  }
  return undefined;
}
