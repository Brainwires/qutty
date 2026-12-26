// Worktree-Backed Task Space backend operations (Issue #264):
//
// - `inspectRepoTaskConfig`: safely reads and parses `<repoRoot>/qutty.yaml`, verifies it does not
//   escape the repo via symlink, computes its SHA-256 trust hash over `setup` + `devCommand`, and
//   reports whether commands require explicit user approval.
// - `provisionTaskSpace`: creates a linked git worktree + branch via `ScmService.worktreeAdd`
//   (which also copies `.worktreeinclude`), safely symlinks `sharedSymlinks` from the main repo
//   (verifying canonical `realPath` stays inside the repo root, skipping missing/existing entries),
//   copies `sharedCopies`, and returns env (`QUTTY_PORT_OFFSET`, `QUTTY_WORKTREE_ID`, `PORT`),
//   interpolated `previewUrl`, and approved commands.
// - `teardownTaskSpace`: checks `git status --porcelain` first, refuses to delete dirty worktrees
//   unless `force: true` is explicitly passed, removes the worktree, and optionally deletes the
//   branch.

import { isAbsolutePath, joinLike, parentDir } from "../lib/os-path.ts";
import { checkoutPath } from "../lib/scm/worktrees.ts";
import {
  buildTaskSpaceEnv,
  computeRepoConfigTrustHash,
  DEFAULT_QUTTY_REPO_CONFIG,
  hasExecutableRepoCommands,
  interpolatePreviewUrl,
  isPathWithinRoot,
  isRepoConfigTrusted,
  parseQuttyYaml,
  type ProvisionTaskSpaceRequest,
  type ProvisionTaskSpaceResult,
  type TaskSpaceRepoInspection,
  type TeardownTaskSpaceRequest,
  type TeardownTaskSpaceResult,
  validateRelativeRepoPath,
} from "../lib/workspace/task-space.ts";
import { ensureDir, symlinkPath, unlinkPath, writeFileAtomic } from "./libc.ts";
import type { ScmService } from "./scm.ts";

const MAX_COPY_FILES = 200;
const MAX_COPY_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_COPY_SINGLE_BYTES = 10 * 1024 * 1024;

async function entryExists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Safely inspect `<repoRoot>/qutty.yaml`, verifying it stays within the repository root and
 * computing its SHA-256 trust hash over executable commands (`setup` + `devCommand`).
 */
export async function inspectRepoTaskConfig(
  repoRoot: string,
  trustedHashes?: Readonly<Record<string, string>>,
): Promise<TaskSpaceRepoInspection> {
  const defaultConfig = {
    ...DEFAULT_QUTTY_REPO_CONFIG,
    sharedSymlinks: [],
    sharedCopies: [],
    setup: [],
    sharedComposeServices: [],
    defaultTiles: [...DEFAULT_QUTTY_REPO_CONFIG.defaultTiles],
  };
  const defaultHash = await computeRepoConfigTrustHash(defaultConfig);

  if (!isAbsolutePath(repoRoot)) {
    return {
      exists: false,
      repoRoot,
      config: defaultConfig,
      errors: ["Repository root must be an absolute path."],
      warnings: [],
      trustHash: defaultHash,
      hasCommands: false,
      needsApproval: false,
    };
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = await Deno.realPath(repoRoot);
  } catch {
    return {
      exists: false,
      repoRoot,
      config: defaultConfig,
      errors: ["Repository folder does not exist."],
      warnings: [],
      trustHash: defaultHash,
      hasCommands: false,
      needsApproval: false,
    };
  }

  const yamlPath = joinLike(repoRoot, "qutty.yaml");
  if (!(await entryExists(yamlPath))) {
    return {
      exists: false,
      repoRoot,
      config: defaultConfig,
      errors: [],
      warnings: [],
      trustHash: defaultHash,
      hasCommands: false,
      needsApproval: false,
    };
  }

  let canonicalYaml: string;
  try {
    canonicalYaml = await Deno.realPath(yamlPath);
  } catch {
    return {
      exists: true,
      repoRoot,
      config: defaultConfig,
      errors: ["Could not resolve qutty.yaml."],
      warnings: [],
      trustHash: defaultHash,
      hasCommands: false,
      needsApproval: false,
    };
  }

  if (!isPathWithinRoot(canonicalRoot, canonicalYaml)) {
    return {
      exists: true,
      repoRoot,
      config: defaultConfig,
      errors: ["qutty.yaml symlink resolves outside the repository root."],
      warnings: [],
      trustHash: defaultHash,
      hasCommands: false,
      needsApproval: false,
    };
  }

  let raw: string;
  try {
    raw = await Deno.readTextFile(canonicalYaml);
  } catch (err) {
    return {
      exists: true,
      repoRoot,
      config: defaultConfig,
      errors: [
        `Could not read qutty.yaml: ${
          err instanceof Error ? err.message : String(err)
        }`,
      ],
      warnings: [],
      trustHash: defaultHash,
      hasCommands: false,
      needsApproval: false,
    };
  }

  const parsed = parseQuttyYaml(raw);
  const trustHash = await computeRepoConfigTrustHash(parsed.config);
  const hasCommands = hasExecutableRepoCommands(parsed.config);
  const needsApproval = hasCommands &&
    !isRepoConfigTrusted(trustedHashes ?? {}, repoRoot, trustHash);

  return {
    exists: true,
    repoRoot,
    config: parsed.config,
    errors: parsed.errors,
    warnings: parsed.warnings,
    trustHash,
    hasCommands,
    needsApproval,
  };
}

