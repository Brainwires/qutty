/**
 * Pure parser and state machine for tmux Control Mode (`tmux -CC`), plus safe argv/command
 * builders for interacting with remote or local tmux sessions natively inside Qutty.
 *
 * Protocol reference: tmux(1) CONTROL MODE (`%begin`, `%end`, `%error`, `%output`,
 * `%window-add`, `%window-close`, `%window-renamed`, `%layout-change`, `%session-changed`,
 * `%exit`).
 *
 * Client-safe and pure.
 *
 * @module
 */

/** One parsed tmux Control Mode notification or response event. */
export type TmuxControlEvent =
  | { kind: "begin"; timestamp: number; commandNumber: number; flags: number }
  | { kind: "end"; timestamp: number; commandNumber: number; flags: number }
  | { kind: "error"; timestamp: number; commandNumber: number; flags: number }
  | { kind: "output"; paneId: string; text: string }
  | { kind: "window-add"; windowId: string }
  | { kind: "window-close"; windowId: string }
  | { kind: "window-renamed"; windowId: string; name: string }
  | { kind: "layout-change"; windowId: string; layout: string }
  | { kind: "session-changed"; sessionId: string; name: string }
  | { kind: "exit"; reason?: string }
  | { kind: "data"; line: string };

/** Unescape tmux `%output` octal sequences (`\015\012` → `\r\n`, `\\` → `\`). */
export function unescapeTmuxOutput(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 3 < raw.length) {
      const oct = raw.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(parseInt(oct, 8) & 0xff);
        i += 3;
        continue;
      }
    }
    if (ch === "\\" && i + 1 < raw.length && raw[i + 1] === "\\") {
      bytes.push(0x5c);
      i++;
      continue;
    }
    const encoded = new TextEncoder().encode(ch);
    for (const b of encoded) bytes.push(b);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Parse one newline-delimited line from a `tmux -CC` stream. */
export function parseTmuxControlLine(rawLine: string): TmuxControlEvent {
  const line = rawLine.replace(/\r$/, "");
  if (line.startsWith("%output ")) {
    const rest = line.slice("%output ".length);
    const sp = rest.indexOf(" ");
    if (sp > 0) {
      return {
        kind: "output",
        paneId: rest.slice(0, sp),
        text: unescapeTmuxOutput(rest.slice(sp + 1)),
      };
    }
  }
  if (
    line.startsWith("%begin ") || line.startsWith("%end ") ||
    line.startsWith("%error ")
  ) {
    const parts = line.split(" ");
    const tag = parts[0].slice(1) as "begin" | "end" | "error";
    return {
      kind: tag,
      timestamp: Number(parts[1]) || 0,
      commandNumber: Number(parts[2]) || 0,
      flags: Number(parts[3]) || 0,
    };
  }
  if (line.startsWith("%window-add ")) {
    return {
      kind: "window-add",
      windowId: line.slice("%window-add ".length).trim(),
    };
  }
  if (line.startsWith("%window-close ")) {
    return {
      kind: "window-close",
      windowId: line.slice("%window-close ".length).trim(),
    };
  }
  if (line.startsWith("%window-renamed ")) {
    const rest = line.slice("%window-renamed ".length);
    const sp = rest.indexOf(" ");
    if (sp > 0) {
      return {
        kind: "window-renamed",
        windowId: rest.slice(0, sp),
        name: rest.slice(sp + 1),
      };
    }
  }
  if (line.startsWith("%layout-change ")) {
    const rest = line.slice("%layout-change ".length);
    const sp = rest.indexOf(" ");
    if (sp > 0) {
      return {
        kind: "layout-change",
        windowId: rest.slice(0, sp),
        layout: rest.slice(sp + 1),
      };
    }
  }
  if (line.startsWith("%session-changed ")) {
    const rest = line.slice("%session-changed ".length);
    const sp = rest.indexOf(" ");
    if (sp > 0) {
      return {
        kind: "session-changed",
        sessionId: rest.slice(0, sp),
        name: rest.slice(sp + 1),
      };
    }
  }
  if (line === "%exit" || line.startsWith("%exit ")) {
    const reason = line.slice("%exit".length).trim();
    return { kind: "exit", ...(reason ? { reason } : {}) };
  }
  return { kind: "data", line };
}

