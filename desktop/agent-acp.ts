// An agent tile's session on an Agent Client Protocol agent (lib/agent/acp.ts: JSON-RPC over
// stdio), run the way the Codex adapter runs `codex app-server` (desktop/agent-codex.ts): in a
// hidden PTY of the PTY host, never shown in a tile and not tapped by the hub's mirrors. The agent
// uses the user's own login and config, with the tile's hub variables set (its socket), and gets
// the hub's MCP server in `session/new`'s `mcpServers`, so it is a hub peer like any agent tile.
//
// Which agent is an `AcpProfile`: its executable and arguments. Antigravity is the first
// (`antigravityProfile`): `agy acp`, with `--sandbox` when the tile's Sandbox is on. `agy acp`
// takes no `--model`, `--effort` or `--mode` (`agy acp --help`, agy 1.5.24): those are set over
// the protocol once the session is open (`session/set_mode`, `session/set_config_option`).
//
// The wrapper (`acpAgentArgv`): `env` sets the variables, bash puts the terminal in raw mode,
// prints a ready line and runs the agent with its stdin a pipe from the terminal. Each JSON-RPC
// message is one line each way. Permission questions arrive as the agent's requests and are asked
// in the tile through `hooks.approve` (the session layer), not through the hub's `approve_tool`.
//
// On Windows the agent runs as a plain child process with piped stdio instead
// (desktop/agent-process.ts, lib/agent/spawn.ts): `agy.exe` directly, a batch file through
// cmd.exe.

import { cliVersionEvent, envGet, ExitLog } from "./agent-claude.ts";
import { resolveProgram } from "./pty.ts";
import { type AgentProcess, startAgentProcess } from "./agent-process.ts";
import { acpAgentLaunch } from "../lib/agent/spawn.ts";
import type {
  AgentAdapter,
  AgentHooks,
  AgentLivePatch,
  AgentMessage,
  AgentSessionSpec,
  AgentSink,
} from "../lib/agent/adapter.ts";
import {
  ACP_READY,
  AcpClient,
  type AcpFs,
  MAX_ACP_READ_BYTES,
} from "../lib/agent/acp.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { parentDir } from "../lib/os-path.ts";
import type { PastSession } from "../lib/agent/past-sessions.ts";
import type { TestedCli } from "../lib/agent/cli-version.ts";
import type { AcpLaunchSpec } from "../lib/agent/acp-registry.ts";
import { HUB_ENV_NAMES } from "../lib/hub/wiring.ts";

/** How long the agent may take to get its terminal ready and answer the handshake. */
const START_TIMEOUT_MS = 30_000;

/** An ACP agent: what to run. */
export interface AcpProfile {
  /** What the tile calls it (`Antigravity`). */
  label: string;
  /** Its executable's name, looked up like the `+` picker does. */
  program: string;
  /** The arguments that start its ACP server on stdio, for a session spec. */
  args(spec: AgentSessionSpec): string[];
  /** Optional extra environment variables (hub env vars always take precedence). */
  env?: Readonly<Record<string, string>>;
  /** Its entry in lib/agent/cli-version.ts `TESTED_CLI` (its `--version` is checked). */
  cli?: TestedCli;
}

/**
 * Antigravity: `agy acp`, sandboxed (`--sandbox`: "terminal restrictions enabled") when the
 * tile's Sandbox is on.
 */
export const antigravityProfile: AcpProfile = {
  label: "Antigravity",
  program: "agy",
  args: (spec) => ["acp", ...(spec.sandbox ? ["--sandbox"] : [])],
  cli: "agy",
};

/** Gemini CLI: `gemini --acp`, sandboxed (`--sandbox`) when the tile's Sandbox is on. */
export const geminiProfile: AcpProfile = {
  label: "Gemini CLI",
  program: "gemini",
  args: (spec) => ["--acp", ...(spec.sandbox ? ["--sandbox"] : [])],
};

/** OpenCode: `opencode acp`. */
export const opencodeProfile: AcpProfile = {
  label: "OpenCode",
  program: "opencode",
  args: () => ["acp"],
};

