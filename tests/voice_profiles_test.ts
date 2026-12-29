// Companion voice catalog (lib/voice/voice-profiles.ts), OpenAI TTS engine & resolution
// (lib/voice/engines.ts, lib/voice/tts.ts, desktop/voice.ts), and VoiceSettings round-trip
// (lib/voice/settings.ts).

import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import type { DesktopExtensionHost } from "denext/desktop";
import {
  allVoiceProfiles,
  BUILTIN_VOICE_PROFILES,
  createCustomVoiceProfile,
  DEEPGRAM_AURA_VOICES,
  isOpenAiTtsModel,
  isOpenAiTtsVoice,
  MAX_CUSTOM_VOICES,
  OPENAI_TTS_MODELS,
  OPENAI_TTS_VOICES,
  removeCustomVoiceProfile,
  resolveVoiceProfile,
  sanitizeCustomVoiceProfiles,
  speakOptionsForProfile,
  voiceProfileForArchetype,
} from "../lib/voice/voice-profiles.ts";
import {
  DEFAULT_VOICE,
  isCloudEngine,
  sameVoice,
  sanitizeVoice,
  TTS_ENGINES,
} from "../lib/voice/settings.ts";
import {
  type SpeakOptions,
  SpeechQueue,
  type TtsEngine,
} from "../lib/voice/tts.ts";
import {
  backendKeys,
  type KeyStore,
  openaiTts,
  resolveTtsEngineForProfile,
  type TtsEngineRegistry,
} from "../lib/voice/engines.ts";
import {
  CLOUD_SERVICES,
  cloudKeyName,
  createDemoVoice,
  demoVoiceScript,
  type OpenAiSpeakOptions,
  type VoiceBackend,
} from "../lib/voice/client.ts";
import { sanitizeSettings } from "../lib/workspace/store.ts";
import voiceExtension from "../desktop/voice.ts";
import { fakeExtensionHost, memorySecureStore } from "./session_helpers.ts";
import { schemaTesters } from "./schema_helpers.ts";

Deno.test("voice profiles: 25 distinct built-in voices with unique Kokoro IDs and 1:1 archetypes", () => {
  assertEquals(BUILTIN_VOICE_PROFILES.length, 25);

  const ids = new Set<string>();
  const kokoroIds = new Set<string>();
  const names = new Set<string>();
  const descriptions = new Set<string>();
  const instructions = new Set<string>();
  const systemHints = new Set<string>();
  const archetypes = new Set<string>();
  const deepgramSet = new Set(DEEPGRAM_AURA_VOICES.map((v) => v.id));

  for (let i = 0; i < BUILTIN_VOICE_PROFILES.length; i++) {
    const profile = BUILTIN_VOICE_PROFILES[i];
    const num = String(i + 1).padStart(2, "0");
    assertEquals(profile.id, `voice-${num}`);
    assertEquals(profile.archetypeId, `human-${num}`);
    assertEquals(profile.provider, "kokoro");
    assertEquals(profile.builtin, true);
    assert(profile.rate >= 0.92 && profile.rate <= 1.08, profile.id);
    assert(isOpenAiTtsVoice(profile.openaiVoice), profile.id);
    assert(isOpenAiTtsModel(profile.openaiModel), profile.id);
    assert(deepgramSet.has(profile.deepgramVoice), profile.id);
    assert(
      profile.instructions && profile.instructions.length > 10,
      profile.id,
    );
    assert(
      profile.systemVoiceHint && profile.systemVoiceHint.length > 0,
      profile.id,
    );

    ids.add(profile.id);
    kokoroIds.add(profile.kokoroVoice);
    names.add(profile.name);
    descriptions.add(profile.description);
    instructions.add(profile.instructions);
    systemHints.add(profile.systemVoiceHint);
    archetypes.add(profile.archetypeId!);
  }

  assertEquals(ids.size, 25);
  assertEquals(kokoroIds.size, 25);
  assertEquals(names.size, 25);
  assertEquals(descriptions.size, 25);
  assertEquals(instructions.size, 25);
  assertEquals(systemHints.size, 25);
  assertEquals(archetypes.size, 25);

  // Catalog completeness checks
  assertEquals(OPENAI_TTS_VOICES.length, 11);
  assertEquals(OPENAI_TTS_MODELS.length, 3);
  assertEquals(DEEPGRAM_AURA_VOICES.length, 12);
});

