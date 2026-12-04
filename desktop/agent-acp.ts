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

import { cliVersionEvent, ExitLog } from "./agent-claude.ts";
import { PtyHost, resolveProgram } from "./pty.ts";
import type { PtyDataEvent, PtyExitEvent } from "./pty.ts";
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
  acpAgentArgv,
  AcpClient,
  type AcpFs,
} from "../lib/agent/acp.ts";
import type { PastSession } from "../lib/agent/past-sessions.ts";
import type { TestedCli } from "../lib/agent/cli-version.ts";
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

/** The real file system for an agent's `fs/read_text_file` and `fs/write_text_file`. */
const acpFs: AcpFs = {
  read: (path) => Deno.readTextFile(path),
  write: (path, content) => Deno.writeTextFile(path, content),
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
}

/** An ACP agent as an {@linkcode AgentAdapter}. */
export class AcpAgentAdapter implements AgentAdapter {
  readonly label: string;
  readonly images = true;
  #opts: AcpAgentOptions;
  #host: PtyHost | undefined;
  #id: string | undefined;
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
      );
    } finally {
      this.stop();
    }
  }

  /** Start the agent's process in a hidden PTY and run `run` on its client once it is ready. */
  async #launch<T>(
    program: string,
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
    run: (client: AcpClient) => Promise<T>,
  ): Promise<T> {
    const { profile } = this.#opts;
    let ready: () => void = () => {};
    let failed: (e: Error) => void = () => {};
    const started = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    let isReady = false;
    let raw = "";
    const client = new AcpClient({
      write: async (line) => {
        if (!this.#host || !this.#id) {
          throw new Error("the session is not running");
        }
        await this.#host.write(this.#id, `${line}\n`);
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
      fs: acpFs,
      mcpServers: this.#opts.hubMcp
        ? [acpHubServer(this.#opts.hubMcp, this.#opts.env)]
        : [],
      ...(this.#opts.version ? { version: this.#opts.version } : {}),
    });
    this.#client = client;
    const host = new PtyHost((event, data) => {
      if (event === "data") {
        const chunk = (data as PtyDataEvent).data;
        if (!isReady) {
          raw += chunk;
          const at = raw.indexOf(ACP_READY);
          if (at < 0) return;
          isReady = true;
          const rest = raw.slice(at + ACP_READY.length);
          raw = "";
          ready();
          client.push(rest);
          return;
        }
        client.push(chunk);
        return;
      }
      const exit = data as PtyExitEvent;
      const reason = this.#log.reason(exit);
      this.#host = undefined;
      client.close(reason);
      if (!isReady) failed(new Error(reason));
      else if (!this.#stopped) {
        sink.event({ kind: "exit", reason, at: Date.now() });
      }
    });
    this.#host = host;
    const { program: wrapper, args } = acpAgentArgv({
      program,
      args: profile.args(spec),
      env: this.#opts.env,
    });
    const spawned = await host.spawn(
      { cols: 400, rows: 50, program: wrapper, args, cwd: spec.cwd },
      { owner: "agent" },
    );
    this.#id = spawned.id;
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
    if (!this.#client || !this.#host) {
      throw new Error("the session is not running");
    }
    await this.#client.send(message);
  }

  async interrupt(): Promise<void> {
    await this.#client?.interrupt();
  }

  async configure(patch: AgentLivePatch): Promise<boolean> {
    if (!this.#client || !this.#host) return false;
    return await this.#client.configure(patch);
  }

  stop(): void {
    this.#stopped = true;
    this.#client?.close("stopped");
    if (this.#host && this.#id) this.#host.kill(this.#id);
  }
}
