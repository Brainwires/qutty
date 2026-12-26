/**
 * Pure per-workspace DAP breakpoint store, localStorage persistence, DAP
 * `SourceBreakpoint[]` mapping, and lightweight cross-tile sync bus (#268).
 *
 * Keeps Editor gutter clicks and Debugger tile breakpoint panels synchronized
 * cleanly without tight coupling.
 *
 * @module
 */

import type { DapBreakpoint, DapSourceBreakpoint } from "./dap-protocol.ts";

export interface DebugBreakpoint {
  readonly id: string;
  readonly filePath: string;
  /** 1-based line number. */
  readonly line: number;
  readonly enabled: boolean;
  readonly condition?: string;
  readonly logMessage?: string;
  readonly verified?: boolean;
  readonly verifiedLine?: number;
  readonly message?: string;
}

/** Active stopped execution location broadcast from Debugger tile to Editor tiles. */
export interface DebugStoppedLocation {
  readonly tileId: string;
  readonly filePath: string;
  /** 1-based line number. */
  readonly line: number;
  readonly frameId?: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const STORAGE_PREFIX = "qutty.debug.breakpoints.v1:";

/** Normalize path separators so macOS/Linux/Windows lookups match reliably. */
export function normalizeBreakpointPath(path: string): string {
  return path.trim().replaceAll("\\", "/").replace(/\/+$/, "");
}

/** Deterministic identifier for a breakpoint at `(filePath, line)`. */
function breakpointIdFor(filePath: string, line: number): string {
  return `${normalizeBreakpointPath(filePath)}:${line}`;
}

/** Storage key for a workspace's persisted breakpoints. */
function breakpointsStorageKey(workspaceKey: string): string {
  const norm = normalizeBreakpointPath(workspaceKey || "default");
  return `${STORAGE_PREFIX}${norm}`;
}

/** Sort breakpoints deterministically by file path then line number. */
function sortBreakpoints(
  list: readonly DebugBreakpoint[],
): DebugBreakpoint[] {
  return [...list].sort((a, b) => {
    const cmp = a.filePath.localeCompare(b.filePath);
    return cmp !== 0 ? cmp : a.line - b.line;
  });
}

/** Toggle a breakpoint at `(filePath, line)`: removes if present, adds enabled if absent. */
export function toggleBreakpoint(
  list: readonly DebugBreakpoint[],
  filePath: string,
  line: number,
): DebugBreakpoint[] {
  const normPath = normalizeBreakpointPath(filePath);
  if (!normPath || !Number.isInteger(line) || line < 1) return [...list];
  const id = breakpointIdFor(normPath, line);
  const exists = list.some((bp) => bp.id === id);
  if (exists) {
    return list.filter((bp) => bp.id !== id);
  }
  return sortBreakpoints([
    ...list,
    { id, filePath: normPath, line, enabled: true },
  ]);
}

/** Enable or disable a breakpoint by id. */
export function setBreakpointEnabled(
  list: readonly DebugBreakpoint[],
  id: string,
  enabled: boolean,
): DebugBreakpoint[] {
  return list.map((bp) => (bp.id === id ? { ...bp, enabled } : bp));
}

/** Update or clear a breakpoint's conditional expression. */
export function updateBreakpointCondition(
  list: readonly DebugBreakpoint[],
  id: string,
  condition: string | undefined,
): DebugBreakpoint[] {
  const clean = condition?.trim() || undefined;
  return list.map((bp) => {
    if (bp.id !== id) return bp;
    const { condition: _prev, ...rest } = bp;
    return clean ? { ...rest, condition: clean } : rest;
  });
}

/** Update or clear a breakpoint's logpoint message. */
export function updateBreakpointLogMessage(
  list: readonly DebugBreakpoint[],
  id: string,
  logMessage: string | undefined,
): DebugBreakpoint[] {
  const clean = logMessage?.trim() || undefined;
  return list.map((bp) => {
    if (bp.id !== id) return bp;
    const { logMessage: _prev, ...rest } = bp;
    return clean ? { ...rest, logMessage: clean } : rest;
  });
}

/** Remove a single breakpoint by id. */
export function removeBreakpoint(
  list: readonly DebugBreakpoint[],
  id: string,
): DebugBreakpoint[] {
  return list.filter((bp) => bp.id !== id);
}

/** Return all breakpoints registered for `filePath`. */
export function breakpointsForFile(
  list: readonly DebugBreakpoint[],
  filePath: string,
): DebugBreakpoint[] {
  const norm = normalizeBreakpointPath(filePath);
  return list.filter((bp) => normalizeBreakpointPath(bp.filePath) === norm);
}

/** Map enabled breakpoints for a file into DAP `SourceBreakpoint[]` entries. */
export function toDapSourceBreakpoints(
  list: readonly DebugBreakpoint[],
  filePath: string,
): DapSourceBreakpoint[] {
  return breakpointsForFile(list, filePath)
    .filter((bp) => bp.enabled)
    .map((bp) => ({
      line: bp.line,
      ...(bp.condition ? { condition: bp.condition } : {}),
      ...(bp.logMessage ? { logMessage: bp.logMessage } : {}),
    }));
}

/** Group enabled breakpoints by file path for batch DAP `setBreakpoints` calls. */
export function groupEnabledBreakpointsByFile(
  list: readonly DebugBreakpoint[],
): Map<string, DapSourceBreakpoint[]> {
  const byFile = new Map<string, DapSourceBreakpoint[]>();
  for (const bp of list) {
    if (!bp.enabled) continue;
    const norm = normalizeBreakpointPath(bp.filePath);
    const arr = byFile.get(norm) ?? [];
    arr.push({
      line: bp.line,
      ...(bp.condition ? { condition: bp.condition } : {}),
      ...(bp.logMessage ? { logMessage: bp.logMessage } : {}),
    });
    byFile.set(norm, arr);
  }
  return byFile;
}

/** Apply verified status returned by a DAP `setBreakpoints` response back to breakpoints for `filePath`. */
export function applyDapVerifiedBreakpoints(
  list: readonly DebugBreakpoint[],
  filePath: string,
  verified: readonly DapBreakpoint[],
): DebugBreakpoint[] {
  const norm = normalizeBreakpointPath(filePath);
  let idx = 0;
  return list.map((bp) => {
    if (normalizeBreakpointPath(bp.filePath) !== norm || !bp.enabled) {
      return bp;
    }
    const v = verified[idx++];
    if (!v) return bp;
    return {
      ...bp,
      verified: v.verified,
      ...(v.line !== undefined ? { verifiedLine: v.line } : {}),
      ...(v.message ? { message: v.message } : {}),
    };
  });
}

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof globalThis.localStorage !== "undefined"
      ? globalThis.localStorage
      : undefined;
  } catch {
    return undefined;
  }
}