Deno.test("voice profiles: archetype lookup, resolution, and combined list", () => {
  assertEquals(voiceProfileForArchetype("human-05").id, "voice-05");
  assertEquals(voiceProfileForArchetype("human-05").kokoroVoice, "bf_emma");
  assertEquals(voiceProfileForArchetype("human-25").id, "voice-25");
  assertEquals(voiceProfileForArchetype("human-25").kokoroVoice, "af_river");
  assertEquals(voiceProfileForArchetype("unknown").id, "voice-01");
  assertEquals(voiceProfileForArchetype(undefined).id, "voice-01");

  const custom = createCustomVoiceProfile({
    name: "Studio Nova",
    provider: "openai",
    openaiVoice: "nova",
    openaiModel: "tts-1-hd",
    rate: 1.1,
  });
  const combined = allVoiceProfiles([custom]);
  assertEquals(combined.length, 26);
  assertEquals(resolveVoiceProfile(custom.id, [custom]).id, custom.id);
  assertEquals(resolveVoiceProfile("voice-12", [custom]).id, "voice-12");
  assertEquals(resolveVoiceProfile("missing", [custom]).id, "voice-01");
  assertEquals(resolveVoiceProfile(undefined, [custom]).id, "voice-01");
});

Deno.test("voice profiles: custom voice creation, collision handling, deletion, and sanitization", () => {
  assertThrows(
    () => createCustomVoiceProfile({ name: "   ", provider: "kokoro" }),
    Error,
    "name is required",
  );

  const first = createCustomVoiceProfile({
    name: "My Architect!",
    description: "Sharp code reviewer",
    gender: "female",
    accent: "British English",
    provider: "openai",
    kokoroVoice: "bf_emma",
    openaiVoice: "sage",
    openaiModel: "gpt-4o-mini-tts",
    deepgramVoice: "aura-athena-en",
    systemVoiceHint: "Serena",
    rate: 3.5, // clamped to 2
    pitch: 0.2, // clamped to 0.5
    instructions: "Speak crisply.",
  });
  assertEquals(first.id, "custom-my-architect");
  assertEquals(first.builtin, false);
  assertEquals(first.rate, 2);
  assertEquals(first.pitch, 0.5);
  assertEquals(first.provider, "openai");
  assertEquals(first.instructions, "Speak crisply.");

  // Duplicate name gets unique suffix
  const second = createCustomVoiceProfile(
    { name: "My Architect!", provider: "system", systemVoiceHint: "Daniel" },
    new Set([first.id]),
  );
  assertEquals(second.id, "custom-my-architect-2");

  // Removal leaves others intact
  const remaining = removeCustomVoiceProfile([first, second], first.id);
  assertEquals(remaining.map((v) => v.id), [second.id]);

  // Sanitization drops junk, built-in ID collisions, duplicates, forces builtin:false, caps at 50
  const rawList: unknown[] = [
    null,
    "bad",
    { id: "voice-01", name: "Hijack builtin", provider: "openai" },
    { id: "bad id!", name: "Invalid chars", provider: "openai" },
    { id: "custom-ok", name: "", provider: "openai" },
    {
      ...first,
      builtin: true, // must be forced to false
      openaiVoice: "invalid-voice",
      openaiModel: "invalid-model",
      rate: 0.1,
    },
    { ...first }, // duplicate id dropped
  ];
  const sanitized = sanitizeCustomVoiceProfiles(rawList);
  assertEquals(sanitized.length, 1);
  assertEquals(sanitized[0].id, first.id);
  assertEquals(sanitized[0].builtin, false);
  assertEquals(sanitized[0].openaiVoice, "nova");
  assertEquals(sanitized[0].openaiModel, "gpt-4o-mini-tts");
  assertEquals(sanitized[0].rate, 0.5);

  // Cap at MAX_CUSTOM_VOICES
  const many = Array.from({ length: MAX_CUSTOM_VOICES + 15 }, (_, i) => ({
    id: `custom-v-${i}`,
    name: `Voice ${i}`,
    provider: "kokoro",
  }));
  assertEquals(sanitizeCustomVoiceProfiles(many).length, MAX_CUSTOM_VOICES);
});

