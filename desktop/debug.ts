// Built-in Debug Adapter Protocol (DAP) desktop extension (`debug`, #268).
//
// Manages real DAP adapter child processes (stdio `Content-Length` framing + optional
// loopback TCP connect for adapters like `dlv dap --listen=127.0.0.1:0` or `debugpy`),
// loads `.vscode/launch.json` configurations, enforces path validation, and emits typed
// debug session events back to Debugger tiles.

import { defineDesktopExtension } from "denext/desktop";
import {
  asValidation,
  objectSchema,
  optBool,
  optInt,
  optStr,
  optStrList,
  str,
} from "./schema.ts";
import { resolveProgram } from "./pty.ts";
import { findProgram } from "./run-command.ts";
import { homeDir, hostOs } from "./os/env.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  type DapBreakpoint,
  type DapCapabilities,
  type DapContinuedBody,
  type DapEvaluateResult,
  type DapEvent,
  type DapExitedBody,
  DapFrameDecoder,
  type DapMessage,
  type DapOutputBody,
  type DapResponse,
  type DapScope,
  type DapSourceBreakpoint,
  type DapStackFrame,
  type DapStoppedBody,
  type DapThread,
  type DapVariable,
  type DebugSessionPhase,
  encodeDapMessage,
  INITIAL_DEBUG_PHASE,
  reduceDebugSession,
} from "../lib/debug/dap-protocol.ts";
import {
  ALL_DEBUG_ADAPTER_IDS,
  buildDapLaunchArguments,
  buildPresetLaunchConfigs,
  DEBUG_ADAPTER_PROFILES,
  type DebugAdapterId,
  type DebugLaunchConfig,
  type DebugTransportKind,
  isDebugAdapterId,
  parseLaunchJson,
} from "../lib/debug/launch-config.ts";
import type {
  DebugLoadConfigsResult,
  DebugServiceEvent,
  DebugStartRequest,
  DebugStartResult,
} from "../lib/debug/client.ts";

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const TCP_LISTEN_TIMEOUT_MS = 8_000;
const DISCONNECT_TIMEOUT_MS = 800;
const EXIT_GRACE_MS = 500;
const MAX_LAUNCH_JSON_BYTES = 512 * 1024;

const textDecoder = new TextDecoder();

function extraToolDirs(): string[] {
  const h = homeDir();
  const base = h ? h.replace(/[\\/]+$/, "") : "";
  if (hostOs === "windows") {
    return base
      ? [`${base}\\.deno\\bin`, `${base}\\.cargo\\bin`, `${base}\\go\\bin`]
      : [];
  }
  const dirs = ["/opt/homebrew/bin", "/usr/local/bin"];
  if (base) {
    dirs.unshift(
      `${base}/.deno/bin`,
      `${base}/.cargo/bin`,
      `${base}/go/bin`,
      `${base}/.local/bin`,
    );
  }
  return dirs;
}

async function existsAsDir(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isDirectory;
  } catch {
    return false;
  }
}

async function readBoundedFile(
  path: string,
  limit: number,
): Promise<string | undefined> {
  try {
    const info = await Deno.stat(path);
    if (!info.isFile || info.size > limit) return undefined;
    return await Deno.readTextFile(path);
  } catch {
    return undefined;
  }
}

function parseLoopbackListenPort(text: string): number | undefined {
  const m = /(?:127\.0\.0\.1|localhost|\[::1\]):(\d{2,5})/i.exec(text);
  if (!m) return undefined;
  const port = Number(m[1]);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
}

interface PendingDapRequest {
  readonly command: string;
  resolve(body: Record<string, unknown> | undefined): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface DapAdapterProcessOptions {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly transport?: DebugTransportKind;
  readonly port?: number;
  readonly requestTimeoutMs?: number;
  readonly onEvent?: (event: DapEvent) => void;
  readonly onStderr?: (text: string) => void;
  readonly onClose?: (exitCode?: number) => void;
}

/**
 * Single DAP adapter child process over stdio (`Content-Length`) or loopback TCP.
 *
 * Manages request sequencing, per-request timeouts, event dispatch, and graceful
 * `disconnect` / `terminate` waiting briefly for clean child exit before `SIGTERM`.
 */
export class DapAdapterProcess {
  #child: Deno.ChildProcess;
  #transport: DebugTransportKind;
  #writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  #tcpConn: Deno.TcpConn | null = null;
  #stdoutReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  #stderrReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  #tcpReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  #readLoopPromise: Promise<void> = Promise.resolve();
  #stderrLoopPromise: Promise<void> = Promise.resolve();
  #nextSeq = 1;
  #pending = new Map<number, PendingDapRequest>();
  #requestTimeoutMs: number;
  #onEvent?: (event: DapEvent) => void;
  #onStderr?: (text: string) => void;
  #onClose?: (exitCode?: number) => void;
  #capabilities: DapCapabilities = {};
  #initialized = false;
  #initializedWaiters: (() => void)[] = [];
  #shuttingDown = false;
  #shutdownPromise: Promise<void> | null = null;
  #closed = false;
  #closeNotified = false;
  #readyPromise: Promise<void>;

  constructor(opts: DapAdapterProcessOptions) {
    this.#transport = opts.transport ?? "stdio";
    this.#requestTimeoutMs = opts.requestTimeoutMs ??
      DEFAULT_REQUEST_TIMEOUT_MS;
    this.#onEvent = opts.onEvent;
    this.#onStderr = opts.onStderr;
    this.#onClose = opts.onClose;

    this.#child = new Deno.Command(opts.program, {
      args: [...opts.args],
      cwd: opts.cwd,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();

    if (this.#transport === "stdio") {
      this.#writer = this.#child.stdin.getWriter();
      this.#readLoopPromise = this.#readDapStream(this.#child.stdout, "stdout");
      this.#stderrLoopPromise = this.#readTextStream(
        this.#child.stderr,
        "stderr",
      );
      this.#readyPromise = Promise.resolve();
    } else {
      // Loopback TCP mode (e.g. `dlv dap --listen=127.0.0.1:0` or `debugpy`).
      // Close child stdin immediately since DAP runs over the TCP socket.
      void this.#child.stdin.close().catch(() => {});
      this.#readyPromise = this.#connectLoopbackTcp(opts.port ?? 0);
    }
  }

