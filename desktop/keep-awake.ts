/**
 * Desktop runtime controller for automatic keep-awake while agents work.
 *
 * Wraps {@linkcode KeepAwakeTracker} and owns the OS sleep-inhibitor child
 * process (`caffeinate` on macOS, `systemd-inhibit` on Linux, PowerShell
 * `SetThreadExecutionState` on Windows). Start/stop transitions are idempotent,
 * never spawn duplicate inhibitors, survive missing OS binaries gracefully, and
 * clean up on release or `dispose()`.
 *
 * @module
 */

import {
  keepAwakeCommandForPlatform,
  type KeepAwakeReason,
  type KeepAwakeStatus,
  KeepAwakeTracker,
} from "../lib/power/keep-awake.ts";

export interface KeepAwakeProcess {
  kill(signal?: Deno.Signal): void;
  readonly status?: Promise<unknown>;
}

export type KeepAwakeSpawner = (cmd: readonly string[]) => KeepAwakeProcess;

export interface KeepAwakeControllerOptions {
  enabled?: boolean;
  os?: string;
  pid?: number;
  now?: () => number;
  spawn?: KeepAwakeSpawner;
  onError?: (err: unknown) => void;
}

function defaultSpawn(cmd: readonly string[]): KeepAwakeProcess {
  const [program, ...args] = cmd;
  return new Deno.Command(program, {
    args,
    stdin: "null",
    stdout: "null",
    stderr: "null",
  }).spawn();
}

export class KeepAwakeController {
  readonly #tracker: KeepAwakeTracker;
  readonly #os: string;
  readonly #pid: number;
  readonly #spawn: KeepAwakeSpawner;
  readonly #onError?: (err: unknown) => void;
  readonly #supported: boolean;
  readonly #listeners = new Set<(status: KeepAwakeStatus) => void>();
  readonly #unsubscribeTracker: () => void;

  #proc: KeepAwakeProcess | null = null;
  #disposed = false;

  constructor(options: KeepAwakeControllerOptions = {}) {
    this.#os = options.os ?? Deno.build.os;
    this.#pid = options.pid ?? Deno.pid;
    this.#spawn = options.spawn ?? defaultSpawn;
    this.#onError = options.onError;
    this.#supported = keepAwakeCommandForPlatform(this.#os, this.#pid) !== null;
    this.#tracker = new KeepAwakeTracker({
      enabled: options.enabled,
      now: options.now,
    });
    this.#unsubscribeTracker = this.#tracker.onChange(() => {
      this.#sync();
      this.#emitStatus();
    });
  }

  /** Enable or disable keep-awake inhibition. */
  setEnabled(enabled: boolean): void {
    if (this.#disposed) return;
    this.#tracker.setEnabled(enabled);
  }

  /** Acquire a keep-awake lease for active work; returns a one-shot disposer. */
  acquire(
    reason: Omit<KeepAwakeReason, "startedAt"> & { startedAt?: number },
  ): () => void {
    if (this.#disposed) return () => {};
    return this.#tracker.acquire(reason);
  }

  /** Release a keep-awake lease by ID. */
  release(id: string): void {
    if (this.#disposed) return;
    this.#tracker.release(id);
  }

  /** Release all active leases and stop any running inhibitor. */
  clear(): void {
    if (this.#disposed) return;
    this.#tracker.clear();
  }

  /** True when the tracker wants keep-awake and an inhibitor process is live. */
  isActive(): boolean {
    return !this.#disposed && this.#tracker.isActive() && this.#proc !== null;
  }

  /** Current keep-awake status snapshot. */
  status(): KeepAwakeStatus {
    const base = this.#tracker.status(this.#os, this.#supported);
    return {
      ...base,
      active: this.isActive(),
    };
  }

  /** Subscribe to status snapshots; returns an unsubscribe callback. */
  onChange(cb: (status: KeepAwakeStatus) => void): () => void {
    this.#listeners.add(cb);
    return () => {
      this.#listeners.delete(cb);
    };
  }

  /** Kill any active inhibitor and permanently detach this controller. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribeTracker();
    this.#tracker.clear();
    this.#stopProcess();
    this.#listeners.clear();
  }

  #sync(): void {
    if (this.#disposed) {
      this.#stopProcess();
      return;
    }
    if (this.#tracker.isActive() && this.#supported) {
      this.#startProcess();
    } else {
      this.#stopProcess();
    }
  }

  #startProcess(): void {
    if (this.#proc !== null) return;
    const cmd = keepAwakeCommandForPlatform(this.#os, this.#pid);
    if (!cmd || cmd.length === 0) return;

    try {
      const proc = this.#spawn(cmd);
      this.#proc = proc;
      proc.status?.then(
        () => {
          if (this.#proc === proc) {
            this.#proc = null;
            if (!this.#disposed) this.#emitStatus();
          }
        },
        () => {
          if (this.#proc === proc) {
            this.#proc = null;
            if (!this.#disposed) this.#emitStatus();
          }
        },
      );
    } catch (err) {
      this.#proc = null;
      this.#onError?.(err);
    }
  }

  #stopProcess(): void {
    const proc = this.#proc;
    if (!proc) return;
    this.#proc = null;
    try {
      proc.kill("SIGTERM");
    } catch {
      try {
        proc.kill();
      } catch {
        // Process already exited or cannot be signaled.
      }
    }
  }

  #emitStatus(): void {
    const snap = this.status();
    for (const listener of [...this.#listeners]) {
      listener(snap);
    }
  }
}