Deno.test("voice profiles: speakOptionsForProfile resolves provider, voice fields, and rate/volume", () => {
  const emma = resolveVoiceProfile("voice-05");
  // Built-in voice follows global engine
  const asKokoro = speakOptionsForProfile(emma, {
    ttsEngine: "kokoro",
    rate: 1.0,
    volume: 0.85,
  });
  assertEquals(asKokoro.engine, "kokoro");
  assertEquals(asKokoro.kokoroVoice, "bf_emma");
  assertEquals(asKokoro.voice, "Serena");
  assertEquals(asKokoro.rate, 1.01);
  assertEquals(asKokoro.volume, 0.85);

  const asOpenAi = speakOptionsForProfile(emma, {
    ttsEngine: "openai",
    rate: 1.5,
    volume: 0.7,
  });
  assertEquals(asOpenAi.engine, "openai");
  assertEquals(asOpenAi.openaiVoice, "sage");
  assertEquals(asOpenAi.openaiModel, "gpt-4o-mini-tts");
  assertEquals(asOpenAi.instructions, emma.instructions);
  assertEquals(asOpenAi.rate, 1.52);

  const asDeepgram = speakOptionsForProfile(emma, {
    ttsEngine: "deepgram",
    rate: 1.0,
    volume: 1.0,
  });
  assertEquals(asDeepgram.engine, "deepgram");
  assertEquals(asDeepgram.voice, "aura-athena-en");

  // Custom voice honors its own provider over global engine
  const customOpenAi = createCustomVoiceProfile({
    name: "Cloud Narrator",
    provider: "openai",
    openaiVoice: "ballad",
    openaiModel: "tts-1-hd",
    rate: 1.5,
    pitch: 1.1,
    instructions: "Narrate warmly.",
  });
  const opts = speakOptionsForProfile(customOpenAi, {
    ttsEngine: "kokoro",
    rate: 1.8, // 1.5 * 1.8 = 2.7 -> clamped to 2.0
    volume: 0.9,
  });
  assertEquals(opts.engine, "openai");
  assertEquals(opts.openaiVoice, "ballad");
  assertEquals(opts.openaiModel, "tts-1-hd");
  assertEquals(opts.rate, 2);
  assertEquals(opts.pitch, 1.1);
  assertEquals(opts.volume, 0.9);
  assertEquals(opts.instructions, "Narrate warmly.");
});

