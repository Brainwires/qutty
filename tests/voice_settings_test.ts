// Settings → Voice (lib/voice/settings.ts) through the workspace store, and the hold-to-talk key
// (lib/workspace/keys.ts): always the app's Mod+Shift space, never a workspace shortcut, never a
// key the terminal receives — and the hold-to-dictate key, picked from the same choices, off by
// default and never the push-to-talk key.

import { assert, assertEquals } from "@std/assert";
import {
  DEFAULT_VOICE,
  isCloudEngine,
  migrateStoredVoice,
  PTT_KEYS,
  sanitizeVoice,
} from "../lib/voice/settings.ts";
import {
  DEFAULT_SETTINGS,
  initialState,
  reduce,
  sanitizeSettings,
} from "../lib/workspace/store.ts";
import {
  commandForKey,
  dictateKeyAvailable,
  isPushToTalk,
  isPushToTalkRelease,
  isTalkKey,
  type KeyLike,
  pttAvailable,
} from "../lib/workspace/keys.ts";

Deno.test("voice settings: defaults are local and quiet", () => {
  assertEquals(DEFAULT_SETTINGS.voice, DEFAULT_VOICE);
  assertEquals(DEFAULT_VOICE.sttEngine, "local");
  // The on-device voice (the OS's stands in until its model is downloaded).
  assertEquals(DEFAULT_VOICE.ttsEngine, "kokoro");
  assertEquals(DEFAULT_VOICE.kokoroVoice, "");
  assertEquals(DEFAULT_VOICE.speakAnswers, false);
  assertEquals(DEFAULT_VOICE.review, true);
  assertEquals(DEFAULT_VOICE.pttKey, "Mod+Shift+K");
  assert(!pttAvailable("Mod+Shift+M", "mac"));
  assert(pttAvailable("Mod+Shift+M", "other"));
  assert(pttAvailable("Mod+Shift+K", "mac"));
  assert(pttAvailable("Mod+Shift+D", "mac"));
  assert(!isCloudEngine(DEFAULT_VOICE.sttEngine));
  assert(!isCloudEngine(DEFAULT_VOICE.ttsEngine));
  assert(isCloudEngine("deepgram") && isCloudEngine("elevenlabs"));
});

Deno.test("voice settings: each field checked, junk ignored", () => {
  const s = sanitizeVoice({
    speakAnswers: true,
    ttsEngine: "deepgram",
    sttEngine: "web",
    voice: "Samantha",
    rate: 9,
    volume: -1,
    pttKey: "Mod+Shift+Space",
    alertBuildFailed: true,
    review: "yes",
    dictate: 1,
  });
  assertEquals(s, {
    ...DEFAULT_VOICE,
    speakAnswers: true,
    ttsEngine: "deepgram",
    sttEngine: "web",
    voice: "Samantha",
    rate: 2,
    volume: 0,
    pttKey: "Mod+Shift+Space",
    alertBuildFailed: true,
  });
  assertEquals(
    sanitizeVoice({ ttsEngine: "festival", sttEngine: "siri", pttKey: "F5" }),
    DEFAULT_VOICE,
  );
  assertEquals(sanitizeVoice({ voice: "x".repeat(200) }).voice, "");
  // The Kokoro voice is an id, kept apart from the OS voice's name.
  const k = sanitizeVoice({ kokoroVoice: "bm_george", voice: "Samantha" });
  assertEquals([k.kokoroVoice, k.voice], ["bm_george", "Samantha"]);
  for (const bad of ["Heart!", "../x", "a".repeat(65), 7, null]) {
    assertEquals(sanitizeVoice({ kokoroVoice: bad }).kokoroVoice, "");
  }
  assertEquals(sanitizeVoice({ ttsEngine: "system" }).ttsEngine, "system");
  assertEquals(sanitizeVoice(null), DEFAULT_VOICE);
});

Deno.test("voice settings: the store patches, persists and skips no-ops", () => {
  const s0 = initialState();
  const s1 = reduce(s0, { type: "setVoice", patch: { speakAnswers: true } });
  assertEquals(s1.settings.voice.speakAnswers, true);
  assert(
    reduce(s1, { type: "setVoice", patch: { speakAnswers: true } }) === s1,
  );
  assert(reduce(s1, { type: "setVoice", patch: { rate: Number.NaN } }) === s1);
  const saved = JSON.parse(JSON.stringify(s1.settings));
  assertEquals(sanitizeSettings(saved).voice.speakAnswers, true);
  // Old saved settings (before Voice) get the defaults.
  const { voice: _gone, ...old } = saved;
  assertEquals(sanitizeSettings(old).voice, DEFAULT_VOICE);
});

