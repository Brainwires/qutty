// Dictation feedback that does not need the companion (the hold-to-dictate key works with the
// companion off): a mic badge in the focused tile's header while a dictation listens or
// transcribes, its bar following the microphone's level, a floating live HUD showing the active
// speech engine badge (Native OS / Web Speech / Demo), live partial vs finalized transcript
// preview, current locale pill, and quick locale selector, and a short note at the bottom of the
// tile area when what was said could not be typed (no focused tile, a page that can't take text,
// nothing heard, an engine that cannot run). The note fades out on its own: its CSS animation's
// end removes it (no timer).

import { useEffect, useRef, useState } from "denext";
import { boxOf, useAreaOverlays } from "./use-html-overlay.ts";
import { Modal } from "./modal.tsx";
import type { VoiceState } from "../lib/voice/controller.ts";
import {
  DEFAULT_SPEECH_LOCALE,
  DEFAULT_SPEECH_LOCALES,
  resolveLocale,
  type SpeechEngineKind,
  speechEngineLabel,
  type SpeechLocaleOption,
  type SpeechTranscriptState,
} from "../lib/voice/native-speech.ts";

/** Whether `state` is a dictation that is listening or transcribing (the badge shows). */
export function dictating(state: VoiceState): boolean {
  const p = state.phase;
  return state.target === "dictate" &&
    (p === "starting" || p === "listening" || p === "transcribing");
}

/** The mic badge in the focused tile's header while a dictation listens. */
export function DictatingBadge(props: {
  state: VoiceState;
  level: number;
  engineKind?: SpeechEngineKind;
  locale?: string;
}) {
  const { state, level, engineKind = "demo", locale = DEFAULT_SPEECH_LOCALE } =
    props;
  const transcribing = state.phase === "transcribing";
  const engineLabel = speechEngineLabel(engineKind);
  return (
    <span
      class="tile-dictating"
      data-testid="tile-dictating"
      data-phase={state.phase}
      data-engine={engineKind}
      title={transcribing
        ? `Transcribing what you said (${engineLabel} · ${locale})`
        : `Dictating (${engineLabel} · ${locale}): let go of the key to type what you said here`}
      style={{ "--dictate-level": Math.min(1, Math.max(0, level)) }}
    >
      <svg
        class="tile-dictating-mic"
        viewBox="0 0 16 16"
        width="10"
        height="10"
        aria-hidden="true"
      >
        <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" />
        <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" />
      </svg>
      <span class="tile-dictating-level" aria-hidden="true" />
      <span class="tile-dictating-label">
        {transcribing ? "transcribing" : "dictating"}
      </span>
      <span
        class="tile-dictating-engine"
        data-testid="dictation-engine-badge"
        data-engine={engineKind}
      >
        {engineLabel}
      </span>
      <span
        class="tile-dictating-locale"
        data-testid="dictation-locale-pill"
      >
        {locale}
      </span>
    </span>
  );
}

/**
 * Floating dictation HUD shown at the bottom of the tile area while dictating: active speech
 * engine badge (`Native OS` / `Web Speech` / `Demo`), live finalized vs partial transcript
 * preview, current locale pill, and quick locale selector.
 */
