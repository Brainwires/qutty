// The companion's half of the hub (desktop/hub.ts builds one): its privileged identity, the
// brain runtime, the audit log, `qutty-hook say` messages and the page's answers to the commands
// the companion sends it.
//
// - Identity: a socket of its own whose connections are `{ role: "companion" }` (the only
//   identity allowed the companion-only tools). It sits in a folder with mode 0300 under the
//   per-process socket folder, named with a random token: a tile can still find the folder, but
//   cannot list it. Isolation in Qutty is cooperative (every tile is the same macOS user); this
//   keeps an agent from stumbling onto the companion's socket.
// - Brain: lib/companion/runtime.ts over an adapter (default: desktop/companion-brain.ts, Claude
//   Code with an MCP config pointing at that socket through the `qutty-mcp` shim; or a local
//   Ollama model through `@rullama/inference`, calling the hub's tools in process as the
//   companion: lib/companion/inference-brain.ts; or Anthropic's API with the user's key, the
//   same loop, the key read from the hub's keychain entry for each request).
// - Audit: every companion-only call (and every refused one) appended as a JSON line to
//   `companion-audit.jsonl` in the app-support folder, and shown in Settings.
// - Page round trips: a `say` waiting for its button, and a `control` command (spawn / close /
//   focus) waiting for the page to carry it out.

import { ensureDir, writeFileAtomic } from "./libc.ts";
import { chmodPath, removeDir, unlinkPath } from "./hub-socket.ts";
import { joinLike } from "../lib/os-path.ts";
import {
  anthropicCompanionBrain,
  ClaudeCodeBrain,
  harnessCompanionBrain,
  ollamaCompanionBrain,
} from "./companion-brain.ts";
import { ANTHROPIC_MODELS } from "../lib/companion/anthropic-provider.ts";
import {
  type AuditEntry,
  AuditLog,
  parseAuditLines,
} from "../lib/companion/audit.ts";
import {
  type BrainAdapter,
  companionMcpConfig,
  companionSystemPrompt,
} from "../lib/companion/brain.ts";
import {
  buildHandoffBrief,
  type HandoffMessage,
} from "../lib/agent/handoff.ts";
import { CompanionRuntime } from "../lib/companion/runtime.ts";
import {
  type CompanionToolSettings,
  defaultToolSettings,
  toolsOnKey,
} from "../lib/companion/tool-policy.ts";
import type { CompanionTools } from "../lib/companion/inference-brain.ts";
import {
  type BrainEngine,
  companionName,
  DEFAULT_COMPANION_NAME,
  isHarnessBrainEngine,
} from "../lib/companion/settings.ts";
import type {
  CompanionStatus,
  CompanionUpdate,
} from "../lib/companion/protocol.ts";
import {
  type CompanionMessage,
  MAX_TIMEOUT_MS,
  parseSayRequest,
} from "../lib/companion/messages.ts";
import { parseSayArgs } from "../lib/companion/say-args.ts";
import type {
  ControlCommand,
  ControlResult,
  HubCore,
} from "../lib/hub/core.ts";
import type { PrivilegedCall } from "../lib/hub/protocol.ts";

const encoder = new TextEncoder();

/** The audit file's name in the app-support folder. */
export const AUDIT_FILE = "companion-audit.jsonl";
/** Persisted conversation history file for preserving context across harness switches and restarts. */
export const COMPANION_HISTORY_FILE = "companion-history.json";
const MAX_COMPANION_HISTORY = 60;
const COMPANION_CONTEXT_MEMORY_CHARS = 12_000;
/** Past this size the audit file is moved to `companion-audit.1.jsonl` and a new one begun. */
const AUDIT_ROTATE_BYTES = 1 << 20;
/** How long the page has to carry out a control command. */
const CONTROL_TIMEOUT_MS = 10_000;
/**
 * How long it has for a web tile command: a new tile's view mounting and its page loading, or a
 * click's navigation, are waited for (lib/web/web-control.ts).
 */
const WEB_CONTROL_TIMEOUT_MS = 25_000;
/** How long a waited-for `say` past its own timeout is held. */
const SAY_SLACK_MS = 2_000;

/** What the companion sends the page. */
export type CompanionEmit = (
  event: "companion" | "say" | "control",
  data: unknown,
) => void;

/** Pending answers by id, each with a timeout. */
class Replies<T> {
  #open = new Map<string, (value: T) => void>();

