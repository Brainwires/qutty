/**
 * Which git checkout a folder is in, read from the files alone (no git run): the nearest `.git`
 * above it, a folder for a repository's main worktree or a `gitdir:` file for a linked worktree
 * (`git worktree add`), and the branch its `HEAD` names. The agent hub (desktop/hub.ts) tags each
 * tile with it, so `list_peers` tells agents and the companion who works in which worktree.
 * Pure: the file reads come in.
 *
 * @module
 */

import { isAbsolutePath, isWindowsAbsolute, toSlashes } from "../os-path.ts";

/** The checkout a tile's folder is in. */
export interface TileWorktree {
  /** The checkout's top folder. */
  path: string;
  /** The branch checked out (absent when HEAD is detached). */
  branch?: string;
  /** A linked worktree (`git worktree add`), not the repository's main checkout. */
  linked: boolean;
}

/** The file reads it needs: a file's text (`null`: not a readable file), and whether a path is a folder. */
export interface WorktreeFs {
  readText(path: string): string | null;
  isDir(path: string): boolean;
}

/**
 * A path's root and the rest, both with `/` separators: `""` for a POSIX path (its root is `/`),
 * `C:` for a drive path (`C:\src` → `C:` + `/src`), `//server/share` for a UNC path
 * (`\\server\share\x`). `undefined` when the path is not absolute.
 */
function splitRoot(path: string): { root: string; rest: string } | undefined {
  if (path.startsWith("/")) return { root: "", rest: path };
  if (!isWindowsAbsolute(path)) return undefined;
  const slashed = toSlashes(path);
  const unc = /^(\/\/[^/]+\/[^/]+)(.*)$/.exec(slashed);
  if (unc) return { root: unc[1], rest: unc[2] || "/" };
  return { root: slashed.slice(0, 2), rest: slashed.slice(2) };
}

/**
 * The checkout `cwd` (absolute) is in, or `undefined` when it is in none. A Windows folder
 * (`C:\src\app`, `C:/src/app`, `\\server\share\app`) is walked with `/` (the file APIs take
 * both) and its checkout's path given back with the separator `cwd` used; git writes `gitdir:`
 * with forward slashes (`C:/src/repo/.git/worktrees/x`).
 */
export function worktreeOf(
  cwd: string,
  fs: WorktreeFs,
): TileWorktree | undefined {
  const split = splitRoot(cwd);
  if (!split) return undefined;
  const { root } = split;
  const native = (p: string) =>
    root !== "" && cwd.includes("\\") ? p.replaceAll("/", "\\") : p;
  // `dir` is the folder below `root`, `/`-separated, `/` itself at the top.
  let dir = split.rest.replace(/\/+$/, "") || "/";
  for (let depth = 0; depth < 64; depth++) {
    const here = `${root}${dir}`;
    const dotGit = `${root}${dir === "/" ? "" : dir}/.git`;
    let gitDir: string | null = null;
    let linked = false;
    if (fs.isDir(dotGit)) gitDir = dotGit;
    else {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readText(dotGit) ?? "");
      if (m) {
        const target = toSlashes(m[1]);
        gitDir = isAbsolutePath(target)
          ? target
          : `${root}${dir === "/" ? "" : dir}/${target}`;
        linked = /\/worktrees\/[^/]+\/?$/.test(gitDir);
      }
    }
    if (gitDir !== null) {
      const head = fs.readText(`${gitDir}/HEAD`) ?? "";
      const ref = /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(head);
      return { path: native(here), ...(ref ? { branch: ref[1] } : {}), linked };
    }
    if (dir === "/") return undefined;
    dir = dir.slice(0, dir.lastIndexOf("/")) || "/";
  }
  return undefined;
}

/** {@linkcode WorktreeFs} over Deno's synchronous file reads (the desktop side). */
export const denoWorktreeFs: WorktreeFs = {
  readText(path) {
    try {
      return Deno.readTextFileSync(path);
    } catch {
      return null;
    }
  },
  isDir(path) {
    try {
      return Deno.statSync(path).isDirectory;
    } catch {
      return false;
    }
  },
};
