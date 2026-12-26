/**
 * Pure Editable Multibuffers Engine for Qutty's built-in Code Editor (Issue #269).
 *
 * Allows viewing and editing multiple excerpts from different files (such as Find-in-Files
 * results or Coding Agent changes) in a single unified buffer with:
 * - Contiguous overlapping-context range merging per file
 * - Offset/line-to-excerpt projection and mapping
 * - Per-excerpt dirty indicators
 * - Atomic two-phase multi-file save (`applyMultibufferEditsToFile` & `saveMultibufferAtomic`)
 *   with cryptographic/content hash dirty-conflict checks so externally modified files are
 *   NEVER silently overwritten.
 *
 * Client-safe and pure (zero DOM or Deno runtime dependencies).
 *
 * @module
 */

import type { ProjectSearchHit } from "./symbols.ts";
import type { ChangedFile } from "../agent/changes.ts";
import { buildFileHunks } from "../agent/diff-review.ts";

export interface MultibufferExcerpt {
  id: string;
  filePath: string;
  /** 1-based inclusive start line in `filePath`. */
  startLine: number;
  /** 1-based inclusive end line in `filePath`. */
  endLine: number;
  originalLines: string[];
  currentLines: string[];
  fileMtimeMs?: number;
  fileHash: string;
  headerLabel?: string;
}

export interface MultibufferDocument {
  id: string;
  title: string;
  source: "search" | "agent-changes" | "custom";
  excerpts: MultibufferExcerpt[];
}

export interface MultibufferFileSnapshot {
  text: string;
  mtimeMs?: number;
  /** Optional precomputed hash (e.g. from `sha256FileContent`). */
  fileHash?: string;
}

export interface LineRange {
  startLine: number;
  endLine: number;
}

export type MultibufferProjectedLine =
  | {
    kind: "header";
    unifiedLine: number;
    excerptId: string;
    filePath: string;
    label: string;
    dirty: boolean;
  }
  | {
    kind: "code";
    unifiedLine: number;
    excerptId: string;
    filePath: string;
    sourceLine: number;
    excerptLineIndex: number;
    text: string;
  };

export interface MultibufferFilePatchSuccess {
  ok: true;
  filePath: string;
  nextText: string;
  nextHash: string;
  updatedExcerptsCount: number;
}

export interface MultibufferFilePatchConflict {
  ok: false;
  filePath: string;
  conflict: true;
  reason: string;
}

export type MultibufferFilePatchResult =
  | MultibufferFilePatchSuccess
  | MultibufferFilePatchConflict;

export interface MultibufferFileIO {
  read(filePath: string): Promise<{ text: string; mtimeMs?: number }>;
  write(
    filePath: string,
    text: string,
  ): Promise<{ mtimeMs?: number } | void>;
}

export interface MultibufferSaveResult {
  ok: boolean;
  savedPaths: string[];
  conflicts: Array<{ filePath: string; reason: string }>;
  errors: Array<{ filePath: string; message: string }>;
  nextDoc: MultibufferDocument;
}

// -----------------------------------------------------------------------------
// Deterministic Content Fingerprinting (Sync 128-bit + Async SHA-256)
// -----------------------------------------------------------------------------

const enc = new TextEncoder();

/**
 * Fast, deterministic synchronous 128-bit hex fingerprint (`fnv128:...`) for pure
 * synchronous multibuffer builders & conflict detection.
 */
export function hashFileContent(text: string): string {
  // Dual independent 64-bit FNV-1a lanes over UTF-8 bytes for strong collision resistance.
  const bytes = enc.encode(text);
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const p1 = 0x100000001b3n;
  const p2 = 0x100000001b5n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < bytes.length; i++) {
    const b = BigInt(bytes[i]);
    h1 = ((h1 ^ b) * p1) & mask;
    h2 = ((h2 ^ (b ^ BigInt(i & 0xff))) * p2) & mask;
  }
  return `fnv128:${h1.toString(16).padStart(16, "0")}${
    h2.toString(16).padStart(16, "0")
  }`;
}

