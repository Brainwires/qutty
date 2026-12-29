// The companion's default brain: headless Claude Code in a hidden PTY, the pattern desktop/ssh.ts
// uses for scp/sftp. Every program the app starts goes through the PTY path (desktop/pty.ts,
// `Deno.openPty`): this one in a PtyHost of its own that is never shown in a tile (and not tapped
// by the hub: it has no tile socket). It uses the user's own Claude Code login: Qutty holds no API
// key for it.
//
// The protocol (lib/companion/brain.ts): bash puts the terminal in raw mode, prints a ready line
// and runs `claude -p --input-format stream-json --output-format stream-json --verbose
// --include-partial-messages --mcp-config <companion config> --strict-mcp-config --tools ""
// --allowedTools mcp__qutty --no-session-persistence --append-system-prompt <role>`, its stdin a
// pipe from the terminal. Each user turn is one JSON line written to the PTY; each output line is
// one event. One session lives across turns until it exits or is stopped.
//
// On Windows there is no bash and ConPTY rewrites what passes through it, so Claude Code runs as a
// plain child process instead (`Deno.Command`, the pattern of desktop/run-command.ts): the same
// flags, its stdin a pipe the turns are written to, its stdout the events, its stderr the
// diagnostics. The hub variables are left out of its environment, as the bash line unsets them.
//
// The second brain, a local Ollama model (`ollamaCompanionBrain`): lib/companion/inference-brain.ts
// over `@rullama/provider`'s `OllamaChatProvider`, Ollama's native `/api/chat` on 127.0.0.1:11434
// (the app's one `netConnect` permission). It does the whole tool round trip (native
// `tool_calls`, results as `role: "tool"` messages) and takes `ChatOptions.signal`, so stopping
// the companion closes the request and Ollama stops generating.
//
// The third, the API key brain (`anthropicCompanionBrain`): the same loop over Anthropic's
// Messages API (lib/companion/anthropic-provider.ts over `@rullama/provider`'s
// `AnthropicChatProvider`, api.anthropic.com) with the user's API key,
// which the hub extension keeps in the OS keychain (its own namespace of Denext's secure store)
// and reads for each request; the page never sees it.

import { OllamaChatProvider } from "@rullama/provider";
import {
  ANTHROPIC_HISTORY_CHARS,
  ANTHROPIC_MODELS,
  AnthropicApiProvider,
} from "../lib/companion/anthropic-provider.ts";
import {
  type BrainModel,
  COMPANION_MODELS,
  type HarnessBrainEngine,
} from "../lib/companion/settings.ts";
import { AgentBrainAdapter } from "../lib/companion/agent-brain.ts";
import {
  AcpAgentAdapter,
  antigravityProfile,
  geminiProfile,
  gooseProfile,
  opencodeProfile,
} from "./agent-acp.ts";
import { CodexAgentAdapter } from "./agent-codex.ts";
import { codexCompanionMcpArgs } from "../lib/hub/launch.ts";
import { PtyHost, resolveProgram } from "./pty.ts";
import { killTree } from "./agent-process.ts";
import { needsPromptFile } from "../lib/agent/spawn.ts";
import { joinLike } from "../lib/os-path.ts";
import { tempDir } from "./os/env.ts";
import { removeFile } from "./os/remove.ts";
import { writeFileAtomic } from "./libc.ts";
import type { PtyDataEvent, PtyExitEvent } from "./pty.ts";
import { detectOllama, OLLAMA_URL } from "./shell-agent.ts";
import {
  type CompanionTools,
  InferenceBrain,
} from "../lib/companion/inference-brain.ts";
import {
  type BrainAdapter,
  type BrainSink,
  claudeBrainArgv,
  claudeBrainFlags,
  companionSystemPrompt,
  READY_MARKER,
  StreamJsonParser,
  userTurnLine,
} from "../lib/companion/brain.ts";

/** How long Claude Code may take to get its terminal ready. */
const START_TIMEOUT_MS = 15_000;
/** How many diagnostic lines are kept for an exit's reason. */
const LOG_LINES = 6;

