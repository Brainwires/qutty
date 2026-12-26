/**
 * Pure models, prompt builders, diff helpers, secret-file guards, and discriminated-union
 * state machines for Editor AI (Issue #266):
 * - Sensitive-file exclusion (`isAiExcludedPath`)
 * - Inline `Cmd+K` / `Ctrl+K` selection edit (`InlineEditState`)
 * - Debounced Tab next-edit / ghost-text prediction (`GhostPredictionState`)
 * - Editor AI settings schema & persistence (`EditorAiSettings`)
 *
 * Client-safe and pure (zero DOM or Deno runtime dependencies).
 *
 * @module
 */

// -----------------------------------------------------------------------------
// Sensitive-file & secret-content exclusion
// -----------------------------------------------------------------------------

const SENSITIVE_EXACT_NAMES = new Set([
  ".env",
  ".npmrc",
  ".netrc",
  "_netrc",
  ".pypirc",
  ".dockercfg",
  ".htpasswd",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "credentials.json",
  "service-account.json",
  "service_account.json",
  "kubeconfig",
]);

const SENSITIVE_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".kdbx",
]);

const SSH_KEY_PREFIXES = [
  "id_rsa.",
  "id_ed25519.",
  "id_ecdsa.",
  "id_dsa.",
];

/**
 * Return a human-readable exclusion reason if `path` is a sensitive/secret file
 * whose contents must never be uploaded or sent to AI models, else `null`.
 */
export function aiExcludedReason(
  path: string | undefined | null,
): string | null {
  if (!path) return null;
  const normalized = path.trim().replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("untitled:")) return null;

  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return null;

  const base = segments[segments.length - 1].toLowerCase();

  // .env and .env.* (e.g. .env.local, .env.production, .env.development)
  if (base === ".env" || base.startsWith(".env.")) {
    return "Sensitive environment file (.env)";
  }

  // Exact sensitive filenames
  if (SENSITIVE_EXACT_NAMES.has(base)) {
    return `Sensitive credential/key file (${segments[segments.length - 1]})`;
  }

  // SSH key variants (e.g. id_rsa.pub, id_ed25519.bak, id_ed25519_work)
  if (
    SSH_KEY_PREFIXES.some((p) => base.startsWith(p)) ||
    base.startsWith("id_rsa_") ||
    base.startsWith("id_ed25519_")
  ) {
    return "SSH key file";
  }

  // Private key & keystore extensions (*.pem, *.key, *.p12, ...)
  for (const ext of SENSITIVE_EXTENSIONS) {
    if (base.endsWith(ext) && base.length > ext.length) {
      return `Private key/certificate file (${ext})`;
    }
  }

  // Any filename or directory containing "secret" (e.g. secrets.yaml, app.secret.json)
  if (base.includes("secret")) {
    return "Secret file";
  }
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i].toLowerCase();
    if (seg === "secrets" || seg === ".secrets") {
      return "File inside secrets directory";
    }
  }

  // ~/.kube/config, ~/.aws/credentials, ~/.ssh/*
  const lowerPath = `/${segments.map((s) => s.toLowerCase()).join("/")}`;
  if (
    lowerPath.endsWith("/.kube/config") ||
    lowerPath.includes("/kubeconfig") ||
    lowerPath.endsWith("/.aws/credentials") ||
    lowerPath.endsWith("/.docker/config.json")
  ) {
    return "Sensitive cloud/cluster credential file";
  }

  return null;
}

/**
 * Returns `true` when AI context upload & ghost-text prediction MUST be blocked
 * on `path` (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa`, `id_ed25519`,
 * `credentials.json`, `*secret*`, `.npmrc`, `.netrc`, `kubeconfig`, etc.).
 */
export function isAiExcludedPath(path: string | undefined | null): boolean {
  return aiExcludedReason(path) !== null;
}

export const AI_PAUSED_SENSITIVE_NOTICE = "AI paused on sensitive file";

