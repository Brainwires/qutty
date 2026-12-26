import {
  assertEquals,
  assertExists,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  canPauseDebugSession,
  canStepDebugSession,
  DapFrameDecoder,
  DapFrameError,
  type DapMessage,
  type DebugSessionPhase,
  encodeDapMessage,
  INITIAL_DEBUG_PHASE,
  isActiveDebugPhase,
  reduceDebugSession,
} from "../lib/debug/dap-protocol.ts";
import {
  ALL_DEBUG_ADAPTER_IDS,
  buildDapLaunchArguments,
  buildPresetLaunchConfigs,
  buildTestDebugConfig,
  DEBUG_ADAPTER_PROFILES,
  debugTitle,
  expandLaunchVariables,
  parseLaunchJson,
  sanitizeDebugTile,
  stripJsoncCommentsAndTrailingCommas,
} from "../lib/debug/launch-config.ts";
import {
  applyDapVerifiedBreakpoints,
  breakpointsForFile,
  DebugBreakpointBus,
  groupEnabledBreakpointsByFile,
  loadWorkspaceBreakpoints,
  removeBreakpoint,
  saveWorkspaceBreakpoints,
  setBreakpointEnabled,
  type StorageLike,
  toDapSourceBreakpoints,
  toggleBreakpoint,
  updateBreakpointCondition,
  updateBreakpointLogMessage,
} from "../lib/debug/breakpoints.ts";
import {
  createDemoDebugBackend,
  type DebugServiceEvent,
} from "../lib/debug/client.ts";
import { DebugService } from "../desktop/debug.ts";
import { initialState, isShellTile, reduce } from "../lib/workspace/store.ts";
import {
  movedTileOf,
  planRestore,
  relaunchSnapshot,
  snapshotOf,
} from "../lib/workspace/session.ts";
import { activeTileKind, plusLabel } from "../lib/launcher.ts";

// ── 1. DAP Content-Length framing ───────────────────────────────────────────

Deno.test("DAP Content-Length framing decodes 1-byte and arbitrary UTF-8 chunks cleanly", () => {
  const m1: DapMessage = {
    seq: 1,
    type: "request",
    command: "initialize",
    arguments: { clientID: "qutty", label: "héllo 🚀 日本語" },
  };
  const m2: DapMessage = {
    seq: 2,
    type: "event",
    event: "output",
    body: { category: "stdout", output: "line 1\r\nline 2\n" },
  };
  const m3: DapMessage = {
    seq: 3,
    type: "response",
    request_seq: 1,
    success: true,
    command: "initialize",
    body: { supportsConfigurationDoneRequest: true },
  };

  const b1 = encodeDapMessage(m1);
  const b2 = encodeDapMessage(m2);
  const b3 = encodeDapMessage(m3);
  const combined = new Uint8Array(
    b1.byteLength + b2.byteLength + b3.byteLength,
  );
  combined.set(b1, 0);
  combined.set(b2, b1.byteLength);
  combined.set(b3, b1.byteLength + b2.byteLength);

  // Feed strictly 1 byte at a time
  const decoder1 = new DapFrameDecoder();
  const out1: DapMessage[] = [];
  for (let i = 0; i < combined.byteLength; i++) {
    out1.push(...decoder1.push(combined.subarray(i, i + 1)));
  }
  assertEquals(out1, [m1, m2, m3]);
  assertEquals(decoder1.bufferedBytes, 0);

  // Feed pseudo-random chunk sizes (deterministic PRNG)
  const decoderRand = new DapFrameDecoder();
  const outRand: DapMessage[] = [];
  let offset = 0;
  let seed = 42;
  while (offset < combined.byteLength) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const size = (seed % 17) + 1;
    outRand.push(...decoderRand.push(combined.subarray(offset, offset + size)));
    offset += size;
  }
  assertEquals(outRand, [m1, m2, m3]);
  assertEquals(decoderRand.bufferedBytes, 0);
});

