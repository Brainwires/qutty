/**
 * Debug Adapter Protocol (DAP) framing, strict discriminated-union session
 * lifecycle reducer, and typed DAP request/response/event definitions for
 * Qutty's Built-in DAP Debugger Tile (#268).
 *
 * Pure and client-safe (no DOM, no Deno-only APIs).
 *
 * @module
 */

/** Maximum allowed size of a DAP frame header section in bytes (16 KiB). */
const MAX_DAP_HEADER_BYTES = 16 * 1024;
/** Maximum allowed size of a DAP JSON message body in bytes (8 MiB). */
const MAX_DAP_BODY_BYTES = 8 * 1024 * 1024;

/** Every DAP command supported by Qutty's debugger client. */
export type DapCommand =
  | "initialize"
  | "launch"
  | "attach"
  | "setBreakpoints"
  | "configurationDone"
  | "continue"
  | "pause"
  | "next"
  | "stepIn"
  | "stepOut"
  | "threads"
  | "stackTrace"
  | "scopes"
  | "variables"
  | "evaluate"
  | "disconnect"
  | "terminate";

export type DapEventName =
  | "initialized"
  | "stopped"
  | "continued"
  | "exited"
  | "terminated"
  | "thread"
  | "output"
  | "breakpoint";

export interface DapProtocolMessage {
  seq: number;
  type: "request" | "response" | "event";
}

export interface DapRequest<A = Record<string, unknown>>
  extends DapProtocolMessage {
  type: "request";
  command: DapCommand | string;
  arguments?: A;
}

export interface DapResponse<B = Record<string, unknown>>
  extends DapProtocolMessage {
  type: "response";
  request_seq: number;
  success: boolean;
  command: DapCommand | string;
  message?: string;
  body?: B;
}

export interface DapEvent<B = Record<string, unknown>>
  extends DapProtocolMessage {
  type: "event";
  event: DapEventName | string;
  body?: B;
}

export type DapMessage = DapRequest | DapResponse | DapEvent;

export interface DapCapabilities {
  supportsConfigurationDoneRequest?: boolean;
  supportsConditionalBreakpoints?: boolean;
  supportsLogPoints?: boolean;
  supportsTerminateRequest?: boolean;
  supportsEvaluateForHovers?: boolean;
  supportsRestartRequest?: boolean;
}

export interface DapSource {
  name?: string;
  path?: string;
  sourceReference?: number;
}

export interface DapSourceBreakpoint {
  line: number;
  column?: number;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
}

export interface DapBreakpoint {
  id?: number;
  verified: boolean;
  message?: string;
  source?: DapSource;
  line?: number;
  column?: number;
}

export interface DapThread {
  id: number;
  name: string;
}

export interface DapStackFrame {
  id: number;
  name: string;
  source?: DapSource;
  line: number;
  column: number;
}

export interface DapScope {
  name: string;
  variablesReference: number;
  expensive?: boolean;
  namedVariables?: number;
  indexedVariables?: number;
}

export interface DapVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  evaluateName?: string;
}

export interface DapEvaluateResult {
  result: string;
  type?: string;
  variablesReference: number;
}

export interface DapOutputBody {
  category?: "console" | "stdout" | "stderr" | "telemetry" | string;
  output: string;
  source?: DapSource;
  line?: number;
}

export interface DapStoppedBody {
  reason: string;
  description?: string;
  threadId?: number;
  allThreadsStopped?: boolean;
  text?: string;
}

export interface DapContinuedBody {
  threadId: number;
  allThreadsContinued?: boolean;
}

export interface DapExitedBody {
  exitCode: number;
}

/** Error code raised by {@linkcode DapFrameDecoder} on malformed or oversized frames. */
export type DapFrameErrorCode =
  | "header-too-large"
  | "missing-content-length"
  | "invalid-content-length"
  | "body-too-large"
  | "invalid-json"
  | "invalid-message";

/** Typed framing error for DAP `Content-Length` decoding. */
export class DapFrameError extends Error {
  readonly code: DapFrameErrorCode;

  constructor(code: DapFrameErrorCode, message: string) {
    super(message);
    this.name = "DapFrameError";
    this.code = code;
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: false });

