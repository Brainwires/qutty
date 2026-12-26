// The PTY backend: a denext desktop extension (`desktop.capabilities.extensions`) that runs in the
// app's Deno process. The page reaches it through `lib/pty-client.ts` (`desktopExtension("pty")`
// + `onDesktopEvent("pty", "data" | "exit")`).
//
// The terminals: the runtime's `Deno.openPty`
// -------------------------------------------
// Every PTY (a tile's shell, and the hidden ones desktop/ssh.ts, sandbox.ts, voice.ts, ollama.ts,
// links.ts, shell-agent.ts and companion-brain.ts run their helpers in) is opened by denext's Deno
// runtime (`Deno.openPty`, runtime 3.0.0-denext.12 and later; Denext 4.22.0 pins 3.0.0-denext.28):
// the program, its arguments, its environment (`clearEnv`, so a parent terminal's variables are
// really gone), its folder and its size; `readable` / `writable` streams for the master, `resize`,
// `kill(signal)` and the exit `status`. It is the same runtime API Denext's own `pty` capability
// (`denext desktop add pty`) is built on; that capability is not used as is because it serves the
// page (a shell allow-list, window-owned terminals) while Qutty's terminals are started by the
// backend for workspaces, with any program (ssh, docker, agent tools) and the agent hub's
// environment. Starting programs needs `--allow-run` (unscoped: the user picks the programs).
// Under stock Deno (no `Deno.openPty`) a spawn answers `unsupported`; the tests run on denext's
// toolchain (`deno task test`).
//
// The foreground process, its folder and arguments (`info`, the tile's title) come from the
// runtime's `Deno.Pty.foreground()` (runtime 3.0.0-denext.28, the call Denext 4.22's `ptyInfo`
// is built on; Denext's `ptyInfo` itself serves its own `pty` capability's terminals, which
// Qutty does not use). Where the runtime has none, and for the daemon's terminals (reached by
// pid), they come from the OS: `/proc` on Linux; `proc_pidinfo` over libc FFI on macOS (the
// runtime's PTY exposes no master fd, so there is no `tcgetpgrp`: the shell's `e_tpgid` names the
// foreground group instead). The per-flush foreground-group check stays on the OS readers: one
// cheap query, where `foreground()` also reads the process's arguments and folder.
//
// Windows (ConPTY, runtime 3.0.0-denext.36; docs/windows.md)
// ----------------------------------------------------------
// The same `Deno.openPty`, on a pseudoconsole. What differs is here and in lib/shells/windows.ts:
// - a program name becomes a file through `PATHEXT` (`claude` → `claude.exe`, `codex` →
//   `codex.cmd`), on drive and UNC paths. A batch file (npm's shims) is handed to the runtime as
//   it is: the runtime starts it through `cmd.exe /d /c` with each argument escaped against
//   cmd's own parsing ("BatBadBut", CVE-2024-24576), which only the raw command line can carry;
//   `batchCommandLine` refuses beforehand what cannot be escaped;
// - the shells come from Windows Terminal's settings and from probes (desktop/win-shells.ts),
//   each with its own arguments (no `-l`); a WSL distro is `wsl.exe -d <distro> --cd <folder>`;
// - no libc: the file check is "a file with a `PATHEXT` extension", and the foreground process
//   comes from the runtime's `foreground()` only (in the daemon, through its `info` op). There
//   is no foreground process group, so `data` events carry no `fg`;
// - no signals: every kill ends the terminal's whole process tree at once, so there is nothing
//   to escalate to, and an exit never reports a signal.
//
// Output coalescing: each terminal's output is buffered and emitted every ~8 ms, or at once when
// 64 KiB are pending, so the page sees a sane number of events. Each `data` event carries a
// per-terminal `seq` because the desktop event stream is at-least-once (a reconnect replays its
// buffer); the client drops repeats.
//
// Lifetime (detachable sessions): a terminal belongs to a workspace (desktop/workspace-host.ts),
// not to a window. Its events go to the window showing that workspace only, through denext's
// `createOwnedResources` (`onOwnerClosed: "detach"`): closing the window detaches the terminal,
// which keeps running, and its output keeps filling a per-terminal replay ring buffer
// (`REPLAY_BYTES`); the window that shows the workspace next attaches it (desktop/session.ts) and
// redraws it from the replay. A page reload attaches it again the same way. The app's quit
// (Cmd+Q) disposes every terminal, and process unload kills what is left. A hard exit also closes
// every master, which makes the kernel hang up the shells.

import {
  defineDesktopExtension,
  DesktopCapError,
  type DesktopExtensionHost,
} from "denext/desktop";
import { workspaces } from "./workspace-host.ts";
import { TerminalSessions } from "./terminal-sessions.ts";
import { desktopKeeperDeps, shellKeeper } from "./kept-shells.ts";
import { persistSelfTest, runSelfTest } from "./persist-selftest.ts";
import {
  dim,
  emptyInput,
  type Issue,
  objectSchema,
  optStr,
  optStrList,
  str,
} from "./schema.ts";
import {
  AGENT_TOOLS,
  buildAgents,
  buildShells,
  type Launchables,
  parseEtcShells,
  type ShellProbe,
  userBinDirs,
} from "../lib/launcher.ts";
import { envKey, homeDir, mergeEnv, pathDelimiter } from "./os/env.ts";
import { privateUserDir } from "./hub-socket.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import {
  AUTO_INJECT_FILES,
  shellAutoInjectEnv,
} from "../lib/shell-auto-inject.ts";
import {
  ensureConfigFile,
  readConfigFile,
  startConfigWatcher,
} from "./config-file.ts";
import type { ConfigFileSnapshot } from "../lib/qutty-config.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  batchCommandLine,
  computeLine,
  hasPathExt,
  isBatchFile,
  pathExts,
  programCandidates,
  shellFlavor,
  winDirName,
  winProgramName,
  winShellArgs,
  winSystemDirs,
  winUserBinDirs,
  WSL_HUB_ENV,
  wslArgs,
  wslDistroOf,
  wslEnvValue,
} from "../lib/shells/windows.ts";
import { findWindowsShells, winShellDeps } from "./win-shells.ts";
import {
  INSTALL_HELPERS,
  type InstallLogEntry,
  type InstallOs,
  installSpec,
  isTableCommand,
} from "../lib/install.ts";
import {
  attachRemotePtydSession,
  killRemotePtydSession,
  probeRemoteHost,
  spawnRemotePtydSession,
} from "./remote-ptyd.ts";
import type { RemoteHostProbeResult } from "../lib/ptyd/remote-takeover.ts";
import type { PtydAttachMode } from "../lib/ptyd/protocol.ts";
import type { SshTarget } from "../lib/ssh-config.ts";
import { targetProblem } from "../lib/ssh-config.ts";

export type { Launchables };

// ---------------------------------------------------------------------------------------------
// Public shapes (the page sees these through the typed client)
// ---------------------------------------------------------------------------------------------

/** `spawn` arguments. */
export interface PtySpawnArgs {
  cols: number;
  rows: number;
  /** Working directory (default `$HOME`; an unusable one falls back to `$HOME`). */
  cwd?: string;
  /**
   * The shell program (default `$SHELL`, else `/bin/zsh`). It is started as a login shell (`-l`).
   * On Windows: a shell's path, started with that shell's own arguments, or `wsl:<distro>` (as
   * `launchables` lists them); the default is Windows Terminal's default profile, else
   * PowerShell or cmd.exe (desktop/win-shells.ts).
   */
  shell?: string;
  /**
   * A program to run instead of a shell (`ssh`, or a shell picked by the user): an absolute
   * path, or a bare name looked up on `PATH` and the usual bin folders (a Finder-launched app
   * has a minimal `PATH`). Run as is, not as a login shell; `shell` is ignored with it. On
   * Windows the name is tried with each `PATHEXT` extension (`codex` finds `codex.cmd`).
   */
  program?: string;
  /** The program's arguments (after its name). */
  args?: string[];
  /**
   * The agent tool `program` is (an `AGENT_TOOLS` name, lib/launcher.ts): the agent hub adds the
   * arguments that connect it (desktop/hub.ts).
   */
  agent?: string;
  /**
   * The agent is started through `ollama launch` (lib/ollama/harnesses.ts), on this model: the
   * hub's arguments then go after a `--` at the end, which ollama hands to the harness, and the
   * hub records the model. Never sandboxed.
   */
  ollamaModel?: string;
  /**
   * Run it in the window's shared Docker sandbox (desktop/sandbox.ts): `docker exec -it` into
   * the window's container. `shell` / `program` then name what runs inside (by command name).
   */
  sandbox?: boolean;
  /**
   * A Coding tile's login (`program` is its CLI login) whose sign-in page opens in a Qutty web
   * tile: the hub sets `$BROWSER` to its opener (lib/agent/login.ts). Never sandboxed.
   */
  loginBrowser?: boolean;
  /** Whether to auto-inject zero-config OSC 133/7 shell integration hooks (default `true`). */
  shellAutoInject?: boolean;
  /** Strictly allowlisted Task Space port/worktree environment (`QUTTY_PORT_OFFSET`, `QUTTY_WORKTREE_ID`, `PORT`). */
  taskSpaceEnv?: {
    QUTTY_PORT_OFFSET: string;
    QUTTY_WORKTREE_ID: string;
    PORT: string;
  };
}

/** `spawn` result. */
export interface PtySpawnResult {
  id: string;
  pid: number;
  /**
   * The executable that was started: the shell, or the resolved `program` path (for a WSL
   * distro, `wsl:<distro>`, which starts it again).
   */
  shell: string;
  cwd: string;
}

/** `info` result: best-effort. */
export interface PtyInfo {
  id: string;
  pid: number;
  /** The foreground process's name, e.g. `zsh`, `vim` (the shell's while there is none). */
  process: string;
  /** The foreground process's working directory (falls back to the shell's), if it can be read. */
  cwd?: string;
  /** The foreground process's arguments, the program first (runtime `foreground()` only). */
  argv?: string[];
  /** The terminal device (`/dev/ttys004`; runtime `ttyName` only). */
  tty?: string;
}

