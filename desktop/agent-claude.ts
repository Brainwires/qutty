// An agent tile's Claude Code session: headless `claude -p` in stream-json mode, run the way the
// companion's brain runs it (desktop/companion-brain.ts): in a hidden PTY of the PTY host (the
// app starts programs through the PTY path), never shown in a tile and not tapped by
// the hub's mirrors. It uses the user's own Claude Code login.
//
// The wrapper (lib/agent/claude-stream.ts `claudeAgentArgv`): `env` sets the agent tile's hub
// variables (QUTTY_SOCK, QUTTY_TILE_ID: its own socket, so it is a hub peer like any agent tile
// and its permission questions reach the tile), bash puts the terminal in raw mode, prints a ready
// line and runs Claude Code with its stdin a pipe from the terminal. Each user message is one
// JSON line written to the PTY; each output line is one event (ClaudeStreamParser). An interrupt
// is a `control_request` line.
//
// Permission questions come through the hub's `approve_tool` (`--permission-prompt-tool`). A
// Claude Code that refuses that flag (it is no longer in `--help`; 2.1.304 still parses it) ends
// before its first stream-json line with "error: unknown option '--permission-prompt-tool'": the
// adapter then starts it again without the flag, its questions come over the stdio control
// protocol (`can_use_tool`, answered here through `hooks.approve`), and the messages it never
// read are sent again. At start `claude --version` (read only) is recorded for the tile.

import { PtyHost, resolveProgram } from "./pty.ts";
import type { PtyDataEvent, PtyExitEvent } from "./pty.ts";
import {
  type AgentAdapter,
  type AgentEvent,
  type AgentHooks,
  type AgentMessage,
  type AgentSessionSpec,
  type AgentSink,
  askUser,
  type PermissionAnswer,
} from "../lib/agent/adapter.ts";
import {
  AGENT_READY,
  agentUserLine,
  claudeAgentArgv,
  ClaudeStreamParser,
  type ControlPermission,
  interruptLine,
  permissionResponseLine,
  type PermissionVia,
  rejectsPermissionFlag,
} from "../lib/agent/claude-stream.ts";
import { cliVersionInfo, type TestedCli } from "../lib/agent/cli-version.ts";

/** How long Claude Code may take to get its terminal ready. */
const START_TIMEOUT_MS = 15_000;
/** How many diagnostic lines are kept for an exit's reason. */
const LOG_LINES = 6;

/** An agent process's last diagnostic lines, and why it ended in a few words. */
export class ExitLog {
  #lines: string[] = [];
  #name: string;

  /** @param name What the reason calls the agent (`Claude Code`). */
  constructor(name: string) {
    this.#name = name;
  }

  remember(line: string): void {
    this.#lines.push(line);
    if (this.#lines.length > LOG_LINES) this.#lines.shift();
  }

  /** The lines kept, oldest first. */
  lines(): readonly string[] {
    return this.#lines;
  }

  /** Why it ended (its last diagnostic line when there is one). */
  reason(exit: PtyExitEvent): string {
    const last = this.#lines.at(-1);
    const how = exit.signal
      ? `signal ${exit.signal}`
      : `exit code ${exit.exitCode}`;
    return last
      ? `${this.#name} ended: ${last.slice(0, 200)} (${how})`
      : `${this.#name} ended (${how})`;
  }
}

export interface ClaudeAgentOptions {
  /** The tile's hub variables (its socket). */
  env: Record<string, string>;
  /** The flags that load the hub's MCP server and hooks (none when the user installed them). */
  hubArgs: readonly string[];
  /** The `claude` executable (default: looked up like the `+` picker does). */
  claude?: string;
  /** Every raw output chunk (fixture recording, diagnostics). */
  onRaw?(chunk: string): void;
}

/** Claude Code as an {@linkcode AgentAdapter}. */
export class ClaudeAgentAdapter implements AgentAdapter {
  readonly label = "Claude Code";
  readonly images = true;
  #opts: ClaudeAgentOptions;
  #host: PtyHost | undefined;
  #id: string | undefined;
  #log = new ExitLog("Claude Code");
  #stopped = false;
  #interrupts = 0;
  #claude = "";
  #spec: AgentSessionSpec | undefined;
  #sink: AgentSink | undefined;
  #hooks: AgentHooks | undefined;
  /** The process printed a stream-json line (it took its flags). */
  #streaming = false;
  /** The user lines written since the process started (sent again by a restart that falls back). */
  #sentSinceSpawn: string[] = [];
  /** A restart without `--permission-prompt-tool` under way: writes wait for it. */
  #respawning: Promise<void> | undefined;

  constructor(opts: ClaudeAgentOptions) {
    this.#opts = opts;
  }

