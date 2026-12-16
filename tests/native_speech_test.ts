// Native OS Speech Recognition dictation (lib/voice/native-speech.ts): engine selection priority
// (native-os > web-speech > demo), Denext 4.31 runtime bridge probing, partial/final transcript
// state machine & punctuation/spacing join, locale & on-device-only preference persistence,
// permission & on-device-unavailable error handling, multi-surface dispatch formatting (terminal,
// agent, editor, companion), demo backend lifecycle, Web Speech adapter, and VoiceController
// integration.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import {
  createDemoNativeSpeechBackend,
  createNativeSpeechSttEngine,
  createSpeechEngine,
  createWebSpeechBackend,
  DEFAULT_SPEECH_LOCALE,
  DEFAULT_SPEECH_LOCALES,
  detectFocusedSurface,
  emptyTranscriptState,
  formatSpeechError,
  formatTranscriptForSurface,
  insertIntoEditorElement,
  isValidLocaleCode,
  joinTranscriptSegments,
  type NativeSpeechBackend,
  normalizePunctuation,
  probeDenextNativeSpeech,
  readOnDeviceOnly,
  readSpeechLocale,
  reduceTranscriptEvent,
  resolveLocale,
  speechEngineLabel,
  type SpeechRecognitionEvent,
  type SpeechStartOptions,
  type SpeechTranscriptState,
  type StorageLike,
  VOICE_LOCALE_STORAGE_KEY,
  VOICE_ON_DEVICE_STORAGE_KEY,
  writeOnDeviceOnly,
  writeSpeechLocale,
} from "../lib/voice/native-speech.ts";
import { VoiceController } from "../lib/voice/controller.ts";

function memoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
  };
}