/** Load breakpoints for a workspace from storage (safely ignores corrupted entries). */
export function loadWorkspaceBreakpoints(
  workspaceKey: string,
  storage: StorageLike | undefined = defaultStorage(),
): DebugBreakpoint[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(breakpointsStorageKey(workspaceKey));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: DebugBreakpoint[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      if (typeof o.filePath !== "string" || !o.filePath.trim()) continue;
      if (
        typeof o.line !== "number" || !Number.isInteger(o.line) || o.line < 1
      ) {
        continue;
      }
      const normPath = normalizeBreakpointPath(o.filePath);
      const id = breakpointIdFor(normPath, o.line);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        filePath: normPath,
        line: o.line,
        enabled: o.enabled !== false,
        ...(typeof o.condition === "string" && o.condition.trim()
          ? { condition: o.condition.trim() }
          : {}),
        ...(typeof o.logMessage === "string" && o.logMessage.trim()
          ? { logMessage: o.logMessage.trim() }
          : {}),
      });
    }
    return sortBreakpoints(out);
  } catch {
    return [];
  }
}

/** Save breakpoints for a workspace to storage (stripping transient verification state). */
export function saveWorkspaceBreakpoints(
  workspaceKey: string,
  list: readonly DebugBreakpoint[],
  storage: StorageLike | undefined = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const persisted = list.map((bp) => ({
      filePath: bp.filePath,
      line: bp.line,
      enabled: bp.enabled,
      ...(bp.condition ? { condition: bp.condition } : {}),
      ...(bp.logMessage ? { logMessage: bp.logMessage } : {}),
    }));
    storage.setItem(
      breakpointsStorageKey(workspaceKey),
      JSON.stringify(persisted),
    );
  } catch {
    // Storage quota or unavailable — ignore silently.
  }
}