Deno.test("OpenAI TTS engine: key requirement, defaults, overrides, fallback, and stop safety", async () => {
  const calls: [string, OpenAiSpeakOptions | undefined][] = [];
  let failNext = false;
  const voice: VoiceBackend = {
    ...createDemoVoice(),
    kind: "desktop",
    openaiSpeak: (text, opts) => {
      calls.push([text, opts]);
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error("OpenAI TTS failed (HTTP 500)"));
      }
      return Promise.resolve();
    },
    stopSpeaking: () => Promise.resolve(),
  };

  const noKeys: KeyStore = {
    has: () => Promise.resolve(false),
    set: () => Promise.resolve(),
    remove: () => Promise.resolve(),
  };
  const withKey: KeyStore = {
    has: (s) => Promise.resolve(s === "openai"),
    set: () => Promise.resolve(),
    remove: () => Promise.resolve(),
  };

  // Without key and without fallback -> throws clear error
  await assertRejects(
    () => openaiTts(voice, noKeys).speak("hello", {}),
    Error,
    "no OpenAI key",
  );

  // With key -> passes defaults and per-item overrides
  const engine = openaiTts(voice, withKey, () => ({
    voice: "alloy",
    model: "tts-1",
  }));
  assertEquals(engine.id, "openai");
  await engine.speak("Default opts", { rate: 1.1 });
  await engine.speak("Override opts", {
    openaiVoice: "coral",
    openaiModel: "gpt-4o-mini-tts",
    rate: 0.95,
    instructions: "Be concise.",
  });
  assertEquals(calls, [
    ["Default opts", { voice: "alloy", model: "tts-1", speed: 1.1 }],
    [
      "Override opts",
      {
        voice: "coral",
        model: "gpt-4o-mini-tts",
        speed: 0.95,
        instructions: "Be concise.",
      },
    ],
  ]);

  // Error propagates without fallback
  failNext = true;
  await assertRejects(
    () => engine.speak("Boom", {}),
    Error,
    "HTTP 500",
  );

  // With fallback: missing key or API error falls back cleanly
  const fallbackLog: string[] = [];
  const fallback: TtsEngine = {
    id: "system",
    speak: (text) => {
      fallbackLog.push(text);
      return Promise.resolve();
    },
    stop: () => {
      fallbackLog.push("stop");
      return Promise.resolve();
    },
  };
  await openaiTts(voice, noKeys, undefined, fallback).speak("No key", {});
  failNext = true;
  const warn = console.warn;
  console.warn = () => {};
  try {
    await openaiTts(voice, withKey, undefined, fallback).speak("Failed", {});
  } finally {
    console.warn = warn;
  }
  assertEquals(fallbackLog, ["No key", "Failed"]);
});

Deno.test("SpeechQueue & resolveTtsEngineForProfile: per-companion engine routing", async () => {
  const spoken: [string, string, SpeakOptions][] = [];
  const stopped: string[] = [];
  const makeEngine = (id: string): TtsEngine => ({
    id,
    speak: (text, opts) => {
      spoken.push([id, text, opts]);
      return Promise.resolve();
    },
    stop: () => {
      stopped.push(id);
      return Promise.resolve();
    },
  });
  const registry: TtsEngineRegistry = {
    kokoro: makeEngine("kokoro"),
    system: makeEngine("system"),
    openai: makeEngine("openai"),
    deepgram: makeEngine("deepgram"),
  };

  // Profile resolution
  const builtin = resolveVoiceProfile("voice-02");
  const customSys = createCustomVoiceProfile({
    name: "OS Voice",
    provider: "system",
    systemVoiceHint: "Alex",
  });
  assertEquals(
    resolveTtsEngineForProfile(registry, builtin, "kokoro").id,
    "kokoro",
  );
  assertEquals(
    resolveTtsEngineForProfile(registry, builtin, "openai").id,
    "openai",
  );
  assertEquals(
    resolveTtsEngineForProfile(registry, customSys, "kokoro").id,
    "system",
  );
  assertEquals(
    resolveTtsEngineForProfile(registry, "deepgram", "kokoro").id,
    "deepgram",
  );

  // Queue routes each item to its overridden engine without changing global default
  const queue = new SpeechQueue({
    engine: () => registry.kokoro,
    engineFor: (override) =>
      resolveTtsEngineForProfile(registry, override, "kokoro"),
    options: () => ({ rate: 1, volume: 1 }),
  });
  queue.say("Local companion", "answer", undefined, {
    engine: "kokoro",
    kokoroVoice: "af_heart",
  });
  queue.say("Cloud companion", "answer", undefined, {
    engine: "openai",
    openaiVoice: "coral",
    instructions: "Be warm.",
  });
  queue.say("Default item");
  await new Promise((r) => setTimeout(r, 10));

  assertEquals(spoken.map(([id, text]) => [id, text]), [
    ["kokoro", "Local companion"],
    ["openai", "Cloud companion"],
    ["kokoro", "Default item"],
  ]);
  assertEquals(spoken[1][2].openaiVoice, "coral");
  assertEquals(stopped, []);
});

