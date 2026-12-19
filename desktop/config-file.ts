/**
 * Desktop file reader, atomic creator, and live-reload mtime watcher for `~/.config/qutty/config`.
 *
 * Uses `ensureDir` + `writeFileAtomic` from `desktop/libc.ts` so creating a starter config works
 * in packaged builds without requiring `--allow-write`.
 *
 * @module
 */

import type { ConfigFileSnapshot } from "../lib/qutty-config.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";

const IS_WINDOWS = Deno.build.os === "windows";
const MAX_CONFIG_BYTES = 256 * 1024;
const POLL_MS = 1500;

/** Resolve the user's plain-text Qutty config path (`~/.config/qutty/config`). */
export function resolveConfigFilePath(): string {
  if (IS_WINDOWS) {
    const appData = Deno.env.get("APPDATA") ?? Deno.env.get("USERPROFILE") ??
      ".";
    return `${appData.replace(/[\\/]+$/, "")}\\qutty\\config`;
  }
  const xdg = Deno.env.get("XDG_CONFIG_HOME")?.trim();
  if (xdg) return `${xdg.replace(/\/+$/, "")}/qutty/config`;
  const home = Deno.env.get("HOME")?.trim() || "/tmp";
  return `${home.replace(/\/+$/, "")}/.config/qutty/config`;
}

/** Read `~/.config/qutty/config` safely (`exists: false` when absent). */
export async function readConfigFile(): Promise<ConfigFileSnapshot> {
  const path = resolveConfigFilePath();
  try {
    const st = await Deno.stat(path);
    if (!st.isFile || st.size > MAX_CONFIG_BYTES) {
      return { path, exists: false, content: "", mtimeMs: 0 };
    }
    const content = await Deno.readTextFile(path);
    return {
      path,
      exists: true,
      content,
      mtimeMs: st.mtime?.getTime() ?? Date.now(),
    };
  } catch {
    return { path, exists: false, content: "", mtimeMs: 0 };
  }
}

/** Ensure `~/.config/qutty/config` exists on disk (creating a starter file if absent). */
export async function ensureConfigFile(
  starterContent: string,
): Promise<ConfigFileSnapshot> {
  const current = await readConfigFile();
  if (current.exists) return current;
  const path = current.path;
  const sep = IS_WINDOWS ? "\\" : "/";
  const dir = path.slice(0, path.lastIndexOf(sep));
  try {
    if (IS_WINDOWS) {
      await Deno.mkdir(dir, { recursive: true });
      await Deno.writeTextFile(path, starterContent);
    } else {
      const parent = dir.slice(0, dir.lastIndexOf("/"));
      if (parent) ensureDir(parent, 0o755);
      ensureDir(dir, 0o755);
      writeFileAtomic(path, new TextEncoder().encode(starterContent), 0o644);
    }
  } catch {
    return current;
  }
  return await readConfigFile();
}

/** Watch `~/.config/qutty/config` for saves and notify `onChange` whenever content changes. */
export function startConfigWatcher(
  onChange: (snap: ConfigFileSnapshot) => void,
): () => void {
  let lastMtime = -1;
  let lastContent = "";
  let stopped = false;

  const check = async (emitInitial: boolean) => {
    if (stopped) return;
    const snap = await readConfigFile();
    if (stopped) return;
    const keyMtime = snap.exists ? snap.mtimeMs : 0;
    if (
      lastMtime === -1
    ) {
      lastMtime = keyMtime;
      lastContent = snap.content;
      if (emitInitial && snap.exists) onChange(snap);
      return;
    }
    if (keyMtime !== lastMtime || snap.content !== lastContent) {
      lastMtime = keyMtime;
      lastContent = snap.content;
      onChange(snap);
    }
  };

  void check(false);
  const timer = setInterval(() => void check(false), POLL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