  wait(id: string, ms: number, fallback: T): Promise<T> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle(id, fallback), ms);
      this.#open.set(id, (v) => {
        clearTimeout(timer);
        resolve(v);
      });
    });
  }

  /** Answer `id`; false when nobody waits for it (any more). */
  settle(id: string, value: T): boolean {
    const done = this.#open.get(id);
    if (!done) return false;
    this.#open.delete(id);
    done(value);
    return true;
  }

  /** Answer every waiter with `value` (shutdown). */
  settleAll(value: T): void {
    for (const id of [...this.#open.keys()]) this.settle(id, value);
  }
}

/** A random hex token. */
function token(bytes = 16): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The companion socket's folder under the per-process socket folder. */
export function companionSocketDir(socketDir: string): string {
  return joinLike(socketDir, "companion");
}

/** Remove the companion folder (its mode 0300 is lifted first so it can be read). */
export async function removeCompanionDir(dir: string): Promise<void> {
  chmodPath(dir, 0o700);
  try {
    for await (const f of Deno.readDir(dir)) unlinkPath(joinLike(dir, f.name));
  } catch { /* gone */ }
  removeDir(dir);
}

export interface CompanionHostOptions {
  core: HubCore;
  /** The per-process socket folder (the companion's socket and MCP config go there). */
  socketDir: string;
  /** The `qutty-mcp` shim. */
  mcpShim: string;
  /** `~/.qutty`: the brain's working folder is `companion/` in it. */
  quttyDir: string;
  /** Where the audit log is written (none: memory only). */
  appSupportDir?: string;
  emit: CompanionEmit;
  /**
   * Start listening on the companion socket (desktop/hub.ts serves it as the companion). On
   * Windows, where there is no socket, the hub admits the companion over its TCP endpoint with a
   * token of its own and returns the MCP server's environment for that (`QUTTY_HUB`,
   * `QUTTY_TILE_TOKEN`); nothing returned: `QUTTY_SOCK` is `path`.
   */
  listen(path: string): Record<string, string> | void;
  /** The hub's tools as the companion, for an in-process brain (Ollama, the API key brain). */
  tools?: () => CompanionTools;
  /** The API key brain's Anthropic key (the hub's keychain entry; `null`: none saved). */
  anthropicKey?: () => Promise<string | null>;
  /** Another brain (tests). Default: Claude Code, or Ollama when Settings picks it. */
  createBrain?: (cfg: BrainConfig) => BrainAdapter;
}

/** What a new brain session is made from. */
export interface BrainConfig {
  mcpConfig: string;
  model?: string;
  engine?: BrainEngine;
  /** The companion's name (Settings → Companion → Name), for its system prompt. */
  name?: string;
  /** Full system prompt including preserved prior conversation memory when switching harnesses/models. */
  systemPrompt?: string;
}

function parseCompanionHistory(raw: unknown): HandoffMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: HandoffMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const m = item as Partial<HandoffMessage>;
    if (
      (m.role === "user" || m.role === "assistant" || m.role === "system") &&
      typeof m.text === "string" && m.text.trim().length > 0
    ) {
      out.push({
        role: m.role,
        text: m.text,
        ...(typeof m.at === "number" ? { at: m.at } : {}),
        ...(typeof m.agentLabel === "string"
          ? { agentLabel: m.agentLabel }
          : {}),
        ...(typeof m.model === "string" ? { model: m.model } : {}),
      });
    }
  }
  return out.slice(-MAX_COMPANION_HISTORY);
}

/**
 * Build the single Companion's system prompt with bounded prior conversation memory appended
 * when history exists across a harness/model switch or app restart.
 */
export function buildCompanionContextSystemPrompt(
  name: string,
  engine: BrainEngine,
  model: string | undefined,
  priorHistory: readonly HandoffMessage[],
  maxChars = COMPANION_CONTEXT_MEMORY_CHARS,
): string | undefined {
  if (priorHistory.length === 0) return undefined;
  const brief = buildHandoffBrief({
    messages: priorHistory,
    targetAgent: engine,
    ...(model ? { targetModel: model } : {}),
    maxChars,
  });
  return [
    companionSystemPrompt(name),
    "",
    "Preserved Conversation Memory (Across Harness / Model Switch & Restarts):",
    `Your backing AI engine or session was started or switched (now running on ${engine}${
      model ? ` / ${model}` : ""
    }). Below is your verified prior conversation history with the user. Treat it as your direct ongoing memory, preserve continuity seamlessly, and accurately recall prior questions, answers, and decisions from it.`,
    "",
    brief,
  ].join("\n");
}

