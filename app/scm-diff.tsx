// The Source Control tile's diff view: one file's diff, unified or side by side, with syntax
// highlighting (lib/editor/syntax.ts), per-hunk actions (Stage / Unstage / Discard Hunk), and
// line-level selection in unified mode for staging / unstaging / discarding individual lines
// (lib/scm/patch.ts `linePatch`). A commit's diff is read-only.

import { type ReactNode, useEffect, useState } from "denext";
import { hunksApply } from "../lib/scm/patch.ts";
import {
  type LineKind,
  sideBySide,
  type SideCell,
  unifiedLines,
} from "../lib/scm/rows.ts";
import type { DiffFile, DiffHunk } from "../lib/scm/types.ts";
import { languageFamily, tokenizeCode } from "../lib/editor/syntax.ts";
import { summarizeNotebookDiff } from "../lib/jupyter/nbformat.ts";
import { formatQuotedSelection } from "../lib/privacy/redact.ts";

type LangFamily = ReturnType<typeof languageFamily>;

/** What the view shows and what its hunks can do. */
export interface DiffTarget {
  path: string;
  /** Whose diff: a change, a staged change, an untracked file, or a commit's file. */
  kind: "changes" | "staged" | "untracked" | "commit";
  /** The commit, for a commit's file. */
  oid?: string;
}

/** The hunk/line actions offered for a diff of `kind`. */
export type HunkAction = "stage" | "unstage" | "discard";

function hunkActions(kind: DiffTarget["kind"]): HunkAction[] {
  if (kind === "changes") return ["stage", "discard"];
  if (kind === "staged") return ["unstage"];
  return [];
}

const ACTION_LABEL: Record<HunkAction, string> = {
  stage: "Stage Hunk",
  unstage: "Unstage Hunk",
  discard: "Discard Hunk",
};

const LINE_ACTION_LABEL: Record<HunkAction, string> = {
  stage: "Stage",
  unstage: "Unstage",
  discard: "Discard",
};

const cls = (kind: LineKind) =>
  `diff-line diff-${kind === "note" ? "hunk" : kind}`;
const SIGN: Record<LineKind, string> = {
  add: "+",
  del: "-",
  ctx: " ",
  note: "",
};

function SyntaxText(
  props: { text: string; lang: LangFamily; enabled: boolean },
) {
  if (!props.enabled || props.lang === "plain" || !props.text) {
    return <>{props.text}</>;
  }
  const tokens = tokenizeCode(props.text, undefined, props.lang);
  return (
    <>
      {tokens.map((t, i) =>
        t.kind === "plain"
          ? t.text
          : <span class={`tok-${t.kind}`} key={i}>{t.text}</span>
      )}
    </>
  );
}

function UnifiedHunk(props: {
  hunk: DiffHunk;
  lang: LangFamily;
  syntax: boolean;
  selectable: boolean;
  selected: ReadonlySet<number>;
  onToggleLine(index: number): void;
}) {
  return (
    <>
      {unifiedLines(props.hunk).map((l, i) => {
        const canSelect = props.selectable &&
          (l.kind === "add" || l.kind === "del");
        const isSelected = canSelect && props.selected.has(i);
        return (
          <div
            class={`${cls(l.kind)}${canSelect ? " is-selectable" : ""}${
              isSelected ? " is-selected" : ""
            }`}
            data-testid={isSelected ? "scm-line-selected" : undefined}
            key={i}
            onClick={canSelect ? () => props.onToggleLine(i) : undefined}
          >
            <span class="scm-ln">{l.oldNo ?? ""}</span>
            <span class="scm-ln">{l.newNo ?? ""}</span>
            <span class="diff-sign">{SIGN[l.kind]}</span>
            <SyntaxText
              text={l.text}
              lang={props.lang}
              enabled={props.syntax}
            />
          </div>
        );
      })}
    </>
  );
}

function Cell(
  props: { cell?: SideCell; lang: LangFamily; syntax: boolean },
) {
  const c = props.cell;
  if (!c) return <div class="scm-side-cell is-empty" />;
  return (
    <div class={`scm-side-cell ${cls(c.kind)}`}>
      <span class="scm-ln">{c.no ?? ""}</span>
      <SyntaxText text={c.text} lang={props.lang} enabled={props.syntax} />
    </div>
  );
}

function SideHunk(
  props: { hunk: DiffHunk; lang: LangFamily; syntax: boolean },
) {
  return (
    <>
      {sideBySide(props.hunk).map((r, i) => (
        <div class="scm-side-row" key={i}>
          <Cell cell={r.left} lang={props.lang} syntax={props.syntax} />
          <Cell cell={r.right} lang={props.lang} syntax={props.syntax} />
        </div>
      ))}
    </>
  );
}

