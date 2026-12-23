// Native Coding tile adapter for Aider (`aider`): drives the user's official `aider` CLI binary
// per turn while maintaining persistent conversation history via `--chat-history-file` and
// `--restore-chat-history`, streaming stdout live as transcript text, and surfacing modified files
// via `git diff` into Qutty's Changes tab.

import { programPath, resolveProgram } from "./pty.ts";
import { envGet } from "./agent-claude.ts";
import { pipedLaunch } from "../lib/agent/spawn.ts";
import { joinLike } from "../lib/os-path.ts";
import { tempDir } from "./os/env.ts";
import { writeFileAtomic } from "./libc.ts";
import { removeFile } from "./os/remove.ts";
import {
  type AgentAdapter,
  type AgentHooks,
  type AgentLivePatch,
  type AgentMessage,
  type AgentSessionSpec,
  type AgentSink,
  type PermissionMode,
} from "../lib/agent/adapter.ts";
import {
  buildAiderArgs,
  isAiderAuthError,
  parseAiderUsage,
  parseGitUnifiedDiff,
  prepareAiderMessage,
} from "../lib/agent/aider.ts";

export interface AiderAgentOptions {
  /** The tile's hub variables (`QUTTY_SOCK`, `QUTTY_TILE_ID`, …). */
  env: Record<string, string>;
  /** Explicit executable override (tests). */
  program?: string;
}

/** Decode base64 to bytes for temporary image attachments. */
function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Run `git diff` in `cwd` (best-effort; returns `""` outside a git repo or on error). */
async function readGitDiff(cwd: string): Promise<string> {
  const git = await resolveProgram("git");
  if (!git) return "";
  try {
    const out = await new Deno.Command(git, {
      args: ["diff", "--no-color"],
      cwd,
      stdin: "null",
      stdout: "piped",
      stderr: "null",
      signal: AbortSignal.timeout(5_000),
    }).output();
    return out.success ? new TextDecoder().decode(out.stdout) : "";
  } catch {
    return "";
  }
}

/** Native Aider CLI adapter implementing {@linkcode AgentAdapter}. */
export class AiderAgentAdapter implements AgentAdapter {
  readonly label = "Aider";
  readonly images = true;
  #opts: AiderAgentOptions;
  #program: string | undefined;
  #spec: AgentSessionSpec | undefined;
  #sink: AgentSink | undefined;
  #hooks: AgentHooks | undefined;
  #sessionId = "";
  #historyFile = "";
  #tempFiles: string[] = [];
  #model: string | undefined;
  #permissionMode: PermissionMode = "default";
  #turns = 0;
  #turnSeq = 0;
  #activeChild: Deno.ChildProcess | undefined;
  #interrupted = false;
  #stopped = false;

  constructor(opts: AiderAgentOptions) {
    this.#opts = opts;
  }

  async start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void> {
    const program = this.#opts.program ?? await resolveProgram("aider");
    if (!program) {
      throw new Error("Aider is not installed (no `aider` on PATH)");
    }
    this.#program = program;
    this.#spec = spec;
    this.#sink = sink;
    this.#hooks = hooks;
    this.#model = spec.model;
    this.#permissionMode = spec.permissionMode ?? "default";
    this.#sessionId = spec.resumeId ?? crypto.randomUUID();
    this.#historyFile = joinLike(
      tempDir(),
      `qutty-aider-${this.#sessionId.replace(/[^a-zA-Z0-9_-]/g, "")}.md`,
    );

    const now = Date.now();
    sink.event({
      kind: "permissionVia",
      via:
        "Qutty turn approval (plan: --chat-mode ask; acceptEdits/bypass: --yes-always)",
      at: now,
    });
    sink.event({
      kind: "session",
      sessionId: this.#sessionId,
      ...(this.#model ? { model: this.#model } : {}),
      cwd: spec.cwd,
      at: now,
    });
    sink.event({
      kind: "permissionMode",
      mode: this.#permissionMode,
      at: now,
    });
  }

