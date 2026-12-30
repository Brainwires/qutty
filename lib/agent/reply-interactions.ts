/**
 * Inline reply interactions for agent conversations (Feature #4):
 *
 * - **Sticky Review Notes**: attach quoted review comments to specific reply spans and format
 *   them as numbered review feedback ready to prepend to the next user prompt.
 * - **Fork Conversation from Any Message**: branch a conversation immutably at any message id.
 * - **Runnable Shell Command Blocks**: extract executable shell code fences from markdown replies,
 *   strip leading `$ ` prompts safely, and flag destructive patterns.
 * - **Editable Follow-Up Queue**: enqueue, edit, reorder, remove, pop, or drain queued follow-ups.
 * - **Suggested Next Steps**: derive 1..3 crisp, context-aware next-step prompt chips from a reply.
 *
 * Pure and client-safe (no DOM or Deno runtime dependencies).
 *
 * @module
 */

// ---------------------------------------------------------------------------
// 1. Sticky Review Notes
// ---------------------------------------------------------------------------

/** A user review note anchored to a quote from an assistant reply. */
export interface ReplyStickyNote {
  id: string;
  messageId: string;
  quote: string;
  note: string;
  createdAt: number;
}

/** Input for creating a new sticky review note. */
export interface AddStickyNoteInput {
  messageId: string;
  quote: string;
  note: string;
  id?: string;
  createdAt?: number;
}

const MAX_QUOTE_PROMPT_CHARS = 600;
const MAX_SUMMARY_EXCERPT_CHARS = 72;

function nextUniqueId(
  prefix: string,
  existingIds: ReadonlySet<string>,
  timestamp: number,
): string {
  let seq = existingIds.size + 1;
  let candidate = `${prefix}-${timestamp}-${seq}`;
  while (existingIds.has(candidate)) {
    seq++;
    candidate = `${prefix}-${timestamp}-${seq}`;
  }
  return candidate;
}

/** Add a sticky review note without mutating `notes`. Ignores blank notes or missing message ids. */
export function addStickyNote(
  notes: readonly ReplyStickyNote[],
  input: AddStickyNoteInput,
): ReplyStickyNote[] {
  const messageId = input.messageId.trim();
  const note = input.note.trim();
  const quote = input.quote.trim();
  if (!messageId || !note) return notes.map((n) => ({ ...n }));

  const createdAt = input.createdAt ?? Date.now();
  const existingIds = new Set(notes.map((n) => n.id));
  const id = input.id?.trim() || nextUniqueId("sticky", existingIds, createdAt);

  return [
    ...notes.map((n) => ({ ...n })),
    { id, messageId, quote, note, createdAt },
  ];
}

/** Update the body of an existing sticky note by `id`. Blank updates are ignored. */
export function updateStickyNote(
  notes: readonly ReplyStickyNote[],
  id: string,
  nextNote: string,
): ReplyStickyNote[] {
  const trimmed = nextNote.trim();
  if (!trimmed) return notes.map((n) => ({ ...n }));
  return notes.map((n) => n.id === id ? { ...n, note: trimmed } : { ...n });
}

/** Remove a sticky note by `id` without mutating `notes`. */
export function removeStickyNote(
  notes: readonly ReplyStickyNote[],
  id: string,
): ReplyStickyNote[] {
  return notes.filter((n) => n.id !== id).map((n) => ({ ...n }));
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Format sticky review notes as numbered quoted review feedback ready to prepend to the next user
 * prompt. Returns `""` when there are no non-empty notes.
 */
export function formatStickyNotesPrompt(
  notes: readonly ReplyStickyNote[],
): string {
  const valid = notes.filter((n) => n.note.trim().length > 0);
  if (valid.length === 0) return "";

  const entries = valid.map((item, idx) => {
    const num = `${idx + 1}.`;
    const quote = truncateText(
      item.quote.replace(/\r\n?/g, "\n").trim(),
      MAX_QUOTE_PROMPT_CHARS,
    );
    const note = item.note.replace(/\r\n?/g, "\n").trim();
    if (!quote) {
      return `${num} Note: ${note}`;
    }
    const quotedLines = quote
      .split("\n")
      .map((line, lineIdx) =>
        lineIdx === 0 ? `${num} > ${line}` : `   > ${line}`
      )
      .join("\n");
    return `${quotedLines}\n   Note: ${note}`;
  });

  return `Review feedback on previous reply:\n\n${entries.join("\n\n")}`;
}

// ---------------------------------------------------------------------------
// 2. Fork Conversation from Any Message
// ---------------------------------------------------------------------------

/** Minimal message shape required to fork a conversation at any turn. */
export interface ForkableMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  at?: number;
}

