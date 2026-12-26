// Unit tests for Issue #266 — Editor AI: Inline Cmd+K Selection Edit + Tab Next-Edit Prediction
// Covers sensitive-file exclusion, InlineEditState & GhostPredictionState reducers,
// extractEditedCode, buildFimContext, computeInlineDiff, EditorAiSettings, and
// desktop/editor-ai.ts backend defense-in-depth, streaming, FIM, and cancellation.

import { assert, assertEquals, assertRejects } from "@std/assert";
import type {
  ChatOptions,
  ChatResponse,
  Message,
  Provider,
  StreamChunk,
  Tool,
} from "@rullama/core";
import {
  acceptFullPrediction,
  acceptNextWordPrediction,
  AI_PAUSED_SENSITIVE_NOTICE,
  aiExcludedReason,
  applyInlineEditAcceptance,
  buildFimContext,
  buildInlineEditPrompt,
  computeInlineDiff,
  DEFAULT_EDITOR_AI_SETTINGS,
  EDITOR_AI_STORAGE_KEY,
  type EditorAiChunkEvent,
  editorAiStatusLabel,
  extractEditedCode,
  INITIAL_GHOST_PREDICTION_STATE,
  INITIAL_INLINE_EDIT_STATE,
  isAiExcludedPath,
  loadEditorAiSettings,
  reduceGhostPrediction,
  reduceInlineEdit,
  sanitizeEditorAiSettings,
  sanitizePredictionText,
  saveEditorAiSettings,
} from "../lib/editor/ai-edit.ts";
import { EditorAiService } from "../desktop/editor-ai.ts";

// -----------------------------------------------------------------------------
// 1. Sensitive-file & secret-content exclusion
// -----------------------------------------------------------------------------

Deno.test("editor AI: isAiExcludedPath blocks secret/credential/key files and allows normal code", () => {
  const blocked = [
    "/repo/.env",
    "/repo/.env.local",
    "/repo/.env.production",
    "/repo/certs/server.pem",
    "/repo/certs/private.key",
    "/Users/alice/.ssh/id_rsa",
    "/Users/alice/.ssh/id_ed25519",
    "/Users/alice/.ssh/id_ed25519.pub",
    "C:\\Users\\alice\\.ssh\\id_ed25519",
    "/repo/credentials.json",
    "/repo/config/my_secret.ts",
    "/repo/app.SECRET.yaml",
    "/repo/secrets/db.toml",
    "/Users/alice/.npmrc",
    "/Users/alice/.netrc",
    "/repo/kubeconfig",
    "/Users/alice/.kube/config",
    "/Users/alice/.aws/credentials",
  ];
  for (const path of blocked) {
    assert(isAiExcludedPath(path), `expected ${path} to be excluded`);
    assert(aiExcludedReason(path) !== null, `expected reason for ${path}`);
  }

  const allowed = [
    "/repo/src/normal.ts",
    "/repo/app/editor-tile.tsx",
    "/repo/lib/env_config.ts",
    "/repo/README.md",
    "/repo/package.json",
    "untitled:1",
    "",
    undefined,
  ];
  for (const path of allowed) {
    assert(!isAiExcludedPath(path), `expected ${String(path)} to be allowed`);
    assertEquals(aiExcludedReason(path), null);
  }
});

// -----------------------------------------------------------------------------
// 2. Inline Cmd+K Edit state machine & stale requestId rejection
// -----------------------------------------------------------------------------

