// The voice layer against the demo backend, with fake engines (lib/voice/client.ts
// `createDemoVoice`: scripted transcripts, no microphone; a timed TTS that records what it says):
// the mic button's hold / latch states, the listening pulse (the fake's level), the hold-to-talk
// key (never reaching the terminal), the transcript review (Send / Edit / Cancel), dictate mode,
// spoken answers and barge-in, the Summarize button, the buttons' contrast in a dark and a light
// theme, spoken event alerts, Settings → Voice, and the hold-to-dictate key (with the companion
// off: typed into the focused terminal, the tile's mic
// badge; on a web tile whose cross-origin page can't take text, the note saying so; with the
// companion shown and review on, the review box aimed at the tile).

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { type App, serveWebPages, suite, waitFor } from "./harness.ts";
import { hover, modClick } from "./link_helpers.ts";
import { tileSel } from "./ssh_helpers.ts";
import { launchAgent } from "./agent_helpers.ts";
import { SETTINGS_STORAGE_KEY } from "../../lib/workspace/store.ts";
import type { VoiceSettings } from "../../lib/voice/settings.ts";
import type { DemoVoiceScript } from "../../lib/voice/client.ts";

const OVERLAY = "[data-testid=companion-overlay]";
const MIC = "[data-testid=companion-mic]";
const REVIEW = "[data-testid=voice-review]";
const BUBBLE_TEXT = "[data-testid=companion-bubble-text]";
const COMPANION = `${OVERLAY} svg.companion-avatar`;
const MOUTH = `${COMPANION} .companion-mouth`;

/** Settings → Voice as given (persisted, then the page reloaded). */
async function withVoice(app: App, patch: Partial<VoiceSettings>) {
  const settings = await app.settings();
  settings.voice = { ...settings.voice, ...patch };
  await app.eval(
    (k: string, v: string) => localStorage.setItem(k, v),
    SETTINGS_STORAGE_KEY,
    JSON.stringify(settings),
  );
  await app.reload();
  await waitFor(() => app.exists(MIC), 3000, "the mic button");
}

/** Settings as patched (persisted, then the page reloaded), with no wait for the mic button. */
async function withSettings(
  app: App,
  voice: Partial<VoiceSettings>,
  companionMode: "window" | "off",
) {
  const settings = await app.settings();
  settings.voice = { ...settings.voice, ...voice };
  settings.companion = { ...settings.companion, mode: companionMode };
  await app.eval(
    (k: string, v: string) => localStorage.setItem(k, v),
    SETTINGS_STORAGE_KEY,
    JSON.stringify(settings),
  );
  await app.reload();
}

const DICTATING = "[data-testid=tile-dictating]";
const NOTE = "[data-testid=dictation-note]";

/**
 * Hold Mod+Shift+`letter` (the hold-to-dictate key here) until the focused tile's mic badge shows,
 * a moment more (a hold, not the short tap that latches), then let go.
 */
async function holdDictateKey(app: App, letter = "K", id?: string) {
  const kb = app.page.keyboard;
  await kb.down(app.mod);
  await kb.down("Shift");
  await kb.down(`Key${letter}` as never);
  const badge = id ? `${tileSel(id)} ${DICTATING}` : DICTATING;
  await waitFor(
    async () => await app.attr(badge, "data-phase") === "listening",
    2000,
    "the dictating badge, listening",
  );
  await new Promise((r) => setTimeout(r, 400));
  await kb.up(`Key${letter}` as never);
  await kb.up("Shift");
  await kb.up(app.mod);
}

/** The demo's voice script (`window.__e2eVoice`). */
function script(app: App): Promise<DemoVoiceScript> {
  return app.eval(() =>
    (globalThis as unknown as { __e2eVoice: DemoVoiceScript }).__e2eVoice
  );
}

