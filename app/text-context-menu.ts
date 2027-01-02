// Shared right-click context menu entries and clipboard helpers for text editing
// surfaces (Editor tile & SCM commit message box).

import { readClipboardText, writeClipboardText } from "../lib/clipboard.ts";
import { emojiPickerHint, emojiPickerLabel } from "../lib/os-labels.ts";
import { detectKeyPlatform, type KeyPlatform } from "../lib/workspace/keys.ts";
import type { MenuEntry } from "./web-menu.tsx";
import {
  applicableTransforms,
  TEXT_TRANSFORMS,
  type TextTransformId,
} from "../lib/text-transforms.ts";
import {
  WRITING_TOOLS,
  type WritingToolKind,
} from "../lib/editor/writing-tools.ts";

export interface EmojiPickerMenuAction {
  label: string;
  hint?: string;
  open(): void;
}

export interface TextContextMenuOptions {
  selectedText: string;
  hasText: boolean;
  /** Native OS Emoji & Symbols picker action shown at the top of editable menus (macOS / Windows). */
  emojiPicker?: EmojiPickerMenuAction;
  /** When true, show Writing Tools for the entire text when no selection exists (SCM commit box). */
  allowWholeTextWriting?: boolean;
  /** If non-null, AI writing tools are disabled with this tooltip explanation. */
  aiDisabledReason?: string | null;
  /** Short right-aligned hint shown beside disabled/running writing tools (e.g. "AI Off", "Running…"). */
  aiHint?: string;
  /** True while an AI writing tool request is currently in flight. */
  writingBusy?: boolean;
  onCut(): void;
  onCopy(): void;
  onPaste(): void;
  onSelectAll(): void;
  onWritingTool(kind: WritingToolKind): void;
  onTransform(id: TextTransformId): void;
}

/** Build standard Cut/Copy/Paste/Select All + Writing Tools + Transform Selection menu entries. */
export function buildTextContextMenuEntries(
  opts: TextContextMenuOptions,
): MenuEntry[] {
  const hasSelection = opts.selectedText.length > 0;
  const entries: MenuEntry[] = [];
  if (opts.emojiPicker) {
    const picker = opts.emojiPicker;
    entries.push({
      kind: "item",
      id: "edit-emoji-picker",
      label: picker.label,
      ...(picker.hint ? { hint: picker.hint } : {}),
      run: () => picker.open(),
    });
    entries.push({ kind: "sep" });
  }
  entries.push(
    {
      kind: "item",
      id: "edit-cut",
      label: "Cut",
      disabled: !hasSelection,
      run: () => opts.onCut(),
    },
    {
      kind: "item",
      id: "edit-copy",
      label: "Copy",
      disabled: !hasSelection,
      run: () => opts.onCopy(),
    },
    {
      kind: "item",
      id: "edit-paste",
      label: "Paste",
      run: () => opts.onPaste(),
    },
    {
      kind: "item",
      id: "edit-select-all",
      label: "Select All",
      disabled: !opts.hasText,
      run: () => opts.onSelectAll(),
    },
  );

  const showWritingTools = hasSelection ||
    (opts.allowWholeTextWriting === true && opts.hasText &&
      !opts.aiDisabledReason);

  if (showWritingTools) {
    const writingDisabled = Boolean(opts.aiDisabledReason) ||
      opts.writingBusy === true;
    const writingTitle = opts.writingBusy
      ? "A writing tool request is already running"
      : opts.aiDisabledReason ?? undefined;
    entries.push({ kind: "sep" });
    entries.push({ kind: "heading", label: "Writing Tools" });
    for (const tool of WRITING_TOOLS) {
      entries.push({
        kind: "item",
        id: `writing-${tool.kind}`,
        label: hasSelection ? tool.selectionLabel : tool.messageLabel,
        disabled: writingDisabled,
        ...(opts.aiHint ? { hint: opts.aiHint } : {}),
        ...(writingTitle ? { title: writingTitle } : {}),
        run: () => opts.onWritingTool(tool.kind),
      });
    }
  }

  if (hasSelection) {
    entries.push({ kind: "sep" });
    entries.push({
      kind: "submenu",
      id: "transform-selection",
      label: "Transform Selection",
      entries: () => {
        const suggested = applicableTransforms(opts.selectedText);
        const suggestedIds = new Set(suggested.map((t) => t.id));
        const others = TEXT_TRANSFORMS.filter((t) => !suggestedIds.has(t.id));
        const sub: MenuEntry[] = suggested.map((def) => ({
          kind: "item",
          id: `transform-${def.id}`,
          label: def.label,
          ...(def.kind !== "encode" ? { hint: "Detected" } : {}),
          run: () => opts.onTransform(def.id),
        }));
        if (others.length > 0) {
          sub.push({ kind: "sep" });
          for (const def of others) {
            sub.push({
              kind: "item",
              id: `transform-${def.id}`,
              label: def.label,
              run: () => opts.onTransform(def.id),
            });
          }
        }
        return sub;
      },
    });
  }

  return entries;
}

