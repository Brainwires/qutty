/**
 * One window's shared sandbox: a small state machine over the `docker` CLI (injected, so the
 * tests drive it with a fake). It creates the container on first use, reuses it while its
 * settings are unchanged, says when they changed (applied by Restart), keeps it alive only as
 * long as the app (the keepalive) unless "keep running" is on, and can stop it, restart it and
 * reset its home volume.
 *
 * Phases: `off` (Settings → Sandbox is off) · `unavailable` (no docker, or the daemon is not
 * running) · `stopped` · `starting` (pulling the image, creating or starting) · `running` ·
 * `error` (the last attempt failed; the next one tries again).
 *
 * @module
 */

import {
  BRIDGE_ARGS,
  type ContainerState,
  gatewayArgs,
  HOME_VOLUME,
  type HostUser,
  HUB_NETWORK,
  HUB_NETWORK_CREATE_ARGS,
  inspectArgs,
  keepaliveArgs,
  parseGateways,
  parseInspect,
  runArgs,
  sandboxHome,
  type SandboxSpec,
  sandboxSpec,
  specHash,
  userSetupArgs,
  VERSION_ARGS,
} from "./docker.ts";
import { DEFAULT_SANDBOX, type SandboxSettings } from "./settings.ts";
import {
  WINDOWS_INFO_ARGS,
  windowsDockerState,
  windowsProject,
  WSL_DEFAULT_USER,
} from "./windows.ts";

/** How the controller runs docker. */
export interface DockerCli {
  /**
   * Run `docker <args>` to completion: its exit code and output (ANSI and `\r` removed).
   * Rejects when docker cannot be started at all (not installed). `wsl` (Windows): run the
   * docker CLI inside that WSL distro instead (`wsl.exe -d <distro> --exec docker …`).
   */
  run(
    args: string[],
    opts?: { timeoutMs?: number; wsl?: string },
  ): Promise<{ code: number; out: string }>;
  /** Start a long-lived `docker <args>` (the keepalive). */
  keepalive(args: string[]): KeepaliveHandle;
}

/** A running keepalive. */
export interface KeepaliveHandle {
  /** Let the container outlive the app (the keepalive exits without stopping it). */
  release(): void;
  /** Settles when the keepalive process ended. */
  readonly done: Promise<void>;
}

export type SandboxPhase =
  | "off"
  | "unavailable"
  | "stopped"
  | "starting"
  | "running"
  | "error";

/** What Settings shows. */
export interface SandboxStatus {
  phase: SandboxPhase;
  /** Why it is unavailable or failed, or what it is doing while starting. */
  message?: string;
  container: string;
  image: string;
  /** ISO time the container started (running only). */
  startedAt?: string;
  /** The settings changed since the container was created: Restart applies them. */
  stale?: boolean;
  /** Docker's server version, once known. */
  docker?: string;
}

/** A running sandbox, ready for `docker exec`. */
export interface SandboxReady {
  container: string;
  /** The project folder mounted ("" for none). */
  project: string;
  /**
   * Extra addresses the hub should listen on (native Linux: the bridge gateway, or with the
   * network off the gateway of the internal hub network).
   */
  bridge: string[];
  /** The home folder inside. */
  home: string;
  /** `uid:gid` the tiles run as (native Linux), absent for root. */
  user?: string;
}

export interface SandboxFacts {
  /** `~/.qutty` on the host. */
  quttyDir: string;
  /** The host agent config folders that exist (`~/.claude`, `~/.codex`). */
  hostConfigs: string[];
  /** Native Linux Docker. */
  linux: boolean;
  /** The home volume (tests use their own). */
  volume?: string;
  /** The app's user (native Linux: the tiles run as it, unless it is root). */
  user?: HostUser;
  /**
   * Windows with Docker Desktop (lib/sandbox/windows.ts): `docker info` must show Linux
   * containers, the binds are Windows paths, and a project inside WSL is created through that
   * distro. `wslUser` asks a distro for its default user's ids (a WSL project's tiles run as it).
   */
  windows?: {
    wslUser?: (distro: string) => Promise<HostUser | undefined>;
  };
}