/** Encode a DAP message object into a standard `Content-Length` framed byte buffer. */
export function encodeDapMessage(
  message: Record<string, unknown> | DapMessage,
): Uint8Array {
  const body = enc.encode(JSON.stringify(message));
  if (body.byteLength > MAX_DAP_BODY_BYTES) {
    throw new DapFrameError(
      "body-too-large",
      `DAP outgoing payload (${body.byteLength} bytes) exceeds limit (${MAX_DAP_BODY_BYTES} bytes).`,
    );
  }
  const header = enc.encode(`Content-Length: ${body.byteLength}\r\n\r\n`);
  const out = new Uint8Array(header.byteLength + body.byteLength);
  out.set(header, 0);
  out.set(body, header.byteLength);
  return out;
}

export interface DapFrameDecoderOptions {
  maxHeaderBytes?: number;
  maxBodyBytes?: number;
}

/**
 * Chunk-safe incremental streaming decoder for `Content-Length`-framed DAP messages.
 *
 * Handles arbitrary byte/UTF-8 chunk boundaries (including 1-byte chunks) and enforces
 * bounded header and body limits to guard against malformed or hostile streams.
 */
export class DapFrameDecoder {
  #buf = new Uint8Array(0);
  #maxHeaderBytes: number;
  #maxBodyBytes: number;

  constructor(opts?: DapFrameDecoderOptions) {
    this.#maxHeaderBytes = opts?.maxHeaderBytes ?? MAX_DAP_HEADER_BYTES;
    this.#maxBodyBytes = opts?.maxBodyBytes ?? MAX_DAP_BODY_BYTES;
  }

  /** Reset internal buffered bytes (e.g. after a framing error). */
  reset(): void {
    this.#buf = new Uint8Array(0);
  }

  /** Current unparsed byte count buffered inside the decoder. */
  get bufferedBytes(): number {
    return this.#buf.byteLength;
  }

