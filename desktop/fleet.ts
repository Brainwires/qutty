// Fleet awareness & CI interaction desktop extension (`fleet`).
//
// Reads Fleet's local snapshot, event journal, and machine telemetry strictly read-only from
// Fleet's OS data directory (`~/Library/Application Support/dev.brainwires.fleet` on macOS,
// XDG data/config on Linux, `%APPDATA%\dev.brainwires.fleet` on Windows). Guarded CI actions
// (re-run failed jobs, cancel non-default-branch runs) run `gh` via `helperRunner()`.

import { defineDesktopExtension } from "denext/desktop";
import { emptyInput, objectSchema, optInt, str } from "./schema.ts";
import { type CommandRunner, helperRunner } from "./ollama.ts";
import { findProgram } from "./run-command.ts";
import { homeDir, type HostOs, hostOs } from "./os/env.ts";
import {
  fleetDataDirCandidates,
  type FleetEventRow,
  type FleetMachineRow,
  type FleetSnapshotView,
  isSafeGitHubRepo,
  parseFleetEvents,
  parseFleetMachines,
  parseFleetSnapshot,
} from "../lib/fleet/types.ts";

function envGet(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

function fileExists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

export class FleetHostService {
  #os: HostOs;
  #runner: CommandRunner;
  #find: (name: string) => Promise<string | undefined>;
  #dirs: string[];

  constructor(opts: {
    os?: HostOs;
    runner: CommandRunner;
    find?: (name: string) => Promise<string | undefined>;
    dataDirs?: string[];
  }) {
    this.#os = opts.os ?? hostOs;
    this.#runner = opts.runner;
    this.#find = opts.find ?? ((name) => findProgram(name));
    this.#dirs = opts.dataDirs ??
      fleetDataDirCandidates(this.#os, {
        home: homeDir(),
        xdgData: envGet("XDG_DATA_HOME"),
        appData: envGet("APPDATA"),
      });
  }

  #activeDir(): string | undefined {
    for (const d of this.#dirs) {
      if (fileExists(`${d}/snapshot.json`)) return d;
    }
    return this.#dirs.find((d) => fileExists(d));
  }

  #fleetAppInstalled(): boolean {
    if (this.#os === "darwin") {
      return fileExists("/Applications/Fleet.app") ||
        fileExists(`${homeDir() ?? ""}/Applications/Fleet.app`);
    }
    return false;
  }

  snapshot(): FleetSnapshotView {
    const dir = this.#activeDir();
    const installed = this.#fleetAppInstalled();
    if (!dir) {
      return parseFleetSnapshot(null, { fleetAppInstalled: installed });
    }
    try {
      const txt = Deno.readTextFileSync(`${dir}/snapshot.json`);
      return parseFleetSnapshot(JSON.parse(txt), {
        dataDir: dir,
        fleetAppInstalled: installed,
      });
    } catch {
      return parseFleetSnapshot(null, {
        dataDir: dir,
        fleetAppInstalled: installed,
      });
    }
  }

  events(limit = 100): FleetEventRow[] {
    const dir = this.#activeDir();
    if (!dir) return [];
    try {
      const txt = Deno.readTextFileSync(`${dir}/fleet-events.jsonl`);
      return parseFleetEvents(txt, Math.max(1, Math.min(300, limit)));
    } catch {
      return [];
    }
  }

  machines(): FleetMachineRow[] {
    const dir = this.#activeDir();
    if (!dir) return [];
    try {
      const txt = Deno.readTextFileSync(`${dir}/machines.json`);
      return parseFleetMachines(JSON.parse(txt));
    } catch {
      return [];
    }
  }

  async rerunFailed(repo: string, runId: number): Promise<void> {
    if (!isSafeGitHubRepo(repo)) throw new Error("Invalid repository name");
    const gh = await this.#find("gh");
    if (!gh) {
      throw new Error("gh CLI is required to re-run GitHub Actions jobs");
    }
    const r = await this.#runner.run(
      gh,
      ["run", "rerun", String(runId), "--repo", repo, "--failed"],
      { timeoutMs: 20_000 },
    );
    if (r.code !== 0) {
      throw new Error(
        r.out.trim().split(/\r?\n/).at(-1) || `gh rerun exited ${r.code}`,
      );
    }
  }

  async cancelRun(repo: string, runId: number): Promise<void> {
    if (!isSafeGitHubRepo(repo)) throw new Error("Invalid repository name");
    const gh = await this.#find("gh");
    if (!gh) {
      throw new Error("gh CLI is required to cancel GitHub Actions runs");
    }
    const r = await this.#runner.run(
      gh,
      ["run", "cancel", String(runId), "--repo", repo],
      { timeoutMs: 20_000 },
    );
    if (r.code !== 0) {
      throw new Error(
        r.out.trim().split(/\r?\n/).at(-1) || `gh cancel exited ${r.code}`,
      );
    }
  }

  async openApp(): Promise<void> {
    if (this.#os === "darwin") {
      const r = await this.#runner.run("/usr/bin/open", ["-a", "Fleet"], {
        timeoutMs: 10_000,
      });
      if (r.code !== 0) {
        throw new Error(
          "Fleet.app was not found in /Applications (install from github.com/Brainwires/fleet)",
        );
      }
      return;
    }
    const bin = await this.#find("fleet");
    if (!bin) {
      throw new Error(
        "Fleet binary not found on PATH (install from github.com/Brainwires/fleet)",
      );
    }
    void this.#runner.run(bin, [], { timeoutMs: 3_600_000 }).catch(() => {});
  }
}

let service: FleetHostService | undefined;

function requireService(): FleetHostService {
  if (!service) {
    service = new FleetHostService({ runner: helperRunner() });
  }
  return service;
}

const eventsInput = objectSchema<{ limit?: number }>((v, issues) => ({
  limit: optInt(v, "limit", issues, 1, 300) ?? 100,
}));

const runActionInput = objectSchema<{ repo: string; runId: number }>(
  (v, issues) => {
    const repo = str(v, "repo", issues, 128);
    const runId = optInt(v, "runId", issues, 1, Number.MAX_SAFE_INTEGER);
    if (runId === undefined) {
      issues.push({ message: "runId is required", path: ["runId"] });
    }
    return { repo, runId: runId ?? 1 };
  },
);

export default defineDesktopExtension({
  name: "fleet",
  setup: () => {
    service = new FleetHostService({ runner: helperRunner() });
  },
  methods: {
    fleetSnapshot: {
      input: emptyInput,
      handler: (): Promise<FleetSnapshotView> =>
        Promise.resolve(requireService().snapshot()),
    },
    fleetEvents: {
      input: eventsInput,
      handler: (args: unknown): Promise<FleetEventRow[]> =>
        Promise.resolve(
          requireService().events((args as { limit?: number }).limit),
        ),
    },
    fleetMachines: {
      input: emptyInput,
      handler: (): Promise<FleetMachineRow[]> =>
        Promise.resolve(requireService().machines()),
    },
    fleetRerunFailed: {
      input: runActionInput,
      handler: (args: unknown): Promise<void> => {
        const a = args as { repo: string; runId: number };
        return requireService().rerunFailed(a.repo, a.runId);
      },
    },
    fleetCancelRun: {
      input: runActionInput,
      handler: (args: unknown): Promise<void> => {
        const a = args as { repo: string; runId: number };
        return requireService().cancelRun(a.repo, a.runId);
      },
    },
    fleetOpenApp: {
      input: emptyInput,
      handler: (): Promise<void> => requireService().openApp(),
    },
  },
});
