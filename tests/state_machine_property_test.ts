/**
 * Deterministic seeded PRNG stateful model-based property tests for Qutty's core state machines:
 * 1. WorkspaceState (`lib/workspace/store.ts`, `groups.ts`, `freeform.ts`)
 * 2. NativeView (`lib/web/native-engine.ts`)
 * 3. SandboxController (`lib/sandbox/lifecycle.ts`)
 * 4. VoiceController (`lib/voice/controller.ts`), ModelStore (`lib/voice/model.ts`), & CDP client (`lib/web/cdp-client.ts`)
 * 5. CompanionDocks (`desktop/companion-dock.ts`), CompanionWindow (`desktop/companion-window.ts`), & PopupMenuWindows (`desktop/popup-menu.ts`)
 * 6. RfbClient (`lib/remote/rfb.ts`)
 */

import { assert, assertEquals } from "@std/assert";
import {
  initialState,
  reduce,
  type WorkspaceState,
} from "../lib/workspace/store.ts";
import {
  type AttachedView,
  createNativeEngine,
  type NativeCapabilities,
  type NativeWebViews,
  type RawWebView,
  WEB_PARTITION,
} from "../lib/web/native-engine.ts";
import {
  type DockerCli,
  type KeepaliveHandle,
  SandboxController,
  type SandboxPhase,
} from "../lib/sandbox/lifecycle.ts";
import {
  DEFAULT_SANDBOX,
  type SandboxSettings,
} from "../lib/sandbox/settings.ts";
import {
  type SttEngine,
  VoiceController,
  type VoicePhase,
} from "../lib/voice/controller.ts";
import {
  type DownloadJob,
  type ModelFiles,
  ModelStore,
  type WhisperModel,
} from "../lib/voice/model.ts";
import {
  type CdpWebSocketLike,
  createCdpClient,
} from "../lib/web/cdp-client.ts";
import {
  CompanionDocks,
  type DockRuntimeWindow,
  type OpenedDock,
} from "../desktop/companion-dock.ts";
import {
  CompanionWindow,
  type OpenedWindow,
} from "../desktop/companion-window.ts";
import {
  type OpenedPopupMenu,
  type PopupMenuRuntimeWindow,
  PopupMenuWindows,
} from "../desktop/popup-menu.ts";
import {
  RFB_ENC_COPY_RECT,
  RFB_ENC_DESKTOP_SIZE,
  RFB_ENC_RAW,
  RfbClient,
} from "../lib/remote/rfb.ts";
import type { CompanionCorner } from "../lib/companion/protocol.ts";

// -----------------------------------------------------------------------------
// Deterministic seeded PRNG (Mulberry32)
// -----------------------------------------------------------------------------

interface Rng {
  next(): number;
  int(maxExclusive: number): number;
  bool(p?: number): boolean;
  pick<T>(items: readonly T[]): T;
}

function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (maxExclusive: number) => Math.floor(next() * maxExclusive),
    bool: (p = 0.5) => next() < p,
    pick: <T>(items: readonly T[]): T =>
      items[Math.floor(next() * items.length)],
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  settled: boolean;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const d: Deferred<T> = {
    promise: undefined as unknown as Promise<T>,
    resolve: (v) => {
      if (d.settled) return;
      d.settled = true;
      resolve(v);
    },
    reject: (e) => {
      if (d.settled) return;
      d.settled = true;
      reject(e);
    },
    settled: false,
  };
  d.promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return d;
}

async function flushMicrotasks(turns = 16): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

// =============================================================================
// 1. WorkspaceState property tests
// =============================================================================

function assertWorkspaceInvariants(
  s: WorkspaceState,
  ctx: string,
): void {
  const termIds = s.terminals.map((t) => t.id);
  const termSet = new Set(termIds);

  // 1. Unique IDs across terminals, mru, order, freeform.z, freeform.maximized
  assertEquals(termSet.size, termIds.length, `${ctx}: duplicate terminal IDs`);
  assertEquals(new Set(s.mru).size, s.mru.length, `${ctx}: duplicate mru IDs`);
  assertEquals(
    new Set(s.order).size,
    s.order.length,
    `${ctx}: duplicate order IDs`,
  );
  assertEquals(
    new Set(s.freeform.z).size,
    s.freeform.z.length,
    `${ctx}: duplicate freeform.z IDs`,
  );
  assertEquals(
    new Set(s.freeform.maximized).size,
    s.freeform.maximized.length,
    `${ctx}: duplicate freeform.maximized IDs`,
  );

  // 2. mru is an exact permutation of terminals
  assertEquals(s.mru.length, termIds.length, `${ctx}: mru length mismatch`);
  for (const id of s.mru) {
    assert(termSet.has(id), `${ctx}: unknown id ${id} in mru`);
  }

  // 3. order is an exact permutation of terminals
  assertEquals(s.order.length, termIds.length, `${ctx}: order length mismatch`);
  for (const id of s.order) {
    assert(termSet.has(id), `${ctx}: unknown id ${id} in order`);
  }

  const minSet = new Set(
    s.terminals.filter((t) => t.minimized).map((t) => t.id),
  );

  // 4. mru has every shown tile ahead of every minimized tile
  let seenMinimized = false;
  for (const id of s.mru) {
    if (minSet.has(id)) {
      seenMinimized = true;
    } else {
      assert(
        !seenMinimized,
        `${ctx}: shown tile ${id} appears after minimized tile in mru=${
          JSON.stringify(s.mru)
        } min=${JSON.stringify([...minSet])}`,
      );
    }
  }

  // 5. focusedId === first shown tile in mru (or null iff none shown)
  const firstShown = s.mru.find((id) => !minSet.has(id)) ?? null;
  assertEquals(s.focusedId, firstShown, `${ctx}: focusedId !== firstShown`);

  // 6. freeform.z contains only existing IDs and top === focusedId (when non-null)
  for (const id of s.freeform.z) {
    assert(termSet.has(id), `${ctx}: unknown id ${id} in freeform.z`);
  }
  if (s.focusedId !== null) {
    assertEquals(
      s.freeform.z.at(-1),
      s.focusedId,
      `${ctx}: freeform.z top !== focusedId`,
    );
  }

  // 7. freeform.maximized contains only existing IDs and maximized ∩ minimized = ∅
  for (const id of s.freeform.maximized) {
    assert(termSet.has(id), `${ctx}: unknown id ${id} in freeform.maximized`);
    assert(
      !minSet.has(id),
      `${ctx}: tile ${id} is both maximized and minimized`,
    );
  }

  // 8. Group integrity: unique IDs, no empty groups, every tile.group exists
  const groupIds = new Set(s.groups.map((g) => g.id));
  assertEquals(
    groupIds.size,
    s.groups.length,
    `${ctx}: duplicate group IDs`,
  );
  const memberCount = new Map<string, number>();
  for (const t of s.terminals) {
    if (t.group !== undefined) {
      assert(
        groupIds.has(t.group),
        `${ctx}: tile ${t.id} references missing group ${t.group}`,
      );
      memberCount.set(t.group, (memberCount.get(t.group) ?? 0) + 1);
    }
  }
  for (const g of s.groups) {
    assert(
      (memberCount.get(g.id) ?? 0) > 0,
      `${ctx}: empty group ${g.id} still present`,
    );
  }

  // 9. Collapsed groups have all members minimized and hidden ⊆ members
  for (const g of s.groups) {
    if (g.collapsed) {
      const members = s.terminals.filter((t) => t.group === g.id);
      const memberIds = new Set(members.map((t) => t.id));
      for (const m of members) {
        assert(
          m.minimized === true,
          `${ctx}: collapsed group ${g.id} has non-minimized member ${m.id}`,
        );
      }
      for (const h of g.hidden ?? []) {
        assert(
          memberIds.has(h),
          `${ctx}: collapsed group ${g.id} hidden contains non-member ${h}`,
        );
      }
    }
  }
}

