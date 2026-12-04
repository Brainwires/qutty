// The agent hub's Windows-only pieces of Settings → Agent integration (desktop/hub.ts calls
// them; the logic is pure, in lib/hub/wsl.ts and lib/hub/shell-integration.ts):
//
// - the PowerShell row's `$PROFILE` files: Windows PowerShell 5.1's and (when `pwsh` is found)
//   PowerShell 7's, under the user's Documents folder as the shell folders record it (OneDrive
//   may have moved it), read with a UTF-8 byte-order mark kept ({@linkcode bomKeepingFs});
// - Hermes's own folder (`HERMES_HOME`, else `%LOCALAPPDATA%\hermes`, where its Windows installer
//   puts `config.yaml`);
// - the WSL distros' rows: each distro probed at most every half minute (`wsl.exe --exec
//   /bin/sh`), its route to the hub, and its files read and written inside it. Nothing here
//   starts WSL unless the Settings panel asks for its rows (the start's background refresh does
//   not).

import { regString } from "./os/registry-win32.ts";
import { resolveProgram } from "./pty.ts";
import { startProcess } from "./run-command.ts";
import { findWindowsShells, winShellDeps } from "./win-shells.ts";
import type { ConfigFs } from "../lib/hub/integration.ts";
import { powershellProfilePaths } from "../lib/hub/shell-integration.ts";
import {
  parseWslProbe,
  wslBinPath,
  wslConfigFs,
  wslconfigNetworking,
  type WslDistroState,
  wslProbeArgs,
  wslRoute,
  type WslRun,
  wslShellRoute,
} from "../lib/hub/wsl.ts";
import { wslDistroOf } from "../lib/shells/windows.ts";
import { joinLike } from "../lib/os-path.ts";

function env(name: string): string | undefined {
  try {
    return Deno.env.get(name) || undefined;
  } catch {
    return undefined;
  }
}

function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

const SHELL_FOLDERS =
  "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders";

/** The user's Documents folder: the shell folders' `Personal`, else `~\Documents`. */
function documentsFolder(home: string): string {
  try {
    const known = regString("HKCU", SHELL_FOLDERS, "Personal");
    if (known) return known;
  } catch { /* no registry access: the usual place */ }
  return joinLike(home, "Documents");
}

/** The `$PROFILE` files the PowerShell row writes (lib/hub/shell-integration.ts). */
export async function powershellProfiles(home: string): Promise<string[]> {
  const programFiles = env("ProgramFiles");
  const pwsh = await resolveProgram("pwsh") ??
    (programFiles
      ? await resolveProgram(
        joinLike(programFiles, "PowerShell", "7", "pwsh.exe"),
      )
      : undefined);
  return powershellProfilePaths(documentsFolder(home), pwsh !== undefined);
}

/** Hermes's folder on Windows: `HERMES_HOME`, else `%LOCALAPPDATA%\hermes` (its installer's). */
export function windowsHermesHome(): string | undefined {
  const set = env("HERMES_HOME");
  if (set) return set;
  const local = env("LOCALAPPDATA");
  return local ? joinLike(local, "hermes") : undefined;
}

/**
 * `base` with reads that keep a UTF-8 byte-order mark (`\uFEFF` at the start), so a profile
 * Windows PowerShell 5.1 reads as UTF-8 only because of its mark keeps the mark.
 */
export function bomKeepingFs(base: ConfigFs): ConfigFs {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  return {
    ...base,
    async read(path) {
      try {
        return decoder.decode(await Deno.readFile(path));
      } catch {
        return undefined;
      }
    },
  };
}

/** How long `wsl.exe` may take: the first call may boot the distro's VM. */
const WSL_PROBE_MS = 20_000;
const WSL_FS_MS = 15_000;
/** How long a distro's probe is reused. */
const WSL_PROBE_TTL_MS = 30_000;

/** `wsl.exe` with `args` (and `stdin`), piped; its exit code and stdout. */
function wslRunner(exe: string, timeoutMs: number): WslRun {
  return async (args, stdin) => {
    try {
      const run = await startProcess(exe, args, {
        timeoutMs,
        env: { WSL_UTF8: "1" },
        ...(stdin === undefined ? {} : { stdin }),
      }).done;
      return {
        code: run.killed ? 124 : run.code,
        stdout: new TextDecoder().decode(run.stdout),
      };
    } catch {
      return { code: 127, stdout: "" };
    }
  };
}