/** Cryptographic SHA-256 hex digest (`sha256:...`) via WebCrypto. */
export async function sha256FileContent(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(text));
  const arr = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, "0");
  }
  return `sha256:${hex}`;
}

async function matchesExpectedHash(
  expectedHash: string,
  diskText: string,
): Promise<boolean> {
  if (!expectedHash) return false;
  if (expectedHash.startsWith("sha256:")) {
    return (await sha256FileContent(diskText)) === expectedHash;
  }
  return hashFileContent(diskText) === expectedHash;
}

// -----------------------------------------------------------------------------
// Line Splitting & Range Merging
// -----------------------------------------------------------------------------

function splitSourceLines(text: string): {
  lines: string[];
  eol: "\r\n" | "\n";
  hadTrailingNewline: boolean;
} {
  const eol: "\r\n" | "\n" = text.includes("\r\n") ? "\r\n" : "\n";
  const norm = text.replace(/\r\n/g, "\n");
  if (norm === "") {
    return { lines: [""], eol, hadTrailingNewline: false };
  }
  const hadTrailingNewline = norm.endsWith("\n");
  const raw = hadTrailingNewline ? norm.slice(0, -1) : norm;
  return {
    lines: raw.split("\n"),
    eol,
    hadTrailingNewline,
  };
}

function joinSourceLines(
  lines: readonly string[],
  eol: "\r\n" | "\n",
  hadTrailingNewline: boolean,
): string {
  if (lines.length === 0) return "";
  const joined = lines.join(eol);
  return hadTrailingNewline ? `${joined}${eol}` : joined;
}

/**
 * Expand 1-based inclusive line ranges by `contextLines`, clamp into `[1, maxLine]`,
 * sort ascending, and merge overlapping or immediately adjacent ranges into minimal
 * contiguous excerpts.
 */
export function mergeLineRanges(
  ranges: readonly LineRange[],
  contextLines = 2,
  maxLine?: number,
): LineRange[] {
  if (ranges.length === 0) return [];
  const ctx = Math.max(0, Math.trunc(contextLines));
  const limit = maxLine !== undefined && maxLine >= 1
    ? Math.trunc(maxLine)
    : undefined;

  const expanded: LineRange[] = ranges.map((r) => {
    const rawStart = Math.min(r.startLine, r.endLine) - ctx;
    const rawEnd = Math.max(r.startLine, r.endLine) + ctx;
    const startLine = Math.max(1, limit ? Math.min(rawStart, limit) : rawStart);
    const endLine = Math.max(
      startLine,
      limit ? Math.min(rawEnd, limit) : rawEnd,
    );
    return { startLine, endLine };
  });

  expanded.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);

  const merged: LineRange[] = [];
  for (const cur of expanded) {
    const prev = merged.at(-1);
    if (!prev || cur.startLine > prev.endLine + 1) {
      merged.push({ ...cur });
    } else {
      prev.endLine = Math.max(prev.endLine, cur.endLine);
    }
  }
  return merged;
}

function shortLabel(filePath: string, root?: string): string {
  if (!root) return filePath;
  const cleanRoot = root.replace(/[\\/]+$/, "");
  if (cleanRoot && filePath.startsWith(`${cleanRoot}/`)) {
    return filePath.slice(cleanRoot.length + 1);
  }
  return filePath;
}

// -----------------------------------------------------------------------------
// Builders: Find-in-Files & Agent Changes
// -----------------------------------------------------------------------------

/**
 * Build an editable `MultibufferDocument` from Find-in-Files `ProjectSearchHit[]`,
 * expanding each hit by `contextLines` and merging overlapping excerpts per file.
 */