Deno.test("property: WorkspaceState preserves all 9 structural invariants across 250 random traces", () => {
  const TRACES = 250;
  const STEPS = 40;
  for (let seed = 1; seed <= TRACES; seed++) {
    const rng = mulberry32(seed * 2654435761);
    let state = initialState();
    let nextTile = 1;
    let nextGroup = 1;
    let now = 1000;
    const trace: string[] = [];

    assertWorkspaceInvariants(state, `seed=${seed} init`);

    for (let step = 0; step < STEPS; step++) {
      now += 10;
      const ids = state.terminals.map((t) => t.id);
      const gids = state.groups.map((g) => g.id);
      const op = rng.int(12);

      if (op <= 2 || ids.length === 0) {
        const id = `t${nextTile++}`;
        const background = rng.bool(0.25);
        const group = gids.length > 0 && rng.bool(0.3)
          ? rng.pick(gids)
          : undefined;
        trace.push(`add(${id},bg=${background},g=${group ?? "-"})`);
        state = reduce(state, {
          type: "add",
          id,
          now,
          background,
          ...(group ? { group } : {}),
        });
      } else if (op === 3) {
        const id = rng.pick(ids);
        trace.push(`remove(${id})`);
        state = reduce(state, { type: "remove", id });
      } else if (op === 4) {
        const id = rng.pick(ids);
        trace.push(`focus(${id})`);
        state = reduce(state, { type: "focus", id, now });
      } else if (op === 5) {
        const id = rng.pick(ids);
        trace.push(`minimize(${id})`);
        state = reduce(state, { type: "minimize", id, now });
      } else if (op === 6) {
        const id = rng.pick(ids);
        trace.push(`restoreTile(${id})`);
        state = reduce(state, { type: "restoreTile", id, now });
      } else if (op === 7) {
        if (rng.bool()) {
          const id = rng.pick(ids);
          trace.push(`maximize(${id})`);
          state = reduce(state, { type: "maximize", id, now });
        } else {
          trace.push("toggleMonocle");
          state = reduce(state, { type: "toggleMonocle" });
        }
      } else if (op === 8) {
        const view = state.view === "tiled" ? "freeform" : "tiled";
        trace.push(`setView(${view})`);
        state = reduce(state, { type: "setView", view });
      } else if (op === 9) {
        if (gids.length === 0 || rng.bool(0.5)) {
          const gid = `g-${nextGroup++}`;
          const count = 1 + rng.int(Math.min(3, ids.length));
          const picked: string[] = [];
          for (let k = 0; k < count; k++) picked.push(rng.pick(ids));
          trace.push(`groupCreate(${gid},[${picked.join(",")}])`);
          state = reduce(state, { type: "groupCreate", id: gid, ids: picked });
        } else {
          const gid = rng.pick(gids);
          const id = rng.pick(ids);
          trace.push(`groupAdd(${gid},[${id}])`);
          state = reduce(state, { type: "groupAdd", group: gid, ids: [id] });
        }
      } else if (op === 10) {
        if (gids.length > 0) {
          const gid = rng.pick(gids);
          const g = state.groups.find((x) => x.id === gid)!;
          const collapsed = !g.collapsed;
          trace.push(`groupCollapse(${gid},${collapsed})`);
          state = reduce(state, {
            type: "groupCollapse",
            group: gid,
            collapsed,
          });
        } else {
          trace.push("cycle(1)");
          state = reduce(state, { type: "cycle", dir: 1, now });
        }
      } else {
        if (gids.length > 0 && rng.bool(0.5)) {
          const gid = rng.pick(gids);
          trace.push(`ungroup(${gid})`);
          state = reduce(state, { type: "ungroup", group: gid });
        } else {
          const id = rng.pick(ids);
          trace.push(`groupRemove([${id}])`);
          state = reduce(state, { type: "groupRemove", ids: [id] });
        }
      }

      assertWorkspaceInvariants(
        state,
        `seed=${seed} step=${step} trace=[${trace.slice(-8).join(" -> ")}]`,
      );
    }
  }
});

// =============================================================================
// 2. NativeView property tests
// =============================================================================

