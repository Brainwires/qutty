// Worktree-Backed Task Space creation & safe teardown dialogs (Issue #264):
//
// - `TaskSpaceDialog`: pick repository (auto-detected from workspace CWD), enter task/branch
//   name, inspect `<repoRoot>/qutty.yaml`, require explicit trust approval for `setup` /
//   `devCommand` (keyed by SHA-256 trust hash so edits re-prompt), choose linked tile bundle
//   (Coding, Terminal, SCM, Preview Browser), and provision the worktree-backed Space.
// - `TaskSpaceTeardownDialog`: inspect dirty state before closing a worktree-backed Space,
//   warn clearly on uncommitted changes, and let the user keep the worktree, remove a clean
//   worktree, or explicitly force-remove a dirty worktree (optionally deleting its branch).

import { useEffect, useMemo, useState } from "denext";
import type { ScmClient } from "../lib/scm/types.ts";
import { branchSlug, checkoutPath } from "../lib/scm/worktrees.ts";
import type { WorkspaceSpace } from "../lib/workspace/spaces.ts";
import {
  allocateTaskSpacePortOffset,
  buildTaskSpaceEnv,
  interpolatePreviewUrl,
  isRepoConfigTrusted,
  loadTrustedRepoHashes,
  saveTrustedRepoHash,
  type TaskSpaceEnv,
  type TaskSpaceLifecycle,
  type TaskSpaceRepoInspection,
  type TaskSpaceTileKind,
} from "../lib/workspace/task-space.ts";
import { Modal } from "./modal.tsx";

export interface TaskSpaceCreatedPayload {
  name: string;
  repoRoot: string;
  worktreePath: string;
  branch: string;
  portOffset: number;
  worktreeId: string;
  env: TaskSpaceEnv;
  previewUrl?: string;
  setupCommands: string[];
  devCommand?: string;
  tiles: TaskSpaceTileKind[];
}

const ALL_TILE_OPTIONS: readonly {
  kind: TaskSpaceTileKind;
  label: string;
  detail: string;
}[] = [
  {
    kind: "coding",
    label: "Coding",
    detail: "Agent chat tile in worktree CWD",
  },
  {
    kind: "terminal",
    label: "Terminal",
    detail: "Shell with QUTTY_PORT_OFFSET & PORT env",
  },
  {
    kind: "scm",
    label: "Source Control",
    detail: "Git status, diff & PR view on worktree",
  },
  {
    kind: "web",
    label: "Preview Browser",
    detail: "Web tile pointed at interpolated preview URL",
  },
];