interface CopyBudget {
  files: number;
  bytes: number;
}

async function copyEntrySafe(
  canonicalRepoRoot: string,
  srcPath: string,
  dstPath: string,
  budget: CopyBudget,
  warnings: string[],
): Promise<boolean> {
  let realSrc: string;
  try {
    realSrc = await Deno.realPath(srcPath);
  } catch {
    return false;
  }
  if (!isPathWithinRoot(canonicalRepoRoot, realSrc)) {
    warnings.push(
      `Skipped copy '${srcPath}': resolves outside repository root`,
    );
    return false;
  }
  let st: Deno.FileInfo;
  try {
    st = await Deno.stat(realSrc);
  } catch {
    return false;
  }

  if (st.isFile) {
    if (
      budget.files >= MAX_COPY_FILES ||
      st.size > MAX_COPY_SINGLE_BYTES ||
      budget.bytes + st.size > MAX_COPY_TOTAL_BYTES
    ) {
      warnings.push(`Skipped copy '${srcPath}': exceeds copy size/count limit`);
      return false;
    }
    const dir = parentDir(dstPath);
    if (dir) ensureDir(dir, 0o755);
    const bytes = await Deno.readFile(realSrc);
    writeFileAtomic(dstPath, bytes, st.mode ? (st.mode & 0o777) : 0o644);
    budget.files++;
    budget.bytes += bytes.length;
    return true;
  }

  if (st.isDirectory) {
    ensureDir(dstPath, 0o755);
    let copiedAny = false;
    for await (const entry of Deno.readDir(realSrc)) {
      if (entry.name === ".git") continue;
      if (budget.files >= MAX_COPY_FILES) break;
      const childSrc = joinLike(realSrc, entry.name);
      const childDst = joinLike(dstPath, entry.name);
      if (await entryExists(childDst)) continue;
      const ok = await copyEntrySafe(
        canonicalRepoRoot,
        childSrc,
        childDst,
        budget,
        warnings,
      );
      if (ok) copiedAny = true;
    }
    return copiedAny;
  }

  return false;
}

/**
 * Provision a new Worktree-Backed Task Space:
 * 1. Inspects `<repoRoot>/qutty.yaml` (enforcing TOCTOU trust hash check if commands approved).
 * 2. Creates the linked git worktree & branch via `scm.worktreeAdd` (plus `.worktreeinclude`).
 * 3. Symlinks `sharedSymlinks` from main repo into worktree after verifying canonical `realPath`
 *    stays within `repoRoot` (skipping missing targets or entries already present in worktree).
 * 4. Copies `sharedCopies` from main repo into worktree safely.
 * 5. Returns worktree path, env (`QUTTY_PORT_OFFSET`, `QUTTY_WORKTREE_ID`, `PORT`), interpolated
 *    `previewUrl`, and approved `setupCommands` / `devCommand`.
 */
