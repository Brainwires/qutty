/**
 * `.worktreeinclude` matcher and `.qutty.json` project workspace configuration parser
 * (project scripts, worktree setup hooks, and multi-repo declarations).
 *
 * Pure and client-safe.
 *
 * @module
 */

export interface WorktreeIncludeRule {
  raw: string;
  pattern: string;
  negate: boolean;
  dirOnly: boolean;
}

export interface ProjectScript {
  name: string;
  command: string;
}

export interface QuttyProjectConfig {
  scripts: ProjectScript[];
  worktreeSetup: string[];
  repos: string[];
}

/** Normalize a relative path to forward slashes and verify it cannot escape the repo root. */
export function sanitizeRelativeRepoPath(path: string): string | null {
  const norm = path.replace(/\\/g, "/").replace(/^\.\//, "").replace(
    /\/+/g,
    "/",
  ).replace(/\/$/, "");
  if (!norm || norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return null;
  const parts = norm.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  if (parts[0] === ".git") return null;
  return norm;
}

/** Parse a `.worktreeinclude` file into ordered gitignore-style include rules. */
export function parseWorktreeInclude(text: string): WorktreeIncludeRule[] {
  const rules: WorktreeIncludeRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    let negate = false;
    let body = trimmed;
    if (body.startsWith("!")) {
      negate = true;
      body = body.slice(1).trim();
    }
    if (!body) continue;
    const dirOnly = body.endsWith("/");
    body = body.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!body) continue;
    // Reject any path traversal attempt or .git internals.
    const segs = body.split("/");
    if (segs.some((s) => s === ".." || s === ".git")) continue;
    rules.push({ raw: trimmed, pattern: body, negate, dirOnly });
  }
  return rules;
}

function globToRegExp(glob: string): RegExp {
  let out = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out);
}

function ruleMatchesPath(
  relPath: string,
  rule: WorktreeIncludeRule,
): boolean {
  const hasSlash = rule.pattern.includes("/");
  const baseName = relPath.slice(relPath.lastIndexOf("/") + 1);

  if (rule.dirOnly) {
    const dirRe = globToRegExp(`${rule.pattern}/**`);
    if (hasSlash) return dirRe.test(relPath);
    const segs = relPath.split("/");
    const segRe = globToRegExp(rule.pattern);
    // Any ancestor directory segment matches.
    return segs.slice(0, -1).some((s) => segRe.test(s));
  }

  if (hasSlash) {
    const exact = globToRegExp(rule.pattern);
    const under = globToRegExp(`${rule.pattern}/**`);
    return exact.test(relPath) || under.test(relPath);
  }

  const single = globToRegExp(rule.pattern);
  if (single.test(baseName) || single.test(relPath)) return true;
  // Also allow directory name matching all files under it (e.g. `.env.local` or `secrets`).
  const segs = relPath.split("/");
  return segs.slice(0, -1).some((s) => single.test(s));
}

/**
 * Evaluate whether a repo-relative file path should be copied into a newly created worktree
 * according to ordered `.worktreeinclude` rules (last matching rule wins, `!` negates).
 */
export function matchWorktreeInclude(
  relPath: string,
  rules: readonly WorktreeIncludeRule[],
): boolean {
  const safe = sanitizeRelativeRepoPath(relPath);
  if (!safe || rules.length === 0) return false;
  let included = false;
  for (const rule of rules) {
    if (ruleMatchesPath(safe, rule)) {
      included = !rule.negate;
    }
  }
  return included;
}

/** Parse optional `scripts`, `worktreeSetup`, and `repos` sections from `.qutty.json`. */
export function parseQuttyProjectConfig(
  rawJson: string | undefined,
): QuttyProjectConfig {
  const empty: QuttyProjectConfig = {
    scripts: [],
    worktreeSetup: [],
    repos: [],
  };
  if (!rawJson) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return empty;
  }
  const obj = parsed as Record<string, unknown>;

  const scripts: ProjectScript[] = [];
  if (
    obj.scripts && typeof obj.scripts === "object" &&
    !Array.isArray(obj.scripts)
  ) {
    for (
      const [name, cmd] of Object.entries(
        obj.scripts as Record<string, unknown>,
      )
    ) {
      if (typeof cmd === "string" && name.trim() && cmd.trim()) {
        scripts.push({ name: name.trim().slice(0, 64), command: cmd.trim() });
      }
      if (scripts.length >= 32) break;
    }
  }

  const worktreeSetup: string[] = [];
  if (Array.isArray(obj.worktreeSetup)) {
    for (const item of obj.worktreeSetup) {
      if (typeof item === "string" && item.trim()) {
        worktreeSetup.push(item.trim().slice(0, 512));
      }
      if (worktreeSetup.length >= 16) break;
    }
  } else if (
    typeof obj.worktreeSetup === "string" && obj.worktreeSetup.trim()
  ) {
    worktreeSetup.push(obj.worktreeSetup.trim().slice(0, 512));
  }

  const repos: string[] = [];
  if (Array.isArray(obj.repos)) {
    for (const item of obj.repos) {
      if (typeof item === "string" && item.trim()) {
        repos.push(item.trim().slice(0, 1024));
      }
      if (repos.length >= 16) break;
    }
  }

  return { scripts, worktreeSetup, repos };
}