Deno.test("editor AI: InlineEditState transitions through idle -> prompting -> streaming -> reviewing -> accept/reject/retry/error", () => {
  const sel = { start: 10, end: 25 };
  let s = INITIAL_INLINE_EDIT_STATE;
  assertEquals(s.kind, "idle");

  // Open prompting
  s = reduceInlineEdit(s, {
    type: "open",
    selection: { start: 25, end: 10 }, // reversed range normalized
    originalText: "const x = 1;",
  });
  assertEquals(s, {
    kind: "prompting",
    selection: sel,
    originalText: "const x = 1;",
  });

  // Blank prompt ignored
  assertEquals(
    reduceInlineEdit(s, { type: "submit", prompt: "   ", requestId: 1 }),
    s,
  );

  // Submit -> streaming
  s = reduceInlineEdit(s, {
    type: "submit",
    prompt: "make x a const string",
    requestId: 42,
  });
  assertEquals(s.kind, "streaming");
  if (s.kind !== "streaming") throw new Error("unreachable");
  assertEquals(s.requestId, 42);
  assertEquals(s.proposedText, "");

  // Stale chunk ignored
  const afterStaleChunk = reduceInlineEdit(s, {
    type: "chunk",
    requestId: 99,
    delta: "WRONG",
  });
  assertEquals(afterStaleChunk, s);

  // Valid chunks accumulate
  s = reduceInlineEdit(s, {
    type: "chunk",
    requestId: 42,
    delta: "```ts\nconst x = ",
  });
  s = reduceInlineEdit(s, {
    type: "chunk",
    requestId: 42,
    delta: '"one";\n```',
  });
  assertEquals(s.kind, "streaming");
  if (s.kind !== "streaming") throw new Error("unreachable");
  assertEquals(s.proposedText, '```ts\nconst x = "one";\n```');

  // Stale complete & stale fail ignored
  assertEquals(
    reduceInlineEdit(s, {
      type: "complete",
      requestId: 41,
      fullText: "stale",
    }),
    s,
  );
  assertEquals(
    reduceInlineEdit(s, {
      type: "fail",
      requestId: 41,
      message: "stale error",
    }),
    s,
  );

  // Valid complete -> reviewing with extracted code & diffLines
  s = reduceInlineEdit(s, { type: "complete", requestId: 42 });
  assertEquals(s.kind, "reviewing");
  if (s.kind !== "reviewing") throw new Error("unreachable");
  assertEquals(s.proposedText, 'const x = "one";');
  assertEquals(s.diffLines, [
    { kind: "removed", text: "const x = 1;", oldLine: 1 },
    { kind: "added", text: 'const x = "one";', newLine: 1 },
  ]);

  // Retry returns to prompting preserving selection & originalText
  const retried = reduceInlineEdit(s, { type: "retry" });
  assertEquals(retried, {
    kind: "prompting",
    selection: sel,
    originalText: "const x = 1;",
  });

  // Error transition from streaming
  let errState = reduceInlineEdit(retried, {
    type: "submit",
    prompt: "refactor",
    requestId: 43,
  });
  errState = reduceInlineEdit(errState, {
    type: "fail",
    requestId: 43,
    message: "Ollama unreachable",
  });
  assertEquals(errState, {
    kind: "error",
    selection: sel,
    originalText: "const x = 1;",
    message: "Ollama unreachable",
  });

  // Accept & reject reset to idle
  assertEquals(reduceInlineEdit(s, { type: "accept" }), { kind: "idle" });
  assertEquals(reduceInlineEdit(errState, { type: "reject" }), {
    kind: "idle",
  });

  // applyInlineEditAcceptance replaces exact range
  const applied = applyInlineEditAcceptance(
    "header\nconst x = 1;\nfooter",
    { start: 7, end: 19 },
    'const x = "one";',
  );
  assertEquals(applied.text, 'header\nconst x = "one";\nfooter');
  assertEquals(applied.selectionStart, 23);
  assertEquals(applied.selectionEnd, 23);
});

// -----------------------------------------------------------------------------
// 3. Ghost-Text Prediction state machine & strict stale rejection
// -----------------------------------------------------------------------------