  async start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void> {
    const claude = this.#opts.claude ?? await resolveProgram("claude");
    if (!claude) {
      throw new Error(
        "Claude Code is not installed (no `claude` on PATH or in ~/.local/bin)",
      );
    }
    this.#claude = claude;
    this.#spec = spec;
    this.#sink = sink;
    this.#hooks = hooks;
    void cliVersionEvent("claude", claude).then((e) => {
      if (e && !this.#stopped) sink.event(e);
    });
    await this.#spawn("mcp");
  }

  /** Start Claude Code with permission questions coming `via` the hub's tool or stdio. */
  async #spawn(via: PermissionVia): Promise<void> {
    const sink = this.#sink!;
    let ready: () => void = () => {};
    let failed: (e: Error) => void = () => {};
    const started = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    let isReady = false;
    let raw = "";
    this.#streaming = false;
    this.#sentSinceSpawn = [];
    const parser = new ClaudeStreamParser(Date.now, {
      onPermission: (req) => this.#permission(req),
    });
    sink.event({
      kind: "permissionVia",
      via: via === "mcp"
        ? "hub MCP tool (--permission-prompt-tool)"
        : "stdio control protocol (can_use_tool)",
      at: Date.now(),
    });
    const host = new PtyHost((event, data) => {
      if (event === "data") {
        const chunk = (data as PtyDataEvent).data;
        this.#opts.onRaw?.(chunk);
        if (!isReady) {
          raw += chunk;
          if (raw.includes(AGENT_READY)) {
            isReady = true;
            raw = "";
            ready();
          }
        }
        for (const e of parser.push(chunk)) {
          if (e.kind === "log") this.#log.remember(e.message);
          else if (e.kind === "stderr") this.#log.remember(e.text);
          else this.#streaming = true;
          sink.event(e);
        }
        return;
      }
      const exit = data as PtyExitEvent;
      const reason = this.#log.reason(exit);
      this.#host = undefined;
      if (!isReady) failed(new Error(reason));
      else if (this.#stopped) return;
      else if (
        via === "mcp" && !this.#streaming &&
        this.#log.lines().some(rejectsPermissionFlag)
      ) {
        this.#respawning = this.#fallBack();
      } else sink.event({ kind: "exit", reason, at: Date.now() });
    });
    this.#host = host;
    const { program, args } = claudeAgentArgv({
      claude: this.#claude,
      spec: this.#spec!,
      hubArgs: this.#opts.hubArgs,
      env: this.#opts.env,
      permissionVia: via,
    });
    const spawned = await host.spawn(
      { cols: 400, rows: 50, program, args, cwd: this.#spec!.cwd },
      { owner: "agent" },
    );
    this.#id = spawned.id;
    const timer = setTimeout(
      () => failed(new Error("Claude Code did not start in time")),
      START_TIMEOUT_MS,
    );
    try {
      await started;
    } catch (e) {
      this.stop();
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Claude Code refused `--permission-prompt-tool` (a release that dropped it): start it again
   * without it (its questions come over stdio) and send again what it never read.
   */
  async #fallBack(): Promise<void> {
    const sink = this.#sink!;
    const unread = this.#sentSinceSpawn;
    sink.event({
      kind: "notice",
      text:
        "Claude Code no longer takes --permission-prompt-tool: its permission questions now come over its stdio control protocol.",
      topic: "warning",
      tone: "info",
      at: Date.now(),
    });
    try {
      await this.#spawn("stdio");
      for (const line of unread) await this.#write(line);
    } catch (e) {
      sink.event({
        kind: "exit",
        reason: e instanceof Error ? e.message : String(e),
        at: Date.now(),
      });
    } finally {
      this.#respawning = undefined;
    }
  }

  /** A `can_use_tool` question over stdio: asked in the tile, answered on stdin. */
  #permission(req: ControlPermission): void {
    const hooks = this.#hooks;
    // The whole answer: an AskUserQuestion's answers, a plan approved into another mode.
    const answer: Promise<PermissionAnswer> = hooks
      ? askUser(hooks, {
        toolName: req.toolName,
        input: req.input,
        ...(req.toolUseId ? { toolUseId: req.toolUseId } : {}),
      })
      : Promise.resolve({ decision: "deny" });
    void answer.then((a) =>
      this.#write(
        permissionResponseLine(req.requestId, a, req.input, req.toolName),
      )
    ).catch(() => {});
  }

  async #write(line: string): Promise<void> {
    if (!this.#host || !this.#id) throw new Error("the session is not running");
    await this.#host.write(this.#id, line);
  }

  async send(message: AgentMessage): Promise<void> {
    if (this.#respawning) await this.#respawning;
    const line = agentUserLine(message);
    if (!this.#streaming) this.#sentSinceSpawn.push(line);
    await this.#write(line);
  }

  async interrupt(): Promise<void> {
    if (!this.#host || !this.#id) return;
    await this.#host.write(
      this.#id,
      interruptLine(`qutty-interrupt-${++this.#interrupts}`),
    );
  }

  stop(): void {
    this.#stopped = true;
    if (this.#host && this.#id) this.#host.kill(this.#id);
  }
}

/** How long a CLI's `--version` may take. */
const VERSION_TIMEOUT_MS = 10_000;

/**
 * Run `<file> --version` (read only) and say what the tile records: the version, and whether it
 * is newer than Qutty was tested with (lib/agent/cli-version.ts). `undefined` when it fails.
 */
export async function cliVersionEvent(
  cli: TestedCli,
  file: string,
): Promise<AgentEvent | undefined> {
  try {
    const dir = file.slice(0, file.lastIndexOf("/")) || "/";
    const out = await new Deno.Command(file, {
      args: ["--version"],
      stdin: "null",
      stdout: "piped",
      stderr: "null",
      // An npm-installed CLI (`#!/usr/bin/env node`) needs `node` next to it.
      env: { PATH: `${dir}:${Deno.env.get("PATH") ?? "/usr/bin:/bin"}` },
      signal: AbortSignal.timeout(VERSION_TIMEOUT_MS),
    }).output();
    const info = cliVersionInfo(cli, new TextDecoder().decode(out.stdout));
    return info ? { kind: "cli", cli, ...info, at: Date.now() } : undefined;
  } catch {
    return undefined;
  }
}