/** The `data` event: coalesced output. `seq` increases by 1 per event per terminal. */
export interface PtyDataEvent {
  id: string;
  seq: number;
  data: string;
  /**
   * Set when the terminal's foreground process group changed since its last `data` event (a
   * program started or quit back to its shell): the new group's id. The page reads `info` then.
   */
  fg?: number;
}

/**
 * The `exit` event. `signal` is the terminating signal number, or `null` (always `null` on
 * Windows, which has no signals: a killed terminal reports the exit code the kill gave it).
 */
export interface PtyExitEvent {
  id: string;
  exitCode: number;
  signal: number | null;
}

// ---------------------------------------------------------------------------------------------
// Input schemas (the helpers live in desktop/schema.ts)
// ---------------------------------------------------------------------------------------------

/** How many arguments a program may be given (an argv, not a payload). */
const MAX_ARGS = 256;

const spawnInput = objectSchema<PtySpawnArgs>((v, issues) => {
  const args = optStrList(v, "args", issues, MAX_ARGS);
  let taskSpaceEnv: PtySpawnArgs["taskSpaceEnv"];
  if (v.taskSpaceEnv !== undefined) {
    if (
      typeof v.taskSpaceEnv !== "object" || v.taskSpaceEnv === null ||
      Array.isArray(v.taskSpaceEnv)
    ) {
      issues.push({
        message: "taskSpaceEnv must be an object",
        path: ["taskSpaceEnv"],
      });
    } else {
      const e = v.taskSpaceEnv as Record<string, unknown>;
      const offset = typeof e.QUTTY_PORT_OFFSET === "string" &&
          /^\d{1,5}$/.test(e.QUTTY_PORT_OFFSET)
        ? e.QUTTY_PORT_OFFSET
        : null;
      const wtId = typeof e.QUTTY_WORKTREE_ID === "string" &&
          /^[A-Za-z0-9._-]{1,64}$/.test(e.QUTTY_WORKTREE_ID)
        ? e.QUTTY_WORKTREE_ID
        : null;
      const port = typeof e.PORT === "string" && /^\d{1,5}$/.test(e.PORT)
        ? e.PORT
        : null;
      if (!offset || !wtId || !port) {
        issues.push({
          message:
            "taskSpaceEnv requires valid QUTTY_PORT_OFFSET, QUTTY_WORKTREE_ID, and PORT",
          path: ["taskSpaceEnv"],
        });
      } else {
        taskSpaceEnv = {
          QUTTY_PORT_OFFSET: offset,
          QUTTY_WORKTREE_ID: wtId,
          PORT: port,
        };
      }
    }
  }
  return {
    cols: dim(v, "cols", issues),
    rows: dim(v, "rows", issues),
    cwd: optStr(v, "cwd", issues),
    shell: optStr(v, "shell", issues),
    program: optStr(v, "program", issues),
    ...(args === undefined ? {} : { args }),
    ...(v.agent === undefined ? {} : { agent: str(v, "agent", issues, 64) }),
    ...(v.ollamaModel === undefined
      ? {}
      : { ollamaModel: str(v, "ollamaModel", issues, 200) }),
    ...(v.sandbox === true && v.ollamaModel === undefined
      ? { sandbox: true }
      : {}),
    ...(v.loginBrowser === true && v.sandbox !== true
      ? { loginBrowser: true }
      : {}),
    ...(typeof v.shellAutoInject === "boolean"
      ? { shellAutoInject: v.shellAutoInject }
      : {}),
    ...(taskSpaceEnv ? { taskSpaceEnv } : {}),
  };
});

const idInput = objectSchema<{ id: string }>((v, issues) => ({
  id: str(v, "id", issues, 64),
}));

const writeInput = objectSchema<{ id: string; data: string; binary?: boolean }>(
  (v, issues) => {
    const data = v.data;
    if (typeof data !== "string" || data.length > 1 << 20) {
      issues.push({
        message: "data must be a string (at most 1 MiB)",
        path: ["data"],
      });
    }
    const binary = v.binary;
    if (binary !== undefined && typeof binary !== "boolean") {
      issues.push({ message: "binary must be a boolean", path: ["binary"] });
    } else if (
      binary === true && typeof data === "string" &&
      [...data].some((ch) => ch.charCodeAt(0) > 0xff)
    ) {
      issues.push({
        message: "binary data must hold only byte values (U+0000..U+00FF)",
        path: ["data"],
      });
    }
    return {
      id: str(v, "id", issues, 64),
      data: typeof data === "string" ? data : "",
      ...(binary === true ? { binary: true } : {}),
    };
  },
);

const resizeInput = objectSchema<{ id: string; cols: number; rows: number }>((
  v,
  issues,
) => ({
  id: str(v, "id", issues, 64),
  cols: dim(v, "cols", issues),
  rows: dim(v, "rows", issues),
}));

const installLogInput = objectSchema<Omit<InstallLogEntry, "at">>((
  v,
  issues,
) => ({
  tool: str(v, "tool", issues, 32),
  command: str(v, "command", issues, 512),
  result: str(v, "result", issues, 200),
}));

// ---------------------------------------------------------------------------------------------
// libc over FFI: the executable check and macOS's process queries (the file writes and errno are
// desktop/libc.ts's)
// ---------------------------------------------------------------------------------------------

const IS_DARWIN = Deno.build.os === "darwin";
/** Windows: no libc, no signals, no /proc (see the module docs). */
const IS_WINDOWS = Deno.build.os === "windows";
const X_OK = 1;
/** `proc_pidinfo` flavors and the layouts read here (`<sys/proc_info.h>`). */
const PROC_PIDTBSDINFO = 3;
const PROC_PIDVNODEPATHINFO = 9;
/** `struct proc_bsdinfo`: `pbi_comm` @48 (16), `pbi_name` @64 (32), `e_tpgid` u32 @112. */
const BSDINFO_SIZE = 136;
const VNODE_INFO_SIZE = 152;
const MAXPATHLEN = 1024;
const VNODEPATHINFO_SIZE = 2 * (VNODE_INFO_SIZE + MAXPATHLEN);

const LIBC_SYMBOLS = {
  access: { parameters: ["buffer", "i32"], result: "i32" },
} as const;

const DARWIN_SYMBOLS = {
  proc_pidinfo: {
    parameters: ["i32", "i32", "u64", "buffer", "i32"],
    result: "i32",
  },
  sysctl: {
    parameters: ["buffer", "u32", "buffer", "buffer", "pointer", "usize"],
    result: "i32",
  },
} as const;

const LIBC_PATH = IS_DARWIN ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";

type Libc = Deno.DynamicLibrary<typeof LIBC_SYMBOLS>["symbols"];
let libcCache: Libc | undefined;
let darwinCache:
  | Deno.DynamicLibrary<typeof DARWIN_SYMBOLS>["symbols"]
  | undefined;

/** libc, opened on first use (nothing runs at import). Never called on Windows. */
function libc(): Libc {
  return (libcCache ??= Deno.dlopen(LIBC_PATH, LIBC_SYMBOLS).symbols);
}

function darwinLibc() {
  return (darwinCache ??= Deno.dlopen(LIBC_PATH, DARWIN_SYMBOLS).symbols);
}

const encoder = new TextEncoder();
const cstr = (s: string) => encoder.encode(`${s}\0`);

let cachedInjectDir: Promise<string | null> | undefined;

/**
 * Materialize Qutty's zero-config POSIX shell integration scripts once inside the verified
 * uid-owned `0o700` non-symlink private user folder (`privateUserDir()`).
 */
function ensureAutoInjectDir(): Promise<string | null> {
  if (cachedInjectDir !== undefined) return cachedInjectDir;
  cachedInjectDir = (async () => {
    try {
      const base = await privateUserDir();
      const root = `${base}/shell-inject`;
      ensureDir(root, 0o700);
      for (const [rel, content] of Object.entries(AUTO_INJECT_FILES)) {
        const full = `${root}/${rel}`;
        const dir = full.slice(0, full.lastIndexOf("/"));
        ensureDir(dir, 0o700);
        writeFileAtomic(full, encoder.encode(content), 0o600);
      }
      return root;
    } catch {
      return null;
    }
  })();
  return cachedInjectDir;
}

/** The bin folders a Finder-launched app's `PATH` lacks, searched after `PATH` itself. */
const FALLBACK_BIN = [
  "/usr/local/bin",
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/sbin",
  "/Applications/Docker.app/Contents/Resources/bin",
  "/opt/podman/bin",
  "/Applications/Postgres.app/Contents/Versions/latest/bin",
  "/opt/homebrew/opt/libpq/bin",
  "/opt/homebrew/opt/mysql-client/bin",
  "/opt/homebrew/opt/sqlite/bin",
  "/usr/bin",
  "/usr/sbin",
  "/bin",
  "/sbin",
];

/**
 * Where a bare program name is looked up, in order and without repeats: `PATH`, then
 * {@linkcode FALLBACK_BIN}, then the user's own bin folders (`~/.local/bin`, where the Claude
 * Code installer puts `claude`, npm and bun globals...: see `USER_BIN_DIRS` in lib/launcher.ts).
 * On Windows: `PATH`, the system folders, then the per-user tool folders (`%APPDATA%\npm`...:
 * lib/shells/windows.ts).
 */
function searchDirs(): string[] {
  const own = (Deno.env.get("PATH") ?? "").split(pathDelimiter).filter((d) =>
    d !== ""
  );
  if (IS_WINDOWS) {
    return [
      ...new Set([...own, ...winSystemDirs(envGet), ...winUserBinDirs(envGet)]),
    ];
  }
  return [...new Set([...own, ...FALLBACK_BIN, ...userBinDirs(homeDir())])];
}

/** `Deno.env.get` (the Windows helpers take a reader). */
function envGet(name: string): string | undefined {
  return Deno.env.get(name);
}

/**
 * The executable for `program`: an absolute path as given, a bare name found in
 * {@linkcode searchDirs}. A relative path is refused (what it is relative to is unclear). On
 * Windows an absolute path is a drive or UNC path (either separator; the answer has `\`), and a
 * name without one of `PATHEXT`'s extensions is tried with each (`.com`, `.exe`, `.bat`, `.cmd`),
 * in each folder.
 */
