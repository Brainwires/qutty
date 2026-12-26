/**
 * Typed client contract and interactive demo backend for Qutty's Built-in
 * DAP Debugger Tile (`desktop/debug.ts`, `app/debug-tile.tsx`, #268).
 *
 * Mirrors `desktop/debug.ts` one-for-one so the Debugger tile works cleanly
 * both in the native desktop runtime and in browser/demo/test environments.
 *
 * @module
 */

import type {
  DapBreakpoint,
  DapEvaluateResult,
  DapScope,
  DapSourceBreakpoint,
  DapStackFrame,
  DapThread,
  DapVariable,
  DebugSessionPhase,
} from "./dap-protocol.ts";
import {
  ALL_DEBUG_ADAPTER_IDS,
  buildPresetLaunchConfigs,
  type DebugAdapterId,
  type DebugLaunchConfig,
} from "./launch-config.ts";

export interface DebugLoadConfigsResult {
  readonly cwd: string;
  readonly launchJsonPath?: string;
  readonly launchJsonConfigs: readonly DebugLaunchConfig[];
  readonly presets: readonly DebugLaunchConfig[];
  readonly warnings: readonly string[];
  readonly availableAdapters: readonly DebugAdapterId[];
}

export interface DebugStartRequest {
  readonly tileId: string;
  readonly cwd: string;
  readonly config: DebugLaunchConfig;
  /** Initial breakpoints keyed by normalized absolute file path. */
  readonly initialBreakpoints?: Readonly<
    Record<string, readonly DapSourceBreakpoint[]>
  >;
  /** Optional explicit adapter command override (explicit argv array; used by tests/custom adapters). */
  readonly adapterCommand?: {
    readonly program: string;
    readonly args?: readonly string[];
    readonly transport?: "stdio" | "tcp";
    readonly port?: number;
  };
}

export interface DebugStartResult {
  readonly ok: boolean;
  readonly phase: DebugSessionPhase;
  readonly error?: string;
}

export type DebugServiceEvent =
  | {
    readonly tileId: string;
    readonly kind: "phase";
    readonly phase: DebugSessionPhase;
  }
  | {
    readonly tileId: string;
    readonly kind: "stopped";
    readonly threadId: number;
    readonly reason: string;
    readonly description?: string;
    readonly frames: readonly DapStackFrame[];
  }
  | {
    readonly tileId: string;
    readonly kind: "output";
    readonly category: string;
    readonly output: string;
    readonly sourcePath?: string;
    readonly line?: number;
  }
  | {
    readonly tileId: string;
    readonly kind: "terminated";
    readonly exitCode?: number;
    readonly error?: string;
  }
  | {
    readonly tileId: string;
    readonly kind: "breakpoints";
    readonly filePath: string;
    readonly breakpoints: readonly DapBreakpoint[];
  };

export interface DebugBackend {
  debugLoadConfigs(
    cwd: string,
    activeFile?: string,
  ): Promise<DebugLoadConfigsResult>;
  debugStart(req: DebugStartRequest): Promise<DebugStartResult>;
  debugStop(tileId: string): Promise<void>;
  debugSetBreakpoints(
    tileId: string,
    filePath: string,
    breakpoints: readonly DapSourceBreakpoint[],
  ): Promise<DapBreakpoint[]>;
  debugContinue(tileId: string, threadId?: number): Promise<void>;
  debugPause(tileId: string, threadId?: number): Promise<void>;
  debugNext(tileId: string, threadId?: number): Promise<void>;
  debugStepIn(tileId: string, threadId?: number): Promise<void>;
  debugStepOut(tileId: string, threadId?: number): Promise<void>;
  debugThreads(tileId: string): Promise<DapThread[]>;
  debugStackTrace(tileId: string, threadId: number): Promise<DapStackFrame[]>;
  debugScopes(tileId: string, frameId: number): Promise<DapScope[]>;
  debugVariables(
    tileId: string,
    variablesReference: number,
  ): Promise<DapVariable[]>;
  debugEvaluate(
    tileId: string,
    expression: string,
    frameId?: number,
    context?: "watch" | "repl" | "hover",
  ): Promise<DapEvaluateResult>;
  onEvent(cb: (ev: DebugServiceEvent) => void): () => void;
}