export function DiffView(props: {
  target: DiffTarget;
  /** The diff (`null` while loading or when there is none: `message` says which). */
  file: DiffFile | null;
  message?: string;
  sideBySide: boolean;
  onSideBySide(on: boolean): void;
  busy: boolean;
  /** Apply a hunk action (discard asks first, in the tile). */
  onHunk(action: HunkAction, index: number): void;
  /** Apply a line-level patch for the selected line indices inside hunk `index`. */
  onLines?(
    action: HunkAction,
    index: number,
    selected: ReadonlySet<number>,
  ): void;
  /** The file's own actions in the view's bar. */
  actions?: ReactNode;
  /** Quote a diff hunk or selected lines straight into the active Coding tile composer. */
  onQuoteToAgent?(quote: string): void;
  onClose(): void;
}) {
  const { file, target } = props;
  const [syntax, setSyntax] = useState(true);
  const isNotebook = target.path.toLowerCase().endsWith(".ipynb");
  const [nbCleanMode, setNbCleanMode] = useState(true);
  const [selectedByHunk, setSelectedByHunk] = useState<
    Record<number, number[]>
  >({});

  // Clear line selections whenever the diff target or file content refreshes.
  useEffect(() => {
    setSelectedByHunk({});
  }, [target.path, target.kind, target.oid, file]);

  const perHunk = file && hunksApply(file) ? hunkActions(target.kind) : [];
  const canSelectLines = !props.sideBySide && perHunk.length > 0 &&
    Boolean(props.onLines);
  const lang = languageFamily(target.path);

  const toggleLine = (hunkIndex: number, lineIndex: number) => {
    setSelectedByHunk((cur) => {
      const prev = new Set(cur[hunkIndex] ?? []);
      if (prev.has(lineIndex)) prev.delete(lineIndex);
      else prev.add(lineIndex);
      return { ...cur, [hunkIndex]: [...prev] };
    });
  };

  return (
    <div
      class="scm-diff"
      data-testid="scm-diff"
      data-path={target.path}
      data-kind={target.kind}
    >
      <div class="scm-diff-bar">
        <span class="scm-diff-path" title={target.path}>{target.path}</span>
        <span class="scm-diff-kind">
          {target.kind === "commit"
            ? target.oid?.slice(0, 7)
            : target.kind === "staged"
            ? "Staged"
            : target.kind === "untracked"
            ? "Untracked"
            : "Working Tree"}
        </span>
        <span class="scm-spacer" />
        {props.actions}
        {isNotebook && (
          <button
            type="button"
            class={`scm-seg-btn${nbCleanMode ? " is-on" : ""}`}
            aria-pressed={nbCleanMode}
            data-testid="scm-diff-ipynb-clean"
            title="Toggle clean Jupyter notebook cell diff (filters execution counts & base64 image noise)"
            onClick={() => setNbCleanMode((v) => !v)}
          >
            {nbCleanMode ? "Notebook Cells" : "Raw JSON"}
          </button>
        )}
        <button
          type="button"
          class={`scm-seg-btn scm-syntax-btn${syntax ? " is-on" : ""}`}
          aria-pressed={syntax}
          data-testid="scm-diff-syntax"
          title="Toggle syntax highlighting"
          onClick={() => setSyntax((v) => !v)}
        >
          Syntax
        </button>
        <div class="scm-seg" role="group" aria-label="Diff layout">
          <button
            type="button"
            class={`scm-seg-btn${props.sideBySide ? "" : " is-on"}`}
            aria-pressed={!props.sideBySide}
            data-testid="scm-diff-unified"
            onClick={() => props.onSideBySide(false)}
          >
            Unified
          </button>
          <button
            type="button"
            class={`scm-seg-btn${props.sideBySide ? " is-on" : ""}`}
            aria-pressed={props.sideBySide}
            data-testid="scm-diff-split"
            onClick={() => props.onSideBySide(true)}
          >
            Side by Side
          </button>
        </div>
        <button
          type="button"
          class="scm-icon-btn"
          data-testid="scm-diff-close"
          aria-label="Close the diff"
          title="Close the diff"
          onClick={props.onClose}
        >
          ×
        </button>
      </div>
      <div class={`scm-diff-body${props.sideBySide ? " is-split" : ""}`}>
        {!file && (
          <div class="scm-dim scm-pad">{props.message ?? "Loading…"}</div>
        )}
        {file?.binary && (
          <div class="scm-dim scm-pad">Binary file: no text diff.</div>
        )}
        {file && !file.binary && file.hunks.length === 0 && (
          <div class="scm-dim scm-pad">
            No changes to show (a mode or rename change only).
          </div>
        )}
        {file && !file.binary && isNotebook && nbCleanMode &&
          file.hunks.length > 0 && (() => {
            const summary = summarizeNotebookDiff(file);
            return (
              <div class="scm-nb-diff" data-testid="scm-nb-diff">
                {summary.skippedNoise > 0 && (
                  <div class="scm-nb-noise-note">
                    Filtered {summary.skippedNoise}{" "}
                    noisy notebook metadata / output lines. Switch to{" "}
                    <strong>Raw JSON</strong> to stage individual hunks.
                  </div>
                )}
                {summary.blocks.map((b) => (
                  <div class="scm-hunk" key={b.index}>
                    <div class="scm-hunk-head">
                      <span class="scm-hunk-range">
                        Cell change #{b.index} ({b.cellType})
                      </span>
                    </div>
                    {b.lines.map((l, li) => (
                      <div class={cls(l.kind)} key={li}>
                        <span class="diff-sign">{SIGN[l.kind]}</span>
                        <SyntaxText
                          text={l.text}
                          lang={b.cellType === "code" ? "python" : "plain"}
                          enabled={syntax}
                        />
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            );
          })()}
        {!(isNotebook && nbCleanMode) && file?.hunks.map((h, i) => {
          const picked = new Set(selectedByHunk[i] ?? []);
          const pickedCount = picked.size;
          return (
            <div
              class="scm-hunk"
              data-testid="scm-hunk"
              key={`${i}:${h.header}`}
            >
              <div class="scm-hunk-head">
                <span class="scm-hunk-range">{h.header}</span>
                {canSelectLines && pickedCount === 0 && (
                  <span class="scm-dim scm-hunk-tip">
                    Click +/- lines to stage individually
                  </span>
                )}
                <span class="scm-spacer" />
                {canSelectLines && pickedCount > 0 && (
                  <>
                    {perHunk.map((a) => (
                      <button
                        type="button"
                        key={`lines-${a}`}
                        class={`scm-link-btn${
                          a === "discard" ? " is-danger" : " is-accent"
                        }`}
                        data-testid={`scm-lines-${a}`}
                        disabled={props.busy}
                        onClick={() => props.onLines!(a, i, picked)}
                      >
                        {LINE_ACTION_LABEL[a]} {pickedCount}{" "}
                        {pickedCount === 1 ? "line" : "lines"}
                      </button>
                    ))}
                    <button
                      type="button"
                      class="scm-link-btn"
                      onClick={() =>
                        setSelectedByHunk((cur) => ({ ...cur, [i]: [] }))}
                    >
                      Clear
                    </button>
                  </>
                )}
                {perHunk.map((a) => (
                  <button
                    type="button"
                    key={a}
                    class={`scm-link-btn${a === "discard" ? " is-danger" : ""}`}
                    data-testid={`scm-hunk-${a}`}
                    disabled={props.busy}
                    onClick={() => props.onHunk(a, i)}
                  >
                    {ACTION_LABEL[a]}
                  </button>
                ))}
                {props.onQuoteToAgent && (
                  <button
                    type="button"
                    class="scm-link-btn"
                    data-testid="scm-hunk-quote"
                    title="Quote this hunk into the active Coding tile composer"
                    onClick={() => {
                      const lines = unifiedLines(h);
                      const chosen = pickedCount > 0
                        ? lines.filter((_, idx) => picked.has(idx))
                        : lines;
                      const startLine = chosen[0]?.newNo ?? chosen[0]?.oldNo ??
                        h.newStart;
                      const last = chosen.at(-1);
                      const endLine = last?.newNo ?? last?.oldNo ??
                        (h.newStart + Math.max(0, h.newLines - 1));
                      const code = chosen.map((l) => `${SIGN[l.kind]}${l.text}`)
                        .join("\n");
                      props.onQuoteToAgent!(formatQuotedSelection({
                        path: target.path,
                        startLine,
                        endLine,
                        code,
                        language: "diff",
                      }));
                    }}
                  >
                    Quote → Agent
                  </button>
                )}
              </div>
              <pre class="scm-hunk-lines">
                {props.sideBySide
                  ? <SideHunk hunk={h} lang={lang} syntax={syntax} />
                  : (
                    <UnifiedHunk
                      hunk={h}
                      lang={lang}
                      syntax={syntax}
                      selectable={canSelectLines}
                      selected={picked}
                      onToggleLine={(idx) => toggleLine(i, idx)}
                    />
                  )}
              </pre>
            </div>
          );
        })}
      </div>
    </div>
  );
}