// -----------------------------------------------------------------------------
// Editor AI settings schema & persistence
// -----------------------------------------------------------------------------

export type EditorAiProvider = "off" | "ollama" | "anthropic" | "codex";

export const EDITOR_AI_PROVIDERS: readonly EditorAiProvider[] = [
  "off",
  "ollama",
  "anthropic",
  "codex",
];

export interface EditorAiSettings {
  provider: EditorAiProvider;
  inlineEditEnabled: boolean;
  predictionEnabled: boolean;
  ollamaModel: string;
  debounceMs: number;
  /** Opt-in native Vim modal editing (default false / omitted). */
  vimModeEnabled?: boolean;
}

export const EDITOR_AI_DEBOUNCE_RANGE = {
  min: 150,
  max: 3000,
  step: 50,
} as const;

export const DEFAULT_EDITOR_AI_SETTINGS: EditorAiSettings = {
  provider: "off",
  inlineEditEnabled: true,
  predictionEnabled: true,
  ollamaModel: "",
  debounceMs: 450,
};

export const EDITOR_AI_STORAGE_KEY = "qutty.editor.ai.settings";

function clampDebounce(v: unknown, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.max(
    EDITOR_AI_DEBOUNCE_RANGE.min,
    Math.min(EDITOR_AI_DEBOUNCE_RANGE.max, Math.round(v)),
  );
}

/** Validate & normalize partial or persisted `EditorAiSettings`. */
export function sanitizeEditorAiSettings(
  raw: unknown,
  base: EditorAiSettings = DEFAULT_EDITOR_AI_SETTINGS,
): EditorAiSettings {
  const r = raw && typeof raw === "object"
    ? (raw as Record<string, unknown>)
    : {};
  const provider = EDITOR_AI_PROVIDERS.includes(r.provider as EditorAiProvider)
    ? (r.provider as EditorAiProvider)
    : base.provider;
  const inlineEditEnabled = typeof r.inlineEditEnabled === "boolean"
    ? r.inlineEditEnabled
    : base.inlineEditEnabled;
  const predictionEnabled = typeof r.predictionEnabled === "boolean"
    ? r.predictionEnabled
    : base.predictionEnabled;
  const ollamaModel = typeof r.ollamaModel === "string"
    ? r.ollamaModel.trim().slice(0, 160)
    : base.ollamaModel;
  const debounceMs = clampDebounce(r.debounceMs, base.debounceMs);
  const vimModeEnabled = typeof r.vimModeEnabled === "boolean"
    ? r.vimModeEnabled
    : base.vimModeEnabled === true;
  return {
    provider,
    inlineEditEnabled,
    predictionEnabled,
    ollamaModel,
    debounceMs,
    ...(vimModeEnabled ? { vimModeEnabled: true } : {}),
  };
}

/** Load Editor AI settings from storage (falls back to defaults on errors/missing). */
export function loadEditorAiSettings(
  storage?: Pick<Storage, "getItem"> | null,
): EditorAiSettings {
  const store = storage ??
    (typeof globalThis.localStorage !== "undefined"
      ? globalThis.localStorage
      : null);
  if (!store) return { ...DEFAULT_EDITOR_AI_SETTINGS };
  try {
    const raw = store.getItem(EDITOR_AI_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_EDITOR_AI_SETTINGS };
    return sanitizeEditorAiSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_EDITOR_AI_SETTINGS };
  }
}

/** Persist Editor AI settings to storage. */
export function saveEditorAiSettings(
  settings: EditorAiSettings,
  storage?: Pick<Storage, "setItem"> | null,
): boolean {
  const store = storage ??
    (typeof globalThis.localStorage !== "undefined"
      ? globalThis.localStorage
      : null);
  if (!store) return false;
  try {
    store.setItem(
      EDITOR_AI_STORAGE_KEY,
      JSON.stringify(sanitizeEditorAiSettings(settings)),
    );
    return true;
  } catch {
    return false;
  }
}