export async function resolveProgram(
  program: string,
): Promise<string | undefined> {
  if (IS_WINDOWS) {
    const exts = pathExts(Deno.env.get("PATHEXT"));
    for (const candidate of programCandidates(program, searchDirs(), exts)) {
      // With `\` throughout: cmd.exe reads a `/` in a batch file's path as a switch.
      if (await isExecutable(candidate)) return candidate.replaceAll("/", "\\");
    }
    return undefined;
  }
  if (program.includes("/")) {
    return program.startsWith("/") && await isExecutable(program)
      ? program
      : undefined;
  }
  for (const dir of searchDirs()) {
    const candidate = `${dir}/${program}`;
    if (await isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/**
 * The `PATH` a directly started program gets: the app's own, then the program's folder and the
 * search folders. A Finder-launched app's `PATH` is minimal, and an npm-installed tool
 * (`#!/usr/bin/env node`) needs to find `node` next to it or in Homebrew's folder.
 */
export function programPath(file: string): string {
  const dir = IS_WINDOWS
    ? winDirName(file)
    : file.slice(0, file.lastIndexOf("/")) || "/";
  const own = (Deno.env.get("PATH") ?? "").split(pathDelimiter).filter((d) =>
    d !== ""
  );
  return [...new Set([...own, dir, ...searchDirs()])].filter((d) => d !== "")
    .join(pathDelimiter);
}

/** The default shell: `$SHELL`, else `/bin/zsh` (what `spawn` starts without `shell`). */
function defaultShellPath(): string {
  return Deno.env.get("SHELL") || "/bin/zsh";
}

/** How long a Windows shell list is reused (a window restoring its tiles asks once per tile). */
const WINDOWS_SHELLS_MS = 5000;
let windowsShellsCache:
  | { at: number; shells: Promise<Launchables["shells"]> }
  | undefined;

/** This Windows machine's shells, the default first (desktop/win-shells.ts), briefly cached. */
function windowsShells(): Promise<Launchables["shells"]> {
  const now = Date.now();
  if (!windowsShellsCache || now - windowsShellsCache.at > WINDOWS_SHELLS_MS) {
    windowsShellsCache = {
      at: now,
      shells: findWindowsShells(winShellDeps(resolveProgram)),
    };
  }
  return windowsShellsCache.shells;
}

/**
 * Windows: the default shell (what `spawn` starts without `shell`): Windows Terminal's default
 * profile, else the first shell found (PowerShell 7, Windows PowerShell, cmd.exe), else
 * `%ComSpec%`.
 */
async function windowsDefaultShell(): Promise<string> {
  const shells = await windowsShells().catch(() => []);
  return shells.find((s) => s.isDefault)?.path ?? shells[0]?.path ??
    (Deno.env.get("ComSpec") || "C:\\Windows\\System32\\cmd.exe");
}

/** A shell path probed: its real path when it is an executable file. */
async function probeShell(path: string): Promise<ShellProbe> {
  if (!path.startsWith("/") || !(await isExecutable(path))) return { path };
  try {
    return { path, real: await Deno.realPath(path) };
  } catch {
    return { path };
  }
}

/**
 * What the `+` picker can start here: the shells in `/etc/shells` that exist (one per real
 * file, the default marked) and the agent tools found on `PATH` and the user bin folders. On
 * Windows the shells are Windows Terminal's profiles and the probed ones (desktop/win-shells.ts).
 */
export async function findLaunchables(
  etcShells = "/etc/shells",
): Promise<Launchables> {
  let shells: Launchables["shells"];
  if (IS_WINDOWS) {
    shells = await windowsShells().catch((err) => {
      console.error("pty: could not list the shells", err);
      return [];
    });
  } else {
    let text = "";
    try {
      text = await Deno.readTextFile(etcShells);
    } catch { /* no /etc/shells: only the default shell */ }
    const probes = await Promise.all(parseEtcShells(text).map(probeShell));
    shells = buildShells(probes, await probeShell(defaultShellPath()));
  }
  const home = homeDir();
  const found = new Map<string, string>();
  for (const tool of AGENT_TOOLS) {
    const path = await resolveProgram(tool.name) ??
      await inToolDirs(tool.name, tool.dirs ?? [], home);
    if (path) found.set(tool.name, path);
  }
  const helpers: string[] = [];
  for (const name of INSTALL_HELPERS) {
    if (await resolveProgram(name)) helpers.push(name);
  }
  return {
    shells,
    agents: buildAgents(found),
    install: { os: installOs(), helpers },
  };
}

/** `name` in one of a tool's own install folders under `home` (`.opencode/bin`). */
async function inToolDirs(
  name: string,
  dirs: readonly string[],
  home: string | undefined,
): Promise<string | undefined> {
  if (!home || !isAbsolutePath(home)) return undefined;
  for (const dir of dirs) {
    const candidate = joinLike(home, ...dir.split("/"), name);
    if (await isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/** This OS, as the install table keys it. */
function installOs(): InstallOs {
  const os = Deno.build.os;
  return os === "windows" ? "windows" : os === "darwin" ? "darwin" : "linux";
}

// ---------------------------------------------------------------------------------------------
// The install log (`<app support>/install-log.jsonl`)
// ---------------------------------------------------------------------------------------------

/** Where installs are logged (set by the extension's `setup`; none in tests). */
let installLogPath: string | undefined;

/** The longest `result` a log line keeps. */
const MAX_INSTALL_RESULT = 200;

/**
 * Append one install to the log: its time, tool, command and result. Only the table's own
 * commands (lib/install.ts) are logged; anything else is refused.
 */
export async function logInstall(
  entry: Omit<InstallLogEntry, "at">,
  path = installLogPath,
  now = Date.now(),
): Promise<void> {
  if (!installSpec(entry.tool) || !isTableCommand(entry.tool, entry.command)) {
    throw new Error("not an install command from the table");
  }
  if (!path) return;
  const line: InstallLogEntry = {
    at: now,
    tool: entry.tool,
    command: entry.command,
    result: entry.result.slice(0, MAX_INSTALL_RESULT),
  };
  const dir = path.slice(
    0,
    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")),
  );
  if (dir) ensureDir(dir, 0o700);
  let existing = "";
  try {
    existing = await Deno.readTextFile(path);
  } catch { /* first entry */ }
  writeFileAtomic(
    path,
    encoder.encode(`${existing}${JSON.stringify(line)}\n`),
    0o600,
  );
}

/**
 * Whether `path` is a file this user can start: `access(X_OK)` on macOS and Linux; on Windows
 * (no execute bit) an existing file with one of `PATHEXT`'s extensions.
 */
async function isExecutable(path: string): Promise<boolean> {
  try {
    if (!(await Deno.stat(path)).isFile) return false;
  } catch {
    return false;
  }
  if (IS_WINDOWS) return hasPathExt(path, pathExts(Deno.env.get("PATHEXT")));
  return libc().access(cstr(path), X_OK) === 0;
}

// ---------------------------------------------------------------------------------------------
// The runtime's PTY (`Deno.openPty`)
// ---------------------------------------------------------------------------------------------

/** `Deno.openPty`'s options (denext's Deno runtime 3.0.0-denext.12 and later). */
export interface DenoPtyOptions {
  readonly cmd: string;
  readonly args?: string[];
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly clearEnv?: boolean;
  readonly cols: number;
  readonly rows: number;
}

/** How a PTY's program ended (`Deno.CommandStatus`). */
export interface DenoPtyStatus {
  readonly success: boolean;
  readonly code: number;
  readonly signal: string | null;
}

/**
 * What `Deno.Pty.foreground()` answers (runtime 3.0.0-denext.28, Denext 4.22's `ptyInfo`): the
 * process in the terminal's foreground, asked of the OS at each call.
 */
export interface DenoPtyForeground {
  /** The terminal's foreground process group (`null` on Windows, which has none). */
  readonly pgid: number | null;
  /** The process described. */
  readonly pid: number;
  /** Its name. */
  readonly name: string;
  /** Its arguments, the program first (`null` when the OS refuses). */
  readonly argv: string[] | null;
  /** Its working directory (`null` when the OS refuses). */
  readonly cwd: string | null;
}

/** `Deno.Pty`: the program's pid, the master's streams, its size, signals and its end. */
export interface DenoPty {
  readonly pid: number;
  /** The terminal device's path (`null` on Windows), where the runtime tells it (denext.28). */
  readonly ttyName?: string | null;
  /** The terminal's foreground process, where the runtime tells it (denext.28). */
  foreground?(): DenoPtyForeground | null;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly status: Promise<DenoPtyStatus>;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

/** `Deno.openPty`. */
export type OpenPty = (options: DenoPtyOptions) => DenoPty;

/** The runtime's `Deno.openPty`, or `undefined` under a Deno without it (stock Deno). */
export function runtimeOpenPty(): OpenPty | undefined {
  const open = (Deno as unknown as { openPty?: OpenPty }).openPty;
  return typeof open === "function" ? open.bind(Deno) : undefined;
}

/** The signal numbers `PtyExitEvent.signal` reports (the runtime reports names). */
const SIGNAL_NUMBERS: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGSEGV: 11,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
  ...(IS_DARWIN
    ? { SIGBUS: 10, SIGUSR1: 30, SIGUSR2: 31 }
    : { SIGBUS: 7, SIGUSR1: 10, SIGUSR2: 12 }),
};

/** A signal name as its number (an unknown name as 0, still "killed by a signal"). */
function signalNumber(name: string | null): number | null {
  return name === null ? null : SIGNAL_NUMBERS[name] ?? 0;
}

// ---------------------------------------------------------------------------------------------
// The host: every live terminal (exported for tests; the extension below wraps one)
// ---------------------------------------------------------------------------------------------

const FLUSH_MS = 8;
const FLUSH_BYTES = 64 * 1024;
/** After the program exits, how long to wait for the master's last output before closing. */
const EXIT_GRACE_MS = 250;
/** After `kill`, how long before SIGHUP escalates to SIGKILL. */
const KILL_ESCALATE_MS = 3000;

/** Parent-terminal variables a child shell must not inherit (as node-pty's `_sanitizeEnv`). */
const STRIP_ENV = [
  "TMUX",
  "TMUX_PANE",
  "STY",
  "WINDOW",
  "WINDOWID",
  "TERMCAP",
  "COLUMNS",
  "LINES",
];

interface Term {
  id: string;
  pid: number;
  pty: DenoPty;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  shell: string;
  cwd: string;
  owner: string;
  decoder: TextDecoder;
  pending: string[];
  pendingBytes: number;
  flushTimer?: ReturnType<typeof setTimeout>;
  seq: number;
  writeChain: Promise<void>;
  finalized: boolean;
  killTimer?: ReturnType<typeof setTimeout>;
  /** The foreground process group at the last flush (`undefined`: not known yet). */
  fg?: number;
}

/** How the host reports events (the extension passes `ctx.emit`). */
export type PtyEmit = (
  event: "data" | "exit",
  data: PtyDataEvent | PtyExitEvent,
) => void;

/**
 * Observers of the app's terminals: the agent hub (desktop/hub.ts) gives each terminal its socket
 * and environment, mirrors its output and forgets it when it ends. Only the PTY extension's own
 * host is tapped (not the hidden PTYs desktop/ssh.ts runs scp/sftp in). A tap that throws is
 * logged and ignored: the hub must never break a terminal.
 */
export interface PtyTaps {
  /**
   * Before the program starts: extra environment, and arguments put before a program's own (after
   * a final `--` instead for an agent started through `ollama launch`).
   */
  spawning?(
    id: string,
    info: {
      program?: string;
      agent?: string;
      /** Started through `ollama launch` on this model. */
      ollamaModel?: string;
      cwd: string;
      cols: number;
      rows: number;
      /** A sandboxed terminal: its environment goes into the container by name. */
      sandbox?: { alsoOn: readonly string[] };
      /** A Coding tile's login whose sign-in page opens in a web tile (`$BROWSER`). */
      loginBrowser?: boolean;
    },
  ): {
    env?: Record<string, string>;
    /** A folder put first on `PATH`. */
    pathPrepend?: string;
    args?: string[];
  } | undefined;
  /** Output, as the page gets it (decoded, coalesced). */
  data?(id: string, data: string): void;
  /** The terminal's foreground process group changed (a program started or quit). */
  foreground?(id: string): void;
  resized?(id: string, cols: number, rows: number): void;
  /** The terminal ended (or its spawn failed after `spawning`). */
  ended?(id: string): void;
}

let ptyTaps: PtyTaps | undefined;

/** A sandboxed terminal to start (what {@linkcode SandboxProvider.prepare} is asked). */
export interface SandboxRequest {
  /** The window the terminal belongs to (one container per window). */
  owner: string;
  cwd?: string;
  /** A picked shell (host path; its name runs inside). */
  shell?: string;
  /** An agent tool: its command name and arguments. */
  agent?: { name: string; args: string[] };
}

/** How a sandboxed terminal is started: the docker CLI and its `exec` argv. */
export interface SandboxCommand {
  /** The `docker` executable. */
  file: string;
  /** Where the tile starts inside the container (shown to the hub). */
  cwd: string;
  /** Extra addresses for the hub's TCP endpoint (native Linux: the bridge gateway). */
  alsoOn: string[];
  /**
   * The argv after `docker`: `envNames` are passed into the container by name (their values are
   * in docker's own environment); `hubArgs` go before an agent's own arguments.
   */
  argv(envNames: string[], hubArgs: string[]): string[];
}

/** The shared sandbox (desktop/sandbox.ts): starts the window's container on demand. */
export interface SandboxProvider {
  prepare(req: SandboxRequest): Promise<SandboxCommand>;
}

let sandboxProvider: SandboxProvider | undefined;

/** Install (or with `undefined` remove) the {@linkcode SandboxProvider}. */
export function setSandboxProvider(p: SandboxProvider | undefined): void {
  sandboxProvider = p;
}

/** Install (or with `undefined` remove) the {@linkcode PtyTaps} of the extension's host. */
export function setPtyTaps(taps: PtyTaps | undefined): void {
  ptyTaps = taps;
}

/** Call a tap, logging (not throwing) its failure. */
function tap<T>(name: string, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (err) {
    console.error(`pty: ${name} tap failed`, err);
    return undefined;
  }
}

/** Options for {@linkcode PtyHost.spawn}. */
export interface PtySpawnOptions {
  /** Who owns the terminal: the workspace (the extension's host), or a window / a helper's name. */
  owner?: string;
  /**
   * Called with the new terminal's id once it exists, before any of its output can be emitted
   * (the extension registers it for routing and replay there).
   */
  onCreated?: (id: string) => void;
  /**
   * Where the terminal runs: given its id and the options `Deno.openPty` would get, its PTY (the
   * PTY daemon's, desktop/ptyd-client.ts), or `undefined` for this process's `Deno.openPty` (the
   * default).
   */
  open?: (id: string, options: DenoPtyOptions) => Promise<DenoPty | undefined>;
  /** Text shown before the program's own output (a restored shell's dimmed history). */
  prelude?: string;
}

/** What {@linkcode PtyHost.adopt} is told about a terminal that runs already. */
export interface PtyAdoption {
  /** The program (its path), as `spawn` reported it. */
  shell: string;
  cwd: string;
  owner?: string;
  /** What it printed before (it is emitted first). */
  replay?: string;
  /** Called with its id once it is registered, before any of its output is emitted. */
  onCreated?: (id: string) => void;
}

/** Options for a {@linkcode PtyHost}. */
export interface PtyHostOptions {
  /** Report to the module's {@linkcode PtyTaps} (the extension's host only). */
  tapped?: boolean;
  /** `Deno.openPty` (default: the runtime's, looked up at each spawn): a fake one in tests. */
  openPty?: OpenPty;
  /**
   * The foreground process group of the terminal whose program is `pid` ({@linkcode
   * foregroundGroup}; a fake in tests). With it, each `data` event that follows a change of the
   * group says so (`fg`). Without it (the hidden helper PTYs) nothing is looked up.
   */
  foreground?: (pid: number) => number | undefined;
}

/** Every live PTY, the coalescing, and the I/O loops. */
export class PtyHost {
  readonly #terms = new Map<string, Term>();
  #emit: PtyEmit;
  #nextId = 0;
  readonly #tapped: boolean;
  readonly #openPty: OpenPty | undefined;
  readonly #foreground: ((pid: number) => number | undefined) | undefined;

  constructor(emit: PtyEmit, opts: PtyHostOptions = {}) {
    this.#emit = emit;
    this.#tapped = opts.tapped === true;
    this.#openPty = opts.openPty;
    this.#foreground = opts.foreground;
  }

  #taps(): PtyTaps | undefined {
    return this.#tapped ? ptyTaps : undefined;
  }

  /** Replace the event sink (the extension re-binds to the latest handler's `ctx.emit`). */
  setEmit(emit: PtyEmit): void {
    this.#emit = emit;
  }

  /** How many terminals are live. */
  get size(): number {
    return this.#terms.size;
  }

  async spawn(
    args: PtySpawnArgs,
    opts: PtySpawnOptions = {},
  ): Promise<PtySpawnResult> {
    const open = this.#openPty ?? runtimeOpenPty();
    if (!open && !opts.open) {
      throw new DesktopCapError(
        "unsupported",
        "terminals need denext's Deno runtime (Deno.openPty, 3.0.0-denext.12 or later)",
      );
    }

    const home = homeDir() ?? (IS_WINDOWS ? "C:\\" : "/");
    // Windows: the default shell is looked up only when a shell is what starts (it reads
    // Windows Terminal's settings and the registry).
    let shell = args.shell ?? (IS_WINDOWS ? "" : defaultShellPath());
    let file = shell;
    let argv = ["-l"];
    /** Windows: the WSL distro the shell is (`wsl:<distro>`). */
    let wsl: string | undefined;
    let sandboxed: SandboxCommand | undefined;
    if (args.sandbox) {
      sandboxed = await prepareSandbox(args, opts.owner ?? "main");
      file = sandboxed.file;
    } else if (args.program !== undefined) {
      const resolved = await resolveProgram(args.program);
      if (!resolved) {
        throw new DesktopCapError(
          "spawn_failed",
          `program not found: ${args.program}`,
        );
      }
      file = resolved;
      argv = args.args ?? [];
    } else {
      if (IS_WINDOWS) {
        if (shell === "") shell = await windowsDefaultShell();
        file = shell;
        wsl = wslDistroOf(shell);
        if (wsl !== undefined) {
          const exe = await resolveProgram("wsl");
          if (!exe) {
            throw new DesktopCapError("spawn_failed", "WSL is not installed");
          }
          file = exe;
        } else {
          // Each shell's own arguments (no blanket `-l`): lib/shells/windows.ts.
          let cmdInit: string | undefined;
          if (shellFlavor(shell) === "cmd") {
            const candidate = `${home}\\.qutty\\shell\\cmd-autorun.cmd`;
            try {
              if ((await Deno.stat(candidate)).isFile) cmdInit = candidate;
            } catch { /* not installed */ }
          }
          argv = winShellArgs(shell, cmdInit ? { cmdInit } : undefined);
        }
      }
      try {
        if (!(await Deno.stat(file)).isFile) throw new Error();
      } catch {
        throw new DesktopCapError("spawn_failed", "the shell does not exist");
      }
    }
    let cwd = args.cwd ?? home;
    try {
      if (!(await Deno.stat(cwd)).isDirectory) cwd = home;
    } catch {
      cwd = home;
    }
    // A WSL distro starts in the folder's Linux path (`wsl.exe --cd`).
    if (wsl !== undefined) argv = wslArgs(wsl, cwd);

    let env: Record<string, string> = { ...Deno.env.toObject() };
    // (`envKey`: Windows compares variable names without case.)
    for (const k of STRIP_ENV) delete env[envKey(env, k)];
    env = mergeEnv(env, {
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      TERM_PROGRAM: "qutty",
    });
    if (!IS_WINDOWS) {
      env.PWD = cwd;
      env.SHELL ??= shell;
    }
    if (args.program !== undefined || sandboxed) {
      env[envKey(env, "PATH")] = programPath(file);
    }
    // A Finder-launched app has no locale; a UTF-8 one keeps the shell's line editing sane.
    // Not on Windows: its programs take their locale from the system, and a POSIX `LANG` only
    // misleads the ones that read it (Git Bash, WSL through `WSLENV`).
    if (!IS_WINDOWS && !env.LANG && !env.LC_ALL && !env.LC_CTYPE) {
      env.LANG = "en_US.UTF-8";
    }
    // Zero-config Ghostty-style shell integration (OSC 133 + OSC 7) for interactive POSIX shells.
    if (
      !IS_WINDOWS && args.program === undefined && !sandboxed &&
      args.shellAutoInject !== false
    ) {
      const injectRoot = await ensureAutoInjectDir();
      if (injectRoot) {
        const patch = shellAutoInjectEnv(shell, injectRoot, env);
        if (patch) env = mergeEnv(env, patch);
      }
    }

    const id = `pty-${++this.#nextId}`;
    const taps = this.#taps();
    const extra = taps?.spawning
      ? tap("spawning", () =>
        taps.spawning!(id, {
          ...(args.program !== undefined ? { program: file } : {}),
          ...(args.agent !== undefined ? { agent: args.agent } : {}),
          ...(args.ollamaModel !== undefined
            ? { ollamaModel: args.ollamaModel }
            : {}),
          cwd: sandboxed?.cwd ?? cwd,
          cols: args.cols,
          rows: args.rows,
          ...(sandboxed ? { sandbox: { alsoOn: sandboxed.alsoOn } } : {}),
          ...(args.loginBrowser && !sandboxed ? { loginBrowser: true } : {}),
        }))
      : undefined;
    if (args.taskSpaceEnv) {
      env = mergeEnv(env, {
        QUTTY_PORT_OFFSET: args.taskSpaceEnv.QUTTY_PORT_OFFSET,
        QUTTY_WORKTREE_ID: args.taskSpaceEnv.QUTTY_WORKTREE_ID,
        PORT: args.taskSpaceEnv.PORT,
      });
    }
    env = mergeEnv(env, extra?.env ?? {});
    // A WSL tile hands the hub's variables into its distro (lib/hub/wsl.ts).
    if (wsl !== undefined) {
      const key = envKey(env, "WSLENV");
      env[key] = wslEnvValue(env[key], WSL_HUB_ENV.filter((n) => n in env));
    }
    if (sandboxed) {
      argv = sandboxed.argv(
        Object.keys(extra?.env ?? {}),
        args.program !== undefined ? extra?.args ?? [] : [],
      );
    } else if (extra?.pathPrepend) {
      const pathKey = envKey(env, "PATH");
      env[pathKey] = [
        extra.pathPrepend,
        ...(env[pathKey] ?? "").split(pathDelimiter),
      ].filter((d, i, all) => d !== "" && all.indexOf(d) === i).join(
        pathDelimiter,
      );
    }
    if (!sandboxed && args.program !== undefined && extra?.args?.length) {
      // `ollama launch <harness> … -- <args>` hands what follows `--` to the harness.
      argv = args.ollamaModel !== undefined
        ? [...argv, "--", ...extra.args]
        : [...extra.args, ...argv];
    }

    let pty: DenoPty;
    try {
      // A batch file (an npm shim: `codex.cmd`) runs through cmd.exe, which parses its command
      // line by its own rules. The runtime escapes the arguments for it; what cannot be escaped
      // (a line break) is refused here, before anything starts.
      if (IS_WINDOWS && isBatchFile(file)) batchCommandLine(file, argv);
      const options: DenoPtyOptions = {
        cmd: file,
        args: argv,
        cwd,
        env,
        clearEnv: true,
        cols: args.cols,
        rows: args.rows,
      };
      const remote = opts.open ? await opts.open(id, options) : undefined;
      if (!remote && !open) throw new Error("this runtime has no Deno.openPty");
      pty = remote ?? open!(options);
    } catch (err) {
      if (taps?.ended) tap("ended", () => taps.ended!(id));
      // The runtime's message names the path; it stays in the app's log, not the page.
      console.error(`pty: could not start ${file}`, err);
      const why = err instanceof Error && err.name === "PermissionDenied"
        ? " (not executable)"
        : "";
      throw new DesktopCapError(
        "spawn_failed",
        `could not start ${args.program ? "the program" : "the shell"}${why}`,
      );
    }
    // What starts it again: the file, or `wsl:<distro>` (wsl.exe alone would be the default one).
    const started = wsl !== undefined ? shell : file;
    this.#run(id, pty, {
      shell: started,
      cwd,
      ...(opts.owner !== undefined ? { owner: opts.owner } : {}),
      ...(opts.prelude ? { replay: opts.prelude } : {}),
      ...(opts.onCreated ? { onCreated: opts.onCreated } : {}),
    });
    return { id, pid: pty.pid, shell: started, cwd };
  }

  /** Allocate the next unique local terminal id (`pty-N`) for an externally adopted PTY. */
  allocateId(): string {
    return `pty-${++this.#nextId}`;
  }

  /**
   * Take on a terminal that runs already (one the PTY daemon kept from the app's last launch) as
   * terminal `id`: its `replay` is emitted first, then its output and its exit as usual. Later
   * spawns get ids after it.
   */
  adopt(id: string, pty: DenoPty, info: PtyAdoption): void {
    if (this.#terms.has(id)) {
      throw new DesktopCapError("internal", `terminal ${id} exists already`);
    }
    const n = /^pty-(\d+)$/.exec(id)?.[1];
    if (n !== undefined) this.#nextId = Math.max(this.#nextId, Number(n));
    this.#run(id, pty, info);
  }

  /**
   * Forget terminal `id` without ending it (it runs on in the PTY daemon: the quit that keeps the
   * shells). No `exit` is emitted.
   */
  release(id: string): void {
    const t = this.#terms.get(id);
    if (!t || t.finalized) return;
    t.finalized = true;
    if (t.killTimer !== undefined) clearTimeout(t.killTimer);
    if (t.flushTimer !== undefined) clearTimeout(t.flushTimer);
    this.#terms.delete(id);
    (t.pty as { detach?: () => void }).detach?.();
    const taps = this.#taps();
    if (taps?.ended) tap("ended", () => taps.ended!(id));
  }

  /** Register `pty` as terminal `id` and start reading it. */
  #run(id: string, pty: DenoPty, info: PtyAdoption): void {
    const term: Term = {
      id,
      pid: pty.pid,
      pty,
      writer: pty.writable.getWriter(),
      shell: info.shell,
      cwd: info.cwd,
      owner: info.owner ?? "main",
      decoder: new TextDecoder("utf-8"),
      pending: [],
      pendingBytes: 0,
      seq: 0,
      writeChain: Promise.resolve(),
      finalized: false,
    };
    this.#terms.set(id, term);
    if (info.onCreated) info.onCreated(id);
    if (info.replay) this.#push(term, encoder.encode(info.replay));
    const pumped = this.#readLoop(term);
    pty.status.then(
      async (status) => {
        await pumped;
        // A program a signal ended reports exit code 0 and the signal (the runtime's code is
        // 128 + the signal, as a shell's `$?`).
        const sig = signalNumber(status.signal);
        this.#finalize(term, {
          exitCode: sig === null ? status.code : 0,
          signal: sig,
        });
      },
      async () => {
        await pumped;
        this.#finalize(term, { exitCode: -1, signal: null });
      },
    );
  }

  /** Whether terminal `id` runs in the PTY daemon (its PTY can be let go and kept). */
  isRemote(id: string): boolean {
    const t = this.#terms.get(id);
    return t !== undefined && !t.finalized &&
      typeof (t.pty as { detach?: unknown }).detach === "function";
  }

  /** Terminal `id`'s pid (and the program, and where it started), while it is known. */
  describe(
    id: string,
  ): { pid: number; shell: string; cwd: string } | undefined {
    const t = this.#terms.get(id);
    return t ? { pid: t.pid, shell: t.shell, cwd: t.cwd } : undefined;
  }

  /**
   * Write input to the shell. Text is UTF-8 encoded; `binary` data (xterm's `onBinary`: legacy
   * X10/normal mouse reports, whose coordinates are raw bytes) is written one byte per char.
   */
  async write(id: string, data: string, binary = false): Promise<void> {
    const t = this.#get(id);
    const bytes = binary
      ? Uint8Array.from(data, (ch) => ch.charCodeAt(0) & 0xff)
      : encoder.encode(data);
    if (bytes.length === 0 || t.finalized) return;
    // Ordered: each write waits for the previous one (the stream also waits out a full kernel
    // buffer, a large paste).
    t.writeChain = t.writeChain.then(() => t.writer.write(bytes)).catch(
      () => {},
    );
    await t.writeChain;
  }

  resize(id: string, cols: number, rows: number): void {
    const t = this.#get(id);
    if (t.finalized) return;
    try {
      t.pty.resize(cols, rows);
    } catch { /* the pty went away */ }
    const taps = this.#taps();
    if (taps?.resized) tap("resized", () => taps.resized!(id, cols, rows));
  }

  /**
   * End terminal `id`: SIGHUP (what a closing terminal sends), then SIGKILL if it is still there
   * after {@linkcode KILL_ESCALATE_MS}. On Windows the first kill already ends the whole process
   * tree ({@linkcode ptySignal}), so nothing is escalated.
   */
  kill(id: string): void {
    const t = this.#terms.get(id);
    if (!t || t.finalized) return;
    signal(t, "SIGHUP");
    if (!IS_WINDOWS && t.killTimer === undefined) {
      t.killTimer = setTimeout(() => {
        if (!t.finalized) signal(t, "SIGKILL");
      }, KILL_ESCALATE_MS);
      Deno.unrefTimer(t.killTimer as unknown as number);
    }
  }

  async info(id: string): Promise<PtyInfo> {
    const t = this.#get(id);
    const runtime = runtimeForeground(t.pty);
    if (runtime !== undefined) {
      return ptyInfoFromForeground(id, t.pid, t.shell, runtime, t.pty.ttyName);
    }
    // A daemon terminal (desktop/ptyd-client.ts `RemotePty`): the daemon's runtime answers
    // (its `info` op), as this one's does for the app's own terminals.
    const remote = await remoteForeground(t.pty);
    if (remote !== undefined) {
      return ptyInfoFromForeground(id, t.pid, t.shell, remote.fg, remote.tty);
    }
    // Windows has nothing else to ask: the shell is what is known.
    if (IS_WINDOWS) return ptyInfoFromForeground(id, t.pid, t.shell, null);
    // An older runtime (here, or in the daemon), or a daemon from before `info`: ask the OS.
    const fg = await foregroundOf(t.pid);
    // No foreground process group yet (the shell is still starting): the shell is what runs.
    // Linux reports argv[0] ("/bin/sh", or "-zsh" for a login shell); macOS the bare name.
    const process = processName(fg?.process || t.shell);
    const cwd = (fg ? await processCwd(fg.pid) : undefined) ??
      await processCwd(t.pid);
    return { id, pid: t.pid, process, ...(cwd ? { cwd } : {}) };
  }

  /**
   * Terminal `id`'s foreground process: its name and first arguments (the hub's agent detection,
   * desktop/hub.ts), or `undefined` (none yet, ended, or the OS will not say).
   */
  async foreground(
    id: string,
  ): Promise<{ name: string; argv?: string[] } | undefined> {
    const t = this.#terms.get(id);
    if (!t || t.finalized) return undefined;
    if (IS_WINDOWS) {
      // No /proc and no libc: the runtime's own answer (the daemon's for its terminals).
      const told = runtimeForeground(t.pty) ??
        (await remoteForeground(t.pty))?.fg;
      if (!told) return undefined;
      return {
        name: processName(told.name),
        ...(told.argv && told.argv.length > 0
          ? { argv: told.argv.slice(0, ARGV_KEPT) }
          : {}),
      };
    }
    const fg = await foregroundOf(t.pid);
    if (!fg) return undefined;
    const argv = await processArgv(fg.pid);
    return { name: fg.process, ...(argv ? { argv } : {}) };
  }

  /** Whether terminal `id` is still running (not ended, not unknown). */
  isRunning(id: string): boolean {
    const t = this.#terms.get(id);
    return t !== undefined && !t.finalized;
  }

  /** Kill the terminals a window owns (its page reloaded or navigated away). */
  killOwnedBy(owner: string): void {
    for (const t of this.#terms.values()) {
      if (t.owner === owner) this.kill(t.id);
    }
  }

  /** Synchronous teardown for process exit: hang up every shell (the exit closes the masters). */
  killAllNow(): void {
    for (const t of this.#terms.values()) {
      signal(t, "SIGHUP");
      t.finalized = true;
      if (t.killTimer !== undefined) clearTimeout(t.killTimer);
      if (t.flushTimer !== undefined) clearTimeout(t.flushTimer);
      const taps = this.#taps();
      if (taps?.ended) tap("ended", () => taps.ended!(t.id));
    }
    this.#terms.clear();
  }

  /** Graceful teardown (tests): kill every terminal and wait for their `exit`. */
  async dispose(timeoutMs = 5000): Promise<void> {
    const ids = [...this.#terms.keys()];
    for (const id of ids) this.kill(id);
    const deadline = Date.now() + timeoutMs;
    while (this.#terms.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    if (this.#terms.size > 0) this.killAllNow();
  }

  #get(id: string): Term {
    const t = this.#terms.get(id);
    if (!t) {
      throw new DesktopCapError("not_found", "no such terminal", {
        status: 404,
      });
    }
    return t;
  }

  /**
   * Read the master until it ends. A background job can hold the PTY open after the program
   * exits: reading stops a little after the exit.
   */
  async #readLoop(t: Term): Promise<void> {
    const reader = t.pty.readable.getReader();
    let finished = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const exited = new Promise<"exited">((resolve) => {
      const later = () => {
        if (!finished) {
          grace = setTimeout(() => resolve("exited"), EXIT_GRACE_MS);
        }
      };
      t.pty.status.then(later, later);
    });
    try {
      for (;;) {
        const next = await Promise.race([reader.read(), exited]);
        if (next === "exited") {
          reader.cancel().catch(() => {});
          break;
        }
        if (next.done) break;
        this.#push(t, next.value);
      }
    } catch {
      /* the PTY closed */
    } finally {
      finished = true;
      clearTimeout(grace);
    }
  }

  #push(t: Term, bytes: Uint8Array): void {
    if (t.finalized) return;
    const text = t.decoder.decode(bytes, { stream: true });
    if (text) t.pending.push(text);
    t.pendingBytes += bytes.length;
    if (t.pendingBytes >= FLUSH_BYTES) this.#flush(t);
    else if (t.flushTimer === undefined) {
      t.flushTimer = setTimeout(() => this.#flush(t), FLUSH_MS);
    }
  }

  #flush(t: Term): void {
    if (t.flushTimer !== undefined) {
      clearTimeout(t.flushTimer);
      t.flushTimer = undefined;
    }
    t.pendingBytes = 0;
    if (t.pending.length === 0) return;
    const data = t.pending.join("");
    t.pending = [];
    const taps = this.#taps();
    if (taps?.data) tap("data", () => taps.data!(t.id, data));
    // A program that quits back to its shell is followed by the shell's prompt: output that
    // finds another foreground group tells the page at once (the tile's title follows),
    // with or without the shell's OSC 133 marks. One cheap OS query per flush.
    let fg: number | undefined;
    if (this.#foreground && !t.finalized) {
      const now = this.#foreground(t.pid);
      if (now !== undefined && now !== t.fg) {
        if (t.fg !== undefined) fg = now;
        t.fg = now;
        // The hub's screen detection looks the new foreground process up (desktop/hub.ts).
        if (taps?.foreground) tap("foreground", () => taps.foreground!(t.id));
      }
    }
    this.#safeEmit("data", {
      id: t.id,
      seq: ++t.seq,
      data,
      ...(fg !== undefined ? { fg } : {}),
    });
  }

  /** The program ended and its output is read: the last output, then the `exit`. */
  #finalize(
    t: Term,
    exit: { exitCode: number; signal: number | null },
  ): void {
    if (t.finalized) return;
    const tail = t.decoder.decode();
    if (tail) t.pending.push(tail);
    this.#flush(t);
    t.finalized = true;
    if (t.killTimer !== undefined) clearTimeout(t.killTimer);
    t.writer.close().catch(() => {});
    this.#terms.delete(t.id);
    const taps = this.#taps();
    if (taps?.ended) tap("ended", () => taps.ended!(t.id));
    this.#safeEmit("exit", {
      id: t.id,
      exitCode: exit.exitCode,
      signal: exit.signal,
    });
  }

  #safeEmit(event: "data" | "exit", data: PtyDataEvent | PtyExitEvent): void {
    try {
      this.#emit(event, data);
    } catch (err) {
      console.error("pty: emit failed", err);
    }
  }
}