Deno.test("editor AI: GhostPredictionState transitions and strictly rejects stale version/cursorOffset/requestId", () => {
  let g = INITIAL_GHOST_PREDICTION_STATE;
  assertEquals(g.kind, "idle");

  // Schedule debouncing
  g = reduceGhostPrediction(g, {
    type: "schedule",
    cursorOffset: 15,
    version: 3,
  });
  assertEquals(g, { kind: "debouncing", cursorOffset: 15, version: 3 });

  // Stale startFetch (wrong version or cursor) rejected
  assertEquals(
    reduceGhostPrediction(g, {
      type: "startFetch",
      cursorOffset: 15,
      version: 2,
      requestId: 7,
    }),
    g,
  );
  assertEquals(
    reduceGhostPrediction(g, {
      type: "startFetch",
      cursorOffset: 16,
      version: 3,
      requestId: 7,
    }),
    g,
  );

  // Matching startFetch -> fetching
  g = reduceGhostPrediction(g, {
    type: "startFetch",
    cursorOffset: 15,
    version: 3,
    requestId: 7,
  });
  assertEquals(g, {
    kind: "fetching",
    cursorOffset: 15,
    version: 3,
    requestId: 7,
  });

  // Stale receive rejected for mismatched requestId, version, or cursorOffset
  assertEquals(
    reduceGhostPrediction(g, {
      type: "receive",
      requestId: 6,
      cursorOffset: 15,
      version: 3,
      text: "wrong",
    }),
    g,
  );
  assertEquals(
    reduceGhostPrediction(g, {
      type: "receive",
      requestId: 7,
      cursorOffset: 15,
      version: 4,
      text: "wrong",
    }),
    g,
  );
  assertEquals(
    reduceGhostPrediction(g, {
      type: "receive",
      requestId: 7,
      cursorOffset: 14,
      version: 3,
      text: "wrong",
    }),
    g,
  );

  // Valid receive -> showing
  g = reduceGhostPrediction(g, {
    type: "receive",
    requestId: 7,
    cursorOffset: 15,
    version: 3,
    text: "return a + b;",
  });
  assertEquals(g, {
    kind: "showing",
    cursorOffset: 15,
    version: 3,
    text: "return a + b;",
  });

  // Cursor move or document edit dismisses immediately
  assertEquals(
    reduceGhostPrediction(g, {
      type: "cursorOrDocChanged",
      cursorOffset: 16,
      version: 3,
    }),
    { kind: "idle" },
  );
  assertEquals(
    reduceGhostPrediction(g, {
      type: "cursorOrDocChanged",
      cursorOffset: 15,
      version: 4,
    }),
    { kind: "idle" },
  );
  // No-op when cursor & version match
  assertEquals(
    reduceGhostPrediction(g, {
      type: "cursorOrDocChanged",
      cursorOffset: 15,
      version: 3,
    }),
    g,
  );

  // Full acceptance (Tab)
  const doc = "function add() {\n  ";
  const full = acceptFullPrediction(doc, doc.length, "return a + b;");
  assertEquals(full.text, "function add() {\n  return a + b;");
  assertEquals(full.cursorOffset, doc.length + "return a + b;".length);
  assertEquals(full.nextState, { kind: "idle" });

  // Word-by-word acceptance (Cmd+Right / Ctrl+Right)
  const step1 = acceptNextWordPrediction(doc, doc.length, "return a + b;", 4);
  assertEquals(step1.accepted, "return");
  assertEquals(step1.remaining, " a + b;");
  assertEquals(step1.text, "function add() {\n  return");
  assertEquals(step1.nextState, {
    kind: "showing",
    cursorOffset: doc.length + 6,
    version: 4,
    text: " a + b;",
  });

  const step2 = acceptNextWordPrediction(
    step1.text,
    step1.cursorOffset,
    step1.remaining,
    5,
  );
  assertEquals(step2.accepted, " a");
  assertEquals(step2.remaining, " + b;");
  assertEquals(step2.text, "function add() {\n  return a");
});

// -----------------------------------------------------------------------------
// 4. extractEditedCode, buildFimContext, buildInlineEditPrompt, computeInlineDiff
// -----------------------------------------------------------------------------

Deno.test("editor AI: extractEditedCode strips markdown fences and normalizes CRLF", () => {
  assertEquals(extractEditedCode("const a = 1;"), "const a = 1;");
  assertEquals(
    extractEditedCode("```typescript\r\nconst a = 1;\r\nconst b = 2;\r\n```"),
    "const a = 1;\nconst b = 2;",
  );
  assertEquals(
    extractEditedCode("  ```\n  indented()\n```  "),
    "  indented()",
  );
  assertEquals(
    extractEditedCode("Here is the updated code:\n```ts\nreturn 42;\n```\n"),
    "return 42;",
  );
  // Streaming unclosed fence preview
  assertEquals(
    extractEditedCode("```ts\nconst x = 1;"),
    "const x = 1;",
  );
  // Empty fenced block
  assertEquals(extractEditedCode("```ts\n```"), "");
  // Plain CRLF preserved without stripping leading indentation
  assertEquals(
    extractEditedCode("  line1\r\n  line2\r\n"),
    "  line1\n  line2\n",
  );
});

