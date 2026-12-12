// Command Palette overlay: searchable launcher for every workspace, terminal, browser, settings,
// and theme action. Registers as an HTML overlay so native web views show their snapshot behind it.

import { useEffect, useMemo, useRef, useState } from "denext";
import {
  filterPaletteCommands,
  type PaletteCommand,
} from "../lib/workspace/palette.ts";
import { useHtmlOverlay } from "./use-html-overlay.ts";

export interface CommandPaletteProps {
  commands: readonly PaletteCommand[];
  onClose(): void;
}

export function CommandPalette(props: CommandPaletteProps) {
  useHtmlOverlay();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const items = useMemo(
    () => filterPaletteCommands(props.commands, query),
    [props.commands, query],
  );
  const activeIndex = items.length === 0
    ? 0
    : Math.min(index, items.length - 1);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const el = listRef.current?.children[activeIndex] as
      | HTMLElement
      | undefined;
    el?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, items.length]);

  const pick = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    props.onClose();
    cmd.run();
  };

  return (
    <div
      class="palette-backdrop"
      data-testid="command-palette"
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div class="palette-box">
        <div class="palette-head">
          <input
            ref={inputRef}
            type="text"
            class="palette-input"
            data-testid="palette-input"
            placeholder="Type a command, tile, setting, or theme…"
            aria-label="Search commands"
            value={query}
            onInput={(e) => {
              setQuery((e.currentTarget as HTMLInputElement).value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                props.onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (items.length > 0) {
                  setIndex((i) => (i + 1) % items.length);
                }
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (items.length > 0) {
                  setIndex((i) => (i - 1 + items.length) % items.length);
                }
              } else if (e.key === "Home") {
                e.preventDefault();
                setIndex(0);
              } else if (e.key === "End") {
                e.preventDefault();
                if (items.length > 0) setIndex(items.length - 1);
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(items[activeIndex]);
              }
            }}
          />
        </div>
        <ul
          ref={listRef}
          class="palette-list"
          role="listbox"
          data-testid="palette-list"
        >
          {items.length === 0 && (
            <li class="palette-empty" data-testid="palette-empty">
              No matching commands.
            </li>
          )}
          {items.map((cmd, i) => (
            <li
              key={cmd.id}
              role="option"
              aria-selected={i === activeIndex}
              class={`palette-item${i === activeIndex ? " is-active" : ""}`}
              data-testid="palette-item"
              data-id={cmd.id}
              onMouseEnter={() => setIndex(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(cmd);
              }}
            >
              <span class="palette-cat">{cmd.category}</span>
              <span class="palette-title">{cmd.title}</span>
              {cmd.hint && <span class="palette-hint">{cmd.hint}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
