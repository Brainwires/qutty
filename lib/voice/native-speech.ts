/**
 * Native OS Speech Recognition dictation (Denext 4.31 `SFSpeechRecognizer` / WinRT / Linux speech
 * recognition API) with seamless fallback to Web Speech API and a deterministic demo backend for
 * tests and browser demo mode.
 *
 * Client-safe and pure (storage and host globals are injectable for testing).
 *
 * @module
 */

import { desktopOs } from "denext/desktop/client";
import {
  onSpeechRecognitionEvent,
  speechRecognitionCapabilities,
  speechRecognitionLocales,
  startSpeechRecognition,
  stopSpeechRecognition,
} from "denext/desktop/window";
import type { SttEngine } from "./controller.ts";

/** Local storage key for the user's preferred dictation locale (BCP-47 tag). */
export const VOICE_LOCALE_STORAGE_KEY = "qutty.voice.locale";

/** Local storage key for the privacy-first on-device recognition toggle. */
export const VOICE_ON_DEVICE_STORAGE_KEY = "qutty.voice.onDeviceOnly";

/** Fallback BCP-47 locale when none is configured or detected. */
export const DEFAULT_SPEECH_LOCALE = "en-US";

/** Speech recognition event kinds emitted by native OS, Web Speech, and demo backends. */
export type SpeechRecognitionEventKind =
  | "partial"
  | "final"
  | "error"
  | "ended";

/** Normalized speech recognition error codes across OS and Web Speech engines. */
export type SpeechErrorCode =
  | "not-allowed"
  | "service-not-allowed"
  | "audio-capture"
  | "no-speech"
  | "network"
  | "on-device-unavailable"
  | "aborted"
  | "unknown";

/** Event emitted while a speech recognition session is active (Denext 4.31 contract). */
export interface SpeechRecognitionEvent {
  kind: SpeechRecognitionEventKind;
  text: string;
  confidence: number;
  locale: string;
  isFinal: boolean;
  error?: string;
  errorCode?: SpeechErrorCode;
}

/** A speech recognition locale reported by the active backend. */
export interface SpeechLocaleOption {
  code: string;
  label: string;
  onDeviceSupported: boolean;
}

/** Options passed when starting a speech recognition session. */
export interface SpeechStartOptions {
  locale?: string;
  onDeviceOnly?: boolean;
  punctuation?: boolean;
}

/** Low-level speech recognition backend (Denext 4.31 native OS, Web Speech, or demo). */
export interface NativeSpeechBackend {
  start(opts?: SpeechStartOptions): Promise<void>;
  stop(): Promise<void>;
  onEvent(cb: (event: SpeechRecognitionEvent) => void): () => void;
  listLocales(): Promise<SpeechLocaleOption[]>;
  isSupported(): boolean;
  /** Optional async capability verification against the OS/runtime bridge. */
  checkSupported?(): Promise<boolean>;
}

/** Active dictation engine kind selected by {@linkcode createSpeechEngine}. */
export type SpeechEngineKind = "native-os" | "web-speech" | "demo";

/** Workspace surface that can receive dictated text. */
export type SpeechSurface = "terminal" | "agent" | "editor" | "companion";

/** Minimal key-value storage interface (matches `localStorage`). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Live transcript state maintained across partial and final recognition events. */
export interface SpeechTranscriptState {
  finalized: string;
  partial: string;
  combined: string;
  locale: string;
  confidence: number;
  error: string;
  errorCode?: SpeechErrorCode;
}

/** Default locale list offered when a backend does not enumerate OS locales. */
export const DEFAULT_SPEECH_LOCALES: readonly SpeechLocaleOption[] = [
  { code: "en-US", label: "English (US)", onDeviceSupported: true },
  { code: "en-GB", label: "English (UK)", onDeviceSupported: true },
  { code: "es-ES", label: "Español (España)", onDeviceSupported: true },
  { code: "fr-FR", label: "Français (France)", onDeviceSupported: true },
  { code: "de-DE", label: "Deutsch (Deutschland)", onDeviceSupported: true },
  { code: "ja-JP", label: "日本語 (日本)", onDeviceSupported: true },
  { code: "zh-CN", label: "中文 (简体)", onDeviceSupported: false },
  { code: "pt-BR", label: "Português (Brasil)", onDeviceSupported: false },
  { code: "ko-KR", label: "한국어 (대한민국)", onDeviceSupported: false },
  { code: "it-IT", label: "Italiano (Italia)", onDeviceSupported: true },
];

/** Human-readable badge label for each speech engine kind. */
export function speechEngineLabel(kind: SpeechEngineKind): string {
  switch (kind) {
    case "native-os":
      return "Native OS";
    case "web-speech":
      return "Web Speech";
    case "demo":
      return "Demo";
  }
}