/** Write `text` to the system clipboard, falling back to `execCommand("copy")` when available. */
function copyTextToClipboard(
  text: string,
  fallbackEl?: HTMLTextAreaElement | null,
  range?: { start: number; end: number },
): void {
  void writeClipboardText(text).then((ok) => {
    if (!ok && fallbackEl && range) {
      fallbackEl.focus();
      fallbackEl.setSelectionRange(range.start, range.end);
      try {
        document.execCommand?.("copy");
      } catch { /* ignore */ }
    }
  });
}

/**
 * Attempt a native `execCommand("insertText")` replacement on a textarea so
 * the browser's built-in undo stack records the change. Returns true iff the
 * textarea's value matches `expectedValue` afterward.
 */
export function tryNativeTextareaInsert(
  el: HTMLTextAreaElement,
  start: number,
  end: number,
  replacement: string,
  expectedValue: string,
): boolean {
  el.focus();
  el.setSelectionRange(start, end);
  let usedNative = false;
  try {
    usedNative = typeof document.execCommand === "function" &&
      document.execCommand("insertText", false, replacement);
  } catch {
    usedNative = false;
  }
  return usedNative && el.value === expectedValue;
}

/** Build standard Cut / Copy / Paste / Select All callbacks for a textarea context menu. */
export function buildTextareaClipboardCallbacks(opts: {
  getEl(): HTMLTextAreaElement | null;
  start: number;
  end: number;
  selectedText: string;
  onReplace(start: number, end: number, replacement: string): void;
  onPasteUnavailable(): void;
  onAfterSelectAll?(el: HTMLTextAreaElement): void;
}): Pick<
  TextContextMenuOptions,
  "onCut" | "onCopy" | "onPaste" | "onSelectAll"
> {
  const { getEl, start, end, selectedText } = opts;
  return {
    onCut: () => {
      if (!selectedText) return;
      copyTextToClipboard(selectedText, getEl(), { start, end });
      opts.onReplace(start, end, "");
    },
    onCopy: () => {
      if (!selectedText) return;
      copyTextToClipboard(selectedText, getEl(), { start, end });
      const el = getEl();
      if (el) {
        queueMicrotask(() => {
          el.focus();
          el.setSelectionRange(start, end);
        });
      }
    },
    onPaste: () => {
      void readClipboardText().then((clip) => {
        if (clip === null) {
          opts.onPasteUnavailable();
          getEl()?.focus();
          return;
        }
        opts.onReplace(start, end, clip);
      });
    },
    onSelectAll: () => {
      const el = getEl();
      if (!el) return;
      queueMicrotask(() => {
        el.focus();
        el.setSelectionRange(0, el.value.length);
        opts.onAfterSelectAll?.(el);
      });
    },
  };
}

/**
 * Build the native Emoji & Symbols menu action for a `<textarea>` (Editor / SCM commit box).
 * Restores focus and selection to the textarea before triggering the OS character palette.
 */
export function buildTextareaEmojiPicker(opts: {
  getEl(): HTMLTextAreaElement | null;
  start: number;
  end: number;
  showEmojiPicker?: (() => Promise<boolean>) | null;
  platform?: KeyPlatform;
}): EmojiPickerMenuAction | undefined {
  if (!opts.showEmojiPicker) return undefined;
  const platform = opts.platform ?? detectKeyPlatform();
  const label = emojiPickerLabel(platform);
  if (!label) return undefined;
  const hint = emojiPickerHint(platform);
  const trigger = opts.showEmojiPicker;
  return {
    label,
    ...(hint ? { hint } : {}),
    open: () => {
      const el = opts.getEl();
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(opts.start, opts.end);
        } catch { /* ignore */ }
      }
      setTimeout(() => {
        const cur = opts.getEl();
        if (cur && document.activeElement !== cur) {
          cur.focus();
          try {
            cur.setSelectionRange(opts.start, opts.end);
          } catch { /* ignore */ }
        }
        void trigger().catch(() => {});
      }, 30);
    },
  };
}
