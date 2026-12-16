import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  createNamedSession,
  deleteNamedSession,
  duplicateNamedSession,
  exportNamedSessionsJson,
  filterNamedSessions,
  importNamedSessionsJson,
  MAX_NAMED_SESSIONS,
  NAMED_SESSIONS_STORAGE_KEY,
  NamedSessionStore,
  PTD_PERSISTENCE_CAPABILITY,
  renameNamedSession,
  sanitizeNamedSessionsPayload,
  SESSION_COLORS,
  slugifySessionName,
  summarizeSessionSnapshot,
  togglePinNamedSession,
  updateNamedSession,
  type WindowSnapshot,
} from "../lib/workspace/named-sessions.ts";
import { DEFAULT_LAYOUT_OPTIONS } from "../lib/layout/mod.ts";
import { SHELL_PROFILE } from "../lib/ssh-ui.ts";
import type { SettingsStorage, TerminalEntry } from "../lib/workspace/store.ts";
import type { TileSnapshot } from "../lib/workspace/session.ts";

class MemoryStorage implements SettingsStorage {
  #map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#map.set(key, value);
  }
  removeItem(key: string): void {
    this.#map.delete(key);
  }
}

function makeEntry(
  id: string,
  title: string,
  extra: Partial<TerminalEntry> = {},
): TerminalEntry {
  return {
    id,
    title,
    createdAt: 1_000,
    lastUsedAt: 1_000,
    exited: false,
    exitCode: null,
    activity: false,
    ...extra,
  };
}

function makeSnapshot(
  items: readonly { entry: TerminalEntry; tile: TileSnapshot }[],
): WindowSnapshot {
  const terminals = items.map((x) => x.entry);
  const mru = terminals.map((t) => t.id);
  const tiles: Record<string, TileSnapshot> = {};
  for (const x of items) tiles[x.entry.id] = x.tile;
  return {
    v: 1,
    seq: items.length,
    terminals,
    mru,
    order: [...mru],
    layout: { ...DEFAULT_LAYOUT_OPTIONS },
    previousPattern: null,
    tiles,
    view: "tiled",
  };
}

function shellItem(id: string, title: string, cwd?: string) {
  return {
    entry: makeEntry(id, title),
    tile: {
      ptyId: `pty-${id}`,
      profile: SHELL_PROFILE,
      ...(cwd ? { cwd } : {}),
    } as TileSnapshot,
  };
}

function agentItem(id: string, title: string, cwd: string) {
  const chat = { cwd };
  return {
    entry: makeEntry(id, title, { chat }),
    tile: { chat, rows: [] } as TileSnapshot,
  };
}

function webItem(id: string, url: string, title?: string) {
  const web = title ? { url, title } : { url };
  return {
    entry: makeEntry(id, title ?? url, { web }),
    tile: { web } as TileSnapshot,
  };
}

function editorItem(id: string, path: string, root?: string) {
  const editor = root
    ? { path, root, mode: "code" as const }
    : { path, mode: "code" as const };
  return {
    entry: makeEntry(id, path, { editor }),
    tile: { editor } as TileSnapshot,
  };
}

function scmItem(id: string, root: string) {
  const scm = { root };
  return {
    entry: makeEntry(id, "Git", { scm }),
    tile: { scm } as TileSnapshot,
  };
}

