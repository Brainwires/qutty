/**
 * Local privacy-preserving Crash Reporter & Diagnostics ring buffer.
 *
 * Captures uncaught runtime errors and unhandled promise rejections locally (never auto-uploaded),
 * scrubbing any credential patterns with {@linkcode redactSecrets}, and formats a diagnostic JSON
 * bundle users can copy or save from Settings → General → Diagnostics.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { redactSecrets } from "./hub/shell-agent.ts";

export interface CrashEntry {
  readonly id: string;
  readonly at: number;
  readonly kind: "error" | "rejection" | "note";
  readonly message: string;
  readonly stack?: string;
}

const MAX_CRASH_ENTRIES = 40;
const MAX_MSG_LEN = 500;
const MAX_STACK_LEN = 2000;

/** Bounded ring buffer of scrubbed runtime errors/rejections. */
export class CrashReportRing {
  #entries: CrashEntry[] = [];
  #seq = 0;
  #listeners = new Set<() => void>();

  list(): readonly CrashEntry[] {
    return this.#entries;
  }

  capture(
    kind: CrashEntry["kind"],
    err: unknown,
    at = Date.now(),
  ): CrashEntry {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const rawStack = err instanceof Error ? err.stack : undefined;
    const entry: CrashEntry = {
      id: `cr-${++this.#seq}`,
      at,
      kind,
      message: redactSecrets(rawMsg).slice(0, MAX_MSG_LEN),
      ...(rawStack
        ? { stack: redactSecrets(rawStack).slice(0, MAX_STACK_LEN) }
        : {}),
    };
    this.#entries.push(entry);
    if (this.#entries.length > MAX_CRASH_ENTRIES) this.#entries.shift();
    for (const fn of [...this.#listeners]) {
      try {
        fn();
      } catch { /* ignore */ }
    }
    return entry;
  }

  clear(): void {
    this.#entries = [];
    for (const fn of [...this.#listeners]) {
      try {
        fn();
      } catch { /* ignore */ }
    }
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  }

  buildReport(meta: {
    platform: string;
    tileCount: number;
    theme: string;
  }): string {
    return JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        platform: meta.platform,
        tileCount: meta.tileCount,
        theme: meta.theme,
        entries: this.#entries,
      },
      null,
      2,
    );
  }
}

/** Shared per-window crash/diagnostics ring. */
export const crashReporter = new CrashReportRing();
