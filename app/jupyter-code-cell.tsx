// Syntax-highlighted Jupyter code cell editor with line numbers, auto-indent, kernel Tab
// completion popover, and full Edit-mode keyboard shortcuts (`app/jupyter-code-cell.tsx`).

import {
  type KeyboardEvent as ReactKeyboardEvent,
  useMemo,
  useRef,
  useState,
} from "denext";
import { highlightCodeHtml } from "../lib/editor/syntax.ts";
import type { JupyterCompletionResult } from "../lib/jupyter/nbformat.ts";

function syntheticPathFor(language: string, cellType: string): string {
  if (cellType === "markdown") return "cell.md";
  if (cellType === "raw") return "cell.txt";
  const l = language.toLowerCase();
  if (l === "python") return "cell.py";
  if (l === "typescript") return "cell.ts";
  if (l === "javascript") return "cell.js";
  if (l === "bash" || l === "sh" || l === "shell") return "cell.sh";
  if (l === "sql") return "cell.sql";
  if (l === "rust") return "cell.rs";
  if (l === "go") return "cell.go";
  return "cell.txt";
}

export function JupyterCodeCell(props: {
  value: string;
  language: string;
  cellType: "code" | "markdown" | "raw";
  showLineNumbers: boolean;
  autoFocus?: boolean;
  onChange(value: string): void;
  onFocus(): void;
  onEscape(): void;
  onRunAdvance(): void;
  onRunStay(): void;
  onRunInsertBelow(): void;
  onSplitAt?(offset: number): void;
  onComplete?(code: string, cursor: number): Promise<JupyterCompletionResult>;
}) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const hlRef = useRef<HTMLPreElement | null>(null);
  const [comp, setComp] = useState<
    {
      matches: readonly string[];
      replaceStart: number;
      cursor: number;
      selected: number;
    } | null
  >(null);

  const synthPath = syntheticPathFor(props.language, props.cellType);
  const highlightedHtml = useMemo(
    () => `${highlightCodeHtml(props.value, synthPath)}\n`,
    [props.value, synthPath],
  );
  const lineCount = Math.max(1, props.value.split("\n").length);

  const applyCompletion = (choice: string) => {
    if (!comp) return;
    const before = props.value.slice(0, comp.replaceStart);
    const after = props.value.slice(comp.cursor);
    const next = `${before}${choice}${after}`;
    const nextPos = before.length + choice.length;
    props.onChange(next);
    setComp(null);
    requestAnimationFrame(() => {
      if (taRef.current) {
        taRef.current.focus();
        taRef.current.selectionStart = nextPos;
        taRef.current.selectionEnd = nextPos;
      }
    });
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget as HTMLTextAreaElement;

    // Completion menu navigation
    if (comp && comp.matches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setComp((c) =>
          c ? { ...c, selected: (c.selected + 1) % c.matches.length } : null
        );
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setComp((c) =>
          c
            ? {
              ...c,
              selected: (c.selected - 1 + c.matches.length) % c.matches.length,
            }
            : null
        );
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applyCompletion(comp.matches[comp.selected]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setComp(null);
        return;
      }
    }

    if (e.key === "Escape") {
      e.preventDefault();
      ta.blur();
      props.onEscape();
      return;
    }

    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      setComp(null);
      props.onRunAdvance();
      return;
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      setComp(null);
      props.onRunStay();
      return;
    }
    if (e.key === "Enter" && e.altKey) {
      e.preventDefault();
      setComp(null);
      props.onRunInsertBelow();
      return;
    }

    // Split cell at cursor: Ctrl+Shift+-
    if (
      (e.key === "_" || e.key === "-") && e.ctrlKey && e.shiftKey &&
      props.onSplitAt
    ) {
      e.preventDefault();
      props.onSplitAt(ta.selectionStart);
      return;
    }

    // Smart Tab: kernel completion if cursor follows identifier/dot, else 2-space indent
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      const pos = ta.selectionStart;
      const lineStart = props.value.lastIndexOf("\n", pos - 1) + 1;
      const beforeOnLine = props.value.slice(lineStart, pos);
      if (
        props.cellType === "code" && props.onComplete &&
        /[A-Za-z0-9_.$]$/.test(beforeOnLine)
      ) {
        void props.onComplete(props.value, pos).then((res) => {
          if (res.matches.length === 1) {
            const before = props.value.slice(0, res.replaceStart);
            const after = props.value.slice(pos);
            const next = `${before}${res.matches[0]}${after}`;
            const nextPos = before.length + res.matches[0].length;
            props.onChange(next);
            requestAnimationFrame(() => {
              if (taRef.current) {
                taRef.current.selectionStart = nextPos;
                taRef.current.selectionEnd = nextPos;
              }
            });
          } else if (res.matches.length > 1) {
            setComp({
              matches: res.matches,
              replaceStart: res.replaceStart,
              cursor: pos,
              selected: 0,
            });
          }
        });
        return;
      }
      const next = `${props.value.slice(0, pos)}  ${
        props.value.slice(ta.selectionEnd)
      }`;
      props.onChange(next);
      requestAnimationFrame(() => {
        if (taRef.current) {
          taRef.current.selectionStart = pos + 2;
          taRef.current.selectionEnd = pos + 2;
        }
      });
      return;
    }

    // Auto-indent on Enter (matching previous line's indent + extra indent after `:` or `{`)
    if (
      e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
    ) {
      const pos = ta.selectionStart;
      const lineStart = props.value.lastIndexOf("\n", pos - 1) + 1;
      const curLine = props.value.slice(lineStart, pos);
      const indentMatch = /^(\s*)/.exec(curLine);
      const baseIndent = indentMatch ? indentMatch[1] : "";
      const extra = /[:{]\s*$/.test(curLine.trimEnd()) ? "  " : "";
      if (baseIndent || extra) {
        e.preventDefault();
        const ins = `\n${baseIndent}${extra}`;
        const next = `${props.value.slice(0, pos)}${ins}${
          props.value.slice(ta.selectionEnd)
        }`;
        props.onChange(next);
        const nextPos = pos + ins.length;
        requestAnimationFrame(() => {
          if (taRef.current) {
            taRef.current.selectionStart = nextPos;
            taRef.current.selectionEnd = nextPos;
          }
        });
      }
    }
  };

  return (
    <div class="jup-code-wrap">
      {props.showLineNumbers && (
        <pre class="jup-gutter" aria-hidden="true">
          {Array.from({ length: lineCount }, (_, i) => i + 1).join("\n")}
        </pre>
      )}
      <div class="jup-code-stage">
        <pre
          ref={hlRef}
          class="jup-code-highlight"
          aria-hidden="true"
          // highlightCodeHtml strictly escapes all raw source text before wrapping .tok-* spans.
          dangerouslySetInnerHTML={{ __html: highlightedHtml }}
        />
        <textarea
          ref={taRef}
          class="jup-cell-editor is-highlighted"
          data-testid="jup-cell-editor"
          spellcheck={false}
          autoFocus={props.autoFocus}
          rows={Math.max(2, Math.min(28, lineCount + 1))}
          value={props.value}
          onFocus={props.onFocus}
          onBlur={() => setTimeout(() => setComp(null), 140)}
          onScroll={(e) => {
            if (hlRef.current) {
              hlRef.current.scrollLeft = e.currentTarget.scrollLeft;
              hlRef.current.scrollTop = e.currentTarget.scrollTop;
            }
          }}
          onInput={(e) => {
            setComp(null);
            props.onChange((e.currentTarget as HTMLTextAreaElement).value);
          }}
          onKeyDown={handleKeyDown}
        />
        {comp && comp.matches.length > 0 && (
          <div
            class="jup-comp-menu"
            role="listbox"
            data-testid="jup-comp-menu"
          >
            {comp.matches.slice(0, 12).map((m, idx) => (
              <button
                key={m}
                type="button"
                class={`jup-comp-item${idx === comp.selected ? " is-sel" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyCompletion(m);
                }}
              >
                {m}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