interface TmuxWindowState {
  id: string;
  name: string;
  layout?: string;
}

interface TmuxCommandResponse {
  commandNumber: number;
  ok: boolean;
  lines: string[];
}

/** Stateful accumulator over a `tmux -CC` control-mode byte stream. */
export class TmuxControlSession {
  sessionId = "";
  sessionName = "";
  exited = false;
  exitReason?: string;
  readonly windows = new Map<string, TmuxWindowState>();
  readonly responses: TmuxCommandResponse[] = [];
  #pending = "";
  #inBlock: { commandNumber: number; lines: string[] } | null = null;
  #onOutput?: (paneId: string, text: string) => void;

  constructor(opts?: { onOutput?: (paneId: string, text: string) => void }) {
    this.#onOutput = opts?.onOutput;
  }

  /** Feed an arbitrary chunk of text from `tmux -CC` stdout. Returns parsed events. */
  feed(chunk: string): TmuxControlEvent[] {
    this.#pending += chunk;
    const lines = this.#pending.split("\n");
    this.#pending = lines.pop() ?? "";
    const events: TmuxControlEvent[] = [];
    for (const raw of lines) {
      const ev = parseTmuxControlLine(raw);
      events.push(ev);
      this.#apply(ev);
    }
    return events;
  }

  #apply(ev: TmuxControlEvent): void {
    switch (ev.kind) {
      case "begin":
        this.#inBlock = { commandNumber: ev.commandNumber, lines: [] };
        break;
      case "end":
      case "error":
        if (this.#inBlock) {
          this.responses.push({
            commandNumber: this.#inBlock.commandNumber,
            ok: ev.kind === "end",
            lines: this.#inBlock.lines,
          });
          this.#inBlock = null;
        }
        break;
      case "data":
        if (this.#inBlock) this.#inBlock.lines.push(ev.line);
        break;
      case "output":
        this.#onOutput?.(ev.paneId, ev.text);
        break;
      case "window-add":
        if (!this.windows.has(ev.windowId)) {
          this.windows.set(ev.windowId, { id: ev.windowId, name: ev.windowId });
        }
        break;
      case "window-close":
        this.windows.delete(ev.windowId);
        break;
      case "window-renamed": {
        const cur = this.windows.get(ev.windowId) ??
          { id: ev.windowId, name: ev.name };
        this.windows.set(ev.windowId, { ...cur, name: ev.name });
        break;
      }
      case "layout-change": {
        const cur = this.windows.get(ev.windowId) ??
          { id: ev.windowId, name: ev.windowId };
        this.windows.set(ev.windowId, { ...cur, layout: ev.layout });
        break;
      }
      case "session-changed":
        this.sessionId = ev.sessionId;
        this.sessionName = ev.name;
        break;
      case "exit":
        this.exited = true;
        this.exitReason = ev.reason;
        break;
    }
  }
}

/** Build the shell command to attach or create a tmux Control Mode (`-CC`) session. */
export function tmuxControlCommand(sessionName?: string): string {
  const safe = sessionName?.trim().replace(/[^A-Za-z0-9._-]/g, "");
  return safe
    ? `tmux -CC new-session -A -s ${safe}`
    : "tmux -CC new-session -A";
}

/** Encode literal bytes into a `send-keys -H` control-mode command for `paneId`. */
export function tmuxSendKeysHex(paneId: string, text: string): string {
  const bytes = new TextEncoder().encode(text);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(" ");
  return `send-keys -t ${paneId} -H ${hex}\n`;
}

/** Build a tmux control-mode split command (`horizontal` = `-h`, `vertical` = `-v`). */
export function tmuxSplitCommand(
  paneId: string,
  axis: "horizontal" | "vertical",
): string {
  return `split-window ${axis === "horizontal" ? "-h" : "-v"} -t ${paneId}\n`;
}
