// Backend AI inference service for the built-in Code Editor (Issue #266):
// - Inline `Cmd+K` selection edit (`inlineEdit`) with streaming chunks (`editorAiChunk`)
// - Debounced Tab next-edit / ghost-text prediction (`predict`) via Ollama `/api/generate` FIM
//   or bounded Anthropic / Codex completions
// - Strictly abortable via `cancel(requestId)` / `AbortController`
// - Defense-in-depth sensitive-file blocking (`isAiExcludedPath`) before any context leaves
//
// Reuses Qutty's existing providers and keychain entry with ZERO duplicate HTTP/credential logic:
// - Ollama: `OllamaChatProvider` (`@rullama/provider`), `serverOrigin` (`desktop/ollama.ts`),
//   `detectOllama` / `OLLAMA_URL` (`desktop/shell-agent.ts`), `ollamaHasModel` (`desktop/companion-brain.ts`)
// - Anthropic: `AnthropicApiProvider` + `ANTHROPIC_MODELS` (`lib/companion/anthropic-provider.ts`)
//   and `hubAnthropicKey` (`desktop/hub.ts`)
// - Codex: `CodexAgentAdapter` (`desktop/agent-codex.ts`)

import { ChatOptions, Message, type Provider } from "@rullama/core";
import { OllamaChatProvider } from "@rullama/provider";
import {
  ANTHROPIC_MODELS,
  AnthropicApiProvider,
} from "../lib/companion/anthropic-provider.ts";
import {
  type BrainModel,
  COMPANION_MODELS,
} from "../lib/companion/settings.ts";
import {
  AI_PAUSED_SENSITIVE_NOTICE,
  buildInlineEditPrompt,
  type EditorAiChunkEvent,
  type EditorAiInlineEditRequest,
  type EditorAiInlineEditResult,
  type EditorAiPredictRequest,
  type EditorAiPredictResult,
  extractEditedCode,
  isAiExcludedPath,
  sanitizePredictionText,
} from "../lib/editor/ai-edit.ts";
import { CodexAgentAdapter } from "./agent-codex.ts";
import { ollamaHasModel } from "./companion-brain.ts";
import { hubAnthropicKey } from "./hub.ts";
import { serverOrigin } from "./ollama.ts";
import { tempDir } from "./os/env.ts";
import { detectOllama, OLLAMA_URL } from "./shell-agent.ts";

const INLINE_EDIT_TIMEOUT_MS = 60_000;
const PREDICT_TIMEOUT_MS = 10_000;

/** Preferred code-completion Ollama models when the user left `ollamaModel` blank. */
const PREFERRED_CODER_RE =
  /(?:qwen.*coder|deepseek.*coder|codellama|starcoder|codestral|codegemma)/i;

export interface EditorAiDeps {
  /** Read the saved Anthropic API key from the hub keychain entry. */
  anthropicKey?(): Promise<string | null>;
  /** Resolve the Ollama HTTP origin (`OLLAMA_HOST`, else `http://127.0.0.1:11434`). */
  ollamaUrl?(): string;
  /** Detect available Ollama models (`/api/tags`). */
  detectOllama?(baseUrl: string): Promise<string[] | undefined>;
  /** Custom `fetch` (for unit tests). */
  fetch?: typeof fetch;
  /** Custom provider factory override (for unit tests). */
  createOllamaProvider?(model: string, baseUrl: string): Provider;
  /** Custom Codex runner override (for unit tests). */
  runCodex?(
    prompt: string,
    opts: {
      cwd: string;
      model?: string;
      signal: AbortSignal;
      onDelta?: (delta: string) => void;
    },
  ): Promise<string>;
  /** Streaming chunk emitter (`host.emit("editorAiChunk", ev)`). */
  emit?(ev: EditorAiChunkEvent): void;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; message?: unknown };
  return e.name === "AbortError" ||
    (typeof e.message === "string" && /abort/i.test(e.message));
}

function parentFolderOf(filePath: string): string {
  const clean = filePath.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (sep > 0) return clean.slice(0, sep);
  return tempDir();
}