/** Result of forking a conversation at a specific message id. */
export type ForkConversationResult =
  | {
    ok: true;
    forkedMessages: ForkableMessage[];
    parentMessageId: string;
    summary: string;
  }
  | {
    ok: false;
    error: string;
  };

/**
 * Create an immutable forked copy of `messages` up to and including `messageId`.
 * Never mutates the original array or its message objects.
 */
export function forkConversationAt(
  messages: readonly ForkableMessage[],
  messageId: string,
): ForkConversationResult {
  const targetId = messageId.trim();
  if (!targetId) {
    return { ok: false, error: "Message id is required to fork conversation." };
  }

  const idx = messages.findIndex((m) => m.id === targetId);
  if (idx < 0) {
    return {
      ok: false,
      error: `Message "${targetId}" was not found in conversation.`,
    };
  }

  const forkedMessages = messages.slice(0, idx + 1).map((m) => ({ ...m }));
  const anchor = forkedMessages[idx];
  const firstLine = anchor.text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0) ?? "";
  const excerpt = firstLine
    ? `: "${truncateText(firstLine, MAX_SUMMARY_EXCERPT_CHARS)}"`
    : "";
  const count = forkedMessages.length;
  const noun = count === 1 ? "message" : "messages";
  const summary = `Forked ${count} ${noun} from ${anchor.role} turn${excerpt}`;

  return {
    ok: true,
    forkedMessages,
    parentMessageId: anchor.id,
    summary,
  };
}

// ---------------------------------------------------------------------------
// 3. Runnable Shell Command Blocks
// ---------------------------------------------------------------------------

/** A fenced shell command block extracted from an assistant markdown reply. */
export interface RunnableShellBlock {
  index: number;
  lang: string;
  command: string;
  isDestructive: boolean;
}

const RUNNABLE_SHELL_LANGS = new Set([
  "bash",
  "sh",
  "zsh",
  "shell",
  "pwsh",
  "powershell",
]);

