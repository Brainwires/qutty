// Brainwires Install & Update Manager desktop extension (`updates`).
//
// Checks local installation & latest upstream versions for:
// - Qutty itself (`deno.json` version vs `Brainwires/qutty` latest GitHub Release + Homebrew detection)
// - Denext CLI (`denext --version` vs `Brainwires/denext` latest release) AND independent Denext Runtime
//   (`denext runtime version --json` signed channel + `Brainwires/deno` latest `denext-runtime-v*`)
// - Fleet (`Fleet.app/Contents/Info.plist` or Linux/Windows binary vs `Brainwires/fleet` latest release)
//
// All HTTP checks use `curl` via `helperRunner()` so Qutty needs zero `--allow-net` grants.

import { defineDesktopExtension } from "denext/desktop";
import denoJson from "../deno.json" with { type: "json" };
import { objectSchema, optBool } from "./schema.ts";
import { type CommandRunner, helperRunner } from "./ollama.ts";
import { findProgram } from "./run-command.ts";
import { homeDir, type HostOs, hostOs } from "./os/env.ts";
import {
  compareVersion,
  countPendingUpdates,
  DENEXT_RELEASES_URL,
  type DenextUpdateStatus,
  FLEET_RELEASES_URL,
  type FleetUpdateStatus,
  parseDenextCliVersion,
  parseDenextRuntimeJson,
  parsePlistVersion,
  pickFleetReleaseAsset,
  QUTTY_RELEASES_URL,
  type QuttyUpdateStatus,
  type UpdateOs,
  type UpdatesSnapshot,
} from "../lib/updates/types.ts";

const CACHE_TTL_MS = 30 * 60_000;

/** Resolved detached command used to relaunch Qutty once the current process exits. */
export interface RelaunchSpec {
  readonly cmd: string;
  readonly args: readonly string[];
}

/**
 * Compute the platform-specific detached relaunch command for the running Qutty executable.
 * Returns `null` for bare `deno` dev invocations so development runs never spawn a stray REPL.
 */
export function resolveRelaunchSpec(
  os: HostOs,
  execPath: string,
  env: Record<string, string | undefined>,
  pid: number,
): RelaunchSpec | null {
  const trimmed = execPath.trim();
  if (!trimmed || !Number.isInteger(pid) || pid <= 0) return null;
  const base = trimmed.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (base === "deno" || base === "deno.exe") return null;

  if (os === "darwin") {
    const appMatch = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/i.exec(trimmed);
    if (appMatch) {
      return {
        cmd: "/bin/sh",
        args: [
          "-c",
          'i=0; while kill -0 "$1" 2>/dev/null && [ "$i" -lt 150 ]; do sleep 0.1; i=$((i+1)); done; sleep 0.2; exec /usr/bin/open "$2"',
          "_",
          String(pid),
          appMatch[1],
        ],
      };
    }
    return {
      cmd: "/bin/sh",
      args: [
        "-c",
        'i=0; while kill -0 "$1" 2>/dev/null && [ "$i" -lt 150 ]; do sleep 0.1; i=$((i+1)); done; sleep 0.2; exec "$2"',
        "_",
        String(pid),
        trimmed,
      ],
    };
  }

  if (os === "linux") {
    const target = env.APPIMAGE?.trim() || trimmed;
    return {
      cmd: "/bin/sh",
      args: [
        "-c",
        'i=0; while kill -0 "$1" 2>/dev/null && [ "$i" -lt 150 ]; do sleep 0.1; i=$((i+1)); done; sleep 0.2; nohup "$2" >/dev/null 2>&1 </dev/null &',
        "_",
        String(pid),
        target,
      ],
    };
  }

  const safeTarget = trimmed.replace(/"/g, "");
  return {
    cmd: "cmd.exe",
    args: [
      "/c",
      `ping -n 2 127.0.0.1 >nul & start "" "${safeTarget}"`,
    ],
  };
}

interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name: string; browser_download_url: string }[];
}

function fileExists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

function readTextSafe(path: string): string | undefined {
  try {
    return Deno.readTextFileSync(path);
  } catch {
    return undefined;
  }
}