export function buildMultibufferFromSearchHits(
  hits: readonly ProjectSearchHit[],
  filesByPath: Readonly<Record<string, MultibufferFileSnapshot>>,
  opts?: { title?: string; root?: string; contextLines?: number },
): MultibufferDocument {
  const contextLines = opts?.contextLines ?? 2;
  const byFile = new Map<string, LineRange[]>();
  for (const hit of hits) {
    const list = byFile.get(hit.path);
    const range: LineRange = { startLine: hit.line, endLine: hit.line };
    if (list) list.push(range);
    else byFile.set(hit.path, [range]);
  }

  const excerpts: MultibufferExcerpt[] = [];
  let seq = 0;

  for (const [filePath, rawRanges] of byFile.entries()) {
    const snap = filesByPath[filePath];
    if (!snap) continue;
    const { lines } = splitSourceLines(snap.text);
    const merged = mergeLineRanges(rawRanges, contextLines, lines.length);
    const fileHash = snap.fileHash ?? hashFileContent(snap.text);
    const rel = shortLabel(filePath, opts?.root);

    for (const r of merged) {
      const slice = lines.slice(r.startLine - 1, r.endLine);
      excerpts.push({
        id: `mb-search-${++seq}`,
        filePath,
        startLine: r.startLine,
        endLine: r.endLine,
        originalLines: [...slice],
        currentLines: [...slice],
        ...(snap.mtimeMs !== undefined ? { fileMtimeMs: snap.mtimeMs } : {}),
        fileHash,
        headerLabel: `${rel}:${r.startLine}-${r.endLine}`,
      });
    }
  }

  return {
    id: `multibuffer-search-${Date.now()}`,
    title: opts?.title ?? "Search Results Multibuffer",
    source: "search",
    excerpts,
  };
}

/** Find approximate 1-based line ranges in `fileText` for a `ChangedFile`. */
function changedLineRangesForFile(
  file: ChangedFile,
  fileText: string,
  totalLines: number,
): LineRange[] {
  const ranges: LineRange[] = [];
  const hunks = buildFileHunks(file);

  for (const h of hunks) {
    const newLines = h.lines
      .filter((l) => l.sign !== "-" && typeof l.newNo === "number")
      .map((l) => l.newNo!);
    if (newLines.length > 0) {
      ranges.push({
        startLine: Math.min(...newLines),
        endLine: Math.max(...newLines),
      });
      continue;
    }
    if (h.newStart !== undefined) {
      const span = Math.max(1, h.added);
      ranges.push({
        startLine: Math.max(1, h.newStart),
        endLine: Math.min(totalLines, Math.max(1, h.newStart) + span - 1),
      });
    }
  }

  // Fallback: locate `newText` snippets directly in `fileText` when line numbers weren't present.
  if (ranges.length === 0) {
    for (const change of file.changes) {
      for (const edit of change.edits) {
        if (!edit.newText) continue;
        const idx = fileText.indexOf(edit.newText);
        if (idx >= 0) {
          const before = fileText.slice(0, idx);
          const startLine = before.split("\n").length;
          const span = Math.max(1, edit.newText.split("\n").length);
          ranges.push({ startLine, endLine: startLine + span - 1 });
        }
      }
    }
  }

  // Final fallback (e.g. newly written file or pure deletions): include bounded preview from line 1.
  if (ranges.length === 0) {
    ranges.push({
      startLine: 1,
      endLine: Math.min(totalLines, 60),
    });
  }

  return ranges;
}

/**
 * Build an editable `MultibufferDocument` from Coding Agent `ChangedFile[]`, opening all
 * modified files' changed hunks in one unified editable buffer.
 */
export function buildMultibufferFromAgentChanges(
  files: readonly ChangedFile[],
  filesByPath: Readonly<Record<string, MultibufferFileSnapshot>>,
  opts?: { title?: string; cwd?: string; contextLines?: number },
): MultibufferDocument {
  const contextLines = opts?.contextLines ?? 2;
  const excerpts: MultibufferExcerpt[] = [];
  let seq = 0;

  for (const file of files) {
    const snap = filesByPath[file.path];
    if (!snap) continue;
    const { lines } = splitSourceLines(snap.text);
    const rawRanges = changedLineRangesForFile(file, snap.text, lines.length);
    const merged = mergeLineRanges(rawRanges, contextLines, lines.length);
    const fileHash = snap.fileHash ?? hashFileContent(snap.text);
    const rel = shortLabel(file.path, opts?.cwd);

    for (const r of merged) {
      const slice = lines.slice(r.startLine - 1, r.endLine);
      excerpts.push({
        id: `mb-agent-${++seq}`,
        filePath: file.path,
        startLine: r.startLine,
        endLine: r.endLine,
        originalLines: [...slice],
        currentLines: [...slice],
        ...(snap.mtimeMs !== undefined ? { fileMtimeMs: snap.mtimeMs } : {}),
        fileHash,
        headerLabel: `${rel}:${r.startLine}-${r.endLine}`,
      });
    }
  }

  return {
    id: `multibuffer-agent-${Date.now()}`,
    title: opts?.title ?? "Agent Changes Multibuffer",
    source: "agent-changes",
    excerpts,
  };
}