Deno.test("editor AI: buildFimContext truncates prefix/suffix at exact boundaries and clamps cursor", () => {
  const text = "0123456789abcdefghij";
  assertEquals(buildFimContext(text, 10, 4, 5), {
    prefix: "6789",
    suffix: "abcde",
    clampedOffset: 10,
  });
  // Clamps below 0 and past end
  assertEquals(buildFimContext(text, -5, 4, 4), {
    prefix: "",
    suffix: "0123",
    clampedOffset: 0,
  });
  assertEquals(buildFimContext(text, 999, 4, 4), {
    prefix: "ghij",
    suffix: "",
    clampedOffset: text.length,
  });

  // Prompt builder includes bounded context and switches wording for insert vs selection
  const selPrompt = buildInlineEditPrompt({
    path: "/repo/a.ts",
    language: "TypeScript",
    before: "x".repeat(50),
    selection: "old()",
    after: "y".repeat(50),
    instruction: "rename to newFn",
    maxBeforeChars: 10,
    maxAfterChars: 8,
  });
  assert(selPrompt.user.includes("<selection>\nold()\n</selection>"));
  assert(selPrompt.user.includes("x".repeat(10)));
  assert(!selPrompt.user.includes("x".repeat(11)));
  assert(selPrompt.user.includes("y".repeat(8)));
  assert(!selPrompt.user.includes("y".repeat(9)));

  const insPrompt = buildInlineEditPrompt({
    path: "/repo/a.ts",
    before: "const a = 1;\n",
    selection: "",
    after: "",
    instruction: "add helper",
  });
  assert(insPrompt.user.includes("<cursor />"));
  assert(insPrompt.system.includes("insert at the cursor"));
});

Deno.test("editor AI: computeInlineDiff produces accurate line-level context, removed, and added lines", () => {
  assertEquals(computeInlineDiff("", ""), []);
  assertEquals(computeInlineDiff("", "a\nb"), [
    { kind: "added", text: "a", newLine: 1 },
    { kind: "added", text: "b", newLine: 2 },
  ]);
  assertEquals(computeInlineDiff("a\nb", ""), [
    { kind: "removed", text: "a", oldLine: 1 },
    { kind: "removed", text: "b", oldLine: 2 },
  ]);

  const diff = computeInlineDiff(
    "line1\nold2\nline3\nold4",
    "line1\nnew2a\nnew2b\nline3\nold4",
  );
  assertEquals(diff, [
    { kind: "context", text: "line1", oldLine: 1, newLine: 1 },
    { kind: "removed", text: "old2", oldLine: 2 },
    { kind: "added", text: "new2a", newLine: 2 },
    { kind: "added", text: "new2b", newLine: 3 },
    { kind: "context", text: "line3", oldLine: 3, newLine: 4 },
    { kind: "context", text: "old4", oldLine: 4, newLine: 5 },
  ]);
});

Deno.test("editor AI: settings sanitization, persistence, status labels, and prediction overlap trimming", () => {
  assertEquals(DEFAULT_EDITOR_AI_SETTINGS, {
    provider: "off",
    inlineEditEnabled: true,
    predictionEnabled: true,
    ollamaModel: "",
    debounceMs: 450,
  });

  const clean = sanitizeEditorAiSettings({
    provider: "ollama",
    inlineEditEnabled: false,
    predictionEnabled: true,
    ollamaModel: "  qwen2.5-coder:7b  ",
    debounceMs: 99999,
  });
  assertEquals(clean, {
    provider: "ollama",
    inlineEditEnabled: false,
    predictionEnabled: true,
    ollamaModel: "qwen2.5-coder:7b",
    debounceMs: 3000,
  });

  // Invalid values fall back safely
  assertEquals(
    sanitizeEditorAiSettings({ provider: "bogus", debounceMs: 50 }),
    {
      ...DEFAULT_EDITOR_AI_SETTINGS,
      debounceMs: 150,
    },
  );

  // Storage round-trip
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };
  assert(saveEditorAiSettings(clean, storage));
  assert(mem.has(EDITOR_AI_STORAGE_KEY));
  assertEquals(loadEditorAiSettings(storage), clean);

  // Status labels
  assertEquals(
    editorAiStatusLabel(DEFAULT_EDITOR_AI_SETTINGS, "/repo/a.ts").label,
    "AI: Off",
  );
  assertEquals(
    editorAiStatusLabel(clean, "/repo/a.ts").label,
    "AI: Local (Ollama)",
  );
  assertEquals(
    editorAiStatusLabel({ ...clean, provider: "anthropic" }, "/repo/a.ts")
      .label,
    "AI: Cloud (Claude)",
  );
  assertEquals(
    editorAiStatusLabel({ ...clean, provider: "codex" }, "/repo/a.ts").label,
    "AI: Cloud (Codex)",
  );
  assertEquals(
    editorAiStatusLabel(clean, "/repo/.env.local").label,
    "AI: Paused (sensitive file)",
  );

  // Prediction suffix overlap trimming & FIM sentinel cleanup
  assertEquals(
    sanitizePredictionText("foo(bar)", ") + 1"),
    "foo(bar",
  );
  assertEquals(
    sanitizePredictionText("```ts\nconst n = 1;<|endoftext|>\n```"),
    "const n = 1;",
  );
});