/** How long a pull may take; other commands get a minute. */
const PULL_MS = 30 * 60_000;
const RUN_MS = 60_000;

/** The last line or two of docker's output, for a message. */
function tail(out: string): string {
  const lines = out.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return lines.slice(-2).join(" ").slice(0, 300) || "docker failed";
}

/**
 * Why a WSL project's container was not created (Windows): docker's reason, and the setting that
 * gives the distro a docker CLI when it has none.
 */
export function wslCreateMessage(distro: string, out: string): string {
  const missing = /not found|no such file|cannot find|is not recognized/i
    .test(out);
  return missing
    ? `The project is inside WSL (${distro}), which has no docker command. In Docker Desktop, turn on Settings → Resources → WSL integration for ${distro}, then try again.`
    : `docker run (in WSL ${distro}): ${tail(out)}`;
}

export class SandboxController {
  readonly name: string;
  #docker: DockerCli;
  #facts: SandboxFacts;
  #settings: SandboxSettings = { ...DEFAULT_SANDBOX };
  #status: SandboxStatus;
  /** Serializes all async lifecycle mutations so phases are never overwritten out of order. */
  #opChain: Promise<void> = Promise.resolve();
  /** Active in-flight `ensure()` shared by concurrent callers until a stop/restart/reset occurs. */
  #ensuring: Promise<SandboxReady> | undefined;
  #keepalive: KeepaliveHandle | undefined;
  #bridge: string[] | undefined;
  /** The internal hub network's gateways (native Linux, network off), once known. */
  #hubGateways: string[] | undefined;
  /** The `startedAt` of the container run the user setup was done for. */
  #setupFor: string | undefined;
  #onChange: (status: SandboxStatus) => void;