Deno.test("property: NativeView preserves lifecycle, occlusion, and snapshot invariants across 250 traces", async () => {
  const TRACES = 250;
  const STEPS = 25;
  const caps: NativeCapabilities = {
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    thirdPartyCookies: true,
  };

  const origWarn = console.warn;
  console.warn = () => {};
  try {
    for (let seed = 1; seed <= TRACES; seed++) {
      const rng = mulberry32(seed * 1597334677);
      let rawClosed = false;
      let rawCloseCount = 0;
      let rawVisible = false;
      let visibleAfterClose = false;
      let snapshotsCreated = 0;
      let snapshotsDisposed = 0;
      const pendingCaptures: Deferred<Blob>[] = [];
      const pendingFrames: Deferred<void>[] = [];
      const pendingVisible: Deferred<void>[] = [];
      const attached: { view: AttachedView; detached: boolean }[] = [];
      const listeners = new Map<string, Set<(e: unknown) => void>>();
      let closedEvents = 0;
      let windowActiveCb: ((a: boolean) => void) | undefined;
      let privacyCalls = 0;

      const raw = {
        setBounds: () => Promise.resolve(),
        setVisible: (v: boolean) => {
          if (rawClosed) visibleAfterClose = true;
          rawVisible = v;
          if (rng.bool(0.4)) {
            const d = deferred<void>();
            pendingVisible.push(d);
            return d.promise;
          }
          return Promise.resolve();
        },
        navigate: () => Promise.resolve(),
        back: () => Promise.resolve(),
        forward: () => Promise.resolve(),
        reload: () => Promise.resolve(),
        stop: () => Promise.resolve(),
        focus: () => Promise.resolve(),
        blur: () => Promise.resolve(),
        state: () =>
          Promise.resolve({
            url: "https://example.com/",
            title: "Ex",
            load: "complete" as const,
            canGoBack: false,
            canGoForward: false,
          }),
        capture: () => {
          if (rng.bool(0.5)) {
            const d = deferred<Blob>();
            pendingCaptures.push(d);
            return d.promise;
          }
          return Promise.resolve(new Blob(["img"]));
        },
        evaluate: () => Promise.resolve(true),
        setZOrder: () => Promise.resolve(),
        setForwardKeys: () => Promise.resolve(),
        setZoom: () => Promise.resolve(),
        getZoom: () => Promise.resolve(1),
        find: () => Promise.resolve(),
        stopFind: () => Promise.resolve(),
        print: () => Promise.resolve(),
        openDevTools: () => Promise.resolve(),
        setPermissionRequestHandler: () => {},
        on: (event: string, fn: (e: unknown) => void) => {
          let set = listeners.get(event);
          if (!set) listeners.set(event, set = new Set());
          set.add(fn);
          return () => void set!.delete(fn);
        },
        close: () => {
          rawCloseCount++;
          rawClosed = true;
          for (const fn of [...(listeners.get("closed") ?? [])]) fn({});
          return Promise.resolve();
        },
      } as unknown as RawWebView;

      const views: NativeWebViews = {
        capabilities: () => Promise.resolve(caps),
        create: () => Promise.resolve(raw),
        attach: (view) => {
          const a = { view, detached: false };
          attached.push(a);
          return {
            detach: () => {
              a.detached = true;
            },
            relayout: () => {},
          };
        },
        focusPage: () => Promise.resolve(),
        onWindowActive: (fn) => {
          windowActiveCb = fn;
          fn(true);
          return () => {};
        },
        frame: () => {
          if (rng.bool(0.5)) {
            const d = deferred<void>();
            pendingFrames.push(d);
            return d.promise;
          }
          return Promise.resolve();
        },
        scale: () => 2,
        snapshot: () => {
          snapshotsCreated++;
          let disposed = false;
          return {
            element: {} as Node,
            ready: Promise.resolve(),
            dispose: () => {
              if (!disposed) {
                disposed = true;
                snapshotsDisposed++;
              }
            },
          };
        },
        setPrivacyPolicy: () => {
          privacyCalls++;
          return Promise.resolve();
        },
      };

      const host = {
        clientWidth: 300,
        clientHeight: 200,
        append: () => {},
      } as unknown as HTMLElement;

      const engine = createNativeEngine(views, caps);
      const view = await engine.mount(host, "https://example.com/");
      view.on("closed", () => closedEvents++);

      let modelVisible = true;
      let modelOccluded = false;
      let modelPlaced = false;
      let closeRequested = false;
      const ops: Promise<unknown>[] = [];

      const drainPending = () => {
        while (pendingCaptures.length > 0) {
          pendingCaptures.shift()!.resolve(new Blob(["img"]));
        }
        while (pendingFrames.length > 0) pendingFrames.shift()!.resolve();
        while (pendingVisible.length > 0) pendingVisible.shift()!.resolve();
      };

      for (let step = 0; step < STEPS; step++) {
        const act = rng.int(11);
        if (act === 0) {
          modelVisible = rng.bool();
          ops.push(view.setVisible(modelVisible));
        } else if (act === 1) {
          modelOccluded = rng.bool();
          ops.push(view.setOccluded(modelOccluded));
        } else if (act === 2) {
          ops.push(view.focus());
        } else if (act === 3) {
          ops.push(view.blur());
        } else if (act === 4) {
          const cur = attached.at(-1);
          if (cur && !cur.detached) {
            modelPlaced = rng.bool();
            ops.push(cur.view.setVisible(modelPlaced));
          }
        } else if (act === 5) {
          const focused = rng.bool();
          for (const fn of [...(listeners.get("focus-change") ?? [])]) {
            fn({ focused });
          }
        } else if (act === 6 && pendingCaptures.length > 0) {
          const d = pendingCaptures.shift()!;
          if (rng.bool(0.15)) d.reject(new Error("capture failed"));
          else d.resolve(new Blob(["img"]));
        } else if (act === 7 && pendingFrames.length > 0) {
          pendingFrames.shift()!.resolve();
        } else if (act === 8 && pendingVisible.length > 0) {
          pendingVisible.shift()!.resolve();
        } else if (act === 9) {
          windowActiveCb?.(rng.bool());
          view.relayout();
        } else if (act === 10 && step > STEPS / 2) {
          closeRequested = true;
          ops.push(view.close());
          if (rng.bool(0.5)) ops.push(view.close()); // concurrent close
        }
        await Promise.resolve();
      }

      // Drain any deferred capture/frame/setVisible calls so in-flight steps complete.
      for (let round = 0; round < 6; round++) {
        drainPending();
        await flushMicrotasks(8);
      }
      await Promise.allSettled(ops);

      assert(
        !visibleAfterClose,
        `seed=${seed}: raw.setVisible called after raw.close`,
      );
      assert(
        rawCloseCount <= 1,
        `seed=${seed}: raw.close called ${rawCloseCount} times`,
      );

      if (!closeRequested) {
        // If still open and occluded after settling, native view must NOT be shown.
        if (modelOccluded) {
          assertEquals(
            rawVisible,
            false,
            `seed=${seed}: occluded view still has native layer visible`,
          );
        }
        // Always close at the end to verify zero snapshot / attachment leaks.
        const closing = view.close();
        drainPending();
        await closing;
      }

      assertEquals(closedEvents, 1, `seed=${seed}: closed event count !== 1`);
      assertEquals(
        snapshotsDisposed,
        snapshotsCreated,
        `seed=${seed}: snapshot leak (${snapshotsCreated} created, ${snapshotsDisposed} disposed)`,
      );
      assert(
        attached.every((a) => a.detached),
        `seed=${seed}: attachment not detached on close`,
      );
      assertEquals(privacyCalls, 0);
    }
  } finally {
    console.warn = origWarn;
  }
});

