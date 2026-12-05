/**
 * The shared Docker sandbox on Windows, with Docker Desktop (Linux containers): the pure rules
 * desktop/sandbox.ts and lib/sandbox/docker.ts apply there. Kept OS-independent so a Mac runs
 * the tests too.
 *
 * - **Docker.** `docker.exe` on `PATH`, else Docker Desktop's install folders
 *   ({@linkcode windowsDockerCandidates}). `docker info` says whether the engine runs and in
 *   which mode ({@linkcode windowsDockerState}): Linux containers are required, so Windows
 *   containers mode is refused with how to switch.
 * - **Bind mounts.** `-v <source>:<target>[:ro]`, which Docker Desktop's CLI accepts with a drive
 *   path (`C:\Users\Jane Doe\proj:/mnt/c/Users/Jane Doe/proj`): no shell, so a space needs no
 *   quoting. The project is at its own path in WSL's form ({@linkcode windowsProjectDir}), as
 *   macOS mounts it at its host path; the hub's Linux files at {@linkcode SANDBOX_HUB_DIR}.
 *   A project inside WSL (`\\wsl$\<distro>\…`, `\\wsl.localhost\<distro>\…`) cannot be mounted by
 *   `docker.exe`; its container is created by the docker CLI inside that distro (Docker
 *   Desktop's WSL integration, the same engine) with the distro's own path, and the other mounts
 *   as `/mnt/<drive>/…`. Network shares (other UNC paths) are refused with a message.
 * - **User.** No uid/gid on Windows. A drive project's tiles run as root, as on macOS: Docker
 *   Desktop's file sharing gives files made in the mount to the Windows user whatever the uid. A
 *   WSL project's ext4 keeps the uid, so its tiles run as the distro's default user's ids
 *   (`id -u`/`id -g` there; {@linkcode WSL_DEFAULT_USER} when that cannot be asked).
 * - **The hub.** `QUTTY_HUB=host.docker.internal:<port>`: Docker Desktop forwards the name to the
 *   Windows host's loopback, where the hub listens on 127.0.0.1 only (desktop/hub.ts). The hub's
 *   Windows files (qutty-relay `.exe`s, backslash paths) mean nothing inside, so a Linux set (the
 *   bash shims over `/dev/tcp`, and the MCP / hook configs naming them) is written to
 *   `~/.qutty/sandbox` ({@linkcode sandboxHubFiles}) and mounted read-only.
 *
 * @module
 */

import type { HubPaths } from "../hub/launch.ts";
import { claudeHooksSettings, claudeMcpConfig } from "../hub/launch.ts";
import { dshPatch, opencodeConfig, wiringPaths } from "../hub/wiring.ts";
import { QUTTY_HOOK_SCRIPT, QUTTY_MCP_SCRIPT } from "../hub/scripts.ts";

/** Where `~/.qutty/sandbox` (the hub's Linux files) is mounted inside. */
export const SANDBOX_HUB_DIR = "/opt/qutty";
/** The host folder (under `~/.qutty`) that holds the hub's Linux files. */
export const SANDBOX_HUB_HOST_DIR = "sandbox";
/** A WSL project's tiles when the distro's user cannot be asked (the first user WSL makes). */
export const WSL_DEFAULT_USER = { uid: 1000, gid: 1000 } as const;

// ---------------------------------------------------------------------------------------------
// Finding docker, and whether its engine can run the sandbox
// ---------------------------------------------------------------------------------------------

/**
 * Where `docker.exe` may be, first match wins: `PATH` (the program lookup adds `.exe`), then
 * Docker Desktop's machine-wide and per-user install folders.
 */
export function windowsDockerCandidates(
  env: (name: string) => string | undefined,
): string[] {
  const bin = (root: string | undefined, ...rest: string[]) =>
    root
      ? [root.replace(/[\\/]+$/, ""), ...rest, "resources", "bin", "docker.exe"]
        .join("\\")
      : undefined;
  const out = [
    "docker",
    bin(env("ProgramFiles"), "Docker", "Docker"),
    bin(env("ProgramW6432"), "Docker", "Docker"),
    bin(env("LOCALAPPDATA"), "Programs", "Docker", "Docker"),
    "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
  ].filter((c): c is string => c !== undefined);
  return [...new Set(out)];
}