/**
 * The signal a terminal's program is really sent for `name`. Windows has no signals: the
 * runtime ends the terminal's whole process tree for any of them, and knows only a few names
 * (`SIGHUP` is not one), so every kill there is `SIGKILL`.
 */
export function ptySignal(name: string, windows: boolean = IS_WINDOWS): string {
  return windows ? "SIGKILL" : name;
}

/** Send `name` to a terminal's program (it may have ended meanwhile). */
function signal(t: Term, name: string): void {
  try {
    t.pty.kill(ptySignal(name));
  } catch { /* gone */ }
}

/**
 * A process's name as the page shows it: the path's last segment; a login shell's leading `-`
 * dropped (macOS, Linux); on Windows without `.exe` (`pwsh`), and `wsl` for a `wsl:<distro>`.
 */
function processName(name: string, windows: boolean = IS_WINDOWS): string {
  if (windows) {
    return wslDistroOf(name) !== undefined ? "wsl" : winProgramName(name);
  }
  return name.slice(name.lastIndexOf("/") + 1).replace(/^-/, "");
}

/**
 * A daemon terminal's foreground process, asked of the daemon (desktop/ptyd-client.ts
 * `RemotePty.foregroundInfo`): `undefined` for a terminal of this process, and when the daemon
 * cannot tell.
 */