// -----------------------------------------------------------------------------
// State Inspection, Editing & Projection Mapping
// -----------------------------------------------------------------------------

/** Whether an excerpt's `currentLines` differ from its `originalLines`. */
export function isExcerptDirty(excerpt: MultibufferExcerpt): boolean {
  if (excerpt.currentLines.length !== excerpt.originalLines.length) return true;
  for (let i = 0; i < excerpt.originalLines.length; i++) {
    if (excerpt.currentLines[i] !== excerpt.originalLines[i]) return true;
  }
  return false;
}

/** Total number of modified excerpts across the multibuffer. */
export function multibufferDirtyCount(doc: MultibufferDocument): number {
  let n = 0;
  for (const ex of doc.excerpts) {
    if (isExcerptDirty(ex)) n++;
  }
  return n;
}

/** Immutably update the text of one excerpt by `excerptId`. */
export function updateExcerptText(
  doc: MultibufferDocument,
  excerptId: string,
  nextText: string,
): MultibufferDocument {
  const nextLines = nextText.replace(/\r\n?/g, "\n").split("\n");
  return {
    ...doc,
    excerpts: doc.excerpts.map((ex) =>
      ex.id === excerptId ? { ...ex, currentLines: nextLines } : ex
    ),
  };
}

/**
 * Project all excerpts into a unified line sequence (interleaving non-editable excerpt headers
 * with editable code lines) for accurate unified-line <-> source-file mapping.
 */
export function projectMultibuffer(
  doc: MultibufferDocument,
): MultibufferProjectedLine[] {
  const out: MultibufferProjectedLine[] = [];
  let unifiedLine = 1;
  for (const ex of doc.excerpts) {
    out.push({
      kind: "header",
      unifiedLine: unifiedLine++,
      excerptId: ex.id,
      filePath: ex.filePath,
      label: ex.headerLabel ?? `${ex.filePath}:${ex.startLine}-${ex.endLine}`,
      dirty: isExcerptDirty(ex),
    });
    for (let i = 0; i < ex.currentLines.length; i++) {
      out.push({
        kind: "code",
        unifiedLine: unifiedLine++,
        excerptId: ex.id,
        filePath: ex.filePath,
        sourceLine: ex.startLine + i,
        excerptLineIndex: i,
        text: ex.currentLines[i],
      });
    }
  }
  return out;
}

/** Map a 1-based unified line index back to its source excerpt and line. */
export function mapUnifiedLineToExcerpt(
  projection: readonly MultibufferProjectedLine[],
  unifiedLine: number,
): Extract<MultibufferProjectedLine, { kind: "code" }> | null {
  const row = projection[unifiedLine - 1];
  if (!row || row.kind !== "code") return null;
  return row;
}

// -----------------------------------------------------------------------------
// Conflict-Checked Patch Application & Atomic Multi-File Save
// -----------------------------------------------------------------------------

/**
 * Apply edited multibuffer excerpts for a single file onto `currentDiskText`.
 *
 * Strictly verifies `fileHash` (both sync `fnv128:` and async `sha256:` digests) AND verifies
 * that each excerpt's original source lines still match disk before patching. If the file
 * changed externally on disk, returns `{ ok: false, conflict: true, reason }` and never
 * silently overwrites.
 */
