// An agent tile's Changes tab: the session's file edits (lib/agent/changes.ts, from its Edit,
// MultiEdit and Write rows) as interactive, syntax-highlighted diffs (Unified or Side by Side),
// with per-file and per-hunk Accept / Revert, Open in editor, and inline "Comment back to agent"
// review notes that format file:line excerpts directly into a follow-up prompt.

import { useState } from "denext";
import {
  type ChangedFile,
  firstLine,
  type RevertHunkRef,
  type RevertResult,
  shortPath,
} from "../lib/agent/changes.ts";
import {
  buildFileHunks,
  buildSideBySideRows,
  type DiffComment,
  formatReviewFeedback,
  type InlineSpan,
  type ReviewDiffLine,
  type ReviewHunk,
  type ReviewSideCell,
  tokenizeCodeLine,
} from "../lib/agent/diff-review.ts";

export interface ChangesHooks {
  /** Accept: mark these files' changes (path → last row id) reviewed. */
  accept(marks: Record<string, string>): void;
  /** Revert these files (absent: the backend's changes cannot be reverted; no Revert buttons). */
  revert?: (paths: string[]) => Promise<RevertResult[]>;
  /** Revert a single hunk of a file without touching sibling hunks. */
  revertHunk?: (path: string, hunk: RevertHunkRef) => Promise<RevertResult>;
  /** Send formatted inline review comments back to the coding agent (and switch to Chat). */
  sendComment?: (text: string) => void;
  /** Open a file in the editor (absent: no editor to open with). */
  openInEditor?: (path: string, line?: number) => void;
  /** Open all changed files' hunks in one unified editable Multibuffer. */
  openInMultibuffer?: (files: ChangedFile[], cwd?: string) => void;
}

/** A diff line's class (`diff-add`, …) for its sign. */
export const diffClass = (sign: string) =>
  sign === "+" ? "add" : sign === "-" ? "del" : sign === "@" ? "hunk" : "ctx";

interface CommentDraftTarget {
  path: string;
  hunkId: string;
  lineNo?: number;
  side?: "old" | "new";
  codeExcerpt?: string;
}

/** Render syntax-highlighted text, optionally preserving intraline word-diff spans. */
function HighlightedCode(
  props: {
    text: string;
    filePath: string;
    syntax: boolean;
    spans?: InlineSpan[];
  },
) {
  const { text, filePath, syntax, spans } = props;
  if (spans && spans.length > 0) {
    return (
      <>
        {spans.map((sp, i) => {
          const content = syntax
            ? tokenizeCodeLine(sp.text, filePath).map((tok, j) =>
              tok.kind === "plain"
                ? tok.text
                : <span class={`diff-tok-${tok.kind}`} key={j}>{tok.text}</span>
            )
            : sp.text;
          return sp.changed
            ? <mark class="diff-inline-change" key={i}>{content}</mark>
            : <span key={i}>{content}</span>;
        })}
      </>
    );
  }
  if (!syntax) return <>{text}</>;
  return (
    <>
      {tokenizeCodeLine(text, filePath).map((tok, i) =>
        tok.kind === "plain"
          ? tok.text
          : <span class={`diff-tok-${tok.kind}`} key={i}>{tok.text}</span>
      )}
    </>
  );
}

function SideCellView(props: {
  cell?: ReviewSideCell;
  filePath: string;
  syntax: boolean;
  canComment: boolean;
  onComment?: (lineNo?: number, side?: "old" | "new", text?: string) => void;
}) {
  const c = props.cell;
  if (!c) return <div class="agent-side-cell is-empty" />;
  const side: "old" | "new" = c.sign === "-" ? "old" : "new";
  return (
    <div class={`agent-side-cell diff-line diff-${diffClass(c.sign)}`}>
      {props.canComment && (
        <button
          type="button"
          class="agent-diff-comment-btn"
          title="Comment on this line"
          aria-label="Comment on this line"
          onClick={() => props.onComment?.(c.lineNo, side, c.text)}
        >
          +
        </button>
      )}
      <span class="agent-diff-ln">{c.lineNo ?? ""}</span>
      <span class="diff-sign">{c.sign}</span>
      <span class="agent-diff-code">
        <HighlightedCode
          text={c.text}
          filePath={props.filePath}
          syntax={props.syntax}
          spans={c.spans}
        />
      </span>
    </div>
  );
}

