/**
 * Agent scripting primitives for the hub:
 * - {@linkcode HubEventStream}: bounded ring buffer + live subscription stream of hub events
 *   (`tile-open`, `tile-close`, `status`, `output`, `message`) for cursor-based MCP polling
 *   (`wait_for_events`) and NDJSON socket streaming (`qutty-hook events`).
 * - {@linkcode matchOutputPattern} & {@linkcode waitForScreenOutput}: wait for a plain-text or
 *   regex pattern to appear on a tile's screen mirror (`wait_for_output`).
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { TileInfo, TileStatus } from "./protocol.ts";

/** Every event type emitted by {@linkcode HubEventStream}. */
export const HUB_EVENT_TYPES = [
  "tile-open",
  "tile-close",
  "status",
  "output",
  "message",
] as const;

export type HubEventType = (typeof HUB_EVENT_TYPES)[number];

/** Event payloads before a sequence number is assigned. */
export type HubEventPayload =
  | { type: "tile-open"; tileId: string; name: string; tile: TileInfo }
  | { type: "tile-close"; tileId: string; name?: string }
  | {
    type: "status";
    tileId: string;
    name: string;
    status: TileStatus;
    previous?: TileStatus;
    note?: string;
  }
  | { type: "output"; tileId: string; chunk: string }
  | {
    type: "message";
    id: string;
    from: string;
    fromName: string;
    to: string;
  };

/** One sequenced hub event. */
export type HubEvent = HubEventPayload & {
  seq: number;
  at: number;
};

/** Filter for event queries and subscriptions. */
export interface HubEventFilter {
  types?: readonly HubEventType[];
  tileId?: string;
}

/** Max events retained in the ring buffer. */
const MAX_RING_EVENTS = 256;
/** Max characters of raw output kept in a single `output` event. */
const MAX_OUTPUT_CHUNK = 2048;
/** Max regex pattern length accepted by `wait_for_output`. */
const MAX_PATTERN_LEN = 500;
/** Max events returned in a single `wait_for_events` call. */
export const MAX_EVENTS_LIMIT = 100;

/** Validate an optional list of event types (returns `undefined` if empty/absent, or throws). */
export function parseEventTypes(raw: unknown): HubEventType[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(
      `"types" must be an array of ${HUB_EVENT_TYPES.join(", ")}`,
    );
  }
  const out: HubEventType[] = [];
  for (const item of raw) {
    if (
      typeof item !== "string" ||
      !(HUB_EVENT_TYPES as readonly string[]).includes(item)
    ) {
      throw new Error(
        `unknown event type "${String(item)}" (expected one of ${
          HUB_EVENT_TYPES.join(", ")
        })`,
      );
    }
    if (!out.includes(item as HubEventType)) out.push(item as HubEventType);
  }
  return out.length > 0 ? out : undefined;
}

/** Whether `event` satisfies `filter`. */
function matchesEventFilter(
  event: HubEvent,
  filter?: HubEventFilter,
): boolean {
  if (!filter) return true;
  if (filter.types && filter.types.length > 0) {
    if (!filter.types.includes(event.type)) return false;
  }
  if (filter.tileId) {
    if (event.type === "message") {
      return event.from === filter.tileId || event.to === filter.tileId;
    }
    return event.tileId === filter.tileId;
  }
  return true;
}

/** Clip an output chunk for an `output` event. */
export function clipOutputChunk(chunk: string): string {
  return chunk.length <= MAX_OUTPUT_CHUNK
    ? chunk
    : chunk.slice(chunk.length - MAX_OUTPUT_CHUNK);
}

/** Format one event as a single NDJSON line (without trailing newline). */
export function formatEventLine(event: HubEvent): string {
  return JSON.stringify(event);
}

interface EventSubscriber {
  filter?: HubEventFilter;
  fn: (event: HubEvent) => void;
}

/** Bounded ring buffer + live subscription stream for hub events. */
export class HubEventStream {
  #seq = 0;
  #ring: HubEvent[] = [];
  #subs = new Set<EventSubscriber>();