Deno.test("NativeEngine: re-syncs privacyPolicy when changed while views.create() is in flight", async () => {
  const createGate = deferred<RawWebView>();
  const policyCalls: unknown[] = [];
  const raw = {
    setBounds: () => Promise.resolve(),
    setVisible: () => Promise.resolve(),
    navigate: () => Promise.resolve(),
    back: () => Promise.resolve(),
    forward: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    focus: () => Promise.resolve(),
    blur: () => Promise.resolve(),
    state: () =>
      Promise.resolve({
        url: "https://example.com/",
        title: "Ex",
        load: "complete" as const,
        canGoBack: false,
        canGoForward: false,
      }),
    capture: () => Promise.resolve(new Blob()),
    evaluate: () => Promise.resolve(true),
    setZOrder: () => Promise.resolve(),
    setForwardKeys: () => Promise.resolve(),
    setZoom: () => Promise.resolve(),
    getZoom: () => Promise.resolve(1),
    find: () => Promise.resolve(),
    stopFind: () => Promise.resolve(),
    print: () => Promise.resolve(),
    openDevTools: () => Promise.resolve(),
    setPermissionRequestHandler: () => {},
    on: () => () => {},
    close: () => Promise.resolve(),
  } as unknown as RawWebView;

  const caps: NativeCapabilities = {
    supported: true,
    capture: true,
    evaluate: true,
    zOrder: true,
    forwardKeys: true,
    thirdPartyCookies: true,
    gpcJs: true,
  };
  const views: NativeWebViews = {
    capabilities: () => Promise.resolve(caps),
    create: () => createGate.promise,
    attach: () => ({ detach() {}, relayout() {} }),
    focusPage: () => Promise.resolve(),
    onWindowActive: () => () => {},
    frame: () => Promise.resolve(),
    scale: () => 1,
    snapshot: () => ({
      element: {} as Node,
      ready: Promise.resolve(),
      dispose() {},
    }),
    setPrivacyPolicy: (opts) => {
      policyCalls.push(opts);
      return Promise.resolve();
    },
  };

  const engine = createNativeEngine(views, caps);
  const mounting = engine.mount({} as HTMLElement, "https://example.com/");
  await flushMicrotasks(4);
  await engine.setPrivacyPolicy!({
    blockThirdPartyCookies: true,
    globalPrivacyControl: false,
  });
  assertEquals(policyCalls.length, 1);
  createGate.resolve(raw);
  const view = await mounting;
  await flushMicrotasks(4);
  assertEquals(policyCalls.length, 2);
  assertEquals(policyCalls[1], {
    partition: WEB_PARTITION,
    blockThirdPartyCookies: true,
    globalPrivacyControl: false,
  });
  await view.close();
});

// =============================================================================
// 3. SandboxController property tests
// =============================================================================

const LEGAL_SANDBOX_PHASES = new Set<SandboxPhase>([
  "off",
  "unavailable",
  "stopped",
  "starting",
  "running",
  "error",
]);

Deno.test("property: SandboxController serializes concurrent ops with no illegal phase overwrites across 250 traces", async () => {
  const TRACES = 250;
  const STEPS = 18;

  for (let seed = 1; seed <= TRACES; seed++) {
    const rng = mulberry32(seed * 2246822519);
    let installed = true;
    let daemon = true;
    let failRun = false;
    let container:
      | { running: boolean; config: string; startedAt: string }
      | undefined;
    let startSeq = 0;
    let activeKeepalives = 0;

    const docker: DockerCli = {
      async run(args) {
        const delay = rng.int(3);
        for (let i = 0; i < delay; i++) await Promise.resolve();
        if (!installed) throw new Error("docker not found");
        const cmd = args[0];
        if (cmd === "version") {
          return daemon
            ? { code: 0, out: "28.0.1\n" }
            : { code: 1, out: "Cannot connect to the Docker daemon" };
        }
        if (cmd === "inspect") {
          if (!container) return { code: 1, out: "No such container" };
          return {
            code: 0,
            out:
              `${container.running}|${container.config}|${container.startedAt}|img|`,
          };
        }
        if (cmd === "image") return { code: 0, out: "sha256:abc" };
        if (cmd === "pull") return { code: 0, out: "" };
        if (cmd === "run") {
          if (failRun) return { code: 1, out: "run failed" };
          const label = args.find((a) => a.startsWith("org.qutty.config=")) ??
            "";
          container = {
            running: true,
            config: label.slice("org.qutty.config=".length),
            startedAt: `2026-01-01T00:00:${
              String(++startSeq).padStart(2, "0")
            }Z`,
          };
          return { code: 0, out: "cid\n" };
        }
        if (cmd === "start") {
          if (!container) return { code: 1, out: "No such container" };
          container.running = true;
          container.startedAt = `2026-01-01T00:00:${
            String(++startSeq).padStart(2, "0")
          }Z`;
          return { code: 0, out: "ctr" };
        }
        if (cmd === "stop") {
          if (container) container.running = false;
          return { code: 0, out: "" };
        }
        if (cmd === "rm") {
          container = undefined;
          return { code: 0, out: "" };
        }
        if (cmd === "volume") {
          return { code: 0, out: "" };
        }
        return { code: 0, out: "" };
      },
      keepalive(): KeepaliveHandle {
        activeKeepalives++;
        let released = false;
        const d = deferred<void>();
        return {
          release: () => {
            if (released) return;
            released = true;
            activeKeepalives--;
            d.resolve();
          },
          done: d.promise,
        };
      },
    };

    const ctl = new SandboxController({
      docker,
      name: "ctr",
      facts: { quttyDir: "/q", hostConfigs: [], linux: false },
      onChange: (st) => {
        assert(
          LEGAL_SANDBOX_PHASES.has(st.phase),
          `seed=${seed}: illegal phase ${st.phase}`,
        );
      },
    });

    let curSettings: SandboxSettings = { ...DEFAULT_SANDBOX };
    const inflight: Promise<unknown>[] = [];
    let lastTerminalOp: "stop" | "reset" | "other" = "other";

    for (let step = 0; step < STEPS; step++) {
      const act = rng.int(8);
      if (act === 0) {
        curSettings = {
          ...curSettings,
          mode: rng.bool(0.75) ? "shared" : "off",
          image: rng.bool() ? "img-a" : "img-b",
          keepRunning: rng.bool(0.3),
        };
        ctl.configure(curSettings);
        lastTerminalOp = "other";
      } else if (act === 1) {
        inflight.push(ctl.ensure().catch(() => {}));
        lastTerminalOp = "other";
      } else if (act === 2) {
        inflight.push(ctl.stop());
        lastTerminalOp = "stop";
      } else if (act === 3) {
        inflight.push(ctl.restart());
        lastTerminalOp = "other";
      } else if (act === 4) {
        inflight.push(ctl.resetVolume());
        lastTerminalOp = "reset";
      } else if (act === 5) {
        inflight.push(ctl.check());
        lastTerminalOp = "other";
      } else if (act === 6) {
        installed = rng.bool(0.85);
        daemon = rng.bool(0.85);
        failRun = rng.bool(0.15);
      } else {
        await flushMicrotasks(4);
      }
    }

    await Promise.all(inflight);
    await flushMicrotasks(8);

    const final = ctl.status();
    assert(
      final.phase !== "starting",
      `seed=${seed}: stuck in starting after all ops settled`,
    );
    if (lastTerminalOp === "stop") {
      assert(
        final.phase === "stopped" || final.phase === "off",
        `seed=${seed}: phase after final stop was ${final.phase}`,
      );
      assertEquals(
        activeKeepalives,
        0,
        `seed=${seed}: leaked keepalive after stop`,
      );
    }
    if (final.phase === "running") {
      assert(final.startedAt, `seed=${seed}: running without startedAt`);
      assert(
        activeKeepalives <= 1,
        `seed=${seed}: multiple active keepalives (${activeKeepalives})`,
      );
    }
    // Always stop cleanly to leave zero open keepalives.
    await ctl.stop();
    assertEquals(activeKeepalives, 0, `seed=${seed}: keepalive not cleaned up`);
  }
});

// =============================================================================
// 4. VoiceController, ModelStore, and CDP client property tests
// =============================================================================

const LEGAL_VOICE_PHASES = new Set<VoicePhase>([
  "idle",
  "starting",
  "listening",
  "transcribing",
  "review",
  "error",
]);

