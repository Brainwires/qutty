/**
 * Shell integration marks (OSC 133, the FinalTerm / iTerm2 / VS Code / kitty prompt marks): a
 * shell tells the terminal where its prompt starts (`A`), where the command line starts (`B`),
 * that a command runs (`C`) and that it ended with an exit status (`D;<exit>`). Qutty's shell
 * plugin (resources/shell/qutty.zsh, qutty.bash; Settings → Agent integration) sends them, and so
 * does any other shell integration that speaks OSC 133. From them the terminal knows each
 * command's line, how long it ran and how it ended, which the companion reacts to
 * (lib/companion/reactions.ts).
 *
 * The parameters after the mark are `key=value` pairs; the command line comes as kitty's
 * `cmdline_url=<percent-encoded>` (or `cmdline=<text>`) on `C`, or on `D` where the shell only
 * learns it afterwards (bash). `D` may also carry `duration=<seconds>` (Qutty's: bash has no hook
 * before a command runs, so it measures the time itself from the history entry's timestamp).
 *
 * The terminal wires {@linkcode parseOsc133} to xterm's `registerOscHandler(133, ...)`, which
 * hands it the text after `133;`, and folds each mark into a {@linkcode MarkState} with
 * {@linkcode stepMarks}.
 *
 * Client-safe and pure.
 *
 * @module
 */

/** One OSC 133 mark. */
export type ShellMark =
  | { readonly kind: "prompt" }
  | { readonly kind: "input" }
  | { readonly kind: "run"; readonly command?: string }
  | {
    readonly kind: "done";
    /** The exit status; `null` when the shell sent none (`133;D` alone). */
    readonly exitCode: number | null;
    readonly command?: string;
    /** How long it ran, ms, when the shell measured it. */
    readonly durationMs?: number;
  };

/** The longest command line kept. */
const MAX_COMMAND = 400;

/** `key=value` parameters after the mark (and bare values, for `D`'s exit status). */
function params(parts: readonly string[]): {
  values: string[];
  named: Map<string, string>;
} {
  const values: string[] = [];
  const named = new Map<string, string>();
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq > 0) named.set(part.slice(0, eq), part.slice(eq + 1));
    else values.push(part);
  }
  return { values, named };
}

/** The command line in the parameters, decoded, one line, at most {@linkcode MAX_COMMAND}. */
function commandOf(named: Map<string, string>): string | undefined {
  let text = named.get("cmdline");
  const url = named.get("cmdline_url");
  if (url !== undefined) {
    try {
      text = decodeURIComponent(url);
    } catch {
      text = url;
    }
  }
  if (text === undefined) return undefined;
  // deno-lint-ignore no-control-regex
  const line = text.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  return line ? line.slice(0, MAX_COMMAND) : undefined;
}

/**
 * Parse the payload of an OSC 133 sequence (the text after `133;`): `A`, `B`, `C[;cmdline…]`,
 * `D[;exit][;cmdline…][;duration=s]`. `undefined` for anything else.
 */
export function parseOsc133(data: string): ShellMark | undefined {
  const [mark, ...rest] = data.split(";");
  const { values, named } = params(rest);
  const command = commandOf(named);
  const withCommand = command === undefined ? {} : { command };
  switch (mark) {
    case "A":
      return { kind: "prompt" };
    case "B":
      return { kind: "input" };
    case "C":
      return { kind: "run", ...withCommand };
    case "D": {
      const raw = values[0];
      const exit = raw !== undefined && /^-?\d{1,6}$/.test(raw.trim())
        ? Number(raw.trim())
        : null;
      const secs = Number(named.get("duration"));
      const duration = named.has("duration") && Number.isFinite(secs) &&
          secs >= 0
        ? { durationMs: Math.round(secs * 1000) }
        : {};
      return { kind: "done", exitCode: exit, ...withCommand, ...duration };
    }
    default:
      return undefined;
  }
}

/** A command the shell reported finished. */
export interface CommandDone {
  /** Its command line, when the shell sent it. */
  readonly command?: string;
  /** Its exit status (`null`: not sent). */
  readonly exitCode: number | null;
  /** How long it ran, ms (`null`: unknown, no start was seen and the shell sent none). */
  readonly durationMs: number | null;
  /** When it ended (ms). */
  readonly at: number;
}

/** What the marks remember between two of them: the command running, if any. */
export interface MarkState {
  readonly running:
    | { readonly since: number; readonly command?: string }
    | null;
}

export const NO_MARKS: MarkState = { running: null };

/**
 * Fold `mark` (arrived at `now`, ms) into `state`: a `C` starts a command, the next `D` ends it
 * (`done`). A `D` without a `C` before it (the first prompt, or an empty line: a shell may send
 * one anyway) is a command only when it says what ran.
 */
export function stepMarks(
  state: MarkState,
  mark: ShellMark,
  now: number,
): { state: MarkState; done?: CommandDone } {
  switch (mark.kind) {
    case "run":
      return {
        state: {
          running: {
            since: now,
            ...(mark.command === undefined ? {} : { command: mark.command }),
          },
        },
      };
    case "done": {
      const run = state.running;
      const command = mark.command ?? run?.command;
      if (!run && command === undefined) return { state: NO_MARKS };
      const durationMs = mark.durationMs ??
        (run ? Math.max(0, now - run.since) : null);
      return {
        state: NO_MARKS,
        done: {
          ...(command === undefined ? {} : { command }),
          exitCode: mark.exitCode,
          durationMs,
          at: now,
        },
      };
    }
    // A new prompt with a command still marked running: the shell lost the `D` (Ctrl-C in some
    // setups); forget it rather than time the next one from it.
    case "prompt":
      return { state: state.running ? NO_MARKS : state };
    case "input":
      return { state };
  }
}