export interface EditorAiStatusInfo {
  label: string;
  kind: "off" | "paused" | "local" | "cloud";
  detail: string;
}

/** Status bar privacy pill label & tooltip for the active editor file. */
export function editorAiStatusLabel(
  settings: EditorAiSettings,
  path: string | undefined,
): EditorAiStatusInfo {
  if (settings.provider === "off") {
    return {
      label: "AI: Off",
      kind: "off",
      detail: "Editor AI is off. Configure a provider in Settings → Editor.",
    };
  }
  const reason = aiExcludedReason(path);
  if (reason) {
    return {
      label: "AI: Paused (sensitive file)",
      kind: "paused",
      detail:
        `${AI_PAUSED_SENSITIVE_NOTICE} (${reason}) — context is never sent.`,
    };
  }
  if (settings.provider === "ollama") {
    const modelNote = settings.ollamaModel
      ? `Model: ${settings.ollamaModel}`
      : "Auto-selected local model";
    return {
      label: "AI: Local (Ollama)",
      kind: "local",
      detail:
        `Running locally via Ollama (${modelNote}). No code leaves this machine.`,
    };
  }
  if (settings.provider === "anthropic") {
    return {
      label: "AI: Cloud (Claude)",
      kind: "cloud",
      detail: "Using Anthropic Claude API via your saved keychain API key.",
    };
  }
  return {
    label: "AI: Cloud (Codex)",
    kind: "cloud",
    detail: "Using installed Codex CLI.",
  };
}

// -----------------------------------------------------------------------------
// Shared RPC request/response/event contracts
// -----------------------------------------------------------------------------

export interface EditorAiInlineEditRequest {
  requestId?: number;
  path: string;
  language?: string;
  before: string;
  selection: string;
  after: string;
  instruction: string;
  provider: EditorAiProvider;
  model?: string;
}

export interface EditorAiInlineEditResult {
  requestId: number;
  text: string;
  rawText: string;
  cancelled?: boolean;
}

export interface EditorAiPredictRequest {
  requestId?: number;
  path: string;
  language?: string;
  prefix: string;
  suffix: string;
  provider: EditorAiProvider;
  model?: string;
}

export interface EditorAiPredictResult {
  requestId: number;
  text: string;
  cancelled?: boolean;
}

export interface EditorAiChunkEvent {
  requestId: number;
  delta: string;
  done?: boolean;
}

// -----------------------------------------------------------------------------
// Inline Cmd+K / Ctrl+K Selection Edit state machine & pure helpers
// -----------------------------------------------------------------------------

export interface SelectionRange {
  start: number;
  end: number;
}