function HunkLines(props: {
  hunk: ReviewHunk;
  filePath: string;
  sideBySide: boolean;
  syntax: boolean;
  canComment: boolean;
  onCommentLine: (lineNo?: number, side?: "old" | "new", text?: string) => void;
}) {
  const { hunk, filePath, sideBySide, syntax, canComment, onCommentLine } =
    props;
  if (sideBySide) {
    const rows = buildSideBySideRows(hunk);
    return (
      <div class="agent-side-grid" data-testid="agent-diff-split-grid">
        {rows.map((r, i) => (
          <div class="agent-side-row" key={i}>
            <SideCellView
              cell={r.left}
              filePath={filePath}
              syntax={syntax}
              canComment={canComment}
              onComment={onCommentLine}
            />
            <SideCellView
              cell={r.right}
              filePath={filePath}
              syntax={syntax}
              canComment={canComment}
              onComment={onCommentLine}
            />
          </div>
        ))}
      </div>
    );
  }
  return (
    <>
      {hunk.lines.map((l: ReviewDiffLine, i: number) => {
        const lineNo = l.sign === "-" ? l.oldNo : l.newNo ?? l.oldNo;
        const side: "old" | "new" = l.sign === "-" ? "old" : "new";
        return (
          <div
            class={`diff-line diff-${diffClass(l.sign)}`}
            key={`${hunk.id}-${i}`}
          >
            {canComment && (
              <button
                type="button"
                class="agent-diff-comment-btn"
                title="Comment on this line"
                aria-label="Comment on this line"
                onClick={() => onCommentLine(lineNo, side, l.text)}
              >
                +
              </button>
            )}
            <span class="agent-diff-ln">{l.oldNo ?? ""}</span>
            <span class="agent-diff-ln">{l.newNo ?? ""}</span>
            <span class="diff-sign">{l.sign}</span>
            <span class="agent-diff-code">
              <HighlightedCode
                text={l.text}
                filePath={filePath}
                syntax={syntax}
              />
            </span>
          </div>
        );
      })}
    </>
  );
}