async function remoteForeground(
  pty: DenoPty,
): Promise<{ fg: DenoPtyForeground | null; tty?: string } | undefined> {
  const ask = (pty as {
    foregroundInfo?: () => Promise<
      { fg: DenoPtyForeground | null; tty?: string } | undefined
    >;
  }).foregroundInfo;
  if (typeof ask !== "function") return undefined;
  try {
    return await ask.call(pty);
  } catch {
    return undefined;
  }
}

/**
 * The runtime's own answer about `pty`'s foreground process (`Deno.Pty.foreground()`, runtime
 * 3.0.0-denext.28: macOS, Linux and Windows; the call Denext 4.22's `ptyInfo` is built on):
 * `undefined` where the runtime has no such call (then {@linkcode foregroundOf} asks the OS),
 * `null` when it has one but nothing could be told (or it threw).
 */
export function runtimeForeground(
  pty: Pick<DenoPty, "foreground">,
): DenoPtyForeground | null | undefined {
  if (typeof pty.foreground !== "function") return undefined;
  try {
    const fg = pty.foreground();
    return fg !== null && typeof fg === "object" ? fg : null;
  } catch {
    return null;
  }
}

/**
 * `info` from the runtime's {@linkcode DenoPtyForeground} (`null`: none yet, the shell is still
 * starting, so the shell is what runs). The name is reduced as {@linkcode PtyHost.info} does for
 * the OS readers (a path's last segment, a login shell's leading `-` dropped; on Windows the
 * `.exe` dropped, `windows` says which); a field the OS refused is left out.
 */