export class UpdatesHostService {
  #os: HostOs;
  #arch: string;
  #runner: CommandRunner;
  #find: (name: string) => Promise<string | undefined>;
  #cache: UpdatesSnapshot | null = null;

  constructor(opts: {
    os?: HostOs;
    arch?: string;
    runner: CommandRunner;
    find?: (name: string) => Promise<string | undefined>;
  }) {
    this.#os = opts.os ?? hostOs;
    this.#arch = opts.arch ?? Deno.build.arch;
    this.#runner = opts.runner;
    this.#find = opts.find ?? findProgram;
  }

  async #fetchJson<T>(url: string): Promise<T | null> {
    const curl = await this.#find("curl");
    if (!curl) return null;
    try {
      const r = await this.#runner.run(
        curl,
        [
          "-fsSL",
          "--max-time",
          "10",
          "-H",
          "Accept: application/vnd.github+json",
          "-H",
          "User-Agent: Qutty-Updater",
          url,
        ],
        { timeoutMs: 12_000 },
      );
      if (r.code !== 0 || !r.out.trim()) return null;
      return JSON.parse(r.out) as T;
    } catch {
      return null;
    }
  }

  async #findDenextBin(): Promise<string | undefined> {
    const onPath = await this.#find("denext");
    if (onPath) return onPath;
    const home = homeDir();
    if (!home) return undefined;
    const candidate = this.#os === "windows"
      ? `${home.replace(/[\\/]+$/, "")}\\.denext\\bin\\denext.exe`
      : `${home.replace(/\/+$/, "")}/.denext/bin/denext`;
    return fileExists(candidate) ? candidate : undefined;
  }

  async #detectLocalFleet(): Promise<{
    installed: boolean;
    installedPath?: string;
    installedVersion?: string;
  }> {
    if (this.#os === "darwin") {
      const home = homeDir()?.replace(/\/+$/, "");
      const candidates = [
        "/Applications/Fleet.app",
        ...(home ? [`${home}/Applications/Fleet.app`] : []),
      ];
      for (const appPath of candidates) {
        const plist = readTextSafe(`${appPath}/Contents/Info.plist`);
        if (plist !== undefined || fileExists(appPath)) {
          return {
            installed: true,
            installedPath: appPath,
            ...(plist ? { installedVersion: parsePlistVersion(plist) } : {}),
          };
        }
      }
      return { installed: false };
    }
    if (this.#os === "linux") {
      const bin = await this.#find("fleet");
      if (bin) {
        const dpkg = await this.#find("dpkg-query");
        if (dpkg) {
          const r = await this.#runner.run(
            dpkg,
            ["-W", "-f=${Version}", "fleet"],
            { timeoutMs: 5_000 },
          ).catch(() => ({ code: 1, out: "" }));
          if (r.code === 0 && r.out.trim()) {
            return {
              installed: true,
              installedPath: bin,
              installedVersion: r.out.trim().split("-")[0],
            };
          }
        }
        return { installed: true, installedPath: bin };
      }
      return { installed: false };
    }
    const localApp = (() => {
      try {
        return Deno.env.get("LOCALAPPDATA");
      } catch {
        return undefined;
      }
    })();
    if (localApp) {
      const exe = `${
        localApp.replace(/[\\/]+$/, "")
      }\\Programs\\Fleet\\Fleet.exe`;
      if (fileExists(exe)) return { installed: true, installedPath: exe };
    }
    return { installed: false };
  }

  async check(force = false): Promise<UpdatesSnapshot> {
    if (
      !force && this.#cache &&
      Date.now() - this.#cache.checkedAt < CACHE_TTL_MS
    ) {
      return this.#cache;
    }

    const installedQutty = String(denoJson.version ?? "0.0.0");
    const isPrereleaseBuild = installedQutty.includes("-");
    const os: UpdateOs = this.#os;
    const [
      quttyRel,
      denextRel,
      fleetRel,
      denoRuntimeRel,
      denextBin,
      localFleet,
      brewBin,
    ] = await Promise.all([
      isPrereleaseBuild
        ? this.#fetchJson<GitHubRelease[]>(
          "https://api.github.com/repos/Brainwires/qutty/releases?per_page=10",
        ).then((list) => {
          if (!Array.isArray(list)) return null;
          let best: GitHubRelease | null = null;
          for (const rel of list) {
            if (rel.draft || !rel.tag_name) continue;
            if (
              !best ||
              compareVersion(
                  best.tag_name!.replace(/^v/i, ""),
                  rel.tag_name.replace(/^v/i, ""),
                ) < 0
            ) {
              best = rel;
            }
          }
          return best;
        })
        : this.#fetchJson<GitHubRelease>(
          "https://api.github.com/repos/Brainwires/qutty/releases/latest",
        ),
      this.#fetchJson<GitHubRelease>(
        "https://api.github.com/repos/Brainwires/denext/releases/latest",
      ),
      this.#fetchJson<GitHubRelease>(
        "https://api.github.com/repos/Brainwires/fleet/releases/latest",
      ),
      this.#fetchJson<GitHubRelease>(
        "https://api.github.com/repos/Brainwires/deno/releases/latest",
      ),
      this.#findDenextBin(),
      this.#detectLocalFleet(),
      os === "darwin" ? this.#find("brew") : Promise.resolve(undefined),
    ]);

    // Check Homebrew cask status for Qutty on macOS
    let viaHomebrew = false;
    if (brewBin) {
      const r = await this.#runner.run(
        brewBin,
        ["list", "--cask", "qutty"],
        { timeoutMs: 8_000 },
      ).catch(() => ({ code: 1, out: "" }));
      viaHomebrew = r.code === 0;
    }

    // Qutty status
    const latestQutty = quttyRel?.tag_name?.replace(/^v/i, "");
    const qutty: QuttyUpdateStatus = {
      installedVersion: installedQutty,
      ...(latestQutty ? { latestVersion: latestQutty } : {}),
      updateAvailable: Boolean(
        latestQutty && compareVersion(installedQutty, latestQutty) < 0,
      ),
      releaseUrl: quttyRel?.html_url?.startsWith(
          "https://github.com/Brainwires/qutty/",
        )
        ? quttyRel.html_url
        : QUTTY_RELEASES_URL,
      viaHomebrew,
      hasBrew: brewBin !== undefined,
    };

    // Denext CLI + independent Denext Runtime status
    const latestDenextCli = denextRel?.tag_name?.replace(/^v/i, "");
    const latestPublishedRuntime = denoRuntimeRel?.tag_name?.replace(
      /^denext-runtime-v?/i,
      "",
    );
    let denextInstalledVer: string | undefined;
    let runtimeJson: unknown = null;
    let heldRuntime: string | undefined;
    if (denextBin) {
      const [verRes, rtRes, listRes] = await Promise.all([
        this.#runner.run(denextBin, ["--version"], { timeoutMs: 8_000 })
          .catch(() => ({ code: 1, out: "" })),
        this.#runner.run(denextBin, ["runtime", "version", "--json"], {
          timeoutMs: 12_000,
        }).catch(() => ({ code: 1, out: "" })),
        this.#runner.run(denextBin, ["runtime", "list", "--json"], {
          timeoutMs: 12_000,
        }).catch(() => ({ code: 1, out: "" })),
      ]);
      if (verRes.code === 0) {
        denextInstalledVer = parseDenextCliVersion(verRes.out);
      }
      if (rtRes.out.trim()) {
        try {
          const jsonStart = rtRes.out.indexOf("{");
          const jsonEnd = rtRes.out.lastIndexOf("}");
          if (jsonStart >= 0 && jsonEnd > jsonStart) {
            runtimeJson = JSON.parse(rtRes.out.slice(jsonStart, jsonEnd + 1));
          }
        } catch { /* ignore non-JSON output */ }
      }
      if (listRes.out.trim()) {
        try {
          const jsonStart = listRes.out.indexOf("{");
          const jsonEnd = listRes.out.lastIndexOf("}");
          if (jsonStart >= 0 && jsonEnd > jsonStart) {
            const parsed = JSON.parse(
              listRes.out.slice(jsonStart, jsonEnd + 1),
            ) as { held?: unknown };
            if (typeof parsed.held === "string" && parsed.held.trim()) {
              heldRuntime = parsed.held.trim();
            }
          }
        } catch { /* ignore non-JSON output */ }
      }
    }
    const runtime = parseDenextRuntimeJson(
      runtimeJson,
      latestPublishedRuntime,
      heldRuntime,
    );
    const denext: DenextUpdateStatus = {
      installed: denextBin !== undefined,
      ...(denextBin ? { binaryPath: denextBin } : {}),
      ...(denextInstalledVer ? { installedVersion: denextInstalledVer } : {}),
      ...(latestDenextCli ? { latestVersion: latestDenextCli } : {}),
      updateAvailable: Boolean(
        denextBin && denextInstalledVer && latestDenextCli &&
          compareVersion(denextInstalledVer, latestDenextCli) < 0,
      ),
      runtime,
      releaseUrl: denextRel?.html_url?.startsWith(
          "https://github.com/Brainwires/denext/",
        )
        ? denextRel.html_url
        : DENEXT_RELEASES_URL,
    };

    // Fleet status
    const latestFleetTag = fleetRel?.tag_name;
    const latestFleetVer = latestFleetTag?.replace(/^v/i, "");
    const asset = pickFleetReleaseAsset(
      fleetRel?.assets ?? [],
      os,
      this.#arch,
    );
    const fleet: FleetUpdateStatus = {
      installed: localFleet.installed,
      ...(localFleet.installedPath
        ? { installedPath: localFleet.installedPath }
        : {}),
      ...(localFleet.installedVersion
        ? { installedVersion: localFleet.installedVersion }
        : {}),
      ...(latestFleetVer ? { latestVersion: latestFleetVer } : {}),
      ...(latestFleetTag ? { latestTag: latestFleetTag } : {}),
      updateAvailable: Boolean(
        localFleet.installed && localFleet.installedVersion && latestFleetVer &&
          compareVersion(localFleet.installedVersion, latestFleetVer) < 0,
      ),
      releaseUrl: fleetRel?.html_url?.startsWith(
          "https://github.com/Brainwires/fleet/",
        )
        ? fleetRel.html_url
        : FLEET_RELEASES_URL,
      ...asset,
    };

    const offline = !quttyRel && !denextRel && !fleetRel;
    const snap: UpdatesSnapshot = {
      checkedAt: Date.now(),
      os,
      arch: this.#arch,
      qutty,
      denext,
      fleet,
      pendingCount: countPendingUpdates({ qutty, denext, fleet }),
      ...(offline
        ? { note: "Could not reach GitHub Releases (offline or rate-limited)." }
        : {}),
    };
    this.#cache = snap;
    return snap;
  }

  /**
   * Arm a detached OS helper that waits for this Qutty process to exit and immediately relaunches
   * it (used so Desktop UI OTA overlays restart automatically instead of merely quitting).
   */
  relaunch(): { ok: boolean; relaunching: boolean } {
    try {
      const spec = resolveRelaunchSpec(
        this.#os,
        Deno.execPath(),
        { APPIMAGE: Deno.env.get("APPIMAGE") },
        Deno.pid,
      );
      if (!spec) return { ok: false, relaunching: false };
      const child = new Deno.Command(spec.cmd, {
        args: [...spec.args],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).spawn();
      child.unref();
      return { ok: true, relaunching: true };
    } catch {
      return { ok: false, relaunching: false };
    }
  }
}

let service: UpdatesHostService | undefined;

function requireService(): UpdatesHostService {
  if (!service) {
    service = new UpdatesHostService({ runner: helperRunner() });
  }
  return service;
}

const checkInput = objectSchema<{ force?: boolean }>((v, issues) => ({
  force: optBool(v, "force", issues),
}));

const emptyInput = objectSchema<Record<string, never>>(() => ({}));

export default defineDesktopExtension({
  name: "brainwires-updates",
  setup: () => {
    service = new UpdatesHostService({ runner: helperRunner() });
  },
  methods: {
    updatesCheck: {
      input: checkInput,
      timeoutMs: 25_000,
      handler: (args: unknown): Promise<UpdatesSnapshot> =>
        requireService().check((args as { force?: boolean }).force === true),
    },
    relaunch: {
      input: emptyInput,
      timeoutMs: 5_000,
      handler: (): { ok: boolean; relaunching: boolean } =>
        requireService().relaunch(),
    },
  },
});