function resolveAnthropicModel(
  model: string | undefined,
  fallbackAlias: BrainModel,
): string {
  const trimmed = (model ?? "").trim();
  if (COMPANION_MODELS.includes(trimmed as BrainModel)) {
    return ANTHROPIC_MODELS[(trimmed || fallbackAlias) as BrainModel];
  }
  return trimmed || ANTHROPIC_MODELS[fallbackAlias];
}

function pickOllamaModel(
  requested: string | undefined,
  available: readonly string[] | undefined,
  baseUrl: string,
): string {
  if (available === undefined) {
    throw new Error(`No Ollama server answered at ${baseUrl}`);
  }
  if (available.length === 0) {
    throw new Error(
      "Ollama has no models installed (run `ollama pull <model>`)",
    );
  }
  const want = (requested ?? "").trim();
  if (want) {
    if (!ollamaHasModel(available, want)) {
      throw new Error(
        `Ollama model "${want}" is not installed (run \`ollama pull ${want}\`)`,
      );
    }
    return want;
  }
  return available.find((m) => PREFERRED_CODER_RE.test(m)) ?? available[0];
}

function buildFimChatPrompt(
  req: EditorAiPredictRequest,
): { system: string; user: string } {
  const lang = req.language?.trim() || "text";
  const system = [
    "You are an inline code autocomplete engine (Fill-in-the-Middle).",
    "Return ONLY the immediate continuation text to insert at <cursor />.",
    "Keep completions short (1 to 3 lines max), exact, and idiomatic.",
    "Do NOT repeat text before or after <cursor />, and output NO explanations or markdown fences.",
  ].join(" ");
  const user = [
    `File: ${req.path} (${lang})`,
    "<prefix>",
    req.prefix,
    "</prefix><cursor /><suffix>",
    req.suffix,
    "</suffix>",
  ].join("\n");
  return { system, user };
}

