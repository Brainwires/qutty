// The prompt box and the side rail of the agent tile (app/agent-tile.tsx: a chat with a coding
// agent). The parts without a DOM are lib/agent/prompt-box.ts.
//
// - `PromptBox`: the composer, a card in the UI font. One line at first, it grows with its text
//   to eight lines (then scrolls); Enter sends, Shift+Enter is a new line; ↑ at the text's start
//   (↓ at its end; either end of one line) walks the prompt history (every tile's prompts, this
//   tile's first). Its bottom row: on the left attach files (also by drop or paste), a picture of
//   a web tile (where the engine can take one), saved prompts (inserted at the caret; the current
//   prompt saved) and the history menu; on the right hold-to-dictate (with the companion), a
//   Stop / Interrupt button (only while there is something to stop) and the round Send button.
//   The key hint shows only while the box has the keyboard and is empty; the rest is in the
//   buttons' tooltips. History and saved prompts live in localStorage. Skins reach it by
//   `data-part="composer"` (and `composer-input`, `composer-button`).
// - `SideRail`: jump to the top, jump to the latest, maximize / restore the tile, and read aloud
//   (the companion's voice; again to stop).
//
// Each instance names its test ids with a prefix (`agent-input`). No new
// shortcuts: inside the box the usual text keys. No timers: the caret goes where an insert left it
// in a layout effect.
//
// Completions (`complete`): an agent tile's `/` command menu and `@` file picker. While one is
// open over the box, ↑ / ↓ move in it, Enter or Tab inserts the entry, Escape closes it (until
// what is typed starts another); the keys do what they always do otherwise.

import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "denext";
import type { AgentAttachment } from "../lib/agent/adapter.ts";
import {
  addSaved,
  BUILTIN_PROMPT_TEMPLATES,
  DRAFT_STORAGE_KEY,
  firstPlaceholderRange,
  HISTORY_MAX,
  HISTORY_STORAGE_KEY,
  historyStep,
  insertAtCaret,
  mergeHistory,
  parseDraftMap,
  parsePromptList,
  popStash,
  pushPrompt,
  pushStash,
  recallsHistory,
  removeSaved,
  SAVED_MAX,
  SAVED_STORAGE_KEY,
  STASH_STORAGE_KEY,
  updateDraftMap,
} from "../lib/agent/prompt-box.ts";
import {
  extractContextMentions,
  mentionedRefs,
} from "../lib/agent/mentions.ts";
import { detectSecrets, redactSecretMatches } from "../lib/privacy/redact.ts";
import { useHtmlOverlay } from "./use-html-overlay.ts";