Deno.test("DapFrameDecoder rejects malformed and oversized headers/bodies", () => {
  const enc = new TextEncoder();

  // Missing Content-Length
  const d1 = new DapFrameDecoder();
  const e1 = assertThrows(
    () => d1.push(enc.encode("X-Other: 123\r\n\r\n{}")),
    DapFrameError,
  );
  assertEquals(e1.code, "missing-content-length");

  // Invalid / negative Content-Length
  const d2 = new DapFrameDecoder();
  const e2 = assertThrows(
    () => d2.push(enc.encode("Content-Length: -5\r\n\r\n")),
    DapFrameError,
  );
  assertEquals(e2.code, "invalid-content-length");

  // Oversized header without separator
  const d3 = new DapFrameDecoder({ maxHeaderBytes: 32 });
  const e3 = assertThrows(
    () => d3.push(enc.encode("X-Padding: " + "a".repeat(64))),
    DapFrameError,
  );
  assertEquals(e3.code, "header-too-large");
  assertEquals(d3.bufferedBytes, 0);

  // Oversized body declared in Content-Length
  const d4 = new DapFrameDecoder({ maxBodyBytes: 64 });
  const e4 = assertThrows(
    () => d4.push(enc.encode("Content-Length: 9999\r\n\r\n{}")),
    DapFrameError,
  );
  assertEquals(e4.code, "body-too-large");
  assertEquals(d4.bufferedBytes, 0);

  // Malformed JSON payload
  const d5 = new DapFrameDecoder();
  const badJson = "{not valid json";
  const e5 = assertThrows(
    () =>
      d5.push(
        enc.encode(`Content-Length: ${badJson.length}\r\n\r\n${badJson}`),
      ),
    DapFrameError,
  );
  assertEquals(e5.code, "invalid-json");

  // Valid JSON that isn't a DAP message
  const d6 = new DapFrameDecoder();
  const notDap = JSON.stringify({ hello: "world" });
  const e6 = assertThrows(
    () =>
      d6.push(enc.encode(`Content-Length: ${notDap.length}\r\n\r\n${notDap}`)),
    DapFrameError,
  );
  assertEquals(e6.code, "invalid-message");
});

// ── 2. DebugSessionPhase discriminated-union transitions ────────────────────

Deno.test("reduceDebugSession drives idle -> launching -> running -> stopped -> running -> terminated", () => {
  let phase: DebugSessionPhase = INITIAL_DEBUG_PHASE;
  assertEquals(phase.kind, "idle");
  assertEquals(isActiveDebugPhase(phase), false);
  assertEquals(canStepDebugSession(phase), false);
  assertEquals(canPauseDebugSession(phase), false);

  phase = reduceDebugSession(phase, {
    type: "launch",
    adapterId: "deno",
    program: "/repo/main.ts",
  });
  assertEquals(phase, {
    kind: "launching",
    adapterId: "deno",
    program: "/repo/main.ts",
  });
  assertEquals(isActiveDebugPhase(phase), true);

  phase = reduceDebugSession(phase, { type: "configured", threadId: 1 });
  assertEquals(phase, {
    kind: "running",
    adapterId: "deno",
    program: "/repo/main.ts",
    threadId: 1,
  });
  assertEquals(canPauseDebugSession(phase), true);
  assertEquals(canStepDebugSession(phase), false);

  phase = reduceDebugSession(phase, {
    type: "stopped",
    threadId: 1,
    reason: "breakpoint",
    frameId: 10,
    sourcePath: "/repo/main.ts",
    line: 24,
  });
  assertEquals(phase, {
    kind: "stopped",
    adapterId: "deno",
    program: "/repo/main.ts",
    threadId: 1,
    reason: "breakpoint",
    frameId: 10,
    sourcePath: "/repo/main.ts",
    line: 24,
  });
  assertEquals(canStepDebugSession(phase), true);
  assertEquals(canPauseDebugSession(phase), false);

  phase = reduceDebugSession(phase, {
    type: "selectFrame",
    frameId: 11,
    sourcePath: "/repo/helper.ts",
    line: 8,
  });
  assertEquals(phase.kind, "stopped");
  if (phase.kind === "stopped") {
    assertEquals(phase.frameId, 11);
    assertEquals(phase.sourcePath, "/repo/helper.ts");
    assertEquals(phase.line, 8);
  }

  phase = reduceDebugSession(phase, { type: "continued", threadId: 1 });
  assertEquals(phase.kind, "running");

  phase = reduceDebugSession(phase, { type: "terminated", exitCode: 0 });
  assertEquals(phase, { kind: "terminated", exitCode: 0 });
  assertEquals(isActiveDebugPhase(phase), false);

  phase = reduceDebugSession(phase, { type: "reset" });
  assertEquals(phase, { kind: "idle" });
});