export async function applyMultibufferEditsToFile(
  filePath: string,
  currentDiskText: string,
  excerptsForFile: readonly MultibufferExcerpt[],
): Promise<MultibufferFilePatchResult> {
  if (excerptsForFile.length === 0) {
    return {
      ok: true,
      filePath,
      nextText: currentDiskText,
      nextHash: hashFileContent(currentDiskText),
      updatedExcerptsCount: 0,
    };
  }

  const expectedHash = excerptsForFile[0].fileHash;
  if (!(await matchesExpectedHash(expectedHash, currentDiskText))) {
    return {
      ok: false,
      filePath,
      conflict: true,
      reason:
        "File changed on disk since multibuffer was opened — save aborted to prevent overwriting external edits",
    };
  }

  const dirty = excerptsForFile
    .filter((ex) => isExcerptDirty(ex))
    .sort((a, b) => b.startLine - a.startLine);

  if (dirty.length === 0) {
    return {
      ok: true,
      filePath,
      nextText: currentDiskText,
      nextHash: expectedHash,
      updatedExcerptsCount: 0,
    };
  }

  // Ensure no overlapping excerpt line ranges within the same file.
  for (let i = 1; i < dirty.length; i++) {
    const higher = dirty[i - 1];
    const lower = dirty[i];
    if (lower.endLine >= higher.startLine) {
      return {
        ok: false,
        filePath,
        conflict: true,
        reason:
          "Overlapping excerpts in the same file cannot be safely patched",
      };
    }
  }

  const { lines, eol, hadTrailingNewline } = splitSourceLines(currentDiskText);
  const patched = [...lines];

  // Apply in descending startLine order so insertions/deletions don't shift earlier line numbers.
  for (const ex of dirty) {
    const startIdx = ex.startLine - 1;
    const deleteCount = ex.endLine - ex.startLine + 1;
    if (startIdx < 0 || startIdx + deleteCount > patched.length) {
      return {
        ok: false,
        filePath,
        conflict: true,
        reason:
          `Excerpt range L${ex.startLine}-${ex.endLine} is out of bounds for current file`,
      };
    }
    for (let j = 0; j < deleteCount; j++) {
      if (patched[startIdx + j] !== ex.originalLines[j]) {
        return {
          ok: false,
          filePath,
          conflict: true,
          reason: `Source line ${ex.startLine + j} changed on disk`,
        };
      }
    }
    patched.splice(startIdx, deleteCount, ...ex.currentLines);
  }

  const nextText = joinSourceLines(patched, eol, hadTrailingNewline);
  const nextHash = expectedHash.startsWith("sha256:")
    ? await sha256FileContent(nextText)
    : hashFileContent(nextText);

  return {
    ok: true,
    filePath,
    nextText,
    nextHash,
    updatedExcerptsCount: dirty.length,
  };
}

/**
 * Atomic two-phase multi-file save across every dirty file in `doc`:
 * - Phase 1: Reads and conflict-checks EVERY dirty file in memory before writing anything.
 *   If ANY file has a conflict or read error, writes ZERO files and reports all conflicts.
 * - Phase 2: Writes all validated files and returns a refreshed `MultibufferDocument` with
 *   updated `startLine`/`endLine`, `originalLines`, `fileHash`, and `fileMtimeMs`.
 */