/** Initial empty live transcript state. */
export function emptyTranscriptState(
  locale: string = DEFAULT_SPEECH_LOCALE,
): SpeechTranscriptState {
  return {
    finalized: "",
    partial: "",
    combined: "",
    locale,
    confidence: 0,
    error: "",
  };
}

/** Whether `code` is a valid BCP-47-like locale tag (e.g. `en-US`, `fr_FR`, `zh-Hans-CN`). */
export function isValidLocaleCode(code: string): boolean {
  return /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/.test(code.trim());
}

/** Normalize a locale tag's casing (e.g. `en-us` -> `en-US`). */
function normalizeLocaleTag(code: string): string {
  const parts = code.trim().replace(/_/g, "-").split("-").filter(Boolean);
  if (parts.length === 0) return DEFAULT_SPEECH_LOCALE;
  return parts
    .map((part, idx) => {
      if (idx === 0) return part.toLowerCase();
      if (part.length === 2) return part.toUpperCase();
      if (part.length === 4) {
        return part[0].toUpperCase() + part.slice(1).toLowerCase();
      }
      return part;
    })
    .join("-");
}

function defaultStorage(): StorageLike | null {
  try {
    const s = (globalThis as { localStorage?: StorageLike }).localStorage;
    return s && typeof s.getItem === "function" &&
        typeof s.setItem === "function"
      ? s
      : null;
  } catch {
    return null;
  }
}

function detectedSystemLocale(): string {
  const lang = (globalThis as { navigator?: { language?: string } }).navigator
    ?.language;
  return lang && isValidLocaleCode(lang)
    ? normalizeLocaleTag(lang)
    : DEFAULT_SPEECH_LOCALE;
}

/** Read the persisted dictation locale (`qutty.voice.locale`) with a safe fallback. */
export function readSpeechLocale(
  storage: StorageLike | null = defaultStorage(),
  fallback: string = detectedSystemLocale(),
): string {
  try {
    const raw = storage?.getItem(VOICE_LOCALE_STORAGE_KEY);
    if (raw && isValidLocaleCode(raw)) return normalizeLocaleTag(raw);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return isValidLocaleCode(fallback)
    ? normalizeLocaleTag(fallback)
    : DEFAULT_SPEECH_LOCALE;
}

/** Persist the dictation locale (`qutty.voice.locale`), returning the normalized locale kept. */
export function writeSpeechLocale(
  locale: string,
  storage: StorageLike | null = defaultStorage(),
): string {
  const normalized = isValidLocaleCode(locale)
    ? normalizeLocaleTag(locale)
    : DEFAULT_SPEECH_LOCALE;
  try {
    storage?.setItem(VOICE_LOCALE_STORAGE_KEY, normalized);
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
  return normalized;
}

/** Read the persisted on-device-only preference (`qutty.voice.onDeviceOnly`, default `true`). */
export function readOnDeviceOnly(
  storage: StorageLike | null = defaultStorage(),
): boolean {
  try {
    const raw = storage?.getItem(VOICE_ON_DEVICE_STORAGE_KEY);
    if (raw === "false" || raw === "0") return false;
    if (raw === "true" || raw === "1") return true;
  } catch {
    // Storage unavailable.
  }
  return true;
}

/** Persist the on-device-only preference (`qutty.voice.onDeviceOnly`). */
export function writeOnDeviceOnly(
  onDeviceOnly: boolean,
  storage: StorageLike | null = defaultStorage(),
): boolean {
  try {
    storage?.setItem(VOICE_ON_DEVICE_STORAGE_KEY, String(onDeviceOnly));
  } catch {
    // Ignore storage errors.
  }
  return onDeviceOnly;
}

/** Resolve `preferred` against `available` locales (exact match, language prefix, then default). */
export function resolveLocale(
  preferred: string,
  available: readonly SpeechLocaleOption[],
): SpeechLocaleOption {
  const list = available.length > 0 ? available : DEFAULT_SPEECH_LOCALES;
  const target = normalizeLocaleTag(preferred).toLowerCase();
  const exact = list.find((l) => l.code.toLowerCase() === target);
  if (exact) return exact;
  const lang = target.split("-")[0];
  const prefix = list.find((l) => l.code.toLowerCase().split("-")[0] === lang);
  if (prefix) return prefix;
  return list[0];
}

/** Normalize punctuation spacing in recognized speech without mangling paths, flags, or decimals. */
export function normalizePunctuation(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ +([,;:!?])/g, "$1")
    .replace(/ +\.(?!\.)/g, ".")
    .replace(/([,;!?])([^\s\d.,;!?)\]"'])/g, "$1 $2")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .trim();
}

/** Join two transcript segments cleanly, avoiding doubled spaces or orphaned punctuation. */
export function joinTranscriptSegments(
  base: string,
  addition: string,
  punctuation = true,
): string {
  const left = base.trim();
  const right = addition.trim();
  if (!left) return punctuation ? normalizePunctuation(right) : right;
  if (!right) return punctuation ? normalizePunctuation(left) : left;
  const glue = /^[,.;:!?)\]]/.test(right) || left.endsWith("\n") ? "" : " ";
  const joined = `${left}${glue}${right}`;
  return punctuation ? normalizePunctuation(joined) : joined;
}