export interface InlineDiffLine {
  kind: "context" | "removed" | "added";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export type InlineEditState =
  | { kind: "idle" }
  | { kind: "prompting"; selection: SelectionRange; originalText: string }
  | {
    kind: "streaming";
    selection: SelectionRange;
    originalText: string;
    prompt: string;
    proposedText: string;
    requestId: number;
  }
  | {
    kind: "reviewing";
    selection: SelectionRange;
    originalText: string;
    prompt: string;
    proposedText: string;
    diffLines: InlineDiffLine[];
  }
  | {
    kind: "error";
    selection: SelectionRange;
    originalText: string;
    message: string;
  };

export type InlineEditAction =
  | { type: "open"; selection: SelectionRange; originalText: string }
  | { type: "submit"; prompt: string; requestId: number }
  | { type: "chunk"; requestId: number; delta: string }
  | { type: "complete"; requestId: number; fullText?: string }
  | { type: "fail"; requestId?: number; message: string }
  | { type: "retry" }
  | { type: "accept" }
  | { type: "reject" };

export const INITIAL_INLINE_EDIT_STATE: InlineEditState = { kind: "idle" };

function normalizeSelection(sel: SelectionRange): SelectionRange {
  const start = Math.max(0, Math.min(sel.start, sel.end));
  const end = Math.max(0, Math.max(sel.start, sel.end));
  return { start, end };
}

/** Pure state machine reducer for inline `Cmd+K` / `Ctrl+K` selection editing. */
export function reduceInlineEdit(
  state: InlineEditState,
  action: InlineEditAction,
): InlineEditState {
  switch (action.type) {
    case "open":
      return {
        kind: "prompting",
        selection: normalizeSelection(action.selection),
        originalText: action.originalText,
      };
    case "submit": {
      if (state.kind !== "prompting" && state.kind !== "error") return state;
      const prompt = action.prompt.trim();
      if (!prompt) return state;
      return {
        kind: "streaming",
        selection: state.selection,
        originalText: state.originalText,
        prompt,
        proposedText: "",
        requestId: action.requestId,
      };
    }
    case "chunk": {
      if (state.kind !== "streaming" || state.requestId !== action.requestId) {
        return state;
      }
      if (!action.delta) return state;
      return {
        ...state,
        proposedText: state.proposedText + action.delta,
      };
    }
    case "complete": {
      if (state.kind !== "streaming" || state.requestId !== action.requestId) {
        return state;
      }
      const raw = action.fullText !== undefined
        ? action.fullText
        : state.proposedText;
      const proposedText = extractEditedCode(raw);
      const diffLines = computeInlineDiff(state.originalText, proposedText);
      return {
        kind: "reviewing",
        selection: state.selection,
        originalText: state.originalText,
        prompt: state.prompt,
        proposedText,
        diffLines,
      };
    }
    case "fail": {
      if (state.kind === "idle") return state;
      if (
        action.requestId !== undefined &&
        (state.kind !== "streaming" || state.requestId !== action.requestId)
      ) {
        return state;
      }
      return {
        kind: "error",
        selection: state.selection,
        originalText: state.originalText,
        message: action.message.trim() || "AI edit failed",
      };
    }
    case "retry": {
      if (state.kind === "idle") return state;
      return {
        kind: "prompting",
        selection: state.selection,
        originalText: state.originalText,
      };
    }
    case "accept":
    case "reject":
      return INITIAL_INLINE_EDIT_STATE;
  }
}

/** Apply an accepted inline AI edit to the full document text and return updated text + caret. */
export function applyInlineEditAcceptance(
  documentText: string,
  selection: SelectionRange,
  proposedText: string,
): { text: string; selectionStart: number; selectionEnd: number } {
  const start = Math.max(0, Math.min(selection.start, documentText.length));
  const end = Math.max(start, Math.min(selection.end, documentText.length));
  const text = documentText.slice(0, start) + proposedText +
    documentText.slice(end);
  const caret = start + proposedText.length;
  return { text, selectionStart: caret, selectionEnd: caret };
}

export interface InlineEditPromptInput {
  path?: string;
  language?: string;
  before: string;
  selection: string;
  after: string;
  instruction: string;
  maxBeforeChars?: number;
  maxAfterChars?: number;
}

/** Build a tightly scoped FIM/selection prompt instructing the model to emit replacement code only. */
export function buildInlineEditPrompt(
  input: InlineEditPromptInput,
): { system: string; user: string } {
  const maxBefore = Math.max(0, input.maxBeforeChars ?? 3000);
  const maxAfter = Math.max(0, input.maxAfterChars ?? 1500);
  const before = maxBefore === 0
    ? ""
    : input.before.length > maxBefore
    ? input.before.slice(-maxBefore)
    : input.before;
  const after = maxAfter === 0
    ? ""
    : input.after.length > maxAfter
    ? input.after.slice(0, maxAfter)
    : input.after;
  const lang = input.language?.trim() || "text";
  const fileLabel = input.path?.trim() || "untitled";
  const isInsert = input.selection.length === 0;

  const system = [
    "You are an expert code editor assistant.",
    isInsert
      ? "Generate ONLY the code to insert at the cursor position."
      : "Rewrite ONLY the selected code according to the user's instruction.",
    "Preserve indentation, coding style, and surrounding context.",
    "Output ONLY raw code with no prose, no explanations, and no markdown code fences unless the file itself is Markdown.",
  ].join(" ");

  const parts = [
    `File: ${fileLabel} (${lang})`,
    `Instruction: ${input.instruction.trim()}`,
    "",
    "<before>",
    before,
    "</before>",
    isInsert ? "<cursor />" : `<selection>\n${input.selection}\n</selection>`,
    "<after>",
    after,
    "</after>",
    "",
    isInsert
      ? "Return ONLY the code to insert at <cursor />:"
      : "Return ONLY the replacement code for <selection>:",
  ];

  return { system, user: parts.join("\n") };
}

/**
 * Normalize line endings and cleanly strip markdown code fences (` ```lang ... ``` `)
 * if a model wrapped its edited code output in a fenced block.
 */
export function extractEditedCode(raw: string): string {
  const norm = raw.replace(/\r\n?/g, "\n");
  if (!norm) return "";

  const trimmed = norm.trim();
  // Exact single fenced code block (the most common model wrapping)
  const exactFence = /^```[^\n`]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  if (exactFence) {
    return exactFence[1];
  }
  // Empty fenced block like ```ts\n```
  if (/^```[^\n`]*\n?```$/.test(trimmed)) {
    return "";
  }

  // Opening fence without closing fence (e.g. mid-stream preview)
  const openOnly = /^```[^\n`]*\n([\s\S]*)$/.exec(trimmed);
  if (openOnly && !openOnly[1].includes("```")) {
    return openOnly[1];
  }

