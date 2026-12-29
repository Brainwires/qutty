/**
 * Text to speech: the engine adapter, the speech queue (answers and alerts said one at a time, in
 * order) and barge-in (`interrupt()`: whatever is being said stops and the queue is dropped, the
 * moment the user starts talking). Also which companion updates are read aloud, and how a reply is
 * made sayable (markdown and links dropped, long answers cut at a sentence).
 *
 * Client-safe and pure: the engines are injected (lib/voice/engines.ts has the real ones).
 *
 * @module
 */

import type { CompanionUpdate } from "../companion/protocol.ts";
import type { TtsEngineId, VoiceSettings } from "./settings.ts";

/** How to speak. */
export interface SpeakOptions {
  /** Per-item TTS engine override (e.g. a companion with its own voice provider). */
  engine?: TtsEngineId;
  /** A voice name or id; the engine's default when absent. */
  voice?: string;
  /** A Kokoro voice id for this item (a preview's), over the one in Settings. */
  kokoroVoice?: string;
  /** An OpenAI TTS voice id (`nova`, `alloy`, etc.) for this item. */
  openaiVoice?: string;
  /** An OpenAI TTS model (`gpt-4o-mini-tts`, `tts-1`, `tts-1-hd`) for this item. */
  openaiModel?: string;
  /** Expressive speaking instructions for OpenAI `gpt-4o-mini-tts`. */
  instructions?: string;
  /** 1 is normal. */
  rate?: number;
  /** Optional pitch multiplier (0.5–2, 1 is normal). */
  pitch?: number;
  /** 0–1. */
  volume?: number;
}

/** A speech engine: the OS's (`speak()` from denext/mobile) or a cloud one played locally. */
export interface TtsEngine {
  readonly id: string;
  /** Say `text`; settles when it has been said, or stopped. */
  speak(text: string, options: SpeakOptions): Promise<void>;
  /** Stop speaking now. */
  stop(): Promise<void>;
}

/** What is queued: an answer, or a (short) event alert. */
export type SpeechKind = "answer" | "alert";

interface QueuedSpeech {
  text: string;
  kind: SpeechKind;
  /** Over the queue's options for this item (Settings' voice preview). */
  options?: SpeakOptions;
}

export interface SpeechQueueOptions {
  /** The engine to use now (Settings may change it between items). */
  engine(): TtsEngine;
  /** Resolve an engine for a per-item `SpeakOptions.engine` override (falls back to `engine()`). */
  engineFor?(override?: TtsEngineId): TtsEngine;
  /** The voice, rate and volume now. */
  options(): SpeakOptions;
  /** Whether something is being said changed. */
  onSpeaking?(speaking: boolean, text?: string): void;
  /** An engine error (logged; the queue moves on). */
  onError?(error: unknown): void;
  /** At most this many items wait (the oldest alerts go first). */
  maxQueued?: number;
}

/** The speech queue. */
export class SpeechQueue {
  #opts: SpeechQueueOptions;
  #queue: QueuedSpeech[] = [];
  #current: QueuedSpeech | undefined;
  #engine: TtsEngine | undefined;
  /** Bumped by `interrupt`: a speak call of an older generation is not followed by the next. */
  #generation = 0;
  #said = new Set<string>();

  constructor(opts: SpeechQueueOptions) {
    this.#opts = opts;
  }

  /** Whether something is being said. */
  get speaking(): boolean {
    return this.#current !== undefined;
  }

  /** How many items wait. */
  get pending(): number {
    return this.#queue.length;
  }

  /**
   * Queue `text`. `key` says each thing once (a turn's answer, even if its update is replayed);
   * `options` override the queue's for this item (a voice preview's voice).
   */
  say(
    text: string,
    kind: SpeechKind = "answer",
    key?: string,
    options?: SpeakOptions,
  ): void {
    const clean = text.trim();
    if (!clean) return;
    if (key !== undefined) {
      if (this.#said.has(key)) return;
      this.#said.add(key);
      if (this.#said.size > 500) {
        this.#said.delete(this.#said.values().next().value!);
      }
    }
    this.#queue.push(
      options ? { text: clean, kind, options } : { text: clean, kind },
    );
    const max = this.#opts.maxQueued ?? 8;
    while (this.#queue.length > max) {
      const alert = this.#queue.findIndex((q) => q.kind === "alert");
      this.#queue.splice(alert >= 0 ? alert : 0, 1);
    }
    this.#pump();
  }