  /** Latest sequence number issued (0 before any event). */
  get seq(): number {
    return this.#seq;
  }

  /** Record and broadcast an event. */
  emit(payload: HubEventPayload, at = Date.now()): HubEvent {
    const event = { ...payload, seq: ++this.#seq, at } as HubEvent;
    this.#ring.push(event);
    if (this.#ring.length > MAX_RING_EVENTS) this.#ring.shift();
    for (const sub of [...this.#subs]) {
      if (matchesEventFilter(event, sub.filter)) {
        try {
          sub.fn(event);
        } catch { /* a subscriber error never breaks the hub */ }
      }
    }
    return event;
  }

  /** Buffered events with `seq > afterSeq` matching `filter`, capped at `limit`. */
  since(
    afterSeq = 0,
    filter?: HubEventFilter,
    limit = MAX_EVENTS_LIMIT,
  ): HubEvent[] {
    const cap = Math.max(1, Math.min(MAX_EVENTS_LIMIT, Math.floor(limit)));
    const out: HubEvent[] = [];
    for (const ev of this.#ring) {
      if (ev.seq <= afterSeq) continue;
      if (!matchesEventFilter(ev, filter)) continue;
      out.push(ev);
      if (out.length >= cap) break;
    }
    return out;
  }

  /** Subscribe to future matching events; returns an unsubscribe callback. */
  subscribe(
    fn: (event: HubEvent) => void,
    filter?: HubEventFilter,
  ): () => void {
    const sub: EventSubscriber = { filter, fn };
    this.#subs.add(sub);
    return () => {
      this.#subs.delete(sub);
    };
  }

  /**
   * Return matching events after `afterSeq`. If none are buffered yet and `timeoutMs > 0`, waits
   * until the first matching event arrives, `timeoutMs` elapses, or `signal` aborts.
   */
  waitForEvents(opts: {
    afterSeq?: number;
    filter?: HubEventFilter;
    timeoutMs?: number;
    limit?: number;
    signal?: AbortSignal;
  } = {}): Promise<{ events: HubEvent[]; nextSeq: number }> {
    const afterSeq = Math.max(0, Math.floor(opts.afterSeq ?? 0));
    const limit = opts.limit ?? MAX_EVENTS_LIMIT;
    const immediate = this.since(afterSeq, opts.filter, limit);
    if (immediate.length > 0) {
      return Promise.resolve({
        events: immediate,
        nextSeq: immediate[immediate.length - 1].seq,
      });
    }
    const timeoutMs = Math.max(0, Math.floor(opts.timeoutMs ?? 0));
    if (timeoutMs === 0 || opts.signal?.aborted) {
      return Promise.resolve({
        events: [],
        nextSeq: Math.max(afterSeq, this.#seq),
      });
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (events: HubEvent[]) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unsub();
        opts.signal?.removeEventListener("abort", onAbort);
        const nextSeq = events.length > 0
          ? events[events.length - 1].seq
          : Math.max(afterSeq, this.#seq);
        resolve({ events, nextSeq });
      };
      const onAbort = () => finish([]);
      const unsub = this.subscribe((ev) => {
        if (ev.seq > afterSeq) finish([ev]);
      }, opts.filter);
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => finish([]), timeoutMs);
    });
  }
}

/** Result of matching a pattern against a tile's screen lines. */
interface OutputMatch {
  line: string;
  /** 1-based row number on screen. */
  lineNumber: number;
}

/** Compile a plain-text or regex matcher (throws on invalid/overlong regex). */
function compileOutputMatcher(
  pattern: string,
  opts: { regex?: boolean; caseSensitive?: boolean } = {},
): (line: string) => boolean {
  if (!pattern) throw new Error('"pattern" must not be empty');
  if (pattern.length > MAX_PATTERN_LEN) {
    throw new Error(`"pattern" is too long (${MAX_PATTERN_LEN} chars max)`);
  }
  const cs = opts.caseSensitive ?? false;
  if (opts.regex) {
    let re: RegExp;
    try {
      re = new RegExp(pattern, cs ? "" : "i");
    } catch (e) {
      throw new Error(
        `invalid regex "${pattern}": ${e instanceof Error ? e.message : e}`,
      );
    }
    return (line) => re.test(line);
  }
  const needle = cs ? pattern : pattern.toLowerCase();
  return (line) => (cs ? line : line.toLowerCase()).includes(needle);
}

/** Find the first line matching `matcher` (`undefined` if none). */
function matchOutputPattern(
  lines: readonly string[],
  matcher: (line: string) => boolean,
): OutputMatch | undefined {
  for (let i = 0; i < lines.length; i++) {
    if (matcher(lines[i])) return { line: lines[i], lineNumber: i + 1 };
  }
  return undefined;
}

/** Result of {@linkcode waitForScreenOutput}. */
export interface WaitForOutputResult {
  matched: boolean;
  timedOut?: true;
  line?: string;
  lineNumber?: number;
  screen: string;
}

/**
 * Wait until `pattern` appears on a tile's screen mirror, or `timeoutMs` elapses / `signal` aborts.
 * Re-checks immediately whenever `events` emits an `output` event for `tileId` (plus a gentle
 * fallback interval so non-PTY mirrors like Coding tiles also wake cleanly).
 */
export async function waitForScreenOutput(opts: {
  tileId: string;
  readScreen: () => Promise<string[]>;
  events: HubEventStream;
  pattern: string;
  regex?: boolean;
  caseSensitive?: boolean;
  timeoutMs: number;
  pollMs?: number;
  signal?: AbortSignal;
}): Promise<WaitForOutputResult> {
  const matcher = compileOutputMatcher(opts.pattern, {
    regex: opts.regex,
    caseSensitive: opts.caseSensitive,
  });
  let lines = await opts.readScreen();
  const initial = matchOutputPattern(lines, matcher);
  if (initial) {
    return {
      matched: true,
      line: initial.line,
      lineNumber: initial.lineNumber,
      screen: lines.join("\n"),
    };
  }
  const timeoutMs = Math.max(0, Math.floor(opts.timeoutMs));
  if (timeoutMs === 0 || opts.signal?.aborted) {
    return { matched: false, timedOut: true, screen: lines.join("\n") };
  }

  return await new Promise<WaitForOutputResult>((resolve) => {
    let done = false;
    let checking = false;
    let queued = false;
    const pollMs = Math.max(25, opts.pollMs ?? 150);

    const finish = (res: WaitForOutputResult) => {
      if (done) return;
      done = true;
      clearTimeout(deadlineTimer);
      clearInterval(pollTimer);
      unsub();
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(res);
    };

    const check = async () => {
      if (done) return;
      if (checking) {
        queued = true;
        return;
      }
      checking = true;
      try {
        lines = await opts.readScreen();
        if (done) return;
        const hit = matchOutputPattern(lines, matcher);
        if (hit) {
          finish({
            matched: true,
            line: hit.line,
            lineNumber: hit.lineNumber,
            screen: lines.join("\n"),
          });
        }
      } catch {
        // Tile may have closed; let timeout or next check surface cleanly.
      } finally {
        checking = false;
        if (queued && !done) {
          queued = false;
          void check();
        }
      }
    };

    const onAbort = () =>
      finish({ matched: false, timedOut: true, screen: lines.join("\n") });
    const unsub = opts.events.subscribe(
      () => void check(),
      { types: ["output", "status"], tileId: opts.tileId },
    );
    const pollTimer = setInterval(() => void check(), pollMs);
    const deadlineTimer = setTimeout(
      () =>
        finish({ matched: false, timedOut: true, screen: lines.join("\n") }),
      timeoutMs,
    );
    opts.signal?.addEventListener("abort", onAbort, { once: true });
  });
}
