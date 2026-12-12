// AppleScript / Shortcuts / CLI automation protocol for Qutty (#36).
//
// `qutty-ctl` (installed at `~/.qutty/bin/qutty-ctl`) sends one-line JSON commands of the form
// `{"qutty":"ctl","op":...}` over the per-user authenticated Qutty hub socket (either via
// `$QUTTY_SOCK` inside a Qutty tile or by discovering the running Qutty instance's per-user
// socket directory on macOS/Linux, which lets AppleScript `do shell script` and macOS Shortcuts
// "Run Shell Script" automate Qutty cleanly).

/** Named keys supported by `qutty-ctl send-key`. */
export type CtlKey =
  | "enter"
  | "tab"
  | "escape"
  | "up"
  | "down"
  | "left"
  | "right"
  | "ctrl-c"
  | "ctrl-d"
  | "ctrl-l"
  | "ctrl-z";

const CTL_KEY_MAP: Readonly<Record<CtlKey, string>> = {
  enter: "\r",
  tab: "\t",
  escape: "\x1b",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  "ctrl-c": "\x03",
  "ctrl-d": "\x04",
  "ctrl-l": "\x0c",
  "ctrl-z": "\x1a",
};

/** Translate a named automation key into the terminal byte sequence sent to the PTY. */
export function ctlKeyBytes(key: CtlKey): string {
  return CTL_KEY_MAP[key];
}

/** Validated automation command received on the hub socket. */
export type CtlCommand =
  | { op: "list-tiles" }
  | { op: "new-tile"; command?: string; profile?: string }
  | { op: "focus-tile"; tile: string }
  | { op: "close-tile"; tile: string }
  | { op: "input"; tile: string; text: string; submit: boolean }
  | { op: "send-key"; tile: string; key: CtlKey }
  | { op: "open-url"; url: string };

const MAX_TILE = 128;
const MAX_TEXT = 65_536;
const MAX_CMD = 8192;
const MAX_PROFILE = 256;
const MAX_URL = 8192;

function isCtlKey(v: unknown): v is CtlKey {
  return typeof v === "string" && Object.hasOwn(CTL_KEY_MAP, v);
}

function nonEmptyStr(v: unknown, max: number): string | undefined {
  if (typeof v !== "string" || v.length === 0 || v.length > max) {
    return undefined;
  }
  return v;
}

/**
 * Parse a `{"qutty":"ctl",...}` automation line. Returns `undefined` if the line is not a ctl
 * request or fails validation.
 */
export function parseCtlLine(line: string): CtlCommand | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.qutty !== "ctl") return undefined;

  switch (obj.op) {
    case "list-tiles":
      return { op: "list-tiles" };
    case "new-tile": {
      const command = obj.command === undefined
        ? undefined
        : nonEmptyStr(obj.command, MAX_CMD);
      if (obj.command !== undefined && command === undefined) return undefined;
      const profile = obj.profile === undefined
        ? undefined
        : nonEmptyStr(obj.profile, MAX_PROFILE);
      if (obj.profile !== undefined && profile === undefined) return undefined;
      return {
        op: "new-tile",
        ...(command ? { command } : {}),
        ...(profile ? { profile } : {}),
      };
    }
    case "focus-tile": {
      const tile = nonEmptyStr(obj.tile, MAX_TILE);
      return tile ? { op: "focus-tile", tile } : undefined;
    }
    case "close-tile": {
      const tile = nonEmptyStr(obj.tile, MAX_TILE);
      return tile ? { op: "close-tile", tile } : undefined;
    }
    case "input": {
      const tile = nonEmptyStr(obj.tile, MAX_TILE);
      if (!tile) return undefined;
      if (typeof obj.text !== "string" || obj.text.length > MAX_TEXT) {
        return undefined;
      }
      return {
        op: "input",
        tile,
        text: obj.text,
        submit: obj.submit === true,
      };
    }
    case "send-key": {
      const tile = nonEmptyStr(obj.tile, MAX_TILE);
      if (!tile || !isCtlKey(obj.key)) return undefined;
      return { op: "send-key", tile, key: obj.key };
    }
    case "open-url": {
      const url = nonEmptyStr(obj.url, MAX_URL);
      return url ? { op: "open-url", url } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Ready-to-use macOS AppleScript snippet demonstrating Qutty automation via `~/.qutty/bin/qutty-ctl`.
 * Works identically in Script Editor, `osascript`, and macOS Shortcuts ("Run Shell Script").
 */
export function appleScriptTemplate(
  cliPath = "$HOME/.qutty/bin/qutty-ctl",
): string {
  return [
    `-- Qutty automation via AppleScript / macOS Shortcuts`,
    `-- List live tiles (JSON):`,
    `set tilesJson to do shell script "${cliPath} list-tiles"`,
    ``,
    `-- Open a new tile running a command:`,
    `do shell script "${cliPath} new-tile --command 'git status'"`,
    ``,
    `-- Focus a tile and send input:`,
    `do shell script "${cliPath} focus-tile t1"`,
    `do shell script "${cliPath} input --submit t1 'echo hello from AppleScript'"`,
  ].join("\n");
}