export function ptyInfoFromForeground(
  id: string,
  pid: number,
  shell: string,
  fg: DenoPtyForeground | null,
  ttyName?: string | null,
  windows: boolean = IS_WINDOWS,
): PtyInfo {
  return {
    id,
    pid,
    process: processName(fg?.name || shell, windows),
    ...(fg?.cwd ? { cwd: fg.cwd } : {}),
    ...(fg?.argv && fg.argv.length > 0 ? { argv: fg.argv } : {}),
    ...(typeof ttyName === "string" && ttyName !== "" ? { tty: ttyName } : {}),
  };
}

/**
 * The foreground process of the terminal whose program is `pid`: its process group's leader and
 * name, or `undefined` while there is none (the shell is still starting) or the OS will not say.
 * The fallback where the runtime's `Deno.Pty` has no `foreground()` ({@linkcode
 * runtimeForeground}), and for the daemon's terminals, which the app reaches by pid only.
 */
async function foregroundOf(
  pid: number,
): Promise<{ pid: number; process: string } | undefined> {
  if (IS_WINDOWS) return undefined;
  try {
    if (IS_DARWIN) {
      const shell = bsdInfo(pid);
      if (!shell || shell.tpgid <= 0) return undefined;
      const fg = bsdInfo(shell.tpgid);
      return fg ? { pid: shell.tpgid, process: fg.name } : undefined;
    }
    const tpgid = statTpgid(await Deno.readTextFile(`/proc/${pid}/stat`));
    if (!Number.isInteger(tpgid) || tpgid <= 0) return undefined;
    const comm = (await Deno.readTextFile(`/proc/${tpgid}/comm`)).trim();
    return { pid: tpgid, process: comm };
  } catch {
    return undefined;
  }
}

