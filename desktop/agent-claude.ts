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
//
// On Windows Claude Code runs as a plain child process with piped stdio instead
// (desktop/agent-process.ts, lib/agent/spawn.ts): `claude.exe` directly, npm's `claude.cmd`
// through cmd.exe. A multi-line system prompt (a preset's) then goes in a temporary file
// (`--append-system-prompt-file`), since a batch file's argument cannot hold a line break; the file
// is removed when the session ends.

import { programPath, resolveProgram } from "./pty.ts";
import type { PtyExitEvent } from "./pty.ts";
import { type AgentProcess, startAgentProcess } from "./agent-process.ts";
import {
  claudeAgentLaunch,
  needsPromptFile,
  pipedLaunch,
} from "../lib/agent/spawn.ts";
import { joinLike } from "../lib/os-path.ts";
import { tempDir } from "./os/env.ts";
import { removeFile } from "./os/remove.ts";
import { writeFileAtomic } from "./libc.ts";
import {
  type AgentAdapter,
  type AgentEvent,
  type AgentHooks,
  type AgentKind,
  type AgentMessage,
  type AgentSessionSpec,
  type AgentSink,
  askUser,
  type PermissionAnswer,
} from "../lib/agent/adapter.ts";
import {
  AGENT_READY,
  agentUserLine,
  ClaudeStreamParser,
  type ControlPermission,
  interruptLine,
  permissionResponseLine,
  type PermissionVia,
  rejectsPermissionFlag,
} from "../lib/agent/claude-stream.ts";
import { cliVersionInfo, type TestedCli } from "../lib/agent/cli-version.ts";
import { authStatusCommand } from "../lib/agent/login.ts";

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
  #proc: AgentProcess | undefined;
  /** Windows: the temporary file holding a multi-line system prompt (removed at the end). */
  #promptFile: string | undefined;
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
    const spec = this.#spec!;
    const cfg = {
      claude: this.#claude,
      spec,
      hubArgs: this.#opts.hubArgs,
      env: this.#opts.env,
      permissionVia: via,
      ...(needsPromptFile(Deno.build.os, this.#claude, spec.systemPrompt)
        ? { systemPromptFile: this.#writePromptFile(spec.systemPrompt!) }
        : {}),
    };
    const remember = (e: AgentEvent) => {
      if (e.kind === "log") this.#log.remember(e.message);
      else if (e.kind === "stderr") this.#log.remember(e.text);
      else this.#streaming = true;
      sink.event(e);
    };
    this.#proc = await startAgentProcess(
      claudeAgentLaunch(cfg, Deno.build.os, envGet),
      spec.cwd,
      AGENT_READY,
      {
        ready: () => {
          isReady = true;
          ready();
        },
        data: (chunk) => {
          for (const e of parser.push(chunk)) remember(e);
        },
        stderr: (text) => remember({ kind: "stderr", text, at: Date.now() }),
        exit: (exit) => {
          const reason = this.#log.reason(exit);
          this.#proc = undefined;
          if (!isReady) failed(new Error(reason));
          else if (this.#stopped) return;
          else if (
            via === "mcp" && !this.#streaming &&
            this.#log.lines().some(rejectsPermissionFlag)
          ) {
            this.#respawning = this.#fallBack();
          } else sink.event({ kind: "exit", reason, at: Date.now() });
        },
        ...(this.#opts.onRaw ? { raw: this.#opts.onRaw } : {}),
      },
    );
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
    if (!this.#proc) throw new Error("the session is not running");
    await this.#proc.write(line);
  }

  /** The system prompt in a temporary file (Windows, a batch-file `claude`); its path. */
  #writePromptFile(prompt: string): string {
    if (this.#promptFile) return this.#promptFile;
    const path = joinLike(tempDir(), `qutty-prompt-${crypto.randomUUID()}.txt`);
    writeFileAtomic(path, new TextEncoder().encode(prompt), 0o600);
    this.#promptFile = path;
    return path;
  }

  async send(message: AgentMessage): Promise<void> {
    if (this.#respawning) await this.#respawning;
    const line = agentUserLine(message);
    if (!this.#streaming) this.#sentSinceSpawn.push(line);
    await this.#write(line);
  }

  async interrupt(): Promise<void> {
    if (!this.#proc) return;
    await this.#proc.write(
      interruptLine(`qutty-interrupt-${++this.#interrupts}`),
    );
  }

  stop(): void {
    this.#stopped = true;
    this.#proc?.kill();
    if (this.#promptFile) {
      removeFile(this.#promptFile);
      this.#promptFile = undefined;
    }
  }
}

/** `Deno.env.get` (the Windows helpers take a reader). */
export function envGet(name: string): string | undefined {
  return Deno.env.get(name);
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
    // On Windows npm's `.cmd` shims go through cmd.exe (lib/agent/spawn.ts).
    const run = Deno.build.os === "windows"
      ? pipedLaunch(file, ["--version"], {}, envGet)
      : { program: file, args: ["--version"], rawArguments: false };
    const out = await new Deno.Command(run.program, {
      args: run.args,
      stdin: "null",
      stdout: "piped",
      stderr: "null",
      // An npm-installed CLI (`#!/usr/bin/env node`, npm's `.cmd`) needs `node` next to it.
      env: { PATH: programPath(file) },
      windowsRawArguments: run.rawArguments,
      signal: AbortSignal.timeout(VERSION_TIMEOUT_MS),
    }).output();
    const info = cliVersionInfo(cli, new TextDecoder().decode(out.stdout));
    return info ? { kind: "cli", cli, ...info, at: Date.now() } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `agent`'s CLI says it is logged in (lib/agent/login.ts `authStatusCommand`: `claude
 * auth status`, `codex login status`, read by their exit status). Read only: it never logs in or
 * out. `undefined` when the backend has no such command, the CLI is not found, or it timed out.
 */
export async function cliAuthStatus(
  agent: AgentKind | undefined,
): Promise<boolean | undefined> {
  const cmd = authStatusCommand(agent);
  if (!cmd) return undefined;
  const file = await resolveProgram(cmd.program);
  if (!file) return undefined;
  try {
    const run = Deno.build.os === "windows"
      ? pipedLaunch(file, cmd.args, {}, envGet)
      : { program: file, args: cmd.args, rawArguments: false };
    const out = await new Deno.Command(run.program, {
      args: run.args,
      stdin: "null",
      stdout: "null",
      stderr: "null",
      env: { PATH: programPath(file) },
      windowsRawArguments: run.rawArguments,
      signal: AbortSignal.timeout(VERSION_TIMEOUT_MS),
    }).output();
    return out.success;
  } catch {
    return undefined;
  }
}