// -----------------------------------------------------------------------------
// 5. Backend EditorAiService defense-in-depth, streaming, FIM, and cancel
// -----------------------------------------------------------------------------

Deno.test("editor AI backend: blocks sensitive files, streams Ollama inline edit, runs Ollama FIM predict, and cancels in-flight requests", async () => {
  let providerCalled = false;
  let fetchCalled = false;
  const emitted: EditorAiChunkEvent[] = [];

  const svc = new EditorAiService({
    detectOllama: () => Promise.resolve(["qwen2.5-coder:7b", "llama3:8b"]),
    emit: (ev) => emitted.push(ev),
    createOllamaProvider: () =>
      ({
        name: "mock-ollama",
        chat(): Promise<ChatResponse> {
          throw new Error("unused");
        },
        async *streamChat(
          _messages: Message[],
          _tools: Tool[] | undefined,
          options: ChatOptions,
        ): AsyncIterable<StreamChunk> {
          providerCalled = true;
          yield { type: "text", text: "```ts\nconst sum = " };
          if (options.signal?.aborted) return;
          yield { type: "text", text: "a + b;\n```" };
          yield { type: "done" };
        },
      }) satisfies Provider,
    fetch: (input, init) => {
      fetchCalled = true;
      const url = String(input);
      assert(url.endsWith("/api/generate"), `unexpected url: ${url}`);
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        model: string;
        prompt: string;
        suffix: string;
        stream: boolean;
      };
      assertEquals(body.model, "qwen2.5-coder:7b");
      assertEquals(body.prompt, "const x = ");
      assertEquals(body.suffix, ";");
      assertEquals(body.stream, false);
      return Promise.resolve(
        new Response(JSON.stringify({ response: "42;" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    },
  });

  // Defense-in-depth: sensitive files rejected before provider or fetch is touched
  await assertRejects(
    () =>
      svc.inlineEdit({
        requestId: 1,
        path: "/repo/.env.production",
        before: "",
        selection: "API_KEY=secret",
        after: "",
        instruction: "format",
        provider: "ollama",
      }),
    Error,
    AI_PAUSED_SENSITIVE_NOTICE,
  );
  const blockedPred = await svc.predict({
    requestId: 2,
    path: "/Users/alice/.ssh/id_ed25519",
    prefix: "-----BEGIN",
    suffix: "",
    provider: "ollama",
  });
  assertEquals(blockedPred.text, "");
  assertEquals(providerCalled, false);
  assertEquals(fetchCalled, false);

  // Streaming inline edit via Ollama provider
  const editRes = await svc.inlineEdit({
    requestId: 10,
    path: "/repo/math.ts",
    language: "TypeScript",
    before: "function add(a: number, b: number) {\n  ",
    selection: "return 0;",
    after: "\n}",
    instruction: "compute sum",
    provider: "ollama",
  });
  assertEquals(editRes.requestId, 10);
  assertEquals(editRes.text, "const sum = a + b;");
  assert(emitted.some((e) => e.requestId === 10 && e.delta.includes("sum")));
  assert(emitted.some((e) => e.requestId === 10 && e.done === true));

  // Ollama /api/generate FIM prediction trims trailing suffix overlap (";")
  const predRes = await svc.predict({
    requestId: 11,
    path: "/repo/math.ts",
    language: "TypeScript",
    prefix: "const x = ",
    suffix: ";",
    provider: "ollama",
  });
  assertEquals(predRes.text, "42");

  // Cancellation aborts an in-flight prediction cleanly
  let abortObserved = false;
  const cancelSvc = new EditorAiService({
    detectOllama: () => Promise.resolve(["qwen2.5-coder:7b"]),
    fetch: (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          abortObserved = true;
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      }),
  });
  const pending = cancelSvc.predict({
    requestId: 77,
    path: "/repo/math.ts",
    prefix: "const x = ",
    suffix: "",
    provider: "ollama",
  });
  // Allow detectOllama microtask to resolve and register fetch listener
  await new Promise((r) => setTimeout(r, 15));
  assertEquals(cancelSvc.cancel(77), { cancelled: true });
  const cancelledRes = await pending;
  assertEquals(abortObserved, true);
  assertEquals(cancelledRes.cancelled, true);
  assertEquals(cancelledRes.text, "");
});