/** Map a normalized speech error code to an actionable user-facing message. */
export function formatSpeechError(
  code: SpeechErrorCode,
  detail?: string,
): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Speech recognition permission denied. Allow Microphone and Speech Recognition in system settings.";
    case "on-device-unavailable":
      return "On-device speech recognition is unavailable for this locale. Turn off 'Prefer on-device recognition' or download the OS language pack.";
    case "audio-capture":
      return "No microphone was found for speech recognition.";
    case "no-speech":
      return "No speech was detected.";
    case "network":
      return "Speech recognition could not reach the recognition service.";
    case "aborted":
      return "Speech recognition was cancelled.";
    case "unknown":
      return detail?.trim() || "Speech recognition failed.";
  }
}

/** Normalize raw error strings from OS or Web Speech APIs into {@linkcode SpeechErrorCode}. */
function classifySpeechError(raw: unknown): SpeechErrorCode {
  const s = String(raw ?? "").toLowerCase();
  if (s.includes("not-allowed") || s.includes("denied") || s.includes("perm")) {
    return "not-allowed";
  }
  if (s.includes("service-not-allowed")) return "service-not-allowed";
  if (s.includes("on-device") || s.includes("offline")) {
    return "on-device-unavailable";
  }
  if (s.includes("audio-capture") || s.includes("microphone")) {
    return "audio-capture";
  }
  if (s.includes("no-speech")) return "no-speech";
  if (s.includes("network")) return "network";
  if (s.includes("abort") || s.includes("cancel")) return "aborted";
  return "unknown";
}

/** Pure state transition for live partial/final transcript accumulation. */
export function reduceTranscriptEvent(
  state: SpeechTranscriptState,
  event: SpeechRecognitionEvent,
  opts: { punctuation?: boolean } = {},
): SpeechTranscriptState {
  const punctuation = opts.punctuation !== false;
  const locale = event.locale || state.locale;
  switch (event.kind) {
    case "partial": {
      const partial = punctuation
        ? normalizePunctuation(event.text)
        : event.text.trim();
      return {
        ...state,
        partial,
        combined: joinTranscriptSegments(state.finalized, partial, punctuation),
        locale,
        confidence: event.confidence,
        error: "",
        errorCode: undefined,
      };
    }
    case "final": {
      const finalized = joinTranscriptSegments(
        state.finalized,
        event.text,
        punctuation,
      );
      return {
        ...state,
        finalized,
        partial: "",
        combined: finalized,
        locale,
        confidence: event.confidence,
        error: "",
        errorCode: undefined,
      };
    }
    case "error": {
      const code = event.errorCode ?? classifySpeechError(event.error);
      return {
        ...state,
        locale,
        errorCode: code,
        error: event.error?.trim() || formatSpeechError(code),
      };
    }
    case "ended": {
      if (!state.partial) return { ...state, locale };
      const finalized = joinTranscriptSegments(
        state.finalized,
        state.partial,
        punctuation,
      );
      return {
        ...state,
        finalized,
        partial: "",
        combined: finalized,
        locale,
      };
    }
  }
}

/** Format a finalized transcript according to the focused workspace surface. */
export function formatTranscriptForSurface(
  text: string,
  surface: SpeechSurface,
): string {
  const cleaned = normalizePunctuation(text);
  if (!cleaned) return "";
  switch (surface) {
    case "terminal":
      return cleaned
        .replace(/[\r\n]+/g, " ")
        .replace(/(?<!\.)\.$/, "")
        .trim();
    case "agent":
      return cleaned.replace(/[\r\n]+/g, " ").trim();
    case "editor":
      return cleaned;
    case "companion":
      return cleaned.replace(/[\r\n]+/g, " ").trim();
  }
}