Deno.test("property: VoiceController maintains strict phase/latch invariants across 250 random traces", async () => {
  const TRACES = 250;
  const STEPS = 30;

  for (let seed = 1; seed <= TRACES; seed++) {
    const rng = mulberry32(seed * 3266489917);
    const settings = { review: rng.bool(), dictate: rng.bool() };
    const pendingProbes: Deferred<
      { ok: true } | { ok: false; reason: string }
    >[] = [];
    const pendingStarts: Deferred<void>[] = [];
    const pendingStops: Deferred<string>[] = [];

    const engine: SttEngine = {
      id: "fake",
      probe: () => {
        const d = deferred<{ ok: true } | { ok: false; reason: string }>();
        pendingProbes.push(d);
        return d.promise;
      },
      start: () => {
        const d = deferred<void>();
        pendingStarts.push(d);
        return d.promise;
      },
      stop: () => {
        const d = deferred<string>();
        pendingStops.push(d);
        return d.promise;
      },
      cancel: () => Promise.resolve(),
    };

    const assertVoiceInvariants = (ctx: string) => {
      const st = ctl.state;
      assert(LEGAL_VOICE_PHASES.has(st.phase), `${ctx}: illegal phase`);
      if (st.latched) {
        assert(
          st.phase === "starting" || st.phase === "listening",
          `${ctx}: latched=true in illegal phase=${st.phase}`,
        );
      }
      if (st.phase !== "review") {
        assertEquals(
          st.transcript,
          "",
          `${ctx}: non-empty transcript outside review`,
        );
      }
    };

    const ctl = new VoiceController({
      engine: () => engine,
      settings: () => settings,
      bargeIn: () => {},
      toCompanion: () => {},
      summarize: () => {},
      dictate: () => rng.pick(["typed", "no-tile", "not-editable"] as const),
      onState: () => {},
    });

    const ops: Promise<unknown>[] = [];
    for (let step = 0; step < STEPS; step++) {
      const act = rng.int(10);
      if (act === 0) {
        ops.push(ctl.press({ dictate: rng.bool(0.3) }));
      } else if (act === 1) {
        ops.push(ctl.release(rng.bool() ? 80 : 900));
      } else if (act === 2) {
        ops.push(ctl.cancel());
      } else if (act === 3) {
        ctl.send("edited command");
      } else if (act === 4 && pendingProbes.length > 0) {
        const d = pendingProbes.shift()!;
        if (rng.bool(0.15)) d.resolve({ ok: false, reason: "no mic" });
        else d.resolve({ ok: true });
      } else if (act === 5 && pendingStarts.length > 0) {
        const d = pendingStarts.shift()!;
        if (rng.bool(0.15)) d.reject(new Error("mic busy"));
        else d.resolve();
      } else if (act === 6 && pendingStops.length > 0) {
        const d = pendingStops.shift()!;
        if (rng.bool(0.15)) d.reject(new Error("stt failed"));
        else {d.resolve(
            rng.pick(["hello world", "", "[BLANK_AUDIO]", "summarize"]),
          );}
      } else if (act === 7) {
        settings.review = rng.bool();
        settings.dictate = rng.bool();
      } else {
        await Promise.resolve();
      }
      assertVoiceInvariants(`seed=${seed} step=${step}`);
    }

    // Drain all pending engine promises.
    for (let i = 0; i < 6; i++) {
      while (pendingProbes.length > 0) {
        pendingProbes.shift()!.resolve({ ok: true });
      }
      while (pendingStarts.length > 0) pendingStarts.shift()!.resolve();
      while (pendingStops.length > 0) pendingStops.shift()!.resolve("done");
      await flushMicrotasks(4);
    }
    await Promise.all(ops);
    assertVoiceInvariants(`seed=${seed} drained`);

    // Cancel always returns cleanly to idle.
    await ctl.cancel();
    assertEquals(ctl.state.phase, "idle");
    assertEquals(ctl.state.latched, false);
  }
});

Deno.test("property: ModelStore cancel during verifying and concurrent download/check preserve integrity across 200 traces", async () => {
  const MODEL: WhisperModel = {
    file: "m.bin",
    label: "m",
    url: "https://example.invalid/m.bin",
    sizeBytes: 4,
    sha256: "good",
  };
  for (let seed = 1; seed <= 200; seed++) {
    const rng = mulberry32(seed * 668265263);
    const fsMap = new Map<string, string>();
    const pendingSizes: { path: string; d: Deferred<number | undefined> }[] =
      [];
    const pendingHashes: { path: string; d: Deferred<string> }[] = [];
    const pendingJobs: {
      dest: string;
      d: Deferred<{ ok: boolean; error?: string }>;
    }[] = [];

    const files: ModelFiles = {
      size: (p) => {
        const d = deferred<number | undefined>();
        pendingSizes.push({ path: p, d });
        return d.promise;
      },
      sha256: (p) => {
        const d = deferred<string>();
        pendingHashes.push({ path: p, d });
        return d.promise;
      },
      ensureDir: () => {},
      rename: (from, to) => {
        const v = fsMap.get(from);
        if (v !== undefined) fsMap.set(to, v);
        fsMap.delete(from);
      },
      remove: (p) => {
        fsMap.delete(p);
      },
    };

    const fetcher = (_url: string, dest: string): DownloadJob => {
      fsMap.set(dest, "ab");
      const d = deferred<{ ok: boolean; error?: string }>();
      pendingJobs.push({ dest, d });
      return {
        done: d.promise,
        cancel: () => {
          d.resolve({ ok: false, error: "cancelled" });
        },
      };
    };

    const store = new ModelStore({
      appSupportDir: "/app",
      model: MODEL,
      files,
      fetch: fetcher,
      pollMs: 60_000, // avoid timer noise
    });

    const ops: Promise<unknown>[] = [];
    for (let step = 0; step < 18; step++) {
      const act = rng.int(7);
      if (act === 0) ops.push(store.check());
      else if (act === 1) ops.push(store.download());
      else if (act === 2) store.cancel();
      else if (act === 3 && pendingJobs.length > 0) {
        const j = pendingJobs.shift()!;
        if (j.d.settled) continue;
        const ok = rng.bool(0.75);
        if (ok) fsMap.set(j.dest, rng.bool(0.8) ? "GOOD" : "BAD!");
        j.d.resolve(ok ? { ok: true } : { ok: false, error: "net err" });
      } else if (act === 4 && pendingSizes.length > 0) {
        const s = pendingSizes.shift()!;
        if (s.d.settled) continue;
        s.d.resolve(fsMap.get(s.path)?.length);
      } else if (act === 5 && pendingHashes.length > 0) {
        const h = pendingHashes.shift()!;
        if (h.d.settled) continue;
        h.d.resolve(fsMap.get(h.path) === "GOOD" ? "good" : "bad");
      } else {
        await Promise.resolve();
      }
    }

    // Drain everything.
    for (let i = 0; i < 8; i++) {
      while (pendingJobs.length > 0) {
        const j = pendingJobs.shift()!;
        if (j.d.settled) continue;
        fsMap.set(j.dest, "GOOD");
        j.d.resolve({ ok: true });
      }
      while (pendingSizes.length > 0) {
        const s = pendingSizes.shift()!;
        if (s.d.settled) continue;
        s.d.resolve(fsMap.get(s.path)?.length);
      }
      while (pendingHashes.length > 0) {
        const h = pendingHashes.shift()!;
        if (h.d.settled) continue;
        h.d.resolve(fsMap.get(h.path) === "GOOD" ? "good" : "bad");
      }
      await flushMicrotasks(4);
    }
    await Promise.all(ops);

    assert(
      !fsMap.has(`${store.path}.part`),
      `seed=${seed}: stale .part left behind in state=${store.state.state}`,
    );
    if (store.state.state === "ready") {
      assertEquals(fsMap.get(store.path), "GOOD");
    }
  }
});

