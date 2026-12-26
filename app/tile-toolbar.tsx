// Unified contextual workspace toolbar primitives and Terminal / SSH / Coding Agent toolbars.
// Every tile kind renders its primary controls into the shared `.workspace-toolbar` strip at the
// top of `.workspace-stage` while focused, keeping tile headers clean and controls at a fixed
// screen position.

import type { ReactNode } from "denext";
import { createPortal } from "denext/client";
import type { TerminalEntry } from "../lib/workspace/store.ts";
import { zoomLabel } from "../lib/web/zoom.ts";
import { isActualSize } from "../lib/workspace/tile-zoom.ts";

/**
 * Portal `children` into the workspace-level contextual toolbar (`host`) while this tile is
 * `active` (focused). When `host` is present and the tile is not focused, renders nothing so
 * unfocused tiles stay uncluttered and only the active tile drives the top bar.
 */
export function TileToolbarPortal(props: {
  host?: HTMLElement | null;
  active?: boolean;
  children: ReactNode;
}) {
  if (props.host) {
    return props.active
      ? createPortal(<>{props.children}</>, props.host)
      : null;
  }
  return <>{props.children}</>;
}

/** Callbacks provided by `app/workspace.tsx` for Terminal and SSH contextual toolbars. */
export interface TerminalToolbarHooks {
  cwdOf(id: string): { cwd: string; home?: string; label: string } | undefined;
  revealPath(path: string): void;
  findOpen(id: string): boolean;
  onToggleFind(id: string): void;
  onClear(id: string): void;
  onSplitRight(): void;
  onSplitDown(): void;
  broadcastOn: boolean;
  onToggleBroadcast(): void;
  onToggleLock(id: string): void;
  onOpenTriggers(): void;
  inspectorOpen: boolean;
  onToggleInspector(): void;
  zoomOf(entry: TerminalEntry): number;
  onZoomIn(): void;
  onZoomOut(): void;
  onZoomReset(id: string): void;
  onSshFiles(id: string): void;
  onSshForwards(id: string): void;
  onSshReconnect(id: string): void;
  onOpenCoding(cwd?: string): void;
  onOpenEditor(cwd?: string): void;
  onOpenScm(): void;
}

/** Contextual top workspace toolbar for Terminal and SSH tiles. */
export function TerminalWorkspaceToolbar(props: {
  entry: TerminalEntry;
  hooks: TerminalToolbarHooks;
}) {
  const { entry, hooks } = props;
  const id = entry.id;
  const isSsh = entry.ssh !== undefined;
  const dir = !isSsh && !entry.sandbox ? hooks.cwdOf(id) : undefined;
  const zoom = hooks.zoomOf(entry);
  const zoomed = !isActualSize(zoom);
  const findOpen = hooks.findOpen(id);

  return (
    <div
      class="ws-tile-bar"
      role="toolbar"
      aria-label={isSsh ? "SSH terminal toolbar" : "Terminal toolbar"}
      data-testid="terminal-toolbar"
    >
      {isSsh
        ? (
          <span
            class="ws-tile-bar-pill is-accent"
            data-testid="terminal-toolbar-host"
            title={entry.title}
          >
            SSH · {entry.title}
          </span>
        )
        : dir
        ? (
          <button
            type="button"
            class="ws-tile-bar-pill"
            data-testid="terminal-toolbar-cwd"
            title={`Reveal ${dir.cwd}`}
            onClick={() => hooks.revealPath(dir.cwd)}
          >
            {dir.label}
          </button>
        )
        : (
          <span class="ws-tile-bar-pill">
            {entry.sandbox ? "Sandbox" : "Shell"}
          </span>
        )}

      <span class="ws-tile-bar-sep" aria-hidden="true" />

      <button
        type="button"
        class={`ws-tile-bar-btn${findOpen ? " is-active" : ""}`}
        data-testid="terminal-toolbar-find"
        aria-pressed={findOpen}
        title="Find in terminal (⌘F)"
        onClick={() => hooks.onToggleFind(id)}
      >
        Find
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="terminal-toolbar-clear"
        title="Clear scrollback (⌘K)"
        onClick={() => hooks.onClear(id)}
      >
        Clear
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="terminal-toolbar-split-right"
        title="Split right (⌘D)"
        onClick={hooks.onSplitRight}
      >
        Split →
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="terminal-toolbar-split-down"
        title="Split down (⌘⇧D)"
        onClick={hooks.onSplitDown}
      >
        Split ↓
      </button>
      <button
        type="button"
        class={`ws-tile-bar-btn${hooks.broadcastOn ? " is-active" : ""}`}
        data-testid="terminal-toolbar-broadcast"
        aria-pressed={hooks.broadcastOn}
        title="Toggle broadcast input to multiple terminals"
        onClick={hooks.onToggleBroadcast}
      >
        Broadcast
      </button>
      <button
        type="button"
        class={`ws-tile-bar-btn${entry.locked ? " is-active" : ""}`}
        data-testid="terminal-toolbar-lock"
        aria-pressed={entry.locked === true}
        title={entry.locked
          ? "Unlock terminal pane (re-enable input)"
          : "Lock terminal pane (read-only mode)"}
        onClick={() => hooks.onToggleLock(id)}
      >
        {entry.locked ? "🔒 Locked" : "Lock"}
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="terminal-toolbar-triggers"
        title="Manage terminal output triggers"
        onClick={hooks.onOpenTriggers}
      >
        Triggers
      </button>
      <button
        type="button"
        class={`ws-tile-bar-btn${hooks.inspectorOpen ? " is-active" : ""}`}
        data-testid="terminal-toolbar-io"
        aria-pressed={hooks.inspectorOpen}
        title="Toggle terminal I/O inspector"
        onClick={hooks.onToggleInspector}
      >
        I/O
      </button>

      {isSsh && (
        <>
          <span class="ws-tile-bar-sep" aria-hidden="true" />
          <button
            type="button"
            class="ws-tile-bar-btn"
            data-testid="terminal-toolbar-sftp"
            title="Browse & transfer remote files (SFTP)"
            onClick={() => hooks.onSshFiles(id)}
          >
            SFTP Files
          </button>
          <button
            type="button"
            class="ws-tile-bar-btn"
            data-testid="terminal-toolbar-forwards"
            title="Manage SSH port forwards"
            onClick={() => hooks.onSshForwards(id)}
          >
            Forwards
          </button>
          <button
            type="button"
            class="ws-tile-bar-btn"
            data-testid="terminal-toolbar-reconnect"
            title="Reconnect SSH session"
            onClick={() => hooks.onSshReconnect(id)}
          >
            Reconnect
          </button>
        </>
      )}

      <span class="ws-tile-bar-spacer" />

      <div class="ws-tile-bar-group" aria-label="Zoom">
        <button
          type="button"
          class="ws-tile-bar-btn"
          data-testid="terminal-toolbar-zoom-out"
          title="Zoom out"
          onClick={hooks.onZoomOut}
        >
          −
        </button>
        {zoomed && (
          <button
            type="button"
            class="ws-tile-bar-btn is-active"
            data-testid="terminal-toolbar-zoom-reset"
            title="Reset zoom to 100%"
            onClick={() => hooks.onZoomReset(id)}
          >
            {zoomLabel(zoom)}
          </button>
        )}
        <button
          type="button"
          class="ws-tile-bar-btn"
          data-testid="terminal-toolbar-zoom-in"
          title="Zoom in"
          onClick={hooks.onZoomIn}
        >
          +
        </button>
      </div>

      {!isSsh && (
        <>
          <span class="ws-tile-bar-sep" aria-hidden="true" />
          <button
            type="button"
            class="ws-tile-bar-btn"
            data-testid="terminal-toolbar-open-coding"
            title="Open Coding Agent in this folder"
            onClick={() => hooks.onOpenCoding(dir?.cwd)}
          >
            + Coding
          </button>
          <button
            type="button"
            class="ws-tile-bar-btn"
            data-testid="terminal-toolbar-open-editor"
            title="Open Editor in this folder"
            onClick={() => hooks.onOpenEditor(dir?.cwd)}
          >
            + Editor
          </button>
          <button
            type="button"
            class="ws-tile-bar-btn"
            data-testid="terminal-toolbar-open-scm"
            title="Open Source Control for this folder"
            onClick={hooks.onOpenScm}
          >
            + Git
          </button>
        </>
      )}
    </div>
  );
}

