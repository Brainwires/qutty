/**
 * Pure, client-safe reference-counted keep-awake state tracker and OS inhibitor
 * command builder for keeping the machine awake while AI agents, swarms, or
 * workflows are actively running.
 *
 * @module
 */

export type KeepAwakeReasonKind = "agent" | "swarm" | "workflow" | "manual";

export interface KeepAwakeReason {
  id: string;
  kind: KeepAwakeReasonKind;
  label: string;
  startedAt: number;
}

export interface KeepAwakeStatus {
  enabled: boolean;
  active: boolean;
  reasons: KeepAwakeReason[];
  platform: string;
  supported: boolean;
}

export interface KeepAwakeTrackerOptions {
  enabled?: boolean;
  now?: () => number;
}

interface TrackedReasonEntry {
  reason: KeepAwakeReason;
  count: number;
}

/**
 * Reference-counted tracker for active keep-awake work items.
 *
 * When `enabled` is `true` and at least one reason is held, `isActive()` is
 * `true`. The instant all jobs release (or `enabled` flips to `false`),
 * `isActive()` transitions to `false` and change listeners are notified.
 */
export class KeepAwakeTracker {
  #enabled: boolean;
  readonly #now: () => number;
  readonly #entries = new Map<string, TrackedReasonEntry>();
  readonly #listeners = new Set<(active: boolean) => void>();

  constructor(options: KeepAwakeTrackerOptions = {}) {
    this.#enabled = options.enabled ?? true;
    this.#now = options.now ?? (() => Date.now());
  }

  /** Enable or disable automatic keep-awake. */
  setEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.#enabled === next) return;
    this.#enabled = next;
    this.#emit();
  }

  /**
   * Acquire a keep-awake lease for a work item. Re-acquiring the same `id`
   * increments its reference count so nested or overlapping leases release
   * safely. Returns a one-shot disposer that releases this lease.
   */
  acquire(
    reason: Omit<KeepAwakeReason, "startedAt"> & { startedAt?: number },
  ): () => void {
    const id = reason.id.trim();
    if (!id) return () => {};

    const existing = this.#entries.get(id);
    if (existing) {
      existing.count += 1;
      existing.reason = {
        ...existing.reason,
        kind: reason.kind,
        label: reason.label,
      };
    } else {
      const startedAt = typeof reason.startedAt === "number" &&
          Number.isFinite(reason.startedAt)
        ? reason.startedAt
        : this.#now();
      this.#entries.set(id, {
        reason: {
          id,
          kind: reason.kind,
          label: reason.label,
          startedAt,
        },
        count: 1,
      });
    }

    this.#emit();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(id);
    };
  }

  /** Release one reference for `id`, removing the reason when count reaches 0. */
  release(id: string): void {
    const key = id.trim();
    const existing = this.#entries.get(key);
    if (!existing) return;

    if (existing.count > 1) {
      existing.count -= 1;
    } else {
      this.#entries.delete(key);
    }
    this.#emit();
  }

  /** Release all active keep-awake reasons immediately. */
  clear(): void {
    if (this.#entries.size === 0) return;
    this.#entries.clear();
    this.#emit();
  }

  /** True when keep-awake is enabled and at least one reason is active. */
  isActive(): boolean {
    return this.#enabled && this.#entries.size > 0;
  }

  /** Build a snapshot of the current keep-awake status for UI or IPC. */
  status(platform = "unknown", supported = true): KeepAwakeStatus {
    const reasons: KeepAwakeReason[] = [];
    for (const entry of this.#entries.values()) {
      reasons.push({ ...entry.reason });
    }
    return {
      enabled: this.#enabled,
      active: supported && this.isActive(),
      reasons,
      platform,
      supported,
    };
  }

  /** Subscribe to state changes; returns an unsubscribe callback. */
  onChange(cb: (active: boolean) => void): () => void {
    this.#listeners.add(cb);
    return () => {
      this.#listeners.delete(cb);
    };
  }

  #emit(): void {
    const active = this.isActive();
    for (const listener of [...this.#listeners]) {
      listener(active);
    }
  }
}

/**
 * Build the OS-native idle sleep inhibitor command for the given platform and
 * host process ID, or `null` when the platform is unsupported.
 */
export function keepAwakeCommandForPlatform(
  os: string,
  pid: number,
): string[] | null {
  const normalizedOs = os.trim().toLowerCase();
  const safePid = Number.isFinite(pid) && pid > 0 ? Math.trunc(pid) : 0;

  if (normalizedOs === "darwin") {
    return ["caffeinate", "-i", "-w", String(safePid)];
  }

  if (normalizedOs === "linux") {
    return [
      "systemd-inhibit",
      "--what=idle",
      "--who=Qutty",
      "--why=AI agents working",
      "sleep",
      "infinity",
    ];
  }

  if (normalizedOs === "windows" || normalizedOs === "win32") {
    const loopCondition = safePid > 0
      ? `Get-Process -Id ${safePid} -ErrorAction SilentlyContinue`
      : "$true";
    const psScript = [
      `Add-Type -Namespace Qutty -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'`,
      `$ES_CONTINUOUS = [uint32]2147483648`,
      `$ES_SYSTEM_REQUIRED = [uint32]1`,
      `$flags = $ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED`,
      `while (${loopCondition}) { [void][Qutty.Power]::SetThreadExecutionState($flags); Start-Sleep -Seconds 30 }`,
    ].join("; ");
    return [
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-Command",
      psScript,
    ];
  }

  return null;
}