export interface ClaudeCodeBrainOptions {
  /** The generated MCP config (the hub's companion socket). */
  mcpConfig: string;
  /** The session's working folder (no project of the user's: `~/.qutty/companion`). */
  cwd: string;
  /** The `claude` executable (default: looked up like the `+` picker does). */
  claude?: string;
  model?: string;
  /** The companion's name, for its system prompt (default "Companion"). */
  name?: string;
  /** Optional full system prompt override (e.g. for a Companion Swarm member). */
  systemPrompt?: string;
  /** Every raw output chunk (fixture recording, diagnostics). */
  onRaw?(chunk: string): void;
}

/** Claude Code as a {@linkcode BrainAdapter}. */
export class ClaudeCodeBrain implements BrainAdapter {
  readonly label = "Claude Code";
  #opts: ClaudeCodeBrainOptions;
  #host: PtyHost | undefined;
  #id: string | undefined;
  #parser = new StreamJsonParser();
  #log: string[] = [];
  #stopped = false;
  /** Windows: the piped process (no PTY host). */
  #child: { write(text: string): Promise<void>; kill(): void } | undefined;
  /** Windows, a batch-file `claude`: the system prompt's file (removed at stop). */
  #promptFile: string | undefined;

  constructor(opts: ClaudeCodeBrainOptions) {
    this.#opts = opts;
  }

