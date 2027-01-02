// The Source Control tile (VS Code's Source Control view, a sensible subset): one repository per
// tile (a worktree counts as one), its root in the entry's `scm` (lib/scm/tile.ts). No PTY: git
// runs in the `scm` desktop extension (desktop/scm.ts), or the demo's in-memory repository.
//
// - Header: the repository's name, the branch picker (switch, with a warning when the tree is
//   dirty; create from HEAD), ahead / behind, Fetch / Pull / Push / Sync (progress and Cancel
//   while one runs), Refresh, "Follow focused terminal" and Change Repository.
// - Commit box: the message (⌘↩ / Ctrl+Enter in the box commits: the box takes that key from
//   the workspace's Maximize Tile while it has the keyboard, nowhere else), Commit, and a menu
//   with Commit Staged, Commit All and Amend. With nothing staged, Commit offers to stage
//   everything and commit (VS Code's smart commit).
// - Change groups: Merge Changes, Staged Changes, Changes, Untracked. A row shows its letter and
//   path, and on hover Open File, Reveal, Stage / Unstage and Discard (asks; untracked files go to
//   the Trash where there is one, else a delete is confirmed). Each group has Stage All / Unstage
//   All / Discard All. A row an agent tile in this repository changed (and nobody reviewed yet)
//   wears an "agent" badge.
// - A row's click shows its diff in the tile (app/scm-diff.tsx), with hunk staging.
// - History, Stashes and Worktrees below (app/scm-history.tsx).
//
// Data and refreshes: app/use-scm.ts (file watch, focus, own actions, agents' turns; no timer).

import { type ReactNode, useEffect, useRef, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import { isFocusInTileOrToolbar } from "../lib/workspace/tile-toolbar.ts";
import type { TerminalEntry } from "../lib/workspace/store.ts";
import type { KeyPlatform } from "../lib/workspace/keys.ts";
import { trashName } from "../lib/os-labels.ts";
import {
  changeKey,
  changePaths,
  commitPlan,
  GROUPS,
  LETTER_NAMES,
  repoName,
  type ScmTile,
} from "../lib/scm/tile.ts";
import { hunkPatch, linePatch } from "../lib/scm/patch.ts";
import type { ForgePr } from "../lib/scm/blame.ts";
import {
  buildPrAuditPrompt,
  formatPrReviewBody,
  parsePrDiffFiles,
  parseReviewFindings,
  type PrDiffFile,
  type PrReviewEvent,
  type ReviewFocus,
} from "../lib/agent/pr-review.ts";
import type {
  CommitFile,
  DiffFile,
  ScmChange,
  ScmClient,
  ScmGroup,
  ScmStash,
} from "../lib/scm/types.ts";
import { type ScmView, useScm } from "./use-scm.ts";
import type { WorktreeMark } from "../lib/scm/worktrees.ts";
import { type DiffTarget, DiffView, type HunkAction } from "./scm-diff.tsx";
import { PopupMenu } from "./web-menu.tsx";
import {
  buildTextareaClipboardCallbacks,
  buildTextareaEmojiPicker,
  buildTextContextMenuEntries,
  tryNativeTextareaInsert,
} from "./text-context-menu.ts";
import { getPtyBackend } from "../lib/pty-client.ts";
import {
  applyTextTransform,
  TEXT_TRANSFORMS,
  type TextTransformId,
} from "../lib/text-transforms.ts";
import {
  cleanWritingToolResult,
  replaceTextRange,
  WRITING_TOOLS,
  type WritingToolKind,
} from "../lib/editor/writing-tools.ts";
import {
  HistoryList,
  Section,
  StashForm,
  StashList,
  TagForm,
  TagList,
  WorktreeForm,
  WorktreeList,
} from "./scm-history.tsx";

/** What Source Control tiles are drawn with (the workspace's). */
export interface ScmTileHooks {
  client: ScmClient;
  platform: KeyPlatform;
  /** Change the tile's repository or its follow setting. */
  setTile(id: string, patch: Partial<ScmTile>): void;
  /** The repository of the terminal focused last (for "Follow focused terminal"). */
  followRoot: string | null;
  /** Bumped when an agent's turn ends: refresh. */
  tick: number;
  /** The folders of the open terminals (Change Repository suggests their repositories). */
  terminalFolders(): Promise<string[]>;
  /** Paths (relative to `root`) agent tiles in `root` changed and nobody reviewed yet. */
  agentPaths(root: string): ReadonlySet<string>;
  /** Open a file in the external editor (Settings → Links); absent: no editor. */
  openFile?: (path: string) => void;
  /** Open a file directly in Qutty's Built-in VS Code-style Editor tile. */
  openInBuiltinEditor?: (path: string) => void;
  /** Open the native OS folder chooser to select a repository folder. */
  pickFolder?: () => Promise<string | null>;
  /** Show a file or folder in Finder / the file manager. */
  reveal(path: string): void;
  /** A terminal in `cwd`, beside this tile. */
  openTerminal(cwd: string): void;
  /** A Source Control tile for `root`, beside this one. */
  openScm(root: string): void;
  /** Open a worktree as a workspace of its own (a new window with a terminal in it). */
  openWorktree(mark: WorktreeMark): void;
  /** Launch or focus a Coding tile seeded with an automated PR review audit prompt. */
  launchPrReview?: (root: string, prNumber: number, prompt: string) => void;
  /** Quote a diff hunk/selection into the active Coding tile composer. */
  onQuoteToAgent?: (quote: string) => void;
  /** Run an AI writing tool (proofread / rewrite) on commit message text. */
  writingTool?: (kind: WritingToolKind, text: string) => Promise<string>;
  /** Settings → Source Control → Worktree folder (empty: beside the repository). */
  worktreeFolder: string;
}

/** Give Source Control tile `id` the keyboard: its commit box (unless it has it already). */
export function focusScmTile(id: string): void {
  const tile = document.querySelector(`[data-testid=tile][data-id="${id}"]`);
  if (!tile || isFocusInTileOrToolbar(id, document.activeElement, tile)) return;
  tile.querySelector<HTMLElement>("[data-commit-box], [data-scm-focus]")?.focus(
    {
      preventScroll: true,
    },
  );
}

/** A question the tile asks before a destructive or surprising action. */
interface Confirm {
  text: ReactNode;
  label: string;
  danger?: boolean;
  run(): void;
}

export function ScmBody(props: {
  entry: TerminalEntry;
  hooks: ScmTileHooks;
  focused: boolean;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const { entry, hooks } = props;
  const tile = entry.scm ?? { root: null };
  const root = tile.root;
  const view = useScm({
    client: hooks.client,
    root,
    focused: props.focused,
    tick: hooks.tick,
  });
  const [choosing, setChoosing] = useState(false);

  // Follow the focused terminal's repository.
  useEffect(() => {
    if (tile.follow && hooks.followRoot && hooks.followRoot !== root) {
      hooks.setTile(entry.id, { root: hooks.followRoot });
    }
  }, [tile.follow, hooks.followRoot]);

  return (
    <div
      class="scm"
      data-testid="scm"
      data-part="scm-body"
      data-root={root ?? ""}
    >
      {!root || choosing
        ? (
          <Chooser
            hooks={hooks}
            current={root}
            onPick={(r) => {
              setChoosing(false);
              hooks.setTile(entry.id, { root: r, follow: false });
            }}
            {...(root ? { onCancel: () => setChoosing(false) } : {})}
          />
        )
        : (
          <Panel
            id={entry.id}
            root={root}
            follow={tile.follow === true}
            show={tile.show}
            hooks={hooks}
            view={view}
            onChoose={() => setChoosing(true)}
            toolbarHost={props.toolbarHost}
            toolbarActive={props.toolbarActive}
          />
        )}
    </div>
  );
}

const RECENT_SCM_REPOS_KEY = "qutty.scm.recentRepos.v1";

function loadRecentRepos(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_SCM_REPOS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((r): r is string =>
        typeof r === "string" && r.trim().length > 0
      ).slice(0, 8);
    }
  } catch { /* ignore */ }
  return [];
}