/** How many of a process's arguments {@linkcode processArgv} keeps (enough to see a script). */
const ARGV_KEPT = 3;
/** `sysctl` names: `CTL_KERN`, `KERN_ARGMAX`, `KERN_PROCARGS2` (`<sys/sysctl.h>`). */
const CTL_KERN = 1;
const KERN_ARGMAX = 8;
const KERN_PROCARGS2 = 49;
let argMax: number | undefined;

/**
 * The first arguments of process `pid` (`["node", "/opt/homebrew/bin/gemini"]`: a CLI that runs
 * as a script is its interpreter to the OS), best-effort: `/proc/<pid>/cmdline` on Linux,
 * `sysctl(KERN_PROCARGS2)` on macOS.
 */
async function processArgv(pid: number): Promise<string[] | undefined> {
  if (IS_WINDOWS) return undefined;
  try {
    if (IS_DARWIN) return darwinArgv(pid);
    const args = (await Deno.readTextFile(`/proc/${pid}/cmdline`)).split("\0");
    if (args.at(-1) === "") args.pop();
    return args.length > 0 ? args.slice(0, ARGV_KEPT) : undefined;
  } catch {
    return undefined;
  }
}

/** `KERN_PROCARGS2`: `argc` (i32), the executable's path, NUL padding, then the arguments. */
function darwinArgv(pid: number): string[] | undefined {
  const c = darwinLibc();
  if (argMax === undefined) {
    const out = new Int32Array(1);
    const len = new BigUint64Array([4n]);
    const mib = new Int32Array([CTL_KERN, KERN_ARGMAX]);
    if (c.sysctl(mib, 2, out, len, null, 0n) !== 0 || out[0] <= 0) {
      return undefined;
    }
    argMax = out[0];
  }
  const buf = new Uint8Array(argMax);
  const len = new BigUint64Array([BigInt(argMax)]);
  const mib = new Int32Array([CTL_KERN, KERN_PROCARGS2, pid]);
  if (c.sysctl(mib, 3, buf, len, null, 0n) !== 0) return undefined;
  const n = Math.min(Number(len[0]), buf.length);
  if (n < 4) return undefined;
  const argc = new DataView(buf.buffer).getInt32(0, true);
  let i = 4;
  while (i < n && buf[i] !== 0) i++;
  while (i < n && buf[i] === 0) i++;
  const decoder = new TextDecoder();
  const args: string[] = [];
  while (args.length < Math.min(argc, ARGV_KEPT) && i < n) {
    const end = buf.indexOf(0, i);
    const stop = end < 0 || end > n ? n : end;
    args.push(decoder.decode(buf.subarray(i, stop)));
    i = stop + 1;
  }
  return args;
}

/**
 * The foreground process group of the terminal whose program is `pid`, or `undefined` (none yet,
 * the program is gone, or the OS will not say). Synchronous and cheap: one `proc_pidinfo` on
 * macOS, one read of `/proc/<pid>/stat` on Linux. The PTY extension's host checks it as output
 * flushes ({@linkcode PtyHostOptions.foreground}). Always `undefined` on Windows, which has no
 * process groups of this kind and no cheap query for one: a `data` event never carries `fg`
 * there.
 */
export function foregroundGroup(pid: number): number | undefined {
  if (IS_WINDOWS) return undefined;
  try {
    const tpgid = IS_DARWIN
      ? bsdInfo(pid)?.tpgid
      : statTpgid(Deno.readTextFileSync(`/proc/${pid}/stat`));
    return tpgid !== undefined && Number.isInteger(tpgid) && tpgid > 0
      ? tpgid
      : undefined;
  } catch {
    return undefined;
  }
}

/** The `tpgid` field of a `/proc/<pid>/stat` line (`pid (comm) state ppid pgrp session tty tpgid`). */
function statTpgid(stat: string): number {
  // comm may hold spaces and parens: the fields after it start past the last ")".
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[5]);
}

/** macOS `proc_pidinfo(PROC_PIDTBSDINFO)`: a process's name and its terminal's foreground group. */
function bsdInfo(pid: number): { name: string; tpgid: number } | undefined {
  const buf = new Uint8Array(BSDINFO_SIZE);
  const n = darwinLibc().proc_pidinfo(
    pid,
    PROC_PIDTBSDINFO,
    0n,
    buf,
    buf.length,
  );
  if (n < BSDINFO_SIZE) return undefined;
  const text = (from: number, len: number) => {
    const bytes = buf.subarray(from, from + len);
    const end = bytes.indexOf(0);
    return new TextDecoder().decode(
      bytes.subarray(0, end < 0 ? len : end),
    );
  };
  // `pbi_name` is the longer name (32 bytes); `pbi_comm` (16) when it is empty.
  const name = text(64, 32) || text(48, 16);
  return { name, tpgid: new DataView(buf.buffer).getUint32(112, true) };
}