  /** Barge-in: stop what is being said and drop the queue. */
  async interrupt(): Promise<void> {
    this.#generation++;
    this.#queue = [];
    const engine = this.#engine;
    const was = this.#current !== undefined;
    this.#current = undefined;
    this.#engine = undefined;
    if (was) this.#opts.onSpeaking?.(false);
    if (engine) {
      try {
        await engine.stop();
      } catch (e) {
        this.#opts.onError?.(e);
      }
    }
  }

  #pump(): void {
    if (this.#current) return;
    const next = this.#queue.shift();
    if (!next) return;
    const generation = this.#generation;
    let engine: TtsEngine;
    let merged: SpeakOptions;
    try {
      merged = {
        ...this.#opts.options(),
        ...next.options,
      };
      engine = this.#opts.engineFor
        ? this.#opts.engineFor(merged.engine)
        : this.#opts.engine();
    } catch (e) {
      this.#opts.onError?.(e);
      return this.#pump();
    }
    this.#current = next;
    this.#engine = engine;
    this.#opts.onSpeaking?.(true, next.text);
    let done: Promise<void>;
    try {
      done = engine.speak(next.text, merged);
    } catch (e) {
      done = Promise.reject(e);
    }
    done.catch((e) => this.#opts.onError?.(e)).finally(() => {
      if (generation !== this.#generation) return; // interrupted: already reset
      this.#current = undefined;
      this.#engine = undefined;
      if (this.#queue.length === 0) this.#opts.onSpeaking?.(false);
      this.#pump();
    });
  }
}

/** The longest answer read aloud (cut at a sentence end before it). */
const MAX_SPOKEN = 600;
/** Inline code longer than this (characters) is not read out. */
const MAX_INLINE_CODE = 40;

/**
 * `text` as it should be said, whole: code blocks become "code omitted" (and long inline code
 * too), markdown marks, quote marks and list bullets are dropped, links become their text or
 * "a link", whitespace is collapsed. An unclosed code block (a reply still streaming) counts as
 * one.
 */
export function cleanSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, " code omitted. ")
    .replace(
      /`([^`]*)`/g,
      (_, code: string) =>
        code.length > MAX_INLINE_CODE ? "code omitted" : code,
    )
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/([.!?])\.(?=\s|$)/g, "$1")
    .trim();
}

/** `text` cut to about `max` characters at a sentence end. */
export function cutAtSentence(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(
    cut.lastIndexOf(". "),
    cut.lastIndexOf("! "),
    cut.lastIndexOf("? "),
  );
  return end > max / 3 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

/**
 * `text` as it should be said: {@linkcode cleanSpeech}, cut to about {@linkcode MAX_SPOKEN}
 * characters at a sentence end.
 */
export function speakableText(text: string): string {
  return cutAtSentence(cleanSpeech(text), MAX_SPOKEN);
}

/**
 * What to read aloud for a companion update, or `null`: a finished answer to the user (typed or
 * spoken) while Speak answers is on and voice mode is off. Errors, agents' mail turns and partial
 * text are not read.
 */
export function answerToSpeak(
  update: CompanionUpdate,
  settings: Pick<VoiceSettings, "speakAnswers"> & { voiceMode?: boolean },
): { key: string; text: string } | null {
  // Voice mode reads the bubble itself (lib/voice/bubble-speech.ts), answers included.
  if (settings.voiceMode) return null;
  if (!settings.speakAnswers || update.kind !== "turn") return null;
  if (!update.done || update.isError || update.quiet) return null;
  if (update.source !== "user") return null;
  const text = speakableText(update.text);
  return text ? { key: `turn:${update.turn}`, text } : null;
}
