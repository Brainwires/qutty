// Adaptive frame-coalesced PTY write batcher for xterm.js renderer performance.
//
// Interactive keystrokes / short responses (`<= interactiveThreshold` chars when idle) pass
// straight through with ZERO added latency. High-throughput bursts (e.g. `cargo build`, `cat`,
// test runner logs) coalesce into bounded 1-frame (16 ms) / 64 KB chunks so xterm.js parses and
// uploads WebGL glyph quads once per frame instead of thrashing on every 1–4 KB PTY read.

export interface WriteBatcherOptions {
  /** Maximum chars per single flush before triggering an immediate drain (default: 65536). */
  maxBatchChars?: number;
  /** Coalescing window in ms for burst traffic (default: 16, ~60 Hz). */
  flushDelayMs?: number;
  /** Small chunks at or below this size pass straight through when idle (default: 512). */
  interactiveThreshold?: number;
}

const DEFAULT_MAX_BATCH = 64 * 1024;
const DEFAULT_FLUSH_MS = 16;
const DEFAULT_INTERACTIVE = 512;

export class AdaptiveWriteBatcher {
  #emit: (chunk: string) => void;
  #maxBatch: number;
  #flushMs: number;
  #interactive: number;
  #parts: string[] = [];
  #buffered = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #windowStart = 0;
  #windowBytes = 0;
  #disposed = false;

  constructor(emit: (chunk: string) => void, opts: WriteBatcherOptions = {}) {
    this.#emit = emit;
    this.#maxBatch = opts.maxBatchChars ?? DEFAULT_MAX_BATCH;
    this.#flushMs = opts.flushDelayMs ?? DEFAULT_FLUSH_MS;
    this.#interactive = opts.interactiveThreshold ?? DEFAULT_INTERACTIVE;
  }

  /** Number of characters currently queued waiting for flush. */
  get bufferedChars(): number {
    return this.#buffered;
  }

  write(data: string): void {
    if (this.#disposed || !data) return;
    const now = Date.now();
    if (now - this.#windowStart >= this.#flushMs) {
      this.#windowStart = now;
      this.#windowBytes = 0;
    }
    // Interactive fast path: rapid small chunks (keystrokes, short command echoes) staying within
    // the per-frame interactive budget pass straight through with 0 ms added latency. Only
    // sustained throughput bursts exceeding `interactiveThreshold` per frame coalesce.
    if (
      this.#buffered === 0 &&
      this.#timer === undefined &&
      this.#windowBytes + data.length <= this.#interactive
    ) {
      this.#windowBytes += data.length;
      this.#emit(data);
      return;
    }

    this.#windowBytes += data.length;
    this.#parts.push(data);
    this.#buffered += data.length;

    if (this.#buffered >= this.#maxBatch) {
      this.flush();
      return;
    }

    if (this.#timer === undefined) {
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        this.flush();
      }, this.#flushMs);
    }
  }

  flush(): void {
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    if (this.#disposed || this.#buffered === 0) return;
    const merged = this.#parts.length === 1
      ? this.#parts[0]
      : this.#parts.join("");
    this.#parts = [];
    this.#buffered = 0;
    this.#emit(merged);
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    this.#parts = [];
    this.#buffered = 0;
  }
}
