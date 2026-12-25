// iOS "Set Up Siri"-style interactive wake-word onboarding & configuration card.
//
// Shared by both the First-Run Config Wizard (Step 5: Voice & Wake Word) and Settings → Voice.
// Controls Qutty's singleton OS background wake listener (`--qutty-wake-daemon`), custom activation
// phrase (default: `"Hey, Qutty"`, pronounced `"cuttie"`), phonetic aliases, sensitivity, and the
// 3-step interactive voice check.

import { useEffect, useMemo, useRef, useState } from "denext";
import type { VoiceApi } from "./use-voice.ts";
import type { VoiceBackend } from "../lib/voice/client.ts";
import {
  buildWakeTrainingPrompts,
  DEFAULT_WAKE_CONFIG,
  matchWakePhrase,
  WAKE_PHRASE_PRESETS,
  type WakeSensitivity,
  type WakeWordConfig,
  type WakeWordStateSnapshot,
} from "../lib/voice/wake.ts";

export interface WakeWordSetupCardProps {
  voice: VoiceApi | null;
  /** Layout density: full Siri-style onboarding in wizard, compact card in Settings → Voice. */
  variant?: "wizard" | "settings";
  /** Notify parent (e.g. First-Run Wizard summary step) whenever config/daemon status updates. */
  onSnapshotChange?(snapshot: WakeWordStateSnapshot): void;
}

const SENSITIVITIES: readonly {
  readonly id: WakeSensitivity;
  readonly label: string;
  readonly hint: string;
}[] = [
  { id: "strict", label: "Strict", hint: "Exact match" },
  { id: "balanced", label: "Balanced", hint: "Recommended" },
  { id: "relaxed", label: "Relaxed", hint: "Forgiving" },
];

/**
 * Tracks an in-progress wake-word microphone check so unmounting (or switching backends) always
 * calls `sttStop()` if recording is active or finishes starting after unmount.
 */
export class WakeMicSession {
  #active = false;
  #disposed = false;
  readonly #backend: Pick<VoiceBackend, "sttStart" | "sttStop">;

  constructor(backend: Pick<VoiceBackend, "sttStart" | "sttStop">) {
    this.#backend = backend;
  }

  get active(): boolean {
    return this.#active;
  }

  async start(): Promise<boolean> {
    if (this.#disposed || this.#active) return false;
    await this.#backend.sttStart("local");
    if (this.#disposed) {
      void this.#backend.sttStop().catch(() => {});
      return false;
    }
    this.#active = true;
    return true;
  }

  async stop(): Promise<string> {
    this.#active = false;
    return await this.#backend.sttStop();
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#active) {
      this.#active = false;
      void this.#backend.sttStop().catch(() => {});
    }
  }
}