/** A shell prompt and its command output line range in xterm's scrollback buffer (0-based). */
export interface CommandSpan {
  /** Buffer line where `OSC 133;A` (prompt start) arrived. */
  promptLine: number;
  /** Buffer line where `OSC 133;C` (command execution / output) started. */
  outputStartLine?: number;
  /** Inclusive buffer line where `OSC 133;D` (command finished) arrived (line above the next prompt). */
  outputEndLine?: number;
  command?: string;
  exitCode?: number | null;
  /** Wall-clock ms when command execution started (`OSC 133;C`). */
  startedAt?: number;
  /** Wall-clock ms when command execution finished (`OSC 133;D`). */
  finishedAt?: number;
}

const MAX_SPANS = 300;

/**
 * Append/update `spans` in place from `mark` occurring at absolute buffer line `line`
 * (`buffer.baseY + buffer.cursorY`). Keeps at most `maxSpans` most recent prompts.
 */
export function recordCommandSpan(
  spans: CommandSpan[],
  mark: ShellMark,
  line: number,
  maxSpans = MAX_SPANS,
  now?: number,
): void {
  const safeLine = Math.max(0, Math.floor(line));
  switch (mark.kind) {
    case "prompt": {
      // Close any unclosed previous span right above this prompt.
      const prev = spans[spans.length - 1];
      if (
        prev && prev.outputStartLine !== undefined &&
        prev.outputEndLine === undefined
      ) {
        prev.outputEndLine = Math.max(prev.outputStartLine, safeLine - 1);
      }
      if (prev && prev.promptLine === safeLine) return;
      spans.push({ promptLine: safeLine });
      if (spans.length > maxSpans) spans.splice(0, spans.length - maxSpans);
      return;
    }
    case "input":
      return;
    case "run": {
      let cur = spans[spans.length - 1];
      if (!cur || cur.outputStartLine !== undefined) {
        cur = { promptLine: safeLine };
        spans.push(cur);
        if (spans.length > maxSpans) spans.splice(0, spans.length - maxSpans);
      }
      // Output begins on the line below the submitted prompt line (or same line if already moved).
      cur.outputStartLine = safeLine > cur.promptLine ? safeLine : safeLine + 1;
      if (now !== undefined) cur.startedAt = now;
      if (mark.command !== undefined) cur.command = mark.command;
      return;
    }
    case "done": {
      const cur = spans[spans.length - 1];
      if (!cur) return;
      if (cur.outputStartLine === undefined) {
        // Shells like bash may emit D without C: output lies between promptLine+1 and safeLine.
        if (safeLine > cur.promptLine) cur.outputStartLine = cur.promptLine + 1;
      }
      if (cur.outputStartLine !== undefined) {
        cur.outputEndLine = Math.max(
          cur.outputStartLine,
          safeLine > cur.outputStartLine ? safeLine - 1 : safeLine,
        );
      }
      if (mark.command !== undefined && cur.command === undefined) {
        cur.command = mark.command;
      }
      cur.exitCode = mark.exitCode;
      if (now !== undefined) cur.finishedAt = now;
      return;
    }
  }
}

/**
 * Find the target prompt buffer line when jumping from `viewportLine` to the previous or next
 * prompt (`null` when there is none in that direction).
 */
export function adjacentPromptLine(
  spans: readonly CommandSpan[],
  viewportLine: number,
  dir: "prev" | "next",
): number | null {
  if (spans.length === 0) return null;
  if (dir === "prev") {
    for (let i = spans.length - 1; i >= 0; i--) {
      if (spans[i].promptLine < viewportLine) return spans[i].promptLine;
    }
    return null;
  }
  for (let i = 0; i < spans.length; i++) {
    if (spans[i].promptLine > viewportLine) return spans[i].promptLine;
  }
  return null;
}

/** Return the command span whose output covers `line` (`null` if none). */
export function commandSpanAtLine(
  spans: readonly CommandSpan[],
  line: number,
): CommandSpan | null {
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i];
    if (s.outputStartLine === undefined || s.outputEndLine === undefined) {
      continue;
    }
    if (line >= s.outputStartLine && line <= s.outputEndLine) return s;
  }
  return null;
}

/** Return the most recent command span that has recorded output lines (`null` if none). */
export function lastCompletedSpan(
  spans: readonly CommandSpan[],
): CommandSpan | null {
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i];
    if (s.outputStartLine !== undefined && s.outputEndLine !== undefined) {
      return s;
    }
  }
  return null;
}

/** Extract trimmed text from inclusive buffer lines `[startLine, endLine]`, joining wrapped lines. */
export function extractSpanText(
  getLine: (
    line: number,
  ) =>
    | { translateToString(trimRight?: boolean): string; isWrapped?: boolean }
    | undefined,
  startLine: number,
  endLine: number,
): string {
  if (endLine < startLine) return "";
  const parts: string[] = [];
  for (let i = startLine; i <= endLine; i++) {
    const row = getLine(i);
    if (!row) continue;
    const text = row.translateToString(true);
    if (row.isWrapped && parts.length > 0) {
      parts[parts.length - 1] += text;
    } else {
      parts.push(text);
    }
  }
  return parts.join("\n").replace(/\n+$/, "");
}

/**
 * Arrow-key escape sequence to move the shell prompt cursor horizontally from `fromCol` to `toCol`
 * on Option+click (capped to prevent pathological bursts).
 */
export function optionClickCursorSeq(
  fromCol: number,
  toCol: number,
  maxSteps = 400,
): string {
  const delta = Math.trunc(toCol) - Math.trunc(fromCol);
  if (delta === 0) return "";
  const steps = Math.min(Math.abs(delta), maxSteps);
  return (delta > 0 ? "\x1b[C" : "\x1b[D").repeat(steps);
}
