/**
 * Multi-repo attachment helpers for Coding tiles: allows a single Coding tile
 * to attach secondary repository paths alongside its primary workspace `cwd`
 * and injects concise context into outgoing prompts.
 *
 * Pure and client-safe.
 *
 * @module
 */

export const EXTRA_REPOS_STORAGE_KEY = "qutty.agent.extraRepos.v1";

export type ExtraReposMap = Record<string, string[]>;

/** Short display label for an absolute repo path (the directory basename). */
export function repoDisplayName(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return sep >= 0 ? clean.slice(sep + 1) || clean : clean;
}

/** Normalize and deduplicate extra repo paths, excluding the primary `cwd`. */
export function normalizeExtraRepos(
  primaryCwd: string | undefined,
  repos: readonly string[],
): string[] {
  const primary = primaryCwd?.replace(/[\\/]+$/, "") ?? "";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of repos) {
    const clean = r.trim().replace(/[\\/]+$/, "");
    if (!clean || clean === primary || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

export function parseExtraReposMap(
  raw: string | null | undefined,
): ExtraReposMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: ExtraReposMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue;
      const list = v.filter((x): x is string =>
        typeof x === "string" && x.trim().length > 0
      );
      if (list.length > 0) out[k] = list.slice(0, 12);
    }
    return out;
  } catch {
    return {};
  }
}

export function updateExtraReposMap(
  map: ExtraReposMap,
  key: string,
  primaryCwd: string | undefined,
  repos: readonly string[],
): ExtraReposMap {
  const norm = normalizeExtraRepos(primaryCwd, repos);
  const next = { ...map };
  if (norm.length === 0) delete next[key];
  else next[key] = norm;
  return next;
}

/**
 * Build a concise context attachment note listing secondary repositories attached
 * to this Coding tile (so the agent knows it can inspect/edit across them).
 */
export function buildMultiRepoAttachment(
  primaryCwd: string | undefined,
  extraRepos: readonly string[],
): string | null {
  const norm = normalizeExtraRepos(primaryCwd, extraRepos);
  if (norm.length === 0) return null;
  const lines = [
    "# Attached Workspace Repositories",
    ...(primaryCwd ? [`- Primary: ${primaryCwd}`] : []),
    ...norm.map((r) => `- Linked repo (${repoDisplayName(r)}): ${r}`),
  ];
  return lines.join("\n");
}