  constructor(opts: {
    docker: DockerCli;
    name: string;
    facts: SandboxFacts;
    onChange?: (status: SandboxStatus) => void;
  }) {
    this.#docker = opts.docker;
    this.name = opts.name;
    this.#facts = opts.facts;
    this.#onChange = opts.onChange ?? (() => {});
    this.#status = {
      phase: "off",
      container: this.name,
      image: this.#settings.image,
    };
  }

  get settings(): SandboxSettings {
    return { ...this.#settings };
  }

  status(): SandboxStatus {
    return { ...this.#status };
  }

  /** Windows: each WSL distro's default user, once asked. */
  #wslUsers = new Map<string, HostUser>();

  #spec(): SandboxSpec {
    const { windows, user, ...facts } = this.#facts;
    if (!windows) {
      return sandboxSpec(this.#settings, {
        name: this.name,
        ...facts,
        ...(user ? { user } : {}),
      });
    }
    const distro = this.#wslDistro();
    const wslUser = distro === undefined
      ? undefined
      : this.#wslUsers.get(distro) ?? WSL_DEFAULT_USER;
    return sandboxSpec(this.#settings, {
      name: this.name,
      ...facts,
      windows: true,
      ...(wslUser ? { user: { ...wslUser } } : user ? { user } : {}),
    });
  }

  /** Windows: the WSL distro the project is in, if it is. */
  #wslDistro(): string | undefined {
    if (!this.#facts.windows || !this.#settings.project) return undefined;
    const p = windowsProject(this.#settings.project);
    return p.kind === "wsl" ? p.distro : undefined;
  }

  /** Windows, a WSL project: ask its distro for the default user's ids (once). */
  async #askWslUser(): Promise<void> {
    const distro = this.#wslDistro();
    const ask = this.#facts.windows?.wslUser;
    if (distro === undefined || !ask || this.#wslUsers.has(distro)) return;
    const found = await ask(distro).catch(() => undefined);
    this.#wslUsers.set(distro, found ?? { ...WSL_DEFAULT_USER });
  }

  /** The stale mark for a running container: whether its settings changed (never throws). */
  #isStale(): boolean {
    try {
      return this.#created !== specHash(this.#spec());
    } catch {
      return true;
    }
  }

  #set(patch: Partial<SandboxStatus>, replace = false): void {
    const base: SandboxStatus = replace
      ? {
        phase: this.#status.phase,
        container: this.name,
        image: this.#settings.image,
        ...(this.#status.docker ? { docker: this.#status.docker } : {}),
      }
      : this.#status;
    this.#status = { ...base, ...patch, image: this.#settings.image };
    this.#onChange(this.status());
  }

  get #isOff(): boolean {
    return this.#settings.mode === "off";
  }

  #enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.#opChain.then(op, op);
    this.#opChain = run.then(() => {}, () => {});
    return run;
  }

  /** New settings from the page. A running container keeps running (stale if they differ). */
  configure(settings: SandboxSettings): SandboxStatus {
    const before = this.#settings;
    this.#settings = { ...settings };
    if (settings.keepRunning !== before.keepRunning) this.#applyKeep();
    const phase = this.#status.phase;
    if (settings.mode === "off" && phase !== "running") {
      this.#set({ phase: "off" }, true);
    } else if (phase === "off") {
      this.#set({ phase: "stopped" }, true);
      void this.#enqueue(() => this.#checkRaw(true));
    } else if (phase === "running") {
      this.#set({ stale: this.#isStale() });
    } else this.#set({});
    return this.status();
  }

  /** The config hash of the running container. */
  #created: string | undefined;

  /** Whether docker can be used: sets `unavailable` (with why) or leaves the phase. */
  check(): Promise<boolean> {
    return this.#enqueue(() => this.#checkRaw(false));
  }

  async #checkRaw(background: boolean): Promise<boolean> {
    if (background && this.#settings.mode === "off") return false;
    if (this.#facts.windows) return await this.#checkWindows(background);
    let r: { code: number; out: string };
    try {
      r = await this.#docker.run(VERSION_ARGS, { timeoutMs: 15_000 });
    } catch (e) {
      if (background && this.#settings.mode === "off") return false;
      this.#set({
        phase: "unavailable",
        message: `Docker is not installed (${
          e instanceof Error ? e.message : String(e)
        }). Install Docker Desktop to use the sandbox.`,
      }, true);
      return false;
    }
    if (background && this.#settings.mode === "off") return false;
    const version = r.out.split("\n").map((l) => l.trim()).find((l) =>
      /^\d+\.\d+/.test(l)
    );
    if (r.code !== 0 || !version) {
      this.#set({
        phase: "unavailable",
        message:
          "Docker is not running. Start Docker Desktop (or the docker service), then try again.",
      }, true);
      return false;
    }
    this.#available(version);
    return true;
  }

  /** Docker usable at `version`: out of `unavailable`, or the version noted. */
  #available(version: string): void {
    if (this.#status.phase === "unavailable") {
      this.#set(
        {
          phase: this.#settings.mode === "off" ? "off" : "stopped",
          docker: version,
        },
        true,
      );
    } else this.#set({ docker: version });
  }

  /**
   * Windows: `docker info` says whether Docker Desktop is installed, running, and running Linux
   * containers (lib/sandbox/windows.ts `windowsDockerState`).
   */
  async #checkWindows(background: boolean): Promise<boolean> {
    const r = await this.#docker.run(WINDOWS_INFO_ARGS, { timeoutMs: 15_000 })
      .catch(() => undefined);
    if (background && this.#settings.mode === "off") return false;
    const state = windowsDockerState(r);
    if (!state.ok) {
      this.#set({ phase: "unavailable", message: state.message }, true);
      return false;
    }
    this.#available(state.version);
    return true;
  }

  /** Make sure the container runs (one attempt at a time; callers share it). */
  ensure(): Promise<SandboxReady> {
    if (this.#settings.mode === "off") {
      return Promise.reject(
        new Error("the sandbox is off (Settings → Sandbox)"),
      );
    }
    if (!this.#ensuring) {
      const run = this.#enqueue(() => this.#ensureRaw()).finally(() => {
        if (this.#ensuring === run) this.#ensuring = undefined;
      });
      this.#ensuring = run;
    }
    return this.#ensuring;
  }

  async #ensureRaw(): Promise<SandboxReady> {
    if (this.#isOff) {
      throw new Error("the sandbox is off (Settings → Sandbox)");
    }
    try {
      if (!(await this.#checkRaw(false))) throw new Error(this.#status.message);
      if (this.#isOff) {
        throw new Error("the sandbox is off (Settings → Sandbox)");
      }
      await this.#askWslUser();
      const spec = this.#spec();
      const hash = specHash(spec);
      let state = await this.#inspect();
      if (state && !state.running) {
        // Started again as it was; changed, or unable to start as it was (its network was
        // removed, …), it is made anew.
        if (!(state.config === hash && await this.#start(spec))) {
          await this.#docker.run(["rm", "-f", this.name], {
            timeoutMs: RUN_MS,
          });
          state = undefined;
        }
      }
      if (!state) await this.#create(spec);
      state = await this.#inspect();
      if (!state?.running) throw new Error("the container did not start");
      // How the running container was made (a stale one keeps its own user until Restart).
      const user = state.user || undefined;
      await this.#setupUser(user, state.startedAt);
      if (this.#isOff) {
        await this.#stopRaw();
        throw new Error("the sandbox is off (Settings → Sandbox)");
      }
      this.#created = state.config;
      this.#applyKeep();
      this.#set({
        phase: "running",
        startedAt: state.startedAt,
        stale: state.config !== hash,
      }, true);
      return {
        container: this.name,
        project: this.#settings.project,
        bridge: await this.#bridgeAddresses(spec),
        home: sandboxHome(user),
        ...(user ? { user } : {}),
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (this.#status.phase !== "unavailable" && !this.#isOff) {
        this.#set({ phase: "error", message }, true);
      }
      throw new Error(message);
    }
  }

  /** `docker start` of the stopped container; false when it failed. */
  async #start(spec: SandboxSpec): Promise<boolean> {
    await this.#hubGateway(spec);
    this.#set({ phase: "starting", message: "starting the container" });
    const r = await this.#docker.run(["start", this.name], {
      timeoutMs: RUN_MS,
    });
    return r.code === 0;
  }

  async #create(spec: SandboxSpec): Promise<void> {
    const have = await this.#docker.run(
      ["image", "inspect", "--format", "{{.Id}}", spec.image],
      { timeoutMs: RUN_MS },
    );
    if (have.code !== 0) {
      this.#set({ phase: "starting", message: `pulling ${spec.image}` });
      await this.#must(["pull", spec.image], PULL_MS);
    }
    const hubGateway = await this.#hubGateway(spec);
    this.#set({ phase: "starting", message: "creating the container" });
    const args = runArgs(spec, hubGateway ? { hubGateway } : {});
    const distro = spec.windows?.distro;
    if (distro === undefined) {
      await this.#must(args, RUN_MS);
      return;
    }
    // A project inside WSL: only the docker CLI in that distro can mount its folders.
    const r = await this.#docker.run(args, { timeoutMs: RUN_MS, wsl: distro })
      .catch((e) => ({
        code: 127,
        out: e instanceof Error ? e.message : String(e),
      }));
    if (r.code !== 0) throw new Error(wslCreateMessage(distro, r.out));
  }

  /**
   * Native Linux with the network off: the internal hub network's gateway, the network created
   * first when it is missing. `undefined` elsewhere, or when it cannot be had (then the
   * container gets no network at all, and no hub).
   */
  async #hubGateway(spec: SandboxSpec): Promise<string | undefined> {
    if (!spec.linux || spec.network) return undefined;
    const gateways = async () => {
      const r = await this.#docker.run(gatewayArgs(HUB_NETWORK), {
        timeoutMs: RUN_MS,
      });
      return r.code === 0 ? parseGateways(r.out) : undefined;
    };
    let found = await gateways();
    if (found === undefined) {
      await this.#docker.run(HUB_NETWORK_CREATE_ARGS, { timeoutMs: RUN_MS });
      found = await gateways();
    }
    this.#hubGateways = found ?? [];
    return this.#hubGateways[0];
  }

  /** The host user's passwd entry and home inside, once per container start (native Linux). */
  async #setupUser(
    user: string | undefined,
    startedAt: string,
  ): Promise<void> {
    if (!user || this.#setupFor === startedAt) return;
    this.#set({ phase: "starting", message: "setting up your user" });
    await this.#must(userSetupArgs(this.name, user), PULL_MS);
    this.#setupFor = startedAt;
  }

  async #must(args: string[], timeoutMs: number): Promise<string> {
    const r = await this.#docker.run(args, { timeoutMs });
    if (r.code !== 0) throw new Error(`docker ${args[0]}: ${tail(r.out)}`);
    return r.out;
  }

  async #inspect(): Promise<ContainerState | undefined> {
    const r = await this.#docker.run(inspectArgs(this.name), {
      timeoutMs: RUN_MS,
    });
    return r.code === 0 ? parseInspect(r.out) : undefined;
  }

  async #bridgeAddresses(spec: SandboxSpec): Promise<string[]> {
    if (!spec.linux) return [];
    if (!spec.network) {
      if (this.#hubGateways === undefined) await this.#hubGateway(spec);
      return [...(this.#hubGateways ?? []).slice(0, 1)];
    }
    if (this.#bridge) return this.#bridge;
    const r = await this.#docker.run(BRIDGE_ARGS, { timeoutMs: RUN_MS });
    this.#bridge = r.code === 0 ? parseGateways(r.out) : [];
    return this.#bridge;
  }

  /** Start or release the keepalive to match "keep running" (only while running). */
  #applyKeep(): void {
    if (this.#settings.keepRunning) {
      this.#keepalive?.release();
      this.#keepalive = undefined;
      return;
    }
    if (this.#keepalive || this.#created === undefined) return;
    const handle = this.#docker.keepalive(
      keepaliveArgs(this.name, this.#facts.windows !== undefined),
    );
    this.#keepalive = handle;
    void handle.done.then(() => {
      if (this.#keepalive === handle) this.#keepalive = undefined;
    });
  }

  /** Stop the container (its tiles end). */
  stop(): Promise<SandboxStatus> {
    this.#ensuring = undefined;
    return this.#enqueue(() => this.#stopRaw());
  }

  async #stopRaw(): Promise<SandboxStatus> {
    this.#keepalive?.release();
    this.#keepalive = undefined;
    this.#created = undefined;
    await this.#docker.run(["stop", "-t", "2", this.name], {
      timeoutMs: RUN_MS,
    }).catch(() => {});
    this.#set(
      { phase: this.#settings.mode === "off" ? "off" : "stopped" },
      true,
    );
    return this.status();
  }

  /** Stop and start again; with changed settings the container is created anew. */
  restart(): Promise<SandboxStatus> {
    this.#ensuring = undefined;
    return this.#enqueue(() => this.#restartRaw());
  }

  async #restartRaw(): Promise<SandboxStatus> {
    const stale = this.#status.stale === true ||
      (this.#created !== undefined && this.#isStale());
    await this.#stopRaw();
    if (stale) {
      await this.#docker.run(["rm", "-f", this.name], { timeoutMs: RUN_MS })
        .catch(() => {});
    }
    if (this.#settings.mode !== "off") {
      await this.#ensureRaw().catch(() => {});
    }
    return this.status();
  }

  /**
   * Remove the container and the home volume (agent logins and tools installed in `$HOME` go
   * with it). Fails while another window's sandbox still uses the volume.
   */
  resetVolume(): Promise<SandboxStatus> {
    this.#ensuring = undefined;
    return this.#enqueue(() => this.#resetVolumeRaw());
  }

  async #resetVolumeRaw(): Promise<SandboxStatus> {
    await this.#stopRaw();
    await this.#docker.run(["rm", "-f", this.name], { timeoutMs: RUN_MS })
      .catch(() => {});
    const volume = this.#facts.volume ?? HOME_VOLUME;
    let r: { code: number; out: string };
    try {
      r = await this.#docker.run(["volume", "rm", volume], {
        timeoutMs: RUN_MS,
      });
    } catch (e) {
      this.#set({
        phase: "error",
        message: `docker volume rm: ${
          e instanceof Error ? e.message : String(e)
        }`,
      });
      return this.status();
    }
    if (r.code !== 0 && !/no such volume/i.test(r.out)) {
      this.#set({
        phase: "error",
        message: `docker volume rm: ${tail(r.out)}`,
      });
    }
    return this.status();
  }
}