/** Fake Web Speech recognition class for host probing & adapter tests. */
class FakeWebSpeechRecognition {
  static instances: FakeWebSpeechRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  processLocally = false;
  onresult:
    | ((e: {
      resultIndex?: number;
      results: ArrayLike<{
        isFinal?: boolean;
        0: { transcript: string; confidence?: number };
      }>;
    }) => void)
    | null = null;
  onerror: ((e: { error?: string; message?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    FakeWebSpeechRecognition.instances.push(this);
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
    this.onend?.();
  }
  abort() {
    this.aborted = true;
    this.onend?.();
  }
}

/** Build a fake Denext 4.31 desktop bridge object. */
function fakeDenextBridge() {
  const listeners = new Set<(ev: Record<string, unknown>) => void>();
  const started: (SpeechStartOptions | undefined)[] = [];
  let stops = 0;
  return {
    started,
    get stops() {
      return stops;
    },
    emit(ev: Record<string, unknown>) {
      for (const cb of [...listeners]) cb(ev);
    },
    bridge: {
      startSpeechRecognition(opts?: SpeechStartOptions) {
        started.push(opts);
      },
      stopSpeechRecognition() {
        stops++;
      },
      onSpeechRecognitionEvent(cb: (ev: Record<string, unknown>) => void) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      speechRecognitionLocales() {
        return [
          { code: "en-us", label: "English (US)", onDeviceSupported: true },
          { code: "ja-jp", label: "日本語", onDevice: true },
          { code: "not a locale!", label: "Broken" },
        ];
      },
    },
  };
}

Deno.test("native speech: probeDenextNativeSpeech detects __DENEXT_DESKTOP__ and Deno.desktop bridges safely", async () => {
  assertEquals(probeDenextNativeSpeech({}), null);
  assertEquals(probeDenextNativeSpeech({ __DENEXT_DESKTOP__: {} }), null);
  assertEquals(
    probeDenextNativeSpeech({
      __DENEXT_DESKTOP__: { startSpeechRecognition: () => {} },
    }),
    null,
  );

  // Direct bridge on __DENEXT_DESKTOP__
  const direct = fakeDenextBridge();
  const backendA = probeDenextNativeSpeech({
    __DENEXT_DESKTOP__: direct.bridge,
  });
  assert(backendA !== null);
  assertEquals(backendA.isSupported(), true);

  const locales = await backendA.listLocales();
  assertEquals(locales, [
    { code: "en-US", label: "English (US)", onDeviceSupported: true },
    { code: "ja-JP", label: "日本語", onDeviceSupported: true },
  ]);

  const seen: SpeechRecognitionEvent[] = [];
  const off = backendA.onEvent((e) => seen.push(e));
  await backendA.start({ locale: "ja-JP", onDeviceOnly: true });
  assertEquals(direct.started, [
    { locale: "ja-JP", onDeviceOnly: true, punctuation: true },
  ]);
  direct.emit({ kind: "partial", text: "こんにちは", confidence: 0.65 });
  direct.emit({ kind: "final", text: "こんにちは世界", confidence: 0.94 });
  await backendA.stop();
  off();
  assertEquals(direct.stops, 1);
  assertEquals(seen.length, 2);
  assertEquals(seen[0].kind, "partial");
  assertEquals(seen[0].locale, "ja-JP");
  assertEquals(seen[1].isFinal, true);
  assertEquals(seen[1].text, "こんにちは世界");

  // Nested bridge on Deno.desktop.speechRecognition
  const nested = fakeDenextBridge();
  const backendB = probeDenextNativeSpeech({
    Deno: { desktop: { speechRecognition: nested.bridge } },
  });
  assert(backendB !== null);
  assertEquals(backendB.isSupported(), true);
});

Deno.test("native speech: engine selection priority is native-os > web-speech > demo", () => {
  const { bridge } = fakeDenextBridge();

  // 1. Both native bridge and Web Speech present -> picks native-os
  const nativeFirst = createSpeechEngine({
    host: {
      __DENEXT_DESKTOP__: bridge,
      webkitSpeechRecognition: FakeWebSpeechRecognition,
    },
    storage: memoryStorage(),
  });
  assertEquals(nativeFirst.kind, "native-os");
  assertEquals(nativeFirst.label, "Native OS");
  assertEquals(nativeFirst.nativeAvailable, true);
  assertEquals(nativeFirst.webSpeechAvailable, true);

  // 2. Only Web Speech present -> falls back to web-speech
  const webFallback = createSpeechEngine({
    host: { webkitSpeechRecognition: FakeWebSpeechRecognition },
    storage: memoryStorage(),
  });
  assertEquals(webFallback.kind, "web-speech");
  assertEquals(webFallback.label, "Web Speech");
  assertEquals(webFallback.nativeAvailable, false);
  assertEquals(webFallback.webSpeechAvailable, true);

  // 3. Neither native nor Web Speech -> falls back to demo
  const demoFallback = createSpeechEngine({
    host: {},
    storage: memoryStorage(),
  });
  assertEquals(demoFallback.kind, "demo");
  assertEquals(demoFallback.label, "Demo");
  assertEquals(demoFallback.nativeAvailable, false);
  assertEquals(demoFallback.webSpeechAvailable, false);

  // 4. demoMode prefers demo over web-speech unless native is present
  const demoMode = createSpeechEngine({
    host: { webkitSpeechRecognition: FakeWebSpeechRecognition },
    demoMode: true,
    storage: memoryStorage(),
  });
  assertEquals(demoMode.kind, "demo");

  // 5. Explicit preferEngine="web-speech" selects web-speech even if native exists
  const preferWeb = createSpeechEngine({
    host: {
      __DENEXT_DESKTOP__: bridge,
      webkitSpeechRecognition: FakeWebSpeechRecognition,
    },
    preferEngine: "web-speech",
    storage: memoryStorage(),
  });
  assertEquals(preferWeb.kind, "web-speech");

  assertEquals(speechEngineLabel("native-os"), "Native OS");
  assertEquals(speechEngineLabel("web-speech"), "Web Speech");
  assertEquals(speechEngineLabel("demo"), "Demo");
});

Deno.test("native speech: partial/final transcript state machine and punctuation/spacing join", () => {
  assertEquals(
    normalizePunctuation("  hello   world ,  how are you ? "),
    "hello world, how are you?",
  );
  // Preserves file names, versions, flags, and ellipses
  assertEquals(
    normalizePunctuation("open lib/voice/native-speech.ts v4.31"),
    "open lib/voice/native-speech.ts v4.31",
  );
  assertEquals(
    joinTranscriptSegments("git commit", "-m 'fix bug'"),
    "git commit -m 'fix bug'",
  );
  assertEquals(
    joinTranscriptSegments("hello world", ", nice to meet you!"),
    "hello world, nice to meet you!",
  );

  let s: SpeechTranscriptState = emptyTranscriptState("en-US");
  s = reduceTranscriptEvent(s, {
    kind: "partial",
    text: "run the",
    confidence: 0.6,
    locale: "en-US",
    isFinal: false,
  });
  assertEquals([s.finalized, s.partial, s.combined], [
    "",
    "run the",
    "run the",
  ]);

  s = reduceTranscriptEvent(s, {
    kind: "final",
    text: "run the tests ,",
    confidence: 0.92,
    locale: "en-US",
    isFinal: true,
  });
  assertEquals([s.finalized, s.partial, s.combined], [
    "run the tests,",
    "",
    "run the tests,",
  ]);

  // Second utterance: partial previews smoothly after finalized text
  s = reduceTranscriptEvent(s, {
    kind: "partial",
    text: "then build",
    confidence: 0.71,
    locale: "en-US",
    isFinal: false,
  });
  assertEquals(s.finalized, "run the tests,");
  assertEquals(s.partial, "then build");
  assertEquals(s.combined, "run the tests, then build");

  // Ended promotes trailing partial into finalized
  s = reduceTranscriptEvent(s, {
    kind: "ended",
    text: "",
    confidence: 0,
    locale: "en-US",
    isFinal: true,
  });
  assertEquals(s.finalized, "run the tests, then build");
  assertEquals(s.partial, "");
  assertEquals(s.combined, "run the tests, then build");
});

Deno.test("native speech: locale preference persistence and fallback resolution", () => {
  const store = memoryStorage();
  assertEquals(readSpeechLocale(store, "en-GB"), "en-GB");
  assertEquals(isValidLocaleCode("fr-FR"), true);
  assertEquals(isValidLocaleCode("bad locale!!"), false);

  const saved = writeSpeechLocale("fr_fr", store);
  assertEquals(saved, "fr-FR");
  assertEquals(store.data.get(VOICE_LOCALE_STORAGE_KEY), "fr-FR");
  assertEquals(readSpeechLocale(store, "en-US"), "fr-FR");

  // Invalid locale falls back safely
  assertEquals(writeSpeechLocale("!!!", store), DEFAULT_SPEECH_LOCALE);
  assertEquals(readSpeechLocale(store, "en-GB"), DEFAULT_SPEECH_LOCALE);

  // Corrupted storage falls back to provided fallback
  const badStore = memoryStorage({ [VOICE_LOCALE_STORAGE_KEY]: "not valid!" });
  assertEquals(readSpeechLocale(badStore, "de-de"), "de-DE");

  // resolveLocale: exact match -> language prefix -> first available
  assertEquals(resolveLocale("ja-jp", DEFAULT_SPEECH_LOCALES).code, "ja-JP");
  assertEquals(resolveLocale("en-AU", DEFAULT_SPEECH_LOCALES).code, "en-US");
  assertEquals(resolveLocale("sv-SE", DEFAULT_SPEECH_LOCALES).code, "en-US");
});

Deno.test("native speech: on-device-only preference persistence and permission/on-device error handling", async () => {
  const store = memoryStorage();
  // Privacy-first default is true
  assertEquals(readOnDeviceOnly(store), true);
  assertEquals(writeOnDeviceOnly(false, store), false);
  assertEquals(store.data.get(VOICE_ON_DEVICE_STORAGE_KEY), "false");
  assertEquals(readOnDeviceOnly(store), false);
  assertEquals(writeOnDeviceOnly(true, store), true);
  assertEquals(readOnDeviceOnly(store), true);

  // Error message formatting
  assertStringIncludes(formatSpeechError("not-allowed"), "permission denied");
  assertStringIncludes(
    formatSpeechError("service-not-allowed"),
    "permission denied",
  );
  assertStringIncludes(formatSpeechError("audio-capture"), "microphone");
  assertStringIncludes(formatSpeechError("on-device-unavailable"), "On-device");
  assertStringIncludes(formatSpeechError("network"), "recognition service");

  // Permission error rejects start and emits an error event
  const denied = createDemoNativeSpeechBackend({
    permissionError: "not-allowed",
  });
  const events: SpeechRecognitionEvent[] = [];
  denied.onEvent((e) => events.push(e));
  await assertRejects(
    () => denied.start({ locale: "en-US", onDeviceOnly: true }),
    Error,
    "permission denied",
  );
  assertEquals(events.length, 1);
  assertEquals(events[0].kind, "error");
  assertEquals(events[0].errorCode, "not-allowed");

  // On-device-only with locale lacking on-device support rejects cleanly
  const backend = createDemoNativeSpeechBackend();
  const offlineEvents: SpeechRecognitionEvent[] = [];
  backend.onEvent((e) => offlineEvents.push(e));
  await assertRejects(
    () => backend.start({ locale: "zh-CN", onDeviceOnly: true }),
    Error,
    "On-device speech recognition is unavailable",
  );
  assertEquals(offlineEvents[0].errorCode, "on-device-unavailable");

  // Same locale succeeds when onDeviceOnly is false
  await backend.start({ locale: "zh-CN", onDeviceOnly: false });
  assertEquals(backend.active, true);
  await backend.stop();
  assertEquals(backend.active, false);
});

Deno.test("native speech: multi-surface dispatch formatting (terminal, agent, editor, companion)", () => {
  // Terminal: single line, trailing sentence period stripped, keeps ellipses/flags
  assertEquals(
    formatTranscriptForSurface("git status.\n", "terminal"),
    "git status",
  );
  assertEquals(
    formatTranscriptForSurface("echo hello\nworld.", "terminal"),
    "echo hello world",
  );
  assertEquals(
    formatTranscriptForSurface("cd ..", "terminal"),
    "cd ..",
  );

  // Agent prompt: keeps punctuation for natural instructions, single line
  assertEquals(
    formatTranscriptForSurface(
      "Refactor the parser , and add unit tests.",
      "agent",
    ),
    "Refactor the parser, and add unit tests.",
  );

  // Editor buffer: preserves intentional newlines and punctuation
  assertEquals(
    formatTranscriptForSurface("line one.\nline two , done!", "editor"),
    "line one.\nline two, done!",
  );

  // Companion: single line conversational query
  assertEquals(
    formatTranscriptForSurface("What failed in tile 2 ?", "companion"),
    "What failed in tile 2?",
  );

  // Surface detection from tile descriptors
  assertEquals(detectFocusedSurface(null), "companion");
  assertEquals(detectFocusedSurface({ chat: {} }), "agent");
  assertEquals(detectFocusedSurface({ editor: {} }), "editor");
  assertEquals(detectFocusedSurface({}), "terminal");

  // insertIntoEditorElement inserts at caret and dispatches input event
  const dispatched: string[] = [];
  let focused = false;
  const fakeTextarea = {
    value: "const x = 1;",
    selectionStart: 12,
    selectionEnd: 12,
    dispatchEvent(ev: Event) {
      dispatched.push(ev.type);
      return true;
    },
    focus() {
      focused = true;
    },
  };
  const fakeRoot = {
    querySelector(sel: string) {
      return sel === "textarea.editor-textarea" ? fakeTextarea : null;
    },
  } as unknown as ParentNode;
  assertEquals(insertIntoEditorElement(fakeRoot, "// dictated note"), true);
  assertEquals(fakeTextarea.value, "const x = 1; // dictated note");
  assertEquals(dispatched, ["input"]);
  assertEquals(focused, true);
  assertEquals(insertIntoEditorElement(null, "hi"), false);
});

Deno.test("native speech: demo backend full lifecycle (start -> partial -> final -> stop)", async () => {
  const demo = createDemoNativeSpeechBackend({
    script: ["cargo test --workspace"],
  });
  const log: SpeechRecognitionEvent[] = [];
  const off = demo.onEvent((e) => log.push(e));

  assertEquals(demo.active, false);
  await demo.start({ locale: "en-GB", onDeviceOnly: true, punctuation: true });
  assertEquals(demo.active, true);
  assertEquals(demo.lastStartOptions, {
    locale: "en-GB",
    onDeviceOnly: true,
    punctuation: true,
  });
  // Scripted multi-word phrase emits an interim partial immediately on start
  assertEquals(log.length, 1);
  assertEquals(log[0].kind, "partial");
  assertEquals(log[0].text, "cargo test");

  await demo.stop();
  assertEquals(demo.active, false);
  assertEquals(log.map((e) => e.kind), ["partial", "final", "ended"]);
  assertEquals(log[1].text, "cargo test --workspace");
  assertEquals(log[1].locale, "en-GB");

  // Push another phrase and verify manual emit works too
  demo.pushScript("npm run build");
  const engine = createSpeechEngine({
    demoBackend: demo,
    preferEngine: "demo",
    storage: memoryStorage(),
  });
  const states: SpeechTranscriptState[] = [];
  engine.onTranscript((st) => states.push(st));
  await engine.start({ locale: "en-US", onDeviceOnly: true });
  assertEquals(states.at(-1)?.partial, "npm run");
  const finalText = await engine.stop();
  assertEquals(finalText, "npm run build");
  assertEquals(engine.transcript().finalized, "npm run build");
  assertEquals(engine.transcript().partial, "");
  off();
});

Deno.test("native speech: Web Speech backend adapter handles interim, final, locale, and errors", async () => {
  FakeWebSpeechRecognition.instances = [];
  const backend = createWebSpeechBackend({
    webkitSpeechRecognition: FakeWebSpeechRecognition,
  });
  assertEquals(backend.isSupported(), true);

  const events: SpeechRecognitionEvent[] = [];
  backend.onEvent((e) => events.push(e));

  await backend.start({ locale: "de-DE", onDeviceOnly: true });
  const rec = FakeWebSpeechRecognition.instances.at(-1)!;
  assertEquals(rec.lang, "de-DE");
  assertEquals(rec.continuous, true);
  assertEquals(rec.interimResults, true);
  assertEquals(rec.processLocally, true);

  rec.onresult?.({
    resultIndex: 0,
    results: [
      { isFinal: false, 0: { transcript: "Hallo", confidence: 0.7 } },
    ],
  });
  rec.onresult?.({
    resultIndex: 0,
    results: [
      { isFinal: true, 0: { transcript: "Hallo Welt", confidence: 0.95 } },
    ],
  });
  await backend.stop();
  assertEquals(events.map((e) => e.kind), ["partial", "final", "ended"]);
  assertEquals(events[1].text, "Hallo Welt");

  // Web Speech locales report onDeviceSupported: false
  const locales = await backend.listLocales();
  assert(locales.length > 0);
  assert(locales.every((l) => l.onDeviceSupported === false));

  // Error event classification
  await backend.start({ locale: "en-US" });
  const rec2 = FakeWebSpeechRecognition.instances.at(-1)!;
  rec2.onerror?.({ error: "not-allowed" });
  await backend.stop();
  const errEvent = events.find((e) => e.kind === "error");
  assert(errEvent);
  assertEquals(errEvent.errorCode, "not-allowed");
});

Deno.test("native speech: VoiceController integration via createNativeSpeechSttEngine", async () => {
  const demo = createDemoNativeSpeechBackend({
    script: ["deno task check."],
  });
  const store = memoryStorage({
    [VOICE_LOCALE_STORAGE_KEY]: "en-US",
    [VOICE_ON_DEVICE_STORAGE_KEY]: "true",
  });
  const engine = createSpeechEngine({
    nativeBackend: demo as NativeSpeechBackend,
    storage: store,
  });
  assertEquals(engine.kind, "native-os");

  const dictated: string[] = [];
  const controller = new VoiceController({
    engine: () =>
      createNativeSpeechSttEngine(engine, () => ({
        locale: readSpeechLocale(store),
        onDeviceOnly: readOnDeviceOnly(store),
      })),
    settings: () => ({ review: false, dictate: true }),
    bargeIn: () => {},
    toCompanion: () => {},
    summarize: () => {},
    dictate: (text) => {
      dictated.push(text);
      return "typed";
    },
    onState: () => {},
  });

  await controller.press({ dictate: true });
  assertEquals(controller.state.phase, "listening");
  assertEquals(engine.transcript().partial, "deno task");
  await controller.release(800);
  assertEquals(controller.state.phase, "idle");
  assertEquals(dictated, ["deno task check"]);
});

Deno.test("native speech: Denext 4.31 string[] locales and type-based event schema normalize cleanly", async () => {
  const listeners = new Set<(ev: Record<string, unknown>) => void>();
  const backend = probeDenextNativeSpeech({
    __DENEXT_DESKTOP__: {
      startSpeechRecognition() {},
      stopSpeechRecognition() {},
      onSpeechRecognitionEvent(cb: (ev: Record<string, unknown>) => void) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      speechRecognitionLocales() {
        return ["en_us", "fr-FR", "invalid locale", "en-US"];
      },
    },
  });
  assert(backend !== null);

  const locales = await backend.listLocales();
  assertEquals(locales.map((l) => l.code), ["en-US", "fr-FR"]);
  assertEquals(locales[0].label, "English (US)");
  assertEquals(locales[0].onDeviceSupported, true);

  const events: SpeechRecognitionEvent[] = [];
  const off = backend.onEvent((ev) => events.push(ev));
  await backend.start({ locale: "en-US" });
  for (const cb of listeners) {
    cb({ type: "partial", text: "hello", isFinal: false, confidence: 0.6 });
    cb({ type: "final", text: "hello world", isFinal: true, confidence: 0.95 });
    cb({ type: "end" });
    cb({ type: "error", code: "denied", error: "Permission denied" });
  }
  off();

  assertEquals(events.map((e) => e.kind), [
    "partial",
    "final",
    "ended",
    "error",
  ]);
  assertEquals(events[1].text, "hello world");
  assertEquals(events[3].errorCode, "not-allowed");
});