Deno.test("voice settings: OpenAI engine, cloud flag, custom voices round-trip & sameVoice", () => {
  assert(TTS_ENGINES.includes("openai"));
  assert(CLOUD_SERVICES.includes("openai"));
  assert(isCloudEngine("openai"));
  assertEquals(cloudKeyName("openai"), "voice.openai.apiKey");
  assertEquals(DEFAULT_VOICE.openaiVoice, "nova");
  assertEquals(DEFAULT_VOICE.openaiModel, "gpt-4o-mini-tts");
  assertEquals(DEFAULT_VOICE.customVoices, []);

  const custom = createCustomVoiceProfile({
    name: "Custom Coral",
    provider: "openai",
    openaiVoice: "coral",
    openaiModel: "gpt-4o-mini-tts",
    rate: 1.05,
    instructions: "Warm and brisk.",
  });

  const s1 = sanitizeVoice({
    ttsEngine: "openai",
    openaiVoice: "sage",
    openaiModel: "tts-1-hd",
    customVoices: [custom],
  });
  assertEquals(s1.ttsEngine, "openai");
  assertEquals(s1.openaiVoice, "sage");
  assertEquals(s1.openaiModel, "tts-1-hd");
  assertEquals(s1.customVoices, [custom]);

  // Invalid openaiVoice / openaiModel are ignored
  const bad = sanitizeVoice({
    openaiVoice: "not-a-voice",
    openaiModel: "not-a-model",
    customVoices: "not-an-array",
  });
  assertEquals(bad.openaiVoice, DEFAULT_VOICE.openaiVoice);
  assertEquals(bad.openaiModel, DEFAULT_VOICE.openaiModel);
  assertEquals(bad.customVoices, []);

  // sameVoice compares customVoices structurally
  const s1Clone = sanitizeSettings(JSON.parse(JSON.stringify({ voice: s1 })))
    .voice;
  assert(sameVoice(s1, s1Clone));
  assert(!sameVoice(s1, { ...s1, customVoices: [] }));
});

Deno.test("desktop voice extension & demo backend: OpenAI key management and openaiSpeak validation", async () => {
  // Demo backend supports OpenAI keys and rejects openaiSpeak with desktop-only error
  const demoStore = memorySecureStore();
  const demo = createDemoVoice(demoVoiceScript(), demoStore);
  const keys = backendKeys(demo);
  assertEquals(await demo.keyStatus(), {
    deepgram: false,
    elevenlabs: false,
    openai: false,
  });
  await keys.set("openai", "  sk-test-123  ");
  assertEquals(demoStore.items.get("voice.openai.apiKey"), "sk-test-123");
  assertEquals(await keys.has("openai"), true);
  await assertRejects(
    () => demo.openaiSpeak("hi", { voice: "nova" }),
    Error,
    "desktop app",
  );
  await keys.remove("openai");
  assertEquals(await keys.has("openai"), false);

  // Desktop voice extension rejects openaiSpeak without saved key before touching network/lib
  const extStore = memorySecureStore();
  const fake = fakeExtensionHost();
  voiceExtension.setup!({
    ...fake.host,
    secureStore: extStore,
  } as DesktopExtensionHost);

  await assertRejects(
    () => voiceExtension.methods.openaiSpeak.handler({ text: "hello" }),
    Error,
    "no OpenAI key (Settings → Voice)",
  );

  // Schema validation for openaiSpeak and OpenAI keySet/keyClear
  const { ok, bad } = schemaTesters(voiceExtension);
  ok("keySet", { service: "openai", key: "sk-test" });
  ok("keyClear", { service: "openai" });
  assertEquals(
    ok("openaiSpeak", {
      text: "Hello swarm",
      voice: "coral",
      model: "gpt-4o-mini-tts",
      speed: 1.25,
      instructions: "Warm and clear.",
    }),
    {
      text: "Hello swarm",
      voice: "coral",
      model: "gpt-4o-mini-tts",
      speed: 1.25,
      instructions: "Warm and clear.",
    },
  );
  bad("openaiSpeak", { text: "" }, ["text"]);
  bad("openaiSpeak", { text: "hi", speed: "fast" }, ["speed"]);
});