const DESTRUCTIVE_PATTERNS: readonly RegExp[] = [
  // Recursive forced removal of root, home, or top-level wildcards (POSIX).
  /(?:^|[\s;|&(])(?:sudo\s+)?rm\b(?=[^\n;|&]*(?:-[^\s]*r[^\s]*f|-[^\s]*f[^\s]*r|--recursive[^\n;|&]*--force|--force[^\n;|&]*--recursive|-r\s+-f|-f\s+-r))[^\n;|&]*\s+(?:\/(?:\*|\s|$|[;|&)])|~(?:\/\*|\/|\s|$|[;|&)])|\$HOME(?:\/\*|\/|\s|$|[;|&)])|\$\{HOME\}(?:\/\*|\/|\s|$|[;|&)]))/i,
  // PowerShell recursive forced deletion of drive roots.
  /\b(?:remove-item|ri|del|rm)\b[^\n;|&]*-recurse[^\n;|&]*-force[^\n;|&]*(?:[a-z]:\\(?:\*|\s|$|[;|&])|\/(?:\*|\s|$|[;|&]))/i,
  // Force pushing or destructive git history / working-tree wipes.
  /(?:^|[\s;|&(])git\s+push\b[^\n;|&]*(?:\s--force(?:\s|$|[;|&])|\s-f(?:\s|$|[;|&]))/i,
  /(?:^|[\s;|&(])git\s+reset\s+--hard\b/i,
  /(?:^|[\s;|&(])git\s+clean\b[^\n;|&]*-[^\s]*f[^\s]*d|git\s+clean\b[^\n;|&]*-[^\s]*d[^\s]*f/i,
  // Destructive SQL DDL/DML statements.
  /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  // Filesystem / partition / disk formatters and raw device writes.
  /(?:^|[\s;|&(])(?:sudo\s+)?(?:mkfs(?:\.[a-z0-9]+)?|fdisk|parted|wipefs)\b/i,
  /(?:^|[\s;|&(])(?:sudo\s+)?diskutil\s+erase(?:disk|volume)\b/i,
  /(?:^|[\s;|&(])(?:sudo\s+)?dd\b[^\n;|&]*\bof=\/dev\//i,
  // System power-off / reboot or root permission demolition.
  /(?:^|[\s;|&(])(?:sudo\s+)?(?:shutdown|reboot|halt|poweroff)\b/i,
  /(?:^|[\s;|&(])(?:sudo\s+)?chmod\b[^\n;|&]*-R[^\n;|&]*777[^\n;|&]*\s+\/(?:\s|$|[;|&])/i,
  // Classic shell fork bomb.
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  // Piping remote content directly into a shell interpreter.
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da|k|c)?sh\b/i,
  /\b(?:irm|iwr|invoke-restmethod|invoke-webrequest)\b[^\n|]*\|\s*(?:iex|invoke-expression)\b/i,
];

function stripShellPrompts(raw: string, lang: string): string {
  const isPowershell = lang === "pwsh" || lang === "powershell";
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let heredocEnd: string | null = null;
  let inContinuation = false;

  for (const line of lines) {
    if (heredocEnd !== null) {
      out.push(line);
      if (line.trim() === heredocEnd) heredocEnd = null;
      continue;
    }

    let cleaned = line;
    if (!inContinuation) {
      if (isPowershell) {
        cleaned = cleaned.replace(/^\s*PS(?:\s+[^>\n]+)?>\s+/, "");
      } else {
        // Strip leading `$ ` prompt only when `$` is followed by whitespace (preserves `$VAR=...` and `$(cmd)`).
        cleaned = cleaned.replace(/^\s*\$\s+/, "");
      }
    }

    out.push(cleaned);

    const trimmed = cleaned.trimEnd();
    inContinuation = !isPowershell && /(?<!\\)\\$/.test(trimmed);

    // Detect simple POSIX heredoc openers like `cat << 'EOF'` or `<<EOF` so body lines are never modified.
    if (!isPowershell) {
      const hd = /<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/.exec(cleaned);
      if (hd) heredocEnd = hd[1];
    }
  }

  return out.join("\n").trim();
}

function isDestructiveCommand(command: string): boolean {
  // Strip pure comment lines so `# don't run rm -rf /` does not trigger a false positive.
  const executable = command
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  if (!executable.trim()) return false;
  return DESTRUCTIVE_PATTERNS.some((re) => re.test(executable));
}

/**
 * Extract runnable fenced shell blocks (`bash`, `sh`, `zsh`, `shell`, `pwsh`, `powershell`) from
 * markdown text, stripping leading `$ ` / `PS> ` prompts safely and flagging destructive patterns.
 */
export function extractRunnableShellBlocks(
  markdown: string,
): RunnableShellBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: RunnableShellBlock[] = [];

  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)/.exec(lines[i]);
    if (!open) continue;

    const fenceChar = open[1][0];
    const fenceLen = open[1].length;
    const lang = open[2].toLowerCase();

    const body: string[] = [];
    i++;
    while (i < lines.length) {
      const close = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (close.test(lines[i])) break;
      body.push(lines[i]);
      i++;
    }

    if (!RUNNABLE_SHELL_LANGS.has(lang)) continue;

    const command = stripShellPrompts(body.join("\n"), lang);
    if (!command) continue;

    blocks.push({
      index: blocks.length,
      lang,
      command,
      isDestructive: isDestructiveCommand(command),
    });
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// 4. Editable Follow-Up Queue
// ---------------------------------------------------------------------------

/** A queued follow-up prompt waiting to be sent after the current agent turn. */
export interface QueuedFollowUp {
  id: string;
  text: string;
  createdAt: number;
}

/** Optional overrides when enqueueing a follow-up prompt. */
export interface EnqueueFollowUpOptions {
  id?: string;
  createdAt?: number;
}

/** Append a non-empty follow-up prompt to the queue without mutating `queue`. */
export function enqueueFollowUp(
  queue: readonly QueuedFollowUp[],
  text: string,
  opts?: EnqueueFollowUpOptions,
): QueuedFollowUp[] {
  const trimmed = text.trim();
  if (!trimmed) return queue.map((q) => ({ ...q }));

  const createdAt = opts?.createdAt ?? Date.now();
  const existingIds = new Set(queue.map((q) => q.id));
  const id = opts?.id?.trim() ||
    nextUniqueId("followup", existingIds, createdAt);

  return [
    ...queue.map((q) => ({ ...q })),
    { id, text: trimmed, createdAt },
  ];
}

/** Edit the text of a queued follow-up by `id`. Blank edits are ignored. */
export function editFollowUp(
  queue: readonly QueuedFollowUp[],
  id: string,
  nextText: string,
): QueuedFollowUp[] {
  const trimmed = nextText.trim();
  if (!trimmed) return queue.map((q) => ({ ...q }));
  return queue.map((q) => q.id === id ? { ...q, text: trimmed } : { ...q });
}

/** Move a queued follow-up from `fromIdx` to `toIdx` without mutating `queue`. */
export function reorderFollowUp(
  queue: readonly QueuedFollowUp[],
  fromIdx: number,
  toIdx: number,
): QueuedFollowUp[] {
  const copy = queue.map((q) => ({ ...q }));
  if (
    !Number.isInteger(fromIdx) || !Number.isInteger(toIdx) ||
    fromIdx < 0 || fromIdx >= copy.length ||
    toIdx < 0 || toIdx >= copy.length ||
    fromIdx === toIdx
  ) {
    return copy;
  }
  const [moved] = copy.splice(fromIdx, 1);
  copy.splice(toIdx, 0, moved);
  return copy;
}

/** Remove a queued follow-up by `id` without mutating `queue`. */
export function removeFollowUp(
  queue: readonly QueuedFollowUp[],
  id: string,
): QueuedFollowUp[] {
  return queue.filter((q) => q.id !== id).map((q) => ({ ...q }));
}

/** Pop the oldest queued follow-up (FIFO) without mutating `queue`. */
export function popNextFollowUp(
  queue: readonly QueuedFollowUp[],
): { next: QueuedFollowUp | null; remaining: QueuedFollowUp[] } {
  if (queue.length === 0) return { next: null, remaining: [] };
  return {
    next: { ...queue[0] },
    remaining: queue.slice(1).map((q) => ({ ...q })),
  };
}

/** Drain all queued follow-ups into a single combined prompt and an empty remaining queue. */
export function drainAllFollowUps(
  queue: readonly QueuedFollowUp[],
): { prompt: string; count: number; remaining: QueuedFollowUp[] } {
  const valid = queue.filter((q) => q.text.trim().length > 0);
  if (valid.length === 0) {
    return { prompt: "", count: 0, remaining: [] };
  }
  if (valid.length === 1) {
    return { prompt: valid[0].text.trim(), count: 1, remaining: [] };
  }
  const prompt = valid
    .map((item, idx) => `${idx + 1}. ${item.text.trim()}`)
    .join("\n\n");
  return { prompt, count: valid.length, remaining: [] };
}

// ---------------------------------------------------------------------------
// 5. Suggested Next Steps
// ---------------------------------------------------------------------------

/** A context-aware suggested follow-up chip shown beneath an assistant reply. */
export interface SuggestedNextStep {
  id: string;
  label: string;
  prompt: string;
}

/** Optional structured signals about the turn used to refine suggested next steps. */
export interface SuggestedNextStepsOptions {
  hasFailedTests?: boolean;
  hasFileEdits?: boolean;
  hasPlan?: boolean;
}

/**
 * Derive 1..3 crisp, context-aware next-step prompt chips from an assistant reply and optional
 * turn signals (`hasFailedTests`, `hasFileEdits`, `hasPlan`).
 */
export function deriveSuggestedNextSteps(
  replyText: string,
  opts?: SuggestedNextStepsOptions,
): SuggestedNextStep[] {
  const text = replyText.trim();
  const chips: SuggestedNextStep[] = [];
  const push = (step: SuggestedNextStep) => {
    if (chips.length >= 3) return;
    if (chips.some((c) => c.id === step.id)) return;
    chips.push(step);
  };

  const hasFailedTests = opts?.hasFailedTests === true ||
    /\b(?:test(?:s)?\s+failed|failing\s+test|assertionerror|exit\s+code\s+[1-9]\d*|FAILED\b)/i
      .test(text);

  const hasPlan = opts?.hasPlan === true ||
    /(?:^|\n)#{1,3}\s*(?:plan|implementation\s+plan|next\s+steps|proposed\s+plan)\b/i
      .test(text) ||
    /(?:^|\n)\s*-\s*\[\s\]\s+\S/.test(text) ||
    (/\b(?:step\s+1|phase\s+1)\b/i.test(text) &&
      /\b(?:step\s+2|phase\s+2)\b/i.test(text));

  const hasFileEdits = opts?.hasFileEdits === true ||
    /\b(?:edited|updated|created|modified|refactored|patched)\s+(?:`[^`]+`|[\w./-]+\.(?:ts|tsx|js|jsx|py|rs|go|md|json|css))\b/i
      .test(text);

  const runnableBlocks = extractRunnableShellBlocks(text).filter((b) =>
    !b.isDestructive
  );
  const asksQuestion = /\?\s*$/.test(text) ||
    /\b(?:would you like|should i|which option|option\s+[a1]\b)/i.test(text);

  if (hasFailedTests) {
    push({
      id: "fix-failing-tests",
      label: "Fix failing tests",
      prompt:
        "Diagnose the root cause of the failing tests, apply a minimal fix, and re-run the test suite to verify everything passes.",
    });
  }

  if (hasPlan) {
    push({
      id: "execute-plan",
      label: "Execute plan",
      prompt:
        "Proceed with implementing the proposed plan step by step and verify each change with tests.",
    });
  }

  if (hasFileEdits) {
    push({
      id: "run-tests",
      label: "Run tests",
      prompt:
        "Run the relevant test suite and type checks to verify the recent file edits.",
    });
    push({
      id: "review-diff",
      label: "Review diff",
      prompt:
        "Review @diff for edge cases, regressions, and maintainability improvements.",
    });
  }

  if (runnableBlocks.length > 0) {
    const firstCmd = truncateText(
      runnableBlocks[0].command.split("\n")[0],
      60,
    );
    push({
      id: "run-command",
      label: "Run suggested command",
      prompt:
        `Run \`${firstCmd}\` and summarize the output or fix any errors it reports.`,
    });
  }

  if (asksQuestion) {
    push({
      id: "proceed-recommended",
      label: "Go with recommended option",
      prompt:
        "Go ahead with the recommended approach and briefly explain any key trade-offs.",
    });
  }

  if (hasFailedTests) {
    push({
      id: "add-regression-test",
      label: "Add regression test",
      prompt:
        "Add a focused regression test for this failure so it cannot recur.",
    });
  }

  // Always return at least 1 crisp chip even for short or plain replies.
  if (chips.length === 0) {
    push({
      id: "summarize-next",
      label: "Summarize next actions",
      prompt:
        "Summarize the key takeaways and list the most concrete next actions.",
    });
    if (text.length > 0) {
      push({
        id: "check-edge-cases",
        label: "Check edge cases",
        prompt:
          "Identify any edge cases, risks, or follow-up improvements worth addressing next.",
      });
    }
  }

  return chips.slice(0, 3);
}