/** The next capture returns `text`. */
function willHear(app: App, text: string, msPerChar?: number) {
  return app.eval(
    (t: string, ms: number | null) => {
      const s = (globalThis as unknown as { __e2eVoice: DemoVoiceScript })
        .__e2eVoice;
      s.transcripts.push(t);
      if (ms !== null) s.msPerChar = ms;
    },
    text,
    msPerChar ?? null,
  );
}

async function center(app: App, selector: string) {
  return await app.eval((s: string) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector);
}

/** The companion's listening pulse (`--companion-listen` on the avatar, 0–1). */
async function listenLevel(app: App): Promise<number> {
  return Number(
    await app.eval(
      (s: string) =>
        document.querySelector<SVGElement>(s)?.style.getPropertyValue(
          "--companion-listen",
        ) || "0",
      COMPANION,
    ),
  );
}

/** Hold the mic button for `ms`. */
async function holdMic(app: App, ms = 500) {
  const { x, y } = await center(app, MIC);
  await app.page.mouse.move(x, y);
  await app.page.mouse.down();
  await waitFor(
    async () => await app.attr(MIC, "data-phase") === "listening",
    2000,
    "listening",
  );
  await new Promise((r) => setTimeout(r, ms));
  await app.page.mouse.up();
}

/**
 * A computed colour (`rgb(…)`, `rgba(…)`, or `color(srgb r g b)` for a `color-mix()`) as 0–255
 * channels; an alpha below 1 fails, as nothing here is drawn translucent.
 */
function channels(css: string): [number, number, number] {
  const srgb =
    /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.]+))?\)$/
      .exec(css);
  if (srgb) {
    assert(srgb[4] === undefined || Number(srgb[4]) === 1, `opaque: ${css}`);
    return [1, 2, 3].map((i) => Number(srgb[i]) * 255) as [
      number,
      number,
      number,
    ];
  }
  const rgb = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(
    css,
  );
  assert(rgb, `a colour: ${css}`);
  assert(rgb[4] === undefined || Number(rgb[4]) === 1, `opaque: ${css}`);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
}

