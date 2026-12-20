/**
 * Real Git-ref Turn Checkpointing types & formatting helpers.
 *
 * Before each Coding tile turn sends a prompt, Qutty snapshots the repository's
 * working tree (tracked + untracked non-ignored files) into a detached Git tree
 * object using a temporary `GIT_INDEX_FILE` copy — never mutating the user's
 * real Git index or polluting `git stash`.
 *
 * Pure and client-safe.
 *
 * @module
 */

export interface TurnGitCheckpoint {
  id: string;
  hubId: string;
  cwd: string;
  turnRowId: string;
  turnIndex: number;
  treeOid: string;
  promptPreview: string;
  capturedAt: number;
  /** True when captured automatically as a safety backup right before a rewind. */
  safety?: boolean;
}

export interface CheckpointCaptureRequest {
  hubId: string;
  cwd: string;
  turnRowId: string;
  turnIndex: number;
  promptPreview: string;
}

export interface CheckpointRestoreRequest {
  hubId: string;
  cwd: string;
  checkpointId: string;
}

export interface CheckpointRestoreResult {
  ok: boolean;
  restoredTreeOid?: string;
  safetyCheckpointId?: string;
  error?: string;
}

export function formatCheckpointLabel(cp: TurnGitCheckpoint): string {
  const short = cp.treeOid.slice(0, 7);
  if (cp.safety) return `Pre-rewind backup (${short})`;
  const preview = cp.promptPreview.trim().replace(/\s+/g, " ").slice(0, 48);
  return `#${cp.turnIndex} · ${short}${preview ? ` · ${preview}` : ""}`;
}
