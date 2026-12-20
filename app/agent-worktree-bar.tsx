// Floating Unread-Prompt Jump Bar (one-click focus across Coding tiles awaiting approval,
// errored, or finished) and Worktree Lifecycle Strip (Open SCM, Merge into base, Cleanup).

import { useState } from "denext";
import type { AttentionTile } from "../lib/agent/jump-bar.ts";
import type { ScmClient } from "../lib/scm/types.ts";

export function AttentionJumpBar(props: {
  items: readonly AttentionTile[];
  onFocus(tileId: string): void;
  onOpenInbox?(): void;
}) {
  if (props.items.length === 0) return null;
  return (
    <div
      class="agent-jump-bar"
      data-testid="agent-attention-bar"
      role="region"
      aria-label="Coding tiles needing attention"
    >
      <span class="agent-jump-bar-label">
        Waiting ({props.items.length}):
      </span>
      {props.onOpenInbox && (
        <button
          type="button"
          class="agent-jump-pill"
          data-testid="agent-open-inbox"
          title="Open the focused Needs You Escalation Inbox (snooze, mute, triage)"
          onClick={props.onOpenInbox}
        >
          Inbox
        </button>
      )}
      {props.items.slice(0, 6).map((item) => (
        <button
          type="button"
          key={item.id}
          class={`agent-jump-pill is-${item.kind}`}
          data-testid="agent-attention-pill"
          data-kind={item.kind}
          title={`${item.title}: ${item.detail}`}
          onClick={() => props.onFocus(item.id)}
        >
          <span class="agent-jump-dot">
            {item.kind === "asking" ? "!" : "✓"}
          </span>
          <span>{item.title}</span>
          <span class="agent-jump-detail">{item.detail}</span>
        </button>
      ))}
    </div>
  );
}

export function WorktreeLifecycleBar(props: {
  worktree: { path: string; branch: string; repo: string };
  scm?: ScmClient;
  onOpenScm(): void;
  onMerged?(msg: string): void;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const mergeIntoMain = async () => {
    if (!props.scm) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await props.scm.mergeBranch({
        root: props.worktree.repo,
        branch: props.worktree.branch,
      });
      if (!res.ok) {
        setStatus(res.error ?? "Merge failed.");
      } else {
        const msg = `Merged ${props.worktree.branch} into main repo`;
        setStatus(msg);
        props.onMerged?.(msg);
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const cleanupWorktree = async (force = false) => {
    if (!props.scm) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await props.scm.worktreeRemove({
        root: props.worktree.repo,
        path: props.worktree.path,
        ...(force ? { force: true } : {}),
      });
      if (!res.ok) {
        setStatus(
          res.dirty
            ? "Uncommitted changes in worktree — commit or use Source Control."
            : res.error ?? "Could not remove worktree.",
        );
      } else {
        setConfirmRemove(false);
        setStatus(`Removed worktree ${props.worktree.branch}`);
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      class="worktree-lifecycle-bar"
      data-testid="worktree-lifecycle-bar"
      role="region"
      aria-label="Worktree lifecycle"
    >
      <span class="worktree-lifecycle-tag">
        Worktree <code>{props.worktree.branch}</code>
      </span>
      <button
        type="button"
        class="btn-quiet worktree-btn"
        data-testid="worktree-open-scm"
        onClick={props.onOpenScm}
      >
        Review / PR
      </button>
      {props.scm && (
        <>
          <button
            type="button"
            class="btn-quiet worktree-btn"
            data-testid="worktree-merge"
            disabled={busy}
            title={`Merge ${props.worktree.branch} into ${props.worktree.repo}`}
            onClick={() => void mergeIntoMain()}
          >
            Merge to Base
          </button>
          {!confirmRemove
            ? (
              <button
                type="button"
                class="btn-quiet worktree-btn is-danger"
                data-testid="worktree-cleanup"
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
              >
                Cleanup…
              </button>
            )
            : (
              <>
                <button
                  type="button"
                  class="btn-primary worktree-btn is-danger"
                  data-testid="worktree-cleanup-yes"
                  disabled={busy}
                  onClick={() => void cleanupWorktree(false)}
                >
                  Confirm Remove
                </button>
                <button
                  type="button"
                  class="btn-quiet worktree-btn"
                  onClick={() => setConfirmRemove(false)}
                >
                  Cancel
                </button>
              </>
            )}
        </>
      )}
      {status && <span class="worktree-lifecycle-status">{status}</span>}
    </div>
  );
}
