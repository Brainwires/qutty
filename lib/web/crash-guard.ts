// Per-tab isolated renderer process supervision, automatic restart with exponential backoff,
// crash-loop circuit breaker, and live tab-process registry for Qutty's Task Manager.

import type { WebProcessInfo, WebProcessTerminated } from "./engine.ts";

export interface CrashGuardConfig {
  /** Sliding time window (ms) for counting repeated crashes. Default: 60_000 (60s). */
  windowMs: number;
  /** Maximum automatic restarts allowed within `windowMs` before tripping the crash-loop guard. Default: 3. */
  maxAutoRestarts: number;
  /** Initial delay (ms) before automatically spawning a replacement process. Default: 400ms. */
  baseBackoffMs: number;
  /** Cap on exponential backoff delay (ms). Default: 5_000ms. */
  maxBackoffMs: number;
  /** Uptime (ms) after a clean load before a tab's consecutive crash state is cleared. Default: 30_000ms. */
  stableResetMs: number;
}

export const DEFAULT_CRASH_GUARD_CONFIG: CrashGuardConfig = {
  windowMs: 60_000,
  maxAutoRestarts: 3,
  baseBackoffMs: 400,
  maxBackoffMs: 5_000,
  stableResetMs: 30_000,
};

export interface CrashRecord {
  at: number;
  reason: WebProcessTerminated["reason"];
  exitCode?: number;
  url: string;
  autoRestarted: boolean;
}

export type CrashGuardDecision =
  | {
    action: "auto-restart";
    attempt: number;
    maxAttempts: number;
    delayMs: number;
    recentCrashes: number;
  }
  | {
    action: "halt-crash-loop";
    recentCrashes: number;
    windowMs: number;
    history: readonly CrashRecord[];
  }
  | {
    action: "halt-manual";
    reason: WebProcessTerminated["reason"];
    history: readonly CrashRecord[];
  };

export type TabProcessHealth =
  | "running"
  | "restarting"
  | "crash-loop"
  | "unresponsive"
  | "stopped";

export interface TabCrashSnapshot {
  health: TabProcessHealth;
  recentCrashes: number;
  totalCrashes: number;
  autoRestarts: number;
  loopTripped: boolean;
  history: readonly CrashRecord[];
}

/**
 * Supervises a single web tab's isolated renderer process:
 * - Automatically restarts a crashed or OOM-killed process with exponential backoff.
 * - Trips a crash-loop circuit breaker if the tab exceeds `maxAutoRestarts` crashes inside `windowMs`.
 * - Does not surprise-restart when the user deliberately ended the process from Task Manager.
 * - Resets its consecutive restart budget once the tab remains healthy or the user reloads manually.
 */
export class TabCrashGuard {
  readonly config: CrashGuardConfig;
  #history: CrashRecord[] = [];
  #recentAutoRestarts: number[] = [];
  #totalCrashes = 0;
  #autoRestarts = 0;
  #loopTripped = false;
  #lastDecision: CrashGuardDecision | null = null;

  constructor(config: Partial<CrashGuardConfig> = {}) {
    this.config = { ...DEFAULT_CRASH_GUARD_CONFIG, ...config };
  }

