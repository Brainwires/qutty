// Which shells a Windows machine has (there is no /etc/shells): what the `+` picker offers and
// what a plain new tile starts (desktop/pty.ts `findLaunchables`, `spawn`).
//
// 1. Windows Terminal's `settings.json` (the Store package's, an unpackaged install's, the
//    Preview's, under %LOCALAPPDATA%): its profiles, in its order, and its `defaultProfile`.
//    That is where a Windows user says which shell is theirs, so it is honored first.
// 2. Probes, for what Windows Terminal lacks (or when it is not installed): PowerShell 7 (`pwsh`
//    on PATH, then %ProgramFiles%\PowerShell\7), Windows PowerShell, %ComSpec%, Git Bash (the
//    install folder Git for Windows records in the registry), and WSL's distros
//    (HKCU\…\Lxss; `wsl.exe -l -q` when the registry cannot be read).
//
// The parsing and the list's order are pure (lib/shells/windows.ts); this module reads the files,
// the registry and the file system, each through a dependency the tests replace
// (tests/win_shells_test.ts runs it on every OS with fixture files).

import type { ShellInfo } from "../lib/launcher.ts";
import {
  buildWindowsShells,
  type FoundShell,
  parseWslList,
  parseWtSettings,
  type WinEnvGet,
  winJoin,
  winShellLabel,
  wslDistros,
  wslShellPath,
  wtSettingsPaths,
} from "../lib/shells/windows.ts";
import { type RegRoot, regString, regSubkeys } from "./os/registry-win32.ts";

/** What shell detection reads (the real ones by default; fakes in tests). */
export interface WinShellDeps {
  /** One environment variable. */
  env: WinEnvGet;
  /** A text file's contents, or `undefined` when it cannot be read. */
  readText(path: string): Promise<string | undefined>;
  /** The executable a program name or absolute path is (desktop/pty.ts `resolveProgram`). */
  resolve(program: string): Promise<string | undefined>;
  /** A registry string value (`undefined`: missing). */
  regString(root: RegRoot, subkey: string, value: string): string | undefined;
  /** A registry key's subkey names (throws when the registry cannot be read at all). */
  regSubkeys(root: RegRoot, subkey: string): string[];
  /** `wsl.exe -l -q`'s output (`exe` is wsl.exe), or `undefined` when it did not run. */
  wslList(exe: string): Promise<string | undefined>;
}

const GIT_KEY = "SOFTWARE\\GitForWindows";
const LXSS_KEY = "Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
/** How long `wsl.exe -l -q` may take (it starts the WSL service when that is not running). */
const WSL_LIST_MS = 3000;

/** `wsl.exe -l -q` with `WSL_UTF8=1` (its output is UTF-16 otherwise), bounded in time. */
async function runWslList(exe: string): Promise<string | undefined> {
  try {
    const out = await new Deno.Command(exe, {
      args: ["-l", "-q"],
      env: { WSL_UTF8: "1" },
      stdin: "null",
      stdout: "piped",
      stderr: "null",
      signal: AbortSignal.timeout(WSL_LIST_MS),
    }).output();
    return out.success ? new TextDecoder().decode(out.stdout) : undefined;
  } catch {
    return undefined;
  }
}

/** The real dependencies, around the caller's program lookup. */
export function winShellDeps(
  resolve: (program: string) => Promise<string | undefined>,
): WinShellDeps {
  return {
    env: (name) => {
      try {
        return Deno.env.get(name);
      } catch {
        return undefined;
      }
    },
    readText: (path) => Deno.readTextFile(path).catch(() => undefined),
    resolve,
    regString,
    regSubkeys,
    wslList: runWslList,
  };
}

/** Windows Terminal's usable profiles as shells found on this machine (the first settings file read). */
async function terminalShells(d: WinShellDeps): Promise<FoundShell[]> {
  const local = d.env("LOCALAPPDATA");
  if (!local) return [];
  for (const path of wtSettingsPaths(local)) {
    const text = await d.readText(path);
    if (text === undefined) continue;
    const out: FoundShell[] = [];
    for (const p of parseWtSettings(text, d.env)) {
      const found = p.target.kind === "wsl"
        ? wslShellPath(p.target.distro)
        : p.target.kind === "gitBash"
        ? await gitBash(d)
        : await d.resolve(p.target.program);
      if (found === undefined) continue;
      out.push({ path: found, label: p.name, isDefault: p.isDefault });
    }
    return out;
  }
  return [];
}

/** Git Bash: `bin\bash.exe` under the folder Git for Windows records (or its usual place). */
export async function gitBash(d: WinShellDeps): Promise<string | undefined> {
  const dirs: string[] = [];
  for (const root of ["HKLM", "HKCU"] as const) {
    try {
      const dir = d.regString(root, GIT_KEY, "InstallPath");
      if (dir) dirs.push(dir);
    } catch { /* no registry access: the usual folder below */ }
  }
  const programFiles = d.env("ProgramFiles");
  if (programFiles) dirs.push(winJoin(programFiles, "Git"));
  for (const dir of dirs) {
    const found = await d.resolve(winJoin(dir, "bin\\bash.exe"));
    if (found) return found;
  }
  return undefined;
}

/** WSL's distro names: the registry's, else `wsl.exe -l -q`'s (none without wsl.exe). */
async function wslNames(d: WinShellDeps): Promise<string[]> {
  const exe = await d.resolve("wsl");
  if (!exe) return [];
  try {
    return d.regSubkeys("HKCU", LXSS_KEY).flatMap((id) => {
      const name = d.regString(
        "HKCU",
        `${LXSS_KEY}\\${id}`,
        "DistributionName",
      );
      return name ? [name] : [];
    });
  } catch {
    const text = await d.wslList(exe);
    return text === undefined ? [] : parseWslList(text);
  }
}

/** The shells found by probing, in the order a default is picked from. */
async function probedShells(d: WinShellDeps): Promise<FoundShell[]> {
  const paths: (string | undefined)[] = [];
  const programFiles = d.env("ProgramFiles");
  paths.push(
    await d.resolve("pwsh") ??
      (programFiles
        ? await d.resolve(winJoin(programFiles, "PowerShell\\7\\pwsh.exe"))
        : undefined),
  );
  paths.push(await d.resolve("powershell"));
  const comSpec = d.env("ComSpec");
  paths.push(
    (comSpec ? await d.resolve(comSpec) : undefined) ?? await d.resolve("cmd"),
  );
  paths.push(await gitBash(d));
  for (const distro of wslDistros(await wslNames(d))) {
    paths.push(wslShellPath(distro));
  }
  return paths.flatMap((path) =>
    path === undefined ? [] : [{ path, label: winShellLabel(path) }]
  );
}

/**
 * The shells of this Windows machine for the picker: the default first (Windows Terminal's
 * `defaultProfile`, else PowerShell 7, Windows PowerShell, cmd.exe in that order), then the
 * others. A WSL distro's `path` is `wsl:<distro>` (lib/shells/windows.ts `wslShellPath`).
 */
export async function findWindowsShells(d: WinShellDeps): Promise<ShellInfo[]> {
  return buildWindowsShells(await terminalShells(d), await probedShells(d));
}