/** `docker info`: the engine's version and the containers it runs (`linux` or `windows`). */
export const WINDOWS_INFO_ARGS = [
  "info",
  "--format",
  "{{.ServerVersion}}|{{.OSType}}",
];

/** Settings → Sandbox's words for each Docker state on Windows. */
export const WINDOWS_DOCKER_MESSAGES = {
  notInstalled:
    "Docker Desktop is not installed (no docker.exe on PATH or in Program Files). Install Docker Desktop to use the sandbox.",
  notRunning:
    "Docker Desktop is not running. Start Docker Desktop, wait until it says the engine is running, then try again.",
  windowsContainers:
    "Docker Desktop runs Windows containers. The sandbox needs Linux containers: right-click Docker Desktop's tray icon and choose Switch to Linux containers.",
} as const;

/** What {@linkcode WINDOWS_INFO_ARGS} answered: usable (with the version), or why not. */
export type WindowsDockerState =
  | { ok: true; version: string }
  | { ok: false; message: string };

/** The engine's state from `docker info` (`undefined`: docker.exe could not be started). */
export function windowsDockerState(
  r: { code: number; out: string } | undefined,
): WindowsDockerState {
  if (!r) return { ok: false, message: WINDOWS_DOCKER_MESSAGES.notInstalled };
  const line = r.out.split("\n").map((l) => l.trim()).find((l) =>
    /^\d+\.\d+[^|]*\|[a-z]+$/.test(l)
  );
  if (r.code !== 0 || !line) {
    return { ok: false, message: WINDOWS_DOCKER_MESSAGES.notRunning };
  }
  const [version, os] = line.split("|");
  if (os !== "linux") {
    return { ok: false, message: WINDOWS_DOCKER_MESSAGES.windowsContainers };
  }
  return { ok: true, version };
}

// ---------------------------------------------------------------------------------------------
// Paths: what can be mounted, and how
// ---------------------------------------------------------------------------------------------

/** A Windows project folder, as the sandbox mounts it. */
export type WindowsProject =
  /** A local drive folder: `docker.exe` mounts it as is (backslashes). */
  | { kind: "drive"; path: string }
  /** A folder inside a WSL distro: mounted by the distro's docker CLI at `linuxPath`. */
  | { kind: "wsl"; distro: string; linuxPath: string }
  /** Cannot be mounted: why. */
  | { kind: "refused"; message: string };

/** `\\wsl$\<distro>\…` or `\\wsl.localhost\<distro>\…` (either slash). */
const WSL_UNC = /^[\\/]{2}(?:wsl\$|wsl\.localhost)[\\/]([^\\/]+)(.*)$/i;

/** What `path` (a Windows absolute path) is to the sandbox. */
export function windowsProject(path: string): WindowsProject {
  // `\\?\C:\…` is a drive path; `\\?\UNC\server\…` a share.
  let p = path.replace(/^[\\/]{2}\?[\\/](?=[A-Za-z]:)/, "");
  p = p.replace(/^[\\/]{2}\?[\\/]UNC[\\/]/i, "\\\\");
  if (/^[A-Za-z]:[\\/]/.test(p)) {
    // A trailing separator goes, except a drive root's: `D:` alone is drive-relative (the
    // process's current folder on D), and `-v D::/mnt/d` is no mount.
    const drive = p.replace(/\//g, "\\").replace(/\\+/g, "\\").replace(
      /([^:])\\$/,
      "$1",
    );
    return { kind: "drive", path: drive };
  }
  const wsl = WSL_UNC.exec(p);
  if (wsl) {
    const rest = wsl[2].replace(/\\/g, "/").replace(/\/+/g, "/").replace(
      /(.)\/$/,
      "$1",
    );
    if (!/^[A-Za-z0-9._-]+$/.test(wsl[1])) {
      return { kind: "refused", message: `not a WSL distro name: ${wsl[1]}` };
    }
    return { kind: "wsl", distro: wsl[1], linuxPath: rest || "/" };
  }
  if (/^[\\/]{2}[^\\/]/.test(p)) {
    return {
      kind: "refused",
      message:
        `Docker Desktop cannot mount a network folder (${path}). Copy the project to a local drive or into WSL.`,
    };
  }
  return { kind: "refused", message: `not a Windows folder: ${path}` };
}