Deno.test("voice settings: settings saved before the on-device voice get it as the default", () => {
  // Saved by a version without Kokoro: no `kokoroVoice`, the old default engine.
  const { kokoroVoice: _new, ...before } = {
    ...DEFAULT_VOICE,
    ttsEngine: "system" as const,
    voice: "Samantha",
    speakAnswers: true,
  };
  assertEquals(migrateStoredVoice(before), { ...before, ttsEngine: "kokoro" });
  const loaded = sanitizeSettings({ voice: before }).voice;
  assertEquals(loaded.ttsEngine, "kokoro");
  // What they had picked for the OS voice is kept: it speaks until the model is downloaded.
  assertEquals([loaded.voice, loaded.speakAnswers], ["Samantha", true]);
  // A cloud engine saved then stays.
  assertEquals(
    sanitizeSettings({ voice: { ...before, ttsEngine: "deepgram" } }).voice
      .ttsEngine,
    "deepgram",
  );
  // Saved since (it has `kokoroVoice`): `system` is a choice, and survives every reload.
  const chosen = reduce(initialState(), {
    type: "setVoice",
    patch: { ttsEngine: "system" },
  }).settings;
  assertEquals(chosen.voice.ttsEngine, "system");
  const again = sanitizeSettings(JSON.parse(JSON.stringify(chosen)));
  assertEquals(again.voice.ttsEngine, "system");
  assertEquals(migrateStoredVoice(null), null);
  assertEquals(migrateStoredVoice("junk"), "junk");
});