Deno.test("property: createCdpClient deduplicates connect, rejects on disconnect, and ignores stale sockets across 200 traces", async () => {
  for (let seed = 1; seed <= 200; seed++) {
    const rng = mulberry32(seed * 374761393);
    const sockets: (CdpWebSocketLike & {
      id: number;
      open(): void;
      fail(): void;
      drop(): void;
    })[] = [];

    const client = createCdpClient("ws://127.0.0.1:9222/test", {
      rpcTimeoutMs: 5_000,
      socketFactory: () => {
        const ws = {
          id: sockets.length + 1,
          readyState: 0,
          onopen: null as ((ev: unknown) => void) | null,
          onclose: null as ((ev: unknown) => void) | null,
          onerror: null as ((ev: unknown) => void) | null,
          onmessage: null as ((ev: { data: unknown }) => void) | null,
          send(data: string) {
            const req = JSON.parse(data) as { id: number };
            queueMicrotask(() => {
              if (ws.readyState !== 1) return;
              ws.onmessage?.({
                data: JSON.stringify({ id: req.id, result: {} }),
              });
            });
          },
          close() {
            ws.readyState = 3;
          },
          open() {
            ws.readyState = 1;
            ws.onopen?.({});
          },
          fail() {
            ws.readyState = 3;
            ws.onerror?.({});
          },
          drop() {
            ws.readyState = 3;
            ws.onclose?.({});
          },
        };
        sockets.push(ws);
        return ws;
      },
    });

    const connectPromises: Promise<unknown>[] = [];
    for (let step = 0; step < 20; step++) {
      const act = rng.int(6);
      if (act === 0) {
        const p1 = client.connect();
        if (rng.bool(0.5)) {
          const p2 = client.connect();
          if (client.snapshot().state === "connecting") {
            assertEquals(
              p1,
              p2,
              `seed=${seed}: concurrent connect not deduped`,
            );
          }
          connectPromises.push(p2.catch(() => {}));
        }
        connectPromises.push(p1.catch(() => {}));
      } else if (act === 1) {
        client.disconnect();
      } else if (act === 2 && sockets.length > 0) {
        rng.pick(sockets).open();
      } else if (act === 3 && sockets.length > 0) {
        rng.pick(sockets).fail();
      } else if (act === 4 && sockets.length > 0) {
        rng.pick(sockets).drop();
      } else {
        await Promise.resolve();
      }
    }

    // Disconnect must settle every pending connect promise (never hang!).
    client.disconnect();
    await Promise.all(connectPromises);
    assertEquals(client.snapshot().state, "disconnected");

    // Stale socket onclose must never wipe a newly connected live socket.
    const stale = sockets[0];
    const p = client.connect();
    const live = sockets.at(-1)!;
    live.open();
    await p;
    assertEquals(client.snapshot().state, "connected");
    if (stale && stale !== live) {
      stale.drop();
      assertEquals(
        client.snapshot().state,
        "connected",
        `seed=${seed}: stale socket onclose wiped live socket`,
      );
    }
    client.disconnect();
  }
});

// =============================================================================
// 5. CompanionDocks, CompanionWindow, & PopupMenuWindows property tests
// =============================================================================

class TrackedRuntimeWin implements DockRuntimeWindow, PopupMenuRuntimeWindow {
  readonly listeners = new Map<string, Set<() => void>>();
  bounds = { x: 100, y: 100, width: 800, height: 600 };

  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, set = new Set());
    set.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
  getInnerPosition(): [number, number] {
    return [this.bounds.x, this.bounds.y];
  }
  getBounds() {
    return this.bounds;
  }
  setBounds(
    b: Partial<{ x: number; y: number; width: number; height: number }>,
  ): void {
    this.bounds = { ...this.bounds, ...b };
  }
  listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}

Deno.test("property: CompanionDocks preserves visibility invariants and leaks zero listeners across 250 traces", () => {
  const CORNERS: readonly CompanionCorner[] = [
    "bottom-right",
    "bottom-left",
    "top-right",
    "top-left",
  ];
  for (let seed = 1; seed <= 250; seed++) {
    const rng = mulberry32(seed * 1442695041);
    const parentWin = new TrackedRuntimeWin();
    const dockWins: {
      id: string;
      rt: TrackedRuntimeWin;
      closedHandlers: Set<() => void>;
      closed: boolean;
      win: OpenedDock;
    }[] = [];

    const docks = new CompanionDocks();
    docks.install({
      open: (opts) => {
        if (opts.parent !== undefined && rng.bool(0.2)) {
          throw new Error("no child window");
        }
        const id = `dock-${dockWins.length + 1}`;
        const rt = new TrackedRuntimeWin();
        const closedHandlers = new Set<() => void>();
        const rec = {
          id,
          rt,
          closedHandlers,
          closed: false,
          win: undefined as unknown as OpenedDock,
        };
        rec.win = {
          id,
          window: rt,
          focus: () => {},
          close: () => {
            rec.closed = true;
            for (const h of [...closedHandlers]) h();
          },
          onClosed: (h) => {
            closedHandlers.add(h);
            return () => void closedHandlers.delete(h);
          },
        };
        dockWins.push(rec);
        return rec.win;
      },
      parent: (id) => (id === "main" ? parentWin : undefined),
      active: () => "main",
      emit: () => {},
      dropped: () => {},
    });

    const checkInvariants = (ctx: string) => {
      const st = docks.state("main");
      if (st.shown) assert(st.ready, `${ctx}: shown=true while ready=false`);
      const dockId = docks.dockOf("main");
      assertEquals(
        dockId !== undefined,
        st.ready,
        `${ctx}: dockOf disagrees with ready`,
      );
      if (dockId !== undefined) {
        assert(docks.isDock(dockId), `${ctx}: isDock false for dockOf`);
        assertEquals(docks.parentOf(dockId), "main");
      }
    };

    for (let step = 0; step < 30; step++) {
      const act = rng.int(12);
      const curDock = dockWins.at(-1);
      if (act === 0) {
        docks.request("main", {
          open: true,
          rect: { x: 10, y: 20, width: 260, height: 300 },
          corner: rng.pick(CORNERS),
          child: rng.bool(),
        });
      } else if (act === 1) {
        docks.request("main", { open: false });
      } else if (act === 2 && curDock) {
        docks.ready(curDock.id);
      } else if (act === 3 && curDock) {
        docks.focus(curDock.id);
      } else if (act === 4 && curDock) {
        docks.returnFocus(curDock.id);
      } else if (act === 5 && curDock) {
        docks.fit(curDock.id, {
          fit: rng.bool(),
          ...(rng.bool() ? { extent: { width: 120, height: 80 } } : {}),
          pad: 8,
        });
      } else if (act === 6) {
        parentWin.emit(
          rng.pick(["focus", "blur", "move", "resize", "minimize", "restore"]),
        );
      } else if (act === 7) {
        parentWin.emit(
          rng.bool() ? "enterfullscreen" : "leavefullscreen",
        );
      } else if (act === 8 && curDock) {
        curDock.rt.emit(rng.bool() ? "focus" : "blur");
      } else if (act === 9 && curDock) {
        for (const h of [...curDock.closedHandlers]) h();
      } else if (act === 10 && curDock) {
        docks.drop(curDock.id, { x: 40, y: 40 });
      } else {
        docks.close("main");
      }
      checkInvariants(`seed=${seed} step=${step}`);
    }

    // Close and verify zero leaked listeners on parent and every dock window.
    docks.close("main");
    checkInvariants(`seed=${seed} final`);
    assertEquals(
      parentWin.listenerCount(),
      0,
      `seed=${seed}: leaked parent listeners`,
    );
    for (const dw of dockWins) {
      assertEquals(
        dw.rt.listenerCount(),
        0,
        `seed=${seed}: leaked dock window listeners on ${dw.id}`,
      );
      assertEquals(
        dw.closedHandlers.size,
        0,
        `seed=${seed}: leaked onClosed handlers on ${dw.id}`,
      );
    }
  }
});

