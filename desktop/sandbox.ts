// The shared Docker sandbox: a desktop extension (`sandbox`) beside `pty`, `ssh` and `hub`. One
// long-lived container per window that every sandboxed tile `docker exec`s into, so agents share
// one filesystem, process space and set of tools without touching the Mac. The rules (command
// lines, lifecycle) live in lib/sandbox/; this file runs docker and wires the PTY host:
//
// - Every `docker` command runs in a hidden PTY of this module (the pattern desktop/ssh.ts uses
//   for scp): every program the app starts goes through the PTY path. A sandboxed tile is a
//   program spawn of `docker exec -it …` through the PTY extension (desktop/pty.ts asks this
//   module's `SandboxProvider` for the argv), so no permission is added.
// - The container starts on the first sandboxed tile (or `ensure`, which the page calls first so
//   a long image pull is not cut short by the 30 s method timeout), and stops with the app: a
//   keepalive `docker exec -i` in a hidden PTY ends when the app exits or crashes, and its
//   container side then stops the container. "Keep running" releases it.
// - Agents inside reach the hub over TCP + token (desktop/hub.ts `tcpEndpoint`). On native
//   Linux the tiles run as the app's user (`getuid`/`getgid` through libc, like the hub: no
//   `--allow-sys`), so files they make in the project are the user's.
// - Denext 4.12 has no window-closed hook: a second window's container stops when the app quits.
// - Windows needs Docker Desktop in Linux containers mode (lib/sandbox/windows.ts has the rules):
//   docker.exe from PATH or Docker Desktop's folders, `-v` binds of Windows paths (the project at
//   its WSL-style path, `/mnt/c/…`), a WSL project created through that distro's docker, and the
//   hub reached at `host.docker.internal`, which Docker Desktop forwards to the hub's 127.0.0.1
//   listener. The tiles run as root (a WSL project's: as the distro's user); `getuid`/`getgid`
//   are POSIX only.
//
// Nothing here may throw into the app's startup: without Docker the sandbox is `unavailable`
// and Settings says why.

import { defineDesktopExtension } from "denext/desktop";
import { emptyInput, objectSchema } from "./schema.ts";
import {
  PtyHost,
  resolveProgram,
  type SandboxCommand,
  type SandboxRequest,
  setSandboxProvider,
} from "./pty.ts";
import type { PtyDataEvent, PtyExitEvent } from "./pty.ts";
import {
  containerName,
  execArgs,
  sandboxCommand,
  sandboxWorkdir,
} from "../lib/sandbox/docker.ts";
import { workspaces } from "./workspace-host.ts";
import {
  type DockerCli,
  type KeepaliveHandle,
  SandboxController,
  type SandboxFacts,
  type SandboxReady,
  type SandboxStatus,
} from "../lib/sandbox/lifecycle.ts";
import {
  type SandboxSettings,
  sanitizeSandbox,
} from "../lib/sandbox/settings.ts";
import { hubPaths } from "../lib/hub/launch.ts";
import {
  containerCommand,
  containerShell,
  SANDBOX_HUB_HOST_DIR,
  windowsDockerCandidates,
  windowsWorkdir,
} from "../lib/sandbox/windows.ts";
import type { HostUser } from "../lib/sandbox/docker.ts";
import { joinLike } from "../lib/os-path.ts";
import { getgid, getuid } from "./hub-socket.ts";
import { homeDir, hostOs } from "./os/env.ts";

export type { SandboxStatus };

const IS_WINDOWS = hostOs === "windows";

// ---------------------------------------------------------------------------------------------
// docker, through hidden PTYs
// ---------------------------------------------------------------------------------------------

/** Where docker lives when a Finder-launched app's `PATH` does not have it. */
function dockerCandidates(home: string | undefined): string[] {
  if (IS_WINDOWS) {
    return windowsDockerCandidates((n) => {
      try {
        return Deno.env.get(n);
      } catch {
        return undefined;
      }
    });
  }
  return [
    "docker",
    "/usr/local/bin/docker",
    "/opt/homebrew/bin/docker",
    "/Applications/Docker.app/Contents/Resources/bin/docker",
    ...(home ? [`${home}/.docker/bin/docker`] : []),
    "/usr/bin/docker",
  ];
}

/** The docker executable, or `undefined` when it is not installed. */
export async function findDocker(
  home = homeDir(),
): Promise<string | undefined> {
  for (const c of dockerCandidates(home)) {
    const path = await resolveProgram(c);
    if (path) return path;
  }
  return undefined;
}