/** Goose (Block / AAIF): `goose acp`. */
export const gooseProfile: AcpProfile = {
  label: "Goose",
  program: "goose",
  args: () => ["acp"],
};

/** Build an {@linkcode AcpProfile} from a user-configured custom ACP provider launch spec. */
export function customAcpProfile(launch: AcpLaunchSpec): AcpProfile {
  return {
    label: launch.label,
    program: launch.program,
    args: () => [...launch.args],
    ...(launch.env ? { env: launch.env } : {}),
  };
}

/** Built-in ACP profiles keyed by {@linkcode AgentKind}. */
export const BUILTIN_ACP_PROFILES: Readonly<
  Partial<Record<NonNullable<AgentSessionSpec["agent"]>, AcpProfile>>
> = {
  antigravity: antigravityProfile,
  gemini: geminiProfile,
  opencode: opencodeProfile,
  goose: gooseProfile,
};

/** Resolve the {@linkcode AcpProfile} for `spec`, or `undefined` if `spec` is not an ACP agent. */
export function acpProfileFor(spec: AgentSessionSpec): AcpProfile | undefined {
  if (spec.agent === "acp") {
    return spec.acp ? customAcpProfile(spec.acp) : undefined;
  }
  return spec.agent ? BUILTIN_ACP_PROFILES[spec.agent] : undefined;
}

/**
 * The hub's MCP server as an entry of `session/new`'s `mcpServers` (ACP's stdio server:
 * `name`, `command`, `args`, `env` as name / value pairs): the tile's hub variables go in the
 * entry itself, since an agent starts its MCP servers with an environment of its choosing.
 */
export function acpHubServer(
  mcp: string,
  env: Readonly<Record<string, string>>,
): Record<string, unknown> {
  return {
    name: "qutty",
    command: mcp,
    args: [],
    env: HUB_ENV_NAMES.flatMap((name) =>
      env[name] ? [{ name, value: env[name] }] : []
    ),
  };
}

const encoder = new TextEncoder();

/**
 * The real file system for an agent's `fs/read_text_file` and `fs/write_text_file`.
 * Uses `Deno.realPath` for canonical containment checks, enforces a read byte cap before
 * buffering, and writes via `writeFileAtomic` (libc/kernel32) so packaged builds without
 * `--allow-write` can write approved in-workspace files cleanly.
 */
const acpFs: AcpFs = {
  realPath: (path) => Deno.realPath(path),
  read: async (path, maxBytes = MAX_ACP_READ_BYTES) => {
    const st = await Deno.stat(path);
    if (!st.isFile) throw new Error("path is not a regular file");
    if (st.size > maxBytes) {
      throw new Error(`file exceeds ${maxBytes} byte read limit`);
    }
    return await Deno.readTextFile(path);
  },
  write: (path, content) => {
    const dir = parentDir(path);
    if (dir) ensureDir(dir, 0o755);
    writeFileAtomic(path, encoder.encode(content), 0o644);
    return Promise.resolve();
  },
};

export interface AcpAgentOptions {
  profile: AcpProfile;
  /** The tile's hub variables (its socket). */
  env: Record<string, string>;
  /** The hub's MCP server executable (`~/.qutty/bin/qutty-mcp`; absent: no hub server). */
  hubMcp?: string;
  /** The agent's executable (default: `profile.program`, looked up). */
  program?: string;
  /** Qutty's version (the client info the agent logs). */
  version?: string;
  /** Disable `fs/read_text_file` & `fs/write_text_file` capabilities (used by the companion brain). */
  noFs?: boolean;
}

/** An ACP agent as an {@linkcode AgentAdapter}. */
export class AcpAgentAdapter implements AgentAdapter {
  readonly label: string;
  readonly images = true;
  #opts: AcpAgentOptions;
  #proc: AgentProcess | undefined;
  #client: AcpClient | undefined;
  #log: ExitLog;
  #stopped = false;

  constructor(opts: AcpAgentOptions) {
    this.#opts = opts;
    this.label = opts.profile.label;
    this.#log = new ExitLog(opts.profile.label);
  }