/** Close a popover on a press outside `ref` or Escape. */
export function useDismiss(
  open: boolean,
  ref: { current: HTMLElement | null },
  close: () => void,
): void {
  useHtmlOverlay(open);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    globalThis.addEventListener("pointerdown", onDown, true);
    globalThis.addEventListener("keydown", onKey, true);
    return () => {
      globalThis.removeEventListener("pointerdown", onDown, true);
      globalThis.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
}

// ---------------------------------------------------------------------------------------------
// The side rail
// ---------------------------------------------------------------------------------------------

/** A side rail button (an icon; a press does not take the keyboard from where it is). */
function RailButton(
  props: {
    testid: string;
    label: string;
    disabled?: boolean;
    pressed?: boolean;
    onClick(): void;
    children: ReactNode;
  },
) {
  return (
    <button
      type="button"
      class="agent-rail-btn"
      data-testid={props.testid}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      aria-pressed={props.pressed}
      onPointerDown={(e) => e.preventDefault()}
      onClick={props.onClick}
    >
      <svg
        viewBox="0 0 16 16"
        width="13"
        height="13"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        {props.children}
      </svg>
    </button>
  );
}

/** Read aloud in the companion's voice; `speaking` while anything is said. */
export interface Speech {
  speaking: boolean;
  say(text: string): void;
  stop(): void;
}

/** Top, latest, maximize / restore, read aloud. */
export function SideRail(
  props: {
    /** Test ids: `<prefix>-rail`, `<prefix>-top`, … */
    testPrefix: string;
    speech: Speech | undefined;
    /** What Read aloud reads (`""`: nothing to read); called when it is pressed. */
    speakText(): string;
    /** Whether there is anything to read (the button is disabled otherwise). */
    canSpeak: boolean;
    /** The button's label ("Read the last reply aloud"). */
    speakLabel: string;
    maximized: boolean;
    onTop(): void;
    onLatest(): void;
    onMaximize(): void;
  },
) {
  const { speech, testPrefix: p } = props;
  return (
    <div
      class="agent-rail"
      data-testid={`${p}-rail`}
      data-companion-avoid=""
    >
      <RailButton testid={`${p}-top`} label="Jump to top" onClick={props.onTop}>
        <path d="M3.5 2.5h9M8 13.5V5.5M4.5 9 8 5.5 11.5 9" />
      </RailButton>
      <RailButton
        testid={`${p}-latest`}
        label="Jump to latest"
        onClick={props.onLatest}
      >
        <path d="M3.5 13.5h9M8 2.5v8M4.5 7 8 10.5 11.5 7" />
      </RailButton>
      <RailButton
        testid={`${p}-maximize`}
        label={props.maximized ? "Restore tile" : "Maximize tile"}
        pressed={props.maximized}
        onClick={props.onMaximize}
      >
        {props.maximized
          ? <path d="M6 2.5V6H2.5M10 13.5V10h3.5M2.5 2.5 6 6M13.5 13.5 10 10" />
          : <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />}
      </RailButton>
      {speech && (
        <RailButton
          testid={`${p}-speak`}
          label={speech.speaking ? "Stop reading" : props.speakLabel}
          pressed={speech.speaking}
          disabled={!speech.speaking && !props.canSpeak}
          onClick={() => {
            if (speech.speaking) return speech.stop();
            const text = props.speakText();
            if (text) speech.say(text);
          }}
        >
          <path d="M2.5 6H5l3.5-3v10L5 10H2.5z" />
          {speech.speaking
            ? <path d="M11 6.5l3 3M14 6.5l-3 3" />
            : (
              <path d="M10.75 5.75a3.2 3.2 0 0 1 0 4.5M12.6 4a5.6 5.6 0 0 1 0 8" />
            )}
        </RailButton>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The prompt box
// ---------------------------------------------------------------------------------------------

/** The largest file attached as text (characters). */
const MAX_TEXT_FILE = 512 * 1024;
/** The largest image attached (bytes). */
const MAX_IMAGE = 3 * 1024 * 1024;
const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/;
const TEXT_NAME =
  /\.(txt|md|markdown|json|jsonc|ya?ml|toml|ini|csv|tsv|log|xml|html?|css|scss|less|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|zsh|bash|fish|sql|lua|pl|r|ex|exs|erl|hs|ml|scala|clj|vue|svelte|dockerfile|gitignore|env)$/i;

/** A dropped or pasted file as an attachment, or why not. */
async function attachmentOf(file: File): Promise<AgentAttachment | string> {
  if (IMAGE_TYPES.test(file.type)) {
    if (file.size > MAX_IMAGE) {
      return `${file.name} is too large (3 MB at most)`;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return {
      name: file.name || "image.png",
      kind: "image",
      mediaType: file.type,
      data: btoa(bin),
    };
  }
  if (file.type.startsWith("text/") || TEXT_NAME.test(file.name)) {
    if (file.size > MAX_TEXT_FILE) {
      return `${file.name} is too large (512 KB at most)`;
    }
    return {
      name: file.name,
      kind: "text",
      mediaType: file.type || "text/plain",
      data: await file.text(),
    };
  }
  return `${file.name}: only images and text files can be attached`;
}

/** One entry of a completion menu. */
export interface CompletionItem {
  key: string;
  label: string;
  /** A line of what it is (a command's description, a file's folder). */
  detail?: string;
  /** What replaces the typed word. */
  insert: string;
}

/** A completion menu over the box: the word at `start`..`end` and what can replace it. */
export interface Completion {
  /** What it completes (`command`, `file`): the menu's `data-kind`. */
  kind: string;
  start: number;
  end: number;
  items: CompletionItem[];
  /** Shown when nothing matches ("No matching files"). */
  empty?: string;
}

/** A stored list of prompts (none where storage is blocked). */
function loadPrompts(key: string, max: number): string[] {
  try {
    return parsePromptList(globalThis.localStorage?.getItem(key), max);
  } catch {
    return [];
  }
}

function savePrompts(key: string, list: readonly string[]): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(list));
  } catch {
    // Full or blocked: the list just is not kept.
  }
}

/** How many prompts the history menu lists. */
const HISTORY_MENU = 30;

/** A toolbar icon button. */
function ToolButton(
  props: {
    testid: string;
    label: string;
    expanded?: boolean;
    disabled?: boolean;
    onClick(): void;
    children: ReactNode;
  },
) {
  return (
    <button
      type="button"
      class="agent-tool-btn"
      data-part="composer-button"
      data-testid={props.testid}
      title={props.label}
      aria-label={props.label}
      disabled={props.disabled}
      {...(props.expanded === undefined
        ? {}
        : { "aria-haspopup": "menu", "aria-expanded": props.expanded })}
      onClick={props.onClick}
    >
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        {props.children}
      </svg>
    </button>
  );
}

type PromptMenu = "none" | "saved" | "history" | "shot";

/** Hold-to-dictate (the companion's speech to text). */
export interface Dictation {
  press(): void;
  release(heldMs: number): void;
}

/** Pictures of other tiles to attach (web tiles where the engine can take one). */
export interface Capture {
  tiles(): { id: string; title: string }[];
  /** The picture (attached as a dropped image is), or why not. */
  take(id: string): Promise<File | string>;
}

/**
 * What the queue of waiting messages can do (an agent tile's): edit or remove one before it goes,
 * send it now, clear it. `paused`: an interrupt kept it, and it waits for Send now.
 */
export interface QueueActions {
  paused: boolean;
  edit(index: number, was: string, text: string): void;
  remove(index: number, was: string): void;
  reorder?(index: number, delta: -1 | 1, was: string): void;
  sendNow(): void;
  clear(): void;
}

export interface PromptBoxProps {
  /** Test ids: `<prefix>-input`, `<prefix>-send`, … */
  testPrefix: string;
  /** Sending does nothing yet (the agent has not started). */
  disabled: boolean;
  /** Short: "Ask Claude…". */
  placeholder: string;
  /** The keys, shown faintly while the box has the keyboard and is empty. */
  hint: string;
  /** The Send button's accessible name and tooltip (it shows an arrow). */
  sendLabel: string;
  sendTitle: string;
  /** Messages waiting to be sent (an agent tile's queue), above the text. */
  queue?: readonly string[];
  /** Editing the queue (absent: it is shown only). */
  queueActions?: QueueActions;
  /** This tile's own prompts, oldest first (↑ brings them back first). */
  own(): string[];
  /** Send the prompt (trimmed) and its attachments. */
  onSend(text: string, files: AgentAttachment[]): void;
  /** Escape in the box; `true`: it was handled (an agent tile interrupts its turn). */
  onEscape?(): boolean;
  /** The round stop button before Send (Stop, Interrupt); absent while there is nothing to stop. */
  stop?: { label: string; title: string; testid: string; run(): void };
  /** Dictation and the companion type here: subscribe to what they insert. */
  onInsert?(cb: (s: string) => void): () => void;
  /** External screenshot/file attachments pushed into the composer. */
  onAttach?(
    cb: (attachment: AgentAttachment, caption?: string) => void,
  ): () => void;
  dictation?: Dictation;
  capture?: Capture;
  /** The closest ancestor (a selector) that takes dropped files for the box. */
  dropZone: string;
  /** The box's text area, for the caller (focus it). */
  inputRef?: { current: HTMLTextAreaElement | null };
  /** The completion menu for the text and the caret (`undefined`: none). */
  complete?(text: string, caret: number): Completion | undefined;
  /** The box took the keyboard (the `@` picker's files are refreshed). */
  onFocusInput?(): void;
  /** Per-tile key for persisting unsent drafts across reloads (`undefined`: disabled). */
  draftKey?: string;
}

/** One queued message: edit it in place, or remove it, before it goes. */
function QueuedMessage(
  props: {
    index: number;
    total: number;
    text: string;
    testPrefix: string;
    actions?: QueueActions;
  },
) {
  const [editing, setEditing] = useState<string | null>(null);
  const { actions } = props;
  const p = props.testPrefix;
  if (editing !== null && actions) {
    const save = () => {
      actions.edit(props.index, props.text, editing);
      setEditing(null);
    };
    return (
      <div class="agent-queued is-editing" data-testid={`${p}-queued`}>
        <textarea
          class="agent-queued-input"
          data-testid={`${p}-queued-input`}
          rows={Math.min(6, editing.split("\n").length)}
          value={editing}
          onInput={(e) => setEditing((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.stopPropagation();
              save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setEditing(null);
            }
          }}
        />
        <button
          type="button"
          class="agent-link-btn"
          data-testid={`${p}-queued-save`}
          onClick={save}
        >
          Save
        </button>
      </div>
    );
  }
  return (
    <div class="agent-queued" data-testid={`${p}-queued`}>
      <span class="agent-dim">queued ›</span>{" "}
      <span class="agent-queued-text">{props.text}</span>
      {actions && (
        <span class="agent-queued-actions">
          {actions.reorder && props.total > 1 && (
            <>
              <button
                type="button"
                class="agent-link-btn"
                data-testid={`${p}-queued-up`}
                disabled={props.index === 0}
                aria-label="Move queued message up"
                title="Move up"
                onClick={() => actions.reorder!(props.index, -1, props.text)}
              >
                ↑
              </button>
              <button
                type="button"
                class="agent-link-btn"
                data-testid={`${p}-queued-down`}
                disabled={props.index >= props.total - 1}
                aria-label="Move queued message down"
                title="Move down"
                onClick={() => actions.reorder!(props.index, 1, props.text)}
              >
                ↓
              </button>
            </>
          )}
          <button
            type="button"
            class="agent-link-btn"
            data-testid={`${p}-queued-edit`}
            title="Edit before it goes"
            onClick={() => setEditing(props.text)}
          >
            Edit
          </button>
          <button
            type="button"
            class="agent-link-btn"
            data-testid={`${p}-queued-remove`}
            aria-label="Remove from the queue"
            title="Remove from the queue"
            onClick={() => actions.remove(props.index, props.text)}
          >
            ×
          </button>
        </span>
      )}
    </div>
  );
}

/** A tile's prompt box. */
export function PromptBox(props: PromptBoxProps) {
  const { dictation, capture, testPrefix: p } = props;
  const ownInput = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = props.inputRef ?? ownInput;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState(() => {
    if (!props.draftKey) return "";
    try {
      const drafts = parseDraftMap(
        globalThis.localStorage?.getItem(DRAFT_STORAGE_KEY),
      );
      return drafts[props.draftKey] ?? "";
    } catch {
      return "";
    }
  });
  const [stashes, setStashes] = useState<string[]>(() =>
    loadPrompts(STASH_STORAGE_KEY, 20)
  );
  const [files, setFiles] = useState<AgentAttachment[]>([]);
  const [note, setNote] = useState("");
  const [dragging, setDragging] = useState(false);
  const [menu, setMenu] = useState<PromptMenu>("none");
  const [promptFilter, setPromptFilter] = useState("");
  const menuRef = useRef<HTMLDivElement | null>(null);
  useDismiss(menu === "shot", menuRef, () => setMenu("none"));
  useEffect(() => {
    if (menu !== "saved" && menu !== "history") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenu("none");
      }
    };
    globalThis.addEventListener("keydown", onKey, true);
    return () => globalThis.removeEventListener("keydown", onKey, true);
  }, [menu]);
  /** The lists a menu shows, read from storage as it opens. */
  const [saved, setSaved] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [shots, setShots] = useState<{ id: string; title: string }[]>([]);
  /** Where ↑ is in the history (-1: not recalling), what it walks, and the text before it. */
  const recall = useRef(-1);
  const walk = useRef<string[]>([]);
  const draft = useRef("");
  /** Where the caret/selection goes once the text set with it renders. */
  const caret = useRef<number | { start: number; end: number } | null>(null);
  const pressAt = useRef<number | undefined>(undefined);
  /** The caret, for the completion menu; the entry it highlights; the menu closed by Escape. */
  const [caretAt, setCaretAt] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const comp = props.complete?.(text, caretAt);
  const compKey = comp ? `${comp.kind}:${comp.start}` : null;
  const showComp = comp !== undefined && compKey !== dismissed &&
    menu === "none";
  const compItems = showComp ? comp.items : [];
  const activeIndex = Math.min(active, Math.max(0, compItems.length - 1));
  const syncCaret = (el: HTMLTextAreaElement) => {
    const at = el.selectionEnd ?? el.value.length;
    if (at !== caretAt) {
      setCaretAt(at);
      setActive(0);
    }
  };

  // Grow with the text, up to the CSS's max-height (eight lines; then it scrolls), and put the
  // caret where an insert left it. The height is in ems, so it follows the tile's zoom.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const css = getComputedStyle(el);
    const max = parseFloat(css.maxHeight) || 320;
    const em = parseFloat(css.fontSize) || 14;
    el.style.height = `${Math.min(el.scrollHeight, max) / em}em`;
    if (caret.current !== null) {
      if (typeof caret.current === "number") {
        el.selectionStart = el.selectionEnd = caret.current;
      } else {
        el.selectionStart = caret.current.start;
        el.selectionEnd = caret.current.end;
      }
      caret.current = null;
    }
  }, [text]);

  // Persist unsent draft per tile when `draftKey` is provided.
  useEffect(() => {
    if (!props.draftKey) return;
    try {
      const current = parseDraftMap(
        globalThis.localStorage?.getItem(DRAFT_STORAGE_KEY),
      );
      const next = updateDraftMap(current, props.draftKey, text);
      globalThis.localStorage?.setItem(DRAFT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked or full: keep going in memory.
    }
  }, [props.draftKey, text]);

  /** Show `value` with the caret/selection at `at` (its end by default) and focus the box. */
  const place = (
    value: string,
    at: number | { start: number; end: number } = value.length,
  ) => {
    caret.current = at;
    setCaretAt(typeof at === "number" ? at : at.end);
    setText(value);
    inputRef.current?.focus({ preventScroll: true });
  };
  const stashCurrent = () => {
    if (!text.trim()) return;
    const next = pushStash(loadPrompts(STASH_STORAGE_KEY, 20), text);
    savePrompts(STASH_STORAGE_KEY, next);
    setStashes(next);
    recall.current = -1;
    place("", 0);
  };
  const popStashed = () => {
    const { text: popped, rest } = popStash(loadPrompts(STASH_STORAGE_KEY, 20));
    if (!popped) return;
    savePrompts(STASH_STORAGE_KEY, rest);
    setStashes(rest);
    recall.current = -1;
    place(popped);
  };
  const applyTemplate = (body: string) => {
    setMenu("none");
    recall.current = -1;
    const ph = firstPlaceholderRange(body);
    place(body, ph ?? body.length);
  };
  /** The completion's entry `item` in place of the typed word. */
  const acceptCompletion = (item: CompletionItem) => {
    if (!comp) return;
    const before = text.slice(0, comp.start);
    const after = text.slice(comp.end);
    const ins = after.startsWith(" ") ? item.insert.trimEnd() : item.insert;
    recall.current = -1;
    setActive(0);
    place(before + ins + after, before.length + ins.length);
  };
  /** `s` typed at the caret (over the selection). */
  const insert = (s: string) => {
    const el = inputRef.current;
    if (!el) return;
    const at = insertAtCaret(
      el.value,
      el.selectionStart ?? el.value.length,
      el.selectionEnd ?? el.value.length,
      s,
    );
    recall.current = -1;
    place(at.value, at.caret);
  };
  const insertRef = useRef(insert);
  insertRef.current = insert;

  // Dictation and the companion type here.
  const onInsert = props.onInsert;
  useEffect(() => onInsert?.((s) => insertRef.current(s)), [onInsert]);

  // External image/file attachments (e.g. annotated browser screenshots).
  const onAttach = props.onAttach;
  useEffect(
    () =>
      onAttach?.((attachment, caption) => {
        setFiles((cur) => [...cur, attachment].slice(0, 8));
        setNote("");
        if (caption) insertRef.current(caption);
        else inputRef.current?.focus({ preventScroll: true });
      }),
    [onAttach],
  );

  /** The history ↑ walks (and its menu lists): every tile's, this tile's on top. */
  const history = () =>
    mergeHistory(loadPrompts(HISTORY_STORAGE_KEY, HISTORY_MAX), props.own());

  const add = async (list: FileList | File[] | null | undefined) => {
    if (!list) return;
    const out: AgentAttachment[] = [];
    const notes: string[] = [];
    for (const f of Array.from(list)) {
      const a = await attachmentOf(f);
      if (typeof a === "string") notes.push(a);
      else out.push(a);
    }
    attach(out, notes);
  };
  const attach = (out: AgentAttachment[], notes: string[]) => {
    if (out.length > 0) setFiles((cur) => [...cur, ...out].slice(0, 8));
    setNote(notes.join(" · "));
  };

  const send = () => {
    const body = text.trim();
    if ((!body && files.length === 0) || props.disabled) return;
    props.onSend(body, files);
    if (body) {
      savePrompts(
        HISTORY_STORAGE_KEY,
        pushPrompt(loadPrompts(HISTORY_STORAGE_KEY, HISTORY_MAX), body),
      );
    }
    setText("");
    setFiles([]);
    setNote("");
    recall.current = -1;
  };

  /** ↑ / ↓ through the history, when the caret is at the end it points to. */
  const recallKey = (e: KeyboardEvent, el: HTMLTextAreaElement): boolean => {
    const dir = e.key === "ArrowUp"
      ? "up"
      : e.key === "ArrowDown"
      ? "down"
      : null;
    if (!dir || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    if (
      !recallsHistory(
        dir,
        el.value,
        el.selectionStart ?? 0,
        el.selectionEnd ?? 0,
      )
    ) return false;
    if (recall.current < 0) {
      walk.current = history();
      draft.current = el.value;
    }
    const step = historyStep(walk.current, recall.current, dir, draft.current);
    if (!step) return false;
    recall.current = step.index;
    place(step.text);
    return true;
  };

  const openMenu = (which: PromptMenu) => {
    if (menu === which) return setMenu("none");
    if (which === "saved" || which === "history") {
      setSaved(loadPrompts(SAVED_STORAGE_KEY, SAVED_MAX));
      setRecent(history().reverse().slice(0, HISTORY_MENU));
      setPromptFilter("");
    }
    if (which === "shot") setShots(capture?.tiles() ?? []);
    setMenu(which);
  };
  const keepSaved = (list: string[]) => {
    setSaved(list);
    savePrompts(SAVED_STORAGE_KEY, list);
  };
  const takeShot = (tileId: string) => {
    setMenu("none");
    inputRef.current?.focus({ preventScroll: true });
    void capture?.take(tileId).then(
      (f) => typeof f === "string" ? attach([], [f]) : add([f]),
      (e) => attach([], [`no picture: ${e instanceof Error ? e.message : e}`]),
    );
  };

  // Files dropped anywhere in the drop zone attach.
  const addRef = useRef(add);
  addRef.current = add;
  const promptRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const zone = promptRef.current?.closest<HTMLElement>(props.dropZone);
    if (!zone) return;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (e.target === zone) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      setDragging(false);
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      void addRef.current(e.dataTransfer.files);
    };
    zone.addEventListener("dragover", over);
    zone.addEventListener("dragleave", leave);
    zone.addEventListener("drop", drop);
    return () => {
      zone.removeEventListener("dragover", over);
      zone.removeEventListener("dragleave", leave);
      zone.removeEventListener("drop", drop);
    };
  }, [props.dropZone]);

  const queue = props.queue ?? [];
  const release = () => {
    if (pressAt.current === undefined) return;
    dictation?.release(Date.now() - pressAt.current);
    pressAt.current = undefined;
  };
  const empty = !text && files.length === 0;
  const secretMatches = detectSecrets(text);
  const contextTags = extractContextMentions(text);
  const rangedRefs = mentionedRefs(text).filter((r) =>
    r.startLine !== undefined
  );
  const hasContextChips = contextTags.length > 0 || rangedRefs.length > 0 ||
    stashes.length > 0 || secretMatches.length > 0;
  return (
    <div
      class={`agent-prompt${dragging ? " is-dragging" : ""}`}
      data-part="composer"
      data-testid={`${p}-prompt`}
      data-empty={empty ? "true" : undefined}
      ref={promptRef}
    >
      {hasContextChips && (
        <div class="agent-context-bar" data-testid={`${p}-context-bar`}>
          {secretMatches.map((m) => (
            <button
              type="button"
              class="agent-secret-chip"
              data-testid={`${p}-secret-chip`}
              data-kind={m.kind}
              key={m.id}
              title={`Possible ${m.label} (${m.preview}) — click to mask as ${m.envHint}`}
              onClick={() => place(redactSecretMatches(text, [m]))}
            >
              ⚠ {m.label} ({m.preview}) → {m.envHint}
            </button>
          ))}
          {secretMatches.length > 1 && (
            <button
              type="button"
              class="agent-secret-redact-all"
              data-testid={`${p}-secret-redact-all`}
              title="Replace all detected secrets with environment variable placeholders"
              onClick={() => place(redactSecretMatches(text, secretMatches))}
            >
              Redact all ({secretMatches.length})
            </button>
          )}
          {contextTags.map((tag) => (
            <span
              class="agent-context-chip"
              data-testid={`${p}-context-chip`}
              data-kind={tag}
              key={`ctx-${tag}`}
            >
              ⚡ @{tag}
            </span>
          ))}
          {rangedRefs.map((ref) => {
            const label = `${ref.path}:${ref.startLine}${
              ref.endLine ? `-${ref.endLine}` : ""
            }`;
            return (
              <span
                class="agent-context-chip"
                data-testid={`${p}-range-chip`}
                key={`ref-${label}`}
              >
                ▤ {label}
              </span>
            );
          })}
          {stashes.length > 0 && (
            <button
              type="button"
              class="agent-stash-pill"
              data-testid={`${p}-stash-pop`}
              title="Restore your most recently stashed draft"
              onClick={popStashed}
            >
              ↩ Restore draft ({stashes.length})
            </button>
          )}
        </div>
      )}
      {queue.length > 0 && (
        <div
          class="agent-queue"
          data-testid={`${p}-queue`}
          data-part="agent-queue"
          data-paused={props.queueActions?.paused ? "true" : undefined}
        >
          {queue.map((q, i) => (
            <QueuedMessage
              key={`${i}-${q}`}
              index={i}
              total={queue.length}
              text={q}
              testPrefix={p}
              {...(props.queueActions ? { actions: props.queueActions } : {})}
            />
          ))}
          {props.queueActions && (
            <div class="agent-queue-bar">
              <span class="agent-dim">
                {props.queueActions.paused
                  ? "Stopped: the queue waits."
                  : `${queue.length} queued`}
              </span>
              <button
                type="button"
                class="agent-link-btn"
                data-testid={`${p}-queue-send`}
                title="Send the queued messages now (a turn under way stops first)"
                onClick={props.queueActions.sendNow}
              >
                Send now
              </button>
              <button
                type="button"
                class="agent-link-btn"
                data-testid={`${p}-queue-clear`}
                onClick={props.queueActions.clear}
              >
                Clear
              </button>
            </div>
          )}
        </div>
      )}
      {(files.length > 0 || note) && (
        <div class="agent-files" data-testid={`${p}-files`}>
          {files.map((f, i) => (
            <span class="agent-file" key={`${f.name}-${i}`}>
              {f.kind === "image" ? "▣" : "▤"} {f.name}
              <button
                type="button"
                class="agent-file-x"
                aria-label={`Remove ${f.name}`}
                onClick={() =>
                  setFiles(files.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </span>
          ))}
          {note && <span class="agent-note">{note}</span>}
        </div>
      )}
      <div class="agent-input-row">
        <textarea
          ref={inputRef}
          class="agent-input"
          data-part="composer-input"
          data-testid={`${p}-input`}
          aria-label={props.placeholder}
          rows={1}
          spellcheck={false}
          placeholder={props.placeholder}
          value={text}
          onInput={(e) => {
            recall.current = -1;
            const el = e.target as HTMLTextAreaElement;
            setText(el.value);
            setCaretAt(el.selectionEnd ?? el.value.length);
            setActive(0);
            // A menu closed with Escape stays closed while its word is typed on; deleting, or a
            // new `/` or `@`, opens it again.
            if (dismissed) {
              const next = props.complete?.(el.value, el.selectionEnd ?? 0);
              if (
                !next || el.value.length < text.length ||
                (el.selectionEnd ?? 0) <= next.start + 1
              ) setDismissed(null);
            }
          }}
          onKeyUp={(e) => syncCaret(e.target as HTMLTextAreaElement)}
          onClick={(e) => syncCaret(e.target as HTMLTextAreaElement)}
          onFocus={() => props.onFocusInput?.()}
          onPaste={(e) => {
            const cd = (e as unknown as ClipboardEvent).clipboardData;
            if (cd && cd.files.length > 0) {
              e.preventDefault();
              void add(cd.files);
            }
          }}
          onKeyDown={(e) => {
            const ev = e as unknown as KeyboardEvent;
            if (ev.isComposing) return;
            if (showComp) {
              const plain = !e.shiftKey && !e.altKey && !e.metaKey &&
                !e.ctrlKey;
              const n = compItems.length;
              if (n > 0 && plain && e.key === "ArrowDown") {
                e.preventDefault();
                setActive((activeIndex + 1) % n);
                return;
              }
              if (n > 0 && plain && e.key === "ArrowUp") {
                e.preventDefault();
                setActive((activeIndex - 1 + n) % n);
                return;
              }
              const item = compItems[activeIndex];
              // Enter on a word typed out whole (`/clear`) sends it; Tab always inserts.
              const whole = item &&
                item.insert.trim() === text.slice(comp.start, comp.end).trim();
              if (
                n > 0 && plain &&
                (e.key === "Tab" || (e.key === "Enter" && !whole))
              ) {
                e.preventDefault();
                acceptCompletion(item);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setDismissed(compKey);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
              e.preventDefault();
              send();
              return;
            }
            if (e.key === "Escape" && props.onEscape?.()) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            if (recallKey(ev, e.target as HTMLTextAreaElement)) {
              e.preventDefault();
            }
          }}
        />
      </div>
      <div class="agent-tools" ref={menuRef}>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          data-testid={`${p}-file-input`}
          onChange={(e) => {
            const input = e.target as HTMLInputElement;
            void add(input.files).then(() => {
              input.value = "";
            });
          }}
        />
        {
          /* One row: what goes with the prompt on the left, the voice and what sends or stops it
          on the right, the key hint between them. */
        }
        <span class="agent-tool-group" data-group="compose">
          <ToolButton
            testid={`${p}-attach`}
            label="Attach files (or drop or paste them)"
            onClick={() => fileRef.current?.click()}
          >
            <path d="M10.5 4.5 5.8 9.2a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4.2-4.2" />
          </ToolButton>
          {capture && (
            <ToolButton
              testid={`${p}-screenshot`}
              label="Attach a picture of a web tile"
              expanded={menu === "shot"}
              onClick={() => openMenu("shot")}
            >
              <path d="M2 5.5A1.5 1.5 0 0 1 3.5 4h1.8l1-1.5h3.4l1 1.5h1.8A1.5 1.5 0 0 1 14 5.5v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
              <circle cx="8" cy="8.5" r="2.3" />
            </ToolButton>
          )}
          <ToolButton
            testid={`${p}-saved`}
            label="Saved prompts & templates"
            expanded={menu === "saved"}
            onClick={() => openMenu("saved")}
          >
            <path d="M4 2.5h8v11l-4-3-4 3z" />
          </ToolButton>
          <ToolButton
            testid={`${p}-stash`}
            label="Stash current draft for later"
            disabled={!text.trim()}
            onClick={stashCurrent}
          >
            <path d="M2.5 5.5h11v7.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2 3h12v2.5H2zM6 8.5h4" />
          </ToolButton>
          <ToolButton
            testid={`${p}-history`}
            label="Prompt history (↑ / ↓ in the box)"
            expanded={menu === "history"}
            onClick={() => openMenu("history")}
          >
            <path d="M2.8 8a5.2 5.2 0 1 0 1.6-3.8M2.5 2.5v2.3h2.3M8 5v3.2l2.2 1.4" />
          </ToolButton>
        </span>
        <span class="agent-hint" aria-hidden="true">{props.hint}</span>
        <span class="agent-tool-group" data-group="send">
          {dictation && (
            <button
              type="button"
              class="agent-tool-btn"
              data-part="composer-button"
              data-testid={`${p}-mic`}
              title="Hold to dictate into the prompt"
              aria-label="Dictate"
              onPointerDown={(e) => {
                e.preventDefault();
                pressAt.current = Date.now();
                dictation.press();
              }}
              onPointerUp={release}
              onPointerLeave={release}
            >
              <svg
                viewBox="0 0 16 16"
                width="16"
                height="16"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
                stroke-linecap="round"
              >
                <rect x="5.5" y="1.75" width="5" height="8.5" rx="2.5" />
                <path d="M3.5 8a4.5 4.5 0 0 0 9 0M8 12.5v2" />
              </svg>
            </button>
          )}
          {props.stop && (
            <button
              type="button"
              class="agent-stop"
              data-part="composer-button"
              data-testid={props.stop.testid}
              title={props.stop.title}
              aria-label={props.stop.label}
              onPointerDown={(e) => e.preventDefault()}
              onClick={props.stop.run}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <rect
                  x="4"
                  y="4"
                  width="8"
                  height="8"
                  rx="1.75"
                  fill="currentColor"
                />
              </svg>
            </button>
          )}
          <button
            type="button"
            class="agent-send"
            data-part="composer-button"
            data-testid={`${p}-send`}
            title={props.sendTitle}
            aria-label={props.sendLabel}
            disabled={props.disabled || (!text.trim() && files.length === 0)}
            onClick={send}
          >
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M8 13V3.5M3.75 7.5 8 3.25l4.25 4.25" />
            </svg>
          </button>
        </span>
        {showComp && (
          <div
            class="menu agent-menu agent-pop agent-complete"
            role="listbox"
            data-testid={`${p}-complete`}
            data-kind={comp.kind}
            data-part="agent-complete"
          >
            {compItems.length === 0 && (
              <div class="agent-pop-empty">{comp.empty ?? "No matches"}</div>
            )}
            {compItems.map((item, i) => (
              <button
                type="button"
                role="option"
                aria-selected={i === activeIndex}
                class={`menu-item${i === activeIndex ? " is-active" : ""}`}
                data-testid={`${p}-complete-item`}
                data-key={item.key}
                key={item.key}
                title={item.detail ?? item.label}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => acceptCompletion(item)}
              >
                <span class="menu-label">{item.label}</span>
                {item.detail && <span class="menu-hint">{item.detail}</span>}
              </button>
            ))}
          </div>
        )}
        {(menu === "saved" || menu === "history") && (() => {
          const q = promptFilter.trim().toLowerCase();
          const filteredSaved = q
            ? saved.filter((s) => s.toLowerCase().includes(q))
            : saved;
          const filteredTemplates = q
            ? BUILTIN_PROMPT_TEMPLATES.filter((t) =>
              t.name.toLowerCase().includes(q) ||
              t.description.toLowerCase().includes(q) ||
              t.body.toLowerCase().includes(q)
            )
            : BUILTIN_PROMPT_TEMPLATES;
          const filteredRecent = q
            ? recent.filter((s) => s.toLowerCase().includes(q))
            : recent;
          return (
            <div
              class="prompt-lib-backdrop"
              onPointerDown={(e) => {
                if (e.target === e.currentTarget) setMenu("none");
              }}
            >
              <div
                class="prompt-lib-modal"
                role="dialog"
                aria-modal="true"
                aria-label={menu === "saved"
                  ? "Saved prompts & templates"
                  : "Prompt history"}
                data-testid={menu === "saved"
                  ? `${p}-saved-menu`
                  : `${p}-history-menu`}
              >
                <div class="prompt-lib-head">
                  <div class="prompt-lib-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={menu === "saved"}
                      class={`btn-quiet agent-btn${
                        menu === "saved" ? " is-active" : ""
                      }`}
                      onClick={() => setMenu("saved")}
                    >
                      Saved &amp; Templates ({saved.length +
                        BUILTIN_PROMPT_TEMPLATES.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={menu === "history"}
                      class={`btn-quiet agent-btn${
                        menu === "history" ? " is-active" : ""
                      }`}
                      onClick={() => setMenu("history")}
                    >
                      Prompt History ({recent.length})
                    </button>
                  </div>
                  <button
                    type="button"
                    class="btn-quiet agent-btn"
                    onClick={() => setMenu("none")}
                  >
                    Close
                  </button>
                </div>
                <div class="prompt-lib-toolbar">
                  <input
                    type="search"
                    class="prompt-lib-search"
                    placeholder={menu === "saved"
                      ? "Filter saved prompts & templates…"
                      : "Search sent prompt history…"}
                    value={promptFilter}
                    onInput={(e) =>
                      setPromptFilter(
                        (e.currentTarget as HTMLInputElement).value,
                      )}
                  />
                  {menu === "saved" && (
                    <button
                      type="button"
                      class="btn-primary agent-btn"
                      data-testid={`${p}-saved-add`}
                      disabled={!text.trim()}
                      onClick={() => keepSaved(addSaved(saved, text))}
                    >
                      + Save current prompt
                    </button>
                  )}
                </div>
                <div class="prompt-lib-body">
                  {menu === "saved" && (
                    <>
                      <div class="prompt-lib-section">
                        Saved Prompts ({filteredSaved.length})
                      </div>
                      {filteredSaved.length === 0 && (
                        <div class="prompt-lib-empty">
                          {saved.length === 0
                            ? "No saved prompts yet — type a prompt and click “+ Save current prompt”."
                            : "No saved prompts match your filter."}
                        </div>
                      )}
                      {filteredSaved.map((s) => {
                        const idx = saved.indexOf(s);
                        return (
                          <div class="prompt-lib-card" key={`${idx}-${s}`}>
                            <button
                              type="button"
                              class="prompt-lib-card-btn"
                              data-testid={`${p}-saved-item`}
                              title={s}
                              onClick={() => {
                                setMenu("none");
                                insert(s);
                              }}
                            >
                              <span class="prompt-lib-card-body">{s}</span>
                            </button>
                            <button
                              type="button"
                              class="agent-file-x"
                              data-testid={`${p}-saved-remove`}
                              aria-label={`Remove saved prompt ${idx + 1}`}
                              title="Remove"
                              onClick={() => keepSaved(removeSaved(saved, idx))}
                            >
                              ×
                            </button>
                          </div>
                        );
                      })}
                      <div class="prompt-lib-section">
                        Built-in Templates ({filteredTemplates.length})
                      </div>
                      <div class="prompt-lib-grid">
                        {filteredTemplates.map((tpl) => (
                          <button
                            type="button"
                            class="prompt-lib-tpl-card"
                            data-testid={`${p}-template-item`}
                            data-template={tpl.id}
                            key={tpl.id}
                            title={tpl.description}
                            onClick={() => applyTemplate(tpl.body)}
                          >
                            <span class="prompt-lib-tpl-name">
                              {tpl.name}
                            </span>
                            <span class="prompt-lib-tpl-desc">
                              {tpl.description}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  {menu === "history" && (
                    <>
                      {filteredRecent.length === 0 && (
                        <div class="prompt-lib-empty">
                          {recent.length === 0
                            ? "No sent prompts recorded yet."
                            : "No prompts match your search."}
                        </div>
                      )}
                      {filteredRecent.map((s, i) => (
                        <button
                          type="button"
                          class="prompt-lib-card prompt-lib-card-btn"
                          data-testid={`${p}-history-item`}
                          key={`${i}-${s}`}
                          title={s}
                          onClick={() => {
                            setMenu("none");
                            recall.current = -1;
                            place(s);
                          }}
                        >
                          <span class="prompt-lib-card-body">{s}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
        {menu === "shot" && (
          <div
            class="menu agent-menu agent-pop"
            role="menu"
            data-testid={`${p}-shot-menu`}
          >
            {shots.length === 0 && (
              <div class="agent-pop-empty">No web tile to picture</div>
            )}
            {shots.map((s) => (
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                data-testid={`${p}-shot-item`}
                key={s.id}
                onClick={() => takeShot(s.id)}
              >
                <span class="menu-label">{s.title}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