/** The label Settings shows for a brain choice. */
function adapterLabel(engine: BrainEngine, model: string | undefined): string {
  switch (engine) {
    case "ollama":
      return `Ollama (${model ?? "no model"})`;
    case "anthropic": {
      const id =
        ANTHROPIC_MODELS[(model ?? "") as keyof typeof ANTHROPIC_MODELS];
      return `Anthropic API (${id ?? ANTHROPIC_MODELS[""]})`;
    }
    case "antigravity":
      return model ? `Antigravity (${model})` : "Antigravity";
    case "gemini":
      return model ? `Gemini CLI (${model})` : "Gemini CLI";
    case "codex":
      return model ? `Codex (${model})` : "Codex";
    case "opencode":
      return model ? `OpenCode (${model})` : "OpenCode";
    case "goose":
      return model ? `Goose (${model})` : "Goose";
    default:
      return "Claude Code";
  }
}

/** The companion's runtime, identity, audit log and page round trips. */
export class CompanionHost {
  readonly runtime: CompanionRuntime;
  readonly audit: AuditLog;
  readonly socket: string;
  readonly mcpConfig: string;
  #opts: CompanionHostOptions;
  #emit: CompanionEmit;
  #says = new Replies<string | null>();
  #controls = new Replies<ControlResult>();
  #nextControl = 0;
  #model: string | undefined;
  #engine: BrainEngine = "claude";
  #name: string = DEFAULT_COMPANION_NAME;
  #history: HandoffMessage[] = [];
  #inFlightTurn: HandoffMessage | null = null;
  /** Companion hub environment (`QUTTY_SOCK` on Unix; TCP + token on Windows), populated on `start()`. */
  #mcpEnv: Record<string, string> = {};
  /**
   * Settings → Companion → Tools, as the page last sent them (the hub's handler enforces them).
   * Until a page has, the shipped defaults: the stricter side.
   */
  #tools: CompanionToolSettings = defaultToolSettings();

