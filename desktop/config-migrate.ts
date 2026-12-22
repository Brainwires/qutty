/**
 * Desktop scanner & atomic applier for First-Run Terminal Config Migration (#225).
 *
 * Scans `$HOME` for `tmux`, Ghostty, iTerm2, Kitty, Alacritty, and WezTerm configuration files,
 * builds a validated {@linkcode ConfigMigrationPlan}, and safely merges migrated lines into
 * `~/.config/qutty/config` (creating a `.bak` backup if the file already exists).
 *
 * @module
 */

import {
  buildConfigMigrationPlan,
  type ConfigMigrationPlan,
  type DetectedTerminalConfig,
  mergeMigratedConfig,
  type TerminalConfigSourceId,
} from "../lib/workspace/config-migrate.ts";
import { readConfigFile, resolveConfigFilePath } from "./config-file.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";

const IS_WINDOWS = Deno.build.os === "windows";
const MAX_SOURCE_BYTES = 512 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder();

function resolveHomeDir(override?: string): string {
  if (override?.trim()) return override.trim();
  if (IS_WINDOWS) {
    return Deno.env.get("USERPROFILE")?.trim() ||
      Deno.env.get("HOME")?.trim() || ".";
  }
  return Deno.env.get("HOME")?.trim() || "/tmp";
}

async function readTextSmall(path: string): Promise<string | null> {
  try {
    const st = await Deno.stat(path);
    if (!st.isFile || st.size > MAX_SOURCE_BYTES) return null;
    return await Deno.readTextFile(path);
  } catch {
    return null;
  }
}

async function readIterm2Xml(path: string): Promise<string | null> {
  try {
    const st = await Deno.stat(path);
    if (!st.isFile) return null;
    const raw = await Deno.readFile(path);
    const head = dec.decode(raw.subarray(0, 64));
    if (head.includes("<?xml") || head.includes("<plist")) {
      return dec.decode(raw);
    }
    // Binary plist on macOS: convert safely via `plutil -convert xml1 -o -`.
    if (Deno.build.os === "darwin") {
      const res = await new Deno.Command("/usr/bin/plutil", {
        args: ["-convert", "xml1", "-o", "-", path],
        stdin: "null",
        stdout: "piped",
        stderr: "null",
        signal: AbortSignal.timeout(3_000),
      }).output();
      if (res.success) return dec.decode(res.stdout);
    }
    return null;
  } catch {
    return null;
  }
}

interface CandidateSpec {
  readonly source: TerminalConfigSourceId;
  readonly label: string;
  readonly paths: (home: string) => string[];
  readonly reader?: (path: string) => Promise<string | null>;
}

const CANDIDATES: readonly CandidateSpec[] = [
  {
    source: "tmux",
    label: "tmux",
    paths: (h) => [`${h}/.tmux.conf`, `${h}/.config/tmux/tmux.conf`],
  },
  {
    source: "ghostty",
    label: "Ghostty",
    paths: (h) => [
      `${h}/.config/ghostty/config`,
      `${h}/Library/Application Support/com.mitchellh.ghostty/config`,
    ],
  },
  {
    source: "iterm2",
    label: "iTerm2",
    paths: (h) => [`${h}/Library/Preferences/com.googlecode.iterm2.plist`],
    reader: readIterm2Xml,
  },
  {
    source: "kitty",
    label: "Kitty",
    paths: (h) => [`${h}/.config/kitty/kitty.conf`],
  },
  {
    source: "alacritty",
    label: "Alacritty",
    paths: (h) => [
      `${h}/.config/alacritty/alacritty.toml`,
      `${h}/.alacritty.toml`,
    ],
  },
  {
    source: "wezterm",
    label: "WezTerm",
    paths: (h) => [
      `${h}/.wezterm.lua`,
      `${h}/.config/wezterm/wezterm.lua`,
    ],
  },
];

/** Scan the user's home directory for existing terminal emulator configs and return a migration plan. */
export async function detectTerminalConfigMigration(
  opts?: {
    homeDir?: string;
    sources?: readonly TerminalConfigSourceId[];
  },
): Promise<ConfigMigrationPlan> {
  const home = resolveHomeDir(opts?.homeDir).replace(/[\\/]+$/, "");
  const filter = opts?.sources ? new Set(opts.sources) : null;
  const detected: DetectedTerminalConfig[] = [];

  for (const cand of CANDIDATES) {
    if (filter && !filter.has(cand.source)) continue;
    const reader = cand.reader ?? readTextSmall;
    for (const p of cand.paths(home)) {
      const content = await reader(p);
      if (content !== null && content.trim().length > 0) {
        detected.push({
          source: cand.source,
          label: cand.label,
          path: p,
          content,
        });
        break;
      }
    }
  }

  return buildConfigMigrationPlan(detected);
}

export interface ConfigMigrationApplyResult {
  readonly ok: boolean;
  readonly configPath: string;
  readonly backupPath?: string;
  readonly plan: ConfigMigrationPlan;
  readonly error?: string;
}

/**
 * Apply the detected terminal config migration into `~/.config/qutty/config` (backing up any
 * existing file to `config.bak` first).
 */
export async function applyTerminalConfigMigration(
  opts?: {
    homeDir?: string;
    configPath?: string;
    sources?: readonly TerminalConfigSourceId[];
  },
): Promise<ConfigMigrationApplyResult> {
  const plan = await detectTerminalConfigMigration({
    homeDir: opts?.homeDir,
    sources: opts?.sources,
  });
  const configPath = opts?.configPath ?? resolveConfigFilePath();
  if (plan.migrated.length === 0) {
    return {
      ok: false,
      configPath,
      plan,
      error:
        "No migratable settings were found in the selected terminal configs.",
    };
  }

  let existingContent = "";
  let existed = false;
  if (opts?.configPath) {
    const raw = await readTextSmall(configPath);
    if (raw !== null) {
      existingContent = raw;
      existed = true;
    }
  } else {
    const snap = await readConfigFile();
    existingContent = snap.content;
    existed = snap.exists;
  }

  const nextContent = mergeMigratedConfig(existingContent, plan);
  let backupPath: string | undefined;

  try {
    const sep = IS_WINDOWS ? "\\" : "/";
    const dir = configPath.slice(0, configPath.lastIndexOf(sep));
    if (IS_WINDOWS) {
      if (dir) await Deno.mkdir(dir, { recursive: true });
      if (existed) {
        backupPath = `${configPath}.bak`;
        await Deno.writeTextFile(backupPath, existingContent);
      }
      await Deno.writeTextFile(configPath, nextContent);
    } else {
      const parts = dir.split("/").filter(Boolean);
      let cur = dir.startsWith("/") ? "" : ".";
      for (const part of parts) {
        cur = `${cur}/${part}`;
        ensureDir(cur, 0o755);
      }
      if (existed) {
        backupPath = `${configPath}.bak`;
        writeFileAtomic(backupPath, enc.encode(existingContent), 0o644);
      }
      writeFileAtomic(configPath, enc.encode(nextContent), 0o644);
    }
    return {
      ok: true,
      configPath,
      ...(backupPath ? { backupPath } : {}),
      plan,
    };
  } catch (err) {
    return {
      ok: false,
      configPath,
      plan,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