  async start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void> {
    const { profile } = this.#opts;
    const program = this.#opts.program ??
      await resolveProgram(profile.program);
    if (!program) {
      throw new Error(
        `${profile.label} is not installed (no \`${profile.program}\` on PATH)`,
      );
    }
    if (profile.cli) {
      void cliVersionEvent(profile.cli, program).then((e) => {
        if (e && !this.#stopped) sink.event(e);
      });
    }
    sink.event({
      kind: "permissionVia",
      via:
        "ACP session/request_permission (Allow always: Qutty's scoped rule, answered allow_once)",
      at: Date.now(),
    });
    await this.#launch(
      program,
      spec,
      sink,
      hooks,
      (client) => client.open(spec),
    );
  }

  /**
   * Folder `cwd`'s past sessions (`session/list`), asked of a short-lived agent process that
   * starts no session; `undefined` when the agent does not list its sessions.
   */
  async listSessions(cwd: string): Promise<PastSession[] | undefined> {
    const { profile } = this.#opts;
    const program = this.#opts.program ??
      await resolveProgram(profile.program);
    if (!program) {
      throw new Error(
        `${profile.label} is not installed (no \`${profile.program}\` on PATH)`,
      );
    }
    try {
      return await this.#launch(
        program,
        { cwd },
        { event: () => {} },
        { approve: () => Promise.resolve("deny") },
        (client) => client.listSessions(cwd),
        false,
      );
    } finally {
      this.stop();
    }
  }

  /** Start the agent's process (desktop/agent-process.ts) and run `run` on its client once it is ready. */
  async #launch<T>(
    program: string,
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
    run: (client: AcpClient) => Promise<T>,
    allowFs = !this.#opts.noFs && !spec.sandbox,
  ): Promise<T> {
    const { profile } = this.#opts;
    let ready: () => void = () => {};
    let failed: (e: Error) => void = () => {};
    const started = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    let isReady = false;
    const client = new AcpClient({
      write: async (line) => {
        if (!this.#proc) throw new Error("the session is not running");
        await this.#proc.write(`${line}\n`);
      },
      sink: {
        event: (e) => {
          if (e.kind === "log") this.#log.remember(e.message);
          else if (e.kind === "stderr") this.#log.remember(e.text);
          sink.event(e);
        },
      },
      hooks,
      label: profile.label,
      ...(allowFs ? { fs: acpFs } : {}),
      mcpServers: this.#opts.hubMcp
        ? [acpHubServer(this.#opts.hubMcp, this.#opts.env)]
        : [],
      ...(this.#opts.version ? { version: this.#opts.version } : {}),
    });
    this.#client = client;
    this.#proc = await startAgentProcess(
      acpAgentLaunch(
        {
          program,
          args: profile.args(spec),
          env: { ...profile.env, ...this.#opts.env },
        },
        Deno.build.os,
        envGet,
      ),
      spec.cwd,
      ACP_READY,
      {
        ready: () => {
          isReady = true;
          ready();
        },
        data: (chunk) => client.push(chunk),
        stderr: (text) => {
          this.#log.remember(text);
          sink.event({ kind: "stderr", text, at: Date.now() });
        },
        exit: (exit) => {
          const reason = this.#log.reason(exit);
          this.#proc = undefined;
          client.close(reason);
          if (!isReady) failed(new Error(reason));
          else if (!this.#stopped) {
            sink.event({ kind: "exit", reason, at: Date.now() });
          }
        },
      },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${profile.label} did not start in time`)),
        START_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([started.then(() => run(client)), timeout]);
    } catch (e) {
      this.stop();
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async send(message: AgentMessage): Promise<void> {
    if (!this.#client || !this.#proc) {
      throw new Error("the session is not running");
    }
    await this.#client.send(message);
  }

  async interrupt(): Promise<void> {
    await this.#client?.interrupt();
  }

  async configure(patch: AgentLivePatch): Promise<boolean> {
    if (!this.#client || !this.#proc) return false;
    return await this.#client.configure(patch);
  }

  stop(): void {
    this.#stopped = true;
    this.#client?.close("stopped");
    this.#proc?.kill();
  }
}