/** Determine which dictation surface a focused tile descriptor represents. */
export function detectFocusedSurface(
  tile?: {
    chat?: unknown;
    editor?: unknown;
    web?: unknown;
  } | null,
): SpeechSurface {
  if (!tile) return "companion";
  if (tile.chat !== undefined) return "agent";
  if (tile.editor !== undefined) return "editor";
  return "terminal";
}

/** Insert dictated text into an open editor tile's active textarea or contentEditable element. */
export function insertIntoEditorElement(
  root: ParentNode | null | undefined,
  text: string,
): boolean {
  if (!root || !text) return false;
  const textarea = root.querySelector?.("textarea.editor-textarea") as
    | HTMLTextAreaElement
    | null;
  if (textarea) {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    const prefix = before && !/[\s(\[{]$/.test(before) ? " " : "";
    const inserted = `${prefix}${text}`;
    textarea.value = `${before}${inserted}${after}`;
    const caret = start + inserted.length;
    textarea.selectionStart = caret;
    textarea.selectionEnd = caret;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.focus();
    return true;
  }
  const editable = root.querySelector?.("[contenteditable]") as
    | HTMLElement
    | null;
  if (editable) {
    const current = editable.textContent ?? "";
    const prefix = current && !/\s$/.test(current) ? " " : "";
    editable.textContent = `${current}${prefix}${text}`;
    editable.dispatchEvent(new Event("input", { bubbles: true }));
    editable.focus();
    return true;
  }
  return false;
}

// Denext 4.31 native speech recognition bridge:
// Supports both injected test/custom bridges (`host.__DENEXT_DESKTOP__` / `host.Deno.desktop`)
// and Denext 4.31's typed `denext/desktop/window` exports (`startSpeechRecognition`,
// `stopSpeechRecognition`, `onSpeechRecognitionEvent`, `speechRecognitionLocales`,
// `speechRecognitionCapabilities`) on macOS (`SFSpeechRecognizer`) and Windows (WinRT).
interface DenextSpeechBridge {
  startSpeechRecognition(opts?: SpeechStartOptions): Promise<void> | void;
  stopSpeechRecognition(): Promise<void> | void;
  onSpeechRecognitionEvent(
    cb: (event: Record<string, unknown>) => void,
  ): (() => void) | void;
  speechRecognitionLocales?():
    | Promise<readonly (string | Record<string, unknown>)[]>
    | readonly (string | Record<string, unknown>)[];
}

function isSpeechBridge(v: unknown): v is DenextSpeechBridge {
  if (!v || typeof v !== "object") return false;
  const obj = v as Record<string, unknown>;
  return (
    typeof obj.startSpeechRecognition === "function" &&
    typeof obj.stopSpeechRecognition === "function" &&
    typeof obj.onSpeechRecognitionEvent === "function"
  );
}

function extractBridge(host: unknown): DenextSpeechBridge | null {
  if (!host || typeof host !== "object") return null;
  const g = host as Record<string, unknown>;
  const candidates: unknown[] = [];
  if (g.__DENEXT_DESKTOP__ && typeof g.__DENEXT_DESKTOP__ === "object") {
    const desktop = g.__DENEXT_DESKTOP__ as Record<string, unknown>;
    candidates.push(desktop, desktop.speechRecognition);
  }
  if (g.Deno && typeof g.Deno === "object") {
    const deno = g.Deno as Record<string, unknown>;
    if (deno.desktop && typeof deno.desktop === "object") {
      const desktop = deno.desktop as Record<string, unknown>;
      candidates.push(desktop, desktop.speechRecognition);
    }
  }
  for (const candidate of candidates) {
    if (isSpeechBridge(candidate)) return candidate;
  }
  return null;
}

function hasDenextDesktopSpeech(host: unknown): boolean {
  if (host !== globalThis || !host || typeof host !== "object") return false;
  const denext = (host as { __denext?: { token?: unknown } }).__denext;
  if (!denext || typeof denext.token !== "string" || !denext.token) {
    return false;
  }
  const os = desktopOs();
  return os === "darwin" || os === "windows";
}

function labelForLocaleCode(code: string): string {
  const known = DEFAULT_SPEECH_LOCALES.find(
    (l) => l.code.toLowerCase() === code.toLowerCase(),
  );
  if (known) return known.label;
  try {
    const dn = new Intl.DisplayNames(["en"], { type: "language" });
    const display = dn.of(code);
    if (display && display !== code) return display;
  } catch {
    // Intl.DisplayNames unavailable or unrecognized tag.
  }
  return code;
}

function normalizeBridgeEvent(
  raw: Record<string, unknown>,
  fallbackLocale: string,
): SpeechRecognitionEvent {
  const rawKind = raw.kind ?? raw.type;
  const kind: SpeechRecognitionEventKind = rawKind === "end"
    ? "ended"
    : rawKind === "partial" || rawKind === "final" || rawKind === "error" ||
        rawKind === "ended"
    ? rawKind
    : raw.isFinal === true
    ? "final"
    : "partial";
  const errorCode = kind === "error"
    ? classifySpeechError(raw.errorCode ?? raw.code ?? raw.error)
    : undefined;
  return {
    kind,
    text: typeof raw.text === "string" ? raw.text : "",
    confidence: typeof raw.confidence === "number" &&
        Number.isFinite(raw.confidence)
      ? Math.min(1, Math.max(0, raw.confidence))
      : kind === "final"
      ? 1
      : 0,
    locale: typeof raw.locale === "string" && raw.locale
      ? raw.locale
      : fallbackLocale,
    isFinal: kind === "final" || raw.isFinal === true,
    ...(kind === "error"
      ? {
        error: typeof raw.error === "string" && raw.error
          ? raw.error
          : formatSpeechError(errorCode ?? "unknown"),
        errorCode,
      }
      : {}),
  };
}

function normalizeLocaleList(
  raw: readonly (string | Record<string, unknown>)[],
): SpeechLocaleOption[] {
  const out: SpeechLocaleOption[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === "string") {
      if (!isValidLocaleCode(item)) continue;
      const normalized = normalizeLocaleTag(item);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      out.push({
        code: normalized,
        label: labelForLocaleCode(normalized),
        onDeviceSupported: true,
      });
      continue;
    }
    const code = typeof item.code === "string"
      ? item.code
      : typeof item.locale === "string"
      ? item.locale
      : "";
    if (!code || !isValidLocaleCode(code)) continue;
    const normalized = normalizeLocaleTag(code);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({
      code: normalized,
      label: typeof item.label === "string" && item.label.trim()
        ? item.label.trim()
        : labelForLocaleCode(normalized),
      onDeviceSupported: item.onDeviceSupported === true ||
        item.onDevice === true,
    });
  }
  return out;
}

/**
 * Probe Denext 4.31's native OS speech recognition bridge (`denext/desktop/window` on macOS
 * `SFSpeechRecognizer` / Windows WinRT, or an injected test bridge on `host`). Returns `null`
 * when unavailable.
 */
export function probeDenextNativeSpeech(
  host: unknown = globalThis,
): NativeSpeechBackend | null {
  const bridge = extractBridge(host);
  if (bridge) {
    let activeLocale = DEFAULT_SPEECH_LOCALE;
    return {
      isSupported: () => true,
      async start(opts: SpeechStartOptions = {}) {
        activeLocale = opts.locale ?? DEFAULT_SPEECH_LOCALE;
        await bridge.startSpeechRecognition({
          locale: activeLocale,
          onDeviceOnly: opts.onDeviceOnly ?? true,
          punctuation: opts.punctuation ?? true,
        });
      },
      async stop() {
        await bridge.stopSpeechRecognition();
      },
      onEvent(cb) {
        const off = bridge.onSpeechRecognitionEvent((raw) => {
          cb(normalizeBridgeEvent(raw, activeLocale));
        });
        return typeof off === "function" ? off : () => {};
      },
      async listLocales() {
        if (typeof bridge.speechRecognitionLocales !== "function") {
          return [...DEFAULT_SPEECH_LOCALES];
        }
        try {
          const list = await bridge.speechRecognitionLocales();
          const normalized = normalizeLocaleList(list);
          return normalized.length > 0
            ? normalized
            : [...DEFAULT_SPEECH_LOCALES];
        } catch {
          return [...DEFAULT_SPEECH_LOCALES];
        }
      },
    };
  }
  if (!hasDenextDesktopSpeech(host)) return null;
  let activeLocale = DEFAULT_SPEECH_LOCALE;
  return {
    isSupported: () => true,
    async checkSupported() {
      const caps = await speechRecognitionCapabilities();
      return caps.supported === true;
    },
    async start(opts: SpeechStartOptions = {}) {
      activeLocale = opts.locale ?? DEFAULT_SPEECH_LOCALE;
      await startSpeechRecognition({
        locale: activeLocale,
        onDevice: opts.onDeviceOnly ?? true,
        interimResults: true,
        continuous: true,
      });
    },
    async stop() {
      await stopSpeechRecognition();
    },
    onEvent(cb) {
      return onSpeechRecognitionEvent((ev) => {
        cb(
          normalizeBridgeEvent(
            ev as unknown as Record<string, unknown>,
            activeLocale,
          ),
        );
      });
    },
    async listLocales() {
      try {
        const list = await speechRecognitionLocales();
        const normalized = normalizeLocaleList(list);
        return normalized.length > 0 ? normalized : [...DEFAULT_SPEECH_LOCALES];
      } catch {
        return [...DEFAULT_SPEECH_LOCALES];
      }
    },
  };
}

/** Structural subset of the browser's `SpeechRecognition` instance. */
interface WebSpeechResultItem {
  transcript: string;
  confidence?: number;
}
interface WebSpeechResult {
  readonly isFinal?: boolean;
  readonly [index: number]: WebSpeechResultItem | undefined;
}
interface WebSpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult:
    | ((
      e: { resultIndex?: number; results: ArrayLike<WebSpeechResult> },
    ) => void)
    | null;
  onerror: ((e: { error?: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type WebSpeechRecognitionCtor = new () => WebSpeechRecognitionLike;

function findWebSpeechCtor(
  host: Record<string, unknown>,
): WebSpeechRecognitionCtor | undefined {
  const ctor = host.SpeechRecognition ?? host.webkitSpeechRecognition;
  return typeof ctor === "function"
    ? (ctor as WebSpeechRecognitionCtor)
    : undefined;
}

/** Wrap the browser's `SpeechRecognition` / `webkitSpeechRecognition` as a {@linkcode NativeSpeechBackend}. */
export function createWebSpeechBackend(
  host: Record<string, unknown> = globalThis as unknown as Record<
    string,
    unknown
  >,
): NativeSpeechBackend {
  const ctor = findWebSpeechCtor(host);
  const listeners = new Set<(event: SpeechRecognitionEvent) => void>();
  let rec: WebSpeechRecognitionLike | undefined;
  let activeLocale = DEFAULT_SPEECH_LOCALE;
  let endResolve: (() => void) | undefined;
  let endPromise: Promise<void> = Promise.resolve();

  const emit = (event: SpeechRecognitionEvent) => {
    for (const cb of [...listeners]) cb(event);
  };

  return {
    isSupported: () => ctor !== undefined,
    start(opts: SpeechStartOptions = {}) {
      if (!ctor) {
        return Promise.reject(new Error("Web Speech API is not available."));
      }
      activeLocale = opts.locale ?? DEFAULT_SPEECH_LOCALE;
      const r = new ctor();
      r.lang = activeLocale;
      r.continuous = true;
      r.interimResults = true;
      if (opts.onDeviceOnly && "processLocally" in r) {
        r.processLocally = true;
      }
      r.onresult = (e) => {
        const startIdx = typeof e.resultIndex === "number" ? e.resultIndex : 0;
        let interim = "";
        let interimConf = 0;
        for (let i = startIdx; i < e.results.length; i++) {
          const res = e.results[i];
          const alt = res?.[0];
          const chunk = alt?.transcript ?? "";
          const conf = typeof alt?.confidence === "number" ? alt.confidence : 0;
          if (!chunk) continue;
          if (res.isFinal) {
            emit({
              kind: "final",
              text: chunk,
              confidence: conf || 0.9,
              locale: activeLocale,
              isFinal: true,
            });
          } else {
            interim = interim ? `${interim} ${chunk}` : chunk;
            interimConf = conf;
          }
        }
        if (interim) {
          emit({
            kind: "partial",
            text: interim,
            confidence: interimConf,
            locale: activeLocale,
            isFinal: false,
          });
        }
      };
      r.onerror = (e) => {
        const code = classifySpeechError(e.error ?? e.message);
        if (code === "no-speech" || code === "aborted") return;
        emit({
          kind: "error",
          text: "",
          confidence: 0,
          locale: activeLocale,
          isFinal: false,
          errorCode: code,
          error: formatSpeechError(code, e.message),
        });
      };
      endPromise = new Promise<void>((resolve) => {
        endResolve = resolve;
        r.onend = () => {
          emit({
            kind: "ended",
            text: "",
            confidence: 0,
            locale: activeLocale,
            isFinal: true,
          });
          resolve();
        };
      });
      rec = r;
      r.start();
      return Promise.resolve();
    },
    async stop() {
      const current = rec;
      rec = undefined;
      if (!current) return;
      current.stop();
      await endPromise;
      endResolve?.();
      endResolve = undefined;
    },
    onEvent(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    listLocales() {
      return Promise.resolve(
        DEFAULT_SPEECH_LOCALES.map((l) => ({
          ...l,
          onDeviceSupported: false,
        })),
      );
    },
  };
}

/** Configuration for {@linkcode createDemoNativeSpeechBackend}. */
export interface DemoNativeSpeechOptions {
  locales?: SpeechLocaleOption[];
  script?: string[];
  permissionError?: SpeechErrorCode;
}

/** Deterministic native speech backend for tests and browser demo mode. */
export interface DemoNativeSpeechBackend extends NativeSpeechBackend {
  readonly active: boolean;
  readonly lastStartOptions: SpeechStartOptions | undefined;
  emit(
    event: Partial<SpeechRecognitionEvent> & {
      kind: SpeechRecognitionEventKind;
    },
  ): void;
  pushScript(text: string): void;
}

/** Create a deterministic native speech recognition backend for tests and demo mode. */
export function createDemoNativeSpeechBackend(
  opts: DemoNativeSpeechOptions = {},
): DemoNativeSpeechBackend {
  const locales = opts.locales
    ? [...opts.locales]
    : [...DEFAULT_SPEECH_LOCALES];
  const queue = opts.script ? [...opts.script] : [];
  const listeners = new Set<(event: SpeechRecognitionEvent) => void>();
  let active = false;
  let lastStartOptions: SpeechStartOptions | undefined;
  let activeLocale = DEFAULT_SPEECH_LOCALE;
  let pendingPhrase: string | undefined;

  const dispatch = (
    partial: Partial<SpeechRecognitionEvent> & {
      kind: SpeechRecognitionEventKind;
    },
  ) => {
    const ev: SpeechRecognitionEvent = {
      kind: partial.kind,
      text: partial.text ?? "",
      confidence: partial.confidence ?? (partial.kind === "final" ? 0.96 : 0.7),
      locale: partial.locale ?? activeLocale,
      isFinal: partial.isFinal ??
        (partial.kind === "final" || partial.kind === "ended"),
      ...(partial.error !== undefined ? { error: partial.error } : {}),
      ...(partial.errorCode !== undefined
        ? { errorCode: partial.errorCode }
        : {}),
    };
    for (const cb of [...listeners]) cb(ev);
  };

  return {
    get active() {
      return active;
    },
    get lastStartOptions() {
      return lastStartOptions;
    },
    isSupported: () => true,
    start(startOpts: SpeechStartOptions = {}) {
      lastStartOptions = { ...startOpts };
      activeLocale = startOpts.locale ?? DEFAULT_SPEECH_LOCALE;
      if (opts.permissionError) {
        const msg = formatSpeechError(opts.permissionError);
        dispatch({
          kind: "error",
          errorCode: opts.permissionError,
          error: msg,
        });
        return Promise.reject(new Error(msg));
      }
      if (startOpts.onDeviceOnly) {
        const resolved = resolveLocale(activeLocale, locales);
        if (!resolved.onDeviceSupported) {
          const msg = formatSpeechError("on-device-unavailable");
          dispatch({
            kind: "error",
            errorCode: "on-device-unavailable",
            error: msg,
          });
          return Promise.reject(new Error(msg));
        }
      }
      active = true;
      pendingPhrase = queue.shift();
      if (pendingPhrase) {
        const words = pendingPhrase.trim().split(/\s+/);
        if (words.length > 1) {
          dispatch({
            kind: "partial",
            text: words.slice(0, Math.ceil(words.length / 2)).join(" "),
            confidence: 0.72,
          });
        }
      }
      return Promise.resolve();
    },
    stop() {
      if (!active) return Promise.resolve();
      active = false;
      if (pendingPhrase !== undefined) {
        const text = pendingPhrase;
        pendingPhrase = undefined;
        dispatch({ kind: "final", text, confidence: 0.97 });
      }
      dispatch({ kind: "ended" });
      return Promise.resolve();
    },
    onEvent(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    listLocales() {
      return Promise.resolve([...locales]);
    },
    emit: dispatch,
    pushScript(text: string) {
      queue.push(text);
    },
  };
}

/** Options for {@linkcode createSpeechEngine}. */
export interface SpeechEngineOptions {
  host?: Record<string, unknown>;
  nativeBackend?: NativeSpeechBackend | null;
  demoBackend?: DemoNativeSpeechBackend;
  preferEngine?: SpeechEngineKind | "auto";
  demoMode?: boolean;
  storage?: StorageLike | null;
  locale?: string;
  onDeviceOnly?: boolean;
  punctuation?: boolean;
}

/** High-level speech recognition engine wrapping the selected backend and transcript state. */
export interface SpeechEngine {
  readonly kind: SpeechEngineKind;
  readonly label: string;
  readonly backend: NativeSpeechBackend;
  readonly nativeAvailable: boolean;
  readonly webSpeechAvailable: boolean;
  start(opts?: SpeechStartOptions): Promise<void>;
  stop(): Promise<string>;
  cancel(): Promise<void>;
  onEvent(cb: (event: SpeechRecognitionEvent) => void): () => void;
  onTranscript(cb: (state: SpeechTranscriptState) => void): () => void;
  listLocales(): Promise<SpeechLocaleOption[]>;
  isSupported(): boolean;
  transcript(): SpeechTranscriptState;
}

/**
 * Create a speech recognition engine selecting `"native-os"` when Denext 4.31 native speech is
 * available, falling back to `"web-speech"` (`SpeechRecognition` / `webkitSpeechRecognition`) or
 * `"demo"` in tests/browser demo mode.
 */
export function createSpeechEngine(
  opts: SpeechEngineOptions = {},
): SpeechEngine {
  const host = opts.host ??
    (globalThis as unknown as Record<string, unknown>);
  const storage = opts.storage !== undefined ? opts.storage : defaultStorage();
  const nativeBackend = opts.nativeBackend !== undefined
    ? opts.nativeBackend
    : probeDenextNativeSpeech(host);
  const webBackend = createWebSpeechBackend(host);
  const demoBackend = opts.demoBackend ?? createDemoNativeSpeechBackend();

  const nativeAvailable = nativeBackend !== null && nativeBackend.isSupported();
  const webSpeechAvailable = webBackend.isSupported();

  const pickBackend = (): {
    kind: SpeechEngineKind;
    backend: NativeSpeechBackend;
  } => {
    const pref = opts.preferEngine ?? "auto";
    if (pref === "demo") return { kind: "demo", backend: demoBackend };
    if (pref === "web-speech" && webSpeechAvailable) {
      return { kind: "web-speech", backend: webBackend };
    }
    if (pref === "native-os" && nativeAvailable && nativeBackend) {
      return { kind: "native-os", backend: nativeBackend };
    }
    if (nativeAvailable && nativeBackend) {
      return { kind: "native-os", backend: nativeBackend };
    }
    if (!opts.demoMode && webSpeechAvailable) {
      return { kind: "web-speech", backend: webBackend };
    }
    return { kind: "demo", backend: demoBackend };
  };

  const { kind, backend } = pickBackend();
  let punctuation = opts.punctuation !== false;
  let state = emptyTranscriptState(opts.locale ?? readSpeechLocale(storage));
  const eventListeners = new Set<(event: SpeechRecognitionEvent) => void>();
  const transcriptListeners = new Set<(s: SpeechTranscriptState) => void>();

  backend.onEvent((event) => {
    state = reduceTranscriptEvent(state, event, { punctuation });
    for (const cb of [...eventListeners]) cb(event);
    for (const cb of [...transcriptListeners]) cb(state);
  });

  return {
    kind,
    label: speechEngineLabel(kind),
    backend,
    nativeAvailable,
    webSpeechAvailable,
    async start(startOpts: SpeechStartOptions = {}) {
      const locale = startOpts.locale ?? opts.locale ??
        readSpeechLocale(storage);
      const onDeviceOnly = startOpts.onDeviceOnly ?? opts.onDeviceOnly ??
        readOnDeviceOnly(storage);
      punctuation = startOpts.punctuation ?? opts.punctuation ?? true;
      state = emptyTranscriptState(locale);
      for (const cb of [...transcriptListeners]) cb(state);
      await backend.start({ locale, onDeviceOnly, punctuation });
    },
    async stop() {
      await backend.stop();
      if (state.error) throw new Error(state.error);
      return state.combined;
    },
    async cancel() {
      state = emptyTranscriptState(state.locale);
      for (const cb of [...transcriptListeners]) cb(state);
      await backend.stop().catch(() => {});
    },
    onEvent(cb) {
      eventListeners.add(cb);
      return () => eventListeners.delete(cb);
    },
    onTranscript(cb) {
      transcriptListeners.add(cb);
      return () => transcriptListeners.delete(cb);
    },
    listLocales: () => backend.listLocales(),
    isSupported: () => backend.isSupported(),
    transcript: () => state,
  };
}

/** Adapt a {@linkcode SpeechEngine} to {@linkcode SttEngine} for `VoiceController`. */
export function createNativeSpeechSttEngine(
  engine: SpeechEngine,
  options: () => SpeechStartOptions = () => ({}),
): SttEngine {
  return {
    id: "native",
    probe: async () => {
      const supported = engine.backend.checkSupported
        ? await engine.backend.checkSupported()
        : engine.isSupported();
      return supported ? { ok: true as const } : {
        ok: false as const,
        reason: "OS speech recognition is not available here",
      };
    },
    start: () => engine.start(options()),
    stop: () => engine.stop(),
    cancel: () => engine.cancel(),
  };
}