Deno.test("named sessions: summarizeSessionSnapshot across all tile types", () => {
  const empty = makeSnapshot([]);
  assertEquals(summarizeSessionSnapshot(empty), "Empty session");

  const mixed = makeSnapshot([
    shellItem("t1", "zsh", "/repo/api"),
    shellItem("t2", "tests", "/repo/api"),
    shellItem("t3", "logs", "/var/log"),
    agentItem("t4", "Claude", "/repo/api"),
    webItem("t5", "https://docs.deno.com", "Deno Docs"),
    webItem("t6", "https://localhost:3000", "Local App"),
  ]);
  assertEquals(
    summarizeSessionSnapshot(mixed),
    "3 terminals · 1 agent · 2 web",
  );

  const fullStack = makeSnapshot([
    shellItem("t1", "dev", "/proj"),
    shellItem("t2", "worker", "/proj"),
    editorItem("t3", "/proj/src/main.ts", "/proj"),
    scmItem("t4", "/proj"),
    webItem("t5", "https://example.com"),
    {
      entry: makeEntry("t6", "Fleet", { fleet: { tab: "overview" } }),
      tile: { fleet: { tab: "overview" } },
    },
    {
      entry: makeEntry("t7", "VNC", {
        vnc: { connectionId: "v1", name: "Box", host: "10.0.0.5", port: 5900 },
      }),
      tile: {
        vnc: { connectionId: "v1", name: "Box", host: "10.0.0.5", port: 5900 },
      },
    },
  ]);
  assertEquals(
    summarizeSessionSnapshot(fullStack),
    "2 terminals · 1 editor · 1 web · 1 scm · 1 remote · 1 fleet",
  );

  const extendedTiles = makeSnapshot([
    shellItem("t1", "zsh", "/proj"),
    {
      entry: makeEntry("t2", "Denext", {
        denext: { cwd: "/proj", tab: "routes" },
      }),
      tile: { denext: { cwd: "/proj", tab: "routes" } },
    },
    {
      entry: makeEntry("t3", "Tests", {
        tests: { cwd: "/proj", framework: "deno", tab: "tests" },
      }),
      tile: { tests: { cwd: "/proj", framework: "deno", tab: "tests" } },
    },
    {
      entry: makeEntry("t4", "API", {
        api: { url: "https://api.example.com", mode: "rest" },
      }),
      tile: { api: { url: "https://api.example.com", mode: "rest" } },
    },
    {
      entry: makeEntry("t5", "DB", {
        db: { engine: "sqlite", label: "app.db" },
      }),
      tile: { db: { engine: "sqlite", label: "app.db" } },
    },
    {
      entry: makeEntry("t6", "Containers", {
        containers: { tab: "containers", filter: "api" },
      }),
      tile: { containers: { tab: "containers", filter: "api" } },
    },
  ]);
  assertEquals(
    summarizeSessionSnapshot(extendedTiles),
    "1 terminal · 1 denext · 1 test · 1 api · 1 db · 1 container",
  );
  const savedExtended = createNamedSession("Full Platform", extendedTiles, {
    now: 5_000,
  });
  assertEquals(savedExtended.tileCount, 6);
  assertEquals(
    savedExtended.summary,
    "1 terminal · 1 denext · 1 test · 1 api · 1 db · 1 container",
  );
});