async function defaultRunCodex(
  prompt: string,
  opts: {
    cwd: string;
    model?: string;
    signal: AbortSignal;
    onDelta?: (delta: string) => void;
  },
): Promise<string> {
  if (opts.signal.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  const adapter = new CodexAgentAdapter({ env: {} });
  let text = "";
  let settled = false;
  let resolveDone: (value: string) => void = () => {};
  let rejectDone: (err: Error) => void = () => {};
  const donePromise = new Promise<string>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const finishOk = () => {
    if (settled) return;
    settled = true;
    resolveDone(text);
  };
  const finishErr = (err: Error) => {
    if (settled) return;
    settled = true;
    rejectDone(err);
  };

  const onAbort = () => {
    void adapter.interrupt().catch(() => {});
    adapter.stop();
    finishErr(new DOMException("Aborted", "AbortError"));
  };
  opts.signal.addEventListener("abort", onAbort, { once: true });

  try {
    await adapter.start(
      {
        agent: "codex",
        cwd: opts.cwd,
        ...(opts.model ? { model: opts.model } : {}),
      },
      {
        event: (ev) => {
          if (settled) return;
          if (ev.kind === "text") {
            text += ev.delta;
            opts.onDelta?.(ev.delta);
          } else if (ev.kind === "turnEnd") {
            finishOk();
          } else if (ev.kind === "error") {
            finishErr(new Error(ev.message));
          } else if (ev.kind === "exit") {
            if (text.length > 0) finishOk();
            else finishErr(new Error(ev.reason || "Codex exited unexpectedly"));
          }
        },
      },
      {
        // Editor inline AI must never execute tools or modify files directly.
        approve: () => Promise.resolve("deny"),
      },
    );
    if (opts.signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    await adapter.send({ text: prompt });
    return await donePromise;
  } finally {
    opts.signal.removeEventListener("abort", onAbort);
    adapter.stop();
  }
}

export class EditorAiService {
  #deps: EditorAiDeps;
  #emit: ((ev: EditorAiChunkEvent) => void) | undefined;
  #inflight = new Map<number, AbortController>();
  #nextId = 1;

  constructor(deps: EditorAiDeps = {}) {
    this.#deps = deps;
    this.#emit = deps.emit;
  }

  /** Attach the Denext extension event emitter once `setup(host)` runs. */
  setEmit(emit: (ev: EditorAiChunkEvent) => void): void {
    this.#emit = emit;
  }

  /** Cancel an in-flight inline edit or ghost-text prediction by `requestId`. */
  cancel(requestId: number): { cancelled: boolean } {
    const controller = this.#inflight.get(requestId);
    if (!controller) return { cancelled: false };
    this.#inflight.delete(requestId);
    controller.abort();
    return { cancelled: true };
  }

  #ollamaBaseUrl(): string {
    if (this.#deps.ollamaUrl) return this.#deps.ollamaUrl();
    const envHost = Deno.env.get("OLLAMA_HOST");
    return envHost ? serverOrigin(envHost) : OLLAMA_URL;
  }

  #anthropicKey(): Promise<string | null> {
    return this.#deps.anthropicKey
      ? this.#deps.anthropicKey()
      : hubAnthropicKey();
  }

  #registerController(
    requestId: number | undefined,
    timeoutMs: number,
  ): {
    requestId: number;
    controller: AbortController;
    cleanup: () => void;
  } {
    const id = typeof requestId === "number" && Number.isFinite(requestId)
      ? requestId
      : this.#nextId++;
    // Cancel any previous request using the same id.
    const existing = this.#inflight.get(id);
    if (existing) existing.abort();
    const controller = new AbortController();
    this.#inflight.set(id, controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      if (this.#inflight.get(id) === controller) {
        this.#inflight.delete(id);
      }
    };
    return { requestId: id, controller, cleanup };
  }

  /**
   * Stream an inline `Cmd+K` selection edit using the configured provider.
   * Re-verifies `isAiExcludedPath(req.path)` on the backend (defense in depth).
   */
  async inlineEdit(
    req: EditorAiInlineEditRequest,
  ): Promise<EditorAiInlineEditResult> {
    if (isAiExcludedPath(req.path)) {
      throw new Error(AI_PAUSED_SENSITIVE_NOTICE);
    }
    if (req.provider === "off") {
      throw new Error("Editor AI is off (configure in Settings → Editor)");
    }
    const instruction = req.instruction.trim();
    if (!instruction) {
      throw new Error("Instruction must not be empty");
    }

    const { requestId, controller, cleanup } = this.#registerController(
      req.requestId,
      INLINE_EDIT_TIMEOUT_MS,
    );
    const { system, user } = buildInlineEditPrompt({
      path: req.path,
      language: req.language,
      before: req.before,
      selection: req.selection,
      after: req.after,
      instruction,
    });

    let rawText = "";
    const emitDelta = (delta: string) => {
      if (!delta || controller.signal.aborted) return;
      rawText += delta;
      this.#emit?.({ requestId, delta });
    };

    try {
      if (req.provider === "ollama") {
        const baseUrl = this.#ollamaBaseUrl();
        const models = await (this.#deps.detectOllama ?? detectOllama)(baseUrl);
        const model = pickOllamaModel(req.model, models, baseUrl);
        const provider = this.#deps.createOllamaProvider
          ? this.#deps.createOllamaProvider(model, baseUrl)
          : new OllamaChatProvider(model, baseUrl);
        const stream = provider.streamChat(
          [Message.user(user)],
          undefined,
          new ChatOptions({
            system,
            temperature: 0.1,
            max_tokens: 4096,
            signal: controller.signal,
          }),
        );
        for await (const chunk of stream) {
          if (controller.signal.aborted) break;
          if (chunk.type === "text" && chunk.text) {
            emitDelta(chunk.text);
          }
        }
      } else if (req.provider === "anthropic") {
        const model = resolveAnthropicModel(req.model, "sonnet");
        const provider = new AnthropicApiProvider({
          key: () => this.#anthropicKey(),
          model,
          ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
        });
        const stream = provider.streamChat(
          [Message.user(user)],
          undefined,
          new ChatOptions({
            system,
            signal: controller.signal,
          }),
        );
        for await (const chunk of stream) {
          if (controller.signal.aborted) break;
          if (chunk.type === "text" && chunk.text) {
            emitDelta(chunk.text);
          }
        }
      } else if (req.provider === "codex") {
        const runCodex = this.#deps.runCodex ?? defaultRunCodex;
        const fullPrompt = `${system}\n\n${user}`;
        const out = await runCodex(fullPrompt, {
          cwd: parentFolderOf(req.path),
          ...(req.model ? { model: req.model } : {}),
          signal: controller.signal,
          onDelta: emitDelta,
        });
        if (!rawText && out) {
          emitDelta(out);
        }
      }

      if (controller.signal.aborted) {
        return { requestId, text: "", rawText, cancelled: true };
      }
      this.#emit?.({ requestId, delta: "", done: true });
      return {
        requestId,
        text: extractEditedCode(rawText),
        rawText,
      };
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        return { requestId, text: "", rawText, cancelled: true };
      }
      throw err;
    } finally {
      cleanup();
    }
  }

  /**
   * Generate a short, bounded Tab next-edit / ghost-text prediction.
   * Uses Ollama `/api/generate` FIM when `provider === "ollama"`, or bounded
   * Anthropic / Codex completion when selected. Strictly abortable and
   * defense-in-depth guarded with `isAiExcludedPath`.
   */
  async predict(
    req: EditorAiPredictRequest,
  ): Promise<EditorAiPredictResult> {
    if (isAiExcludedPath(req.path)) {
      return { requestId: req.requestId ?? 0, text: "" };
    }
    if (req.provider === "off") {
      return { requestId: req.requestId ?? 0, text: "" };
    }

    const { requestId, controller, cleanup } = this.#registerController(
      req.requestId,
      PREDICT_TIMEOUT_MS,
    );

    try {
      let raw = "";
      if (req.provider === "ollama") {
        const baseUrl = this.#ollamaBaseUrl();
        const models = await (this.#deps.detectOllama ?? detectOllama)(baseUrl);
        if (controller.signal.aborted) {
          return { requestId, text: "", cancelled: true };
        }
        const model = pickOllamaModel(req.model, models, baseUrl);
        const fetchFn = this.#deps.fetch ?? fetch;
        const res = await fetchFn(`${baseUrl}/api/generate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model,
            prompt: req.prefix,
            suffix: req.suffix,
            stream: false,
            options: {
              num_predict: 64,
              temperature: 0.1,
              stop: ["\n\n", "```"],
            },
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          const msg = await res.text().catch(() => "");
          throw new Error(
            `Ollama FIM error (${res.status})${
              msg ? `: ${msg.slice(0, 160)}` : ""
            }`,
          );
        }
        const body = await res.json() as { response?: unknown };
        raw = typeof body.response === "string" ? body.response : "";
      } else if (req.provider === "anthropic") {
        const model = resolveAnthropicModel(req.model, "haiku");
        const provider = new AnthropicApiProvider({
          key: () => this.#anthropicKey(),
          model,
          ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
        });
        const { system, user } = buildFimChatPrompt(req);
        const response = await provider.chat(
          [Message.user(user)],
          undefined,
          new ChatOptions({
            system,
            stop: ["\n\n", "```"],
            signal: controller.signal,
          }),
        );
        raw = response.message.text() ?? "";
      } else if (req.provider === "codex") {
        const runCodex = this.#deps.runCodex ?? defaultRunCodex;
        const { system, user } = buildFimChatPrompt(req);
        raw = await runCodex(`${system}\n\n${user}`, {
          cwd: parentFolderOf(req.path),
          ...(req.model ? { model: req.model } : {}),
          signal: controller.signal,
        });
      }

      if (controller.signal.aborted) {
        return { requestId, text: "", cancelled: true };
      }
      return {
        requestId,
        text: sanitizePredictionText(raw, req.suffix),
      };
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        return { requestId, text: "", cancelled: true };
      }
      throw err;
    } finally {
      cleanup();
    }
  }
}
