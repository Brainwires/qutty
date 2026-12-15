// Terminal overlays inside a plain/SSH terminal tile:
// 1. Scrollback Find bar (Cmd+F on macOS, Ctrl+Shift+F on Linux/Windows) with Case / Regex toggles,
//    match counter, and next/prev navigation selecting directly in xterm.
// 2. Visual Command Blocks HUD & drawer (projected from OSC 133 CommandSpans) showing exit status,
//    duration, Jump-to-block, Copy output, and "Ask Agent" (Send-to-Coding-Tile).

import { useEffect, useRef, useState } from "denext";
import type { TerminalManager } from "../lib/terminal-manager.ts";
import {
  buildCommandBlocks,
  type CommandBlockView,
  formatBlockDuration,
  formatBlockForAgent,
  type ScrollbackMatch,
  stepScrollbackMatch,
} from "../lib/terminal-find.ts";

export interface TerminalOverlayProps {
  tileId: string;
  title: string;
  manager: TerminalManager;
  findOpen: boolean;
  blocksOpen: boolean;
  onCloseFind(): void;
  onToggleBlocks(open: boolean): void;
  onSendToAgent?(prompt: string): void;
}

export function TerminalOverlay(props: TerminalOverlayProps) {
  const { tileId, title, manager, findOpen, blocksOpen } = props;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [matches, setMatches] = useState<ScrollbackMatch[]>([]);
  const [matchIdx, setMatchIdx] = useState(-1);
  const [findError, setFindError] = useState<string | undefined>(undefined);
  const [truncated, setTruncated] = useState(false);
  const [blocks, setBlocks] = useState<CommandBlockView[]>(() =>
    buildCommandBlocks(manager.commandSpans(tileId))
  );
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  // Stay synced with OSC 133 command spans on this terminal.
  useEffect(() => {
    const refresh = () =>
      setBlocks(buildCommandBlocks(manager.commandSpans(tileId)));
    refresh();
    return manager.onSpansChange(tileId, refresh);
  }, [manager, tileId]);

  // Focus input when Find bar opens; clear selection when it closes.
  useEffect(() => {
    if (findOpen) {
      queueMicrotask(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    } else {
      manager.selectScrollbackMatch(tileId, null);
    }
  }, [findOpen, manager, tileId]);

  // Re-run scrollback search when query/options change while Find is open.
  useEffect(() => {
    if (!findOpen) return;
    if (!query) {
      setMatches([]);
      setMatchIdx(-1);
      setFindError(undefined);
      setTruncated(false);
      manager.selectScrollbackMatch(tileId, null);
      return;
    }
    const res = manager.searchScrollback(tileId, query, {
      caseSensitive,
      regex,
    });
    setMatches(res.matches);
    setFindError(res.error);
    setTruncated(res.truncated);
    // Jump to the latest (most recent) match first, as users usually search recent output.
    const initial = res.matches.length > 0 ? res.matches.length - 1 : -1;
    setMatchIdx(initial);
    manager.selectScrollbackMatch(
      tileId,
      initial >= 0 ? res.matches[initial] : null,
    );
  }, [findOpen, query, caseSensitive, regex, manager, tileId]);

  const step = (dir: 1 | -1) => {
    const next = stepScrollbackMatch(matchIdx, matches.length, dir);
    setMatchIdx(next);
    manager.selectScrollbackMatch(tileId, next >= 0 ? matches[next] : null);
  };

  const closeFind = () => {
    props.onCloseFind();
    manager.focus(tileId);
  };

  const copyBlock = (block: CommandBlockView) => {
    const out = manager.readSpanOutput(tileId, block.span);
    void globalThis.navigator?.clipboard?.writeText(out).catch(() => {});
    setCopiedIdx(block.index);
    setTimeout(() => setCopiedIdx((c) => c === block.index ? null : c), 1200);
  };

  const sendBlock = (block: CommandBlockView) => {
    if (!props.onSendToAgent) return;
    const out = manager.readSpanOutput(tileId, block.span);
    const prompt = formatBlockForAgent({
      title,
      command: block.command,
      exitCode: block.exitCode,
      output: out,
    });
    props.onSendToAgent(prompt);
  };

  const latest = blocks[0];
  if (!findOpen && !blocksOpen && blocks.length === 0) return null;

  return (
    <div
      class="term-overlay-stack"
      data-keep-focus=""
      onPointerDown={(e) => e.stopPropagation()}
    >
      {findOpen && (
        <div
          class="term-find-bar"
          role="search"
          aria-label="Find in terminal scrollback"
          data-testid="term-find-bar"
        >
          <input
            ref={inputRef}
            type="text"
            class="term-find-input"
            data-testid="term-find-input"
            placeholder="Find in scrollback…"
            value={query}
            onInput={(e) =>
              setQuery((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closeFind();
              } else if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                step(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span class="term-find-count" data-testid="term-find-count">
            {findError
              ? "Bad regex"
              : matches.length > 0
              ? `${matchIdx + 1}/${matches.length}${truncated ? "+" : ""}`
              : query
              ? "0"
              : ""}
          </span>
          <button
            type="button"
            class={`term-find-btn${caseSensitive ? " is-on" : ""}`}
            data-testid="term-find-case"
            title="Match case"
            aria-pressed={caseSensitive}
            onClick={() => setCaseSensitive(!caseSensitive)}
          >
            Aa
          </button>
          <button
            type="button"
            class={`term-find-btn${regex ? " is-on" : ""}`}
            data-testid="term-find-regex"
            title="Use regular expression"
            aria-pressed={regex}
            onClick={() => setRegex(!regex)}
          >
            .*
          </button>
          <button
            type="button"
            class="term-find-btn"
            data-testid="term-find-prev"
            title="Previous match (Shift+Enter)"
            disabled={matches.length === 0}
            onClick={() => step(-1)}
          >
            ↑
          </button>
          <button
            type="button"
            class="term-find-btn"
            data-testid="term-find-next"
            title="Next match (Enter)"
            disabled={matches.length === 0}
            onClick={() => step(1)}
          >
            ↓
          </button>
          <button
            type="button"
            class="term-find-btn"
            data-testid="term-find-close"
            title="Close find (Esc)"
            onClick={closeFind}
          >
            ×
          </button>
        </div>
      )}
      {blocks.length > 0 && (
        <div class="term-blocks-hud" data-testid="term-blocks-hud">
          <button
            type="button"
            class={`term-blocks-pill is-${latest.status}`}
            data-testid="term-blocks-toggle"
            aria-expanded={blocksOpen}
            title="Toggle OSC 133 Command Blocks"
            onClick={() =>
              props.onToggleBlocks(!blocksOpen)}
          >
            <span class="term-block-dot">
              {latest.status === "ok"
                ? "✓"
                : latest.status === "fail"
                ? "✗"
                : latest.status === "running"
                ? "●"
                : "•"}
            </span>
            {latest.exitCode !== undefined && latest.exitCode !== null && (
              <span>{latest.exitCode}</span>
            )}
            {latest.durationMs !== undefined && (
              <span class="term-block-dim">
                {formatBlockDuration(latest.durationMs)}
              </span>
            )}
            <span class="term-block-dim">
              · {blocks.length} {blocks.length === 1 ? "block" : "blocks"}
            </span>
          </button>
        </div>
      )}
      {blocksOpen && (
        <div
          class="term-blocks-drawer"
          data-testid="term-blocks-drawer"
          role="region"
          aria-label="Command blocks"
        >
          <div class="term-blocks-drawer-head">
            <span>Command Blocks ({blocks.length})</span>
            <button
              type="button"
              class="term-find-btn"
              title="Close command blocks"
              onClick={() => props.onToggleBlocks(false)}
            >
              ×
            </button>
          </div>
          {blocks.length === 0
            ? (
              <div class="term-blocks-empty">
                No OSC 133 command blocks captured yet. Run a command in this
                terminal.
              </div>
            )
            : (
              <div class="term-blocks-list">
                {blocks.slice(0, 40).map((b) => (
                  <div
                    class={`term-block-row is-${b.status}`}
                    data-testid="term-block-row"
                    key={`${b.index}-${b.promptLine}`}
                  >
                    <div class="term-block-main">
                      <span class={`term-block-badge is-${b.status}`}>
                        {b.status === "ok"
                          ? "✓ 0"
                          : b.status === "fail"
                          ? `✗ ${b.exitCode}`
                          : b.status === "running"
                          ? "● run"
                          : "—"}
                      </span>
                      <code class="term-block-cmd" title={b.command}>
                        {b.command}
                      </code>
                      {b.durationMs !== undefined && (
                        <span class="term-block-meta">
                          {formatBlockDuration(b.durationMs)}
                        </span>
                      )}
                      {b.lineCount > 0 && (
                        <span class="term-block-meta">{b.lineCount}L</span>
                      )}
                    </div>
                    <div class="term-block-actions">
                      <button
                        type="button"
                        class="term-block-btn"
                        data-testid="term-block-jump"
                        title="Scroll terminal to this command"
                        onClick={() =>
                          manager.scrollToBufferLine(tileId, b.promptLine)}
                      >
                        Jump
                      </button>
                      <button
                        type="button"
                        class="term-block-btn"
                        data-testid="term-block-copy"
                        title="Copy this command's output"
                        onClick={() => copyBlock(b)}
                      >
                        {copiedIdx === b.index ? "Copied" : "Copy"}
                      </button>
                      {props.onSendToAgent && (
                        <button
                          type="button"
                          class="term-block-btn is-accent"
                          data-testid="term-block-send-agent"
                          title="Send this command and its output to a Coding tile"
                          onClick={() => sendBlock(b)}
                        >
                          Ask Agent
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
        </div>
      )}
    </div>
  );
}
