// A Coding tile's transcript tools (app/agent-tile.tsx draws them):
//
// - The Find bar: a field over the transcript with the match count, ↑ / ↓ buttons and ×. Enter
//   and Shift+Enter step (as ⌘G / ⇧⌘G do, Ctrl off macOS: the web tiles' Find keys, which reach a
//   Coding tile only while it has the keyboard), Escape closes it. The matches are rows
//   (lib/agent/find.ts); every occurrence in the rows drawn is painted with the CSS Custom
//   Highlight API (`::highlight(agent-find)`, the current match's `agent-find-current`), so no
//   row's markup changes. Where the API is missing, the matching rows are marked instead.
// - What Find opens: a context with the ids of the groups, subagents and rows to show expanded.
// - Copy: a message's Copy button (on hover) and copying text to the clipboard.

import { createContext, useEffect, useRef, useState } from "denext";

/** The ids Find has opened (groups, subagents, rows whose detail holds a match). */
export const FindOpen = createContext<ReadonlySet<string>>(new Set());

/** The painted ranges, per tile: one highlight for all of them (the registry is the page's). */
const painted = new Map<string, { all: Range[]; current: Range[] }>();

interface HighlightApi {
  highlights: Map<string, unknown>;
}
type HighlightCtor = new (...ranges: Range[]) => unknown;

/** The CSS Custom Highlight API, where the engine has it. */
function highlightApi(): { reg: HighlightApi; H: HighlightCtor } | undefined {
  const css = (globalThis as { CSS?: Partial<HighlightApi> }).CSS;
  const H = (globalThis as { Highlight?: HighlightCtor }).Highlight;
  return css?.highlights && H ? { reg: css as HighlightApi, H } : undefined;
}

function repaint(): void {
  const api = highlightApi();
  if (!api) return;
  const all: Range[] = [];
  const current: Range[] = [];
  for (const p of painted.values()) {
    all.push(...p.all);
    current.push(...p.current);
  }
  if (all.length === 0) api.reg.highlights.delete("agent-find");
  else api.reg.highlights.set("agent-find", new api.H(...all));
  if (current.length === 0) api.reg.highlights.delete("agent-find-current");
  else api.reg.highlights.set("agent-find-current", new api.H(...current));
}

/** The ranges of `query` (lowercase) in the text under `root`. */
function rangesIn(root: Element, query: string, max = 2000): Range[] {
  const out: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (
    let n = walker.nextNode();
    n && out.length < max;
    n = walker.nextNode()
  ) {
    const text = (n.nodeValue ?? "").toLowerCase();
    for (
      let i = text.indexOf(query);
      i >= 0 && out.length < max;
      i = text.indexOf(query, i + query.length)
    ) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + query.length);
      out.push(r);
    }
  }
  return out;
}

/**
 * Paint tile `tileId`'s matches of `query` under `log` (every occurrence drawn), the current
 * row's (`current`) apart; `null` query clears it. Marks the current row
 * (`data-find-current`) and the matching rows when the engine has no highlights.
 */
export function paintFind(
  tileId: string,
  log: Element | null,
  query: string | null,
  rows: readonly string[],
  current: string | undefined,
): Element | undefined {
  for (
    const el
      of log?.querySelectorAll("[data-find-current],[data-find-match]") ?? []
  ) {
    el.removeAttribute("data-find-current");
    el.removeAttribute("data-find-match");
  }
  const q = query?.trim().toLowerCase();
  if (!log || !q) {
    painted.delete(tileId);
    repaint();
    return undefined;
  }
  const rowEl = (id: string) =>
    log.querySelector(`[data-row-id="${CSS.escape(id)}"]`) ?? undefined;
  const currentEl = current ? rowEl(current) : undefined;
  currentEl?.setAttribute("data-find-current", "true");
  if (!highlightApi()) {
    for (const id of rows) rowEl(id)?.setAttribute("data-find-match", "true");
  }
  painted.set(tileId, {
    all: rangesIn(log, q),
    current: currentEl ? rangesIn(currentEl, q) : [],
  });
  repaint();
  return currentEl;
}

/** Forget tile `tileId`'s paint (its Find bar closed, or the tile went). */
export function clearFind(tileId: string): void {
  if (!painted.delete(tileId)) return;
  repaint();
}

/** The Find bar over a Coding tile's transcript. */
export function FindBar(
  props: {
    query: string;
    /** Which match is current (0-based; -1: none yet) and how many there are. */
    index: number;
    count: number;
    /** Bumped to give the field the keyboard again (⌘F while it is open). */
    focusTick: number;
    onQuery(q: string): void;
    onStep(dir: 1 | -1): void;
    onClose(): void;
  },
) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [props.focusTick]);
  const status = !props.query.trim()
    ? ""
    : props.count === 0
    ? "No matches"
    : `${Math.max(0, props.index) + 1} of ${props.count}`;
  return (
    <div
      class="agent-find"
      role="search"
      data-testid="agent-find"
      data-part="agent-find"
    >
      <input
        ref={ref}
        class="agent-find-input"
        data-testid="agent-find-input"
        aria-label="Find in the conversation"
        placeholder="Find in the conversation"
        spellcheck={false}
        value={props.query}
        onInput={(e) => props.onQuery((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            props.onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          }
        }}
      />
      <span class="agent-find-count" data-testid="agent-find-count">
        {status}
      </span>
      <button
        type="button"
        class="agent-find-btn"
        data-testid="agent-find-prev"
        aria-label="Previous match"
        title="Previous match (Shift+Enter)"
        disabled={props.count === 0}
        onClick={() => props.onStep(-1)}
      >
        ↑
      </button>
      <button
        type="button"
        class="agent-find-btn"
        data-testid="agent-find-next"
        aria-label="Next match"
        title="Next match (Enter)"
        disabled={props.count === 0}
        onClick={() => props.onStep(1)}
      >
        ↓
      </button>
      <button
        type="button"
        class="agent-find-btn"
        data-testid="agent-find-close"
        aria-label="Close Find"
        title="Close (Esc)"
        onClick={props.onClose}
      >
        ×
      </button>
    </div>
  );
}

/** Put `text` on the clipboard; whether it went. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard API (or refused): the old way, through a selection.
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** A message's Copy button (shown on hover); "Copied" until the pointer leaves it. */
export function CopyButton(props: { text(): string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      class="agent-copy"
      data-testid="agent-copy"
      data-copied={done ? "true" : undefined}
      aria-label={props.label ?? "Copy"}
      title={props.label ?? "Copy"}
      onPointerDown={(e) => e.preventDefault()}
      onPointerLeave={() => setDone(false)}
      onClick={() => {
        void copyText(props.text()).then(setDone);
      }}
    >
      {
        /* An icon, no text: the message's own text (and what reads it) stays as it was. */
      }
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
        {done ? <path d="M3.5 8.5 6.5 11.5 12.5 4.5" /> : (
          <>
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
            <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
          </>
        )}
      </svg>
    </button>
  );
}