/** The WSL distros' states for the panel, probed on demand and kept for a while. */
export class WslDistros {
  #bin: string;
  #linuxRelay: () => boolean;
  #cache: { at: number; states: WslDistroState[] } | undefined;
  #exe: string | undefined;

  /**
   * `bin`: the Windows `~\.qutty\bin`; `linuxRelay`: the Linux relay is installed in
   * `bin\linux`.
   */
  constructor(bin: string, linuxRelay?: () => boolean) {
    this.#bin = bin;
    this.#linuxRelay = linuxRelay ??
      (() => exists(joinLike(bin, "linux", "qutty-mcp")));
  }

  /** `wsl.exe`'s runner for file operations (undefined: WSL is not installed). */
  async fsRunner(): Promise<WslRun | undefined> {
    const exe = this.#exe ??= await resolveProgram("wsl");
    return exe ? wslRunner(exe, WSL_FS_MS) : undefined;
  }

  /** Each distro's probe and route (fresh after {@linkcode WSL_PROBE_TTL_MS}). */
  async states(): Promise<WslDistroState[]> {
    if (this.#cache && Date.now() - this.#cache.at < WSL_PROBE_TTL_MS) {
      return this.#cache.states;
    }
    const exe = this.#exe ??= await resolveProgram("wsl");
    if (!exe) return [];
    const shells = await findWindowsShells(winShellDeps(resolveProgram))
      .catch(() => []);
    const distros = shells.flatMap((s) => {
      const d = wslDistroOf(s.path);
      return d === undefined ? [] : [d];
    });
    const home = env("USERPROFILE");
    const wslconfig = home
      ? await Deno.readTextFile(joinLike(home, ".wslconfig")).catch(() => "")
      : "";
    const networking = wslconfigNetworking(wslconfig);
    const run = wslRunner(exe, WSL_PROBE_MS);
    const states: WslDistroState[] = [];
    for (const distro of distros) {
      const r = await run(wslProbeArgs(distro, this.#bin));
      const probe = r.code === 0 ? parseWslProbe(r.stdout) : undefined;
      if (!probe) {
        console.warn(
          `hub: could not probe WSL distro ${distro} (exit ${r.code})`,
        );
        continue;
      }
      // `wslpath`'s answer, normalized (no answer: Windows' drives are not mounted there).
      const bin = await wslBinPath(this.#bin, {
        wslpath: () => Promise.resolve(probe.bin),
      });
      const withBin = bin ? { ...probe, bin } : probe;
      const net = networking ? { networking } : {};
      states.push({
        distro,
        probe: withBin,
        route: wslRoute(distro, withBin, {
          ...net,
          linuxRelay: this.#linuxRelay(),
        }),
        shellRoute: wslShellRoute(distro, withBin, net),
      });
    }
    this.#cache = { at: Date.now(), states };
    return states;
  }

  /** The state of `distro` (probed if needed). */
  async state(distro: string): Promise<WslDistroState | undefined> {
    return (await this.states()).find((s) => s.distro === distro);
  }
}

/** Windows' part of the integration panel (desktop/hub.ts `HubService`; tests give their own). */
export interface WindowsIntegration {
  /** Hermes's folder (`%LOCALAPPDATA%\hermes`). */
  hermesHome?: string;
  /** The PowerShell row's `$PROFILE` files. */
  powershellProfiles(): Promise<string[]>;
  /** File access for the rc files and profiles (a UTF-8 BOM kept). */
  rcFs?: ConfigFs;
  /** The WSL distros (none: no WSL rows). */
  wsl?: {
    states(): Promise<WslDistroState[]>;
    state(distro: string): Promise<WslDistroState | undefined>;
    /** File access inside `distro`. */
    fs(distro: string): Promise<ConfigFs | undefined>;
  };
}

/** The real one, for the home folder `home` whose `~\.qutty\bin` is `bin`. */
export function windowsIntegration(
  home: string,
  bin: string,
  baseFs: ConfigFs,
): WindowsIntegration {
  const distros = new WslDistros(bin);
  const hermesHome = windowsHermesHome();
  return {
    ...(hermesHome ? { hermesHome } : {}),
    powershellProfiles: () => powershellProfiles(home),
    rcFs: bomKeepingFs(baseFs),
    wsl: {
      states: () => distros.states(),
      state: (distro) => distros.state(distro),
      async fs(distro) {
        const run = await distros.fsRunner();
        return run ? wslConfigFs(distro, run) : undefined;
      },
    },
  };
}