// deno-lint-ignore no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r/g;

interface Run {
  out: string;
  exit?: PtyExitEvent;
  done: (exit: PtyExitEvent) => void;
}

/** {@linkcode DockerCli} over hidden PTYs: one per command. */
export class PtyDockerCli implements DockerCli {
  #host: PtyHost;
  #runs = new Map<string, Run>();
  #early = new Map<string, { out: string; exit?: PtyExitEvent }>();
  #docker: Promise<string | undefined> | undefined;
  #find: () => Promise<string | undefined>;

  constructor(
    opts: {
      find?: () => Promise<string | undefined>;
    } = {},
  ) {
    this.#find = opts.find ?? (() => findDocker());
    this.#host = new PtyHost((event, data) => {
      const id = (data as { id: string }).id;
      const run = this.#runs.get(id);
      const early = run ?? this.#early.get(id) ??
        (this.#early.set(id, { out: "" }).get(id)!);
      if (event === "data") early.out += (data as PtyDataEvent).data;
      else {
        early.exit = data as PtyExitEvent;
        run?.done(early.exit);
      }
    });
  }

  /** The docker path (looked up once; again after a miss, in case it was installed since). */
  async #path(): Promise<string> {
    const found = await (this.#docker ??= this.#find());
    if (!found) {
      this.#docker = undefined;
      throw new Error("no docker on PATH or in the usual places");
    }
    return found;
  }

  /**
   * Start `docker <args>` in a hidden PTY; with `wsl`, `<command> <args>` inside that WSL distro
   * instead (`wsl.exe -d <distro> --exec <command> …`; `command` is docker unless said).
   */
  async #spawn(
    args: string[],
    wsl?: string,
    command = "docker",
  ): Promise<string> {
    let program: string;
    if (wsl === undefined) program = await this.#path();
    else {
      const exe = await resolveProgram("wsl");
      if (!exe) throw new Error("WSL is not installed");
      program = exe;
      args = ["-d", wsl, "--exec", command, ...args];
    }
    const cwd = IS_WINDOWS ? homeDir() ?? "C:\\" : "/";
    const { id } = await this.#host.spawn(
      { cols: 400, rows: 50, program, args, cwd },
      { owner: "sandbox" },
    );
    return id;
  }

  async run(
    args: string[],
    opts: { timeoutMs?: number; wsl?: string } = {},
  ): Promise<{ code: number; out: string }> {
    return await this.#collect(
      await this.#spawn(args, opts.wsl),
      opts.timeoutMs,
    );
  }

  /** Windows: the ids of WSL distro `distro`'s default user (`id -u`, `id -g` there). */
  async wslUser(distro: string): Promise<HostUser | undefined> {
    const id = await this.#spawn(["-c", "id -u; id -g"], distro, "sh");
    const r = await this.#collect(id, 30_000);
    const [uid, gid] = r.out.split("\n").map((l) => l.trim()).filter((l) =>
      /^\d+$/.test(l)
    ).map(Number);
    return r.code === 0 && uid !== undefined && gid !== undefined
      ? { uid, gid }
      : undefined;
  }

  /** Wait for hidden PTY `id` to end: its exit code and output (ANSI and `\r` removed). */
  async #collect(
    id: string,
    timeoutMs = 60_000,
  ): Promise<{ code: number; out: string }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exit = await new Promise<PtyExitEvent>((resolve) => {
      const early = this.#early.get(id);
      this.#early.delete(id);
      const run: Run = { out: early?.out ?? "", done: resolve };
      this.#runs.set(id, run);
      if (early?.exit) resolve(early.exit);
      timer = setTimeout(() => {
        this.#host.kill(id);
        resolve({ id, exitCode: 124, signal: null });
      }, timeoutMs);
    });
    clearTimeout(timer);
    const out = (this.#runs.get(id)?.out ?? "").replace(ANSI, "");
    this.#runs.delete(id);
    return { code: exit.signal ? 128 + exit.signal : exit.exitCode, out };
  }

  keepalive(args: string[]): KeepaliveHandle {
    let release = () => {};
    const done = (async () => {
      const id = await this.#spawn(args);
      // Windows: a console line ends with Enter's `\r` (the keepalive accepts `keep\r`).
      const line = IS_WINDOWS ? "keep\r" : "keep\n";
      release = () => void this.#host.write(id, line).catch(() => {});
      await new Promise<void>((resolve) => {
        const early = this.#early.get(id);
        this.#early.delete(id);
        this.#runs.set(id, { out: "", done: () => resolve() });
        if (early?.exit) resolve();
      });
      this.#runs.delete(id);
    })().catch((e) => console.error("sandbox: keepalive failed", e));
    return { release: () => release(), done };
  }
}

