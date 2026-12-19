/**
 * Recently-closed tile/tab history stack for Ghostty-style Undo Close Tab/Tile (`⌘Shift+T` /
 * Command Palette "Reopen Closed Tile"). Captures the closed tile's spec (shell cwd, SSH host,
 * web URL, editor path, SCM root, API client, DB explorer, etc.) so it can be reopened with one
 * keypress.
 *
 * Client-safe and pure.
 *
 * @module
 */

import type { TerminalEntry } from "./store.ts";

export interface ClosedTileRecord {
  readonly closedAt: number;
  readonly title: string;
  readonly entry: TerminalEntry;
  readonly cwd?: string;
}

const MAX_UNDO_CLOSED = 15;

export class UndoCloseStack {
  #stack: ClosedTileRecord[] = [];

  push(record: ClosedTileRecord): void {
    this.#stack.push(record);
    if (this.#stack.length > MAX_UNDO_CLOSED) {
      this.#stack.splice(0, this.#stack.length - MAX_UNDO_CLOSED);
    }
  }

  pop(): ClosedTileRecord | undefined {
    return this.#stack.pop();
  }

  peek(): ClosedTileRecord | undefined {
    return this.#stack[this.#stack.length - 1];
  }

  get length(): number {
    return this.#stack.length;
  }

  clear(): void {
    this.#stack = [];
  }
}