  async send(message: AgentMessage): Promise<void> {
    if (
      this.#stopped || !this.#program || !this.#spec || !this.#sink ||
      !this.#hooks
    ) {
      throw new Error("the session is not running");
    }
    const sink = this.#sink;
    const spec = this.#spec;
    const startedAt = Date.now();
    this.#interrupted = false;

    const { prompt, files } = prepareAiderMessage(
      message,
      spec,
      this.#turns === 0,
    );
    if (!prompt.trim()) return;

    // Ask before running an editing turn in `default` permission mode.
    if (this.#permissionMode === "default") {
      const decision = await this.#hooks.approve({
        toolName: "Aider",
        input: {
          mode: "code",
          prompt: prompt.slice(0, 400),
          ...(files.length > 0 ? { files } : {}),
        },
      });
      if (decision === "deny") {
        sink.event({
          kind: "turnEnd",
          isError: false,
          result: "Cancelled by user.",
          durationMs: Date.now() - startedAt,
          at: Date.now(),
        });
        return;
      }
      if (decision === "always") {
        this.#permissionMode = "acceptEdits";
        sink.event({
          kind: "permissionMode",
          mode: "acceptEdits",
          at: Date.now(),
        });
      }
    }

    // Write image attachments to temporary files so Aider can inspect them via `--read`.
    const readFiles: string[] = [];
    for (const att of message.attachments ?? []) {
      if (att.kind !== "image") continue;
      const ext = att.mediaType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") ||
        "png";
      const file = joinLike(
        tempDir(),
        `qutty-aider-img-${crypto.randomUUID()}.${ext}`,
      );
      try {
        writeFileAtomic(file, decodeBase64(att.data), 0o600);
        this.#tempFiles.push(file);
        readFiles.push(file);
      } catch { /* ignore unreadable attachment */ }
    }

    const beforeDiff = this.#permissionMode === "plan"
      ? ""
      : await readGitDiff(spec.cwd);

    const args = buildAiderArgs({
      chatHistoryFile: this.#historyFile,
      restoreHistory: this.#turns > 0,
      prompt,
      ...(this.#model ? { model: this.#model } : {}),
      permissionMode: this.#permissionMode,
      files,
      readFiles,
    });

    const run = Deno.build.os === "windows"
      ? pipedLaunch(this.#program, args, this.#opts.env, envGet)
      : { program: this.#program, args, rawArguments: false };

    const env: Record<string, string> = {
      ...Deno.env.toObject(),
      ...this.#opts.env,
      PATH: programPath(this.#program),
      PYTHONUNBUFFERED: "1",
    };

    const child = new Deno.Command(run.program, {
      args: run.args,
      cwd: spec.cwd,
      env,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      windowsRawArguments: run.rawArguments,
    }).spawn();
    this.#activeChild = child;

    const textId = `aider-${++this.#turnSeq}`;
    let fullOut = "";
    let fullErr = "";

    const readStream = async (
      stream: ReadableStream<Uint8Array>,
      isErr: boolean,
    ) => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          if (!chunk) continue;
          if (isErr) {
            fullErr += chunk;
            for (const line of chunk.split(/\r?\n/)) {
              if (line.trim()) {
                sink.event({ kind: "stderr", text: line, at: Date.now() });
              }
            }
          } else {
            fullOut += chunk;
            sink.event({
              kind: "text",
              id: textId,
              delta: chunk,
              at: Date.now(),
            });
          }
        }
      } catch {
        // Stream closed on interrupt/stop.
      } finally {
        reader.releaseLock();
      }
    };

    const [status] = await Promise.all([
      child.status,
      readStream(child.stdout, false),
      readStream(child.stderr, true),
    ]);
    if (this.#activeChild === child) this.#activeChild = undefined;

    if (this.#stopped) return;
    if (this.#interrupted) {
      sink.event({ kind: "interrupted", at: Date.now() });
      sink.event({
        kind: "turnEnd",
        isError: false,
        durationMs: Date.now() - startedAt,
        at: Date.now(),
      });
      return;
    }

    this.#turns++;
    const combined = `${fullOut}\n${fullErr}`;
    if (!status.success && isAiderAuthError(combined)) {
      sink.event({
        kind: "auth",
        ok: false,
        message:
          "Aider needs a model API key (e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY).",
        at: Date.now(),
      });
    }

    // Surface file edits made during this turn into Qutty's Changes tab.
    if (this.#permissionMode !== "plan") {
      const afterDiff = await readGitDiff(spec.cwd);
      if (afterDiff && afterDiff !== beforeDiff) {
        const changedFiles = parseGitUnifiedDiff(afterDiff);
        if (changedFiles.length > 0) {
          const toolId = `aider-edit-${this.#turnSeq}`;
          const now = Date.now();
          sink.event({
            kind: "toolStart",
            id: toolId,
            name: "MultiEdit",
            at: now,
          });
          sink.event({
            kind: "toolInput",
            id: toolId,
            name: "MultiEdit",
            input: { files: changedFiles.map((f) => f.path) },
            at: now,
          });
          sink.event({
            kind: "toolResult",
            id: toolId,
            text: `Updated ${changedFiles.map((f) => f.path).join(", ")}`,
            isError: false,
            detail: {
              files: changedFiles,
              patch: changedFiles.flatMap((f) => f.patch),
            },
            at: now,
          });
        }
      }
    }

    const usage = parseAiderUsage(fullOut);
    sink.event({
      kind: "turnEnd",
      isError: !status.success,
      durationMs: Date.now() - startedAt,
      ...(usage?.outputTokens !== undefined
        ? { outputTokens: usage.outputTokens }
        : {}),
      ...(usage?.sessionCostUsd !== undefined
        ? { costUsd: usage.sessionCostUsd }
        : usage?.messageCostUsd !== undefined
        ? { costUsd: usage.messageCostUsd }
        : {}),
      ...(!status.success && fullErr.trim()
        ? { result: fullErr.trim().slice(-500) }
        : {}),
      at: Date.now(),
    });
  }

  interrupt(): Promise<void> {
    this.#interrupted = true;
    try {
      this.#activeChild?.kill("SIGTERM");
    } catch { /* already exited */ }
    return Promise.resolve();
  }

  configure(patch: AgentLivePatch): Promise<boolean> {
    if (patch.model !== undefined) {
      this.#model = patch.model || undefined;
      return Promise.resolve(true);
    }
    return Promise.resolve(false);
  }

  stop(): void {
    this.#stopped = true;
    try {
      this.#activeChild?.kill("SIGTERM");
    } catch { /* already exited */ }
    this.#activeChild = undefined;
    if (this.#historyFile) void removeFile(this.#historyFile);
    for (const f of this.#tempFiles) void removeFile(f);
    this.#tempFiles = [];
  }
}