  async start(sink: BrainSink): Promise<void> {
    const claude = this.#opts.claude ?? await resolveProgram("claude");
    if (!claude) {
      throw new Error(
        "Claude Code is not installed (no `claude` on PATH or in ~/.local/bin)",
      );
    }
    if (Deno.build.os === "windows") return this.#startPiped(claude, sink);
    let ready: () => void = () => {};
    let failed: (e: Error) => void = () => {};
    const started = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    let isReady = false;
    let raw = "";
    const host = new PtyHost((event, data) => {
      if (event === "data") {
        const chunk = (data as PtyDataEvent).data;
        this.#opts.onRaw?.(chunk);
        if (!isReady) {
          raw += chunk;
          if (raw.includes(READY_MARKER)) {
            isReady = true;
            raw = "";
            ready();
          }
        }
        for (const e of this.#parser.push(chunk)) {
          if (e.kind === "log") this.#remember(e.message);
          sink.event(e);
        }
        return;
      }
      const exit = data as PtyExitEvent;
      const reason = this.#reason(exit);
      this.#host = undefined;
      if (!isReady) failed(new Error(reason));
      else if (!this.#stopped) sink.exited(reason);
    });
    this.#host = host;
    const { program, args } = claudeBrainArgv({
      claude,
      mcpConfig: this.#opts.mcpConfig,
      ...(this.#opts.model ? { model: this.#opts.model } : {}),
      ...(this.#opts.name ? { name: this.#opts.name } : {}),
      ...(this.#opts.systemPrompt
        ? { systemPrompt: this.#opts.systemPrompt }
        : {}),
    });
    const spawned = await host.spawn(
      { cols: 400, rows: 50, program, args, cwd: this.#opts.cwd },
      { owner: "companion" },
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

  /** Windows: Claude Code with pipes (see the module docs); it is ready once it runs. */
  #startPiped(claude: string, sink: BrainSink): void {
    const env = Object.fromEntries(
      Object.entries(Deno.env.toObject()).filter(([k]) =>
        !/^QUTTY_(SOCK|TILE_ID|HUB|TILE_TOKEN)$/i.test(k)
      ),
    );
    // npm's claude.cmd: cmd.exe cannot carry the multi-line system prompt in an argument (the
    // runtime refuses to start it), so it goes in a file, as a Coding tile's does.
    const prompt = this.#opts.systemPrompt ??
      companionSystemPrompt(this.#opts.name);
    if (needsPromptFile("windows", claude, prompt)) {
      this.#promptFile ??= joinLike(
        tempDir(),
        `qutty-companion-prompt-${crypto.randomUUID()}.txt`,
      );
      writeFileAtomic(
        this.#promptFile,
        new TextEncoder().encode(prompt),
        0o600,
      );
    }
    const child = new Deno.Command(claude, {
      args: claudeBrainFlags({
        claude,
        mcpConfig: this.#opts.mcpConfig,
        ...(this.#opts.model ? { model: this.#opts.model } : {}),
        ...(this.#opts.name ? { name: this.#opts.name } : {}),
        ...(this.#opts.systemPrompt && !this.#promptFile
          ? { systemPrompt: this.#opts.systemPrompt }
          : {}),
        ...(this.#promptFile ? { systemPromptFile: this.#promptFile } : {}),
      }),
      cwd: this.#opts.cwd,
      env,
      clearEnv: true,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const writer = child.stdin.getWriter();
    const encoder = new TextEncoder();
    this.#child = {
      write: (text) => writer.write(encoder.encode(text)),
      // The whole tree: a claude.cmd's cmd.exe would go alone and leave node running.
      kill: () =>
        killTree(child.pid, () => {
          try {
            child.kill();
          } catch { /* exited */ }
        }),
    };
    const read = async (
      stream: ReadableStream<Uint8Array>,
      onText: (text: string) => void,
    ) => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        onText(decoder.decode(chunk, { stream: true }));
      }
    };
    const out = read(child.stdout, (chunk) => {
      this.#opts.onRaw?.(chunk);
      for (const e of this.#parser.push(chunk)) {
        if (e.kind === "log") this.#remember(e.message);
        sink.event(e);
      }
    }).catch(() => {});
    let errBuf = "";
    const err = read(child.stderr, (chunk) => {
      errBuf += chunk;
      let nl: number;
      while ((nl = errBuf.indexOf("\n")) >= 0) {
        const line = errBuf.slice(0, nl).trim();
        errBuf = errBuf.slice(nl + 1);
        if (line) this.#remember(line);
      }
    }).catch(() => {});
    void Promise.all([child.status, out, err]).then(([status]) => {
      this.#child = undefined;
      if (!this.#stopped) {
        // Windows has no signals: the exit code says it all.
        sink.exited(
          this.#reason({
            id: "companion",
            exitCode: status.code,
            signal: null,
          }),
        );
      }
    });
  }

  async send(text: string): Promise<void> {
    if (this.#child) return await this.#child.write(userTurnLine(text));
    if (!this.#host || !this.#id) throw new Error("the session is not running");
    await this.#host.write(this.#id, userTurnLine(text));
  }

  stop(): void {
    this.#stopped = true;
    this.#child?.kill();
    if (this.#host && this.#id) this.#host.kill(this.#id);
    if (this.#promptFile) {
      removeFile(this.#promptFile);
      this.#promptFile = undefined;
    }
  }

  #remember(line: string): void {
    this.#log.push(line);
    if (this.#log.length > LOG_LINES) this.#log.shift();
  }

  /** Why the session ended, in a few words (its last diagnostic line when there is one). */
  #reason(exit: PtyExitEvent): string {
    const last = this.#log.at(-1);
    const how = exit.signal
      ? `signal ${exit.signal}`
      : `exit code ${exit.exitCode}`;
    return last
      ? `${last.slice(0, 200)} (${how})`
      : `Claude Code ended (${how})`;
  }
}

/** Whether Ollama lists `model` (a name without a tag is `:latest`). */
export function ollamaHasModel(
  models: readonly string[],
  model: string,
): boolean {
  return models.includes(model) ||
    (!model.includes(":") && models.includes(`${model}:latest`));
}

/**
 * The companion on Anthropic's API with the user's key (`key()`: the hub's keychain entry, read
 * for every request), `model` one of Settings' aliases (`""`: the default model). Its history is
 * never trimmed (preserved thinking): past `historyChars` the next turn starts a fresh session.
 */
export function anthropicCompanionBrain(
  model: string,
  key: () => Promise<string | null>,
  tools: CompanionTools,
  fetchFn?: typeof fetch,
  historyChars = ANTHROPIC_HISTORY_CHARS,
  name?: string,
  systemPrompt?: string,
): BrainAdapter {
  const alias: BrainModel = COMPANION_MODELS.includes(model as BrainModel)
    ? model as BrainModel
    : "";
  const id = ANTHROPIC_MODELS[alias];
  return new InferenceBrain({
    label: `Anthropic API (${id})`,
    provider: new AnthropicApiProvider({
      key,
      model: id,
      ...(fetchFn ? { fetch: fetchFn } : {}),
    }),
    tools,
    systemPrompt: systemPrompt ?? companionSystemPrompt(name),
    history: { fresh: historyChars },
    async check() {
      if (!await key()) {
        throw new Error("no Anthropic API key is saved (Settings → Companion)");
      }
    },
  });
}

/** The companion on a local Ollama model, with the hub's tools as `tools`. */
export function ollamaCompanionBrain(
  model: string,
  tools: CompanionTools,
  baseUrl = OLLAMA_URL,
  name?: string,
  systemPrompt?: string,
): BrainAdapter {
  return new InferenceBrain({
    label: `Ollama (${model})`,
    provider: new OllamaChatProvider(model, baseUrl),
    tools,
    systemPrompt: systemPrompt ?? companionSystemPrompt(name),
    temperature: 0.2,
    async check() {
      const models = await detectOllama(baseUrl);
      if (models === undefined) {
        throw new Error(`no Ollama answers at ${baseUrl}`);
      }
      if (!ollamaHasModel(models, model)) {
        throw new Error(
          `Ollama has no model "${model}" (ollama pull ${model})`,
        );
      }
    },
  });
}

const COMPANION_ACP_PROFILES = {
  antigravity: antigravityProfile,
  gemini: geminiProfile,
  opencode: opencodeProfile,
  goose: gooseProfile,
} as const;

export interface HarnessCompanionBrainOptions {
  /** Which CLI harness drives the companion (`antigravity`, `gemini`, `codex`, `opencode`, `goose`). */
  engine: HarnessBrainEngine;
  /** The companion's working folder (`~/.qutty/companion`). */
  cwd: string;
  /** The `qutty-mcp` shim path. */
  mcpShim: string;
  /** Companion hub environment (`QUTTY_SOCK` on Unix; `QUTTY_HUB` + `QUTTY_TILE_TOKEN` on Windows). */
  env: Record<string, string>;
  /** Optional model override; empty/absent uses the CLI harness's own default model. */
  model?: string;
  /** The companion's name for its system prompt. */
  name?: string;
  /** Optional full system prompt override (e.g. for a Companion Swarm member). */
  systemPrompt?: string;
}

/**
 * The companion on an ACP or Codex CLI harness (Antigravity / Gemini Neon, Gemini CLI, Codex,
 * OpenCode, or Goose) using the user's own installed CLI login and Qutty's privileged companion
 * MCP server.
 */
export function harnessCompanionBrain(
  opts: HarnessCompanionBrainOptions,
): BrainAdapter {
  const { engine, cwd, mcpShim, env, model, name, systemPrompt } = opts;
  if (engine === "codex") {
    const adapter = new CodexAgentAdapter({
      env,
      extraArgs: codexCompanionMcpArgs(mcpShim, Deno.build.os === "windows"),
    });
    return new AgentBrainAdapter({
      adapter,
      label: model ? `Codex (${model})` : "Codex",
      spec: { agent: "codex", cwd, ...(model ? { model } : {}) },
      ...(name ? { name } : {}),
      ...(systemPrompt ? { systemPrompt } : {}),
    });
  }
  const profile = COMPANION_ACP_PROFILES[engine];
  const adapter = new AcpAgentAdapter({
    profile,
    env,
    hubMcp: mcpShim,
    noFs: true,
  });
  return new AgentBrainAdapter({
    adapter,
    label: model ? `${profile.label} (${model})` : profile.label,
    spec: { agent: engine, cwd, ...(model ? { model } : {}) },
    ...(name ? { name } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
  });
}