export function DictationHud(props: {
  state: VoiceState;
  engineKind: SpeechEngineKind;
  locale: string;
  locales?: readonly SpeechLocaleOption[];
  onDeviceOnly?: boolean;
  transcript?: SpeechTranscriptState;
  onLocaleChange?(locale: string): void;
}) {
  const shown = dictating(props.state);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useAreaOverlays(
    rootRef,
    (el) => [{ kind: "cover", box: boxOf(el, 4) }],
    [shown],
  );
  if (!shown) return null;

  const list = props.locales && props.locales.length > 0
    ? props.locales
    : DEFAULT_SPEECH_LOCALES;
  const activeLocale = resolveLocale(props.locale, list);
  const finalized = props.transcript?.finalized ?? "";
  const partial = props.transcript?.partial ?? "";
  const hasPreview = Boolean(finalized || partial);
  const transcribing = props.state.phase === "transcribing";
  const engineLabel = speechEngineLabel(props.engineKind);

  return (
    <div
      ref={rootRef}
      class="dictation-hud"
      data-testid="dictation-hud"
      data-phase={props.state.phase}
      data-engine={props.engineKind}
      role="status"
      aria-live="polite"
    >
      <span
        class="dictation-hud-engine"
        data-testid="dictation-hud-engine"
        data-engine={props.engineKind}
      >
        {engineLabel}
        {props.engineKind === "native-os" && props.onDeviceOnly
          ? " · On-Device"
          : ""}
      </span>
      <span
        class="dictation-hud-transcript"
        data-testid="dictation-live-preview"
      >
        {hasPreview
          ? (
            <>
              {finalized && (
                <span
                  class="dictation-hud-final"
                  data-testid="dictation-final-text"
                >
                  {finalized}
                </span>
              )}
              {finalized && partial ? " " : null}
              {partial && (
                <span
                  class="dictation-hud-partial"
                  data-testid="dictation-partial-text"
                >
                  {partial}
                </span>
              )}
            </>
          )
          : (
            <span class="dictation-hud-placeholder">
              {transcribing ? "Finalizing transcript…" : "Listening…"}
            </span>
          )}
      </span>
      <span class="dictation-hud-locale-wrap">
        <span class="dictation-hud-locale-pill" title={activeLocale.label}>
          {activeLocale.code}
        </span>
        {props.onLocaleChange && (
          <select
            class="dictation-hud-locale-select"
            data-testid="dictation-locale-select"
            aria-label="Dictation locale"
            value={activeLocale.code}
            onChange={(e) =>
              props.onLocaleChange?.((e.target as HTMLSelectElement).value)}
          >
            {list.map((loc) => (
              <option value={loc.code} key={loc.code}>
                {loc.label} ({loc.code})
              </option>
            ))}
          </select>
        )}
      </span>
    </div>
  );
}

/**
 * Why the last dictation was not typed (`state.message` of a dictation that ended), shown until
 * its fade-out animation ends or the next capture starts.
 */
export function DictationNote(props: { state: VoiceState }) {
  const { state } = props;
  const message = state.target === "dictate" &&
      (state.phase === "idle" || state.phase === "error")
    ? state.message
    : "";
  // The same message twice in a row still shows: each new state object is a new note.
  const [gone, setGone] = useState<VoiceState | null>(null);
  useEffect(() => {
    if (!message) setGone(null);
  }, [message]);
  // A native web tile under the note shows its snapshot while the note is up.
  const shown = !!message && gone !== state;
  const rootRef = useRef<HTMLParagraphElement | null>(null);
  useAreaOverlays(
    rootRef,
    (el) => [{ kind: "cover", box: boxOf(el, 4) }],
    [shown],
  );
  if (!shown) return null;
  return (
    <p
      ref={rootRef}
      class="dictation-note"
      data-testid="dictation-note"
      data-phase={state.phase}
      role="status"
      onAnimationEnd={() => setGone(state)}
    >
      {message}
    </p>
  );
}

/**
 * First-use confirmation prompt shown the first time the user presses the Hold-to-Dictate
 * shortcut so dictation is ready out of the box without silently activating the microphone.
 */
export function DictationFirstUseModal(props: {
  shortcutLabel: string;
  onEnable(): void;
  onDisable(): void;
  onCancel(): void;
}) {
  return (
    <Modal
      label="Enable Voice Dictation"
      testid="dictate-first-use-modal"
      class="agent-env-modal"
      onClose={props.onCancel}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>Enable Voice Dictation?</h3>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onCancel}
          >
            Cancel
          </button>
        </div>
        <div class="agent-dim">
          Holding <strong>{props.shortcutLabel}</strong>{" "}
          records your microphone and types what you say directly into whichever
          tile is focused (Coding tile, Terminal, Editor, or Web page). Speech
          recognition runs locally on-device by default.
        </div>
        <div class="agent-env-form">
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="dictate-consent-allow"
            onClick={props.onEnable}
          >
            Enable Dictation
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="dictate-consent-disable"
            onClick={props.onDisable}
          >
            Disable {props.shortcutLabel} Shortcut
          </button>
          <span class="agent-changes-spacer" />
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="dictate-consent-cancel"
            onClick={props.onCancel}
          >
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}