type BreakpointListener = (list: readonly DebugBreakpoint[]) => void;
type StoppedListener = (loc: DebugStoppedLocation | null) => void;

/**
 * In-memory reactive store bridging Editor gutters and Debugger tiles in the same window.
 * Automatically persists breakpoints to `localStorage` under a shared workspace key.
 */
export class DebugBreakpointBus {
  #workspaceKey = "default";
  #breakpoints: DebugBreakpoint[] = [];
  #loaded = false;
  #stopped: DebugStoppedLocation | null = null;
  #bpListeners = new Set<BreakpointListener>();
  #stoppedListeners = new Set<StoppedListener>();
  #storage?: StorageLike;

  constructor(storage?: StorageLike) {
    this.#storage = storage;
  }

  #getStorage(): StorageLike | undefined {
    return this.#storage ?? defaultStorage();
  }

  #ensureLoaded(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    this.#breakpoints = loadWorkspaceBreakpoints(
      this.#workspaceKey,
      this.#getStorage(),
    );
  }

  getWorkspaceKey(): string {
    return this.#workspaceKey;
  }

  setWorkspaceKey(key: string): void {
    const norm = normalizeBreakpointPath(key || "default");
    if (norm === this.#workspaceKey && this.#loaded) return;
    this.#workspaceKey = norm;
    this.#loaded = true;
    this.#breakpoints = loadWorkspaceBreakpoints(norm, this.#getStorage());
    this.#emitBreakpoints();
  }

  getBreakpoints(): readonly DebugBreakpoint[] {
    this.#ensureLoaded();
    return this.#breakpoints;
  }

  setBreakpoints(next: readonly DebugBreakpoint[]): void {
    this.#ensureLoaded();
    this.#breakpoints = sortBreakpoints(next);
    saveWorkspaceBreakpoints(
      this.#workspaceKey,
      this.#breakpoints,
      this.#getStorage(),
    );
    this.#emitBreakpoints();
  }

  toggle(filePath: string, line: number): readonly DebugBreakpoint[] {
    this.#ensureLoaded();
    this.setBreakpoints(toggleBreakpoint(this.#breakpoints, filePath, line));
    return this.#breakpoints;
  }

  update(
    fn: (current: readonly DebugBreakpoint[]) => readonly DebugBreakpoint[],
  ): readonly DebugBreakpoint[] {
    this.#ensureLoaded();
    this.setBreakpoints(fn(this.#breakpoints));
    return this.#breakpoints;
  }

  subscribeBreakpoints(cb: BreakpointListener): () => void {
    this.#ensureLoaded();
    this.#bpListeners.add(cb);
    return () => {
      this.#bpListeners.delete(cb);
    };
  }

  getStoppedLocation(): DebugStoppedLocation | null {
    return this.#stopped;
  }

  setStoppedLocation(loc: DebugStoppedLocation | null): void {
    const next = loc
      ? { ...loc, filePath: normalizeBreakpointPath(loc.filePath) }
      : null;
    if (
      this.#stopped?.tileId === next?.tileId &&
      this.#stopped?.filePath === next?.filePath &&
      this.#stopped?.line === next?.line &&
      this.#stopped?.frameId === next?.frameId
    ) {
      return;
    }
    this.#stopped = next;
    for (const cb of this.#stoppedListeners) cb(this.#stopped);
  }

  clearStoppedForTile(tileId: string): void {
    if (this.#stopped?.tileId === tileId) {
      this.setStoppedLocation(null);
    }
  }

  subscribeStopped(cb: StoppedListener): () => void {
    this.#stoppedListeners.add(cb);
    return () => {
      this.#stoppedListeners.delete(cb);
    };
  }

  #emitBreakpoints(): void {
    for (const cb of this.#bpListeners) cb(this.#breakpoints);
  }
}

/** Shared window-scoped breakpoint & active stopped-line bus. */
export const debugBreakpointBus = new DebugBreakpointBus();