Deno.test("named sessions: create, update, rename, duplicate/fork, pin, delete lifecycle", () => {
  assertEquals(slugifySessionName("  API Refactor (v2)! "), "api-refactor-v2");
  assertEquals(slugifySessionName("   "), "session");

  const snap1 = makeSnapshot([shellItem("t1", "shell", "/work/api")]);
  const snap2 = makeSnapshot([
    shellItem("t1", "shell", "/work/api"),
    editorItem("t2", "/work/api/server.ts", "/work/api"),
  ]);

  const created = createNamedSession("Backend API", snap1, {
    color: SESSION_COLORS[0],
    tags: ["API", "backend", "api"],
    now: 10_000,
  });
  assertEquals(created.name, "Backend API");
  assertEquals(created.slug, "backend-api");
  assertEquals(created.tags, ["api", "backend"]);
  assertEquals(created.tileCount, 1);
  assertEquals(created.summary, "1 terminal");
  assertEquals(created.createdAt, 10_000);

  // Update snapshot
  let list = updateNamedSession([created], created.id, snap2, 20_000);
  assertEquals(list[0].tileCount, 2);
  assertEquals(list[0].summary, "1 terminal · 1 editor");
  assertEquals(list[0].updatedAt, 20_000);
  assertEquals(list[0].lastActiveAt, 20_000);

  // Rename + update color/tags
  list = renameNamedSession(list, created.id, "Core API v2", {
    color: SESSION_COLORS[1],
    tags: ["core"],
    now: 25_000,
  });
  assertEquals(list[0].name, "Core API v2");
  assertEquals(list[0].slug, "core-api-v2");
  assertEquals(list[0].color, SESSION_COLORS[1]);
  assertEquals(list[0].tags, ["core"]);

  // Pin / unpin
  list = togglePinNamedSession(list, created.id, 26_000);
  assertEquals(list[0].pinned, true);
  list = togglePinNamedSession(list, created.id, 27_000);
  assertEquals(list[0].pinned, undefined);

  // Duplicate / fork
  const dup = duplicateNamedSession(
    list,
    created.id,
    "Core API Experiment",
    30_000,
  );
  assert(dup.forked !== null);
  assertNotEquals(dup.forked.id, created.id);
  assertEquals(dup.forked.name, "Core API Experiment");
  assertEquals(dup.forked.tileCount, 2);
  assertEquals(dup.sessions.length, 2);
  // Fork has an independent deep-cloned snapshot
  dup.forked.snapshot.terminals[0].title = "mutated";
  const originalAfterFork = dup.sessions.find((s) => s.id === created.id)!;
  assertEquals(originalAfterFork.snapshot.terminals[0].title, "shell");

  // Delete
  list = deleteNamedSession(dup.sessions, created.id);
  assertEquals(list.length, 1);
  assertEquals(list[0].id, dup.forked.id);
});

Deno.test("named sessions: fuzzy filtering across name, tags, tile titles/cwds and pinned-first MRU ordering", () => {
  const sOldPinned = createNamedSession(
    "Infra Ops",
    makeSnapshot([
      shellItem("t1", "kubectl", "/home/ops/clusters"),
    ]),
    { pinned: true, tags: ["k8s", "prod"], now: 1_000 },
  );

  const sNewest = createNamedSession(
    "Frontend UI",
    makeSnapshot([
      shellItem("t1", "vite", "/src/web-dashboard"),
      webItem("t2", "https://localhost:5173", "Preview"),
    ]),
    { tags: ["react", "css"], now: 5_000 },
  );

  const sMid = createNamedSession(
    "Rust Daemon",
    makeSnapshot([
      shellItem("t1", "cargo", "/Users/dev/qutty-relay"),
      agentItem("t2", "Codex", "/Users/dev/qutty-relay"),
    ]),
    { tags: ["rust"], now: 3_000 },
  );

  const all = [sMid, sOldPinned, sNewest];

  // Empty query: pinned first, then MRU lastActiveAt descending
  const defaultOrder = filterNamedSessions(all, "");
  assertEquals(
    defaultOrder.map((s) => s.name),
    ["Infra Ops", "Frontend UI", "Rust Daemon"],
  );

  // Match by tag
  assertEquals(
    filterNamedSessions(all, "k8s").map((s) => s.name),
    ["Infra Ops"],
  );

  // Match by tile cwd
  assertEquals(
    filterNamedSessions(all, "qutty-relay").map((s) => s.name),
    ["Rust Daemon"],
  );

  // Match by tile title / web URL
  assertEquals(
    filterNamedSessions(all, "5173").map((s) => s.name),
    ["Frontend UI"],
  );

  // Fuzzy subsequence match across name
  assertEquals(
    filterNamedSessions(all, "frntui").map((s) => s.name),
    ["Frontend UI"],
  );

  // Multi-token match combining name + tile cwd
  assertEquals(
    filterNamedSessions(all, "rust cargo").map((s) => s.name),
    ["Rust Daemon"],
  );

  // Non-matching query
  assertEquals(filterNamedSessions(all, "nonexistent-xyz"), []);
});