/** A process's working directory, best-effort (macOS: proc_pidinfo; Linux: /proc). */
async function processCwd(pid: number): Promise<string | undefined> {
  if (IS_WINDOWS) return undefined;
  try {
    if (IS_DARWIN) {
      const buf = new Uint8Array(VNODEPATHINFO_SIZE);
      const n = darwinLibc().proc_pidinfo(
        pid,
        PROC_PIDVNODEPATHINFO,
        0n,
        buf,
        buf.length,
      );
      if (n <= 0) return undefined;
      const path = buf.subarray(VNODE_INFO_SIZE, VNODE_INFO_SIZE + MAXPATHLEN);
      const end = path.indexOf(0);
      const s = new TextDecoder().decode(
        path.subarray(0, end < 0 ? path.length : end),
      );
      return s || undefined;
    }
    return await Deno.readLink(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// The extension
// ---------------------------------------------------------------------------------------------

const SESSIONS = Symbol.for("qutty.terminalSessions");

/**
 * The app's terminals (made on first use; the extension's `setup` connects them). On `globalThis`,
 * like the workspace registry, so desktop.ts (the detach self-test) reaches the same one.
 */
export function terminalSessions(): TerminalSessions {
  const g = globalThis as Record<symbol, TerminalSessions | undefined>;
  let s = g[SESSIONS];
  if (!s) {
    s = g[SESSIONS] = new TerminalSessions({
      workspaces,
      host: (emit) =>
        new PtyHost(emit, { tapped: true, foreground: foregroundGroup }),
    });
    const host = s.host;
    globalThis.addEventListener("unload", () => host.killAllNow());
  }
  return s;
}

/** The calling window (`"main"` for a page that cannot say). */
const callerOf = (ctx: { windowId?: string }) => ({
  id: ctx.windowId ?? "main",
});

/** Ask the {@linkcode SandboxProvider} for a sandboxed terminal's command (a clear error otherwise). */
async function prepareSandbox(
  args: PtySpawnArgs,
  owner: string,
): Promise<SandboxCommand> {
  if (!sandboxProvider) {
    throw new DesktopCapError("spawn_failed", "the sandbox is not available");
  }
  try {
    return await sandboxProvider.prepare({
      owner,
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      ...(args.shell !== undefined ? { shell: args.shell } : {}),
      ...(args.program !== undefined
        ? {
          agent: {
            name: args.agent ?? args.program.replace(/^.*\//, ""),
            args: args.args ?? [],
          },
        }
        : {}),
    });
  } catch (e) {
    throw new DesktopCapError(
      "spawn_failed",
      `the sandbox did not start: ${
        e instanceof Error ? e.message : String(e)
      }`,
    );
  }
}

/** Type into one of the app's terminals (the agent hub's `write_tile`). */
export async function writeTerminal(id: string, data: string): Promise<void> {
  await terminalSessions().host.write(id, data);
}

/** How long the PTY self-test waits for the shell to answer. */
const SELFTEST_TIMEOUT_MS = 20_000;

/**
 * `QUTTY_PTY_SELFTEST=1`: a check of the packaged app's terminal path without the UI. It checks
 * the runtime has `Deno.openPty`, starts the default login shell through a {@linkcode PtyHost} (as
 * a tile does), waits for its prompt, has it compute `$((6*7))`, logs `pty self-test: OK` and exits
 * the app (1 on failure). Run it under a temporary `HOME` so the user's own app folder and shell
 * history are untouched.
 */
async function ptySelfTest(): Promise<void> {
  const log = (m: string) => console.error(`pty self-test: ${m}`);
  if (!runtimeOpenPty()) throw new Error("the runtime has no Deno.openPty");
  log(`Deno.openPty on Deno ${Deno.version.deno}`);
  let output = "";
  let exited: PtyExitEvent | undefined;
  const pty = new PtyHost((event, data) => {
    if (event === "data") output += (data as PtyDataEvent).data;
    else exited = data as PtyExitEvent;
  });
  const started = await pty.spawn({ cols: 80, rows: 24 }, {
    owner: "selftest",
  });
  log(`spawned ${started.shell} (pid ${started.pid}) in ${started.cwd}`);
  const deadline = Date.now() + SELFTEST_TIMEOUT_MS;
  const until = async (done: () => boolean, what: string) => {
    while (!done()) {
      if (exited) {
        throw new Error(`the shell exited: ${JSON.stringify(exited)}`);
      }
      if (Date.now() > deadline) throw new Error(`no ${what} in time`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  await until(() => output.length > 0, "prompt");
  await new Promise((r) => setTimeout(r, 300));
  log(`prompt ${JSON.stringify(output.slice(-120))}`);
  // The answer, not the echo of the line typed, proves the shell ran it (in the shell's own
  // syntax: PowerShell or cmd.exe on Windows).
  await pty.write(
    started.id,
    `${computeLine(shellFlavor(started.shell), "QUTTY_PTY_", 6, 7)}\r`,
  );
  await until(() => output.includes("QUTTY_PTY_42"), "answer");
  log("shell answered QUTTY_PTY_42");
  pty.killAllNow();
  log("OK");
}

const configEnsureInput = objectSchema<{ starter: string }>((v, issues) => ({
  starter: str(v, "starter", issues, 256 * 1024),
}));

function sshTargetField(
  v: Record<string, unknown>,
  issues: Issue[],
): SshTarget {
  const raw = v.target;
  if (typeof raw !== "object" || raw === null) {
    issues.push({ message: "target must be an object", path: ["target"] });
    return { host: "" };
  }
  const t = raw as Record<string, unknown>;
  let target: SshTarget;
  if (typeof t.alias === "string" && t.alias.trim()) {
    target = { alias: t.alias.trim() };
  } else {
    const host = typeof t.host === "string" ? t.host.trim() : "";
    const user = typeof t.user === "string" && t.user.trim()
      ? t.user.trim()
      : undefined;
    const port = typeof t.port === "number" && Number.isInteger(t.port)
      ? t.port
      : undefined;
    target = {
      host,
      ...(user ? { user } : {}),
      ...(port !== undefined ? { port } : {}),
    };
  }
  const err = targetProblem(target);
  if (err) issues.push({ message: err, path: ["target"] });
  return target;
}

const remoteProbeInput = objectSchema<{ target: SshTarget }>((v, issues) => ({
  target: sshTargetField(v, issues),
}));

const remoteTakeoverInput = objectSchema<{
  target: SshTarget;
  sessionId: string;
  socketPath: string;
  mode: PtydAttachMode;
  cols: number;
  rows: number;
  pid?: number;
}>((v, issues) => {
  const mode = v.mode === "watch" ? "watch" : "takeover";
  const pid = typeof v.pid === "number" && Number.isInteger(v.pid) && v.pid > 0
    ? v.pid
    : undefined;
  return {
    target: sshTargetField(v, issues),
    sessionId: str(v, "sessionId", issues, 128),
    socketPath: str(v, "socketPath", issues, 512),
    mode,
    cols: dim(v, "cols", issues),
    rows: dim(v, "rows", issues),
    ...(pid !== undefined ? { pid } : {}),
  };
});

const remoteSpawnInput = objectSchema<{
  target: SshTarget;
  socketPath: string;
  cols: number;
  rows: number;
  cwd?: string;
  shell?: string;
}>((v, issues) => ({
  target: sshTargetField(v, issues),
  socketPath: str(v, "socketPath", issues, 512),
  cols: dim(v, "cols", issues),
  rows: dim(v, "rows", issues),
  ...(optStr(v, "cwd", issues, 1024) !== undefined
    ? { cwd: v.cwd as string }
    : {}),
  ...(optStr(v, "shell", issues, 512) !== undefined
    ? { shell: v.shell as string }
    : {}),
}));

const remoteKillInput = objectSchema<{
  target: SshTarget;
  socketPath: string;
  sessionId: string;
}>((v, issues) => ({
  target: sshTargetField(v, issues),
  socketPath: str(v, "socketPath", issues, 512),
  sessionId: str(v, "sessionId", issues, 128),
}));

export default defineDesktopExtension({
  name: "pty",
  events: ["data", "exit", "configChanged"],
  setup: (h: DesktopExtensionHost) => {
    const sessions = terminalSessions();
    sessions.connect(h);
    const stopConfigWatch = startConfigWatcher((snap) => {
      h.emit("configChanged", snap);
    });
    globalThis.addEventListener("unload", () => stopConfigWatch());
    if (h.appSupportDir) {
      installLogPath = `${h.appSupportDir}/install-log.jsonl`;
    }
    // The shells kept by the last quit come back, and new tiles' shells run in the PTY daemon
    // (desktop/kept-shells.ts). Only in the app (a test's host has no app-support folder).
    if (h.appSupportDir) {
      const keeper = shellKeeper();
      void keeper.start(desktopKeeperDeps(sessions, workspaces, {
        appSupportDir: h.appSupportDir,
        confirm: (o) => h.confirm(o),
      }));
      // A clean exit removes the live session record; a crash or power loss leaves it for the
      // next launch to restore from.
      globalThis.addEventListener("unload", () => keeper.cleanExit());
      if (Deno.env.get("QUTTY_PTY_SELFTEST") === "persist") {
        runSelfTest("persist", () => persistSelfTest(sessions, keeper));
      }
    }
    // (`QUTTY_PTY_SELFTEST=detach`, the detach / reattach check, runs from desktop.ts: it needs
    // the app's windows.)
    if (Deno.env.get("QUTTY_PTY_SELFTEST") !== "1") return;
    console.error("pty self-test: starts in 4 s");
    // Once the app is up (the window), as a tile's shell would start.
    setTimeout(() =>
      ptySelfTest().then(
        () => Deno.exit(0),
        (e) => {
          console.error(`pty self-test: FAILED: ${e?.message ?? e}`);
          Deno.exit(1);
        },
      ), 4000);
  },
  // No `onPageLoad` kill: a reloaded page attaches its workspace's terminals again
  // (desktop/session.ts), as a reopened window does.
  methods: {
    spawn: {
      input: spawnInput,
      handler: async (args: unknown, ctx): Promise<PtySpawnResult> => {
        return await terminalSessions().spawn(
          args as PtySpawnArgs,
          callerOf(ctx),
        );
      },
    },
    write: {
      input: writeInput,
      handler: async (args: unknown, ctx): Promise<void> => {
        const { id, data, binary } = args as {
          id: string;
          data: string;
          binary?: boolean;
        };
        await terminalSessions().write(
          id,
          data,
          binary === true,
          callerOf(ctx),
        );
      },
    },
    resize: {
      input: resizeInput,
      handler: (args: unknown, ctx): void => {
        const { id, cols, rows } = args as {
          id: string;
          cols: number;
          rows: number;
        };
        terminalSessions().resize(id, cols, rows, callerOf(ctx));
      },
    },
    kill: {
      input: idInput,
      // The tile closed: the terminal is killed (if it still runs) and forgotten.
      handler: (args: unknown, ctx): void => {
        terminalSessions().kill((args as { id: string }).id, callerOf(ctx));
      },
    },
    info: {
      input: idInput,
      handler: async (args: unknown, ctx): Promise<PtyInfo> => {
        return await terminalSessions().info(
          (args as { id: string }).id,
          callerOf(ctx),
        );
      },
    },
    // What the `+` picker offers: installed shells and agent tools (lib/launcher.ts).
    launchables: {
      input: emptyInput,
      handler: (): Promise<Launchables> => findLaunchables(),
    },
    // One install from the `+` menu (lib/install.ts), for the install log.
    installLog: {
      input: installLogInput,
      handler: (args: unknown): Promise<void> =>
        logInstall(args as Omit<InstallLogEntry, "at">),
    },
    // The user's macOS key bindings (~/Library/KeyBindings/DefaultKeyBinding.dict), which the
    // terminal honors the way native text fields do (lib/key-bindings.ts). null when absent.
    keyBindings: {
      input: emptyInput,
      handler: async (): Promise<string | null> => {
        const home = homeDir();
        if (!IS_DARWIN || !home) return null;
        try {
          return await Deno.readTextFile(
            `${home}/Library/KeyBindings/DefaultKeyBinding.dict`,
          );
        } catch {
          return null;
        }
      },
    },
    // Ghostty-style plain-text config (`~/.config/qutty/config`): read & ensure starter file.
    configRead: {
      input: emptyInput,
      handler: (): Promise<ConfigFileSnapshot> => readConfigFile(),
    },
    configEnsure: {
      input: configEnsureInput,
      handler: (args: unknown): Promise<ConfigFileSnapshot> =>
        ensureConfigFile((args as { starter: string }).starter),
    },
    // Remote machine live `ptyd` / `tmux` / `screen` session discovery & process takeover (#221).
    remoteProbe: {
      input: remoteProbeInput,
      handler: (args: unknown): Promise<RemoteHostProbeResult> =>
        probeRemoteHost((args as { target: SshTarget }).target),
    },
    remoteTakeover: {
      input: remoteTakeoverInput,
      handler: async (args: unknown, ctx): Promise<PtySpawnResult> => {
        const a = args as {
          target: SshTarget;
          sessionId: string;
          socketPath: string;
          mode: PtydAttachMode;
          cols: number;
          rows: number;
          pid?: number;
        };
        const attached = await attachRemotePtydSession(a);
        return terminalSessions().attachExternal(
          callerOf(ctx),
          attached.pty,
          {
            shell: attached.command ?? "ptyd",
            cwd: attached.cwd,
            cols: a.cols,
            rows: a.rows,
          },
          attached.replay,
        );
      },
    },
    remoteSpawn: {
      input: remoteSpawnInput,
      handler: async (args: unknown, ctx): Promise<PtySpawnResult> => {
        const a = args as {
          target: SshTarget;
          socketPath: string;
          cols: number;
          rows: number;
          cwd?: string;
          shell?: string;
        };
        const spawned = await spawnRemotePtydSession(a);
        return terminalSessions().attachExternal(
          callerOf(ctx),
          spawned.pty,
          {
            shell: spawned.shell,
            cwd: spawned.cwd,
            cols: a.cols,
            rows: a.rows,
          },
        );
      },
    },
    remoteKill: {
      input: remoteKillInput,
      handler: async (args: unknown): Promise<{ ok: boolean }> => {
        const a = args as {
          target: SshTarget;
          socketPath: string;
          sessionId: string;
        };
        return { ok: await killRemotePtydSession(a) };
      },
    },
  },
});
