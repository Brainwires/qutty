/**
 * Universal Hands-Free Voice Conversation Mode & Custom OpenAI-compatible STT
 * endpoint client — works identically across EVERY Coding harness (Claude Code,
 * Codex, Antigravity, Gemini CLI, OpenCode, Ollama) with zero harness ToS risk.
 *
 * Pure and client-safe.
 *
 * @module
 */

const VOICE_CONV_STORAGE_KEY = "qutty.voice.conversation.v1";

export type HandsFreePhase =
  | "idle"
  | "listening"
  | "transcribing"
  | "waiting_reply"
  | "speaking";

export interface VoiceConversationConfig {
  /** Keep listening after each spoken reply for hands-free back-and-forth coding. */
  handsFreeEnabled: boolean;
  /** Automatically read completed assistant replies aloud via Qutty's local TTS. */
  autoSpeakReplies: boolean;
  /** Optional custom OpenAI-compatible STT endpoint (e.g. Groq Whisper, Local Whisper.cpp, Deepgram). */
  customSttEnabled: boolean;
  customSttUrl: string;
  customSttModel: string;
  customSttLanguage: string;
  /** Env var name or local bearer token for the custom STT endpoint (never hits harness OAuth!). */
  customSttApiKey: string;
}

export const DEFAULT_VOICE_CONVERSATION: VoiceConversationConfig = {
  handsFreeEnabled: false,
  autoSpeakReplies: true,
  customSttEnabled: false,
  customSttUrl: "http://127.0.0.1:8080/v1/audio/transcriptions",
  customSttModel: "whisper-1",
  customSttLanguage: "en",
  customSttApiKey: "",
};

/** Pure state transition for the universal hands-free listen -> send -> speak -> listen loop. */
export function nextHandsFreePhase(
  current: HandsFreePhase,
  event:
    | "start"
    | "stop"
    | "speech_captured"
    | "transcript_ready"
    | "reply_ready"
    | "speech_done"
    | "error",
  handsFreeEnabled: boolean,
): HandsFreePhase {
  if (event === "stop") return "idle";
  if (event === "error") return handsFreeEnabled ? "listening" : "idle";
  switch (current) {
    case "idle":
      return event === "start" ? "listening" : "idle";
    case "listening":
      return event === "speech_captured" ? "transcribing" : current;
    case "transcribing":
      return event === "transcript_ready" ? "waiting_reply" : current;
    case "waiting_reply":
      return event === "reply_ready" ? "speaking" : current;
    case "speaking":
      return event === "speech_done"
        ? (handsFreeEnabled ? "listening" : "idle")
        : current;
  }
}

/** Strip fenced code blocks, markdown syntax, and URLs so spoken TTS replies sound natural. */
export function stripMarkdownForSpeech(
  markdown: string,
  maxChars = 1200,
): string {
  const cleaned = markdown
    .replace(/```[\s\S]*?```/g, " (code block omitted) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trimEnd()}…`;
}

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" ||
    h === "[::1]" || h.endsWith(".localhost");
}

/** Validate a custom STT URL: requires `https://` for any non-loopback host (`http://` allowed on loopback only). */
export function isValidSttEndpointUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === "https:") return parsed.hostname !== "";
    if (parsed.protocol === "http:") {
      return isLoopbackHostname(parsed.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Send recorded audio (`Blob`) to a user-configured OpenAI-compatible
 * `/v1/audio/transcriptions` endpoint (Whisper.cpp, Ollama proxy, OpenAI, Groq, etc.).
 */
export async function transcribeWithCustomStt(
  audio: Blob,
  cfg: VoiceConversationConfig,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (!isValidSttEndpointUrl(cfg.customSttUrl)) {
    return {
      ok: false,
      error:
        "Custom STT endpoint URL must use https:// (or http:// on localhost/127.0.0.1).",
    };
  }
  const form = new FormData();
  form.append("file", audio, "voice-note.webm");
  form.append("model", cfg.customSttModel.trim() || "whisper-1");
  if (cfg.customSttLanguage.trim()) {
    form.append("language", cfg.customSttLanguage.trim());
  }
  const headers: Record<string, string> = {};
  if (cfg.customSttApiKey.trim()) {
    headers.Authorization = `Bearer ${cfg.customSttApiKey.trim()}`;
  }
  try {
    const res = await fetchFn(cfg.customSttUrl.trim(), {
      method: "POST",
      headers,
      body: form,
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `STT endpoint returned HTTP ${res.status}`,
      };
    }
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) {
      const data = await res.json() as { text?: string };
      return { ok: true, text: (data.text ?? "").trim() };
    }
    return { ok: true, text: (await res.text()).trim() };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export function parseVoiceConversation(
  raw: string | null | undefined,
): VoiceConversationConfig {
  if (!raw) return DEFAULT_VOICE_CONVERSATION;
  try {
    const obj = JSON.parse(raw) as Partial<VoiceConversationConfig>;
    return {
      handsFreeEnabled: obj.handsFreeEnabled === true,
      autoSpeakReplies: obj.autoSpeakReplies !== false,
      customSttEnabled: obj.customSttEnabled === true,
      customSttUrl:
        typeof obj.customSttUrl === "string" && obj.customSttUrl.trim()
          ? obj.customSttUrl.trim()
          : DEFAULT_VOICE_CONVERSATION.customSttUrl,
      customSttModel:
        typeof obj.customSttModel === "string" && obj.customSttModel.trim()
          ? obj.customSttModel.trim()
          : DEFAULT_VOICE_CONVERSATION.customSttModel,
      customSttLanguage: typeof obj.customSttLanguage === "string"
        ? obj.customSttLanguage.trim()
        : DEFAULT_VOICE_CONVERSATION.customSttLanguage,
      customSttApiKey: typeof obj.customSttApiKey === "string"
        ? obj.customSttApiKey
        : "",
    };
  } catch {
    return DEFAULT_VOICE_CONVERSATION;
  }
}

export function loadVoiceConversation(): VoiceConversationConfig {
  try {
    const parsed = parseVoiceConversation(
      globalThis.localStorage?.getItem(VOICE_CONV_STORAGE_KEY),
    );
    // Never load plaintext STT API keys from localStorage (keep API keys in-memory only).
    return { ...parsed, customSttApiKey: "" };
  } catch {
    return DEFAULT_VOICE_CONVERSATION;
  }
}

export function saveVoiceConversation(cfg: VoiceConversationConfig): void {
  try {
    // Strip customSttApiKey before persisting so plaintext secrets never hit localStorage.
    const safeCfg: VoiceConversationConfig = { ...cfg, customSttApiKey: "" };
    globalThis.localStorage?.setItem(
      VOICE_CONV_STORAGE_KEY,
      JSON.stringify(safeCfg),
    );
  } catch { /* storage blocked */ }
}