  get closed(): boolean {
    return this.#closed || this.#shuttingDown;
  }

  get capabilities(): DapCapabilities {
    return this.#capabilities;
  }

  async ready(): Promise<void> {
    await this.#readyPromise;
  }

  /** Wait until the adapter emits the DAP `initialized` event (or timeout elapses). */
  waitForInitialized(timeoutMs = 3_000): Promise<boolean> {
    if (this.#initialized) return Promise.resolve(true);
    if (this.#closed) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const idx = this.#initializedWaiters.indexOf(onInit);
        if (idx >= 0) this.#initializedWaiters.splice(idx, 1);
        resolve(ok);
      };
      const onInit = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.#initializedWaiters.push(onInit);
    });
  }

  async initialize(adapterID: string): Promise<DapCapabilities> {
    await this.ready();
    const body = await this.request("initialize", {
      clientID: "qutty",
      clientName: "Qutty",
      adapterID,
      pathFormat: "path",
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
      supportsRunInTerminalRequest: false,
      locale: "en-US",
    });
    this.#capabilities = (body ?? {}) as DapCapabilities;
    return this.#capabilities;
  }

  request(
    command: string,
    args?: Record<string, unknown>,
    timeoutMs = this.#requestTimeoutMs,
  ): Promise<Record<string, unknown> | undefined> {
    if (
      this.#closed ||
      (this.#shuttingDown && command !== "disconnect" &&
        command !== "terminate")
    ) {
      return Promise.reject(new Error(`DAP adapter closed before ${command}`));
    }
    const seq = this.#nextSeq++;
    const payload: Record<string, unknown> = {
      seq,
      type: "request",
      command,
      ...(args !== undefined ? { arguments: args } : {}),
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(seq);
        reject(
          new Error(`DAP request "${command}" timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);
      this.#pending.set(seq, { command, resolve, reject, timer });

      void this.#write(payload).catch((err) => {
        clearTimeout(timer);
        this.#pending.delete(seq);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  /**
   * Gracefully shut down the debug adapter:
   * sends `disconnect` (or `terminate`), closes streams, waits briefly for the
   * child to exit cleanly, escalates to `SIGTERM` if needed, and drains readers
   * so no timers or OS handles leak.
   */
  shutdown(): Promise<void> {
    if (this.#shutdownPromise) return this.#shutdownPromise;
    this.#shuttingDown = true;
    this.#shutdownPromise = (async () => {
      try {
        if (!this.#closed && this.#writer) {
          if (this.#capabilities.supportsTerminateRequest) {
            await this.request(
              "terminate",
              { restart: false },
              DISCONNECT_TIMEOUT_MS,
            )
              .catch(() => {});
          }
          await this.request(
            "disconnect",
            { restart: false, terminateDebuggee: true },
            DISCONNECT_TIMEOUT_MS,
          ).catch(() => {});
        }
      } finally {
        this.#closed = true;
        this.#rejectAll(new Error("DAP session closed"));
        this.#flushInitializedWaiters();

        if (this.#writer) {
          const w = this.#writer;
          this.#writer = null;
          try {
            await w.close();
          } catch {
            // ignore
          }
        }

        if (this.#tcpConn) {
          const conn = this.#tcpConn;
          this.#tcpConn = null;
          try {
            conn.close();
          } catch {
            // ignore
          }
        }

        let exitCode: number | undefined;
        let exited = false;
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            this.#child.status.then((st) => {
              exited = true;
              exitCode = st.code;
            }, () => {
              exited = true;
            }),
            new Promise<void>((resolve) => {
              graceTimer = setTimeout(resolve, EXIT_GRACE_MS);
            }),
          ]);
        } finally {
          if (graceTimer !== undefined) clearTimeout(graceTimer);
        }

        if (!exited) {
          try {
            this.#child.kill("SIGTERM");
          } catch {
            // already exited
          }
          let killTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              this.#child.status.then((st) => {
                exited = true;
                exitCode = st.code;
              }, () => {
                exited = true;
              }),
              new Promise<void>((resolve) => {
                killTimer = setTimeout(resolve, EXIT_GRACE_MS);
              }),
            ]);
          } finally {
            if (killTimer !== undefined) clearTimeout(killTimer);
          }
          if (!exited) {
            try {
              this.#child.kill("SIGKILL");
            } catch {
              // ignore
            }
            await this.#child.status.then((st) => {
              exitCode = st.code;
            }).catch(() => {});
          }
        }

        // Cancel any lingering readers and await loops to release all pipe resources.
        await Promise.allSettled([
          this.#stdoutReader?.cancel().catch(() => {}),
          this.#stderrReader?.cancel().catch(() => {}),
          this.#tcpReader?.cancel().catch(() => {}),
        ]);
        await Promise.allSettled([
          this.#readLoopPromise,
          this.#stderrLoopPromise,
        ]);

        this.#notifyClose(exitCode);
      }
    })();
    return this.#shutdownPromise;
  }

  async #connectLoopbackTcp(explicitPort: number): Promise<void> {
    let resolvePort!: (port: number) => void;
    const portPromise = new Promise<number>((res) => {
      resolvePort = res;
    });
    let resolved = false;
    const foundPort = (text: string) => {
      if (resolved) return;
      const p = parseLoopbackListenPort(text);
      if (p) {
        resolved = true;
        resolvePort(p);
      }
    };

    const stdoutLoop = this.#readTextStream(
      this.#child.stdout,
      "stdout",
      foundPort,
    );
    const stderrLoop = this.#readTextStream(
      this.#child.stderr,
      "stderr",
      foundPort,
    );
    this.#stderrLoopPromise = Promise.allSettled([stdoutLoop, stderrLoop]).then(
      () => {},
    );

    let targetPort = explicitPort;
    if (targetPort <= 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        targetPort = await Promise.race([
          portPromise,
          new Promise<number>((_, rej) => {
            timer = setTimeout(
              () =>
                rej(
                  new Error(
                    "Timed out waiting for DAP adapter loopback TCP listen address.",
                  ),
                ),
              TCP_LISTEN_TIMEOUT_MS,
            );
          }),
          this.#child.status.then((st) => {
            throw new Error(
              `DAP adapter exited (code ${st.code}) before opening TCP listener.`,
            );
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }

    const conn = await this.#dialLoopbackWithRetry(targetPort);
    this.#tcpConn = conn;
    this.#writer = conn.writable.getWriter();
    this.#readLoopPromise = this.#readDapStream(conn.readable, "tcp");
  }

  async #dialLoopbackWithRetry(port: number): Promise<Deno.TcpConn> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        return await Deno.connect({ hostname: "127.0.0.1", port });
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 80));
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  async #write(payload: Record<string, unknown>): Promise<void> {
    if (!this.#writer) throw new Error("DAP stream writer is closed");
    await this.#writer.write(encodeDapMessage(payload));
  }

  async #readDapStream(
    stream: ReadableStream<Uint8Array>,
    kind: "stdout" | "tcp",
  ): Promise<void> {
    const reader = stream.getReader();
    if (kind === "stdout") this.#stdoutReader = reader;
    else this.#tcpReader = reader;
    const decoder = new DapFrameDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        let messages: DapMessage[];
        try {
          messages = decoder.push(value);
        } catch (err) {
          this.#onStderr?.(
            `[dap framing error] ${
              err instanceof Error ? err.message : String(err)
            }\n`,
          );
          decoder.reset();
          continue;
        }
        for (const msg of messages) {
          this.#handleMessage(msg);
        }
      }
    } catch {
      // Stream closed or cancelled.
    } finally {
      if (kind === "stdout" && this.#stdoutReader === reader) {
        this.#stdoutReader = null;
      }
      if (kind === "tcp" && this.#tcpReader === reader) {
        this.#tcpReader = null;
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
      if (!this.#shuttingDown) {
        this.#closed = true;
        this.#rejectAll(new Error("DAP adapter stream closed"));
        this.#flushInitializedWaiters();
        void this.#child.status.then(
          (st) => this.#notifyClose(st.code),
          () => this.#notifyClose(undefined),
        );
      }
    }
  }

  async #readTextStream(
    stream: ReadableStream<Uint8Array>,
    kind: "stdout" | "stderr",
    onText?: (text: string) => void,
  ): Promise<void> {
    const reader = stream.getReader();
    if (kind === "stderr") this.#stderrReader = reader;
    else this.#stdoutReader = reader;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const text = textDecoder.decode(value, { stream: true });
        if (text) {
          onText?.(text);
          if (kind === "stderr") this.#onStderr?.(text);
        }
      }
    } catch {
      // Stream closed or cancelled.
    } finally {
      if (kind === "stderr" && this.#stderrReader === reader) {
        this.#stderrReader = null;
      }
      if (kind === "stdout" && this.#stdoutReader === reader) {
        this.#stdoutReader = null;
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  }

  #handleMessage(msg: DapMessage): void {
    if (msg.type === "response") {
      const res = msg as DapResponse;
      const pending = this.#pending.get(res.request_seq);
      if (!pending) return;
      this.#pending.delete(res.request_seq);
      clearTimeout(pending.timer);
      if (!res.success) {
        pending.reject(
          new Error(res.message || `DAP ${pending.command} failed`),
        );
      } else {
        pending.resolve(res.body);
      }
      return;
    }

    if (msg.type === "event") {
      const ev = msg as DapEvent;
      if (ev.event === "initialized") {
        this.#initialized = true;
        this.#flushInitializedWaiters();
      }
      this.#onEvent?.(ev);
      return;
    }

    // Reverse request from adapter (e.g. `runInTerminal`): respond cleanly so it doesn't stall.
    if (msg.type === "request") {
      const seq = this.#nextSeq++;
      void this.#write({
        seq,
        type: "response",
        request_seq: msg.seq,
        success: false,
        command: msg.command,
        message: `Reverse request "${msg.command}" is not supported.`,
      }).catch(() => {});
    }
  }

  #rejectAll(err: Error): void {
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.#pending.clear();
  }

  #flushInitializedWaiters(): void {
    const waiters = this.#initializedWaiters;
    this.#initializedWaiters = [];
    for (const w of waiters) w();
  }

  #notifyClose(exitCode?: number): void {
    if (this.#closeNotified) return;
    this.#closeNotified = true;
    this.#onClose?.(exitCode);
  }
}

interface ActiveDebugSession {
  readonly tileId: string;
  readonly cwd: string;
  readonly config: DebugLaunchConfig;
  readonly proc: DapAdapterProcess;
  phase: DebugSessionPhase;
  lastThreadId: number;
  lastExitCode?: number;
}

export interface DebugServiceOptions {
  readonly resolveProgram?: (program: string) => Promise<string | undefined>;
  readonly emit?: (ev: DebugServiceEvent) => void;
  readonly requestTimeoutMs?: number;
}

/**
 * Multi-tile DAP session manager (`desktop/debug.ts`).
 */
export class DebugService {
  #sessions = new Map<string, ActiveDebugSession>();
  #resolveProgram: (program: string) => Promise<string | undefined>;
  #emit?: (ev: DebugServiceEvent) => void;
  #requestTimeoutMs: number;

  constructor(opts?: DebugServiceOptions) {
    this.#resolveProgram = opts?.resolveProgram ?? defaultResolveDebugProgram;
    this.#emit = opts?.emit;
    this.#requestTimeoutMs = opts?.requestTimeoutMs ??
      DEFAULT_REQUEST_TIMEOUT_MS;
  }

  setEmitter(emit: (ev: DebugServiceEvent) => void): void {
    this.#emit = emit;
  }

  getPhase(tileId: string): DebugSessionPhase {
    return this.#sessions.get(tileId)?.phase ?? INITIAL_DEBUG_PHASE;
  }

  async loadConfigs(
    cwd: string,
    activeFile?: string,
  ): Promise<DebugLoadConfigsResult> {
    const cleanCwd = cwd.trim();
    const warnings: string[] = [];
    if (!isAbsolutePath(cleanCwd) || !(await existsAsDir(cleanCwd))) {
      return {
        cwd: cleanCwd,
        launchJsonConfigs: [],
        presets: buildPresetLaunchConfigs(cleanCwd || ".", activeFile),
        warnings: [
          `Workspace folder does not exist or is not absolute: ${cleanCwd}`,
        ],
        availableAdapters: [],
      };
    }

    const launchJsonPath = joinLike(cleanCwd, ".vscode/launch.json");
    const rawLaunch = await readBoundedFile(
      launchJsonPath,
      MAX_LAUNCH_JSON_BYTES,
    );
    let launchJsonConfigs: DebugLaunchConfig[] = [];
    if (rawLaunch !== undefined) {
      const parsed = parseLaunchJson(rawLaunch, {
        workspaceFolder: cleanCwd,
        ...(activeFile ? { file: activeFile } : {}),
      });
      launchJsonConfigs = parsed.configurations;
      warnings.push(...parsed.warnings);
    }

    const availableAdapters: DebugAdapterId[] = [];
    for (const id of ALL_DEBUG_ADAPTER_IDS) {
      const profile = DEBUG_ADAPTER_PROFILES[id];
      for (const cand of profile.commandCandidates) {
        const bin = await this.#resolveProgram(cand.program);
        if (bin) {
          availableAdapters.push(id);
          break;
        }
      }
    }

    return {
      cwd: cleanCwd,
      ...(rawLaunch !== undefined ? { launchJsonPath } : {}),
      launchJsonConfigs,
      presets: buildPresetLaunchConfigs(cleanCwd, activeFile),
      warnings,
      availableAdapters,
    };
  }

  async startSession(req: DebugStartRequest): Promise<DebugStartResult> {
    const tileId = req.tileId.trim();
    const cleanCwd = req.cwd.trim();
    if (!tileId) {
      return {
        ok: false,
        phase: INITIAL_DEBUG_PHASE,
        error: "Missing debugger tileId.",
      };
    }
    if (!isAbsolutePath(cleanCwd) || !(await existsAsDir(cleanCwd))) {
      return {
        ok: false,
        phase: {
          kind: "terminated",
          error: `Workspace directory does not exist: ${cleanCwd}`,
        },
        error: `Workspace directory does not exist: ${cleanCwd}`,
      };
    }
    if (req.config.program.includes("\0")) {
      return {
        ok: false,
        phase: { kind: "terminated", error: "Program path contains NUL byte." },
        error: "Program path contains NUL byte.",
      };
    }

    // Stop any previous session on this tile cleanly first.
    await this.stopSession(tileId);

    const resolvedCmd = await this.#resolveAdapterCommand(req);
    if (!resolvedCmd) {
      const profile = DEBUG_ADAPTER_PROFILES[req.config.adapterId];
      const errMsg =
        `Debug adapter for ${profile.label} not found on PATH. ${profile.installHint}`;
      const phase: DebugSessionPhase = { kind: "terminated", error: errMsg };
      this.#emit?.({ tileId, kind: "phase", phase });
      return { ok: false, phase, error: errMsg };
    }

    let phase = reduceDebugSession(INITIAL_DEBUG_PHASE, {
      type: "launch",
      adapterId: req.config.adapterId,
      program: req.config.program,
    });
    this.#emit?.({ tileId, kind: "phase", phase });

    const sessionBox: { current?: ActiveDebugSession } = {};
    const proc = new DapAdapterProcess({
      program: resolvedCmd.bin,
      args: resolvedCmd.args,
      cwd: cleanCwd,
      transport: resolvedCmd.transport,
      port: resolvedCmd.port,
      requestTimeoutMs: this.#requestTimeoutMs,
      onEvent: (ev) => {
        if (sessionBox.current) {
          this.#handleAdapterEvent(sessionBox.current, ev);
        }
      },
      onStderr: (text) => {
        this.#emit?.({
          tileId,
          kind: "output",
          category: "stderr",
          output: text,
        });
      },
      onClose: (exitCode) => {
        const current = sessionBox.current;
        if (!current) return;
        if (this.#sessions.get(tileId) === current) {
          this.#sessions.delete(tileId);
        }
        if (current.phase.kind !== "terminated") {
          const code = current.lastExitCode ?? exitCode;
          current.phase = reduceDebugSession(current.phase, {
            type: "terminated",
            ...(code !== undefined ? { exitCode: code } : {}),
          });
          this.#emit?.({ tileId, kind: "phase", phase: current.phase });
          this.#emit?.({
            tileId,
            kind: "terminated",
            ...(code !== undefined ? { exitCode: code } : {}),
          });
        }
      },
    });

    const session: ActiveDebugSession = {
      tileId,
      cwd: cleanCwd,
      config: req.config,
      proc,
      phase,
      lastThreadId: 1,
    };
    sessionBox.current = session;
    this.#sessions.set(tileId, session);

    try {
      const caps = await proc.initialize(req.config.adapterId);
      const launchArgs = buildDapLaunchArguments(req.config, cleanCwd);

      // Start launch/attach request. In DAP, some adapters emit `initialized`
      // before `launch` responds, others during/after `initialize`.
      const launchPromise = proc.request(req.config.request, launchArgs);
      await Promise.race([
        proc.waitForInitialized(2_000),
        launchPromise.catch(() => {}),
      ]);

      // Apply initial breakpoints before configurationDone.
      if (req.initialBreakpoints) {
        for (const [filePath, bps] of Object.entries(req.initialBreakpoints)) {
          if (bps.length === 0) continue;
          const verified = await this.setBreakpoints(tileId, filePath, bps)
            .catch(() => []);
          if (verified.length > 0) {
            this.#emit?.({
              tileId,
              kind: "breakpoints",
              filePath,
              breakpoints: verified,
            });
          }
        }
      }

      if (caps.supportsConfigurationDoneRequest !== false) {
        await proc.request("configurationDone", {}).catch(() => {});
      }

      await launchPromise;

      if (session.phase.kind === "launching") {
        phase = reduceDebugSession(session.phase, {
          type: "configured",
          threadId: session.lastThreadId,
        });
        session.phase = phase;
        this.#emit?.({ tileId, kind: "phase", phase });
      }
      return { ok: true, phase: session.phase };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await proc.shutdown().catch(() => {});
      if (this.#sessions.get(tileId) === session) {
        this.#sessions.delete(tileId);
      }
      const termPhase: DebugSessionPhase = {
        kind: "terminated",
        error: message,
      };
      session.phase = termPhase;
      this.#emit?.({ tileId, kind: "phase", phase: termPhase });
      this.#emit?.({ tileId, kind: "terminated", error: message });
      return { ok: false, phase: termPhase, error: message };
    }
  }

  async setBreakpoints(
    tileId: string,
    filePath: string,
    breakpoints: readonly DapSourceBreakpoint[],
  ): Promise<DapBreakpoint[]> {
    const sess = this.#sessions.get(tileId);
    if (!sess || sess.proc.closed) return [];
    const body = await sess.proc.request("setBreakpoints", {
      source: { path: filePath },
      breakpoints: breakpoints.map((bp) => ({
        line: bp.line,
        ...(bp.column !== undefined ? { column: bp.column } : {}),
        ...(bp.condition ? { condition: bp.condition } : {}),
        ...(bp.hitCondition ? { hitCondition: bp.hitCondition } : {}),
        ...(bp.logMessage ? { logMessage: bp.logMessage } : {}),
      })),
    });
    const list = Array.isArray(body?.breakpoints)
      ? (body.breakpoints as DapBreakpoint[])
      : [];
    this.#emit?.({
      tileId,
      kind: "breakpoints",
      filePath,
      breakpoints: list,
    });
    return list;
  }

  async continue(tileId: string, threadId?: number): Promise<void> {
    const sess = this.#requireSession(tileId);
    const tid = threadId ?? sess.lastThreadId;
    await sess.proc.request("continue", { threadId: tid });
    sess.phase = reduceDebugSession(sess.phase, {
      type: "continued",
      threadId: tid,
    });
    this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
  }

  async pause(tileId: string, threadId?: number): Promise<void> {
    const sess = this.#requireSession(tileId);
    const tid = threadId ?? sess.lastThreadId;
    await sess.proc.request("pause", { threadId: tid });
  }

  async next(tileId: string, threadId?: number): Promise<void> {
    const sess = this.#requireSession(tileId);
    const tid = threadId ?? sess.lastThreadId;
    await sess.proc.request("next", { threadId: tid });
    if (sess.phase.kind === "stopped") {
      sess.phase = reduceDebugSession(sess.phase, {
        type: "continued",
        threadId: tid,
      });
      this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
    }
  }

  async stepIn(tileId: string, threadId?: number): Promise<void> {
    const sess = this.#requireSession(tileId);
    const tid = threadId ?? sess.lastThreadId;
    await sess.proc.request("stepIn", { threadId: tid });
    if (sess.phase.kind === "stopped") {
      sess.phase = reduceDebugSession(sess.phase, {
        type: "continued",
        threadId: tid,
      });
      this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
    }
  }

  async stepOut(tileId: string, threadId?: number): Promise<void> {
    const sess = this.#requireSession(tileId);
    const tid = threadId ?? sess.lastThreadId;
    await sess.proc.request("stepOut", { threadId: tid });
    if (sess.phase.kind === "stopped") {
      sess.phase = reduceDebugSession(sess.phase, {
        type: "continued",
        threadId: tid,
      });
      this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
    }
  }

  async threads(tileId: string): Promise<DapThread[]> {
    const sess = this.#requireSession(tileId);
    const body = await sess.proc.request("threads", {});
    return Array.isArray(body?.threads) ? (body.threads as DapThread[]) : [];
  }

  async stackTrace(tileId: string, threadId: number): Promise<DapStackFrame[]> {
    const sess = this.#requireSession(tileId);
    const body = await sess.proc.request("stackTrace", {
      threadId,
      startFrame: 0,
      levels: 40,
    });
    return Array.isArray(body?.stackFrames)
      ? (body.stackFrames as DapStackFrame[])
      : [];
  }

  async scopes(tileId: string, frameId: number): Promise<DapScope[]> {
    const sess = this.#requireSession(tileId);
    const body = await sess.proc.request("scopes", { frameId });
    return Array.isArray(body?.scopes) ? (body.scopes as DapScope[]) : [];
  }

  async variables(
    tileId: string,
    variablesReference: number,
  ): Promise<DapVariable[]> {
    const sess = this.#requireSession(tileId);
    const body = await sess.proc.request("variables", { variablesReference });
    return Array.isArray(body?.variables)
      ? (body.variables as DapVariable[])
      : [];
  }

  async evaluate(
    tileId: string,
    expression: string,
    frameId?: number,
    context: "watch" | "repl" | "hover" = "repl",
  ): Promise<DapEvaluateResult> {
    const sess = this.#requireSession(tileId);
    const body = await sess.proc.request("evaluate", {
      expression,
      ...(frameId !== undefined ? { frameId } : {}),
      context,
    });
    return {
      result: typeof body?.result === "string"
        ? body.result
        : String(body?.result ?? ""),
      ...(typeof body?.type === "string" ? { type: body.type } : {}),
      variablesReference: typeof body?.variablesReference === "number"
        ? body.variablesReference
        : 0,
    };
  }

  async stopSession(tileId: string): Promise<void> {
    const sess = this.#sessions.get(tileId);
    if (!sess) return;
    this.#sessions.delete(tileId);
    await sess.proc.shutdown();
    if (sess.phase.kind !== "terminated") {
      sess.phase = reduceDebugSession(sess.phase, {
        type: "terminated",
        ...(sess.lastExitCode !== undefined
          ? { exitCode: sess.lastExitCode }
          : {}),
      });
      this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
      this.#emit?.({
        tileId,
        kind: "terminated",
        ...(sess.lastExitCode !== undefined
          ? { exitCode: sess.lastExitCode }
          : {}),
      });
    }
  }

  async stopAll(): Promise<void> {
    const ids = [...this.#sessions.keys()];
    for (const id of ids) {
      await this.stopSession(id);
    }
  }

  #requireSession(tileId: string): ActiveDebugSession {
    const sess = this.#sessions.get(tileId);
    if (!sess || sess.proc.closed) {
      throw new Error(`No active debug session for tile "${tileId}".`);
    }
    return sess;
  }

  async #resolveAdapterCommand(
    req: DebugStartRequest,
  ): Promise<
    {
      bin: string;
      args: readonly string[];
      transport: DebugTransportKind;
      port?: number;
    } | null
  > {
    if (req.adapterCommand) {
      const explicit = req.adapterCommand;
      const bin = isAbsolutePath(explicit.program)
        ? explicit.program
        : await this.#resolveProgram(explicit.program);
      if (!bin) return null;
      return {
        bin,
        args: explicit.args ?? [],
        transport: explicit.transport ?? "stdio",
        ...(explicit.port !== undefined ? { port: explicit.port } : {}),
      };
    }

    const profile = DEBUG_ADAPTER_PROFILES[req.config.adapterId];
    for (const cand of profile.commandCandidates) {
      const bin = await this.#resolveProgram(cand.program);
      if (bin) {
        return {
          bin,
          args: cand.args,
          transport: cand.transport,
          ...(cand.port !== undefined ? { port: cand.port } : {}),
        };
      }
    }
    return null;
  }

  #handleAdapterEvent(sess: ActiveDebugSession, ev: DapEvent): void {
    const { tileId } = sess;
    if (ev.event === "stopped") {
      const body = (ev.body ?? {}) as unknown as DapStoppedBody;
      const threadId = typeof body.threadId === "number"
        ? body.threadId
        : sess.lastThreadId;
      sess.lastThreadId = threadId;
      const reason = typeof body.reason === "string" && body.reason
        ? body.reason
        : "pause";

      // Fetch stack frames automatically so the UI immediately highlights the stopped line.
      void this.stackTrace(tileId, threadId).then(
        (frames) => {
          const top = frames[0];
          sess.phase = reduceDebugSession(sess.phase, {
            type: "stopped",
            threadId,
            reason,
            ...(top ? { frameId: top.id, line: top.line } : {}),
            ...(top?.source?.path ? { sourcePath: top.source.path } : {}),
          });
          this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
          this.#emit?.({
            tileId,
            kind: "stopped",
            threadId,
            reason,
            ...(body.description ? { description: body.description } : {}),
            frames,
          });
        },
        () => {
          sess.phase = reduceDebugSession(sess.phase, {
            type: "stopped",
            threadId,
            reason,
          });
          this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
          this.#emit?.({
            tileId,
            kind: "stopped",
            threadId,
            reason,
            ...(body.description ? { description: body.description } : {}),
            frames: [],
          });
        },
      );
      return;
    }

    if (ev.event === "continued") {
      const body = (ev.body ?? {}) as unknown as DapContinuedBody;
      const threadId = typeof body.threadId === "number"
        ? body.threadId
        : sess.lastThreadId;
      sess.lastThreadId = threadId;
      sess.phase = reduceDebugSession(sess.phase, {
        type: "continued",
        threadId,
      });
      this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
      return;
    }

    if (ev.event === "output") {
      const body = (ev.body ?? {}) as unknown as DapOutputBody;
      if (typeof body.output === "string" && body.output.length > 0) {
        this.#emit?.({
          tileId,
          kind: "output",
          category: body.category || "console",
          output: body.output,
          ...(body.source?.path ? { sourcePath: body.source.path } : {}),
          ...(typeof body.line === "number" ? { line: body.line } : {}),
        });
      }
      return;
    }

    if (ev.event === "exited") {
      const body = (ev.body ?? {}) as unknown as DapExitedBody;
      if (typeof body.exitCode === "number") {
        sess.lastExitCode = body.exitCode;
      }
      return;
    }

    if (ev.event === "terminated") {
      sess.phase = reduceDebugSession(sess.phase, {
        type: "terminated",
        ...(sess.lastExitCode !== undefined
          ? { exitCode: sess.lastExitCode }
          : {}),
      });
      this.#emit?.({ tileId, kind: "phase", phase: sess.phase });
      this.#emit?.({
        tileId,
        kind: "terminated",
        ...(sess.lastExitCode !== undefined
          ? { exitCode: sess.lastExitCode }
          : {}),
      });
      void this.stopSession(tileId);
    }
  }
}

async function defaultResolveDebugProgram(
  program: string,
): Promise<string | undefined> {
  const viaPty = await resolveProgram(program);
  if (viaPty) return viaPty;
  const viaFind = await findProgram(program, extraToolDirs());
  if (viaFind) return viaFind;
  if (program === "deno") {
    try {
      const selfBin = Deno.execPath();
      if (/(?:^|[\\/])deno(?:\.exe)?$/i.test(selfBin)) return selfBin;
    } catch {
      // ignore
    }
  }
  return undefined;
}

// ── Desktop IPC extension wiring ────────────────────────────────────────────

let service: DebugService | undefined;

function getService(
  emit?: (event: string, payload: unknown) => void,
): DebugService {
  if (!service) {
    service = new DebugService();
  }
  if (emit) {
    service.setEmitter((ev) => emit("event", ev));
  }
  return service;
}

const loadConfigsInput = objectSchema<{ cwd: string; activeFile?: string }>(
  (v, issues) => {
    const cwd = str(v, "cwd", issues, 4096);
    const activeFile = optStr(v, "activeFile", issues, 4096);
    return {
      cwd,
      ...(activeFile !== undefined ? { activeFile } : {}),
    };
  },
);

const tileOnlyInput = objectSchema<{ tileId: string }>((v, issues) => ({
  tileId: str(v, "tileId", issues, 128),
}));

const threadActionInput = objectSchema<{ tileId: string; threadId?: number }>(
  (v, issues) => {
    const tileId = str(v, "tileId", issues, 128);
    const threadId = optInt(v, "threadId", issues, 0, 1_000_000);
    return {
      tileId,
      ...(threadId !== undefined ? { threadId } : {}),
    };
  },
);

const stackTraceInput = objectSchema<{ tileId: string; threadId: number }>(
  (v, issues) => ({
    tileId: str(v, "tileId", issues, 128),
    threadId: optInt(v, "threadId", issues, 0, 1_000_000) ?? 1,
  }),
);

const scopesInput = objectSchema<{ tileId: string; frameId: number }>(
  (v, issues) => ({
    tileId: str(v, "tileId", issues, 128),
    frameId: optInt(v, "frameId", issues, 0, 10_000_000) ?? 0,
  }),
);

const variablesInput = objectSchema<
  { tileId: string; variablesReference: number }
>((v, issues) => ({
  tileId: str(v, "tileId", issues, 128),
  variablesReference: optInt(v, "variablesReference", issues, 1, 100_000_000) ??
    1,
}));

const evaluateInput = objectSchema<{
  tileId: string;
  expression: string;
  frameId?: number;
  context?: "watch" | "repl" | "hover";
}>((v, issues) => {
  const tileId = str(v, "tileId", issues, 128);
  const expression = str(v, "expression", issues, 4096);
  const frameId = optInt(v, "frameId", issues, 0, 10_000_000);
  const rawCtx = optStr(v, "context", issues, 16);
  const context = rawCtx === "watch" || rawCtx === "hover" || rawCtx === "repl"
    ? rawCtx
    : undefined;
  return {
    tileId,
    expression,
    ...(frameId !== undefined ? { frameId } : {}),
    ...(context ? { context } : {}),
  };
});

const setBreakpointsInput = objectSchema<{
  tileId: string;
  filePath: string;
  breakpoints: DapSourceBreakpoint[];
}>((v, issues) => {
  const tileId = str(v, "tileId", issues, 128);
  const filePath = str(v, "filePath", issues, 4096);
  const rawList = v.breakpoints;
  const breakpoints: DapSourceBreakpoint[] = [];
  if (!Array.isArray(rawList) || rawList.length > 500) {
    issues.push({
      message: "breakpoints must be an array of at most 500 items",
      path: ["breakpoints"],
    });
  } else {
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      if (
        typeof o.line !== "number" || !Number.isInteger(o.line) || o.line < 1
      ) {
        continue;
      }
      breakpoints.push({
        line: o.line,
        ...(typeof o.condition === "string" && o.condition.trim()
          ? { condition: o.condition.slice(0, 1024) }
          : {}),
        ...(typeof o.logMessage === "string" && o.logMessage.trim()
          ? { logMessage: o.logMessage.slice(0, 1024) }
          : {}),
      });
    }
  }
  return { tileId, filePath, breakpoints };
});

const startInput = objectSchema<DebugStartRequest>((v, issues) => {
  const tileId = str(v, "tileId", issues, 128);
  const cwd = str(v, "cwd", issues, 4096);
  const rawCfg = v.config;
  if (!rawCfg || typeof rawCfg !== "object" || Array.isArray(rawCfg)) {
    issues.push({ message: "config must be an object", path: ["config"] });
    return {
      tileId,
      cwd,
      config: {
        name: "Invalid",
        adapterId: "deno",
        request: "launch",
        program: "",
        source: "preset",
      },
    };
  }
  const c = rawCfg as Record<string, unknown>;
  const rawAdapter = str(c, "adapterId", issues, 32);
  if (rawAdapter && !isDebugAdapterId(rawAdapter)) {
    issues.push({
      message: "adapterId must be one of deno, node, python, lldb, go",
      path: ["config", "adapterId"],
    });
  }
  const name = optStr(c, "name", issues, 256) ?? "Debug";
  const request = c.request === "attach" ? "attach" : "launch";
  const program = typeof c.program === "string" ? c.program.slice(0, 4096) : "";
  if (program.includes("\0")) {
    issues.push({
      message: "program must not contain NUL",
      path: ["config", "program"],
    });
  }
  const args = optStrList(c, "args", issues, 128, 2048);
  const cfgCwd = optStr(c, "cwd", issues, 4096);
  const stopOnEntry = optBool(c, "stopOnEntry", issues);
  const source = c.source === "launch.json" || c.source === "test"
    ? c.source
    : "preset";

  let env: Record<string, string> | undefined;
  if (c.env && typeof c.env === "object" && !Array.isArray(c.env)) {
    env = {};
    for (const [k, val] of Object.entries(c.env as Record<string, unknown>)) {
      if (typeof val === "string" && !k.includes("\0") && !val.includes("\0")) {
        env[k] = val.slice(0, 4096);
      }
    }
  }

  let initialBreakpoints: Record<string, DapSourceBreakpoint[]> | undefined;
  if (
    v.initialBreakpoints &&
    typeof v.initialBreakpoints === "object" &&
    !Array.isArray(v.initialBreakpoints)
  ) {
    initialBreakpoints = {};
    for (
      const [fp, bps] of Object.entries(
        v.initialBreakpoints as Record<string, unknown>,
      )
    ) {
      if (!Array.isArray(bps) || fp.includes("\0")) continue;
      initialBreakpoints[fp] = bps
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === "object" && !Array.isArray(item),
        )
        .filter((o) =>
          typeof o.line === "number" && Number.isInteger(o.line) && o.line >= 1
        )
        .map((o) => ({
          line: o.line as number,
          ...(typeof o.condition === "string" && o.condition.trim()
            ? { condition: o.condition.slice(0, 1024) }
            : {}),
          ...(typeof o.logMessage === "string" && o.logMessage.trim()
            ? { logMessage: o.logMessage.slice(0, 1024) }
            : {}),
        }));
    }
  }

  return {
    tileId,
    cwd,
    config: {
      name,
      adapterId: isDebugAdapterId(rawAdapter) ? rawAdapter : "deno",
      request,
      program,
      ...(args ? { args } : {}),
      ...(cfgCwd ? { cwd: cfgCwd } : {}),
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      ...(stopOnEntry !== undefined ? { stopOnEntry } : {}),
      source,
      ...(c.extra && typeof c.extra === "object" && !Array.isArray(c.extra)
        ? { extra: c.extra as Record<string, unknown> }
        : {}),
    },
    ...(initialBreakpoints ? { initialBreakpoints } : {}),
  };
});

type Ctx = { emit: (event: string, payload: unknown) => void };

export default defineDesktopExtension({
  name: "debug",
  events: ["event"],
  setup: () => {
    service = new DebugService();
  },
  methods: {
    debugLoadConfigs: {
      input: loadConfigsInput,
      handler: (args: unknown, ctx: Ctx): Promise<DebugLoadConfigsResult> =>
        asValidation(() => {
          const a = args as { cwd: string; activeFile?: string };
          return getService(ctx.emit).loadConfigs(a.cwd, a.activeFile);
        }),
    },
    debugStart: {
      input: startInput,
      handler: (args: unknown, ctx: Ctx): Promise<DebugStartResult> =>
        asValidation(() =>
          getService(ctx.emit).startSession(args as DebugStartRequest)
        ),
    },
    debugStop: {
      input: tileOnlyInput,
      handler: (args: unknown, ctx: Ctx): Promise<void> =>
        asValidation(() =>
          getService(ctx.emit).stopSession((args as { tileId: string }).tileId)
        ),
    },
    debugSetBreakpoints: {
      input: setBreakpointsInput,
      handler: (args: unknown, ctx: Ctx): Promise<DapBreakpoint[]> =>
        asValidation(() => {
          const a = args as {
            tileId: string;
            filePath: string;
            breakpoints: DapSourceBreakpoint[];
          };
          return getService(ctx.emit).setBreakpoints(
            a.tileId,
            a.filePath,
            a.breakpoints,
          );
        }),
    },
    debugContinue: {
      input: threadActionInput,
      handler: (args: unknown, ctx: Ctx): Promise<void> =>
        asValidation(() => {
          const a = args as { tileId: string; threadId?: number };
          return getService(ctx.emit).continue(a.tileId, a.threadId);
        }),
    },
    debugPause: {
      input: threadActionInput,
      handler: (args: unknown, ctx: Ctx): Promise<void> =>
        asValidation(() => {
          const a = args as { tileId: string; threadId?: number };
          return getService(ctx.emit).pause(a.tileId, a.threadId);
        }),
    },
    debugNext: {
      input: threadActionInput,
      handler: (args: unknown, ctx: Ctx): Promise<void> =>
        asValidation(() => {
          const a = args as { tileId: string; threadId?: number };
          return getService(ctx.emit).next(a.tileId, a.threadId);
        }),
    },
    debugStepIn: {
      input: threadActionInput,
      handler: (args: unknown, ctx: Ctx): Promise<void> =>
        asValidation(() => {
          const a = args as { tileId: string; threadId?: number };
          return getService(ctx.emit).stepIn(a.tileId, a.threadId);
        }),
    },
    debugStepOut: {
      input: threadActionInput,
      handler: (args: unknown, ctx: Ctx): Promise<void> =>
        asValidation(() => {
          const a = args as { tileId: string; threadId?: number };
          return getService(ctx.emit).stepOut(a.tileId, a.threadId);
        }),
    },
    debugThreads: {
      input: tileOnlyInput,
      handler: (args: unknown, ctx: Ctx): Promise<DapThread[]> =>
        asValidation(() =>
          getService(ctx.emit).threads((args as { tileId: string }).tileId)
        ),
    },
    debugStackTrace: {
      input: stackTraceInput,
      handler: (args: unknown, ctx: Ctx): Promise<DapStackFrame[]> =>
        asValidation(() => {
          const a = args as { tileId: string; threadId: number };
          return getService(ctx.emit).stackTrace(a.tileId, a.threadId);
        }),
    },
    debugScopes: {
      input: scopesInput,
      handler: (args: unknown, ctx: Ctx): Promise<DapScope[]> =>
        asValidation(() => {
          const a = args as { tileId: string; frameId: number };
          return getService(ctx.emit).scopes(a.tileId, a.frameId);
        }),
    },
    debugVariables: {
      input: variablesInput,
      handler: (args: unknown, ctx: Ctx): Promise<DapVariable[]> =>
        asValidation(() => {
          const a = args as { tileId: string; variablesReference: number };
          return getService(ctx.emit).variables(a.tileId, a.variablesReference);
        }),
    },
    debugEvaluate: {
      input: evaluateInput,
      handler: (args: unknown, ctx: Ctx): Promise<DapEvaluateResult> =>
        asValidation(() => {
          const a = args as {
            tileId: string;
            expression: string;
            frameId?: number;
            context?: "watch" | "repl" | "hover";
          };
          return getService(ctx.emit).evaluate(
            a.tileId,
            a.expression,
            a.frameId,
            a.context,
          );
        }),
    },
  },
});