export function WakeWordSetupCard(props: WakeWordSetupCardProps) {
  const backend = props.voice?.voice;
  const [snapshot, setSnapshot] = useState<WakeWordStateSnapshot | null>(null);
  const [phraseDraft, setPhraseDraft] = useState(DEFAULT_WAKE_CONFIG.phrase);
  const [aliasesDraft, setAliasesDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusError, setStatusError] = useState("");

  // Siri-style 3-prompt interactive training state
  const [passed, setPassed] = useState<boolean[]>([false, false, false]);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [lastCheck, setLastCheck] = useState<
    {
      ok: boolean;
      heard: string;
      detail: string;
    } | null
  >(null);
  const [simInput, setSimInput] = useState("");
  const onSnapshotRef = useRef(props.onSnapshotChange);
  onSnapshotRef.current = props.onSnapshotChange;
  const micSessionRef = useRef<WakeMicSession | null>(null);

  useEffect(() => {
    if (!backend) {
      micSessionRef.current = null;
      return;
    }
    const session = new WakeMicSession(backend);
    micSessionRef.current = session;
    return () => {
      session.dispose();
      if (micSessionRef.current === session) micSessionRef.current = null;
    };
  }, [backend]);

  const applySnapshot = (next: WakeWordStateSnapshot) => {
    setSnapshot(next);
    setPhraseDraft(next.config.phrase);
    setAliasesDraft(next.config.aliases.join(", "));
    onSnapshotRef.current?.(next);
  };

  useEffect(() => {
    if (!backend) return;
    let live = true;
    backend.wakeStatus().then(
      (s) => {
        if (live) applySnapshot(s);
      },
      (e) => {
        if (live) setStatusError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [backend]);

  useEffect(() => {
    if (!backend || !recording) return;
    const off = backend.onLevel(setMicLevel);
    return () => {
      off();
      setMicLevel(0);
    };
  }, [backend, recording]);

  const config: WakeWordConfig = snapshot?.config ?? DEFAULT_WAKE_CONFIG;
  const prompts = useMemo(
    () => buildWakeTrainingPrompts(phraseDraft),
    [phraseDraft],
  );
  const passedCount = passed.filter(Boolean).length;
  const nextPromptIdx = passed.findIndex((p) => !p);
  const activePromptIdx = nextPromptIdx >= 0 ? nextPromptIdx : 0;

  // Reset training checkmarks when user changes the wake phrase.
  const prevPhraseRef = useRef(phraseDraft);
  useEffect(() => {
    if (prevPhraseRef.current !== phraseDraft) {
      prevPhraseRef.current = phraseDraft;
      setPassed([false, false, false]);
      setLastCheck(null);
    }
  }, [phraseDraft]);

  const saveConfig = async (
    patch: Partial<WakeWordConfig>,
    opts?: { autoInstall?: boolean },
  ) => {
    if (!backend) return;
    setBusy(true);
    setStatusError("");
    try {
      const nextCfg: WakeWordConfig = { ...config, ...patch };
      let snap = await backend.wakeSaveConfig(nextCfg);
      if (
        opts?.autoInstall && nextCfg.enabled && snap.daemon.supported &&
        !snap.daemon.installed
      ) {
        snap = await backend.wakeInstallDaemon();
      }
      applySnapshot(snap);
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const commitTextFields = () => {
    const cleanPhrase = phraseDraft.trim() || DEFAULT_WAKE_CONFIG.phrase;
    const parsedAliases = aliasesDraft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const samePhrase = cleanPhrase === config.phrase;
    const sameAliases = parsedAliases.length === config.aliases.length &&
      parsedAliases.every((a, i) => a === config.aliases[i]);
    if (!samePhrase || !sameAliases) {
      void saveConfig({ phrase: cleanPhrase, aliases: parsedAliases });
    }
  };

  const toggleDaemon = async () => {
    if (!backend || !snapshot) return;
    setBusy(true);
    setStatusError("");
    try {
      const next = snapshot.daemon.installed
        ? await backend.wakeUninstallDaemon()
        : await backend.wakeInstallDaemon();
      applySnapshot(next);
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const evaluateTranscript = (heard: string) => {
    const trimmed = heard.trim();
    const evalCfg: Pick<WakeWordConfig, "phrase" | "aliases" | "sensitivity"> =
      {
        phrase: phraseDraft.trim() || DEFAULT_WAKE_CONFIG.phrase,
        aliases: aliasesDraft.split(",").map((s) => s.trim()).filter(Boolean),
        sensitivity: config.sensitivity,
      };
    const res = matchWakePhrase(trimmed, evalCfg);
    if (!res.matched) {
      setLastCheck({
        ok: false,
        heard: trimmed || "(silence)",
        detail:
          `Didn't match "${evalCfg.phrase}". Try speaking clearly or switching sensitivity to Relaxed.`,
      });
      return;
    }
    setPassed((prev) => {
      const next = [...prev];
      const target = res.remainder
        ? prev.findIndex((done, i) => !done && i > 0)
        : prev.findIndex((done) => !done);
      const slot = target >= 0 ? target : prev.findIndex((done) => !done);
      if (slot >= 0) next[slot] = true;
      return next;
    });
    setLastCheck({
      ok: true,
      heard: trimmed,
      detail: res.remainder
        ? `Matched "${res.matchedVariant}" → command: "${res.remainder}"`
        : `Matched "${res.matchedVariant}" — ready for follow-up`,
    });
  };

  const toggleVoicePractice = async () => {
    const session = micSessionRef.current;
    if (!backend || !session) return;
    setStatusError("");
    if (!recording) {
      try {
        const started = await session.start();
        if (started && micSessionRef.current === session) setRecording(true);
      } catch (e) {
        if (micSessionRef.current === session) {
          setStatusError(
            e instanceof Error
              ? e.message
              : "Could not access microphone. Make sure the offline speech model is downloaded.",
          );
        }
      }
      return;
    }
    setRecording(false);
    setTranscribing(true);
    try {
      const text = await session.stop();
      if (micSessionRef.current === session) evaluateTranscript(text);
    } catch (e) {
      if (micSessionRef.current === session) {
        setStatusError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (micSessionRef.current === session) setTranscribing(false);
    }
  };

  const runSimulatedTest = () => {
    const sample = simInput.trim() || prompts[activePromptIdx];
    evaluateTranscript(sample);
    setSimInput("");
  };

  const isQuttyPhrase = /\bqutty\b/i.test(phraseDraft);
  const orbScale = recording ? 1 + Math.min(0.35, micLevel * 0.4) : 1;

  return (
    <div
      class={`wake-card${
        props.variant === "settings" ? " is-settings" : " is-wizard"
      }`}
      data-testid="wake-word-setup"
    >
      <div class="wake-hero">
        <div
          class={`wake-orb${recording ? " is-listening" : ""}${
            config.enabled ? " is-active" : ""
          }`}
          style={{ transform: `scale(${orbScale.toFixed(3)})` }}
          aria-hidden="true"
        >
          <span class="wake-orb-core" />
        </div>
        <div class="wake-hero-copy">
          <div class="wake-hero-head">
            <strong>Always-On Wake Word</strong>
            <label class="wake-switch">
              <input
                type="checkbox"
                data-testid="wake-enable-toggle"
                checked={config.enabled}
                disabled={!backend || busy}
                onChange={(e) =>
                  void saveConfig(
                    { enabled: (e.target as HTMLInputElement).checked },
                    { autoInstall: true },
                  )}
              />
              <span>{config.enabled ? "On" : "Off"}</span>
            </label>
          </div>
          <p class="wake-hint">
            Say{" "}
            <strong>
              “{phraseDraft.trim() || DEFAULT_WAKE_CONFIG.phrase}”
            </strong>
            {isQuttyPhrase ? " (pronounced “cuttie”)" : ""}{" "}
            hands-free from anywhere — even when Qutty is closed. Powered by one
            shared OS background listener across all windows.
          </p>
        </div>
      </div>

      <div class="wake-form">
        <div class="wake-field-row">
          <label class="field">
            <span class="field-label">Activation word or phrase</span>
            <input
              type="text"
              class="wake-input"
              data-testid="wake-phrase-input"
              maxLength={64}
              value={phraseDraft}
              placeholder={DEFAULT_WAKE_CONFIG.phrase}
              onInput={(e) =>
                setPhraseDraft((e.target as HTMLInputElement).value)}
              onBlur={commitTextFields}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitTextFields();
              }}
            />
          </label>
          <div class="field">
            <span class="field-label">Match sensitivity</span>
            <div class="wake-seg-row">
              {SENSITIVITIES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  class={`wake-seg-btn${
                    config.sensitivity === s.id ? " is-active" : ""
                  }`}
                  data-testid={`wake-sensitivity-${s.id}`}
                  title={s.hint}
                  disabled={!backend || busy}
                  onClick={() => void saveConfig({ sensitivity: s.id })}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div class="wake-presets" aria-label="Wake phrase presets">
          {WAKE_PHRASE_PRESETS.map((p) => {
            const active =
              phraseDraft.trim().toLowerCase() === p.phrase.toLowerCase();
            return (
              <button
                key={p.phrase}
                type="button"
                class={`wake-preset-chip${active ? " is-active" : ""}`}
                data-testid={`wake-preset-${
                  p.phrase.toLowerCase().replace(/[^a-z0-9]+/g, "-")
                }`}
                disabled={!backend || busy}
                onClick={() => {
                  setPhraseDraft(p.phrase);
                  void saveConfig({ phrase: p.phrase });
                }}
              >
                <span>{p.phrase}</span>
                <small>{p.hint}</small>
              </button>
            );
          })}
        </div>

        <label class="field">
          <span class="field-label">
            Extra phonetic aliases <small>(optional, comma-separated)</small>
          </span>
          <input
            type="text"
            class="wake-input"
            data-testid="wake-aliases-input"
            value={aliasesDraft}
            placeholder="e.g. hey cuttie, hey cutie, okay qutty"
            onInput={(e) =>
              setAliasesDraft((e.target as HTMLInputElement).value)}
            onBlur={commitTextFields}
          />
        </label>

        <div class="wake-toggles">
          <label class="wake-check">
            <input
              type="checkbox"
              data-testid="wake-launch-app"
              checked={config.launchAppOnWake}
              disabled={!backend || busy}
              onChange={(e) =>
                void saveConfig({
                  launchAppOnWake: (e.target as HTMLInputElement).checked,
                })}
            />
            <span>Launch Qutty if no window is running</span>
          </label>
          <label class="wake-check">
            <input
              type="checkbox"
              data-testid="wake-auto-submit"
              checked={config.autoSubmitCommand}
              disabled={!backend || busy}
              onChange={(e) =>
                void saveConfig({
                  autoSubmitCommand: (e.target as HTMLInputElement).checked,
                })}
            />
            <span>Run spoken command right after wake phrase</span>
          </label>
        </div>
      </div>

      {/* Siri-style 3-step interactive voice check */}
      <div class="wake-trainer" data-testid="wake-trainer">
        <div class="wake-trainer-head">
          <strong>
            {passedCount === prompts.length
              ? `Ready! “${
                phraseDraft.trim() || DEFAULT_WAKE_CONFIG.phrase
              }” recognized`
              : "Set Up Voice Activation — Try saying:"}
          </strong>
          <span class="wake-trainer-count" data-testid="wake-trainer-count">
            {passedCount} / {prompts.length} verified
          </span>
        </div>

        <ol class="wake-prompt-list">
          {prompts.map((prompt, i) => (
            <li
              key={prompt}
              class={`wake-prompt-item${passed[i] ? " is-done" : ""}${
                !passed[i] && i === activePromptIdx ? " is-current" : ""
              }`}
              data-testid={`wake-prompt-${i}`}
            >
              <span class="wake-prompt-badge">{passed[i] ? "✓" : i + 1}</span>
              <span class="wake-prompt-text">“{prompt}”</span>
            </li>
          ))}
        </ol>

        <div class="wake-trainer-actions">
          <button
            type="button"
            class={`btn-primary wake-mic-btn${recording ? " is-live" : ""}`}
            data-testid="wake-train-mic"
            disabled={!backend || transcribing}
            onClick={() => void toggleVoicePractice()}
          >
            {recording
              ? "Stop & Check Phrase"
              : transcribing
              ? "Checking…"
              : "🎙 Speak to Test"}
          </button>
          <div class="wake-sim-row">
            <input
              type="text"
              class="wake-input wake-sim-input"
              data-testid="wake-test-input"
              value={simInput}
              placeholder={`Test phrase (e.g. "${prompts[activePromptIdx]}")`}
              onInput={(e) => setSimInput((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") runSimulatedTest();
              }}
            />
            <button
              type="button"
              class="btn-quiet"
              data-testid="wake-test-run"
              onClick={runSimulatedTest}
            >
              Test Match
            </button>
          </div>
        </div>

        {lastCheck && (
          <div
            class={`wake-feedback${lastCheck.ok ? " is-ok" : " is-miss"}`}
            data-testid="wake-test-feedback"
          >
            <strong>{lastCheck.ok ? "✓ Matched" : "Not matched"}</strong>{" "}
            <span>Heard “{lastCheck.heard}” — {lastCheck.detail}</span>
          </div>
        )}
      </div>

      {/* Always-running singleton OS service bar */}
      <div class="wake-daemon-bar" data-testid="wake-daemon-bar">
        <div class="wake-daemon-info">
          <span
            class={`wake-dot${
              snapshot?.daemon.running
                ? " is-running"
                : snapshot?.daemon.installed
                ? " is-installed"
                : ""
            }`}
          />
          <div>
            <strong>OS Singleton Background Service</strong>
            <span class="wake-daemon-detail" data-testid="wake-daemon-detail">
              {snapshot?.daemon.detail ?? "Checking background listener…"}
            </span>
          </div>
        </div>
        {snapshot && (snapshot.daemon.supported || snapshot.daemon.installed) &&
          (
            <button
              type="button"
              class={snapshot.daemon.installed ? "btn-quiet" : "btn-primary"}
              data-testid={snapshot.daemon.installed
                ? "wake-daemon-uninstall"
                : "wake-daemon-install"}
              disabled={!backend || busy}
              onClick={() => void toggleDaemon()}
            >
              {snapshot.daemon.installed
                ? "Uninstall Listener"
                : "Install Background Listener"}
            </button>
          )}
      </div>

      {statusError && (
        <p class="wake-error" data-testid="wake-error">
          {statusError}
        </p>
      )}
    </div>
  );
}