  // Brief preamble/postamble around a single fenced code block
  const embeddedMatches = [...norm.matchAll(/```[^\n`]*\n([\s\S]*?)\n?```/g)];
  if (embeddedMatches.length === 1) {
    return embeddedMatches[0][1];
  }

  return norm;
}

const MAX_LCS_LINES = 350;

/**
 * Compute a line-level diff preview between `originalText` and `proposedText`
 * using LCS (with a bounded prefix/suffix fallback for very large selections).
 */
export function computeInlineDiff(
  originalText: string,
  proposedText: string,
): InlineDiffLine[] {
  const normOld = originalText.replace(/\r\n?/g, "\n");
  const normNew = proposedText.replace(/\r\n?/g, "\n");

  if (normOld === "" && normNew === "") return [];
  const oldLines = normOld === "" ? [] : normOld.split("\n");
  const newLines = normNew === "" ? [] : normNew.split("\n");

  if (oldLines.length === 0) {
    return newLines.map((text, idx) => ({
      kind: "added",
      text,
      newLine: idx + 1,
    }));
  }
  if (newLines.length === 0) {
    return oldLines.map((text, idx) => ({
      kind: "removed",
      text,
      oldLine: idx + 1,
    }));
  }

  // Trim identical prefix and suffix lines first (keeps LCS table tiny & fast).
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] ===
      newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const out: InlineDiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    out.push({
      kind: "context",
      text: oldLines[i],
      oldLine: i + 1,
      newLine: i + 1,
    });
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  if (midOld.length > MAX_LCS_LINES || midNew.length > MAX_LCS_LINES) {
    for (let i = 0; i < midOld.length; i++) {
      out.push({
        kind: "removed",
        text: midOld[i],
        oldLine: prefix + i + 1,
      });
    }
    for (let j = 0; j < midNew.length; j++) {
      out.push({
        kind: "added",
        text: midNew[j],
        newLine: prefix + j + 1,
      });
    }
  } else if (midOld.length > 0 || midNew.length > 0) {
    const n = midOld.length;
    const m = midNew.length;
    // DP table of LCS lengths from (i, j) to end.
    const dp: Uint32Array[] = Array.from(
      { length: n + 1 },
      () => new Uint32Array(m + 1),
    );
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = midOld[i] === midNew[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midOld[i] === midNew[j]) {
        out.push({
          kind: "context",
          text: midOld[i],
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({
          kind: "removed",
          text: midOld[i],
          oldLine: prefix + i + 1,
        });
        i++;
      } else {
        out.push({
          kind: "added",
          text: midNew[j],
          newLine: prefix + j + 1,
        });
        j++;
      }
    }
    while (i < n) {
      out.push({
        kind: "removed",
        text: midOld[i],
        oldLine: prefix + i + 1,
      });
      i++;
    }
    while (j < m) {
      out.push({
        kind: "added",
        text: midNew[j],
        newLine: prefix + j + 1,
      });
      j++;
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = oldLines.length - suffix + k;
    const newIdx = newLines.length - suffix + k;
    out.push({
      kind: "context",
      text: oldLines[oldIdx],
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
    });
  }

  return out;
}

// -----------------------------------------------------------------------------
// Tab Next-Edit / Ghost-Text Prediction state machine & FIM helpers
// -----------------------------------------------------------------------------

export type GhostPredictionState =
  | { kind: "idle" }
  | { kind: "debouncing"; cursorOffset: number; version: number }
  | {
    kind: "fetching";
    cursorOffset: number;
    version: number;
    requestId: number;
  }
  | {
    kind: "showing";
    cursorOffset: number;
    version: number;
    text: string;
  };

export type GhostPredictionAction =
  | { type: "schedule"; cursorOffset: number; version: number }
  | {
    type: "startFetch";
    cursorOffset: number;
    version: number;
    requestId: number;
  }
  | {
    type: "receive";
    requestId: number;
    cursorOffset: number;
    version: number;
    text: string;
  }
  | { type: "dismiss" }
  | { type: "cursorOrDocChanged"; cursorOffset: number; version: number };

export const INITIAL_GHOST_PREDICTION_STATE: GhostPredictionState = {
  kind: "idle",
};

/**
 * Pure state machine reducer for debounced ghost-text prediction.
 * Strictly rejects stale responses whenever `requestId`, `version`, or `cursorOffset` changed.
 */
export function reduceGhostPrediction(
  state: GhostPredictionState,
  action: GhostPredictionAction,
): GhostPredictionState {
  switch (action.type) {
    case "schedule":
      return {
        kind: "debouncing",
        cursorOffset: Math.max(0, action.cursorOffset),
        version: action.version,
      };
    case "startFetch": {
      if (
        state.kind !== "debouncing" ||
        state.cursorOffset !== action.cursorOffset ||
        state.version !== action.version
      ) {
        return state;
      }
      return {
        kind: "fetching",
        cursorOffset: state.cursorOffset,
        version: state.version,
        requestId: action.requestId,
      };
    }
    case "receive": {
      if (
        state.kind !== "fetching" ||
        state.requestId !== action.requestId ||
        state.cursorOffset !== action.cursorOffset ||
        state.version !== action.version
      ) {
        return state;
      }
      const cleaned = sanitizePredictionText(action.text);
      if (!cleaned) return INITIAL_GHOST_PREDICTION_STATE;
      return {
        kind: "showing",
        cursorOffset: state.cursorOffset,
        version: state.version,
        text: cleaned,
      };
    }
    case "cursorOrDocChanged": {
      if (state.kind === "idle") return state;
      if (
        state.cursorOffset === action.cursorOffset &&
        state.version === action.version
      ) {
        return state;
      }
      return INITIAL_GHOST_PREDICTION_STATE;
    }
    case "dismiss":
      return INITIAL_GHOST_PREDICTION_STATE;
  }
}

/**
 * Slice a bounded Fill-in-the-Middle (FIM) prefix & suffix window around `cursorOffset`.
 */
export function buildFimContext(
  text: string,
  cursorOffset: number,
  maxPrefixChars = 3000,
  maxSuffixChars = 1000,
): { prefix: string; suffix: string; clampedOffset: number } {
  const clampedOffset = Math.max(0, Math.min(cursorOffset, text.length));
  const maxPre = Math.max(0, maxPrefixChars);
  const maxSuf = Math.max(0, maxSuffixChars);
  const prefixStart = Math.max(0, clampedOffset - maxPre);
  const suffixEnd = Math.min(text.length, clampedOffset + maxSuf);
  return {
    prefix: maxPre === 0 ? "" : text.slice(prefixStart, clampedOffset),
    suffix: maxSuf === 0 ? "" : text.slice(clampedOffset, suffixEnd),
    clampedOffset,
  };
}

/** Clean up raw model prediction text (strip fences, normalize CRLF, cap length, trim suffix overlap). */
export function sanitizePredictionText(raw: string, suffix = ""): string {
  if (!raw) return "";
  let text = extractEditedCode(raw).replace(/\r\n?/g, "\n");
  // Drop FIM sentinel tokens if any model leaked them.
  text = text.replace(
    /<\|(?:fim_prefix|fim_suffix|fim_middle|endoftext|file_sep)\|>/g,
    "",
  );
  // Cap to a reasonable inline ghost suggestion (max 8 lines / 400 chars).
  const lines = text.split("\n");
  if (lines.length > 8) text = lines.slice(0, 8).join("\n");
  if (text.length > 400) text = text.slice(0, 400);

  // Trim trailing overlap with the immediately following suffix so we don't duplicate closing text.
  if (suffix && text) {
    const sufFirstLine = suffix.split(/\r?\n/, 1)[0] ?? "";
    if (sufFirstLine.length > 0) {
      const maxOverlap = Math.min(text.length, sufFirstLine.length);
      for (let len = maxOverlap; len >= 1; len--) {
        if (text.endsWith(sufFirstLine.slice(0, len))) {
          text = text.slice(0, text.length - len);
          break;
        }
      }
    }
  }

  return text.trim().length === 0 ? "" : text;
}

/** Accept the full ghost-text prediction at `cursorOffset` (`Tab`). */
export function acceptFullPrediction(
  text: string,
  cursorOffset: number,
  prediction: string,
): { text: string; cursorOffset: number; nextState: GhostPredictionState } {
  const clamped = Math.max(0, Math.min(cursorOffset, text.length));
  const nextText = text.slice(0, clamped) + prediction + text.slice(clamped);
  return {
    text: nextText,
    cursorOffset: clamped + prediction.length,
    nextState: INITIAL_GHOST_PREDICTION_STATE,
  };
}

/**
 * Accept only the next word/token of the ghost-text prediction (`Cmd+Right` / `Ctrl+Right`).
 * Keeps any remaining ghost text in `showing` state at the updated `cursorOffset` and `nextVersion`.
 */
export function acceptNextWordPrediction(
  text: string,
  cursorOffset: number,
  prediction: string,
  nextVersion = 0,
): {
  text: string;
  cursorOffset: number;
  accepted: string;
  remaining: string;
  nextState: GhostPredictionState;
} {
  const clamped = Math.max(0, Math.min(cursorOffset, text.length));
  if (!prediction) {
    return {
      text,
      cursorOffset: clamped,
      accepted: "",
      remaining: "",
      nextState: INITIAL_GHOST_PREDICTION_STATE,
    };
  }

  // Match leading horizontal whitespace + one identifier/number word, OR a newline + indent,
  // OR leading whitespace + one punctuation run.
  const m = /^(\n[ \t]*|[ \t]*[A-Za-z0-9_$]+|[ \t]*[^\sA-Za-z0-9_$]+|[ \t]+)/
    .exec(prediction);
  const accepted = m ? m[0] : prediction[0];
  const remaining = prediction.slice(accepted.length);
  const nextText = text.slice(0, clamped) + accepted + text.slice(clamped);
  const nextCursor = clamped + accepted.length;

  return {
    text: nextText,
    cursorOffset: nextCursor,
    accepted,
    remaining,
    nextState: remaining.length > 0
      ? {
        kind: "showing",
        cursorOffset: nextCursor,
        version: nextVersion,
        text: remaining,
      }
      : INITIAL_GHOST_PREDICTION_STATE,
  };
}