// ---------------------------------------------------------------------------------------------
// The windows' sandboxes
// ---------------------------------------------------------------------------------------------

/** One controller per window, and the {@linkcode SandboxProvider} the PTY host asks. */
export class SandboxService {
  #docker: DockerCli;
  #facts: SandboxFacts;
  #byWindow = new Map<string, SandboxController>();
  #dockerPath: () => Promise<string | undefined>;
  #names: (windowId: string) => string;
  #windows: boolean;

  constructor(opts: {
    docker: DockerCli;
    facts: SandboxFacts;
    dockerPath?: () => Promise<string | undefined>;
    /** The container name for a window (tests use their own). */
    names?: (windowId: string) => string;
  }) {
    this.#docker = opts.docker;
    this.#facts = opts.facts;
    this.#windows = opts.facts.windows !== undefined;
    this.#dockerPath = opts.dockerPath ?? (() => findDocker());
    this.#names = opts.names ?? containerName;
  }

  controller(windowId: string): SandboxController {
    let c = this.#byWindow.get(windowId);
    if (!c) {
      c = new SandboxController({
        docker: this.#docker,
        name: this.#names(windowId),
        facts: this.#facts,
      });
      this.#byWindow.set(windowId, c);
    }
    return c;
  }

  /**
   * Workspace `id` was ended: its container is stopped (unless "keep running" is on, which keeps
   * it beyond the app too) and its controller forgotten. Closing a window does not get here: a
   * detached workspace keeps its container for its running tiles.
   */
  async release(id: string): Promise<void> {
    const c = this.#byWindow.get(id);
    if (!c) return;
    this.#byWindow.delete(id);
    const { phase } = c.status();
    if (c.settings.keepRunning || phase !== "running" && phase !== "starting") {
      return;
    }
    await c.stop();
  }