const key = (code: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: code.replace(/^Key/, "").toLowerCase(),
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

Deno.test("push-to-talk key: Mod+Shift only, per platform", () => {
  const macDown = key("KeyK", { metaKey: true, shiftKey: true });
  assert(isPushToTalk(macDown, "Mod+Shift+K", "mac"));
  assert(!isPushToTalk(macDown, "Mod+Shift+K", "other"));
  assert(!isPushToTalk(macDown, "Mod+Shift+D", "mac"));
  assert(!isPushToTalk(macDown, "off", "mac"));
  // Mod+Shift+M is kept off macOS (⌘M minimizes windows) and allowed on other platforms.
  assert(
    !isPushToTalk(
      key("KeyM", { metaKey: true, shiftKey: true }),
      "Mod+Shift+M",
      "mac",
    ),
  );
  assert(
    isPushToTalk(
      key("KeyM", { ctrlKey: true, shiftKey: true }),
      "Mod+Shift+M",
      "other",
    ),
  );
  // Without Shift, or with Alt, it is the terminal's (or another shortcut's).
  assert(!isPushToTalk(key("KeyK", { metaKey: true }), "Mod+Shift+K", "mac"));
  assert(
    !isPushToTalk(
      key("KeyK", { metaKey: true, shiftKey: true, altKey: true }),
      "Mod+Shift+K",
      "mac",
    ),
  );
  // Space only on macOS: Ctrl+Shift+Space reaches a terminal as NUL elsewhere.
  assert(pttAvailable("Mod+Shift+Space", "mac"));
  assert(!pttAvailable("Mod+Shift+Space", "other"));
  assert(
    !isPushToTalk(
      key("Space", { ctrlKey: true, shiftKey: true }),
      "Mod+Shift+Space",
      "other",
    ),
  );
  // Letting go of the key, Shift or the modifier ends the hold.
  assert(isPushToTalkRelease({ key: "k", code: "KeyK" }, "Mod+Shift+K", "mac"));
  assert(
    isPushToTalkRelease(
      { key: "Shift", code: "ShiftLeft" },
      "Mod+Shift+K",
      "mac",
    ),
  );
  assert(
    isPushToTalkRelease(
      { key: "Meta", code: "MetaLeft" },
      "Mod+Shift+K",
      "mac",
    ),
  );
  assert(
    !isPushToTalkRelease({ key: "a", code: "KeyA" }, "Mod+Shift+K", "mac"),
  );
});

Deno.test("push-to-talk key: no choice is a workspace shortcut", () => {
  for (const platform of ["mac", "other"] as const) {
    for (const k of PTT_KEYS) {
      if (!pttAvailable(k, platform)) continue;
      const code = k === "Mod+Shift+Space" ? "Space" : `Key${k.at(-1)}`;
      const e = key(code, {
        shiftKey: true,
        ...(platform === "mac" ? { metaKey: true } : { ctrlKey: true }),
      });
      assert(isPushToTalk(e, k, platform), `${k} on ${platform}`);
      assertEquals(commandForKey(e, platform), null, `${k} on ${platform}`);
    }
  }
});

Deno.test("dictate key: active by default with first-use confirmation; junk and clash with push-to-talk fall back", () => {
  assertEquals(DEFAULT_VOICE.dictateKey, "Mod+Shift+D");
  assertEquals(DEFAULT_VOICE.dictateConfirmed, false);
  // Saved before the field existed.
  const { dictateKey: _gone, ...old } = {
    ...DEFAULT_VOICE,
    pttKey: "Mod+Shift+K",
  };
  assertEquals(sanitizeVoice(old), {
    ...DEFAULT_VOICE,
    pttKey: "Mod+Shift+K",
    dictateKey: "Mod+Shift+D",
    dictateConfirmed: false,
  });
  const picked = sanitizeVoice({ dictateKey: "Mod+Shift+Space" });
  assertEquals(picked.dictateKey, "Mod+Shift+Space");
  assertEquals(picked.dictateConfirmed, true);
  assertEquals(sanitizeVoice({ dictateKey: "F9" }).dictateKey, "Mod+Shift+D");
  assertEquals(sanitizeVoice({ dictateKey: 3 }).dictateKey, "Mod+Shift+D");
  // Never the push-to-talk key: push-to-talk keeps it.
  assertEquals(sanitizeVoice({ dictateKey: "Mod+Shift+K" }).dictateKey, "off");
  const both = sanitizeVoice({ pttKey: "off", dictateKey: "Mod+Shift+K" });
  assertEquals([both.pttKey, both.dictateKey], ["off", "Mod+Shift+K"]);
  const moved = sanitizeVoice({ pttKey: "Mod+Shift+D" }, {
    ...DEFAULT_VOICE,
    dictateKey: "Mod+Shift+D",
  });
  assertEquals([moved.pttKey, moved.dictateKey], ["Mod+Shift+D", "off"]);
  // Through the store, persisted and read back.
  const s1 = reduce(initialState(), {
    type: "setVoice",
    patch: { dictateKey: "Mod+Shift+Space" },
  });
  const saved = JSON.parse(JSON.stringify(s1.settings));
  assertEquals(sanitizeSettings(saved).voice.dictateKey, "Mod+Shift+Space");
  assertEquals(sanitizeSettings(saved).voice.dictateConfirmed, true);
});

Deno.test("dictate key: detected like push-to-talk, never when it clashes or is off", () => {
  const macK = key("KeyK", { metaKey: true, shiftKey: true });
  const macD = key("KeyD", { metaKey: true, shiftKey: true });
  assert(dictateKeyAvailable("Mod+Shift+D", "Mod+Shift+K", "mac"));
  assert(!dictateKeyAvailable("Mod+Shift+K", "Mod+Shift+K", "mac"));
  assert(!dictateKeyAvailable("off", "Mod+Shift+K", "mac"));
  assert(!dictateKeyAvailable("Mod+Shift+Space", "off", "other"));
  assert(dictateKeyAvailable("Mod+Shift+M", "off", "other"));
  assert(!dictateKeyAvailable("Mod+Shift+M", "off", "mac"));
  // Both talk keys are declined by xterm; any other key is not.
  const voice = {
    pttKey: "Mod+Shift+K" as const,
    dictateKey: "Mod+Shift+D" as const,
  };
  assert(isTalkKey(macK, voice, "mac"));
  assert(isTalkKey(macD, voice, "mac"));
  assert(
    !isTalkKey(key("KeyJ", { metaKey: true, shiftKey: true }), voice, "mac"),
  );
  assert(!isTalkKey(macD, { ...voice, dictateKey: "off" }, "mac"));
  assert(
    isTalkKey(
      key("KeyD", { ctrlKey: true, shiftKey: true }),
      voice,
      "other",
    ),
  );
  // Its release is push-to-talk's: its own key, Shift or the modifier.
  assert(isPushToTalkRelease({ key: "d", code: "KeyD" }, "Mod+Shift+D", "mac"));
  assert(
    !isPushToTalkRelease({ key: "m", code: "KeyM" }, "Mod+Shift+D", "mac"),
  );
});
