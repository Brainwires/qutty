// Built-in Debug Adapter Protocol (DAP) Debugger Tile (`app/debug-tile.tsx`, #268).
//
// Features:
// - Top control bar: launch config selector (.vscode/launch.json + Deno/Node/Python/Rust/Go
//   presets), Start/Continue (F5), Pause (F6), Step Over (F10), Step Into (F11),
//   Step Out (Shift+F11), Restart, Stop (Shift+F5).
// - Split panels: Call Stack (click to select frame & jump to Editor), Scopes & Variables
//   (expandable nested tree), Watch expressions, Breakpoints (toggle / condition / logpoint /
//   remove, live-synced with Editor gutter), and Debug Console REPL.

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import {
  FolderPromptModal,
  readStoredFolder,
  rememberStoredFolder,
} from "./folder-prompt-modal.tsx";
import {
  canPauseDebugSession,
  canStepDebugSession,
  type DapScope,
  type DapStackFrame,
  type DapThread,
  type DapVariable,
  type DebugSessionPhase,
  INITIAL_DEBUG_PHASE,
  isActiveDebugPhase,
  reduceDebugSession,
} from "../lib/debug/dap-protocol.ts";
import {
  buildPresetLaunchConfigs,
  type DebugLaunchConfig,
  type DebugTile,
} from "../lib/debug/launch-config.ts";
import {
  applyDapVerifiedBreakpoints,
  type DebugBreakpoint,
  debugBreakpointBus,
  groupEnabledBreakpointsByFile,
  removeBreakpoint,
  setBreakpointEnabled,
  toDapSourceBreakpoints,
  updateBreakpointCondition,
  updateBreakpointLogMessage,
} from "../lib/debug/breakpoints.ts";
import type { DebugBackend, DebugServiceEvent } from "../lib/debug/client.ts";

const LAST_DEBUG_FOLDER_KEY = "qutty.debug.lastFolder";
const MAX_CONSOLE_ENTRIES = 400;

export interface DebugTileHooks {
  backend: DebugBackend;
  pickFolder?(): Promise<string | null>;
  onChange(id: string, patch: Partial<DebugTile>): void;
  onOpenFile(path: string, root?: string, line?: number): void;
}

interface ConsoleEntry {
  readonly id: number;
  readonly category:
    | "console"
    | "stdout"
    | "stderr"
    | "eval-in"
    | "eval-out"
    | "error";
  readonly text: string;
}

interface WatchEntry {
  readonly id: string;
  readonly expression: string;
  readonly value?: string;
  readonly type?: string;
  readonly error?: string;
}

function fileBasename(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return sep >= 0 ? clean.slice(sep + 1) : clean;
}

function phaseBadge(phase: DebugSessionPhase): { text: string; cls: string } {
  switch (phase.kind) {
    case "idle":
      return { text: "Idle", cls: "is-idle" };
    case "launching":
      return { text: `Launching (${phase.adapterId})…`, cls: "is-launching" };
    case "running":
      return { text: "Running", cls: "is-running" };
    case "stopped":
      return { text: `Paused · ${phase.reason}`, cls: "is-stopped" };
    case "terminated":
      return {
        text: phase.error
          ? "Error"
          : phase.exitCode !== undefined
          ? `Exited (${phase.exitCode})`
          : "Stopped",
        cls: phase.error ? "is-error" : "is-terminated",
      };
  }
}

function VariableTreeRows(props: {
  tileId: string;
  backend: DebugBackend;
  variables: readonly DapVariable[];
  depth: number;
  expanded: Readonly<Record<number, readonly DapVariable[] | "loading">>;
  onToggleExpand(variablesReference: number): void;
}) {
  return (
    <>
      {props.variables.map((v, idx) => {
        const expandable = v.variablesReference > 0;
        const children = expandable
          ? props.expanded[v.variablesReference]
          : undefined;
        const isOpen = children !== undefined;
        return (
          <div key={`${v.name}-${idx}-${v.variablesReference}`}>
            <div
              class="debug-var-row"
              style={{ paddingLeft: `${8 + props.depth * 14}px` }}
            >
              {expandable
                ? (
                  <button
                    type="button"
                    class="debug-var-chevron"
                    onClick={() => props.onToggleExpand(v.variablesReference)}
                    aria-label={isOpen
                      ? `Collapse ${v.name}`
                      : `Expand ${v.name}`}
                  >
                    {isOpen ? "▾" : "▸"}
                  </button>
                )
                : <span class="debug-var-spacer" />}
              <span class="debug-var-name">{v.name}</span>
              <span class="debug-var-eq">=</span>
              <span class="debug-var-val" title={v.value}>
                {v.value}
              </span>
              {v.type && <span class="debug-var-type">{v.type}</span>}
            </div>
            {expandable && isOpen && (
              children === "loading"
                ? (
                  <div
                    class="debug-muted"
                    style={{ paddingLeft: `${22 + props.depth * 14}px` }}
                  >
                    Loading…
                  </div>
                )
                : (
                  <VariableTreeRows
                    tileId={props.tileId}
                    backend={props.backend}
                    variables={children}
                    depth={props.depth + 1}
                    expanded={props.expanded}
                    onToggleExpand={props.onToggleExpand}
                  />
                )
            )}
          </div>
        );
      })}
    </>
  );
}