function recordRecentRepo(root: string): void {
  try {
    const prev = loadRecentRepos().filter((r) => r !== root);
    globalThis.localStorage?.setItem(
      RECENT_SCM_REPOS_KEY,
      JSON.stringify([root, ...prev].slice(0, 8)),
    );
  } catch { /* ignore */ }
}

/** Pick the repository: a native OS folder chooser, a typed folder, or recent/open repositories. */
function Chooser(props: {
  hooks: ScmTileHooks;
  current: string | null;
  onPick(root: string): void;
  onCancel?: () => void;
}) {
  const { hooks } = props;
  const [path, setPath] = useState(props.current ?? "");
  const [error, setError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [repos, setRepos] = useState<string[]>([]);
  const [recentRepos] = useState<string[]>(() => loadRecentRepos());
  useEffect(() => {
    let gone = false;
    void hooks.terminalFolders().then(async (dirs) => {
      const roots = await Promise.all(
        dirs.map((d) => hooks.client.repoRoot(d).catch(() => null)),
      );
      if (!gone) setRepos([...new Set(roots.filter((r): r is string => !!r))]);
    });
    return () => void (gone = true);
  }, [hooks]);
  const pickRoot = (r: string) => {
    recordRecentRepo(r);
    props.onPick(r);
  };
  const open = async (p: string) => {
    setError(null);
    const r = await hooks.client.repoRoot(p.trim()).catch(() => null);
    if (r) pickRoot(r);
    else setError(`${p.trim() || "That folder"} is not in a git repository.`);
  };
  const browse = async () => {
    if (!hooks.pickFolder || browsing) return;
    setBrowsing(true);
    setError(null);
    try {
      const picked = await hooks.pickFolder();
      if (picked) {
        setPath(picked);
        await open(picked);
      }
    } finally {
      setBrowsing(false);
    }
  };
  const filteredRecent = recentRepos.filter((r) => !repos.includes(r));
  return (
    <div class="scm-chooser" data-testid="scm-chooser">
      <div class="scm-chooser-title">Choose a repository</div>
      <form
        class="scm-form"
        onSubmit={(e) => {
          e.preventDefault();
          void open(path);
        }}
      >
        <input
          class="scm-input"
          data-testid="scm-chooser-path"
          data-scm-focus
          placeholder="/path/to/a/folder in a repository"
          value={path}
          onInput={(e) => setPath((e.target as HTMLInputElement).value)}
        />
        {hooks.pickFolder && (
          <button
            type="button"
            class="btn-quiet scm-btn"
            data-testid="scm-chooser-browse"
            disabled={browsing}
            onClick={() => void browse()}
            title="Choose a folder using the system file dialog"
          >
            {browsing ? "Browsing…" : "Browse…"}
          </button>
        )}
        <button
          type="submit"
          class="btn-primary scm-btn"
          data-testid="scm-chooser-open"
        >
          Open
        </button>
        {props.onCancel && (
          <button
            type="button"
            class="btn-quiet scm-btn"
            onClick={props.onCancel}
          >
            Cancel
          </button>
        )}
      </form>
      {error && (
        <div class="scm-error" data-testid="scm-chooser-error">{error}</div>
      )}
      {repos.length > 0 && (
        <div class="scm-chooser-list">
          <div class="scm-dim">Repositories of the open terminals</div>
          {repos.map((r) => (
            <button
              type="button"
              class="scm-row"
              data-testid="scm-chooser-repo"
              key={r}
              onClick={() => pickRoot(r)}
            >
              <span class="scm-path">
                <b>{repoName(r)}</b> <span class="scm-dim">{r}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {filteredRecent.length > 0 && (
        <div class="scm-chooser-list">
          <div class="scm-dim">Recent repositories</div>
          {filteredRecent.map((r) => (
            <button
              type="button"
              class="scm-row"
              data-testid="scm-chooser-recent"
              key={r}
              onClick={() => void open(r)}
            >
              <span class="scm-path">
                <b>{repoName(r)}</b> <span class="scm-dim">{r}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A file's name and its folder, for a row. */
function PathLabel(props: { change: ScmChange }) {
  const { path, origPath } = props.change;
  const slash = path.lastIndexOf("/");
  return (
    <span class="scm-path" title={origPath ? `${origPath} → ${path}` : path}>
      <span class="scm-name">{path.slice(slash + 1)}</span>
      {slash > 0 && <span class="scm-dir">{path.slice(0, slash)}</span>}
      {origPath && <span class="scm-dir">← {origPath}</span>}
    </span>
  );
}

/** What a row of `group` offers: stage, unstage, discard. */
const ROW_ACTIONS: Record<ScmGroup, ("stage" | "unstage" | "discard")[]> = {
  merge: ["stage"],
  staged: ["unstage"],
  changes: ["discard", "stage"],
  untracked: ["discard", "stage"],
};

const ACTION_TEXT = { stage: "Stage", unstage: "Unstage", discard: "Discard" };

function Panel(props: {
  id: string;
  root: string;
  follow: boolean;
  show?: "worktrees";
  hooks: ScmTileHooks;
  view: ScmView;
  onChoose(): void;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const { root, hooks, view } = props;
  const { client } = hooks;
  const status = view.data.status;
  const changes = status?.changes ?? [];
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [menu, setMenu] = useState<"commit" | "branch" | null>(null);
  const commitBoxRef = useRef<HTMLTextAreaElement | null>(null);
  const messageRef = useRef(message);
  messageRef.current = message;
  const [commitContextMenu, setCommitContextMenu] = useState<
    {
      x: number;
      y: number;
      start: number;
      end: number;
      selectedText: string;
    } | null
  >(null);
  const [writingBusy, setWritingBusy] = useState<WritingToolKind | null>(null);
  const [commitNotice, setCommitNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [target, setTarget] = useState<DiffTarget | null>(null);
  const [diff, setDiff] = useState<{ file: DiffFile | null; message?: string }>(
    { file: null },
  );
  const [split, setSplit] = useState(false);
  const [open, setOpen] = useState({
    history: true,
    stashes: false,
    tags: false,
    worktrees: false,
    prs: false,
  });
  const [prs, setPrs] = useState<ForgePr[]>([]);
  const [prsError, setPrsError] = useState<string | null>(null);
  const [prsLoading, setPrsLoading] = useState(false);
  const [prTitle, setPrTitle] = useState("");
  const [prBase, setPrBase] = useState("");
  const [prBody, setPrBody] = useState("");
  const [prDraft, setPrDraft] = useState(false);
  const [prNotice, setPrNotice] = useState<string | null>(null);
  const [reviewingPr, setReviewingPr] = useState<
    { pr: ForgePr; diff: string; files: PrDiffFile[] } | null
  >(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewFocus, setReviewFocus] = useState<Record<ReviewFocus, boolean>>({
    bugs: true,
    security: true,
    tests: true,
    performance: false,
  });
  const [reviewDraft, setReviewDraft] = useState("");
  const [reviewSelected, setReviewSelected] = useState<Record<string, boolean>>(
    {},
  );
  const [reviewEvent, setReviewEvent] = useState<PrReviewEvent>("comment");
  const [reviewPublishing, setReviewPublishing] = useState(false);

  const openPrReview = async (pr: ForgePr) => {
    setReviewLoading(true);
    setPrsError(null);
    setPrNotice(null);
    try {
      const res = await client.forgePrDiff({ root, number: pr.number });
      if (!res.ok) {
        setPrsError(res.error ?? `Could not fetch diff for PR #${pr.number}`);
        return;
      }
      setReviewingPr({
        pr,
        diff: res.diff,
        files: parsePrDiffFiles(res.diff),
      });
      setReviewDraft("");
      setReviewSelected({});
    } finally {
      setReviewLoading(false);
    }
  };

  const parsedReviewFindings = parseReviewFindings(reviewDraft);

  const loadPrs = async () => {
    setPrsLoading(true);
    setPrsError(null);
    try {
      const res = await client.forgePrs(root);
      if (!res.ok) setPrsError(res.error ?? "Unable to list pull requests.");
      else setPrs(res.prs);
    } catch (e) {
      setPrsError(e instanceof Error ? e.message : String(e));
    } finally {
      setPrsLoading(false);
    }
  };

  useEffect(() => {
    if (open.prs) void loadPrs();
  }, [open.prs, root]);
  const [openOid, setOpenOid] = useState<string | null>(null);
  const [commitFiles, setCommitFiles] = useState<CommitFile[] | null>(null);
  const [filter, setFilter] = useState("");
  const [closed, setClosed] = useState<Partial<Record<ScmGroup, boolean>>>({});
  // "New Worktree…" / "Open Worktree…" opened this tile on its worktrees.
  useEffect(() => {
    if (props.show !== "worktrees") return;
    setOpen((o) => ({ ...o, worktrees: true }));
    hooks.setTile(props.id, { show: undefined });
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(
        `[data-testid=tile][data-id="${props.id}"] [data-testid=scm-section-worktrees]`,
      )?.scrollIntoView({ block: "nearest" })
    );
  }, [props.show]);
  const now = Date.now();
  const agent = hooks.agentPaths(root);
  const mainRepo = view.data.worktrees[0]?.path ?? root;
  const removeWorktree = (path: string) => {
    const remove = (force: boolean) =>
      void view.act(async () => {
        const r = await client.worktreeRemove({
          root,
          path,
          ...(force ? { force } : {}),
        });
        if (r.dirty && !force) {
          ask({
            text: (
              <>
                <b>{path}</b>{" "}
                has uncommitted changes. Remove it anyway (--force)? Those
                changes are lost; its branch stays.
              </>
            ),
            label: "Remove Anyway",
            danger: true,
            run: () => remove(true),
          });
          return { ok: true };
        }
        return r;
      });
    ask({
      text: (
        <>
          Remove the worktree at{" "}
          <b>{path}</b>? Its branch stays, and so do its commits.
        </>
      ),
      label: "Remove Worktree",
      danger: true,
      run: () => remove(false),
    });
  };
  const abs = (p: string) => `${root}/${p}`;
  const busy = view.busy || view.op !== null;

  // The diff shown follows the repository: reloaded after every refresh.
  const diffSeq = useRef(0);
  useEffect(() => {
    if (!target) return;
    const seq = ++diffSeq.current;
    const load = target.kind === "commit"
      ? client.commitDiff(root, target.oid!, target.path)
      : client.diff({ root, path: target.path, kind: target.kind });
    load.then(
      (file) => {
        if (seq !== diffSeq.current) return;
        setDiff(
          file
            ? { file }
            : { file: null, message: "No changes in this file now." },
        );
      },
      (e) =>
        seq === diffSeq.current &&
        setDiff({ file: null, message: String(e?.message ?? e) }),
    );
  }, [target, view.data, root, client]);

  // A file that left its group (staged, committed) closes its diff.
  useEffect(() => {
    if (!target || target.kind === "commit" || !status) return;
    if (
      !changes.some((c) => c.path === target.path && c.group === target.kind)
    ) {
      const moved = changes.find((c) =>
        c.path === target.path && c.group !== "merge"
      );
      setTarget(
        moved
          ? { path: moved.path, kind: moved.group as DiffTarget["kind"] }
          : null,
      );
    }
  }, [status]);

  // A commit's files, when one is opened.
  useEffect(() => {
    setCommitFiles(null);
    if (!openOid) return;
    let gone = false;
    client.commitFiles(root, openOid).then(
      (f) => !gone && setCommitFiles(f),
      () => !gone && setCommitFiles([]),
    );
    return () => void (gone = true);
  }, [openOid, root, client]);

  const ask = (c: Confirm) => setConfirm(c);
  const files = (list: ScmChange[]) =>
    list.length === 1 ? list[0].path : `${list.length} files`;

  const stage = (list: ScmChange[]) =>
    void view.act(() => client.stage({ root, paths: changePaths(list) }));
  const unstage = (list: ScmChange[]) =>
    void view.act(() => client.unstage({ root, paths: changePaths(list) }));
  const discardUntracked = (list: ScmChange[]) => {
    const paths = list.map((c) => c.path);
    void view.act(async () => {
      const r = await client.discardUntracked({ root, paths });
      if (r.needsConfirm) {
        ask({
          text: (
            <>
              There is no {trashName(hooks.platform)} here. Delete{" "}
              <b>{files(list)}</b> for good? This cannot be undone.
            </>
          ),
          label: "Delete",
          danger: true,
          run: () =>
            void view.act(() =>
              client.discardUntracked({ root, paths, confirmDelete: true })
            ),
        });
        return { ok: true };
      }
      return r;
    });
  };
  const discard = (list: ScmChange[], group: ScmGroup) => {
    if (group === "untracked") {
      ask({
        text: (
          <>
            Move <b>{files(list)}</b> to the {trashName(hooks.platform)}?
          </>
        ),
        label: `Move to ${trashName(hooks.platform)}`,
        danger: true,
        run: () => discardUntracked(list),
      });
      return;
    }
    ask({
      text: (
        <>
          Discard the changes in{" "}
          <b>{files(list)}</b>? They cannot be brought back.
        </>
      ),
      label: "Discard",
      danger: true,
      run: () =>
        void view.act(() =>
          client.discard({ root, paths: list.map((c) => c.path) })
        ),
    });
  };
  const rowAction = (a: "stage" | "unstage" | "discard", c: ScmChange) =>
    a === "stage"
      ? stage([c])
      : a === "unstage"
      ? unstage([c])
      : discard([c], c.group);

  const commit = async (mode: "staged" | "all", stageAll = false) => {
    const ok = await view.act(() =>
      client.commit({
        root,
        message,
        mode,
        ...(amend ? { amend: true } : {}),
        ...(stageAll ? { stageAll: true } : {}),
      })
    );
    if (ok) {
      setMessage("");
      setAmend(false);
      setCommitNotice(null);
    }
  };

  const applyCommitReplacement = (
    start: number,
    end: number,
    replacement: string,
  ) => {
    const el = commitBoxRef.current;
    const replaced = replaceTextRange(
      messageRef.current,
      start,
      end,
      replacement,
    );
    if (
      el &&
      tryNativeTextareaInsert(el, start, end, replacement, replaced.text)
    ) {
      setMessage(replaced.text);
      queueMicrotask(() => {
        el.setSelectionRange(replaced.start, replaced.end);
      });
      return;
    }
    setMessage(replaced.text);
    if (el) {
      queueMicrotask(() => {
        el.focus();
        el.setSelectionRange(replaced.start, replaced.end);
      });
    }
  };

  const runCommitWritingTool = async (
    kind: WritingToolKind,
    range?: { start: number; end: number },
  ) => {
    if (!hooks.writingTool || writingBusy !== null) return;
    const current = messageRef.current;
    const el = commitBoxRef.current;
    let start = 0;
    let end = current.length;
    if (range && range.end > range.start) {
      start = range.start;
      end = range.end;
    } else if (el && el.selectionEnd > el.selectionStart) {
      start = el.selectionStart;
      end = el.selectionEnd;
    }
    const targetText = current.slice(start, end);
    if (!targetText.trim()) return;
    const toolLabel = WRITING_TOOLS.find((w) => w.kind === kind)?.label ?? kind;
    setWritingBusy(kind);
    setCommitNotice(`${toolLabel}…`);
    try {
      const raw = await hooks.writingTool(kind, targetText);
      if (messageRef.current !== current) {
        setCommitNotice("Skipped writing tool result (message changed)");
        return;
      }
      const cleaned = cleanWritingToolResult(raw, targetText);
      if (!cleaned) {
        setCommitNotice(`${toolLabel} returned no changes`);
        return;
      }
      applyCommitReplacement(start, end, cleaned);
      setCommitNotice(`${toolLabel} applied`);
    } catch (err) {
      setCommitNotice(
        `${toolLabel} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    } finally {
      setWritingBusy(null);
    }
  };

  const runCommitTransform = (
    id: TextTransformId,
    start: number,
    end: number,
    selectedText: string,
  ) => {
    const res = applyTextTransform(id, selectedText);
    const label = TEXT_TRANSFORMS.find((t) => t.id === id)?.label ?? id;
    if (!res.ok) {
      setCommitNotice(`${label} failed: ${res.error}`);
      const el = commitBoxRef.current;
      if (el) {
        queueMicrotask(() => {
          el.focus();
          el.setSelectionRange(start, end);
        });
      }
      return;
    }
    applyCommitReplacement(start, end, res.output);
    setCommitNotice(`${label} applied`);
  };
  const tryCommit = (mode: "staged" | "all") => {
    setMenu(null);
    if (!message.trim()) {
      view.setError("Type a commit message first.");
      return;
    }
    if (amend) return void commit(mode);
    const plan = commitPlan(changes, mode);
    if (plan === "conflicts") {
      view.setError(
        "Resolve the merge conflicts first: stage each resolved file.",
      );
    } else if (plan === "nothing") {
      view.setError("There are no changes to commit.");
    } else if (plan === "stage-all") {
      ask({
        text: (
          <>
            There are no staged changes to commit. Stage all your changes and
            commit them?
          </>
        ),
        label: "Stage All and Commit",
        run: () => void commit(mode, true),
      });
    } else void commit(mode);
  };
  const toggleAmend = async () => {
    setMenu(null);
    const next = !amend;
    setAmend(next);
    if (next && !message.trim()) {
      setMessage(await client.lastMessage(root).catch(() => ""));
    }
  };

  const onHunk = (action: HunkAction, index: number) => {
    const file = diff.file;
    if (!file) return;
    const patch = hunkPatch(file, index, action !== "stage");
    if (!patch) return;
    const run = () =>
      void view.act(() => client.applyPatch({ root, patch, action }));
    if (action !== "discard") return run();
    ask({
      text: (
        <>
          Discard this hunk of <b>{target?.path}</b>?
        </>
      ),
      label: "Discard Hunk",
      danger: true,
      run,
    });
  };

  const onLines = (
    action: HunkAction,
    index: number,
    selected: ReadonlySet<number>,
  ) => {
    const file = diff.file;
    if (!file) return;
    const patch = linePatch(file, index, selected, action !== "stage");
    if (!patch) return;
    const run = () =>
      void view.act(() => client.applyPatch({ root, patch, action }));
    if (action !== "discard") return run();
    ask({
      text: (
        <>
          Discard {selected.size} selected{" "}
          {selected.size === 1 ? "line" : "lines"} in <b>{target?.path}</b>?
        </>
      ),
      label: "Discard Lines",
      danger: true,
      run,
    });
  };

  const branch = status?.branch;
  const dirty = changes.some((c) => c.group !== "untracked");
  const checkout = (name: string, create = false) => {
    setMenu(null);
    setFilter("");
    const go = () =>
      void view.act(() =>
        client.checkout({ root, name, ...(create ? { create: true } : {}) })
      );
    if (!create && dirty) {
      ask({
        text: (
          <>
            You have uncommitted changes. Git carries them to <b>{name}</b>{" "}
            when they do not conflict with it, and refuses to switch when they
            do. Switch anyway?
          </>
        ),
        label: "Switch",
        run: go,
      });
    } else go();
  };

  const groups = GROUPS.map((g) => ({
    ...g,
    list: changes.filter((c) => c.group === g.id),
  }))
    .filter((g) => g.list.length > 0);
  const opLabel = view.op
    ? `${view.op.op[0].toUpperCase()}${view.op.op.slice(1)}ing…`
    : "";

  return (
    <div class={`scm-panel${target ? " has-diff" : ""}`}>
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="scm-head">
          <span class="scm-repo" title={root} data-testid="scm-repo">
            {repoName(root)}
          </span>
          <div class="menu-anchor">
            <button
              type="button"
              class="scm-branch"
              data-testid="scm-branch"
              aria-expanded={menu === "branch"}
              title="Switch or create a branch"
              onClick={() => setMenu(menu === "branch" ? null : "branch")}
            >
              <span aria-hidden="true">⎇</span> {branch?.head ??
                (branch?.oid ? `detached at ${branch.oid.slice(0, 7)}` : "…")}
            </button>
            {menu === "branch" && (
              <BranchMenu
                view={view}
                filter={filter}
                onFilter={setFilter}
                onPick={(name) => checkout(name)}
                onCreate={(name) => checkout(name, true)}
                onMerge={(branch) => {
                  setMenu(null);
                  void view.act(() => client.mergeBranch({ root, branch }));
                }}
                onRebase={(branch) => {
                  setMenu(null);
                  ask({
                    text: (
                      <>
                        Rebase current branch onto <b>{branch}</b>?
                      </>
                    ),
                    label: "Rebase",
                    run: () =>
                      void view.act(() =>
                        client.rebaseBranch({ root, branch })
                      ),
                  });
                }}
                onClose={() => setMenu(null)}
              />
            )}
          </div>
          {branch?.upstream && (
            <span
              class="scm-ab"
              data-testid="scm-ab"
              title={`Against ${branch.upstream}: ahead ${branch.ahead}, behind ${branch.behind}`}
            >
              ↑{branch.ahead} ↓{branch.behind}
            </span>
          )}
          <span class="scm-spacer" />
          {(["fetch", "pull", "push", "sync"] as const).map((op) => (
            <button
              type="button"
              key={op}
              class="scm-tool"
              data-testid={`scm-${op}`}
              disabled={busy}
              title={op === "sync"
                ? "Pull, then push"
                : `${op[0].toUpperCase()}${op.slice(1)}`}
              onClick={() => void view.remote(op)}
            >
              {op === "fetch"
                ? "Fetch"
                : op === "pull"
                ? "Pull"
                : op === "push"
                ? "Push"
                : "Sync"}
            </button>
          ))}
          <button
            type="button"
            class="scm-tool"
            data-testid="scm-refresh"
            title="Refresh"
            aria-label="Refresh"
            onClick={() => void view.refresh()}
          >
            ⟳
          </button>
        </div>
      </TileToolbarPortal>
      <div class="scm-subhead">
        <label
          class="scm-check"
          title="Show the repository of the terminal you focus"
        >
          <input
            type="checkbox"
            data-testid="scm-follow"
            checked={props.follow}
            onChange={(e) => hooks.setTile(props.id, {
              follow: (e.target as HTMLInputElement).checked,
            })}
          />
          Follow focused terminal
        </label>
        <span class="scm-spacer" />
        <button
          type="button"
          class="scm-link-btn"
          data-testid="scm-change-repo"
          onClick={props.onChoose}
        >
          Change Repository…
        </button>
      </div>
      {view.op && (
        <div class="scm-progress" data-testid="scm-progress" role="status">
          <span class="scm-spinner" aria-hidden="true" />
          <span class="scm-progress-line">{view.op.line || opLabel}</span>
          <button
            type="button"
            class="scm-link-btn"
            data-testid="scm-cancel"
            onClick={view.cancel}
          >
            Cancel
          </button>
        </div>
      )}
      {view.error && (
        <div class="scm-error" data-testid="scm-error" role="alert">
          <span>{view.error}</span>
          <button
            type="button"
            class="scm-icon-btn"
            aria-label="Dismiss"
            onClick={() =>
              view.setError(null)}
          >
            ×
          </button>
        </div>
      )}
      {confirm && (
        <div class="scm-confirm" role="alertdialog" data-testid="scm-confirm">
          <span>{confirm.text}</span>
          <button
            type="button"
            class={`btn-primary scm-btn${confirm.danger ? " is-danger" : ""}`}
            data-testid="scm-confirm-yes"
            onClick={() => {
              setConfirm(null);
              confirm.run();
            }}
          >
            {confirm.label}
          </button>
          <button
            type="button"
            class="btn-quiet scm-btn"
            data-testid="scm-confirm-no"
            onClick={() =>
              setConfirm(null)}
          >
            Cancel
          </button>
        </div>
      )}
      <div class="scm-main">
        <div class="scm-list" data-testid="scm-list">
          <div class="scm-commit-box">
            <textarea
              ref={commitBoxRef}
              class="scm-message"
              data-testid="scm-message"
              data-commit-box
              rows={3}
              placeholder={`Message (${
                hooks.platform === "mac" ? "⌘↩" : "Ctrl+Enter"
              } to commit${branch?.head ? ` on "${branch.head}"` : ""})`}
              value={message}
              onInput={(e) => {
                setMessage((e.target as HTMLTextAreaElement).value);
                if (commitNotice) setCommitNotice(null);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                const el = e.currentTarget as HTMLTextAreaElement;
                const start = Math.min(el.selectionStart, el.selectionEnd);
                const end = Math.max(el.selectionStart, el.selectionEnd);
                setCommitContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  start,
                  end,
                  selectedText: el.value.slice(start, end),
                });
              }}
              onKeyDown={(e) => {
                const mod = hooks.platform === "mac" ? e.metaKey : e.ctrlKey;
                if (e.key === "Enter" && mod && !e.shiftKey && !e.altKey) {
                  e.preventDefault();
                  tryCommit("staged");
                }
              }}
            />
            {(hooks.writingTool || commitNotice) && (
              <div class="scm-commit-tools">
                {hooks.writingTool && (
                  <button
                    type="button"
                    class="scm-link-btn scm-commit-proofread"
                    data-testid="scm-proofread"
                    disabled={busy || writingBusy !== null || !message.trim()}
                    title="Proofread selected text (or full commit message) with AI"
                    onClick={() => void runCommitWritingTool("proofread")}
                  >
                    {writingBusy === "proofread"
                      ? "Proofreading…"
                      : writingBusy !== null
                      ? "Rewriting…"
                      : "✦ Proofread"}
                  </button>
                )}
                {commitNotice && (
                  <span
                    class="scm-commit-notice"
                    data-testid="scm-commit-notice"
                    role="status"
                  >
                    {commitNotice}
                  </span>
                )}
              </div>
            )}
            <div class="scm-commit-row">
              <button
                type="button"
                class="btn-primary scm-commit-btn"
                data-testid="scm-commit"
                disabled={busy}
                onClick={() => tryCommit("staged")}
              >
                {amend ? "Amend" : "Commit"}
              </button>
              <div class="menu-anchor">
                <button
                  type="button"
                  class="btn-primary scm-commit-more"
                  data-testid="scm-commit-menu"
                  aria-label="More commit actions"
                  aria-expanded={menu === "commit"}
                  disabled={busy}
                  onClick={() => setMenu(menu === "commit" ? null : "commit")}
                >
                  ▾
                </button>
                {menu === "commit" && (
                  <div
                    class="menu scm-menu"
                    role="menu"
                    data-testid="scm-commit-items"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      data-testid="scm-commit-staged"
                      onClick={() => tryCommit("staged")}
                    >
                      <span class="menu-label">Commit Staged</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      data-testid="scm-commit-all"
                      onClick={() => tryCommit("all")}
                    >
                      <span class="menu-label">Commit All</span>
                    </button>
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={amend}
                      class="menu-item"
                      data-testid="scm-amend"
                      onClick={() => void toggleAmend()}
                    >
                      <span class="menu-check" aria-hidden="true">
                        {amend ? "✓" : ""}
                      </span>
                      <span class="menu-label">Amend Last Commit</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          {view.loaded && changes.length === 0 && (
            <div class="scm-dim scm-pad" data-testid="scm-clean">
              No changes: the working tree is clean.
            </div>
          )}
          {!view.loaded && <div class="scm-dim scm-pad">Loading…</div>}
          {groups.map((g) => (
            <div
              class="scm-group"
              data-testid="scm-group"
              data-group={g.id}
              key={g.id}
            >
              <div class="scm-group-head">
                <button
                  type="button"
                  class="scm-section-toggle"
                  aria-expanded={!closed[g.id]}
                  onClick={() =>
                    setClosed({ ...closed, [g.id]: !closed[g.id] })}
                >
                  <span class="scm-caret" aria-hidden="true">
                    {closed[g.id] ? "▸" : "▾"}
                  </span>
                  {g.label}
                  <span class="scm-count">{g.list.length}</span>
                </button>
                <span class="scm-spacer" />
                <span class="scm-row-actions">
                  {g.id !== "staged" && g.id !== "merge" && (
                    <button
                      type="button"
                      class="scm-link-btn is-danger"
                      data-testid="scm-group-discard"
                      disabled={busy}
                      onClick={() => discard(g.list, g.id)}
                    >
                      Discard All…
                    </button>
                  )}
                  {g.id === "staged"
                    ? (
                      <button
                        type="button"
                        class="scm-link-btn"
                        data-testid="scm-group-unstage"
                        disabled={busy}
                        onClick={() => unstage(g.list)}
                      >
                        Unstage All
                      </button>
                    )
                    : (
                      <button
                        type="button"
                        class="scm-link-btn"
                        data-testid="scm-group-stage"
                        disabled={busy}
                        onClick={() => stage(g.list)}
                      >
                        Stage All
                      </button>
                    )}
                </span>
              </div>
              {!closed[g.id] && g.list.map((c) => (
                <div
                  class={`scm-row scm-file${
                    target && target.kind === c.group && target.path === c.path
                      ? " is-selected"
                      : ""
                  }`}
                  data-testid="scm-file"
                  data-path={c.path}
                  data-group={c.group}
                  key={changeKey(c)}
                  role="button"
                  tabIndex={0}
                  title={c.conflict
                    ? `Conflict (${c.conflict})`
                    : LETTER_NAMES[c.letter]}
                  onClick={() =>
                    setTarget(
                      c.group === "merge"
                        ? { path: c.path, kind: "changes" }
                        : { path: c.path, kind: c.group as DiffTarget["kind"] },
                    )}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget) {
                      setTarget({
                        path: c.path,
                        kind: c.group === "merge"
                          ? "changes"
                          : c.group as DiffTarget["kind"],
                      });
                    }
                  }}
                >
                  <PathLabel change={c} />
                  {agent.has(c.path) && (
                    <span
                      class="scm-badge is-agent"
                      data-testid="scm-agent-badge"
                      title="An agent tile changed this file (not reviewed yet)"
                    >
                      agent
                    </span>
                  )}
                  <span
                    class="scm-row-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {c.group === "merge" && (
                      <>
                        {(["ours", "theirs", "both"] as const).map((side) => (
                          <button
                            type="button"
                            key={side}
                            class="scm-link-btn"
                            data-testid={`scm-resolve-${side}`}
                            title={`Accept ${side} and stage`}
                            disabled={busy}
                            onClick={() =>
                              void view.act(() =>
                                client.resolveConflict({
                                  root,
                                  path: c.path,
                                  side,
                                })
                              )}
                          >
                            {side === "ours"
                              ? "Ours"
                              : side === "theirs"
                              ? "Theirs"
                              : "Both"}
                          </button>
                        ))}
                      </>
                    )}
                    {hooks.openInBuiltinEditor && c.letter !== "D" && (
                      <button
                        type="button"
                        class="scm-icon-btn"
                        data-testid="scm-file-edit-builtin"
                        title="Open in Qutty Built-in Editor"
                        aria-label="Open in Qutty Built-in Editor"
                        onClick={() => hooks.openInBuiltinEditor!(abs(c.path))}
                      >
                        ✎
                      </button>
                    )}
                    {hooks.openFile && c.letter !== "D" && (
                      <button
                        type="button"
                        class="scm-icon-btn"
                        title="Open File"
                        aria-label="Open File"
                        onClick={() => hooks.openFile!(abs(c.path))}
                      >
                        ↗
                      </button>
                    )}
                    {c.letter !== "D" && (
                      <button
                        type="button"
                        class="scm-icon-btn"
                        title="Reveal in the file manager"
                        aria-label="Reveal"
                        onClick={() => hooks.reveal(abs(c.path))}
                      >
                        ⌕
                      </button>
                    )}
                    {ROW_ACTIONS[c.group].map((a) => (
                      <button
                        type="button"
                        key={a}
                        class={`scm-icon-btn${
                          a === "discard" ? " is-danger" : ""
                        }`}
                        data-testid={`scm-file-${a}`}
                        title={ACTION_TEXT[a]}
                        aria-label={`${ACTION_TEXT[a]} ${c.path}`}
                        disabled={busy}
                        onClick={() => rowAction(a, c)}
                      >
                        {a === "stage" ? "+" : a === "unstage" ? "−" : "↺"}
                      </button>
                    ))}
                  </span>
                  <span
                    class={`scm-letter is-${c.letter}`}
                    data-testid="scm-letter"
                  >
                    {c.letter}
                  </span>
                </div>
              ))}
            </div>
          ))}
          <Section
            id="history"
            title="History"
            count={view.data.log.length}
            open={open.history}
            onToggle={() => setOpen({ ...open, history: !open.history })}
          >
            <HistoryList
              commits={view.data.log}
              now={now}
              openOid={openOid}
              files={commitFiles}
              busy={busy}
              onOpen={setOpenOid}
              onFile={(oid, path) => setTarget({ path, kind: "commit", oid })}
              onCherryPick={(oid) =>
                void view.act(() => client.cherryPick({ root, oid }))}
              onRevert={(oid) =>
                void view.act(() => client.revertCommit({ root, oid }))}
              onReset={(oid, mode) =>
                ask({
                  text: (
                    <>
                      Reset current branch ({mode}) to <b>{oid.slice(0, 8)}</b>?
                    </>
                  ),
                  label: `Reset ${mode}`,
                  danger: mode === "mixed",
                  run: () =>
                    void view.act(() => client.reset({ root, oid, mode })),
                })}
              selectedPath={target?.kind === "commit" ? target.path : null}
            />
          </Section>
          <Section
            id="tags"
            title="Tags"
            count={view.data.tags.length}
            open={open.tags}
            onToggle={() => setOpen({ ...open, tags: !open.tags })}
          >
            <TagForm
              busy={busy}
              onCreate={(name) =>
                void view.act(() => client.createTag({ root, name }))}
            />
            <TagList
              tags={view.data.tags}
              busy={busy}
              onDelete={(name) =>
                ask({
                  text: (
                    <>
                      Delete local tag <b>{name}</b>?
                    </>
                  ),
                  label: "Delete Tag",
                  danger: true,
                  run: () =>
                    void view.act(() => client.deleteTag({ root, name })),
                })}
            />
          </Section>
          <Section
            id="stashes"
            title="Stashes"
            count={view.data.stashes.length}
            open={open.stashes}
            onToggle={() => setOpen({ ...open, stashes: !open.stashes })}
          >
            <StashForm
              busy={busy}
              onStash={(m, untracked) =>
                void view.act(() =>
                  client.stashPush({
                    root,
                    message: m,
                    ...(untracked ? { untracked } : {}),
                  })
                )}
            />
            <StashList
              stashes={view.data.stashes}
              now={now}
              busy={busy}
              onAction={(s: ScmStash, action) => {
                const run = () =>
                  void view.act(() =>
                    client.stashAction({ root, ref: s.ref, oid: s.oid, action })
                  );
                if (action !== "drop") return run();
                ask({
                  text: (
                    <>
                      Drop the stash{" "}
                      <b>{s.subject}</b>? It cannot be brought back.
                    </>
                  ),
                  label: "Drop",
                  danger: true,
                  run,
                });
              }}
            />
          </Section>
          <Section
            id="worktrees"
            title="Worktrees"
            count={view.data.worktrees.length}
            open={open.worktrees}
            onToggle={() => setOpen({ ...open, worktrees: !open.worktrees })}
          >
            <WorktreeList
              worktrees={view.data.worktrees}
              root={root}
              busy={busy}
              onTerminal={hooks.openTerminal}
              onScm={hooks.openScm}
              onWorkspace={(w) =>
                w.branch &&
                hooks.openWorktree({
                  path: w.path,
                  branch: w.branch,
                  repo: mainRepo,
                })}
              onRemove={(w) => removeWorktree(w.path)}
            />
            <WorktreeForm
              repo={mainRepo}
              folderSetting={hooks.worktreeFolder}
              branches={view.data.branches}
              busy={busy}
              onAdd={async (path, b, create) => {
                const ok = await view.act(() =>
                  client.worktreeAdd({
                    root,
                    path,
                    branch: b,
                    ...(create ? { create } : {}),
                  })
                );
                if (ok) hooks.openWorktree({ path, branch: b, repo: mainRepo });
              }}
            />
          </Section>
          <Section
            id="prs"
            title="Pull Requests"
            count={prs.length}
            open={open.prs}
            onToggle={() => setOpen({ ...open, prs: !open.prs })}
          >
            <div class="scm-prs" data-testid="scm-prs">
              <div class="scm-prs-bar">
                <span class="scm-dim">Forge (GitHub CLI)</span>
                <span class="scm-spacer" />
                <button
                  type="button"
                  class="scm-link-btn"
                  data-testid="scm-prs-refresh"
                  disabled={prsLoading}
                  onClick={() => void loadPrs()}
                >
                  {prsLoading ? "Loading…" : "Refresh"}
                </button>
              </div>
              {prsError && (
                <div class="scm-dim scm-pad" data-testid="scm-prs-error">
                  {prsError}
                </div>
              )}
              {!prsError && prs.length === 0 && !prsLoading && (
                <div class="scm-dim scm-pad">No open pull requests.</div>
              )}
              {prs.map((pr) => (
                <div
                  class="scm-pr-row"
                  data-testid="scm-pr-row"
                  key={pr.number}
                >
                  <div class="scm-pr-top">
                    <span class="scm-pr-num">#{pr.number}</span>
                    <span class="scm-pr-title" title={pr.title}>
                      {pr.title}
                    </span>
                    {pr.isDraft && <span class="scm-pr-badge">Draft</span>}
                    {pr.checks && pr.checks !== "none" && (
                      <span class={`scm-pr-check is-${pr.checks}`}>
                        {pr.checks === "pass"
                          ? "✓"
                          : pr.checks === "fail"
                          ? "✗"
                          : "●"}
                      </span>
                    )}
                  </div>
                  <div class="scm-pr-meta">
                    <span>
                      {pr.headRefName} → {pr.baseRefName}
                    </span>
                    {pr.author && <span>· @{pr.author}</span>}
                    <button
                      type="button"
                      class="scm-link-btn"
                      data-testid={`scm-pr-audit-${pr.number}`}
                      disabled={reviewLoading}
                      onClick={() => void openPrReview(pr)}
                      title="Fetch PR diff and launch Automated Agent PR Review"
                    >
                      {reviewLoading && reviewingPr?.pr.number === pr.number
                        ? "Loading…"
                        : "Audit PR"}
                    </button>
                    {pr.url && (
                      <a
                        class="scm-link-btn"
                        href={pr.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open
                      </a>
                    )}
                  </div>
                </div>
              ))}
              {reviewingPr && (
                <div
                  class="scm-pr-review-box"
                  data-testid="scm-pr-review-box"
                >
                  <div class="scm-pr-review-head">
                    <strong>
                      Reviewing #{reviewingPr.pr.number}: {reviewingPr.pr.title}
                    </strong>
                    <button
                      type="button"
                      class="scm-link-btn"
                      onClick={() => setReviewingPr(null)}
                    >
                      ×
                    </button>
                  </div>
                  <div class="scm-pr-review-stats">
                    {reviewingPr.files.length} file
                    {reviewingPr.files.length === 1 ? "" : "s"} · +
                    {reviewingPr.files.reduce((s, f) => s + f.additions, 0)} / -
                    {reviewingPr.files.reduce((s, f) => s + f.deletions, 0)}
                  </div>
                  <div class="scm-pr-focus-row">
                    {(["bugs", "security", "tests", "performance"] as const)
                      .map((f) => (
                        <label key={f} class="scm-check">
                          <input
                            type="checkbox"
                            checked={reviewFocus[f]}
                            onChange={(e) =>
                              setReviewFocus((prev) => ({
                                ...prev,
                                [f]: (e.currentTarget as HTMLInputElement)
                                  .checked,
                              }))}
                          />
                          {f}
                        </label>
                      ))}
                  </div>
                  <div class="scm-pr-actions">
                    {hooks.launchPrReview && (
                      <button
                        type="button"
                        class="btn-primary scm-btn"
                        data-testid="scm-pr-launch-agent"
                        onClick={() => {
                          const focus = (
                            Object.entries(reviewFocus) as [
                              ReviewFocus,
                              boolean,
                            ][]
                          )
                            .filter(([, on]) => on)
                            .map(([k]) => k);
                          const prompt = buildPrAuditPrompt(
                            reviewingPr.pr,
                            reviewingPr.diff,
                            { focus },
                          );
                          hooks.launchPrReview!(
                            root,
                            reviewingPr.pr.number,
                            prompt,
                          );
                          setPrNotice(
                            `Launched agent audit for PR #${reviewingPr.pr.number}`,
                          );
                        }}
                      >
                        Audit in Coding Tile
                      </button>
                    )}
                    <button
                      type="button"
                      class="btn-quiet scm-btn"
                      onClick={() => {
                        const focus = (
                          Object.entries(reviewFocus) as [
                            ReviewFocus,
                            boolean,
                          ][]
                        )
                          .filter(([, on]) => on)
                          .map(([k]) => k);
                        const prompt = buildPrAuditPrompt(
                          reviewingPr.pr,
                          reviewingPr.diff,
                          { focus },
                        );
                        void navigator.clipboard?.writeText(prompt);
                        setPrNotice("Copied PR audit prompt to clipboard");
                      }}
                    >
                      Copy Audit Prompt
                    </button>
                  </div>
                  <textarea
                    class="scm-pr-input"
                    rows={4}
                    placeholder="Paste agent review findings (e.g. - [WARNING] file.ts:12 — description) or write review comments…"
                    value={reviewDraft}
                    onInput={(e) => {
                      const val = (e.currentTarget as HTMLTextAreaElement)
                        .value;
                      setReviewDraft(val);
                      const nextSel: Record<string, boolean> = {};
                      for (const item of parseReviewFindings(val)) {
                        nextSel[item.id] = reviewSelected[item.id] ?? true;
                      }
                      setReviewSelected(nextSel);
                    }}
                    data-testid="scm-pr-review-draft"
                  />
                  {parsedReviewFindings.length > 0 && (
                    <ul class="scm-pr-findings">
                      {parsedReviewFindings.map((f) => (
                        <li key={f.id} class="scm-pr-finding">
                          <label class="scm-check">
                            <input
                              type="checkbox"
                              checked={reviewSelected[f.id] ?? true}
                              onChange={(e) =>
                                setReviewSelected((prev) => ({
                                  ...prev,
                                  [f.id]: (e.currentTarget as HTMLInputElement)
                                    .checked,
                                }))}
                            />
                            <span class={`scm-finding-sev is-${f.severity}`}>
                              {f.severity}
                            </span>
                            {f.file && (
                              <code class="scm-finding-loc">
                                {f.file}
                                {f.line ? `:${f.line}` : ""}
                              </code>
                            )}
                            <span>{f.body}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div class="scm-pr-actions">
                    <select
                      class="scm-pr-select"
                      value={reviewEvent}
                      onChange={(e) =>
                        setReviewEvent(
                          (e.currentTarget as HTMLSelectElement)
                            .value as PrReviewEvent,
                        )}
                      aria-label="Review verdict"
                    >
                      <option value="comment">Comment</option>
                      <option value="approve">Approve</option>
                      <option value="request-changes">Request Changes</option>
                    </select>
                    <span class="scm-spacer" />
                    <button
                      type="button"
                      class="btn-primary scm-btn"
                      data-testid="scm-pr-publish-review"
                      disabled={reviewPublishing ||
                        (reviewEvent !== "approve" && !reviewDraft.trim())}
                      onClick={async () => {
                        setReviewPublishing(true);
                        setPrsError(null);
                        setPrNotice(null);
                        try {
                          const chosen = parsedReviewFindings.filter((f) =>
                            reviewSelected[f.id] ?? true
                          );
                          const body = chosen.length > 0
                            ? formatPrReviewBody(chosen)
                            : reviewDraft.trim();
                          const res = await client.forgePrReview({
                            root,
                            number: reviewingPr.pr.number,
                            event: reviewEvent,
                            body,
                          });
                          if (!res.ok) {
                            setPrsError(
                              res.error ?? "Failed to publish PR review",
                            );
                          } else {
                            setPrNotice(
                              `Published ${reviewEvent} review on PR #${reviewingPr.pr.number}`,
                            );
                            setReviewingPr(null);
                          }
                        } finally {
                          setReviewPublishing(false);
                        }
                      }}
                    >
                      {reviewPublishing ? "Publishing…" : "Publish Review"}
                    </button>
                  </div>
                </div>
              )}
              <form
                class="scm-pr-form"
                data-testid="scm-pr-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!prTitle.trim()) return;
                  setPrNotice(null);
                  const res = await client.forgeCreatePr({
                    root,
                    title: prTitle.trim(),
                    body: prBody,
                    ...(prBase.trim() ? { base: prBase.trim() } : {}),
                    ...(prDraft ? { draft: true } : {}),
                  });
                  if (!res.ok) {
                    setPrsError(res.error ?? "Failed to create pull request.");
                  } else {
                    setPrTitle("");
                    setPrBody("");
                    setPrNotice(res.url ? `Created: ${res.url}` : "PR created");
                    void loadPrs();
                  }
                }}
              >
                <input
                  type="text"
                  class="scm-pr-input"
                  data-testid="scm-pr-title"
                  placeholder="New PR title…"
                  value={prTitle}
                  onInput={(e) =>
                    setPrTitle((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  class="scm-pr-input"
                  placeholder="Base branch (optional, e.g. main)"
                  value={prBase}
                  onInput={(e) =>
                    setPrBase((e.currentTarget as HTMLInputElement).value)}
                />
                <textarea
                  class="scm-pr-input"
                  rows={2}
                  placeholder="Description…"
                  value={prBody}
                  onInput={(e) =>
                    setPrBody((e.currentTarget as HTMLTextAreaElement).value)}
                />
                <div class="scm-pr-actions">
                  <label class="scm-check">
                    <input
                      type="checkbox"
                      checked={prDraft}
                      onChange={(e) => setPrDraft(
                        (e.currentTarget as HTMLInputElement).checked,
                      )}
                    />
                    Draft
                  </label>
                  <span class="scm-spacer" />
                  <button
                    type="submit"
                    class="btn-primary scm-btn"
                    data-testid="scm-pr-create"
                    disabled={!prTitle.trim() || busy}
                  >
                    Create PR
                  </button>
                </div>
                {prNotice && <div class="scm-pr-notice">{prNotice}</div>}
              </form>
            </div>
          </Section>
        </div>
        {target && (
          <DiffView
            target={target}
            file={diff.file}
            {...(diff.message ? { message: diff.message } : {})}
            sideBySide={split}
            onSideBySide={setSplit}
            busy={busy}
            onHunk={onHunk}
            onLines={onLines}
            {...(hooks.onQuoteToAgent
              ? { onQuoteToAgent: hooks.onQuoteToAgent }
              : {})}
            onClose={() => setTarget(null)}
            actions={target.kind !== "commit" && (
              <DiffFileActions
                target={target}
                hooks={hooks}
                root={root}
                busy={busy}
                changes={changes}
                stage={stage}
                unstage={unstage}
              />
            )}
          />
        )}
      </div>
      {commitContextMenu && (
        <PopupMenu
          at={{ x: commitContextMenu.x, y: commitContextMenu.y }}
          entries={buildTextContextMenuEntries({
            selectedText: commitContextMenu.selectedText,
            hasText: message.length > 0,
            ...(() => {
              const ptyBackend = typeof window !== "undefined"
                ? getPtyBackend()
                : null;
              const emojiPicker = buildTextareaEmojiPicker({
                getEl: () => commitBoxRef.current,
                start: commitContextMenu.start,
                end: commitContextMenu.end,
                platform: hooks.platform,
                showEmojiPicker: ptyBackend?.kind === "desktop"
                  ? () => ptyBackend.showEmojiPicker()
                  : null,
              });
              return emojiPicker ? { emojiPicker } : {};
            })(),
            allowWholeTextWriting: true,
            aiDisabledReason: hooks.writingTool
              ? null
              : "Editor AI is off — enable it in Settings → Editor",
            ...(writingBusy !== null
              ? { aiHint: "Running…" }
              : !hooks.writingTool
              ? { aiHint: "AI Off" }
              : {}),
            writingBusy: writingBusy !== null,
            ...buildTextareaClipboardCallbacks({
              getEl: () => commitBoxRef.current,
              start: commitContextMenu.start,
              end: commitContextMenu.end,
              selectedText: commitContextMenu.selectedText,
              onReplace: applyCommitReplacement,
              onPasteUnavailable: () =>
                setCommitNotice(
                  "Clipboard paste unavailable — use ⌘V / Ctrl+V",
                ),
            }),
            onWritingTool: (kind) =>
              void runCommitWritingTool(
                kind,
                commitContextMenu.selectedText.length > 0
                  ? {
                    start: commitContextMenu.start,
                    end: commitContextMenu.end,
                  }
                  : undefined,
              ),
            onTransform: (id) =>
              runCommitTransform(
                id,
                commitContextMenu.start,
                commitContextMenu.end,
                commitContextMenu.selectedText,
              ),
          })}
          label="Commit message context menu"
          testid="scm-commit-context-menu"
          onClose={() => setCommitContextMenu(null)}
        />
      )}
    </div>
  );
}

/** The diff bar's Stage File / Unstage File and Open File. */
function DiffFileActions(props: {
  target: DiffTarget;
  hooks: ScmTileHooks;
  root: string;
  busy: boolean;
  changes: ScmChange[];
  stage(list: ScmChange[]): void;
  unstage(list: ScmChange[]): void;
}) {
  const { target } = props;
  const change = props.changes.find((c) =>
    c.path === target.path && c.group === target.kind
  );
  return (
    <>
      {props.hooks.openInBuiltinEditor && (
        <button
          type="button"
          class="scm-link-btn"
          onClick={() =>
            props.hooks.openInBuiltinEditor!(`${props.root}/${target.path}`)}
        >
          Edit in Qutty
        </button>
      )}
      {props.hooks.openFile && (
        <button
          type="button"
          class="scm-link-btn"
          onClick={() => props.hooks.openFile!(`${props.root}/${target.path}`)}
        >
          Open File
        </button>
      )}
      {change && (
        <button
          type="button"
          class="scm-link-btn"
          data-testid={target.kind === "staged"
            ? "scm-diff-unstage"
            : "scm-diff-stage"}
          disabled={props.busy}
          onClick={() =>
            (target.kind === "staged" ? props.unstage : props.stage)([change])}
        >
          {target.kind === "staged" ? "Unstage File" : "Stage File"}
        </button>
      )}
    </>
  );
}

/** The branch picker's menu: filter, local then remote branches, merge/rebase, and "Create branch". */
function BranchMenu(props: {
  view: ScmView;
  filter: string;
  onFilter(v: string): void;
  onPick(name: string): void;
  onCreate(name: string): void;
  onMerge?(name: string): void;
  onRebase?(name: string): void;
  onClose(): void;
}) {
  const f = props.filter.trim();
  const refs = props.view.data.branches.filter((b) =>
    b.name.toLowerCase().includes(f.toLowerCase())
  );
  const exists = props.view.data.branches.some((b) => b.name === f);
  return (
    <div
      class="menu scm-menu scm-branch-menu"
      role="menu"
      data-testid="scm-branch-menu"
    >
      <input
        class="scm-input"
        data-testid="scm-branch-filter"
        placeholder="Branch name: filter, or a new branch"
        value={props.filter}
        autoFocus
        onInput={(e) => props.onFilter((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            props.onClose();
          } else if (e.key === "Enter" && f) {
            e.preventDefault();
            if (exists) props.onPick(f);
            else props.onCreate(f);
          }
        }}
      />
      {f && !exists && (
        <button
          type="button"
          role="menuitem"
          class="menu-item"
          data-testid="scm-branch-create"
          onClick={() => props.onCreate(f)}
        >
          <span class="menu-label">Create branch “{f}” from HEAD</span>
        </button>
      )}
      <div class="scm-branch-list">
        {refs.map((b) => (
          <div
            class="scm-branch-row"
            key={`${b.remote ? "r" : "l"}:${b.name}`}
          >
            <button
              type="button"
              role="menuitem"
              class={`menu-item${b.current ? " is-active" : ""}`}
              data-testid="scm-branch-item"
              data-name={b.name}
              disabled={b.current}
              onClick={() => props.onPick(b.name)}
            >
              <span class="menu-check" aria-hidden="true">
                {b.current ? "✓" : ""}
              </span>
              <span class="menu-label">{b.name}</span>
              <span class="scm-dim">{b.remote ? "remote" : b.oid}</span>
            </button>
            {!b.current && (props.onMerge || props.onRebase) && (
              <span class="scm-branch-ops">
                {props.onMerge && (
                  <button
                    type="button"
                    class="scm-link-btn"
                    data-testid="scm-branch-merge"
                    title={`Merge ${b.name} into current branch`}
                    onClick={() => props.onMerge?.(b.name)}
                  >
                    Merge
                  </button>
                )}
                {props.onRebase && (
                  <button
                    type="button"
                    class="scm-link-btn"
                    data-testid="scm-branch-rebase"
                    title={`Rebase current branch onto ${b.name}`}
                    onClick={() => props.onRebase?.(b.name)}
                  >
                    Rebase
                  </button>
                )}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