/** Callbacks provided by `app/workspace.tsx` for Coding Agent contextual toolbars. */
export interface AgentToolbarHooks {
  revealPath(path: string): void;
  onModel(id: string): void;
  onOpenSessions(): void;
  onNewAgent(cwd?: string): void;
  onOpenTerminal(cwd?: string): void;
  onOpenEditor(cwd?: string): void;
  onOpenScm(): void;
  onOpenTests(cwd?: string): void;
}

/** Contextual top workspace toolbar for Coding Agent tiles. */
export function AgentWorkspaceToolbar(props: {
  entry: TerminalEntry;
  hooks: AgentToolbarHooks;
}) {
  const { entry, hooks } = props;
  const cwd = entry.chat?.cwd;
  const shortDir = cwd
    ? cwd.replace(/\/+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? cwd
    : undefined;

  return (
    <div
      class="ws-tile-bar"
      role="toolbar"
      aria-label="Coding agent toolbar"
      data-testid="agent-toolbar"
    >
      {cwd
        ? (
          <button
            type="button"
            class="ws-tile-bar-pill"
            data-testid="agent-toolbar-cwd"
            title={`Reveal ${cwd}`}
            onClick={() => hooks.revealPath(cwd)}
          >
            {shortDir}
          </button>
        )
        : <span class="ws-tile-bar-pill">Coding</span>}

      <span class="ws-tile-bar-sep" aria-hidden="true" />

      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="agent-toolbar-model"
        title="Switch model"
        onClick={() => hooks.onModel(entry.id)}
      >
        Model
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="agent-toolbar-sessions"
        title="Switch or resume session"
        onClick={hooks.onOpenSessions}
      >
        Sessions
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="agent-toolbar-new"
        title="Start another Coding Agent in this folder"
        onClick={() => hooks.onNewAgent(cwd)}
      >
        + New Agent
      </button>

      <span class="ws-tile-bar-spacer" />

      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="agent-toolbar-open-terminal"
        title="Open Terminal in project folder"
        onClick={() => hooks.onOpenTerminal(cwd)}
      >
        + Terminal
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="agent-toolbar-open-editor"
        title="Open Editor in project folder"
        onClick={() => hooks.onOpenEditor(cwd)}
      >
        + Editor
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="agent-toolbar-open-scm"
        title="Open Source Control for project folder"
        onClick={hooks.onOpenScm}
      >
        + Git
      </button>
      <button
        type="button"
        class="ws-tile-bar-btn"
        data-testid="agent-toolbar-open-tests"
        title="Open Test Runner for project folder"
        onClick={() => hooks.onOpenTests(cwd)}
      >
        + Tests
      </button>
    </div>
  );
}