Deno.test("named sessions: sanitization of corrupted storage payloads and size capping", () => {
  const storage = new MemoryStorage();

  // Malformed JSON
  storage.setItem(NAMED_SESSIONS_STORAGE_KEY, "{broken json");
  const store1 = new NamedSessionStore(storage);
  assertEquals(store1.list(), []);
  assertEquals(store1.activeId(), null);

  // Partially corrupted entries + bad colors/tags + unknown activeId
  const validSnap = makeSnapshot([shellItem("t1", "zsh", "/tmp")]);
  const clean = sanitizeNamedSessionsPayload({
    v: 1,
    activeId: "ghost-id",
    sessions: [
      null,
      { id: "", name: "Missing ID", snapshot: validSnap },
      { id: "bad-snap", name: "Broken Snap", snapshot: { v: 99 } },
      {
        id: "good-1",
        name: "  Clean   Session  ",
        color: "not-a-hex",
        tags: ["Valid", 42, "valid", "  Ops "],
        pinned: true,
        createdAt: -5,
        snapshot: validSnap,
      },
      // Duplicate ID should be ignored
      {
        id: "good-1",
        name: "Duplicate",
        snapshot: validSnap,
      },
    ],
  }, 50_000);

  assertEquals(clean.activeId, null);
  assertEquals(clean.sessions.length, 1);
  assertEquals(clean.sessions[0].id, "good-1");
  assertEquals(clean.sessions[0].name, "Clean Session");
  assertEquals(clean.sessions[0].color, undefined);
  assertEquals(clean.sessions[0].tags, ["valid", "ops"]);
  assertEquals(clean.sessions[0].pinned, true);
  assertEquals(clean.sessions[0].createdAt, 50_000);

  // Size capping at MAX_NAMED_SESSIONS: pinned sessions survive eviction over newer unpinned ones
  const many = Array.from(
    { length: MAX_NAMED_SESSIONS + 10 },
    (_, i) =>
      createNamedSession(`Session ${i}`, validSnap, {
        id: `s-${i}`,
        pinned: i === 0,
        now: 1_000 + i * 10,
      }),
  );
  const capped = sanitizeNamedSessionsPayload({ v: 1, sessions: many });
  assertEquals(capped.sessions.length, MAX_NAMED_SESSIONS);
  assert(
    capped.sessions.some((s) => s.id === "s-0"),
    "pinned oldest session must not be evicted",
  );
  assert(
    !capped.sessions.some((s) => s.id === "s-1"),
    "oldest unpinned session should be evicted past cap",
  );
});

Deno.test("named sessions: JSON export/import round-trip with duplicate ID remapping", () => {
  const s1 = createNamedSession(
    "Alpha",
    makeSnapshot([
      shellItem("t1", "bash", "/alpha"),
    ]),
    { id: "ns-alpha", tags: ["alpha"], color: "#58a6ff", now: 10_000 },
  );
  const s2 = createNamedSession(
    "Beta",
    makeSnapshot([
      editorItem("t1", "/beta/index.ts", "/beta"),
    ]),
    { id: "ns-beta", pinned: true, now: 20_000 },
  );

  const json = exportNamedSessionsJson([s1, s2], 30_000);

  // Fresh import preserves IDs and metadata
  const fresh = importNamedSessionsJson(json, [], 40_000);
  assertEquals(fresh.skipped, 0);
  assertEquals(fresh.imported.length, 2);
  assertEquals(fresh.merged.length, 2);
  assertEquals(fresh.merged[0].id, "ns-beta");
  assertEquals(fresh.merged[0].pinned, true);

  // Importing again on top of existing sessions remaps duplicate IDs instead of clobbering
  const again = importNamedSessionsJson(json, fresh.merged, 50_000);
  assertEquals(again.skipped, 0);
  assertEquals(again.imported.length, 2);
  assertEquals(again.merged.length, 4);
  const uniqueIds = new Set(again.merged.map((s) => s.id));
  assertEquals(uniqueIds.size, 4);
  assert(
    again.imported.every((s) => s.id !== "ns-alpha" && s.id !== "ns-beta"),
  );

  // Corrupted JSON & partial array
  const invalid = importNamedSessionsJson("not json", [s1]);
  assertEquals(invalid.imported.length, 0);
  assertEquals(invalid.skipped, 1);
  assertEquals(invalid.merged.length, 1);
});