export async function saveMultibufferAtomic(
  doc: MultibufferDocument,
  io: MultibufferFileIO,
): Promise<MultibufferSaveResult> {
  // Group all excerpts by filePath, and determine which files have dirty excerpts.
  const allByFile = new Map<string, MultibufferExcerpt[]>();
  const dirtyFiles = new Set<string>();
  for (const ex of doc.excerpts) {
    const list = allByFile.get(ex.filePath);
    if (list) list.push(ex);
    else allByFile.set(ex.filePath, [ex]);
    if (isExcerptDirty(ex)) dirtyFiles.add(ex.filePath);
  }

  if (dirtyFiles.size === 0) {
    return {
      ok: true,
      savedPaths: [],
      conflicts: [],
      errors: [],
      nextDoc: doc,
    };
  }

  const planned: Array<{
    filePath: string;
    nextText: string;
    nextHash: string;
  }> = [];
  const conflicts: Array<{ filePath: string; reason: string }> = [];
  const errors: Array<{ filePath: string; message: string }> = [];

  // Phase 1: Validate every dirty file before writing a single byte.
  for (const filePath of dirtyFiles) {
    const excerpts = allByFile.get(filePath) ?? [];
    try {
      const disk = await io.read(filePath);
      const patched = await applyMultibufferEditsToFile(
        filePath,
        disk.text,
        excerpts,
      );
      if (!patched.ok) {
        conflicts.push({ filePath, reason: patched.reason });
      } else {
        planned.push({
          filePath,
          nextText: patched.nextText,
          nextHash: patched.nextHash,
        });
      }
    } catch (e) {
      errors.push({
        filePath,
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  if (conflicts.length > 0 || errors.length > 0) {
    return {
      ok: false,
      savedPaths: [],
      conflicts,
      errors,
      nextDoc: doc,
    };
  }

  // Phase 2: Write every validated file.
  const savedPaths: string[] = [];
  const savedMeta = new Map<string, { nextHash: string; mtimeMs?: number }>();
  for (const item of planned) {
    try {
      const res = await io.write(item.filePath, item.nextText);
      savedPaths.push(item.filePath);
      savedMeta.set(item.filePath, {
        nextHash: item.nextHash,
        mtimeMs: res?.mtimeMs,
      });
    } catch (e) {
      errors.push({
        filePath: item.filePath,
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // Recompute line offsets for excerpts in saved files (in ascending startLine order).
  const lineDeltaByExcerptId = new Map<
    string,
    { startLine: number; endLine: number }
  >();
  for (const [filePath, exList] of allByFile.entries()) {
    if (!savedMeta.has(filePath)) continue;
    const sorted = [...exList].sort((a, b) => a.startLine - b.startLine);
    let cumulativeShift = 0;
    for (const ex of sorted) {
      const nextStart = ex.startLine + cumulativeShift;
      const nextEnd = nextStart + Math.max(0, ex.currentLines.length - 1);
      lineDeltaByExcerptId.set(ex.id, {
        startLine: nextStart,
        endLine: nextEnd,
      });
      cumulativeShift += ex.currentLines.length - ex.originalLines.length;
    }
  }

  const nextExcerpts = doc.excerpts.map((ex) => {
    const meta = savedMeta.get(ex.filePath);
    if (!meta) return ex;
    const range = lineDeltaByExcerptId.get(ex.id);
    const startLine = range?.startLine ?? ex.startLine;
    const endLine = range?.endLine ?? ex.endLine;
    const baseLabel = ex.headerLabel?.replace(/:\d+-\d+$/, "") ?? ex.filePath;
    return {
      ...ex,
      startLine,
      endLine,
      originalLines: [...ex.currentLines],
      currentLines: [...ex.currentLines],
      fileHash: meta.nextHash,
      ...(meta.mtimeMs !== undefined ? { fileMtimeMs: meta.mtimeMs } : {}),
      headerLabel: `${baseLabel}:${startLine}-${endLine}`,
    };
  });

  return {
    ok: errors.length === 0,
    savedPaths,
    conflicts,
    errors,
    nextDoc: { ...doc, excerpts: nextExcerpts },
  };
}

// -----------------------------------------------------------------------------
// In-Memory Multibuffer Seed Registry (for Agent Changes -> Editor handoff)
// -----------------------------------------------------------------------------

export interface MultibufferSeed {
  title: string;
  cwd?: string;
  changedFiles: ChangedFile[];
}

const seedRegistry = new Map<string, MultibufferSeed>();
let seedSeq = 0;

/** Register a transient multibuffer seed and return its id (consumed once by `EditorTileBody`). */
export function registerMultibufferSeed(seed: MultibufferSeed): string {
  const id = `mbs-${Date.now()}-${++seedSeq}`;
  seedRegistry.set(id, seed);
  // Keep registry bounded if a tile is closed before consuming.
  if (seedRegistry.size > 20) {
    const oldest = seedRegistry.keys().next().value;
    if (oldest) seedRegistry.delete(oldest);
  }
  return id;
}

/** Consume and remove a previously registered multibuffer seed. */
export function consumeMultibufferSeed(id: string): MultibufferSeed | null {
  const seed = seedRegistry.get(id) ?? null;
  if (seed) seedRegistry.delete(id);
  return seed;
}