  #prune(now: number): void {
    const cutoff = now - this.config.windowMs;
    this.#recentAutoRestarts = this.#recentAutoRestarts.filter((t) =>
      t >= cutoff
    );
  }

  recordTermination(
    ev: WebProcessTerminated,
    url: string,
    now = Date.now(),
    opts: { manualKill?: boolean } = {},
  ): CrashGuardDecision {
    this.#prune(now);
    this.#totalCrashes++;

    if (opts.manualKill) {
      this.#history.push({
        at: now,
        reason: ev.reason,
        ...(ev.exitCode !== undefined ? { exitCode: ev.exitCode } : {}),
        url,
        autoRestarted: false,
      });
      if (this.#history.length > 20) this.#history.shift();
      const decision: CrashGuardDecision = {
        action: "halt-manual",
        reason: ev.reason,
        history: [...this.#history],
      };
      this.#lastDecision = decision;
      return decision;
    }

    if (this.#recentAutoRestarts.length >= this.config.maxAutoRestarts) {
      this.#loopTripped = true;
      this.#history.push({
        at: now,
        reason: ev.reason,
        ...(ev.exitCode !== undefined ? { exitCode: ev.exitCode } : {}),
        url,
        autoRestarted: false,
      });
      if (this.#history.length > 20) this.#history.shift();
      const recentCrashes = this.#recentAutoRestarts.length + 1;
      const decision: CrashGuardDecision = {
        action: "halt-crash-loop",
        recentCrashes,
        windowMs: this.config.windowMs,
        history: [...this.#history],
      };
      this.#lastDecision = decision;
      return decision;
    }

    const attempt = this.#recentAutoRestarts.length + 1;
    const delayMs = Math.min(
      this.config.maxBackoffMs,
      Math.round(this.config.baseBackoffMs * Math.pow(2.5, attempt - 1)),
    );
    this.#recentAutoRestarts.push(now);
    this.#autoRestarts++;
    this.#loopTripped = false;
    this.#history.push({
      at: now,
      reason: ev.reason,
      ...(ev.exitCode !== undefined ? { exitCode: ev.exitCode } : {}),
      url,
      autoRestarted: true,
    });
    if (this.#history.length > 20) this.#history.shift();

    const decision: CrashGuardDecision = {
      action: "auto-restart",
      attempt,
      maxAttempts: this.config.maxAutoRestarts,
      delayMs,
      recentCrashes: attempt,
    };
    this.#lastDecision = decision;
    return decision;
  }

  /** Called after the tab has stayed alive and loaded cleanly for `stableResetMs`. */
  markHealthy(): void {
    this.#recentAutoRestarts = [];
    this.#loopTripped = false;
    this.#lastDecision = null;
  }

  /** Called when the user explicitly clicks Reload Anyway / Go Home after a crash loop or kill. */
  resetForManualReload(): void {
    this.#recentAutoRestarts = [];
    this.#loopTripped = false;
    this.#lastDecision = null;
  }

  snapshot(
    now = Date.now(),
    flags: { unresponsive?: boolean; restarting?: boolean; stopped?: boolean } =
      {},
  ): TabCrashSnapshot {
    this.#prune(now);
    let health: TabProcessHealth = "running";
    if (this.#loopTripped) health = "crash-loop";
    else if (flags.restarting) health = "restarting";
    else if (flags.stopped || this.#lastDecision?.action === "halt-manual") {
      health = "stopped";
    } else if (flags.unresponsive) health = "unresponsive";

    return {
      health,
      recentCrashes: this.#recentAutoRestarts.length +
        (this.#loopTripped ? 1 : 0),
      totalCrashes: this.#totalCrashes,
      autoRestarts: this.#autoRestarts,
      loopTripped: this.#loopTripped,
      history: [...this.#history],
    };
  }
}

// ---------------------------------------------------------------------------
// Global Per-Tab Web Process Registry (powers Qutty's Task Manager)
// ---------------------------------------------------------------------------

export interface WebTabProcessEntry {
  tileId: string;
  title: string;
  url: string;
  isolated: boolean;
  processInfo: WebProcessInfo | null;
  health: TabProcessHealth;
  totalCrashes: number;
  autoRestarts: number;
  loopTripped: boolean;
  restart(): void;
  terminate(): void;
  refreshInfo(): void;
}

const registry = new Map<string, WebTabProcessEntry>();
const listeners = new Set<() => void>();

function notifyRegistry(): void {
  for (const fn of listeners) fn();
}

export function registerWebTabProcess(entry: WebTabProcessEntry): void {
  registry.set(entry.tileId, entry);
  notifyRegistry();
}

export function unregisterWebTabProcess(tileId: string): void {
  if (registry.delete(tileId)) notifyRegistry();
}

export function listWebTabProcesses(): WebTabProcessEntry[] {
  return [...registry.values()];
}

export function onWebTabProcesses(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
