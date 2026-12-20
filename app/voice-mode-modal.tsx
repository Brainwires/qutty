// Universal Hands-Free Voice Mode & Custom OpenAI-compatible STT Endpoint settings modal.

import { useState } from "denext";
import {
  isValidSttEndpointUrl,
  type VoiceConversationConfig,
} from "../lib/voice/conversation.ts";
import { Modal } from "./modal.tsx";

export function VoiceModeModal(props: {
  config: VoiceConversationConfig;
  onChange(next: VoiceConversationConfig): void;
  onClose(): void;
}) {
  const { config } = props;
  const [draft, setDraft] = useState<VoiceConversationConfig>(config);
  const urlValid = !draft.customSttEnabled ||
    isValidSttEndpointUrl(draft.customSttUrl);

  const save = () => {
    if (!urlValid) return;
    props.onChange(draft);
    props.onClose();
  };

  return (
    <Modal
      label="Hands-Free Voice Mode & Custom STT"
      testid="voice-mode-modal"
      class="agent-env-modal"
      onClose={props.onClose}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>Universal Hands-Free Voice Mode</h3>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>

        <label class="agent-env-toggle">
          <input
            type="checkbox"
            checked={draft.handsFreeEnabled}
            data-testid="voice-handsfree-toggle"
            onChange={(e) =>
              setDraft({
                ...draft,
                handsFreeEnabled: (e.currentTarget as HTMLInputElement).checked,
              })}
          />
          <span>
            <strong>Hands-Free Conversation Loop (All Harnesses)</strong>
            <div class="agent-dim">
              Listen → transcribe → send to active Coding tile → speak reply
              aloud → resume listening. Works across Claude Code, Codex,
              Antigravity, Gemini CLI, OpenCode, and Ollama using Qutty&apos;s
              own audio pipeline (strictly harness-ToS compliant).
            </div>
          </span>
        </label>

        <label class="agent-env-toggle">
          <input
            type="checkbox"
            checked={draft.autoSpeakReplies}
            onChange={(e) =>
              setDraft({
                ...draft,
                autoSpeakReplies: (e.currentTarget as HTMLInputElement).checked,
              })}
          />
          <span>
            <strong>Auto-Read Completed Coding Replies Aloud</strong>
            <div class="agent-dim">
              Strips fenced code blocks and reads summaries aloud via
              Qutty&apos;s local Kokoro / system TTS voice.
            </div>
          </span>
        </label>

        <label class="agent-env-toggle">
          <input
            type="checkbox"
            checked={draft.customSttEnabled}
            data-testid="voice-custom-stt-toggle"
            onChange={(e) =>
              setDraft({
                ...draft,
                customSttEnabled: (e.currentTarget as HTMLInputElement).checked,
              })}
          />
          <span>
            <strong>Custom OpenAI-Compatible STT Endpoint</strong>
            <div class="agent-dim">
              Route speech-to-text to your own Whisper.cpp server, local GPU
              box, Groq, or OpenAI
              <code>/v1/audio/transcriptions</code> endpoint.
            </div>
          </span>
        </label>

        {draft.customSttEnabled && (
          <div
            class="agent-env-form is-col"
            data-testid="voice-custom-stt-form"
          >
            <input
              type="url"
              placeholder="http://127.0.0.1:8080/v1/audio/transcriptions"
              value={draft.customSttUrl}
              onInput={(e) =>
                setDraft({
                  ...draft,
                  customSttUrl: (e.currentTarget as HTMLInputElement).value,
                })}
            />
            <div class="agent-env-form">
              <input
                type="text"
                placeholder="Model (e.g. whisper-1, whisper-large-v3-turbo)"
                value={draft.customSttModel}
                onInput={(e) =>
                  setDraft({
                    ...draft,
                    customSttModel: (e.currentTarget as HTMLInputElement).value,
                  })}
              />
              <input
                type="text"
                placeholder="Language (e.g. en)"
                value={draft.customSttLanguage}
                onInput={(e) =>
                  setDraft({
                    ...draft,
                    customSttLanguage:
                      (e.currentTarget as HTMLInputElement).value,
                  })}
              />
            </div>
            <input
              type="password"
              placeholder="Optional Bearer API key (leave empty for local Whisper.cpp)"
              value={draft.customSttApiKey}
              onInput={(e) =>
                setDraft({
                  ...draft,
                  customSttApiKey: (e.currentTarget as HTMLInputElement).value,
                })}
            />
            {!urlValid && (
              <div class="agent-dim">
                Endpoint URL must begin with http:// or https://
              </div>
            )}
          </div>
        )}

        <div class="agent-env-form">
          <span class="agent-changes-spacer" />
          <button
            type="button"
            class="btn-primary agent-btn"
            disabled={!urlValid}
            onClick={save}
          >
            Save Voice Settings
          </button>
        </div>
      </div>
    </Modal>
  );
}