  /** Push a byte chunk and return every complete parsed DAP message in order. */
  push(chunk: Uint8Array): DapMessage[] {
    if (chunk.byteLength > 0) {
      const next = new Uint8Array(this.#buf.byteLength + chunk.byteLength);
      next.set(this.#buf, 0);
      next.set(chunk, this.#buf.byteLength);
      this.#buf = next;
    }

    const messages: DapMessage[] = [];
    while (true) {
      const headerEnd = findHeaderSeparator(this.#buf);
      if (headerEnd < 0) {
        if (this.#buf.byteLength > this.#maxHeaderBytes) {
          this.reset();
          throw new DapFrameError(
            "header-too-large",
            `DAP header exceeded maximum size (${this.#maxHeaderBytes} bytes) without CRLFCRLF separator.`,
          );
        }
        break;
      }

      if (headerEnd > this.#maxHeaderBytes) {
        this.#buf = this.#buf.slice(headerEnd + 4);
        throw new DapFrameError(
          "header-too-large",
          `DAP header size (${headerEnd} bytes) exceeds limit (${this.#maxHeaderBytes} bytes).`,
        );
      }

      const headerText = dec.decode(this.#buf.subarray(0, headerEnd));
      const bodyLen = parseContentLength(headerText);
      if (bodyLen === null) {
        this.#buf = this.#buf.slice(headerEnd + 4);
        throw new DapFrameError(
          "missing-content-length",
          "DAP frame header missing Content-Length.",
        );
      }
      if (!Number.isSafeInteger(bodyLen) || bodyLen < 0) {
        this.#buf = this.#buf.slice(headerEnd + 4);
        throw new DapFrameError(
          "invalid-content-length",
          `Invalid DAP Content-Length: ${bodyLen}.`,
        );
      }
      if (bodyLen > this.#maxBodyBytes) {
        this.reset();
        throw new DapFrameError(
          "body-too-large",
          `DAP body length (${bodyLen} bytes) exceeds limit (${this.#maxBodyBytes} bytes).`,
        );
      }

      const bodyStart = headerEnd + 4;
      const frameEnd = bodyStart + bodyLen;
      if (this.#buf.byteLength < frameEnd) break;

      const bodyBytes = this.#buf.subarray(bodyStart, frameEnd);
      this.#buf = this.#buf.slice(frameEnd);

      let parsed: unknown;
      try {
        parsed = JSON.parse(dec.decode(bodyBytes));
      } catch (err) {
        throw new DapFrameError(
          "invalid-json",
          `Malformed DAP JSON body: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }

      if (!isDapMessage(parsed)) {
        throw new DapFrameError(
          "invalid-message",
          "DAP payload must be a JSON object with a valid type (request, response, or event).",
        );
      }
      messages.push(parsed);
    }

    return messages;
  }
}

function findHeaderSeparator(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.byteLength; i++) {
    if (
      buf[i] === 13 &&
      buf[i + 1] === 10 &&
      buf[i + 2] === 13 &&
      buf[i + 3] === 10
    ) {
      return i;
    }
  }
  return -1;
}

function parseContentLength(headerText: string): number | null {
  const lines = headerText.split("\r\n");
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (name !== "content-length") continue;
    const raw = line.slice(colon + 1).trim();
    if (!/^-?\d+$/.test(raw)) return Number.NaN;
    return Number(raw);
  }
  return null;
}

function isDapMessage(v: unknown): v is DapMessage {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const obj = v as Record<string, unknown>;
  return obj.type === "request" || obj.type === "response" ||
    obj.type === "event";
}

/**
 * Strict discriminated-union lifecycle for a single DAP debug session.
 */
export type DebugSessionPhase =
  | { kind: "idle" }
  | { kind: "launching"; adapterId: string; program: string }
  | { kind: "running"; adapterId: string; program: string; threadId?: number }
  | {
    kind: "stopped";
    adapterId: string;
    program: string;
    threadId: number;
    reason: string;
    frameId?: number;
    sourcePath?: string;
    line?: number;
  }
  | { kind: "terminated"; exitCode?: number; error?: string };

export type DebugSessionAction =
  | { type: "launch"; adapterId: string; program: string }
  | { type: "configured"; threadId?: number }
  | { type: "continued"; threadId?: number }
  | {
    type: "stopped";
    threadId: number;
    reason: string;
    frameId?: number;
    sourcePath?: string;
    line?: number;
  }
  | {
    type: "selectFrame";
    frameId: number;
    sourcePath?: string;
    line?: number;
  }
  | { type: "terminated"; exitCode?: number; error?: string }
  | { type: "reset" };

/** Initial idle debug session phase. */
export const INITIAL_DEBUG_PHASE: DebugSessionPhase = { kind: "idle" };

/** Pure state transition reducer for {@linkcode DebugSessionPhase}. */
export function reduceDebugSession(
  state: DebugSessionPhase,
  action: DebugSessionAction,
): DebugSessionPhase {
  switch (action.type) {
    case "launch":
      return {
        kind: "launching",
        adapterId: action.adapterId,
        program: action.program,
      };

    case "configured":
      if (state.kind !== "launching") return state;
      return {
        kind: "running",
        adapterId: state.adapterId,
        program: state.program,
        ...(action.threadId !== undefined ? { threadId: action.threadId } : {}),
      };

    case "continued":
      if (state.kind !== "stopped" && state.kind !== "running") return state;
      return {
        kind: "running",
        adapterId: state.adapterId,
        program: state.program,
        ...(action.threadId !== undefined
          ? { threadId: action.threadId }
          : state.threadId !== undefined
          ? { threadId: state.threadId }
          : {}),
      };

    case "stopped":
      if (
        state.kind !== "launching" &&
        state.kind !== "running" &&
        state.kind !== "stopped"
      ) {
        return state;
      }
      return {
        kind: "stopped",
        adapterId: state.adapterId,
        program: state.program,
        threadId: action.threadId,
        reason: action.reason,
        ...(action.frameId !== undefined ? { frameId: action.frameId } : {}),
        ...(action.sourcePath !== undefined
          ? { sourcePath: action.sourcePath }
          : {}),
        ...(action.line !== undefined ? { line: action.line } : {}),
      };

    case "selectFrame":
      if (state.kind !== "stopped") return state;
      return {
        ...state,
        frameId: action.frameId,
        ...(action.sourcePath !== undefined
          ? { sourcePath: action.sourcePath }
          : {}),
        ...(action.line !== undefined ? { line: action.line } : {}),
      };

    case "terminated":
      if (state.kind === "idle") return state;
      return {
        kind: "terminated",
        ...(action.exitCode !== undefined ? { exitCode: action.exitCode } : {}),
        ...(action.error !== undefined ? { error: action.error } : {}),
      };

    case "reset":
      return INITIAL_DEBUG_PHASE;
  }
}

/** Whether step controls (`next`, `stepIn`, `stepOut`, `continue`) are enabled. */
export function canStepDebugSession(phase: DebugSessionPhase): boolean {
  return phase.kind === "stopped";
}

/** Whether the session can be paused. */
export function canPauseDebugSession(phase: DebugSessionPhase): boolean {
  return phase.kind === "running";
}

/** Whether a live debug adapter process is active. */
export function isActiveDebugPhase(phase: DebugSessionPhase): boolean {
  return (
    phase.kind === "launching" ||
    phase.kind === "running" ||
    phase.kind === "stopped"
  );
}