Deno.test("property: CompanionWindow preserves Closed|Opening|Ready|Error invariants across 250 traces", () => {
  for (let seed = 1; seed <= 250; seed++) {
    const rng = mulberry32(seed * 747796405);
    const wins: {
      id: string;
      handlers: Set<() => void>;
      closes: number;
      win: OpenedWindow;
    }[] = [];

    const cw = new CompanionWindow();
    cw.install({
      open: () => {
        if (rng.bool(0.2)) throw new Error("max windows");
        const id = `cw-${wins.length + 1}`;
        const handlers = new Set<() => void>();
        const rec = {
          id,
          handlers,
          closes: 0,
          win: undefined as unknown as OpenedWindow,
        };
        rec.win = {
          id,
          close: () => {
            rec.closes++;
            for (const h of [...handlers]) h();
          },
          onClosed: (h) => {
            handlers.add(h);
            return () => void handlers.delete(h);
          },
        };
        wins.push(rec);
        return rec.win;
      },
      emit: () => {},
    });

    const check = (ctx: string) => {
      const st = cw.state();
      if (st.ready) assert(st.open, `${ctx}: ready without open`);
      if (st.error !== undefined) {
        assert(!st.open && !st.ready, `${ctx}: error while open/ready`);
      }
      assertEquals(
        cw.target() !== undefined,
        st.ready,
        `${ctx}: target() disagrees with ready`,
      );
    };

    for (let step = 0; step < 30; step++) {
      const act = rng.int(5);
      const cur = wins.at(-1);
      if (act === 0) cw.request({ open: true });
      else if (act === 1) cw.request({ open: false });
      else if (act === 2 && cur) cw.ready(rng.bool(0.8) ? cur.id : "other");
      else if (act === 3 && cur) {
        for (const h of [...cur.handlers]) h();
      } else cw.close();
      check(`seed=${seed} step=${step}`);
    }

    cw.close();
    check(`seed=${seed} final`);
    for (const w of wins) {
      assertEquals(
        w.handlers.size,
        0,
        `seed=${seed}: leaked onClosed on ${w.id}`,
      );
    }
  }
});

Deno.test("property: PopupMenuWindows detaches parentOffs on win.onClosed and leaks zero listeners across 250 traces", () => {
  for (let seed = 1; seed <= 250; seed++) {
    const rng = mulberry32(seed * 2891336453);
    const parentWin = new TrackedRuntimeWin();
    const wins: {
      id: string;
      rt: TrackedRuntimeWin;
      handlers: Set<() => void>;
      win: OpenedPopupMenu;
    }[] = [];
    let now = 1000;
    let nextOpenId = 1;

    const mgr = new PopupMenuWindows();
    mgr.install({
      open: () => {
        const id = `pm-${wins.length + 1}`;
        const rt = new TrackedRuntimeWin();
        const handlers = new Set<() => void>();
        const rec = {
          id,
          rt,
          handlers,
          win: undefined as unknown as OpenedPopupMenu,
        };
        rec.win = {
          id,
          window: rt,
          focus: () => {},
          close: () => {
            for (const h of [...handlers]) h();
          },
          onClosed: (h) => {
            handlers.add(h);
            return () => void handlers.delete(h);
          },
        };
        wins.push(rec);
        return rec.win;
      },
      parent: (id) => (id === "main" ? parentWin : undefined),
      emitState: () => {},
      emitResult: () => {},
      focusParent: () => {},
      now: () => now,
    });

    let lastOpenId = 0;
    for (let step = 0; step < 30; step++) {
      now += rng.bool() ? 50 : 250;
      const act = rng.int(9);
      const cur = wins.at(-1);
      if (act === 0) {
        lastOpenId = nextOpenId++;
        mgr.open("main", {
          openId: lastOpenId,
          at: { x: 10, y: 10 },
          entries: [{ kind: "item", id: "a", actionKey: "k", label: "A" }],
          label: "Menu",
          viewport: { width: 800, height: 600 },
          child: rng.bool(),
        });
      } else if (act === 1 && cur) {
        mgr.ready(cur.id);
      } else if (act === 2 && cur) {
        mgr.pick(cur.id, lastOpenId, "k", "a", false);
      } else if (act === 3 && cur) {
        mgr.dismiss(cur.id, rng.bool() ? lastOpenId : undefined);
      } else if (act === 4) {
        mgr.close("main", rng.bool() ? lastOpenId : undefined);
      } else if (act === 5) {
        parentWin.emit(
          rng.pick(["move", "resize", "minimize", "enterfullscreen"]),
        );
      } else if (act === 6 && cur) {
        cur.rt.emit("blur");
      } else if (act === 7 && cur) {
        // OS closes popup window externally: parentOffs MUST be detached!
        for (const h of [...cur.handlers]) h();
        if (!mgr.owns(cur.id)) {
          assertEquals(
            parentWin.listenerCount(),
            0,
            `seed=${seed}: leaked parentOffs after win.onClosed`,
          );
        }
      } else {
        mgr.dispose("main");
      }
    }

    mgr.dispose("main");
    assertEquals(
      parentWin.listenerCount(),
      0,
      `seed=${seed}: leaked parent listeners`,
    );
    for (const w of wins) {
      assertEquals(
        w.rt.listenerCount(),
        0,
        `seed=${seed}: leaked popup listeners`,
      );
      assertEquals(
        w.handlers.size,
        0,
        `seed=${seed}: leaked onClosed handlers`,
      );
    }
  }
});