/** WCAG 2 contrast ratio between two computed colours. */
function contrastOf(a: string, b: string): number {
  const lum = (css: string) => {
    const [r, g, bl] = channels(css).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function bubbleText(app: App, includes: string, ms = 5000) {
  return waitFor(
    async () => {
      const t = await app.eval(
        (s: string) => document.querySelector(s)?.textContent ?? "",
        BUBBLE_TEXT,
      );
      return t.includes(includes) ? t : null;
    },
    ms,
    `the bubble saying ${includes}`,
  );
}

suite("voice", (test) => {
  test("hold the mic: listening, then the transcript waits for review; Send asks the companion", async (app) => {
    await waitFor(() => app.exists(MIC), 3000, "the mic button");
    assertEquals(await app.attr(MIC, "data-phase"), "idle");
    await willHear(app, "What is in tile 1?");
    await holdMic(app);
    await waitFor(() => app.exists(REVIEW), 3000, "the review box");
    assertEquals(await app.attr(REVIEW, "data-target"), "companion");
    assertEquals(
      await app.eval(
        () =>
          document.querySelector<HTMLInputElement>(
            "[data-testid=voice-review-text]",
          )!.value,
      ),
      "What is in tile 1?",
    );
    assertEquals((await script(app)).starts, ["local"]);
    await app.click("[data-testid=voice-review-send]");
    await bubbleText(app, "Tile 1 is");
    assert(!(await app.exists(REVIEW)));
  });

  test("review: Edit changes what is sent; Cancel sends nothing", async (app) => {
    await waitFor(() => app.exists(MIC), 3000, "the mic button");
    await willHear(app, "what is in tile 7");
    await holdMic(app);
    await waitFor(() => app.exists(REVIEW), 3000, "the review box");
    await app.click("[data-testid=voice-review-edit]");
    await app.eval(() => {
      const i = document.querySelector<HTMLInputElement>(
        "[data-testid=voice-review-text]",
      )!;
      i.select();
    });
    await app.page.keyboard.type("what is in tile 1");
    await app.click("[data-testid=voice-review-send]");
    await bubbleText(app, "Tile 1 is");

    await willHear(app, "never mind");
    await holdMic(app);
    await waitFor(() => app.exists(REVIEW), 3000, "the review box");
    await app.click("[data-testid=voice-review-cancel]");
    assert(!(await app.exists(REVIEW)));
    await new Promise((r) => setTimeout(r, 400));
    const text = await app.eval(
      (s: string) => document.querySelector(s)?.textContent ?? "",
      BUBBLE_TEXT,
    );
    assert(!text.includes("never mind"), text);
  });

  test("listening: the companion's head pulses with the microphone's level, and settles once the mic is let go", async (app) => {
    await waitFor(() => app.exists(MIC), 3000, "the mic button");
    assertEquals(await listenLevel(app), 0, "still before listening");
    await willHear(app, "a pulse");
    const { x, y } = await center(app, MIC);
    await app.page.mouse.move(x, y);
    await app.page.mouse.down();
    // The demo's fake level arrives about 20 times a second, and moves.
    const seen = new Set<number>();
    await waitFor(
      async () => {
        const level = await listenLevel(app);
        if (level > 0) seen.add(level);
        return seen.size >= 3;
      },
      3000,
      "the pulse following the level",
    );
    assert([...seen].every((l) => l > 0 && l <= 1), String([...seen]));
    // Held long enough to be a hold, not the short click that latches.
    await new Promise((r) => setTimeout(r, 500));
    await app.page.mouse.up();
    await waitFor(() => app.exists(REVIEW), 3000, "the review box");
    await waitFor(
      async () => (await listenLevel(app)) === 0,
      2000,
      "the pulse settled",
    );
    assert(await app.attr(COMPANION, "data-voice") !== "listening");
  });

  test("a short click latches listening; the next click stops", async (app) => {
    await waitFor(() => app.exists(MIC), 3000, "the mic button");
    await willHear(app, "latched words");
    await app.click(MIC);
    await waitFor(
      async () => await app.attr(MIC, "data-latched") === "true",
      2000,
      "latched",
    );
    assertEquals(await app.attr(MIC, "data-phase"), "listening");
    assertEquals(await app.attr(OVERLAY, "data-voice"), "listening");
    assertEquals(await app.attr(COMPANION, "data-voice"), "listening");
    // The listening mic pulses (App.click waits for stillness): click its centre.
    const { x, y } = await center(app, MIC);
    await app.clickAt(x, y);
    await waitFor(() => app.exists(REVIEW), 3000, "the review box");
  });

  test("the hold-to-talk key listens and never reaches the terminal", async (app) => {
    const id = (await app.focusedId())!;
    await app.focusTerminalInput(id);
    const before = await app.lastLine(id);
    await willHear(app, "from the keyboard");
    const kb = app.page.keyboard;
    await kb.down(app.mod);
    await kb.down("Shift");
    await kb.down("KeyK" as never);
    await waitFor(
      async () => await app.attr(MIC, "data-phase") === "listening",
      2000,
      "listening",
    );
    await new Promise((r) => setTimeout(r, 400));
    await kb.up("KeyK" as never);
    await kb.up("Shift");
    await kb.up(app.mod);
    await waitFor(() => app.exists(REVIEW), 3000, "the review box");
    assertEquals(await app.lastLine(id), before, "nothing typed into the tile");
    await app.click("[data-testid=voice-review-cancel]");
    assert(!(await app.exists(REVIEW)));
  });

  test("dictate mode types the transcript into the focused tile, with no model", async (app) => {
    await withVoice(app, { dictate: true, review: false });
    const id = (await app.focusedId())!;
    await willHear(app, "echo dictated words.");
    await holdMic(app);
    await app.waitForText(id, "echo dictated words");
    // Typed, not run: no Enter.
    assertStringIncludes(await app.lastLine(id), "echo dictated words");
    assertEquals((await script(app)).spoken, []);
  });

  test("answers are read aloud; pressing the mic stops the speech (barge-in)", async (app) => {
    await withVoice(app, { speakAnswers: true, review: false });
    await willHear(app, "What is in tile 1?", 300);
    await holdMic(app);
    await bubbleText(app, "Tile 1 is");
    await waitFor(
      async () => await app.attr(OVERLAY, "data-speaking") === "true",
      5000,
      "speaking",
    );
    assert(await app.exists("[data-testid=companion-stop-speaking]"));
    // The companion speaks: its mouth is the lip-sync shape and moves (steady and open with reduced
    // motion).
    assertEquals(await app.attr(COMPANION, "data-voice"), "speaking");
    const mouths = new Set<string>();
    let opened = false;
    for (let i = 0; i < 8; i++) {
      mouths.add((await app.attr(MOUTH, "d")) ?? "");
      opened ||= ((await app.attr(MOUTH, "class")) ?? "").includes("is-open");
      await new Promise((r) => setTimeout(r, 90));
    }
    assert(opened, "the mouth opens while speaking");
    if (!(await app.exists("[data-testid=app].reduced-motion"))) {
      assert(mouths.size > 1, `the mouth moves: ${[...mouths].join(" | ")}`);
    }
    const spoken = (await script(app)).spoken;
    assertEquals(spoken.length, 1);
    assertStringIncludes(spoken[0], "Tile 1 is");
    // Talking over it stops it.
    await willHear(app, "and tile 2?", 20);
    await holdMic(app, 200);
    await waitFor(
      async () => await app.attr(OVERLAY, "data-speaking") === "false",
      2000,
      "stopped speaking",
    );
    assert((await app.attr(COMPANION, "data-voice")) !== "speaking");
    assert((await script(app)).stops >= 1);
  });

  test("Summarize asks the companion about every tile, and the answer is spoken", async (app) => {
    await withVoice(app, { speakAnswers: true });
    await app.click("[data-testid=companion-summarize]");
    await bubbleText(app, "tile");
    const text = await bubbleText(app, " is ");
    assert(/\d+ tiles?:/.test(text), text);
    await waitFor(
      async () => (await script(app)).spoken.length > 0,
      5000,
      "the summary spoken",
    );
  });

  test("the buttons beside the companion read on their discs, in a dark and a light theme", async (app) => {
    for (const theme of ["sea-glass", "paper"] as const) {
      const settings = await app.settings();
      settings.theme = theme;
      await app.eval(
        (k: string, v: string) => localStorage.setItem(k, v),
        SETTINGS_STORAGE_KEY,
        JSON.stringify(settings),
      );
      await app.reload();
      await waitFor(
        () =>
          app.eval(
            (t: string) =>
              document.documentElement.getAttribute("data-theme") === t,
            theme,
          ),
        3000,
        `theme ${theme}`,
      );
      await waitFor(() => app.exists(MIC), 3000, "the mic button");
      const drawn = await app.eval(() =>
        [
          "[data-testid=companion-mic]",
          "[data-testid=companion-summarize]",
        ].map((s) => {
          const cs = getComputedStyle(document.querySelector(s)!);
          return [cs.color, cs.backgroundColor];
        })
      );
      for (const [fg, bg] of drawn) {
        const r = contrastOf(fg, bg);
        assert(r >= 4.5, `${theme}: ${fg} on ${bg} is ${r.toFixed(2)}:1`);
      }
    }
  });

  test("spoken alerts: an agent finished, a build failed", async (app) => {
    await withVoice(app, { alertFinished: true, alertBuildFailed: true });
    const claude = await launchAgent(app, "claude");
    await app.typeInTerminal(claude, "do something\r");
    await waitFor(
      async () =>
        (await script(app)).spoken.find((s) => s.endsWith("finished.")) ?? null,
      5000,
      "the finished alert",
    );
    await app.typeInTerminal(claude, "/fail build\r");
    const said = await waitFor(
      async () =>
        (await script(app)).spoken.find((s) => s.includes("build failed")) ??
          null,
      5000,
      "the build-failed alert",
    );
    assertStringIncludes(said, "claude");
  });

  test("Settings → Voice: a cloud engine's key is saved out of the page, then push-to-talk uses that engine", async (app) => {
    const KEY = "[data-testid=voice-key-deepgram]";
    await app.openSettings("voice");
    await waitFor(
      () => app.exists("[data-testid=voice-settings]"),
      2000,
      "the section",
    );
    // The cloud engines are offered (no longer greyed out).
    assertEquals(
      await app.eval(() =>
        [
          ...document.querySelectorAll<HTMLOptionElement>(
            "[data-testid=setting-voice-stt] option",
          ),
        ].filter((o) => o.disabled).map((o) => o.value)
      ).then((d) => d.filter((v) => v !== "web")),
      [],
    );
    await app.eval(() => {
      const s = document.querySelector<HTMLSelectElement>(
        "[data-testid=setting-voice-stt]",
      )!;
      s.value = "deepgram";
      s.dispatchEvent(new Event("input", { bubbles: true }));
      s.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await waitFor(
      async () => (await app.attr(KEY, "data-saved")) === "false",
      2000,
      "the Deepgram key row, no key yet",
    );
    assertStringIncludes(
      await app.eval(
        () =>
          document.querySelector("[data-testid=voice-key-deepgram-where]")
            ?.textContent ?? "",
      ),
      "OS keychain",
    );
    const secret = "dg-e2e-secret-42";
    await app.click("[data-testid=voice-key-deepgram-input]");
    await app.page.keyboard.type(secret);
    await app.click("[data-testid=voice-key-deepgram-save]");
    await waitFor(
      async () => (await app.attr(KEY, "data-saved")) === "true",
      2000,
      "the key saved",
    );
    assertEquals(
      await app.eval(
        (k: string) => document.documentElement.outerHTML.includes(k),
        secret,
      ),
      false,
    );
    assertEquals((await app.settings()).voice.sttEngine, "deepgram");

    // Push-to-talk now captures for Deepgram (the page passes only the engine).
    await app.closeSettings();
    await willHear(app, "from the cloud");
    await holdMic(app);
    await waitFor(() => app.exists(REVIEW), 3000, "the review box");
    assertEquals((await script(app)).starts, ["deepgram"]);
    await app.click("[data-testid=voice-review-cancel]");

    // Remove: the row says no key again.
    await app.openSettings("voice");
    await waitFor(
      async () => (await app.attr(KEY, "data-saved")) === "true",
      2000,
      "the row",
    );
    await app.click("[data-testid=voice-key-deepgram-remove]");
    await waitFor(
      async () => (await app.attr(KEY, "data-saved")) === "false",
      2000,
      "the key removed",
    );
  });

  test("Settings → Voice: toggles persist; the engine status shows", async (app) => {
    await app.openSettings("voice");
    await waitFor(
      () => app.exists("[data-testid=voice-settings]"),
      2000,
      "the section",
    );
    await app.click("[data-testid=setting-voice-speak]");
    await waitFor(
      async () => (await app.settings()).voice.speakAnswers,
      2000,
      "speakAnswers saved",
    );
    await app.click("[data-testid=setting-voice-dictate]");
    await waitFor(
      async () => (await app.settings()).voice.dictate,
      2000,
      "dictate saved",
    );
    const lib = await waitFor(
      () =>
        app.eval(() =>
          document.querySelector("[data-testid=voice-lib-status]")
            ?.textContent ?? null
        ),
      3000,
      "the library status",
    );
    assertStringIncludes(lib, "demo");
    const keys = await app.eval(() =>
      [
        ...document.querySelectorAll<HTMLOptionElement>(
          "[data-testid=setting-voice-ptt] option",
        ),
      ].map((o) => o.value)
    );
    assertEquals(
      keys,
      app.platform === "mac"
        ? ["Mod+Shift+K", "Mod+Shift+D", "Mod+Shift+Space", "off"]
        : ["Mod+Shift+K", "Mod+Shift+D", "Mod+Shift+M", "off"],
    );
    // Push-to-talk off: the key no longer listens.
    await app.eval(() => {
      const s = document.querySelector<HTMLSelectElement>(
        "[data-testid=setting-voice-ptt]",
      )!;
      s.value = "off";
      s.dispatchEvent(new Event("input", { bubbles: true }));
      s.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await waitFor(
      async () => (await app.settings()).voice.pttKey === "off",
      2000,
      "ptt off saved",
    );
  });

  test("hold-to-dictate with the companion off: the badge shows, the transcript is typed, no Enter", async (app) => {
    // Review is on, but with no the companion to hold the review box the dictation is typed at
    // once.
    await withSettings(
      app,
      { dictateKey: "Mod+Shift+D", dictateConfirmed: true, review: true },
      "off",
    );
    assert(!(await app.exists(OVERLAY)), "no companion");
    const id = (await app.focusedId())!;
    await app.focusTerminalInput(id);
    await willHear(app, "echo held dictation.");
    await holdDictateKey(app, "D", id);
    await app.waitForText(id, "echo held dictation");
    // Typed, not run, one line, and the key itself never reached the terminal.
    assert(
      (await app.lastLine(id)).trimEnd().endsWith("echo held dictation"),
      await app.lastLine(id),
    );
    await waitFor(
      async () => !(await app.exists(DICTATING)),
      2000,
      "the badge gone",
    );
    assert(!(await app.exists(NOTE)));
    assertEquals((await script(app)).starts, ["local"]);
    // The push-to-talk key stays the companion's: with the companion off it does nothing.
    const kb = app.page.keyboard;
    await kb.down(app.mod);
    await kb.down("Shift");
    await kb.down("KeyK" as never);
    await kb.up("KeyK" as never);
    await kb.up("Shift");
    await kb.up(app.mod);
    await new Promise((r) => setTimeout(r, 300));
    assertEquals((await script(app)).starts, ["local"]);
  });

  test("hold-to-dictate on a web tile: its cross-origin page can't take text, and a note says so", async (app) => {
    await withSettings(
      app,
      { dictateKey: "Mod+Shift+D", dictateConfirmed: true, review: false },
      "off",
    );
    const pages = await serveWebPages();
    try {
      const term = (await app.focusedId())!;
      const url = `${pages.origin}/a`;
      await app.run(term, `echo ${url}`);
      await app.settle();
      await hover(app, term, url, url);
      await modClick(app, term, url);
      const web = await waitFor(
        () =>
          app.eval(() =>
            document.querySelector<HTMLElement>(
              "[data-testid=tile][data-web=true][data-focused=true]",
            )?.dataset.id ?? null
          ),
        5000,
        "the focused web tile",
      );
      await waitFor(
        async () =>
          (await app.attr(
            `${tileSel(web)} [data-testid=web-body]`,
            "data-load",
          )) ===
            "complete",
        5000,
        "the page loaded",
      );
      await willHear(app, "hello page");
      await holdDictateKey(app, "D", web);
      const note = await waitFor(
        () =>
          app.eval(
            (s: string) => document.querySelector(s)?.textContent ?? null,
            NOTE,
          ),
        3000,
        "the note",
      );
      assertStringIncludes(note, "Can't type into this page");
      // It fades out on its own (its animation's end removes it).
      await waitFor(
        async () => !(await app.exists(NOTE)),
        6000,
        "the note gone",
      );
      assert(!(await app.lastLine(term)).includes("hello page"));
    } finally {
      await pages.close();
    }
  });

  test("hold-to-dictate with the companion shown and review on: the review box is aimed at the tile", async (app) => {
    await withVoice(app, {
      dictateKey: "Mod+Shift+D",
      dictateConfirmed: true,
      review: true,
    });
    const id = (await app.focusedId())!;
    await app.focusTerminalInput(id);
    await willHear(app, "echo reviewed dictation");
    await holdDictateKey(app, "D", id);
    await waitFor(() => app.exists(REVIEW), 3000, "the review box");
    assertEquals(await app.attr(REVIEW, "data-target"), "dictate");
    await app.click("[data-testid=voice-review-send]");
    await app.waitForText(id, "echo reviewed dictation");
  });

  test("Settings → Voice: the dictate key defaults to Mod+Shift+D, prompts on first use, and never clashes with hold-to-talk", async (app) => {
    // First-use confirmation prompt appears before recording when dictateConfirmed is false.
    const kb = app.page.keyboard;
    await kb.down(app.mod);
    await kb.down("Shift");
    await kb.down("KeyD" as never);
    await kb.up("KeyD" as never);
    await kb.up("Shift");
    await kb.up(app.mod);
    await waitFor(
      () => app.exists("[data-testid=dictate-first-use-modal]"),
      2000,
      "first-use dictation prompt",
    );
    assertEquals((await app.settings()).voice.dictateConfirmed, false);
    await app.click("[data-testid=dictate-consent-allow]");
    await waitFor(
      async () => (await app.settings()).voice.dictateConfirmed === true,
      2000,
      "dictation confirmed",
    );

    await app.openSettings("voice");
    await waitFor(
      () => app.exists("[data-testid=voice-settings]"),
      2000,
      "the section",
    );
    const options = (testid: string) =>
      app.eval((t: string) =>
        [
          ...document.querySelectorAll<HTMLOptionElement>(
            `[data-testid=${t}] option`,
          ),
        ].map((o) => ({ value: o.value, disabled: o.disabled })), testid);
    assertEquals(
      await app.eval(() =>
        document.querySelector<HTMLSelectElement>(
          "[data-testid=setting-voice-dictate-key]",
        )!.value
      ),
      "Mod+Shift+D",
    );
    // The hold-to-talk key (⌘⇧K / Ctrl+Shift+K) is greyed out in the dictate list.
    const dictate = await options("setting-voice-dictate-key");
    assertEquals(
      dictate.filter((o) => o.disabled).map((o) => o.value),
      ["Mod+Shift+K"],
    );
    // And the dictate key (⌘⇧D / Ctrl+Shift+D) is greyed out in the hold-to-talk list.
    await waitFor(
      async () =>
        (await options("setting-voice-ptt")).filter((o) => o.disabled).map((
          o,
        ) => o.value).join() === "Mod+Shift+D",
      2000,
      "the dictate key greyed out in the hold-to-talk list",
    );
    await app.eval(() => {
      const s = document.querySelector<HTMLSelectElement>(
        "[data-testid=setting-voice-dictate-key]",
      )!;
      s.value = "off";
      s.dispatchEvent(new Event("input", { bubbles: true }));
      s.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await waitFor(
      async () => (await app.settings()).voice.dictateKey === "off",
      2000,
      "the dictate key saved",
    );
  });

  test("Settings → Voice: the OS voices by language, best first; all languages, characters, preview, the hint", async (app) => {
    // A voice saved by name (before ids were stored) moves over to its id.
    await withVoice(app, { voice: "Samantha" });
    await stubVoices(app, OS_VOICES);
    await app.openSettings("voice");
    const SELECT = "[data-testid=setting-voice-voice]";
    await waitFor(() => app.exists(`${SELECT} optgroup`), 3000, "the voices");
    await waitFor(
      async () =>
        (await app.settings()).voice.voice ===
          "com.apple.voice.compact.en-US.Samantha",
      2000,
      "the voice saved by its id",
    );
    assertEquals(
      await voiceGroups(app),
      [
        ["English (United States)", [
          "Zoe — Premium · US English",
          "Evan — Enhanced · US English",
          "Fred — Standard · US English",
          "Samantha — Standard · US English",
        ]],
        ["English (United Kingdom)", ["Daniel — Standard · UK English"]],
      ],
    );
    assertEquals(
      await app.eval(
        (s: string) => document.querySelector<HTMLSelectElement>(s)!.value,
        SELECT,
      ),
      "com.apple.voice.compact.en-US.Samantha",
    );
    // A Premium voice speaks English: no hint.
    assert(!(await app.exists("[data-testid=setting-voice-hint]")));

    // Every language, then the character voices (one group per language).
    await app.click("[data-testid=setting-voice-all-languages]");
    await app.click("[data-testid=setting-voice-characters]");
    await waitFor(
      async () =>
        (await voiceGroups(app)).map((g) => g[0]).join(" / ") ===
          "English (United States) / English (United Kingdom) / German / " +
            "Character voices · English / Character voices · German",
      2000,
      "all languages and the character voices",
    );

    // Pick a voice: saved by its id; ▶ says a line in it, cutting off what is being said.
    await app.eval((s: string) => {
      const el = document.querySelector<HTMLSelectElement>(s)!;
      el.value = "com.apple.voice.premium.en-US.Zoe";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, SELECT);
    await waitFor(
      async () =>
        (await app.settings()).voice.voice ===
          "com.apple.voice.premium.en-US.Zoe",
      2000,
      "the picked voice saved",
    );
    const before = (await script(app)).spoken.length;
    await app.click("[data-testid=setting-voice-preview]");
    await waitFor(
      async () => (await script(app)).spoken.length > before,
      3000,
      "the preview said",
    );
    assertStringIncludes(
      (await script(app)).spoken.at(-1)!,
      "This is how I sound.",
    );

    // Only standard voices for the language: on macOS, where to get better ones.
    await stubVoices(
      app,
      OS_VOICES.filter((v) => !/premium|enhanced/.test(v.voiceURI)),
    );
    await waitFor(
      async () =>
        (await app.exists("[data-testid=setting-voice-hint]")) ===
          (app.platform === "mac"),
      2000,
      "the better-voices hint on macOS only",
    );
  });
});

/** OS voices as macOS's WebKit reports them (lib/voice/voices.ts). */
const OS_VOICES = [
  ["com.apple.voice.compact.en-US.Samantha", "Samantha", "en-US"],
  ["com.apple.voice.super-compact.en-US.Samantha", "Samantha", "en-US"],
  ["com.apple.voice.premium.en-US.Zoe", "Zoe (Premium)", "en-US"],
  ["com.apple.voice.enhanced.en-US.Evan", "Evan (Enhanced)", "en-US"],
  ["com.apple.speech.synthesis.voice.Fred", "Fred", "en-US"],
  ["com.apple.speech.synthesis.voice.Zarvox", "Zarvox", "en-US"],
  ["com.apple.eloquence.en-US.Eddy", "Eddy", "en-US"],
  ["com.apple.eloquence.de-DE.Eddy", "Eddy", "de-DE"],
  ["com.apple.voice.compact.en-GB.Daniel", "Daniel", "en-GB"],
  ["com.apple.voice.compact.de-DE.Anna", "Anna", "de-DE"],
].map(([voiceURI, name, lang]) => ({ voiceURI, name, lang }));

/** The window's `speechSynthesis.getVoices()` returns `voices`, its language is US English. */
async function stubVoices(
  app: App,
  voices: { voiceURI: string; name: string; lang: string }[],
) {
  await app.eval((list: typeof voices) => {
    Object.defineProperty(Navigator.prototype, "language", {
      configurable: true,
      get: () => "en-US",
    });
    const synth = globalThis.speechSynthesis;
    Object.defineProperty(synth, "getVoices", {
      configurable: true,
      value: () =>
        list.map((v) => ({ ...v, default: false, localService: true })),
    });
    synth.dispatchEvent(new Event("voiceschanged"));
  }, voices);
}

/** The voice drop-down's groups: each heading and its options' labels. */
function voiceGroups(app: App): Promise<[string, string[]][]> {
  return app.eval(() =>
    [
      ...document.querySelectorAll<HTMLOptGroupElement>(
        "[data-testid=setting-voice-voice] optgroup",
      ),
    ].map((g) =>
      [g.label, [...g.querySelectorAll("option")].map((o) => o.text)] as [
        string,
        string[],
      ]
    )
  );
}