interface DemoSession {
  adapterId: DebugAdapterId;
  program: string;
  line: number;
  stepCount: number;
  stopped: boolean;
}

/**
 * Interactive demo backend for browser/dev/test mode where no native DAP child
 * process is spawned. Supports stepping, scopes, nested variables, watch/REPL
 * expression evaluation, and breakpoint verification.
 */
export function createDemoDebugBackend(): DebugBackend {
  const listeners = new Set<(ev: DebugServiceEvent) => void>();
  const sessions = new Map<string, DemoSession>();

  const emit = (ev: DebugServiceEvent) => {
    for (const cb of listeners) cb(ev);
  };

  const makeFrames = (s: DemoSession): DapStackFrame[] => [
    {
      id: 1,
      name: "computeTotal",
      source: {
        name: s.program.split(/[\\/]/).pop() || "main.ts",
        path: s.program,
      },
      line: s.line,
      column: 3,
    },
    {
      id: 2,
      name: "main",
      source: {
        name: s.program.split(/[\\/]/).pop() || "main.ts",
        path: s.program,
      },
      line: Math.max(1, s.line - 8),
      column: 1,
    },
  ];

  const emitStopped = (tileId: string, s: DemoSession, reason: string) => {
    s.stopped = true;
    const frames = makeFrames(s);
    const phase: DebugSessionPhase = {
      kind: "stopped",
      adapterId: s.adapterId,
      program: s.program,
      threadId: 1,
      reason,
      frameId: frames[0].id,
      sourcePath: frames[0].source?.path,
      line: frames[0].line,
    };
    emit({ tileId, kind: "phase", phase });
    emit({ tileId, kind: "stopped", threadId: 1, reason, frames });
  };

  return {
    debugLoadConfigs(cwd, activeFile) {
      const cleanCwd = cwd || "/workspace";
      const presets = buildPresetLaunchConfigs(cleanCwd, activeFile);
      return Promise.resolve({
        cwd: cleanCwd,
        launchJsonConfigs: [
          {
            name: "Launch Demo App",
            adapterId: "deno",
            request: "launch",
            program: activeFile || `${cleanCwd}/src/main.ts`,
            cwd: cleanCwd,
            source: "launch.json",
          },
        ],
        presets,
        warnings: [],
        availableAdapters: [...ALL_DEBUG_ADAPTER_IDS],
      });
    },

    debugStart(req) {
      const s: DemoSession = {
        adapterId: req.config.adapterId,
        program: req.config.program || `${req.cwd}/main.ts`,
        line: 12,
        stepCount: 0,
        stopped: true,
      };
      sessions.set(req.tileId, s);
      emit({
        tileId: req.tileId,
        kind: "output",
        category: "console",
        output:
          `[demo-dap] Started ${req.config.name} (${req.config.adapterId})\n`,
      });
      emitStopped(req.tileId, s, "breakpoint");
      const phase: DebugSessionPhase = {
        kind: "stopped",
        adapterId: s.adapterId,
        program: s.program,
        threadId: 1,
        reason: "breakpoint",
        frameId: 1,
        sourcePath: s.program,
        line: s.line,
      };
      return Promise.resolve({ ok: true, phase });
    },

    debugStop(tileId) {
      sessions.delete(tileId);
      const phase: DebugSessionPhase = { kind: "terminated", exitCode: 0 };
      emit({ tileId, kind: "phase", phase });
      emit({ tileId, kind: "terminated", exitCode: 0 });
      return Promise.resolve();
    },

    debugSetBreakpoints(tileId, filePath, breakpoints) {
      const verified: DapBreakpoint[] = breakpoints.map((bp, i) => ({
        id: i + 1,
        verified: true,
        source: { path: filePath },
        line: bp.line,
      }));
      emit({ tileId, kind: "breakpoints", filePath, breakpoints: verified });
      return Promise.resolve(verified);
    },

    debugContinue(tileId) {
      const s = sessions.get(tileId);
      if (!s) return Promise.resolve();
      s.stopped = false;
      emit({
        tileId,
        kind: "phase",
        phase: {
          kind: "running",
          adapterId: s.adapterId,
          program: s.program,
          threadId: 1,
        },
      });
      emit({
        tileId,
        kind: "output",
        category: "stdout",
        output: `[demo] continued execution (step ${s.stepCount})\n`,
      });
      return Promise.resolve();
    },

    debugPause(tileId) {
      const s = sessions.get(tileId);
      if (!s) return Promise.resolve();
      emitStopped(tileId, s, "pause");
      return Promise.resolve();
    },

    debugNext(tileId) {
      const s = sessions.get(tileId);
      if (!s) return Promise.resolve();
      s.line += 1;
      s.stepCount += 1;
      emitStopped(tileId, s, "step");
      return Promise.resolve();
    },

    debugStepIn(tileId) {
      const s = sessions.get(tileId);
      if (!s) return Promise.resolve();
      s.line += 1;
      s.stepCount += 1;
      emitStopped(tileId, s, "step");
      return Promise.resolve();
    },

    debugStepOut(tileId) {
      const s = sessions.get(tileId);
      if (!s) return Promise.resolve();
      s.line = Math.max(1, s.line - 1);
      s.stepCount += 1;
      emitStopped(tileId, s, "step");
      return Promise.resolve();
    },

    debugThreads(tileId) {
      if (!sessions.has(tileId)) return Promise.resolve([]);
      return Promise.resolve([{ id: 1, name: "main" }]);
    },

    debugStackTrace(tileId) {
      const s = sessions.get(tileId);
      return Promise.resolve(s ? makeFrames(s) : []);
    },

    debugScopes(_tileId, frameId) {
      if (frameId === 2) {
        return Promise.resolve([
          { name: "Locals", variablesReference: 201 },
        ]);
      }
      return Promise.resolve([
        { name: "Locals", variablesReference: 101 },
        { name: "Closure", variablesReference: 102 },
      ]);
    },

    debugVariables(tileId, variablesReference) {
      const s = sessions.get(tileId);
      const count = (s?.stepCount ?? 0) + 3;
      if (variablesReference === 101) {
        return Promise.resolve([
          {
            name: "count",
            value: String(count),
            type: "number",
            variablesReference: 0,
            evaluateName: "count",
          },
          {
            name: "items",
            value: "Array(2)",
            type: "object",
            variablesReference: 301,
            evaluateName: "items",
          },
          {
            name: "label",
            value: '"qutty-debug"',
            type: "string",
            variablesReference: 0,
            evaluateName: "label",
          },
        ]);
      }
      if (variablesReference === 102) {
        return Promise.resolve([
          {
            name: "taxRate",
            value: "0.08",
            type: "number",
            variablesReference: 0,
          },
        ]);
      }
      if (variablesReference === 301) {
        return Promise.resolve([
          {
            name: "0",
            value: '"alpha"',
            type: "string",
            variablesReference: 0,
          },
          { name: "1", value: '"beta"', type: "string", variablesReference: 0 },
        ]);
      }
      return Promise.resolve([
        { name: "argv", value: "[]", type: "object", variablesReference: 0 },
      ]);
    },

    debugEvaluate(tileId, expression) {
      const s = sessions.get(tileId);
      const clean = expression.trim();
      const count = (s?.stepCount ?? 0) + 3;
      if (clean === "count") {
        return Promise.resolve({
          result: String(count),
          type: "number",
          variablesReference: 0,
        });
      }
      if (clean === "count * 2") {
        return Promise.resolve({
          result: String(count * 2),
          type: "number",
          variablesReference: 0,
        });
      }
      return Promise.resolve({
        result: `eval(${clean})`,
        type: "string",
        variablesReference: 0,
      });
    },

    onEvent(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}