// =============================================================================
// 6. RfbClient chunk-splitting & adversarial fuzzing property tests
// =============================================================================

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function buildValidRfbStream(rng: Rng): {
  bytes: Uint8Array;
  expectedRawRects: number;
  expectedCopyRects: number;
  expectedResizes: number;
  expectedClipboards: string[];
} {
  const te = new TextEncoder();
  const parts: Uint8Array[] = [];
  // Server version 3.8
  parts.push(te.encode("RFB 003.008\n"));
  // Security types: [1 (None)]
  parts.push(new Uint8Array([1, 1]));
  // SecurityResult: 0 (OK)
  parts.push(new Uint8Array([0, 0, 0, 0]));
  // ServerInit: 8x6 desktop named "PropVNC"
  const name = te.encode("PropVNC");
  const init = new Uint8Array(24 + name.length);
  const idv = new DataView(init.buffer);
  idv.setUint16(0, 8, false);
  idv.setUint16(2, 6, false);
  init[4] = 32; // bpp
  init[5] = 24; // depth
  init[6] = 0; // little endian
  init[7] = 1; // true color
  idv.setUint16(8, 255, false);
  idv.setUint16(10, 255, false);
  idv.setUint16(12, 255, false);
  init[14] = 0;
  init[15] = 8;
  init[16] = 16;
  idv.setUint32(20, name.length, false);
  init.set(name, 24);
  parts.push(init);

  let expectedRawRects = 0;
  let expectedCopyRects = 0;
  let expectedResizes = 0;
  const expectedClipboards: string[] = [];

  const msgCount = 2 + rng.int(5);
  for (let m = 0; m < msgCount; m++) {
    const kind = rng.int(4);
    if (kind === 0) {
      // FramebufferUpdate with 1 Raw rect (2x2)
      const fb = new Uint8Array(4 + 12 + 2 * 2 * 4);
      const dv = new DataView(fb.buffer);
      fb[0] = 0;
      dv.setUint16(2, 1, false);
      dv.setUint16(4, 1, false);
      dv.setUint16(6, 1, false);
      dv.setUint16(8, 2, false);
      dv.setUint16(10, 2, false);
      dv.setInt32(12, RFB_ENC_RAW, false);
      parts.push(fb);
      expectedRawRects++;
    } else if (kind === 1) {
      // FramebufferUpdate with 1 CopyRect
      const fb = new Uint8Array(4 + 12 + 4);
      const dv = new DataView(fb.buffer);
      fb[0] = 0;
      dv.setUint16(2, 1, false);
      dv.setUint16(4, 2, false);
      dv.setUint16(6, 2, false);
      dv.setUint16(8, 2, false);
      dv.setUint16(10, 2, false);
      dv.setInt32(12, RFB_ENC_COPY_RECT, false);
      dv.setUint16(16, 0, false);
      dv.setUint16(18, 0, false);
      parts.push(fb);
      expectedCopyRects++;
    } else if (kind === 2) {
      // FramebufferUpdate with DesktopSize pseudo-encoding
      const fb = new Uint8Array(4 + 12);
      const dv = new DataView(fb.buffer);
      fb[0] = 0;
      dv.setUint16(2, 1, false);
      dv.setUint16(8, 16, false);
      dv.setUint16(10, 12, false);
      dv.setInt32(12, RFB_ENC_DESKTOP_SIZE, false);
      parts.push(fb);
      expectedResizes++;
    } else {
      // ServerCutText
      const text = `clip-${m}`;
      const tb = te.encode(text);
      const cut = new Uint8Array(8 + tb.length);
      const dv = new DataView(cut.buffer);
      cut[0] = 3;
      dv.setUint32(4, tb.length, false);
      cut.set(tb, 8);
      parts.push(cut);
      expectedClipboards.push(text);
    }
  }

  return {
    bytes: concatBytes(parts),
    expectedRawRects,
    expectedCopyRects,
    expectedResizes,
    expectedClipboards,
  };
}

Deno.test("property: RfbClient decodes identically across arbitrary chunk splits and survives adversarial fuzzing across 250 traces", () => {
  for (let seed = 1; seed <= 250; seed++) {
    const rng = mulberry32(seed * 1103515245);

    // Part A: valid stream split into arbitrary random chunks (including 0-byte and 1-byte chunks).
    const valid = buildValidRfbStream(rng);
    let rawRects = 0;
    let copyRects = 0;
    let resizes = 0;
    const clipboards: string[] = [];
    let errors = 0;

    const client = new RfbClient({
      callbacks: {
        send: () => {},
        onRawRect: () => rawRects++,
        onCopyRect: () => copyRects++,
        onResize: () => resizes++,
        onClipboard: (t) => clipboards.push(t),
        onError: () => errors++,
      },
    });

    let off = 0;
    while (off < valid.bytes.length) {
      const size = rng.bool(0.1) ? 0 : 1 + rng.int(11);
      const end = Math.min(valid.bytes.length, off + size);
      client.feed(valid.bytes.subarray(off, end));
      off = end;
    }

    assertEquals(errors, 0, `seed=${seed}: unexpected error on valid stream`);
    assertEquals(client.phase, "ready", `seed=${seed}: did not reach ready`);
    assertEquals(client.desktopName, "PropVNC");
    assertEquals(rawRects, valid.expectedRawRects, `seed=${seed}: raw rects`);
    assertEquals(
      copyRects,
      valid.expectedCopyRects,
      `seed=${seed}: copy rects`,
    );
    assertEquals(resizes, valid.expectedResizes, `seed=${seed}: resizes`);
    assertEquals(
      clipboards,
      valid.expectedClipboards,
      `seed=${seed}: clipboards`,
    );

    // Part B: adversarial / fuzzed byte stream (valid prefix + mutated suffix, or pure random bytes).
    const fuzzClient = new RfbClient({
      callbacks: {
        send: () => {},
        onError: () => {},
      },
    });
    const fuzzBytes = new Uint8Array(valid.bytes);
    const mutateFrom = rng.bool(0.5) ? 0 : rng.int(fuzzBytes.length);
    for (let i = mutateFrom; i < fuzzBytes.length; i++) {
      if (rng.bool(0.4)) fuzzBytes[i] = rng.int(256);
    }
    let fOff = 0;
    while (fOff < fuzzBytes.length) {
      const step = 1 + rng.int(9);
      const fEnd = Math.min(fuzzBytes.length, fOff + step);
      fuzzClient.feed(fuzzBytes.subarray(fOff, fEnd));
      fOff = fEnd;
    }
    assert(
      typeof fuzzClient.phase === "string",
      `seed=${seed}: invalid phase after fuzz`,
    );
  }
});