  /** A sandboxed terminal's command: the window's container is started first if needed. */
  async prepare(req: SandboxRequest): Promise<SandboxCommand> {
    const ctl = this.controller(req.owner);
    const ready = await ctl.ensure();
    const file = await this.#dockerPath();
    if (!file) throw new Error("docker is not installed");
    return sandboxPrepared(file, ready, req, this.#windows);
  }
}

/**
 * The {@linkcode SandboxCommand} for a tile of a running sandbox. On Windows the folder is the
 * project's place under its WSL-style path (`/mnt/c/…`), a picked shell is used only when it is
 * a POSIX one (Git Bash's `bash.exe`: `bash`; PowerShell or cmd: the container's default), and an
 * agent's command is its bare name (`claude.cmd` → `claude`).
 */
export function sandboxPrepared(
  file: string,
  ready: SandboxReady,
  req: SandboxRequest,
  windows: boolean,
): SandboxCommand {
  const workdir = windows
    ? windowsWorkdir(ready.project, req.cwd, ready.home)
    : sandboxWorkdir(ready.project, req.cwd, ready.home);
  const shell = windows ? containerShell(req.shell) : req.shell;
  const agent = req.agent && windows
    ? { ...req.agent, name: containerCommand(req.agent.name) }
    : req.agent;
  return {
    file,
    cwd: workdir,
    alsoOn: ready.bridge,
    argv: (envNames, hubArgs) =>
      execArgs(ready.container, {
        workdir,
        envNames,
        ...(ready.user ? { user: ready.user } : {}),
        command: sandboxCommand({
          ...(shell ? { shell } : {}),
          ...(agent
            ? {
              agent: {
                name: agent.name,
                args: [...hubArgs, ...agent.args],
              },
            }
            : {}),
        }),
      }),
  };
}

/** The host user's ids for the sandbox's tiles: POSIX only (`getuid`/`getgid` throw on Windows). */
export function hostUser(
  os: string,
  ids: { uid: () => number; gid: () => number },
): HostUser | undefined {
  return os === "linux" ? { uid: ids.uid(), gid: ids.gid() } : undefined;
}

/** The host agent config folders that exist (for the opt-in read-only mount). */
async function hostConfigDirs(home: string): Promise<string[]> {
  const out: string[] = [];
  for (const d of [joinLike(home, ".claude"), joinLike(home, ".codex")]) {
    if ((await Deno.stat(d).catch(() => undefined))?.isDirectory) out.push(d);
  }
  return out;
}

let service: SandboxService | undefined;

function requireService(): SandboxService {
  if (!service) throw new Error("the sandbox is not available");
  return service;
}

const configureInput = objectSchema<{ settings: SandboxSettings }>((v) => ({
  settings: sanitizeSandbox(v.settings),
}));

/**
 * The workspace the calling window shows (desktop/workspace-host.ts): one container per
 * workspace, so a detached workspace's sandboxed tiles keep theirs. The main window's workspace is
 * `main`, the container name it always had.
 */
const windowOf = (ctx: { windowId?: string }) => {
  const window = ctx.windowId ?? "main";
  return workspaces.workspaceOfWindow(window) ?? window;
};

/** Run `act` on the calling window's controller. */
function onController(
  ctx: { windowId?: string },
  act: (c: SandboxController) => SandboxStatus | Promise<SandboxStatus>,
): SandboxStatus | Promise<SandboxStatus> {
  return act(requireService().controller(windowOf(ctx)));
}

/**
 * What the controllers are told about this machine. `quttyDir`: `~/.qutty`, mounted at its own
 * path; on Windows `~/.qutty\sandbox` (the hub's Linux files, desktop/hub.ts), mounted at
 * `/opt/qutty`.
 */
export function sandboxFacts(opts: {
  os: string;
  home: string;
  hostConfigs: string[];
  user?: HostUser;
  wslUser?: (distro: string) => Promise<HostUser | undefined>;
}): SandboxFacts {
  const dir = hubPaths(opts.home).dir;
  if (opts.os === "windows") {
    return {
      quttyDir: joinLike(dir, SANDBOX_HUB_HOST_DIR),
      hostConfigs: opts.hostConfigs,
      linux: false,
      windows: opts.wslUser ? { wslUser: opts.wslUser } : {},
    };
  }
  return {
    quttyDir: dir,
    hostConfigs: opts.hostConfigs,
    linux: opts.os === "linux",
    ...(opts.user ? { user: opts.user } : {}),
  };
}

export default defineDesktopExtension({
  name: "sandbox",
  setup: () => {
    const home = homeDir();
    if (!home) return;
    void hostConfigDirs(home).then((hostConfigs) => {
      const docker = new PtyDockerCli();
      const user = hostUser(Deno.build.os, { uid: getuid, gid: getgid });
      service = new SandboxService({
        docker,
        facts: sandboxFacts({
          os: hostOs,
          home,
          hostConfigs,
          ...(user ? { user } : {}),
          wslUser: (distro) => docker.wslUser(distro),
        }),
      });
      setSandboxProvider(service);
      const s = service;
      // Once ended and no tile moved to another window still runs in its container.
      workspaces.onRetired((id) => {
        s.release(id).catch((e) =>
          console.error(`sandbox: ${id} did not stop`, e)
        );
      });
    }).catch((e) => console.error("sandbox: not started", e));
  },
  methods: {
    /** The window's sandbox status (Settings → Sandbox polls it while shown). */
    status: {
      input: emptyInput,
      handler: (_args: unknown, ctx) => onController(ctx, (c) => c.status()),
    },
    /** The page's settings for its window (sent on load and on every change). */
    configure: {
      input: configureInput,
      handler: (args: unknown, ctx) =>
        onController(
          ctx,
          (c) => c.configure((args as { settings: SandboxSettings }).settings),
        ),
    },
    /** Docker installed and running? (Settings asks when shown.) */
    check: {
      input: emptyInput,
      handler: (_args: unknown, ctx) =>
        onController(ctx, async (c) => {
          await c.check();
          return c.status();
        }),
    },
    /** Start the window's container (a first pull can take minutes: no timeout). */
    ensure: {
      input: emptyInput,
      timeoutMs: false,
      handler: (_args: unknown, ctx) =>
        onController(ctx, async (c) => {
          await c.ensure();
          return c.status();
        }),
    },
    restart: {
      input: emptyInput,
      timeoutMs: false,
      handler: (_args: unknown, ctx) => onController(ctx, (c) => c.restart()),
    },
    stop: {
      input: emptyInput,
      timeoutMs: 120_000,
      handler: (_args: unknown, ctx) => onController(ctx, (c) => c.stop()),
    },
    resetVolume: {
      input: emptyInput,
      timeoutMs: 120_000,
      handler: (_args: unknown, ctx) =>
        onController(ctx, (c) => c.resetVolume()),
    },
  },
});