export function ChangesView(
  props: {
    files: ChangedFile[];
    cwd?: string;
    hooks: ChangesHooks;
  },
) {
  const { files, hooks } = props;
  /** The files a Revert asks about (`null`: not asking). */
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  /** Why a file or hunk was not reverted. */
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  /** Unified vs Side-by-Side view toggle. */
  const [sideBySide, setSideBySide] = useState(false);
  /** Syntax highlighting toggle (on by default). */
  const [syntax, setSyntax] = useState(true);
  /** Individually accepted or reverted hunks (`${path}::${hunk.id}` → status). */
  const [resolvedHunks, setResolvedHunks] = useState<
    Record<string, "accepted" | "reverted">
  >({});
  /** Queued inline review comments waiting to be sent to the agent. */
  const [comments, setComments] = useState<DiffComment[]>([]);
  /** Active inline comment composer target (`null`: closed). */
  const [draftTarget, setDraftTarget] = useState<CommentDraftTarget | null>(
    null,
  );
  const [draftBody, setDraftBody] = useState("");

  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const label = (f: ChangedFile) => shortPath(f.path, props.cwd);
  const lastOf = (f: ChangedFile) => f.changes.at(-1)!.rowId;
  const hunkStateKey = (path: string, hunkId: string) => `${path}::${hunkId}`;

  const revert = async (paths: string[]) => {
    setConfirm(null);
    if (!hooks.revert) return;
    setBusy(true);
    try {
      const results = await hooks.revert(paths);
      const next: Record<string, string> = {};
      for (const r of results) if (!r.ok) next[r.path] = r.reason ?? "failed";
      setErrors(next);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      setErrors(Object.fromEntries(paths.map((p) => [p, reason])));
    } finally {
      setBusy(false);
    }
  };

  const markHunkDone = (
    file: ChangedFile,
    allHunks: ReviewHunk[],
    hunkId: string,
    kind: "accepted" | "reverted",
  ) => {
    const key = hunkStateKey(file.path, hunkId);
    const next = { ...resolvedHunks, [key]: kind };
    setResolvedHunks(next);
    // If every hunk in this file is now resolved, mark the file reviewed so it clears cleanly.
    if (allHunks.every((h) => next[hunkStateKey(file.path, h.id)])) {
      hooks.accept({ [file.path]: lastOf(file) });
    }
  };

  const revertOneHunk = async (
    file: ChangedFile,
    allHunks: ReviewHunk[],
    hunk: ReviewHunk,
  ) => {
    if (!hooks.revertHunk) return;
    setBusy(true);
    try {
      const res = await hooks.revertHunk(file.path, {
        rowId: hunk.rowId,
        index: hunk.hunkIndex,
      });
      if (!res.ok) {
        setErrors({
          ...errors,
          [file.path]: res.reason ?? "failed to revert hunk",
        });
      } else {
        const nextErrors = { ...errors };
        delete nextErrors[file.path];
        setErrors(nextErrors);
        markHunkDone(file, allHunks, hunk.id, "reverted");
      }
    } catch (e) {
      setErrors({
        ...errors,
        [file.path]: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const openCommentBox = (target: CommentDraftTarget) => {
    setDraftTarget(target);
    setDraftBody("");
  };

  const addDraftComment = (sendImmediately: boolean) => {
    if (!draftTarget) return;
    const trimmed = draftBody.trim();
    if (!trimmed) return;
    const item: DiffComment = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      path: draftTarget.path,
      hunkId: draftTarget.hunkId,
      ...(draftTarget.lineNo !== undefined
        ? { lineNo: draftTarget.lineNo }
        : {}),
      ...(draftTarget.side ? { side: draftTarget.side } : {}),
      ...(draftTarget.codeExcerpt
        ? { codeExcerpt: draftTarget.codeExcerpt }
        : {}),
      body: trimmed,
    };
    setDraftTarget(null);
    setDraftBody("");
    if (sendImmediately && hooks.sendComment) {
      const prompt = formatReviewFeedback([...comments, item], props.cwd);
      setComments([]);
      if (prompt) hooks.sendComment(prompt);
    } else {
      setComments([...comments, item]);
    }
  };

  const sendAllComments = () => {
    if (!hooks.sendComment || comments.length === 0) return;
    const prompt = formatReviewFeedback(comments, props.cwd);
    setComments([]);
    if (prompt) hooks.sendComment(prompt);
  };

  if (files.length === 0) {
    return (
      <div class="agent-changes" data-testid="agent-changes">
        <div class="agent-welcome" data-testid="agent-changes-empty">
          <div>No changes to review.</div>
          <div class="agent-dim">
            Files the agent edits or writes show here as one diff.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div class="agent-changes" data-testid="agent-changes">
      <div class="agent-changes-bar">
        <span data-testid="agent-changes-count">
          {files.length} {files.length === 1 ? "file" : "files"} changed
        </span>
        <span class="agent-change-add">+{added}</span>
        <span class="agent-change-del">−{removed}</span>
        <div class="agent-diff-seg" role="group" aria-label="Diff layout">
          <button
            type="button"
            class={`agent-diff-seg-btn${sideBySide ? "" : " is-on"}`}
            aria-pressed={!sideBySide}
            data-testid="agent-diff-unified"
            onClick={() => setSideBySide(false)}
          >
            Unified
          </button>
          <button
            type="button"
            class={`agent-diff-seg-btn${sideBySide ? " is-on" : ""}`}
            aria-pressed={sideBySide}
            data-testid="agent-diff-split"
            onClick={() => setSideBySide(true)}
          >
            Split
          </button>
        </div>
        <button
          type="button"
          class={`btn-quiet agent-btn${syntax ? " is-active" : ""}`}
          data-testid="agent-diff-syntax"
          aria-pressed={syntax}
          title="Toggle syntax highlighting in diffs"
          onClick={() => setSyntax(!syntax)}
        >
          Syntax
        </button>
        {hooks.openInMultibuffer && (
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="agent-changes-multibuffer"
            title="Open all changed files' hunks in one unified editable Multibuffer"
            onClick={() => hooks.openInMultibuffer!(files, props.cwd)}
          >
            Open in Multibuffer
          </button>
        )}
        <span class="agent-changes-spacer" />
        {hooks.sendComment && comments.length > 0 && (
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="agent-review-send"
            title="Send all queued review comments to the agent"
            onClick={sendAllComments}
          >
            Send {comments.length}{" "}
            {comments.length === 1 ? "comment" : "comments"} to agent
          </button>
        )}
        <button
          type="button"
          class="btn-quiet agent-btn"
          data-testid="agent-accept-all"
          title="Dismiss every change from this list (the files stay as they are)"
          disabled={busy}
          onClick={() =>
            hooks.accept(
              Object.fromEntries(files.map((f) => [f.path, lastOf(f)])),
            )}
        >
          Accept all
        </button>
        {hooks.revert && (
          <button
            type="button"
            class="btn-quiet agent-btn is-danger"
            data-testid="agent-revert-all"
            title="Put every file back as it was before this session's changes"
            disabled={busy}
            onClick={() => setConfirm(files.map((f) => f.path))}
          >
            Revert all…
          </button>
        )}
      </div>
      {confirm && (
        <div
          class="agent-changes-confirm"
          role="alertdialog"
          aria-label="Revert"
          data-testid="agent-revert-confirm"
        >
          <span>
            Revert{" "}
            <b>
              {confirm.length === 1
                ? shortPath(confirm[0], props.cwd)
                : `${confirm.length} files`}
            </b>{" "}
            to before this session's changes? Only the agent's changes are
            undone; a file that changed since is left alone.
          </span>
          <button
            type="button"
            class="btn-primary agent-btn is-danger"
            data-testid="agent-revert-yes"
            onClick={() => void revert(confirm)}
          >
            Revert
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="agent-revert-no"
            onClick={() => setConfirm(null)}
          >
            Cancel
          </button>
        </div>
      )}
      {files.map((f) => {
        const hunks = buildFileHunks(f);
        const visibleHunks = hunks.filter(
          (h) => !resolvedHunks[hunkStateKey(f.path, h.id)],
        );
        const fileComments = comments.filter((c) => c.path === f.path);
        return (
          <div
            class="agent-change-file"
            data-testid="agent-change-file"
            data-path={f.path}
            key={f.path}
          >
            <div class="agent-change-head">
              <button
                type="button"
                class="agent-tool-head agent-change-name"
                aria-expanded={!closed[f.path]}
                onClick={() =>
                  setClosed({ ...closed, [f.path]: !closed[f.path] })}
              >
                <span class="agent-dim">{closed[f.path] ? "▸" : "▾"}</span>{" "}
                {label(f)}
              </button>
              {f.created && <span class="agent-change-new">new</span>}
              <span class="agent-change-add">+{f.added}</span>
              <span class="agent-change-del">−{f.removed}</span>
              {fileComments.length > 0 && (
                <span class="agent-change-comment-badge">
                  {fileComments.length}{" "}
                  {fileComments.length === 1 ? "note" : "notes"}
                </span>
              )}
              <span class="agent-changes-spacer" />
              {hooks.openInEditor && (
                <button
                  type="button"
                  class="agent-link-btn"
                  data-testid="agent-change-open"
                  title="Open in the editor (Settings → Links)"
                  onClick={() => hooks.openInEditor!(f.path, firstLine(f))}
                >
                  Open
                </button>
              )}
              <button
                type="button"
                class="agent-link-btn"
                data-testid="agent-change-accept"
                title="Dismiss this file's changes from the list"
                disabled={busy}
                onClick={() => hooks.accept({ [f.path]: lastOf(f) })}
              >
                Accept
              </button>
              {hooks.revert && (
                <button
                  type="button"
                  class="agent-link-btn is-danger"
                  data-testid="agent-change-revert"
                  title="Put this file back as it was before this session's changes"
                  disabled={busy}
                  onClick={() => setConfirm([f.path])}
                >
                  Revert
                </button>
              )}
            </div>
            {errors[f.path] && (
              <div class="agent-change-error" data-testid="agent-change-error">
                ! Not reverted: {errors[f.path]}
              </div>
            )}
            {!closed[f.path] && (
              <div class="agent-hunk-list">
                {visibleHunks.map((h) => {
                  const hunkComments = fileComments.filter((c) =>
                    c.hunkId === h.id
                  );
                  const draftingHere = draftTarget?.path === f.path &&
                    draftTarget?.hunkId === h.id;
                  return (
                    <div
                      class="agent-hunk"
                      data-testid="agent-hunk"
                      data-hunk={h.id}
                      key={h.id}
                    >
                      <div class="diff-line diff-hunk agent-hunk-head">
                        <span class="agent-hunk-range">{h.header}</span>
                        <span class="agent-change-add">+{h.added}</span>
                        <span class="agent-change-del">−{h.removed}</span>
                        <span class="agent-changes-spacer" />
                        {hooks.sendComment && (
                          <button
                            type="button"
                            class="agent-link-btn"
                            data-testid="agent-hunk-comment"
                            title="Attach a review comment on this hunk to send back to the agent"
                            onClick={() =>
                              openCommentBox({
                                path: f.path,
                                hunkId: h.id,
                                lineNo: h.newStart ?? h.oldStart,
                                codeExcerpt: h.lines.find((l) =>
                                  l.sign === "+"
                                )?.text ?? h.lines[0]?.text,
                              })}
                          >
                            Comment
                          </button>
                        )}
                        <button
                          type="button"
                          class="agent-link-btn"
                          data-testid="agent-hunk-accept"
                          title="Accept and dismiss just this hunk"
                          disabled={busy}
                          onClick={() =>
                            markHunkDone(f, hunks, h.id, "accepted")}
                        >
                          Accept hunk
                        </button>
                        {hooks.revertHunk && h.canRevert && (
                          <button
                            type="button"
                            class="agent-link-btn is-danger"
                            data-testid="agent-hunk-revert"
                            title="Undo just this hunk on disk, keeping sibling hunks"
                            disabled={busy}
                            onClick={() => void revertOneHunk(f, hunks, h)}
                          >
                            Revert hunk
                          </button>
                        )}
                      </div>
                      <pre
                        class={`agent-detail agent-diff${
                          sideBySide ? " is-split" : ""
                        }`}
                        data-testid="agent-diff"
                      >
                        <HunkLines
                          hunk={h}
                          filePath={f.path}
                          sideBySide={sideBySide}
                          syntax={syntax}
                          canComment={Boolean(hooks.sendComment)}
                          onCommentLine={(lineNo, side, text) =>
                            openCommentBox({
                              path: f.path,
                              hunkId: h.id,
                              lineNo,
                              side,
                              codeExcerpt: text,
                            })}
                        />
                      </pre>
                      {hunkComments.length > 0 && (
                        <div class="agent-comment-list">
                          {hunkComments.map((c) => (
                            <div
                              class="agent-comment-card"
                              data-testid="agent-comment-card"
                              key={c.id}
                            >
                              <div class="agent-comment-meta">
                                <span>
                                  {c.lineNo ? `Line ${c.lineNo}` : "Hunk note"}
                                </span>
                                <button
                                  type="button"
                                  class="agent-link-btn"
                                  onClick={() =>
                                    setComments(
                                      comments.filter((x) => x.id !== c.id),
                                    )}
                                >
                                  Remove
                                </button>
                              </div>
                              <div class="agent-comment-body">{c.body}</div>
                            </div>
                          ))}
                        </div>
                      )}
                      {draftingHere && (
                        <div
                          class="agent-comment-composer"
                          data-testid="agent-comment-composer"
                        >
                          <div class="agent-comment-composer-head">
                            <span>
                              Comment on{" "}
                              <code>
                                {label(f)}
                                {draftTarget.lineNo
                                  ? `:${draftTarget.lineNo}`
                                  : ""}
                              </code>
                            </span>
                            {draftTarget.codeExcerpt && (
                              <code class="agent-comment-excerpt">
                                {draftTarget.codeExcerpt.trim().slice(0, 80)}
                              </code>
                            )}
                          </div>
                          <textarea
                            class="agent-comment-input"
                            data-testid="agent-comment-input"
                            rows={2}
                            placeholder="Ask the agent to change or fix this…"
                            value={draftBody}
                            onInput={(e) =>
                              setDraftBody(
                                (e.currentTarget as HTMLTextAreaElement).value,
                              )}
                            onKeyDown={(e) => {
                              if (
                                (e.metaKey || e.ctrlKey) && e.key === "Enter"
                              ) {
                                e.preventDefault();
                                addDraftComment(true);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setDraftTarget(null);
                              }
                            }}
                          />
                          <div class="agent-comment-actions">
                            <button
                              type="button"
                              class="btn-primary agent-btn"
                              data-testid="agent-comment-send-now"
                              disabled={!draftBody.trim()}
                              onClick={() => addDraftComment(true)}
                            >
                              Send to agent
                            </button>
                            <button
                              type="button"
                              class="btn-quiet agent-btn"
                              data-testid="agent-comment-queue"
                              disabled={!draftBody.trim()}
                              onClick={() => addDraftComment(false)}
                            >
                              Add to review
                            </button>
                            <button
                              type="button"
                              class="btn-quiet agent-btn"
                              onClick={() => setDraftTarget(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