export function TaskSpaceDialog(props: {
  defaultCwd: string;
  worktreeFolder?: string;
  existingSpaces: readonly WorkspaceSpace[];
  scm?: ScmClient;
  pickFolder?(): Promise<string | null>;
  onCreated(payload: TaskSpaceCreatedPayload): void;
  onClose(): void;
}) {
  const [repoRoot, setRepoRoot] = useState(props.defaultCwd);
  const [taskName, setTaskName] = useState("");
  const [branch, setBranch] = useState("");
  const [branchTouched, setBranchTouched] = useState(false);
  const [createBranch, setCreateBranch] = useState(true);
  const [inspection, setInspection] = useState<TaskSpaceRepoInspection | null>(
    null,
  );
  const [inspecting, setInspecting] = useState(false);
  const [trustedHashes, setTrustedHashes] = useState<Record<string, string>>(
    () => loadTrustedRepoHashes(),
  );
  const [approveCommands, setApproveCommands] = useState(false);
  const [selectedTiles, setSelectedTiles] = useState<TaskSpaceTileKind[]>([
    "coding",
    "terminal",
    "scm",
  ]);
  const [lifecycle, setLifecycle] = useState<TaskSpaceLifecycle>({
    status: "idle",
  });

  // Resolve initial repository root from current workspace CWD.
  useEffect(() => {
    const scm = props.scm;
    const cwd = props.defaultCwd.trim();
    if (!scm || !cwd) return;
    let gone = false;
    void scm.repoRoot(cwd).then((found) => {
      if (!gone && found) setRepoRoot(found);
    }).catch(() => {});
    return () => {
      gone = true;
    };
  }, [props.scm, props.defaultCwd]);

  // Inspect `<repoRoot>/qutty.yaml` whenever `repoRoot` changes.
  useEffect(() => {
    const scm = props.scm;
    const root = repoRoot.trim();
    if (!scm || !root) {
      setInspection(null);
      return;
    }
    let gone = false;
    setInspecting(true);
    void scm.taskSpaceInspect({ repoRoot: root, trustedHashes }).then(
      (res) => {
        if (gone) return;
        setInspection(res);
        setSelectedTiles([...res.config.defaultTiles]);
        const alreadyTrusted = res.hasCommands &&
          isRepoConfigTrusted(trustedHashes, root, res.trustHash);
        setApproveCommands(alreadyTrusted);
      },
    ).catch(() => {
      if (!gone) setInspection(null);
    }).finally(() => {
      if (!gone) setInspecting(false);
    });
    return () => {
      gone = true;
    };
  }, [props.scm, repoRoot, trustedHashes]);

  const effectiveBranch = useMemo(() => {
    const explicit = branch.trim();
    if (explicit) return explicit;
    const slug = branchSlug(taskName.trim());
    return taskName.trim() ? `task/${slug}` : "";
  }, [branch, taskName]);

  const allocation = useMemo(() => {
    return allocateTaskSpacePortOffset(props.existingSpaces, {
      portBase: inspection?.config.portBase,
      portStride: inspection?.config.portStride,
      branch: effectiveBranch || taskName || "task",
    });
  }, [
    props.existingSpaces,
    inspection?.config.portBase,
    inspection?.config.portStride,
    effectiveBranch,
    taskName,
  ]);

  const previewUrl = useMemo(() => {
    const tpl = inspection?.config.previewUrl;
    if (!tpl) return undefined;
    return interpolatePreviewUrl(tpl, {
      port: allocation.port,
      portOffset: allocation.portOffset,
      worktreeId: allocation.worktreeId,
    });
  }, [inspection?.config.previewUrl, allocation]);

  const plannedWorktreePath = useMemo(() => {
    const root = repoRoot.trim();
    if (!root || !effectiveBranch) return "";
    return checkoutPath(root, effectiveBranch, props.worktreeFolder ?? "");
  }, [repoRoot, effectiveBranch, props.worktreeFolder]);

  const toggleTile = (kind: TaskSpaceTileKind) => {
    setSelectedTiles((prev) =>
      prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind]
    );
  };

  const browseRepo = async () => {
    if (!props.pickFolder) return;
    const picked = await props.pickFolder().catch(() => null);
    if (!picked) return;
    if (props.scm) {
      const root = await props.scm.repoRoot(picked).catch(() => null);
      setRepoRoot(root ?? picked);
    } else {
      setRepoRoot(picked);
    }
  };

  const submit = async () => {
    const scm = props.scm;
    const root = repoRoot.trim();
    const targetBranch = effectiveBranch.trim();
    if (!scm || !root || !targetBranch) return;

    setLifecycle({
      status: "provisioning",
      repoRoot: root,
      branch: targetBranch,
      step: "Creating git worktree & syncing shared assets…",
    });

    try {
      const res = await scm.taskSpaceProvision({
        repoRoot: root,
        branch: targetBranch,
        createBranch,
        ...(props.worktreeFolder
          ? { worktreeFolder: props.worktreeFolder }
          : {}),
        portOffset: allocation.portOffset,
        worktreeId: allocation.worktreeId,
        approveCommands: Boolean(inspection?.hasCommands && approveCommands),
        ...(inspection?.trustHash
          ? { expectedTrustHash: inspection.trustHash }
          : {}),
      });
      if (!res.ok || !res.worktreePath) {
        setLifecycle({
          status: "error",
          message: res.error ?? "Failed to provision Task Space.",
          recoverable: true,
        });
        return;
      }

      if (approveCommands && res.trustHash) {
        setTrustedHashes(saveTrustedRepoHash(root, res.trustHash));
      }

      const env = res.env ?? buildTaskSpaceEnv({
        portOffset: allocation.portOffset,
        portBase: inspection?.config.portBase,
        worktreeId: allocation.worktreeId,
      });

      setLifecycle({
        status: "ready",
        meta: {
          worktreePath: res.worktreePath,
          repoRoot: root,
          branch: res.branch ?? targetBranch,
          portOffset: res.portOffset ?? allocation.portOffset,
          worktreeId: res.worktreeId ?? allocation.worktreeId,
          ...(res.previewUrl ? { previewUrl: res.previewUrl } : {}),
        },
      });

      props.onCreated({
        name: taskName.trim() || targetBranch,
        repoRoot: root,
        worktreePath: res.worktreePath,
        branch: res.branch ?? targetBranch,
        portOffset: res.portOffset ?? allocation.portOffset,
        worktreeId: res.worktreeId ?? allocation.worktreeId,
        env,
        ...(res.previewUrl ? { previewUrl: res.previewUrl } : {}),
        setupCommands: res.setupCommands ?? [],
        ...(res.devCommand ? { devCommand: res.devCommand } : {}),
        tiles: selectedTiles.length > 0 ? selectedTiles : ["terminal"],
      });
    } catch (err) {
      setLifecycle({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
        recoverable: true,
      });
    }
  };

  const busy = lifecycle.status === "provisioning";
  const canSubmit = !busy && Boolean(props.scm) && repoRoot.trim().length > 0 &&
    effectiveBranch.length > 0 && selectedTiles.length > 0;

  return (
    <Modal
      label="New Worktree-Backed Task Space"
      testid="task-space-dialog"
      class="agent-env-modal task-space-modal"
      onClose={props.onClose}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>New Task Space (Git Worktree)</h3>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
            disabled={busy}
          >
            Close
          </button>
        </div>

        <div class="agent-env-form is-col">
          <label class="task-space-field">
            <span class="task-space-label">Repository</span>
            <div class="agent-env-form">
              <input
                type="text"
                data-testid="task-space-repo-input"
                placeholder="/path/to/git/repository"
                value={repoRoot}
                onInput={(e) =>
                  setRepoRoot((e.currentTarget as HTMLInputElement).value)}
              />
              {props.pickFolder && (
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  onClick={() => void browseRepo()}
                  disabled={busy}
                >
                  Browse…
                </button>
              )}
            </div>
          </label>

          <div class="agent-env-form">
            <label class="task-space-field">
              <span class="task-space-label">Task Name</span>
              <input
                type="text"
                data-testid="task-space-name-input"
                placeholder="Auth token refresh"
                value={taskName}
                onInput={(e) => {
                  const next = (e.currentTarget as HTMLInputElement).value;
                  setTaskName(next);
                  if (!branchTouched) {
                    const slug = branchSlug(next.trim());
                    setBranch(next.trim() ? `task/${slug}` : "");
                  }
                }}
              />
            </label>
            <label class="task-space-field">
              <span class="task-space-label">Git Branch</span>
              <input
                type="text"
                data-testid="task-space-branch-input"
                placeholder="task/auth-token-refresh"
                value={branch}
                onInput={(e) => {
                  setBranchTouched(true);
                  setBranch((e.currentTarget as HTMLInputElement).value);
                }}
              />
            </label>
          </div>

          <label class="task-space-check">
            <input
              type="checkbox"
              checked={createBranch}
              onChange={(e) =>
                setCreateBranch((e.currentTarget as HTMLInputElement).checked)}
            />
            <span>
              Create new branch from HEAD (uncheck to checkout existing branch)
            </span>
          </label>

          {plannedWorktreePath && (
            <div class="task-space-meta-strip">
              <span>
                Worktree: <code>{plannedWorktreePath}</code>
              </span>
              <span>
                Port slot: <code>PORT={allocation.port}</code>{" "}
                (<code>QUTTY_PORT_OFFSET={allocation.portOffset}</code>,{" "}
                <code>{allocation.worktreeId}</code>)
              </span>
            </div>
          )}
        </div>

        <div class="task-space-card" data-testid="task-space-yaml-summary">
          <div class="task-space-card-head">
            <strong>
              {inspecting
                ? "Inspecting qutty.yaml…"
                : inspection?.exists
                ? "Detected qutty.yaml"
                : "No qutty.yaml (using defaults)"}
            </strong>
            {previewUrl && <code class="task-space-badge">{previewUrl}</code>}
          </div>

          {inspection && inspection.errors.length > 0 && (
            <div class="task-space-warn" role="alert">
              {inspection.errors.map((err, i) => <div key={i}>{err}</div>)}
            </div>
          )}

          {inspection?.exists && (
            <div class="task-space-summary-grid">
              {inspection.config.sharedSymlinks.length > 0 && (
                <div>
                  <span class="agent-dim">Symlinks:</span>{" "}
                  <code>{inspection.config.sharedSymlinks.join(", ")}</code>
                </div>
              )}
              {inspection.config.sharedCopies.length > 0 && (
                <div>
                  <span class="agent-dim">Copies:</span>{" "}
                  <code>{inspection.config.sharedCopies.join(", ")}</code>
                </div>
              )}
              {inspection.config.sharedComposeServices.length > 0 && (
                <div>
                  <span class="agent-dim">Shared compose services:</span>{" "}
                  <code>
                    {inspection.config.sharedComposeServices.join(", ")}
                  </code>
                </div>
              )}
            </div>
          )}

          {inspection?.hasCommands && (
            <div class="task-space-trust" data-testid="task-space-trust-box">
              <div class="task-space-trust-head">
                <strong>Repository Commands</strong>
                <code class="agent-dim">
                  sha256:{inspection.trustHash.slice(0, 12)}
                </code>
              </div>
              <div class="task-space-cmd-list">
                {inspection.config.setup.map((cmd, idx) => (
                  <div key={idx}>
                    <span class="agent-dim">setup:</span> <code>{cmd}</code>
                  </div>
                ))}
                {inspection.config.devCommand && (
                  <div>
                    <span class="agent-dim">dev:</span>{" "}
                    <code>{inspection.config.devCommand}</code>
                  </div>
                )}
              </div>
              <label class="task-space-check is-trust">
                <input
                  type="checkbox"
                  data-testid="task-space-trust-checkbox"
                  checked={approveCommands}
                  onChange={(e) =>
                    setApproveCommands(
                      (e.currentTarget as HTMLInputElement).checked,
                    )}
                />
                <span>
                  I trust and approve running these <code>qutty.yaml</code>{" "}
                  commands in the new worktree terminal
                  {inspection.needsApproval
                    ? " (approval required — unverified or changed)"
                    : " (previously trusted for this hash)"}
                </span>
              </label>
            </div>
          )}
        </div>

        <div class="task-space-card">
          <div class="task-space-card-head">
            <strong>Linked Tile Bundle</strong>
          </div>
          <div class="task-space-tiles-grid">
            {ALL_TILE_OPTIONS.map((opt) => {
              const checked = selectedTiles.includes(opt.kind);
              const disabled = opt.kind === "web" && !previewUrl;
              return (
                <label
                  key={opt.kind}
                  class={`task-space-tile-opt${disabled ? " is-disabled" : ""}`}
                >
                  <input
                    type="checkbox"
                    data-testid={`task-space-tile-${opt.kind}`}
                    checked={checked && !disabled}
                    disabled={disabled || busy}
                    onChange={() => toggleTile(opt.kind)}
                  />
                  <span>
                    <strong>{opt.label}</strong>
                    <span class="agent-dim">
                      {opt.kind === "web" && previewUrl
                        ? previewUrl
                        : opt.detail}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        {lifecycle.status === "error" && (
          <div class="task-space-warn" role="alert">
            {lifecycle.message}
          </div>
        )}

        <div class="agent-env-form">
          <span class="agent-changes-spacer" />
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="task-space-create-btn"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {busy ? "Provisioning…" : "Create Task Space"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function TaskSpaceTeardownDialog(props: {
  space: WorkspaceSpace;
  scm?: ScmClient;
  onRemoved(spaceId: string): void;
  onClose(): void;
}) {
  const [dirtyFiles, setDirtyFiles] = useState<string[] | null>(null);
  const [checking, setChecking] = useState(true);
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [lifecycle, setLifecycle] = useState<TaskSpaceLifecycle>({
    status: "idle",
  });

  useEffect(() => {
    const scm = props.scm;
    const wt = props.space.worktreePath;
    if (!scm || !wt) {
      setChecking(false);
      return;
    }
    let gone = false;
    void scm.status(wt).then((st) => {
      if (gone) return;
      setDirtyFiles(st.changes.map((c) => `${c.letter} ${c.path}`));
    }).catch(() => {
      if (!gone) setDirtyFiles(null);
    }).finally(() => {
      if (!gone) setChecking(false);
    });
    return () => {
      gone = true;
    };
  }, [props.scm, props.space.worktreePath]);

  const isDirty = (dirtyFiles?.length ?? 0) > 0;
  const busy = lifecycle.status === "tearing-down";

  const removeWorktree = async (force: boolean) => {
    const scm = props.scm;
    const repoRoot = props.space.repoRoot;
    const worktreePath = props.space.worktreePath;
    if (!scm || !repoRoot || !worktreePath) {
      props.onRemoved(props.space.id);
      return;
    }
    setLifecycle({ status: "tearing-down", worktreePath, force });
    try {
      const res = await scm.taskSpaceTeardown({
        repoRoot,
        worktreePath,
        ...(props.space.branch ? { branch: props.space.branch } : {}),
        ...(force ? { force: true } : {}),
        ...(deleteBranch ? { deleteBranch: true } : {}),
      });
      if (!res.ok) {
        if (res.dirty && res.dirtyFiles) {
          setDirtyFiles(res.dirtyFiles);
        }
        setLifecycle({
          status: "error",
          message: res.error ?? "Could not remove worktree.",
          recoverable: true,
        });
        return;
      }
      props.onRemoved(props.space.id);
    } catch (err) {
      setLifecycle({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
        recoverable: true,
      });
    }
  };

  return (
    <Modal
      label={`Close Task Space ${props.space.name}`}
      testid="task-space-teardown-dialog"
      class="agent-env-modal task-space-modal"
      onClose={props.onClose}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>Close Task Space &ldquo;{props.space.name}&rdquo;</h3>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
            disabled={busy}
          >
            Cancel
          </button>
        </div>

        <div class="task-space-meta-strip">
          <span>
            Branch: <code>{props.space.branch}</code>
          </span>
          <span>
            Worktree: <code>{props.space.worktreePath}</code>
          </span>
        </div>

        {checking
          ? <div class="agent-dim">Checking worktree git status…</div>
          : isDirty
          ? (
            <div class="task-space-warn" role="alert">
              <strong>
                Warning: {dirtyFiles!.length} uncommitted{" "}
                {dirtyFiles!.length === 1 ? "change" : "changes"}{" "}
                in this worktree!
              </strong>
              <div class="task-space-dirty-list">
                {dirtyFiles!.slice(0, 8).map((line, i) => (
                  <code key={i}>{line}</code>
                ))}
                {dirtyFiles!.length > 8 && (
                  <span class="agent-dim">
                    …and {dirtyFiles!.length - 8} more
                  </span>
                )}
              </div>
              <div>
                Commit or stash changes first, remove only the Space, or force
                remove the dirty worktree.
              </div>
            </div>
          )
          : (
            <div class="agent-dim">
              Worktree is clean and safe to remove. Removing the Space releases
              port offset <code>{props.space.portOffset ?? 0}</code> for reuse.
            </div>
          )}

        {props.space.branch && (
          <label class="task-space-check">
            <input
              type="checkbox"
              data-testid="task-space-delete-branch"
              checked={deleteBranch}
              disabled={busy}
              onChange={(e) =>
                setDeleteBranch((e.currentTarget as HTMLInputElement).checked)}
            />
            <span>
              Also delete local branch <code>{props.space.branch}</code>
            </span>
          </label>
        )}

        {lifecycle.status === "error" && (
          <div class="task-space-warn" role="alert">
            {lifecycle.message}
          </div>
        )}

        <div class="agent-env-form">
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="task-space-remove-space-only"
            disabled={busy}
            onClick={() => props.onRemoved(props.space.id)}
          >
            Remove Space Only (Keep Worktree)
          </button>
          <span class="agent-changes-spacer" />
          {!isDirty
            ? (
              <button
                type="button"
                class="btn-primary agent-btn"
                data-testid="task-space-teardown-confirm"
                disabled={busy}
                onClick={() => void removeWorktree(false)}
              >
                {busy ? "Removing…" : "Remove Space & Worktree"}
              </button>
            )
            : (
              <button
                type="button"
                class="btn-primary agent-btn is-danger"
                data-testid="task-space-teardown-force"
                disabled={busy}
                onClick={() => void removeWorktree(true)}
              >
                {busy ? "Removing…" : "Force Remove Dirty Worktree"}
              </button>
            )}
        </div>
      </div>
    </Modal>
  );
}