export function DebugTileBody(props: {
  id: string;
  tile: DebugTile;
  hooks: DebugTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const { id, tile, hooks } = props;
  const [cwd, setCwd] = useState(tile.cwd ?? "");
  const [promptOpen, setPromptOpen] = useState(!tile.cwd);

  const [launchConfigs, setLaunchConfigs] = useState<DebugLaunchConfig[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [selectedConfigName, setSelectedConfigName] = useState(
    tile.configName ?? "",
  );
  const [programOverride, setProgramOverride] = useState(tile.program ?? "");

  const [phase, setPhase] = useState<DebugSessionPhase>(INITIAL_DEBUG_PHASE);
  const [error, setError] = useState<string | null>(null);

  const [threads, setThreads] = useState<DapThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<number>(1);
  const [frames, setFrames] = useState<DapStackFrame[]>([]);
  const [activeFrameId, setActiveFrameId] = useState<number | undefined>(
    undefined,
  );

  const [scopes, setScopes] = useState<DapScope[]>([]);
  const [expandedVars, setExpandedVars] = useState<
    Record<number, readonly DapVariable[] | "loading">
  >({});

  const [watches, setWatches] = useState<WatchEntry[]>([]);
  const [watchInput, setWatchInput] = useState("");

  const [breakpoints, setBreakpoints] = useState<readonly DebugBreakpoint[]>(
    () => debugBreakpointBus.getBreakpoints(),
  );
  const [editingBpId, setEditingBpId] = useState<string | null>(null);
  const [bpCondDraft, setBpCondDraft] = useState("");
  const [bpLogDraft, setBpLogDraft] = useState("");

  const [consoleLog, setConsoleLog] = useState<ConsoleEntry[]>([]);
  const [replInput, setReplInput] = useState("");
  const [replHistory, setReplHistory] = useState<string[]>([]);
  const [replHistIdx, setReplHistIdx] = useState(-1);
  const consoleSeqRef = useRef(0);
  const consoleEndRef = useRef<HTMLDivElement | null>(null);
  const autoStartedRef = useRef(false);

  const appendConsole = useCallback(
    (category: ConsoleEntry["category"], text: string) => {
      if (!text) return;
      const entry: ConsoleEntry = {
        id: ++consoleSeqRef.current,
        category,
        text,
      };
      setConsoleLog((prev) =>
        prev.length >= MAX_CONSOLE_ENTRIES
          ? [...prev.slice(prev.length - MAX_CONSOLE_ENTRIES + 1), entry]
          : [...prev, entry]
      );
    },
    [],
  );

  // Sync workspace key & subscribe to shared breakpoint store.
  useEffect(() => {
    if (cwd) debugBreakpointBus.setWorkspaceKey(cwd);
    setBreakpoints(debugBreakpointBus.getBreakpoints());
    return debugBreakpointBus.subscribeBreakpoints((list) => {
      setBreakpoints([...list]);
    });
  }, [cwd]);

  // Clear stopped marker when tile unmounts.
  useEffect(() => {
    return () => {
      debugBreakpointBus.clearStoppedForTile(id);
      void hooks.backend.debugStop(id).catch(() => {});
    };
  }, [id, hooks.backend]);

  // Load `.vscode/launch.json` + built-in presets whenever cwd or tile target changes.
  const loadConfigs = useCallback(async (dir: string) => {
    const clean = dir.trim();
    if (!clean) {
      setLaunchConfigs([]);
      return;
    }
    try {
      const res = await hooks.backend.debugLoadConfigs(clean, tile.activeFile);
      const all: DebugLaunchConfig[] = [];
      // If tile was opened with a specific test/program config (e.g. from Test Runner), put it first.
      if (tile.program && tile.adapterId) {
        all.push({
          name: tile.configName || `Debug ${fileBasename(tile.program)}`,
          adapterId: tile.adapterId,
          request: "launch",
          program: tile.program,
          ...(tile.args ? { args: tile.args } : {}),
          cwd: clean,
          source: "test",
        });
      }
      all.push(...res.launchJsonConfigs, ...res.presets);
      setLaunchConfigs(all);
      setWarnings([...res.warnings]);
      if (all.length > 0) {
        const match = all.find((c) => c.name === tile.configName) ?? all[0];
        setSelectedConfigName(match.name);
        setProgramOverride(tile.program || match.program);
      }
    } catch (err) {
      setLaunchConfigs(buildPresetLaunchConfigs(clean, tile.activeFile));
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [
    hooks.backend,
    tile.activeFile,
    tile.adapterId,
    tile.args,
    tile.configName,
    tile.program,
  ]);

  useEffect(() => {
    if (cwd) void loadConfigs(cwd);
  }, [cwd, loadConfigs]);

  const activeConfig = useMemo(() => {
    const found = launchConfigs.find((c) => c.name === selectedConfigName) ??
      launchConfigs[0];
    if (!found) return null;
    if (programOverride.trim() && programOverride.trim() !== found.program) {
      return { ...found, program: programOverride.trim() };
    }
    return found;
  }, [launchConfigs, selectedConfigName, programOverride]);

  // Load scopes + top-level variables for a selected stack frame.
  const loadFrameState = useCallback(async (frameId: number) => {
    setActiveFrameId(frameId);
    try {
      const sc = await hooks.backend.debugScopes(id, frameId);
      setScopes(sc);
      const nextExpanded: Record<number, readonly DapVariable[] | "loading"> =
        {};
      for (const scope of sc) {
        if (scope.variablesReference > 0 && !scope.expensive) {
          const vars = await hooks.backend
            .debugVariables(id, scope.variablesReference)
            .catch(() => []);
          nextExpanded[scope.variablesReference] = vars;
        }
      }
      setExpandedVars(nextExpanded);
    } catch {
      setScopes([]);
      setExpandedVars({});
    }
  }, [hooks.backend, id]);

  // Re-evaluate all watch expressions whenever paused or frame changes.
  const refreshWatches = useCallback((frameId?: number) => {
    if (!canStepDebugSession(phase)) return;
    setWatches((prev) => {
      if (prev.length === 0) return prev;
      void Promise.all(
        prev.map(async (w) => {
          try {
            const res = await hooks.backend.debugEvaluate(
              id,
              w.expression,
              frameId,
              "watch",
            );
            return {
              ...w,
              value: res.result,
              ...(res.type ? { type: res.type } : {}),
              error: undefined,
            };
          } catch (e) {
            return {
              ...w,
              value: undefined,
              error: e instanceof Error ? e.message : String(e),
            };
          }
        }),
      ).then((updated) => setWatches(updated));
      return prev;
    });
  }, [hooks.backend, id, phase]);

  // Subscribe to backend DAP events for this tile.
  useEffect(() => {
    return hooks.backend.onEvent((ev: DebugServiceEvent) => {
      if (ev.tileId !== id) return;

      if (ev.kind === "phase") {
        setPhase(ev.phase);
        if (ev.phase.kind === "stopped") {
          setActiveThreadId(ev.phase.threadId);
          if (ev.phase.sourcePath && ev.phase.line) {
            debugBreakpointBus.setStoppedLocation({
              tileId: id,
              filePath: ev.phase.sourcePath,
              line: ev.phase.line,
              ...(ev.phase.frameId !== undefined
                ? { frameId: ev.phase.frameId }
                : {}),
            });
          }
        } else if (ev.phase.kind !== "launching") {
          debugBreakpointBus.clearStoppedForTile(id);
        }
        return;
      }

      if (ev.kind === "stopped") {
        setActiveThreadId(ev.threadId);
        setFrames([...ev.frames]);
        void hooks.backend.debugThreads(id).then(setThreads).catch(() => {});
        const top = ev.frames[0];
        if (top) {
          void loadFrameState(top.id);
          if (top.source?.path) {
            debugBreakpointBus.setStoppedLocation({
              tileId: id,
              filePath: top.source.path,
              line: top.line,
              frameId: top.id,
            });
            hooks.onOpenFile(top.source.path, cwd || undefined, top.line);
          }
        }
        return;
      }

      if (ev.kind === "output") {
        const cat = ev.category === "stderr"
          ? "stderr"
          : ev.category === "stdout"
          ? "stdout"
          : "console";
        appendConsole(cat, ev.output);
        return;
      }

      if (ev.kind === "breakpoints") {
        debugBreakpointBus.update((cur) =>
          applyDapVerifiedBreakpoints(cur, ev.filePath, ev.breakpoints)
        );
        return;
      }

      if (ev.kind === "terminated") {
        debugBreakpointBus.clearStoppedForTile(id);
        setFrames([]);
        setScopes([]);
        setExpandedVars({});
        setActiveFrameId(undefined);
        if (ev.error) {
          setError(ev.error);
          appendConsole("error", `${ev.error}\n`);
        }
      }
    });
  }, [appendConsole, cwd, hooks, id, loadFrameState]);

  // Refresh watches whenever activeFrameId updates while stopped.
  useEffect(() => {
    if (phase.kind === "stopped" && activeFrameId !== undefined) {
      void refreshWatches(activeFrameId);
    }
  }, [phase.kind, activeFrameId, refreshWatches]);

  // Auto-scroll console when new output arrives.
  useEffect(() => {
    consoleEndRef.current?.scrollIntoView({ block: "end" });
  }, [consoleLog.length]);

  // Sync breakpoint changes to an active DAP session.
  const syncFileBreakpointsToAdapter = useCallback(
    async (filePath: string, list: readonly DebugBreakpoint[]) => {
      if (!isActiveDebugPhase(phase)) return;
      const dapBps = toDapSourceBreakpoints(list, filePath);
      await hooks.backend.debugSetBreakpoints(id, filePath, dapBps).catch(
        () => {},
      );
    },
    [hooks.backend, id, phase],
  );

  const startDebugging = useCallback(async () => {
    if (!cwd || !activeConfig) return;
    setError(null);
    setFrames([]);
    setScopes([]);
    setExpandedVars({});
    const grouped = groupEnabledBreakpointsByFile(
      debugBreakpointBus.getBreakpoints(),
    );
    const initialBreakpoints: Record<
      string,
      ReturnType<typeof toDapSourceBreakpoints>
    > = {};
    for (const [fp, bps] of grouped.entries()) {
      initialBreakpoints[fp] = bps;
    }

    hooks.onChange(id, {
      cwd,
      configName: activeConfig.name,
      adapterId: activeConfig.adapterId,
      program: activeConfig.program,
    });

    const res = await hooks.backend.debugStart({
      tileId: id,
      cwd,
      config: activeConfig,
      initialBreakpoints,
    });
    setPhase(res.phase);
    if (!res.ok && res.error) {
      setError(res.error);
      appendConsole("error", `${res.error}\n`);
    }
  }, [activeConfig, appendConsole, cwd, hooks, id]);

  // Auto-start once when opened from Test Runner with `autoStart: true`.
  useEffect(() => {
    if (
      tile.autoStart && !autoStartedRef.current && cwd && activeConfig &&
      phase.kind === "idle"
    ) {
      autoStartedRef.current = true;
      hooks.onChange(id, { autoStart: false });
      void startDebugging();
    }
  }, [
    activeConfig,
    cwd,
    hooks,
    id,
    phase.kind,
    startDebugging,
    tile.autoStart,
  ]);

  const stopDebugging = useCallback(async () => {
    await hooks.backend.debugStop(id).catch(() => {});
    debugBreakpointBus.clearStoppedForTile(id);
    setPhase(reduceDebugSession(phase, { type: "terminated" }));
  }, [hooks.backend, id, phase]);

  const restartDebugging = useCallback(async () => {
    await stopDebugging();
    await startDebugging();
  }, [startDebugging, stopDebugging]);

  const continueOrStart = useCallback(async () => {
    if (canStepDebugSession(phase)) {
      await hooks.backend.debugContinue(id, activeThreadId).catch((e) =>
        setError(e instanceof Error ? e.message : String(e))
      );
    } else if (!isActiveDebugPhase(phase)) {
      await startDebugging();
    }
  }, [activeThreadId, hooks.backend, id, phase, startDebugging]);

  const pauseSession = useCallback(async () => {
    if (!canPauseDebugSession(phase)) return;
    await hooks.backend.debugPause(id, activeThreadId).catch((e) =>
      setError(e instanceof Error ? e.message : String(e))
    );
  }, [activeThreadId, hooks.backend, id, phase]);

  const stepOver = useCallback(async () => {
    if (!canStepDebugSession(phase)) return;
    await hooks.backend.debugNext(id, activeThreadId).catch((e) =>
      setError(e instanceof Error ? e.message : String(e))
    );
  }, [activeThreadId, hooks.backend, id, phase]);

  const stepInto = useCallback(async () => {
    if (!canStepDebugSession(phase)) return;
    await hooks.backend.debugStepIn(id, activeThreadId).catch((e) =>
      setError(e instanceof Error ? e.message : String(e))
    );
  }, [activeThreadId, hooks.backend, id, phase]);

  const stepOut = useCallback(async () => {
    if (!canStepDebugSession(phase)) return;
    await hooks.backend.debugStepOut(id, activeThreadId).catch((e) =>
      setError(e instanceof Error ? e.message : String(e))
    );
  }, [activeThreadId, hooks.backend, id, phase]);

  // Standard debugger F-key shortcuts when this tile is active.
  useEffect(() => {
    if (!props.toolbarActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F5" && e.shiftKey) {
        e.preventDefault();
        void stopDebugging();
      } else if (e.key === "F5") {
        e.preventDefault();
        void continueOrStart();
      } else if (e.key === "F6") {
        e.preventDefault();
        void pauseSession();
      } else if (e.key === "F10") {
        e.preventDefault();
        void stepOver();
      } else if (e.key === "F11" && e.shiftKey) {
        e.preventDefault();
        void stepOut();
      } else if (e.key === "F11") {
        e.preventDefault();
        void stepInto();
      }
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => globalThis.removeEventListener("keydown", onKeyDown);
  }, [
    continueOrStart,
    pauseSession,
    props.toolbarActive,
    stepInto,
    stepOut,
    stepOver,
    stopDebugging,
  ]);

  const selectFrame = (frame: DapStackFrame) => {
    setPhase((prev) =>
      reduceDebugSession(prev, {
        type: "selectFrame",
        frameId: frame.id,
        ...(frame.source?.path ? { sourcePath: frame.source.path } : {}),
        line: frame.line,
      })
    );
    void loadFrameState(frame.id);
    if (frame.source?.path) {
      debugBreakpointBus.setStoppedLocation({
        tileId: id,
        filePath: frame.source.path,
        line: frame.line,
        frameId: frame.id,
      });
      hooks.onOpenFile(frame.source.path, cwd || undefined, frame.line);
    }
  };

  const toggleExpandVariable = async (variablesReference: number) => {
    if (expandedVars[variablesReference] !== undefined) {
      setExpandedVars((prev) => {
        const next = { ...prev };
        delete next[variablesReference];
        return next;
      });
      return;
    }
    setExpandedVars((prev) => ({ ...prev, [variablesReference]: "loading" }));
    try {
      const children = await hooks.backend.debugVariables(
        id,
        variablesReference,
      );
      setExpandedVars((prev) => ({ ...prev, [variablesReference]: children }));
    } catch {
      setExpandedVars((prev) => ({ ...prev, [variablesReference]: [] }));
    }
  };

  const addWatch = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    const expr = watchInput.trim();
    if (!expr) return;
    setWatchInput("");
    const entryId = `w-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let nextEntry: WatchEntry = { id: entryId, expression: expr };
    if (canStepDebugSession(phase)) {
      try {
        const res = await hooks.backend.debugEvaluate(
          id,
          expr,
          activeFrameId,
          "watch",
        );
        nextEntry = {
          ...nextEntry,
          value: res.result,
          ...(res.type ? { type: res.type } : {}),
        };
      } catch (err) {
        nextEntry = {
          ...nextEntry,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    setWatches((prev) => [...prev, nextEntry]);
  };

  const submitRepl = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    const expr = replInput.trim();
    if (!expr) return;
    setReplInput("");
    setReplHistory((prev) => [expr, ...prev.slice(0, 49)]);
    setReplHistIdx(-1);
    appendConsole("eval-in", `> ${expr}\n`);
    if (!isActiveDebugPhase(phase)) {
      appendConsole(
        "error",
        "Start a debug session to evaluate expressions.\n",
      );
      return;
    }
    try {
      const res = await hooks.backend.debugEvaluate(
        id,
        expr,
        activeFrameId,
        "repl",
      );
      appendConsole(
        "eval-out",
        `${res.result}${res.type ? ` (${res.type})` : ""}\n`,
      );
    } catch (err) {
      appendConsole(
        "error",
        `${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  };

  const applyCwd = (nextCwd: string) => {
    const clean = nextCwd.trim();
    setCwd(clean);
    if (clean) {
      setPromptOpen(false);
      rememberStoredFolder(LAST_DEBUG_FOLDER_KEY, clean);
    }
    hooks.onChange(id, { cwd: clean || undefined });
  };

  const badge = phaseBadge(phase);
  const stepping = canStepDebugSession(phase);
  const running = canPauseDebugSession(phase);
  const active = isActiveDebugPhase(phase);

  return (
    <div class="debug-tile" data-testid="debug-tile">
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="debug-toolbar" data-testid="debug-toolbar">
          <select
            class="debug-config-select"
            data-testid="debug-config-select"
            aria-label="Launch configuration"
            value={selectedConfigName}
            onChange={(e) => {
              const name = (e.target as HTMLSelectElement).value;
              setSelectedConfigName(name);
              const cfg = launchConfigs.find((c) => c.name === name);
              if (cfg) {
                setProgramOverride(cfg.program);
                hooks.onChange(id, {
                  configName: cfg.name,
                  adapterId: cfg.adapterId,
                  program: cfg.program,
                });
              }
            }}
          >
            {launchConfigs.map((cfg) => (
              <option key={`${cfg.source}:${cfg.name}`} value={cfg.name}>
                {cfg.source === "launch.json" ? "⚙ " : ""}
                {cfg.name}
              </option>
            ))}
          </select>

          <div class="debug-controls" role="group" aria-label="Debug controls">
            <button
              type="button"
              class="debug-btn is-primary"
              data-testid="debug-btn-start-continue"
              title={stepping ? "Continue (F5)" : "Start Debugging (F5)"}
              disabled={!activeConfig || (active && !stepping)}
              onClick={() => void continueOrStart()}
            >
              {stepping ? "▶ Continue" : "▶ Start"}
            </button>
            <button
              type="button"
              class="debug-btn"
              data-testid="debug-btn-pause"
              title="Pause (F6)"
              disabled={!running}
              onClick={() => void pauseSession()}
            >
              ⏸
            </button>
            <button
              type="button"
              class="debug-btn"
              data-testid="debug-btn-step-over"
              title="Step Over (F10)"
              disabled={!stepping}
              onClick={() => void stepOver()}
            >
              ⤵ Over
            </button>
            <button
              type="button"
              class="debug-btn"
              data-testid="debug-btn-step-in"
              title="Step Into (F11)"
              disabled={!stepping}
              onClick={() => void stepInto()}
            >
              ↓ In
            </button>
            <button
              type="button"
              class="debug-btn"
              data-testid="debug-btn-step-out"
              title="Step Out (Shift+F11)"
              disabled={!stepping}
              onClick={() => void stepOut()}
            >
              ↑ Out
            </button>
            <button
              type="button"
              class="debug-btn"
              data-testid="debug-btn-restart"
              title="Restart Session"
              disabled={!active}
              onClick={() => void restartDebugging()}
            >
              ↻
            </button>
            <button
              type="button"
              class="debug-btn is-danger"
              data-testid="debug-btn-stop"
              title="Stop (Shift+F5)"
              disabled={!active}
              onClick={() => void stopDebugging()}
            >
              ■ Stop
            </button>
          </div>

          <span
            class={`debug-phase-pill ${badge.cls}`}
            data-testid="debug-phase"
          >
            {badge.text}
          </span>

          <button
            type="button"
            class="debug-btn"
            title={cwd || "Choose workspace folder"}
            onClick={() => setPromptOpen(true)}
          >
            📁 {cwd ? fileBasename(cwd) : "Folder"}
          </button>
        </div>
      </TileToolbarPortal>

      {/* Program target quick-edit bar */}
      <div class="debug-target-bar">
        <label class="debug-target-label" for={`debug-prog-${id}`}>
          Target
        </label>
        <input
          id={`debug-prog-${id}`}
          type="text"
          class="debug-target-input"
          value={programOverride}
          placeholder="Path to script or binary to debug…"
          onInput={(e) =>
            setProgramOverride((e.target as HTMLInputElement).value)}
        />
        <button
          type="button"
          class="debug-btn debug-btn-xs"
          title="Reload .vscode/launch.json"
          onClick={() => cwd && void loadConfigs(cwd)}
        >
          Reload
        </button>
      </div>

      {error && (
        <div class="debug-banner is-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            class="debug-btn debug-btn-xs"
            onClick={() => setError(null)}
          >
            ✕
          </button>
        </div>
      )}

      {warnings.length > 0 && (
        <div class="debug-banner is-warn">
          {warnings[0]}
        </div>
      )}

      {/* Main split debugger panels */}
      <div class="debug-panels">
        <div class="debug-col-left">
          {/* Call Stack */}
          <section class="debug-panel" aria-label="Call Stack">
            <header class="debug-panel-head">
              <span>Call Stack</span>
              {threads.length > 1 && (
                <select
                  class="debug-thread-select"
                  value={String(activeThreadId)}
                  onChange={(e) => {
                    const tid = Number((e.target as HTMLSelectElement).value);
                    setActiveThreadId(tid);
                    void hooks.backend.debugStackTrace(id, tid).then(setFrames)
                      .catch(() => {});
                  }}
                >
                  {threads.map((t) => (
                    <option key={t.id} value={String(t.id)}>
                      {t.name} (#{t.id})
                    </option>
                  ))}
                </select>
              )}
            </header>
            <div class="debug-panel-body" data-testid="debug-call-stack">
              {frames.length === 0
                ? (
                  <div class="debug-empty">
                    {active ? "Running…" : "Not paused"}
                  </div>
                )
                : (
                  frames.map((frame) => {
                    const selected = frame.id === activeFrameId;
                    const srcName = frame.source?.name ||
                      (frame.source?.path
                        ? fileBasename(frame.source.path)
                        : "<anonymous>");
                    return (
                      <button
                        key={frame.id}
                        type="button"
                        class={`debug-frame-row${
                          selected ? " is-selected" : ""
                        }`}
                        onClick={() => selectFrame(frame)}
                      >
                        <span class="debug-frame-name">{frame.name}</span>
                        <span class="debug-frame-loc">
                          {srcName}:{frame.line}
                        </span>
                      </button>
                    );
                  })
                )}
            </div>
          </section>

          {/* Breakpoints */}
          <section class="debug-panel" aria-label="Breakpoints">
            <header class="debug-panel-head">
              <span>Breakpoints ({breakpoints.length})</span>
              {breakpoints.length > 0 && (
                <button
                  type="button"
                  class="debug-btn debug-btn-xs"
                  onClick={() => {
                    const affectedFiles = new Set(
                      breakpoints.map((b) => b.filePath),
                    );
                    debugBreakpointBus.setBreakpoints([]);
                    for (const fp of affectedFiles) {
                      void syncFileBreakpointsToAdapter(fp, []);
                    }
                  }}
                >
                  Clear
                </button>
              )}
            </header>
            <div class="debug-panel-body" data-testid="debug-breakpoints">
              {breakpoints.length === 0
                ? (
                  <div class="debug-empty">
                    Click any line number in the Editor gutter to toggle a
                    breakpoint.
                  </div>
                )
                : (
                  breakpoints.map((bp) => {
                    const editing = editingBpId === bp.id;
                    return (
                      <div key={bp.id} class="debug-bp-wrap">
                        <div class="debug-bp-row">
                          <input
                            type="checkbox"
                            checked={bp.enabled}
                            aria-label={`Toggle breakpoint at ${bp.filePath}:${bp.line}`}
                            onChange={(e) => {
                              const checked =
                                (e.target as HTMLInputElement).checked;
                              const next = debugBreakpointBus.update((cur) =>
                                setBreakpointEnabled(cur, bp.id, checked)
                              );
                              void syncFileBreakpointsToAdapter(
                                bp.filePath,
                                next,
                              );
                            }}
                          />
                          <span
                            class={`debug-bp-dot${
                              !bp.enabled
                                ? " is-disabled"
                                : bp.verified === false
                                ? " is-unverified"
                                : ""
                            }`}
                            title={bp.message ||
                              (bp.verified === false
                                ? "Unverified breakpoint"
                                : "Breakpoint")}
                          />
                          <button
                            type="button"
                            class="debug-bp-loc"
                            title={`${bp.filePath}:${bp.line}`}
                            onClick={() =>
                              hooks.onOpenFile(
                                bp.filePath,
                                cwd || undefined,
                                bp.line,
                              )}
                          >
                            {fileBasename(bp.filePath)}:{bp.line}
                          </button>
                          {bp.condition && (
                            <span
                              class="debug-bp-tag"
                              title={`Condition: ${bp.condition}`}
                            >
                              ? {bp.condition}
                            </span>
                          )}
                          {bp.logMessage && (
                            <span
                              class="debug-bp-tag is-log"
                              title={`Logpoint: ${bp.logMessage}`}
                            >
                              log
                            </span>
                          )}
                          <button
                            type="button"
                            class="debug-btn debug-btn-xs"
                            title="Edit condition / logpoint"
                            onClick={() => {
                              if (editing) {
                                setEditingBpId(null);
                              } else {
                                setEditingBpId(bp.id);
                                setBpCondDraft(bp.condition ?? "");
                                setBpLogDraft(bp.logMessage ?? "");
                              }
                            }}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            class="debug-btn debug-btn-xs"
                            title="Remove breakpoint"
                            onClick={() => {
                              const next = debugBreakpointBus.update((cur) =>
                                removeBreakpoint(cur, bp.id)
                              );
                              void syncFileBreakpointsToAdapter(
                                bp.filePath,
                                next,
                              );
                            }}
                          >
                            ✕
                          </button>
                        </div>
                        {editing && (
                          <form
                            class="debug-bp-edit"
                            onSubmit={(e) => {
                              e.preventDefault();
                              let next = debugBreakpointBus.update((cur) =>
                                updateBreakpointCondition(
                                  cur,
                                  bp.id,
                                  bpCondDraft,
                                )
                              );
                              next = debugBreakpointBus.update((cur) =>
                                updateBreakpointLogMessage(
                                  cur,
                                  bp.id,
                                  bpLogDraft,
                                )
                              );
                              setEditingBpId(null);
                              void syncFileBreakpointsToAdapter(
                                bp.filePath,
                                next,
                              );
                            }}
                          >
                            <input
                              type="text"
                              class="debug-input-sm"
                              placeholder="Condition (e.g. count > 5)"
                              value={bpCondDraft}
                              onInput={(e) =>
                                setBpCondDraft(
                                  (e.target as HTMLInputElement).value,
                                )}
                            />
                            <input
                              type="text"
                              class="debug-input-sm"
                              placeholder="Logpoint message (e.g. Hit {count})"
                              value={bpLogDraft}
                              onInput={(e) =>
                                setBpLogDraft(
                                  (e.target as HTMLInputElement).value,
                                )}
                            />
                            <button
                              type="submit"
                              class="debug-btn debug-btn-xs"
                            >
                              Save
                            </button>
                          </form>
                        )}
                      </div>
                    );
                  })
                )}
            </div>
          </section>
        </div>

        <div class="debug-col-right">
          {/* Scopes & Variables */}
          <section class="debug-panel" aria-label="Scopes and Variables">
            <header class="debug-panel-head">
              <span>Scopes &amp; Variables</span>
            </header>
            <div class="debug-panel-body" data-testid="debug-variables">
              {scopes.length === 0
                ? (
                  <div class="debug-empty">
                    {stepping
                      ? "No scopes available"
                      : "Pause to inspect variables"}
                  </div>
                )
                : (
                  scopes.map((scope) => {
                    const vars = expandedVars[scope.variablesReference];
                    const isOpen = vars !== undefined;
                    return (
                      <div
                        key={`${scope.name}-${scope.variablesReference}`}
                        class="debug-scope-group"
                      >
                        <button
                          type="button"
                          class="debug-scope-head"
                          onClick={() =>
                            void toggleExpandVariable(scope.variablesReference)}
                        >
                          <span>{isOpen ? "▾" : "▸"}</span>
                          <span>{scope.name}</span>
                        </button>
                        {isOpen && (
                          vars === "loading"
                            ? <div class="debug-muted">Loading…</div>
                            : (
                              <VariableTreeRows
                                tileId={id}
                                backend={hooks.backend}
                                variables={vars}
                                depth={0}
                                expanded={expandedVars}
                                onToggleExpand={(ref) =>
                                  void toggleExpandVariable(ref)}
                              />
                            )
                        )}
                      </div>
                    );
                  })
                )}
            </div>
          </section>

          {/* Watch */}
          <section class="debug-panel" aria-label="Watch">
            <header class="debug-panel-head">
              <span>Watch</span>
              {watches.length > 0 && stepping && (
                <button
                  type="button"
                  class="debug-btn debug-btn-xs"
                  onClick={() => void refreshWatches(activeFrameId)}
                >
                  ↻
                </button>
              )}
            </header>
            <div class="debug-panel-body" data-testid="debug-watch">
              <form class="debug-watch-form" onSubmit={(e) => void addWatch(e)}>
                <input
                  type="text"
                  class="debug-input-sm"
                  placeholder="Add watch expression…"
                  value={watchInput}
                  onInput={(e) =>
                    setWatchInput((e.target as HTMLInputElement).value)}
                />
                <button type="submit" class="debug-btn debug-btn-xs">+</button>
              </form>
              {watches.map((w) => (
                <div key={w.id} class="debug-watch-row">
                  <span class="debug-var-name">{w.expression}</span>
                  <span class="debug-var-eq">=</span>
                  <span
                    class={`debug-var-val${w.error ? " is-error" : ""}`}
                    title={w.error || w.value || "not available"}
                  >
                    {w.error ? w.error : (w.value ?? "<not available>")}
                  </span>
                  <button
                    type="button"
                    class="debug-btn debug-btn-xs"
                    aria-label={`Remove watch ${w.expression}`}
                    onClick={() =>
                      setWatches((prev) => prev.filter((x) => x.id !== w.id))}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Debug Console REPL */}
      <section class="debug-console" aria-label="Debug Console">
        <header class="debug-panel-head">
          <span>Debug Console</span>
          {consoleLog.length > 0 && (
            <button
              type="button"
              class="debug-btn debug-btn-xs"
              onClick={() => setConsoleLog([])}
            >
              Clear
            </button>
          )}
        </header>
        <div class="debug-console-log" data-testid="debug-console-log">
          {consoleLog.length === 0
            ? (
              <div class="debug-empty">
                Output and REPL evaluations appear here.
              </div>
            )
            : (
              consoleLog.map((entry) => (
                <pre
                  key={entry.id}
                  class={`debug-console-line is-${entry.category}`}
                >
                  {entry.text}
                </pre>
              ))
            )}
          <div ref={consoleEndRef} />
        </div>
        <form class="debug-repl-form" onSubmit={(e) => void submitRepl(e)}>
          <span class="debug-repl-prompt">&gt;</span>
          <input
            type="text"
            class="debug-repl-input"
            data-testid="debug-repl-input"
            placeholder="Evaluate expression in active frame…"
            value={replInput}
            onInput={(e) => setReplInput((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" && replHistory.length > 0) {
                e.preventDefault();
                const nextIdx = Math.min(
                  replHistIdx + 1,
                  replHistory.length - 1,
                );
                setReplHistIdx(nextIdx);
                setReplInput(replHistory[nextIdx]);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (replHistIdx <= 0) {
                  setReplHistIdx(-1);
                  setReplInput("");
                } else {
                  const nextIdx = replHistIdx - 1;
                  setReplHistIdx(nextIdx);
                  setReplInput(replHistory[nextIdx]);
                }
              }
            }}
          />
          <button type="submit" class="debug-btn debug-btn-xs">Eval</button>
        </form>
      </section>

      {promptOpen && (
        <FolderPromptModal
          testid="debug-folder-prompt"
          title="Open Workspace in Debugger"
          description="Select a project folder to load .vscode/launch.json and debug configurations."
          placeholder="/path/to/project"
          initialPath={cwd || readStoredFolder(LAST_DEBUG_FOLDER_KEY) || ""}
          pickFolder={hooks.pickFolder}
          onSelect={(dir) => applyCwd(dir)}
          onDismiss={() => setPromptOpen(false)}
        />
      )}
    </div>
  );
}