/** A drive path as WSL's automount sees it: `C:\Users\Jane Doe` → `/mnt/c/Users/Jane Doe`. */
export function wslMountPath(drivePath: string): string {
  const m = /^([A-Za-z]):[\\/]*(.*)$/.exec(drivePath);
  if (!m) return drivePath;
  const rest = m[2].replace(/\\/g, "/").replace(/\/+/g, "/").replace(
    /\/$/,
    "",
  );
  return `/mnt/${m[1].toLowerCase()}${rest ? `/${rest}` : ""}`;
}

/**
 * A bind mount's source for the docker CLI that creates the container: as is for `docker.exe`;
 * for the CLI inside WSL distro `distro`, the distro's own path for a folder in it, and
 * `/mnt/<drive>/…` for a drive folder (Docker Desktop maps it back to the drive). `undefined`
 * when it cannot be mounted that way.
 */
export function bindSource(
  hostPath: string,
  distro: string | undefined,
): string | undefined {
  const p = windowsProject(hostPath);
  if (p.kind === "refused") return undefined;
  if (distro === undefined) return p.kind === "drive" ? p.path : undefined;
  if (p.kind === "drive") return wslMountPath(p.path);
  return p.distro.toLowerCase() === distro.toLowerCase()
    ? p.linuxPath
    : undefined;
}

/** `-v source:target[:ro]`. */
export function volumeArg(
  source: string,
  target: string,
  readonly: boolean,
): string[] {
  return ["-v", `${source}:${target}${readonly ? ":ro" : ""}`];
}

/**
 * A host folder as a slash path in its file system: a drive's (`C:/Users/me`, compared without
 * case) or a WSL distro's (`/home/me`, compared as is; `\\wsl$` and `\\wsl.localhost` alike).
 */
function located(
  path: string,
): { fs: string; path: string; caseless: boolean } | undefined {
  const p = windowsProject(path);
  if (p.kind === "drive") {
    return { fs: "drive", path: p.path.replace(/\\/g, "/"), caseless: true };
  }
  if (p.kind === "wsl") {
    return {
      fs: `wsl:${p.distro.toLowerCase()}`,
      path: p.linuxPath,
      caseless: false,
    };
  }
  return undefined;
}

/**
 * Where a Windows project is mounted inside the container: a unique, stable path from its host
 * path, as macOS mounts a project at its own path (so agents' per-folder state in the shared home
 * volume, such as Claude Code's `~/.claude/projects/<slug>` and Codex's threads by folder, stays
 * apart per project). A drive folder takes WSL's form (`C:\Users\Jane Doe\my app` →
 * `/mnt/c/Users/Jane Doe/my app`, what a WSL user sees too); a WSL folder its own Linux path.
 * `undefined` for a path that cannot be mounted.
 */
export function windowsProjectDir(project: string): string | undefined {
  const p = windowsProject(project);
  if (p.kind === "drive") return wslMountPath(p.path);
  if (p.kind === "wsl") return p.linuxPath;
  return undefined;
}

/**
 * The container folders a project may not be mounted at, over or under: `/`, the homes (the home
 * volume), the hub's files, the host agent configs and the system's own folders.
 */
const RESERVED_DIRS = [
  "/root",
  "/home/qutty",
  SANDBOX_HUB_DIR,
  "/mnt/host",
  "/bin",
  "/dev",
  "/etc",
  "/lib",
  "/proc",
  "/sbin",
  "/sys",
  "/usr",
];

/** Why `dir` (a {@linkcode windowsProjectDir}) cannot be the project's place inside, if so. */
export function reservedProjectDir(dir: string): string | undefined {
  const clash = dir === "/"
    ? "/"
    : RESERVED_DIRS.find((r) =>
      dir === r || dir.startsWith(`${r}/`) || r.startsWith(`${dir}/`)
    );
  return clash === undefined
    ? undefined
    : `The project folder would be mounted at ${dir}, which the sandbox needs for itself (${clash}). Pick a folder elsewhere.`;
}