Deno.test("named sessions: NamedSessionStore active-session auto-checkpoint before switch", () => {
  const storage = new MemoryStorage();
  const store = new NamedSessionStore(storage);

  const snapAInitial = makeSnapshot([shellItem("t1", "a-1", "/proj-a")]);
  const snapAUpdated = makeSnapshot([
    shellItem("t1", "a-1", "/proj-a"),
    webItem("t2", "https://docs.rs", "Docs"),
  ]);
  const snapB = makeSnapshot([
    shellItem("t1", "b-1", "/proj-b"),
    agentItem("t2", "Claude", "/proj-b"),
  ]);

  const a = store.create("Project A", snapAInitial, { now: 1_000 });
  assertEquals(store.activeId(), a.id);

  const b = store.create("Project B", snapB, { now: 2_000, activate: false });
  assertEquals(
    store.activeId(),
    a.id,
    "activate: false keeps Project A active",
  );

  // Switch from A -> B while passing A's modified live workspace snapshot
  const switched = store.switchTo(b.id, snapAUpdated, 5_000);
  assert(switched !== null);
  assertEquals(switched.id, b.id);
  assertEquals(store.activeId(), b.id);
  assertEquals(switched.lastActiveAt, 5_000);

  // Verify A was automatically checkpointed before switching away
  const savedA = store.get(a.id)!;
  assertEquals(savedA.tileCount, 2);
  assertEquals(savedA.summary, "1 terminal · 1 web");
  assertEquals(savedA.updatedAt, 5_000);

  // Reloading from localStorage preserves activeId and checkpointed snapshots
  const reloaded = new NamedSessionStore(storage);
  assertEquals(reloaded.activeId(), b.id);
  assertEquals(reloaded.get(a.id)?.summary, "1 terminal · 1 web");
  assertEquals(reloaded.get(b.id)?.summary, "1 terminal · 1 agent");

  // Deleting active session clears activeId cleanly
  assertEquals(reloaded.delete(b.id), true);
  assertEquals(reloaded.activeId(), null);
});

Deno.test("named sessions: PTD_PERSISTENCE_CAPABILITY status labels", () => {
  assertEquals(PTD_PERSISTENCE_CAPABILITY.sidecarName, "ptyd");
  assertEquals(PTD_PERSISTENCE_CAPABILITY.configFlag, "keepAcrossUpdates");

  const webStatus = PTD_PERSISTENCE_CAPABILITY.detect({ desktop: false });
  assertEquals(webStatus.resilient, false);
  assertEquals(webStatus.label, "Local snapshot");

  const desktopStatus = PTD_PERSISTENCE_CAPABILITY.detect({ desktop: true });
  assertEquals(desktopStatus.resilient, true);
  assertEquals(desktopStatus.label, "Survives app updates");

  const denext431 = PTD_PERSISTENCE_CAPABILITY.detect({
    desktop: true,
    denextVersion: "4.31.0",
  });
  assertEquals(denext431.resilient, true);
  assertEquals(denext431.label, "Survives app updates");
  assert(denext431.detail.includes("keepAcrossUpdates: true"));

  const olderDenext = PTD_PERSISTENCE_CAPABILITY.detect({
    desktop: true,
    denextVersion: "4.30.0",
  });
  assertEquals(olderDenext.resilient, false);
  assertEquals(olderDenext.label, "Local snapshot");
});