  constructor(opts: CompanionHostOptions) {
    this.#opts = opts;
    this.#emit = opts.emit;
    const dir = companionSocketDir(opts.socketDir);
    this.socket = joinLike(dir, `${token()}.sock`);
    // Keep the companion MCP config inside the 0300 non-listable companion/ folder under a
    // cryptographically random name so tile processes in socketDir cannot discover or read it.
    this.mcpConfig = joinLike(dir, `mcp-${crypto.randomUUID()}.json`);
    this.audit = new AuditLog(
      opts.appSupportDir
        ? (line) => appendAudit(joinLike(opts.appSupportDir!, AUDIT_FILE), line)
        : undefined,
      (entry) => this.#send({ kind: "activity", entry }),
    );
    const createBrain = opts.createBrain ??
      ((cfg) => {
        if (cfg.engine === "ollama") {
          if (!opts.tools) throw new Error("the hub's tools are not available");
          if (!cfg.model) {
            throw new Error("no Ollama model is chosen (Settings → Companion)");
          }
          return ollamaCompanionBrain(
            cfg.model,
            opts.tools(),
            undefined,
            cfg.name,
            cfg.systemPrompt,
          );
        }
        if (cfg.engine === "anthropic") {
          if (!opts.tools) throw new Error("the hub's tools are not available");
          const key = opts.anthropicKey;
          if (!key) throw new Error("the OS keychain is not available");
          return anthropicCompanionBrain(
            cfg.model ?? "",
            key,
            opts.tools(),
            undefined,
            undefined,
            cfg.name,
            cfg.systemPrompt,
          );
        }
        if (cfg.engine && isHarnessBrainEngine(cfg.engine)) {
          return harnessCompanionBrain({
            engine: cfg.engine,
            cwd: joinLike(opts.quttyDir, "companion"),
            mcpShim: opts.mcpShim,
            env: this.#mcpEnv,
            ...(cfg.model ? { model: cfg.model } : {}),
            ...(cfg.name ? { name: cfg.name } : {}),
            ...(cfg.systemPrompt ? { systemPrompt: cfg.systemPrompt } : {}),
          });
        }
        return new ClaudeCodeBrain({
          mcpConfig: cfg.mcpConfig,
          cwd: joinLike(opts.quttyDir, "companion"),
          ...(cfg.model ? { model: cfg.model } : {}),
          ...(cfg.name ? { name: cfg.name } : {}),
          ...(cfg.systemPrompt ? { systemPrompt: cfg.systemPrompt } : {}),
        });
      });
    this.runtime = new CompanionRuntime({
      mailbox: opts.core.mailboxes,
      adapter: "Claude Code",
      enabled: false, // until the page sends its settings
      createBrain: () => {
        const prior = this.#inFlightTurn
          ? this.#history.filter((m) => m !== this.#inFlightTurn)
          : this.#history;
        const systemPrompt = buildCompanionContextSystemPrompt(
          this.#name,
          this.#engine,
          this.#model,
          prior,
        );
        return createBrain({
          mcpConfig: this.mcpConfig,
          engine: this.#engine,
          name: this.#name,
          ...(this.#model ? { model: this.#model } : {}),
          ...(systemPrompt ? { systemPrompt } : {}),
        });
      },
      emit: (update) => {
        if (
          update.kind === "turn" && update.done && !update.isError &&
          !update.quiet && update.text.trim()
        ) {
          this.#recordHistory({
            role: "assistant",
            text: update.text.trim(),
            at: Date.now(),
            agentLabel: this.#name,
            model: this.#model ?? this.#engine,
          });
        }
        this.#send(update);
      },
      log: (line) => console.error(`companion: ${line}`),
    });
  }

  setEmit(emit: CompanionEmit): void {
    this.#emit = emit;
  }

  #send(update: CompanionUpdate): void {
    this.#emit("companion", { ...update, at: Date.now() });
  }

  /** Bind the socket, write the MCP config and read the audit file's tail. */
  async start(): Promise<void> {
    const dir = companionSocketDir(this.#opts.socketDir);
    ensureDir(dir, 0o700);
    chmodPath(dir, 0o700);
    const env = this.#opts.listen(this.socket);
    this.#mcpEnv = env ?? { QUTTY_SOCK: this.socket };
    writeFileAtomic(
      this.mcpConfig,
      encoder.encode(
        companionMcpConfig(this.#opts.mcpShim, env ?? this.socket),
      ),
      0o600,
    );
    chmodPath(dir, 0o300); // traversable, not listable
    ensureDir(this.#opts.quttyDir, 0o755);
    ensureDir(joinLike(this.#opts.quttyDir, "companion"), 0o700);
    if (this.#opts.appSupportDir) {
      const text = await Deno.readTextFile(
        joinLike(this.#opts.appSupportDir, AUDIT_FILE),
      ).catch(() => "");
      this.audit.seed(parseAuditLines(text));
      const histRaw = await Deno.readTextFile(
        joinLike(this.#opts.appSupportDir, COMPANION_HISTORY_FILE),
      ).catch(() => "");
      if (histRaw) {
        try {
          this.#history = parseCompanionHistory(JSON.parse(histRaw));
        } catch { /* ignore malformed history file */ }
      }
    }
  }

  /**
   * Forward a user chat or voice turn to the companion runtime while recording it in the
   * persistent turn history so switching harnesses/models carries full context across sessions.
   */
  userSays(text: string, via: "chat" | "voice" = "chat"): number {
    const clean = text.trim();
    const entry: HandoffMessage | null = clean
      ? { role: "user", text: clean, at: Date.now() }
      : null;
    if (entry) this.#recordHistory(entry);
    this.#inFlightTurn = entry;
    try {
      return this.runtime.userSays(text, via);
    } finally {
      this.#inFlightTurn = null;
    }
  }

  #recordHistory(entry: HandoffMessage): void {
    this.#history.push(entry);
    if (this.#history.length > MAX_COMPANION_HISTORY) {
      this.#history.splice(0, this.#history.length - MAX_COMPANION_HISTORY);
    }
    if (this.#opts.appSupportDir) {
      try {
        ensureDir(this.#opts.appSupportDir, 0o700);
        const path = joinLike(
          this.#opts.appSupportDir,
          COMPANION_HISTORY_FILE,
        );
        writeFileAtomic(
          path,
          encoder.encode(JSON.stringify(this.#history, null, 2) + "\n"),
          0o600,
        );
      } catch (e) {
        console.error("companion: failed to persist companion-history.json", e);
      }
    }
  }

  /** Stop the brain, answer every waiter, remove the socket folder. */
  async stop(): Promise<void> {
    this.runtime.stop();
    this.#says.settleAll(null);
    this.#controls.settleAll({ ok: false, error: "Qutty is quitting" });
    unlinkPath(this.mcpConfig);
    await removeCompanionDir(companionSocketDir(this.#opts.socketDir));
  }

  /** A companion-only call (or a refused attempt), from the MCP handler. */
  record(call: PrivilegedCall): void {
    this.audit.record(call);
  }

  status(): { status: CompanionStatus; activity: AuditEntry[] } {
    return { status: this.runtime.status(), activity: this.audit.recent() };
  }

  /**
   * The page's settings: whether the brain may run, which one, its model ("" = the engine's
   * default), and the companion's name (a new name restarts the session: it is in the system
   * prompt).
   */
  configure(
    enabled: boolean,
    model: string,
    engine: BrainEngine = "claude",
    name: string = this.#name,
  ): CompanionStatus {
    const next = model || undefined;
    const called = companionName(name);
    if (
      next !== this.#model || engine !== this.#engine || called !== this.#name
    ) {
      this.#model = next;
      this.#engine = engine;
      this.#name = called;
      this.runtime.setAdapter(adapterLabel(engine, next));
      this.runtime.restart();
    }
    this.runtime.setEnabled(enabled);
    return this.runtime.status();
  }

  /** What the companion is called (Settings → Companion → Name). */
  get name(): string {
    return this.#name;
  }

  /** Settings → Companion → Tools now. */
  get tools(): CompanionToolSettings {
    return this.#tools;
  }

  /**
   * The page's Settings → Companion → Tools. When the set of tools that are on changes, the
   * brain's session is restarted: a brain reads `tools/list` once, when it starts.
   */
  setTools(tools: CompanionToolSettings): CompanionToolSettings {
    const changed = toolsOnKey(tools) !== toolsOnKey(this.#tools);
    this.#tools = tools;
    if (changed) this.runtime.restart();
    return this.#tools;
  }

  // --- `qutty-hook say` ------------------------------------------------------------------------

  /**
   * A `say` line from a tile's `qutty-hook say …`: show it in the companion's bubble; with
   * `--wait`, resolve with the button pressed (`null`: closed or timed out). Throws a usage or
   * validation error the shim prints.
   */
  async say(
    args: readonly string[],
    fromName: string,
  ): Promise<{ id: string; action?: string | null }> {
    const { message, wait } = parseSayRequest(parseSayArgs(args));
    const shown: CompanionMessage = { ...message, from: fromName };
    const answer = wait
      ? this.#says.wait(
        message.id,
        (message.timeoutMs || MAX_TIMEOUT_MS) + SAY_SLACK_MS,
        null,
      )
      : undefined;
    this.#emit("say", { message: shown, wait, at: Date.now() });
    if (!answer) return { id: message.id };
    return { id: message.id, action: await answer };
  }

  /** The page's answer to a waited-for `say`. */
  sayDone(id: string, action: string | null): boolean {
    return this.#says.settle(id, action);
  }

  // --- control commands --------------------------------------------------------------------------

  /** Send a command to the page and wait for its answer ({@linkcode HubEnv.control}). */
  control(command: ControlCommand): Promise<ControlResult> {
    const requestId = `ctl-${++this.#nextControl}`;
    const ms = command.kind === "web"
      ? WEB_CONTROL_TIMEOUT_MS
      : CONTROL_TIMEOUT_MS;
    const answer = this.#controls.wait(requestId, ms, {
      ok: false,
      error: "the window did not answer (is it open?)",
    });
    this.#emit("control", { requestId, command, at: Date.now() });
    return answer;
  }

  /** The page carried out (or failed) control command `requestId`. */
  controlDone(requestId: string, result: ControlResult): boolean {
    return this.#controls.settle(requestId, result);
  }
}

/**
 * Append `line` to the audit file: read it, add the line, write it back atomically (the app has
 * no `--allow-write`, and libc's variadic `open` cannot be called safely through FFI on arm64, so
 * there is no O_APPEND here). Past {@linkcode AUDIT_ROTATE_BYTES} the file moves to `.1`.
 */
export async function appendAudit(path: string, line: string): Promise<void> {
  let text = await Deno.readTextFile(path).catch(() => "");
  if (text.length > AUDIT_ROTATE_BYTES) {
    writeFileAtomic(
      path.replace(/\.jsonl$/, ".1.jsonl"),
      encoder.encode(text),
      0o600,
    );
    text = "";
  }
  if (text && !text.endsWith("\n")) text += "\n";
  writeFileAtomic(path, encoder.encode(text + line), 0o600);
}
