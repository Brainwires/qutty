/**
 * Desktop installer & status detector for Qutty's built-in `SKILL.md` (#223).
 *
 * Atomically writes `SKILL.md` into detected (or selected) coding agent harness skill folders
 * (`~/.claude/skills/qutty/SKILL.md`, `~/.gemini/skills/qutty/SKILL.md`, etc.).
 *
 * @module
 */

import {
  isQuttySkillCurrent,
  QUTTY_SKILL_VERSION,
  type QuttySkillInstallReport,
  type QuttySkillTargetStatus,
  renderQuttySkillMarkdown,
  resolveSkillTargets,
  type SkillHarnessId,
} from "../lib/agent/qutty-skill.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";

const IS_WINDOWS = Deno.build.os === "windows";
const enc = new TextEncoder();

function resolveHomeDir(override?: string): string {
  if (override?.trim()) return override.trim();
  if (IS_WINDOWS) {
    return Deno.env.get("USERPROFILE")?.trim() ||
      Deno.env.get("HOME")?.trim() || ".";
  }
  return Deno.env.get("HOME")?.trim() || "/tmp";
}

async function dirExists(path: string): Promise<boolean> {
  try {
    const st = await Deno.stat(path);
    return st.isDirectory;
  } catch {
    return false;
  }
}

async function readTextIfExists(path: string): Promise<string | undefined> {
  try {
    const st = await Deno.stat(path);
    if (!st.isFile) return undefined;
    return await Deno.readTextFile(path);
  } catch {
    return undefined;
  }
}

function ensureParentsPosix(filePath: string): void {
  const parts = filePath.split("/").filter(Boolean);
  parts.pop(); // drop filename
  let cur = filePath.startsWith("/") ? "" : ".";
  for (const part of parts) {
    cur = `${cur}/${part}`;
    ensureDir(cur, 0o755);
  }
}

/** Inspect installed status of `QUTTY_SKILL.md` across all supported coding agent harnesses. */
export async function getQuttySkillStatus(
  homeOverride?: string,
): Promise<QuttySkillInstallReport> {
  const home = resolveHomeDir(homeOverride);
  const specs = resolveSkillTargets(home, IS_WINDOWS);
  const targets: QuttySkillTargetStatus[] = await Promise.all(
    specs.map(async (s) => {
      const [harnessDetected, content] = await Promise.all([
        dirExists(s.detectPath),
        readTextIfExists(s.skillPath),
      ]);
      return {
        id: s.id,
        label: s.label,
        path: s.skillPath,
        harnessDetected,
        installed: content !== undefined,
        upToDate: isQuttySkillCurrent(content),
      };
    }),
  );
  return {
    version: QUTTY_SKILL_VERSION,
    installedCount: targets.filter((t) => t.installed).length,
    targets,
  };
}

/**
 * Install or refresh `QUTTY_SKILL.md` into the requested harness(es).
 *
 * - `"detected"` (default): installs into every harness whose config folder exists on disk
 *   (or Claude + Gemini + Codex if none are detected yet).
 * - `"all"`: installs into all supported harnesses.
 * - `SkillHarnessId[]`: installs into the explicit harness ids.
 */
export async function installQuttySkill(
  selection: SkillHarnessId[] | "detected" | "all" = "detected",
  homeOverride?: string,
): Promise<QuttySkillInstallReport> {
  const home = resolveHomeDir(homeOverride);
  const specs = resolveSkillTargets(home, IS_WINDOWS);
  const content = renderQuttySkillMarkdown();

  let chosen: typeof specs;
  if (selection === "all") {
    chosen = specs;
  } else if (Array.isArray(selection)) {
    const want = new Set<string>(selection);
    chosen = specs.filter((s) => want.has(s.id));
  } else {
    const detected = await Promise.all(
      specs.map(async (s) => ((await dirExists(s.detectPath)) ? s : null)),
    );
    const found = detected.filter((x): x is (typeof specs)[number] =>
      x !== null
    );
    chosen = found.length > 0
      ? found
      : specs.filter((s) =>
        s.id === "claude" || s.id === "gemini" || s.id === "codex"
      );
  }

  for (const target of chosen) {
    if (IS_WINDOWS) {
      const sep = target.skillPath.lastIndexOf("\\");
      const dir = sep > 0 ? target.skillPath.slice(0, sep) : ".";
      await Deno.mkdir(dir, { recursive: true });
      await Deno.writeTextFile(target.skillPath, content);
    } else {
      ensureParentsPosix(target.skillPath);
      writeFileAtomic(target.skillPath, enc.encode(content), 0o644);
    }
  }

  return await getQuttySkillStatus(home);
}

/** Remove the Qutty-managed `SKILL.md` for one harness id. */
export async function uninstallQuttySkill(
  harness: SkillHarnessId,
  homeOverride?: string,
): Promise<QuttySkillInstallReport> {
  const home = resolveHomeDir(homeOverride);
  const target = resolveSkillTargets(home, IS_WINDOWS).find((s) =>
    s.id === harness
  );
  if (target) {
    try {
      await Deno.remove(target.skillPath);
    } catch { /* already absent */ }
  }
  return await getQuttySkillStatus(home);
}
