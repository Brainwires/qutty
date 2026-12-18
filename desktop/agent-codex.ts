// An agent tile's Codex session: `codex app-server` (JSON-RPC over stdio, lib/agent/codex-app-server.ts)
// run the way Claude Code's adapter runs `claude -p` (desktop/agent-claude.ts): in a hidden PTY of
// the PTY host, never shown in a tile and not tapped by the hub's mirrors. It uses the user's own
// Codex login and config (~/.codex), with the tile's hub variables set (its socket), so a Codex
// with Qutty's integration installed is a hub peer like any agent tile.
//
// The wrapper (`codexAgentArgv`): `env` sets the variables, bash puts the terminal in raw mode,
// prints a ready line and runs `codex app-server` with its stdin a pipe from the terminal. Each
// JSON-RPC message is one line each way. Approvals arrive as the server's requests and are asked
// in the tile through `hooks.approve` (the session layer), not through the hub's `approve_tool`.
//
// On Windows `codex app-server` runs as a plain child process with piped stdio instead
// (desktop/agent-process.ts, lib/agent/spawn.ts): `codex.exe` directly, npm's `codex.cmd` through
// cmd.exe.

import { cliVersionEvent, envGet, ExitLog } from "./agent-claude.ts";
import { resolveProgram } from "./pty.ts";
import { type AgentProcess, startAgentProcess } from "./agent-process.ts";
import { codexAgentLaunch } from "../lib/agent/spawn.ts";
import type {
  AgentAdapter,
  AgentHooks,
  AgentMessage,
  AgentSessionSpec,
  AgentSink,
} from "../lib/agent/adapter.ts";
import { CODEX_READY, CodexAppServer } from "../lib/agent/codex-app-server.ts";
import type { PastSession } from "../lib/agent/past-sessions.ts";

/** How long Codex may take to get its terminal ready and answer the handshake. */
const START_TIMEOUT_MS = 20_000;

export interface CodexAgentOptions {
  /** The tile's hub variables (its socket). */
  env: Record<string, string>;
  /** The `codex` executable (default: looked up like the `+` picker does). */
  codex?: string;
  /** Qutty's version (the client info Codex logs). */
  version?: string;
  /** Extra CLI flags passed to `codex app-server` (e.g. `-c mcp_servers.qutty.…`). */
  extraArgs?: readonly string[];
}

/** Codex as an {@linkcode AgentAdapter}. */
export class CodexAgentAdapter implements AgentAdapter {
  readonly label = "Codex";
  readonly images = true;
  #opts: CodexAgentOptions;
  #proc: AgentProcess | undefined;
  #client: CodexAppServer | undefined;
  #log = new ExitLog("Codex");
  #stopped = false;

  constructor(opts: CodexAgentOptions) {
    this.#opts = opts;
  }

  async start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void> {
    const codex = this.#opts.codex ?? await resolveProgram("codex");
    if (!codex) {
      throw new Error("Codex is not installed (no `codex` on PATH)");
    }
    void cliVersionEvent("codex", codex).then((e) => {
      if (e && !this.#stopped) sink.event(e);
    });
    sink.event({
      kind: "permissionVia",
      via: "Codex approval requests (Allow always: acceptForSession)",
      at: Date.now(),
    });
    await this.#launch(codex, spec, sink, hooks, (client) => client.open(spec));
  }

  /**
   * Folder `cwd`'s past threads (`thread/list`), asked of a short-lived `codex app-server` that
   * starts no thread.
   */
  async listThreads(cwd: string): Promise<PastSession[]> {
    const codex = this.#opts.codex ?? await resolveProgram("codex");
    if (!codex) {
      throw new Error("Codex is not installed (no `codex` on PATH)");
    }
    try {
      return await this.#launch(
        codex,
        { agent: "codex", cwd },
        { event: () => {} },
        { approve: () => Promise.resolve("deny") },
        (client) => client.listThreads(cwd),
      );
    } finally {
      this.stop();
    }
  }

  /** Start `codex app-server` (desktop/agent-process.ts) and run `run` on its client once it is ready. */
  async #launch<T>(
    codex: string,
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
    run: (client: CodexAppServer) => Promise<T>,
  ): Promise<T> {
    let ready: () => void = () => {};
    let failed: (e: Error) => void = () => {};
    const started = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    let isReady = false;
    const client = new CodexAppServer({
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
      ...(this.#opts.version ? { version: this.#opts.version } : {}),
    });
    this.#client = client;
    this.#proc = await startAgentProcess(
      codexAgentLaunch(
        {
          codex,
          env: this.#opts.env,
          ...(this.#opts.extraArgs ? { extraArgs: this.#opts.extraArgs } : {}),
        },
        Deno.build.os,
        envGet,
      ),
      spec.cwd,
      CODEX_READY,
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
        () => reject(new Error("Codex did not start in time")),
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

  stop(): void {
    this.#stopped = true;
    this.#client?.close("stopped");
    this.#proc?.kill();
  }
}