// ── 3. .vscode/launch.json JSONC parser & adapter profiles ──────────────────

Deno.test("parseLaunchJson strips JSONC comments & trailing commas and expands variables safely", () => {
  const jsonc = `{
    // Top-level comment
    "version": "0.2.0",
    "configurations": [
      /* Multi-line
         comment */
      {
        "name": "Debug \${workspaceFolderBasename}",
        "type": "pwa-node",
        "request": "launch",
        "program": "\${workspaceFolder}/src/app.ts",
        "args": ["--url", "https://example.com//not-a-comment", "\${relativeFile}",],
        "cwd": "\${workspaceFolder}",
        "env": {
          "API_URL": "http://localhost:8000/*keep*/",
        },
        "stopOnEntry": true,
      },
      {
        "name": "Python API",
        "type": "debugpy",
        "request": "launch",
        "program": "\${file}",
      },
      {
        "name": "Unsupported Adapter",
        "type": "mystery-lang",
        "request": "launch",
        "program": "\${workspaceFolder}/x",
      },
    ],
  }`;

  const stripped = stripJsoncCommentsAndTrailingCommas(jsonc);
  assertStringIncludes(stripped, "https://example.com//not-a-comment");
  assertStringIncludes(stripped, "http://localhost:8000/*keep*/");

  const parsed = parseLaunchJson(jsonc, {
    workspaceFolder: "/Users/dev/my-app",
    file: "/Users/dev/my-app/src/index.py",
  });

  assertEquals(parsed.configurations.length, 2);
  assertEquals(parsed.warnings.length, 1);
  assertStringIncludes(parsed.warnings[0], "mystery-lang");

  const nodeCfg = parsed.configurations[0];
  assertEquals(nodeCfg.name, "Debug my-app");
  assertEquals(nodeCfg.adapterId, "node");
  assertEquals(nodeCfg.program, "/Users/dev/my-app/src/app.ts");
  assertEquals(nodeCfg.args, [
    "--url",
    "https://example.com//not-a-comment",
    "src/index.py",
  ]);
  assertEquals(nodeCfg.env, { API_URL: "http://localhost:8000/*keep*/" });
  assertEquals(nodeCfg.stopOnEntry, true);

  const pyCfg = parsed.configurations[1];
  assertEquals(pyCfg.adapterId, "python");
  assertEquals(pyCfg.program, "/Users/dev/my-app/src/index.py");

  assertEquals(
    expandLaunchVariables("${fileDirname}/${fileBasename}", {
      workspaceFolder: "/repo",
      file: "/repo/pkg/main.go",
    }),
    "/repo/pkg/main.go",
  );
});

