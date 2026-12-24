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
    if (denextBin) {
      const [verRes, rtRes] = await Promise.all([
        this.#runner.run(denextBin, ["--version"], { timeoutMs: 8_000 })
          .catch(() => ({ code: 1, out: "" })),
        this.#runner.run(denextBin, ["runtime", "version", "--json"], {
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
    }
    const runtime = parseDenextRuntimeJson(
      runtimeJson,
      latestPublishedRuntime,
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
  },
});