export async function provisionTaskSpace(
  scm: ScmService,
  req: ProvisionTaskSpaceRequest,
): Promise<ProvisionTaskSpaceResult> {
  if (!isAbsolutePath(req.repoRoot)) {
    return { ok: false, error: "Repository root must be an absolute path." };
  }
  const branch = req.branch.trim();
  if (!branch || branch.startsWith("-") || /[\0\r\n]/.test(branch)) {
    return { ok: false, error: "Invalid branch name." };
  }
  if (
    !Number.isInteger(req.portOffset) || req.portOffset < 0 ||
    req.portOffset > 65535
  ) {
    return { ok: false, error: "Invalid portOffset." };
  }
  const worktreeId = req.worktreeId.trim();
  if (!worktreeId || !/^[A-Za-z0-9._-]{1,64}$/.test(worktreeId)) {
    return { ok: false, error: "Invalid worktreeId." };
  }

  const inspection = await inspectRepoTaskConfig(req.repoRoot);
  if (
    req.approveCommands && req.expectedTrustHash &&
    inspection.trustHash !== req.expectedTrustHash
  ) {
    return {
      ok: false,
      error:
        "qutty.yaml changed since approval — review the updated commands before proceeding.",
    };
  }

  const targetWorktreePath = req.worktreePath?.trim() ||
    checkoutPath(req.repoRoot, branch, req.worktreeFolder ?? "");
  if (!isAbsolutePath(targetWorktreePath)) {
    return { ok: false, error: "Worktree path must be an absolute path." };
  }

  const added = await scm.worktreeAdd({
    root: req.repoRoot,
    path: targetWorktreePath,
    branch,
    create: req.createBranch ?? true,
  });
  if (!added.ok) {
    return { ok: false, error: added.error ?? "Could not create worktree." };
  }

  const warnings: string[] = [...inspection.warnings];
  const symlinkedPaths: string[] = [];
  const copiedPaths: string[] = [...(added.copiedFiles ?? [])];

  let canonicalRepoRoot: string;
  let canonicalWorktree: string;
  try {
    canonicalRepoRoot = await Deno.realPath(req.repoRoot);
    canonicalWorktree = await Deno.realPath(targetWorktreePath);
  } catch (err) {
    return {
      ok: false,
      error: `Could not resolve worktree path: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }

  // 1. Safe shared symlinks from main repo into worktree
  for (const rel of inspection.config.sharedSymlinks) {
    const valid = validateRelativeRepoPath(rel);
    if (!valid.ok) {
      warnings.push(`Skipped sharedSymlinks '${rel}': ${valid.reason}`);
      continue;
    }
    const src = joinLike(req.repoRoot, valid.path);
    if (!(await entryExists(src))) {
      continue;
    }
    let realSrc: string;
    let srcStat: Deno.FileInfo;
    try {
      realSrc = await Deno.realPath(src);
      srcStat = await Deno.stat(realSrc);
    } catch {
      continue;
    }
    if (!isPathWithinRoot(canonicalRepoRoot, realSrc)) {
      warnings.push(
        `Blocked sharedSymlinks '${rel}': canonical target escapes repository root`,
      );
      continue;
    }

    const dst = joinLike(targetWorktreePath, valid.path);
    if (await entryExists(dst)) {
      continue;
    }
    const dstParent = parentDir(dst);
    if (dstParent) {
      ensureDir(dstParent, 0o755);
      try {
        const realParent = await Deno.realPath(dstParent);
        if (
          realParent !== canonicalWorktree &&
          !isPathWithinRoot(canonicalWorktree, realParent)
        ) {
          warnings.push(
            `Blocked sharedSymlinks '${rel}': destination parent escapes worktree`,
          );
          continue;
        }
      } catch {
        continue;
      }
    }
    try {
      symlinkPath(realSrc, dst, srcStat.isDirectory);
      symlinkedPaths.push(valid.path);
    } catch (err) {
      warnings.push(
        `Could not symlink '${rel}': ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // 2. Safe shared copies from main repo into worktree
  const budget: CopyBudget = { files: 0, bytes: 0 };
  for (const rel of inspection.config.sharedCopies) {
    const valid = validateRelativeRepoPath(rel);
    if (!valid.ok) {
      warnings.push(`Skipped sharedCopies '${rel}': ${valid.reason}`);
      continue;
    }
    const src = joinLike(req.repoRoot, valid.path);
    if (!(await entryExists(src))) continue;
    const dst = joinLike(targetWorktreePath, valid.path);
    if (await entryExists(dst)) continue;
    try {
      const copied = await copyEntrySafe(
        canonicalRepoRoot,
        src,
        dst,
        budget,
        warnings,
      );
      if (copied && !copiedPaths.includes(valid.path)) {
        copiedPaths.push(valid.path);
      }
    } catch (err) {
      warnings.push(
        `Could not copy '${rel}': ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  const env = buildTaskSpaceEnv({
    portOffset: req.portOffset,
    portBase: inspection.config.portBase,
    worktreeId,
  });
  const port = inspection.config.portBase + req.portOffset;
  const previewUrl = inspection.config.previewUrl
    ? interpolatePreviewUrl(inspection.config.previewUrl, {
      port,
      portOffset: req.portOffset,
      worktreeId,
    })
    : undefined;

  const commandsApproved = Boolean(req.approveCommands) &&
    (!req.expectedTrustHash || req.expectedTrustHash === inspection.trustHash);

  return {
    ok: true,
    repoRoot: req.repoRoot,
    worktreePath: targetWorktreePath,
    branch,
    worktreeId,
    portOffset: req.portOffset,
    env,
    ...(previewUrl ? { previewUrl } : {}),
    setupCommands: commandsApproved ? [...inspection.config.setup] : [],
    ...(commandsApproved && inspection.config.devCommand
      ? { devCommand: inspection.config.devCommand }
      : {}),
    commandsApproved,
    trustHash: inspection.trustHash,
    symlinkedPaths,
    copiedPaths,
    sharedComposeServices: [...inspection.config.sharedComposeServices],
    defaultTiles: [...inspection.config.defaultTiles],
    warnings,
  };
}

/**
 * Safely tear down a Worktree-Backed Task Space:
 * - Checks `git status --porcelain` first and refuses to delete a dirty worktree unless
 *   `force: true` is explicitly passed.
 * - Removes the worktree via `scm.worktreeRemove`.
 * - Optionally deletes the local branch when `deleteBranch: true`.
 */
export async function teardownTaskSpace(
  scm: ScmService,
  req: TeardownTaskSpaceRequest,
): Promise<TeardownTaskSpaceResult> {
  if (!isAbsolutePath(req.repoRoot) || !isAbsolutePath(req.worktreePath)) {
    return {
      ok: false,
      error: "Repository and worktree paths must be absolute.",
    };
  }

  if (!req.force) {
    const st = await scm.git(req.worktreePath, ["status", "--porcelain"]);
    if (st.code === 0 && st.stdout.trim() !== "") {
      const rawLines = st.stdout
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter(Boolean);

      // Untracked symlinks that Qutty itself created from `qutty.yaml`'s `sharedSymlinks`
      // (pointing back into `repoRoot`) often appear in `git status` when `.gitignore` uses a
      // trailing slash (e.g. `node_modules/`). Recognize and safely unlink ONLY those managed
      // symlinks when no other uncommitted changes exist.
      const inspection = await inspectRepoTaskConfig(req.repoRoot);
      const managedSet = new Set(inspection.config.sharedSymlinks);
      let canonicalRepoRoot: string | null = null;
      try {
        canonicalRepoRoot = await Deno.realPath(req.repoRoot);
      } catch {
        canonicalRepoRoot = null;
      }

      const dirtyFiles: string[] = [];
      const managedSymlinksToUnlink: string[] = [];
      for (const line of rawLines) {
        if (
          line.startsWith("?? ") && canonicalRepoRoot && managedSet.size > 0
        ) {
          const rel = line.slice(3).replace(/^"|"$/g, "").replace(/\/+$/, "");
          const valid = validateRelativeRepoPath(rel);
          if (valid.ok && managedSet.has(valid.path)) {
            const full = joinLike(req.worktreePath, valid.path);
            try {
              const lst = await Deno.lstat(full);
              if (lst.isSymlink) {
                const target = await Deno.realPath(full);
                if (isPathWithinRoot(canonicalRepoRoot, target)) {
                  managedSymlinksToUnlink.push(full);
                  continue;
                }
              }
            } catch {
              // Treat as dirty if stat/realPath fails.
            }
          }
        }
        dirtyFiles.push(line);
      }

      if (dirtyFiles.length > 0) {
        return {
          ok: false,
          dirty: true,
          dirtyFiles: dirtyFiles.slice(0, 50),
          error:
            "Worktree has uncommitted changes. Commit, stash, or pass force to remove.",
        };
      }

      for (const link of managedSymlinksToUnlink) {
        try {
          unlinkPath(link);
        } catch { /* git worktree remove will report if still blocked */ }
      }
    }
  }

  const removed = await scm.worktreeRemove({
    root: req.repoRoot,
    path: req.worktreePath,
    ...(req.force ? { force: true } : {}),
  });
  if (!removed.ok) {
    return {
      ok: false,
      ...(removed.dirty ? { dirty: true } : {}),
      error: removed.error ?? "Could not remove worktree.",
    };
  }

  let branchDeleted = false;
  let branchWarning: string | undefined;
  if (req.deleteBranch && req.branch?.trim()) {
    const b = req.branch.trim();
    if (!b.startsWith("-") && !/[\0\r\n]/.test(b)) {
      const br = await scm.git(req.repoRoot, [
        "branch",
        req.force ? "-D" : "-d",
        b,
      ]);
      if (br.code === 0) {
        branchDeleted = true;
      } else {
        branchWarning = br.stderr.trim() ||
          `Could not delete branch '${b}' (it may have unmerged commits).`;
      }
    }
  }

  return {
    ok: true,
    worktreeRemoved: true,
    branchDeleted,
    ...(branchWarning ? { branchWarning } : {}),
  };
}