Deno.test("built-in adapter profiles use explicit argv arrays and generate safe launch configs", () => {
  for (const id of ALL_DEBUG_ADAPTER_IDS) {
    const profile = DEBUG_ADAPTER_PROFILES[id];
    assertExists(profile);
    assertEquals(profile.commandCandidates.length > 0, true);
    for (const cand of profile.commandCandidates) {
      // No shell meta-characters in program name
      assertEquals(/[;&|`$]/.test(cand.program), false);
      assertEquals(Array.isArray(cand.args), true);
    }
  }

  // Verify Go uses loopback TCP `dlv dap` and Python uses `python3 -m debugpy.adapter`
  assertEquals(DEBUG_ADAPTER_PROFILES.python.commandCandidates[0].args, [
    "-m",
    "debugpy.adapter",
  ]);
  assertEquals(DEBUG_ADAPTER_PROFILES.go.commandCandidates[0].program, "dlv");
  assertEquals(DEBUG_ADAPTER_PROFILES.go.commandCandidates[0].transport, "tcp");
  assertEquals(
    DEBUG_ADAPTER_PROFILES.lldb.commandCandidates[0].program,
    "lldb-dap",
  );

  const presets = buildPresetLaunchConfigs("/repo", "/repo/src/mod.ts");
  assertEquals(presets.length, 5);
  assertEquals(presets[0].adapterId, "deno");
  assertEquals(presets[0].program, "/repo/src/mod.ts");

  const launchArgs = buildDapLaunchArguments(presets[0], "/repo");
  assertEquals(launchArgs.program, "/repo/src/mod.ts");
  assertEquals(launchArgs.cwd, "/repo");
  assertEquals(launchArgs.runtimeExecutable, "deno");

  const testCfg = buildTestDebugConfig({
    cwd: "/repo",
    framework: "deno",
    file: "tests/math_test.ts",
    filter: "adds numbers",
  });
  assertEquals(testCfg.adapterId, "deno");
  assertEquals(testCfg.program, "/repo/tests/math_test.ts");
  assertEquals(testCfg.args, [
    "test",
    "--allow-all",
    "--filter",
    "adds numbers",
    "/repo/tests/math_test.ts",
  ]);

  const sanitized = sanitizeDebugTile({
    cwd: "/repo",
    configName: "Launch API",
    adapterId: "go",
    program: "/repo/cmd/api",
  });
  assertExists(sanitized);
  assertEquals(debugTitle(sanitized), "Debug · Launch API");
  assertEquals(debugTitle({}), "Debugger");
});

// ── 4. Breakpoint store, persistence & DAP mapping ──────────────────────────

Deno.test("breakpoint store toggles, persists, maps conditions/logpoints, and syncs via bus", () => {
  const mem = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
  };

  let bps = toggleBreakpoint([], "/repo/src/app.ts", 14);
  bps = toggleBreakpoint(bps, "/repo/src/app.ts", 28);
  bps = toggleBreakpoint(bps, "/repo/src/other.ts", 5);
  assertEquals(bps.length, 3);

  const bp14 = bps.find((b) => b.line === 14)!;
  bps = updateBreakpointCondition(bps, bp14.id, "count > 3");
  const bp28 = bps.find((b) => b.line === 28)!;
  bps = updateBreakpointLogMessage(bps, bp28.id, "value={x}");
  const bpOther = bps.find((b) => b.filePath === "/repo/src/other.ts")!;
  bps = setBreakpointEnabled(bps, bpOther.id, false);

  // Persist & reload
  saveWorkspaceBreakpoints("/repo", bps, storage);
  const loaded = loadWorkspaceBreakpoints("/repo", storage);
  assertEquals(loaded.length, 3);
  assertEquals(breakpointsForFile(loaded, "/repo/src/app.ts").length, 2);

  // Map to DAP SourceBreakpoint[] (only enabled breakpoints)
  const dapApp = toDapSourceBreakpoints(loaded, "/repo/src/app.ts");
  assertEquals(dapApp, [
    { line: 14, condition: "count > 3" },
    { line: 28, logMessage: "value={x}" },
  ]);
  assertEquals(toDapSourceBreakpoints(loaded, "/repo/src/other.ts"), []);

  const grouped = groupEnabledBreakpointsByFile(loaded);
  assertEquals(grouped.size, 1);
  assertEquals(grouped.get("/repo/src/app.ts")?.length, 2);

  // Apply DAP verified response
  const verified = applyDapVerifiedBreakpoints(loaded, "/repo/src/app.ts", [
    { id: 1, verified: true, line: 14 },
    { id: 2, verified: false, message: "No executable code at line 28" },
  ]);
  assertEquals(verified.find((b) => b.line === 14)?.verified, true);
  assertEquals(
    verified.find((b) => b.line === 28)?.message,
    "No executable code at line 28",
  );

  // Toggle off & remove
  const afterToggleOff = toggleBreakpoint(verified, "/repo/src/app.ts", 14);
  assertEquals(afterToggleOff.length, 2);
  const afterRemove = removeBreakpoint(afterToggleOff, bp28.id);
  assertEquals(afterRemove.length, 1);

  // Bus notifications (isolated in-memory storage so repeated runs are deterministic)
  const busMem = new Map<string, string>();
  const bus = new DebugBreakpointBus({
    getItem: (k) => busMem.get(k) ?? null,
    setItem: (k, v) => {
      busMem.set(k, v);
    },
  });
  let notified = 0;
  const unsub = bus.subscribeBreakpoints(() => notified++);
  bus.toggle("/repo/foo.ts", 10);
  assertEquals(bus.getBreakpoints().length, 1);
  assertEquals(notified, 1);
  bus.setStoppedLocation({
    tileId: "t1",
    filePath: "/repo/foo.ts",
    line: 10,
    frameId: 1,
  });
  assertEquals(bus.getStoppedLocation()?.line, 10);
  bus.clearStoppedForTile("t1");
  assertEquals(bus.getStoppedLocation(), null);
  unsub();
});

// ── 5. Workspace store, session snapshot & launcher integration ─────────────

Deno.test("workspace store, session snapshot, and launcher support debug tiles cleanly", () => {
  let state = initialState();
  state = reduce(state, {
    type: "add",
    id: "t1",
    now: 1000,
    debug: { cwd: "/repo", configName: "Deno Main", adapterId: "deno" },
  });
  assertEquals(state.terminals.length, 1);
  const entry = state.terminals[0];
  assertEquals(entry.title, "Debug · Deno Main");
  assertEquals(isShellTile(entry), false);
  assertEquals(activeTileKind(entry), "debug");
  assertEquals(plusLabel(undefined, entry), "New debugger");

  state = reduce(state, {
    type: "updateDebug",
    id: "t1",
    patch: { configName: "Updated Config" },
  });
  assertEquals(state.terminals[0].title, "Debug · Updated Config");

  const snap = snapshotOf(state, 2, () => undefined);
  assertEquals("debug" in snap.tiles.t1, true);

  const relaunched = relaunchSnapshot(snap, {
    restartPrograms: false,
    resumeAgents: false,
  });
  const plan = planRestore(relaunched, []);
  assertExists(plan);
  assertEquals(plan.terminals.length, 1);
  assertEquals(plan.terminals[0].debug?.configName, "Updated Config");

  const moved = movedTileOf({ entry: state.terminals[0], tile: snap.tiles.t1 });
  assertExists(moved);
  assertEquals(moved.entry.debug?.configName, "Updated Config");
});

// ── 6. Demo backend interactive lifecycle ───────────────────────────────────

Deno.test("createDemoDebugBackend supports launch, step, scopes, variables, watch eval, and stop", async () => {
  const demo = createDemoDebugBackend();
  const events: DebugServiceEvent[] = [];
  const unsub = demo.onEvent((ev) => events.push(ev));

  const cfgs = await demo.debugLoadConfigs("/workspace", "/workspace/app.ts");
  assertEquals(cfgs.launchJsonConfigs.length, 1);
  assertEquals(cfgs.presets.length, 5);

  const start = await demo.debugStart({
    tileId: "t1",
    cwd: "/workspace",
    config: cfgs.presets[0],
  });
  assertEquals(start.ok, true);
  assertEquals(start.phase.kind, "stopped");

  const scopes = await demo.debugScopes("t1", 1);
  assertEquals(scopes.length, 2);
  const vars = await demo.debugVariables("t1", scopes[0].variablesReference);
  assertEquals(vars.some((v) => v.name === "count"), true);

  const evRes = await demo.debugEvaluate("t1", "count * 2", 1, "watch");
  assertEquals(evRes.result, "6");

  await demo.debugNext("t1", 1);
  const evAfter = await demo.debugEvaluate("t1", "count", 1, "repl");
  assertEquals(evAfter.result, "4");

  await demo.debugStop("t1");
  assertEquals(events.some((e) => e.kind === "terminated"), true);
  unsub();
});

// ── 7. End-to-end DebugService + DapAdapterProcess against real fake stdio DAP server ─

const FAKE_DAP_SERVER_SCRIPT = `
const enc = new TextEncoder();
const dec = new TextDecoder();
let buf = new Uint8Array(0);
let seq = 1;
let currentLine = 10;
let stepCount = 0;

function send(msg) {
  const body = enc.encode(JSON.stringify({ seq: seq++, ...msg }));
  const header = enc.encode(\`Content-Length: \${body.byteLength}\\r\\n\\r\\n\`);
  const frame = new Uint8Array(header.byteLength + body.byteLength);
  frame.set(header, 0);
  frame.set(body, header.byteLength);
  let written = 0;
  while (written < frame.byteLength) {
    written += Deno.stdout.writeSync(frame.subarray(written));
  }
}

function findSep(b) {
  for (let i = 0; i + 3 < b.byteLength; i++) {
    if (b[i] === 13 && b[i + 1] === 10 && b[i + 2] === 13 && b[i + 3] === 10) return i;
  }
  return -1;
}

const reader = Deno.stdin.readable.getReader();
try {
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const next = new Uint8Array(buf.byteLength + value.byteLength);
    next.set(buf, 0);
    next.set(value, buf.byteLength);
    buf = next;

    while (true) {
      const sep = findSep(buf);
      if (sep < 0) break;
      const head = dec.decode(buf.subarray(0, sep));
      const m = /content-length\\s*:\\s*(\\d+)/i.exec(head);
      if (!m) { buf = buf.slice(sep + 4); continue; }
      const len = Number(m[1]);
      if (buf.byteLength < sep + 4 + len) break;
      const msg = JSON.parse(dec.decode(buf.subarray(sep + 4, sep + 4 + len)));
      buf = buf.slice(sep + 4 + len);

      if (msg.type === "request") {
        const cmd = msg.command;
        if (cmd === "initialize") {
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {
              supportsConfigurationDoneRequest: true,
              supportsConditionalBreakpoints: true,
            },
          });
          send({ type: "event", event: "initialized", body: {} });
        } else if (cmd === "launch") {
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {},
          });
        } else if (cmd === "setBreakpoints") {
          const bps = (msg.arguments?.breakpoints ?? []).map((bp, i) => ({
            id: i + 1,
            verified: true,
            line: bp.line,
            source: msg.arguments?.source,
          }));
          if (bps[0]) currentLine = bps[0].line;
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: { breakpoints: bps },
          });
        } else if (cmd === "configurationDone") {
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {},
          });
          send({
            type: "event",
            event: "output",
            body: { category: "stdout", output: "target started\\n" },
          });
          send({
            type: "event",
            event: "stopped",
            body: { reason: "breakpoint", threadId: 1, allThreadsStopped: true },
          });
        } else if (cmd === "threads") {
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: { threads: [{ id: 1, name: "main" }] },
          });
        } else if (cmd === "stackTrace") {
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {
              stackFrames: [
                {
                  id: 100,
                  name: "calculate",
                  source: { name: "app.ts", path: "/workspace/app.ts" },
                  line: currentLine,
                  column: 1,
                },
              ],
            },
          });
        } else if (cmd === "scopes") {
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {
              scopes: [{ name: "Locals", variablesReference: 500 }],
            },
          });
        } else if (cmd === "variables") {
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {
              variables: [
                {
                  name: "x",
                  value: String(40 + stepCount),
                  type: "number",
                  variablesReference: 0,
                },
              ],
            },
          });
        } else if (cmd === "evaluate") {
          const expr = String(msg.arguments?.expression ?? "");
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {
              result: expr === "x + 2" ? String(42 + stepCount) : expr,
              type: "number",
              variablesReference: 0,
            },
          });
        } else if (cmd === "next") {
          currentLine += 1;
          stepCount += 1;
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {},
          });
          send({
            type: "event",
            event: "stopped",
            body: { reason: "step", threadId: 1 },
          });
        } else if (cmd === "disconnect") {
          send({
            type: "response",
            request_seq: msg.seq,
            success: true,
            command: cmd,
            body: {},
          });
          Deno.exit(0);
        }
      }
    }
  }
} finally {
  reader.releaseLock();
}
`;

Deno.test("DebugService end-to-end stdio DAP session (initialize -> launch -> breakpoints -> stopped -> inspect -> eval -> next -> clean exit)", async () => {
  const tmpDir = await Deno.makeTempDir({ prefix: "qutty-dap-test-" });
  const serverPath = `${tmpDir}/fake-dap-server.ts`;
  const vscodeDir = `${tmpDir}/.vscode`;

  try {
    await Deno.writeTextFile(serverPath, FAKE_DAP_SERVER_SCRIPT);
    await Deno.mkdir(vscodeDir, { recursive: true });
    await Deno.writeTextFile(
      `${vscodeDir}/launch.json`,
      `{
        // Project launch config
        "version": "0.2.0",
        "configurations": [
          {
            "name": "Deno Fake Target",
            "type": "deno",
            "request": "launch",
            "program": "\${workspaceFolder}/app.ts",
          },
        ],
      }`,
    );

    const events: DebugServiceEvent[] = [];
    const waitForEvent = (
      pred: (ev: DebugServiceEvent) => boolean,
      timeoutMs = 5_000,
    ): Promise<DebugServiceEvent> => {
      const existing = events.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Timed out waiting for DAP event")),
          timeoutMs,
        );
        waiters.push((ev) => {
          if (pred(ev)) {
            clearTimeout(timer);
            resolve(ev);
            return true;
          }
          return false;
        });
      });
    };
    const waiters: ((ev: DebugServiceEvent) => boolean)[] = [];

    const service = new DebugService({
      resolveProgram: (prog) =>
        Promise.resolve(prog === "deno" ? Deno.execPath() : undefined),
      emit: (ev) => {
        events.push(ev);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i](ev)) waiters.splice(i, 1);
        }
      },
      requestTimeoutMs: 5_000,
    });

    try {
      // Load `.vscode/launch.json`
      const loaded = await service.loadConfigs(tmpDir);
      assertEquals(loaded.launchJsonConfigs.length, 1);
      assertEquals(loaded.launchJsonConfigs[0].name, "Deno Fake Target");
      assertEquals(loaded.launchJsonConfigs[0].program, `${tmpDir}/app.ts`);
      assertEquals(loaded.availableAdapters.includes("deno"), true);

      // Start session using the real fake Deno stdio DAP server
      const startRes = await service.startSession({
        tileId: "dbg-1",
        cwd: tmpDir,
        config: loaded.launchJsonConfigs[0],
        initialBreakpoints: {
          "/workspace/app.ts": [{ line: 15, condition: "x > 0" }],
        },
        adapterCommand: {
          program: Deno.execPath(),
          args: ["run", "--allow-all", serverPath],
          transport: "stdio",
        },
      });
      assertEquals(startRes.ok, true);

      // Wait for initial breakpoint `stopped` event
      const stoppedEv = await waitForEvent(
        (e) => e.kind === "stopped" && e.reason === "breakpoint",
      );
      assertEquals(stoppedEv.kind, "stopped");
      if (stoppedEv.kind === "stopped") {
        assertEquals(stoppedEv.frames.length, 1);
        assertEquals(stoppedEv.frames[0].line, 15);
      }

      // Verify output event was captured
      assertEquals(
        events.some((e) =>
          e.kind === "output" && e.output.includes("target started")
        ),
        true,
      );

      // Inspect threads, stackTrace, scopes, variables, evaluate
      const threads = await service.threads("dbg-1");
      assertEquals(threads, [{ id: 1, name: "main" }]);

      const frames = await service.stackTrace("dbg-1", 1);
      assertEquals(frames[0].name, "calculate");
      assertEquals(frames[0].line, 15);

      const scopes = await service.scopes("dbg-1", frames[0].id);
      assertEquals(scopes, [{ name: "Locals", variablesReference: 500 }]);

      const vars = await service.variables("dbg-1", 500);
      assertEquals(vars[0].name, "x");
      assertEquals(vars[0].value, "40");

      const evalBefore = await service.evaluate(
        "dbg-1",
        "x + 2",
        frames[0].id,
        "repl",
      );
      assertEquals(evalBefore.result, "42");

      // Step over (`next`) -> should stop on line 16 with x = 41
      await service.next("dbg-1", 1);
      const stepEv = await waitForEvent(
        (e) => e.kind === "stopped" && e.reason === "step",
      );
      if (stepEv.kind === "stopped") {
        assertEquals(stepEv.frames[0].line, 16);
      }

      const evalAfter = await service.evaluate(
        "dbg-1",
        "x + 2",
        frames[0].id,
        "watch",
      );
      assertEquals(evalAfter.result, "43");

      // Clean disconnect & exit
      await service.stopSession("dbg-1");
      assertEquals(service.getPhase("dbg-1").kind, "idle");

      // Calling into stopped session fails cleanly
      await assertRejects(
        () => service.threads("dbg-1"),
        Error,
        "No active debug session",
      );
    } finally {
      await service.stopAll();
    }
  } finally {
    await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("DebugService validates workspace path and missing adapter cleanly", async () => {
  const service = new DebugService({
    resolveProgram: () => Promise.resolve(undefined),
  });

  const badPath = await service.startSession({
    tileId: "dbg-bad",
    cwd: "relative/not-allowed",
    config: {
      name: "Bad",
      adapterId: "deno",
      request: "launch",
      program: "main.ts",
      source: "preset",
    },
  });
  assertEquals(badPath.ok, false);
  assertStringIncludes(badPath.error ?? "", "does not exist");

  const tmpDir = await Deno.makeTempDir({ prefix: "qutty-dap-missing-" });
  try {
    const missingAdapter = await service.startSession({
      tileId: "dbg-missing",
      cwd: tmpDir,
      config: {
        name: "Go Missing",
        adapterId: "go",
        request: "launch",
        program: tmpDir,
        source: "preset",
      },
    });
    assertEquals(missingAdapter.ok, false);
    assertStringIncludes(missingAdapter.error ?? "", "not found on PATH");
  } finally {
    await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
  }
});