/**
 * Where a sandboxed tile starts (Windows): the requested folder's place under the project's
 * {@linkcode windowsProjectDir} when it is inside the project (a host path, or a container path
 * the page kept from a sandboxed tile), else the project folder, else the sandbox home.
 */
export function windowsWorkdir(
  project: string,
  cwd: string | undefined,
  home: string,
): string {
  const target = project ? windowsProjectDir(project) : undefined;
  if (target === undefined) return home;
  if (cwd !== undefined && (cwd === target || cwd.startsWith(`${target}/`))) {
    return cwd;
  }
  const root = located(project);
  const here = cwd === undefined ? undefined : located(cwd);
  if (!root || !here || root.fs !== here.fs) return target;
  const fold = (s: string) => root.caseless ? s.toLowerCase() : s;
  const base = root.path.replace(/\/$/, "");
  if (fold(here.path) === fold(base)) return target;
  if (!fold(here.path).startsWith(`${fold(base)}/`)) return target;
  return `${target}/${here.path.slice(base.length + 1)}`;
}

/** The POSIX shells a picked Windows shell may name inside (Git Bash's `bash.exe` → `bash`). */
const POSIX_SHELLS = new Set(["bash", "zsh", "sh", "dash", "fish", "ksh"]);

/**
 * The shell a sandboxed tile runs for a picked Windows shell: its name when it is a POSIX shell
 * (Git Bash, MSYS2), else `undefined` (PowerShell, cmd, a WSL distro: the container's default).
 */
export function containerShell(
  hostShell: string | undefined,
): string | undefined {
  if (!hostShell) return undefined;
  const name = hostShell.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "")
    .toLowerCase();
  return POSIX_SHELLS.has(name) ? name : undefined;
}

/** An agent's command name inside the container: `C:\…\claude.cmd` → `claude`. */
export function containerCommand(program: string): string {
  return program.replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat|ps1)$/i, "");
}

// ---------------------------------------------------------------------------------------------
// The hub's Linux files
// ---------------------------------------------------------------------------------------------

/**
 * The hub's paths as a sandboxed tile sees them on Windows: the configs in
 * {@linkcode SANDBOX_HUB_DIR}, the shims as the `/usr/local/bin` wrappers the container's entry
 * script makes (they run the mounted bash shims with `bash`, so the mount's file modes do not
 * matter).
 */
export function sandboxHubPaths(): HubPaths {
  return {
    dir: SANDBOX_HUB_DIR,
    bin: "/usr/local/bin",
    mcp: "/usr/local/bin/qutty-mcp",
    hook: "/usr/local/bin/qutty-hook",
    claudeMcpConfig: `${SANDBOX_HUB_DIR}/claude-mcp.json`,
    claudeHooks: `${SANDBOX_HUB_DIR}/claude-hooks.json`,
  };
}

/**
 * The files of `~/.qutty/sandbox` (paths relative to it, `/`-separated; LF line ends): the bash
 * shims in `bin/`, and the per-session configs that name them, for the harnesses the sandbox
 * wires (lib/hub/wiring.ts).
 */
export function sandboxHubFiles(): { path: string; text: string }[] {
  const paths = sandboxHubPaths();
  const w = wiringPaths(paths);
  const rel = (p: string) => p.slice(SANDBOX_HUB_DIR.length + 1);
  return [
    { path: "bin/qutty-mcp", text: QUTTY_MCP_SCRIPT },
    { path: "bin/qutty-hook", text: QUTTY_HOOK_SCRIPT },
    { path: rel(paths.claudeMcpConfig), text: claudeMcpConfig(paths) },
    { path: rel(paths.claudeHooks), text: claudeHooksSettings(paths) },
    { path: rel(w.opencodeConfig), text: opencodeConfig(paths) },
    { path: rel(w.dshPatch), text: dshPatch(paths) },
  ];
}
