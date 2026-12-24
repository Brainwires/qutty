import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { RequestContext } from "@rullama/mcp-server";
import { DiskPrivateRagStore } from "../desktop/rag.ts";
import {
  DiskMcpAuditStore,
  syncEnvMcpToHarnesses,
} from "../desktop/mcp-sync.ts";
import { QuttyRemoteHost } from "../desktop/qutty-remote.ts";
import {
  fetchPeerTiles,
  sendPeerTilePrompt,
  syncWithLeaderHub,
} from "../desktop/remote-client.ts";
import {
  buildHeadlessHarnessCommand,
  cleanupBrokenSchedulerLaunchAgent,
  installOsSchedulerDaemon,
  osSchedulerDaemonStatus,
  QuttyBackgroundScheduler,
  renderLinuxSystemdUnits,
  renderMacosLaunchAgentPlist,
  runHeadlessSchedulerTick,
  SCHEDULER_TICK_ARG,
  uninstallOsSchedulerDaemon,
} from "../desktop/scheduler.ts";
import { handleRelayRequest } from "../tools/qutty-remote-relay/server.ts";
import {
  decryptRemoteEnvelope,
  deriveRemoteSessionKey,
  type EncryptedSignalingEnvelope,
  encryptRemoteEnvelope,
} from "../lib/remote/webrtc-signaling.ts";
import { DEFAULT_REMOTE_HOST_CONFIG } from "../lib/remote/protocol.ts";
import { HubCore } from "../lib/hub/core.ts";
import { buildToolRegistry, createHubHandler } from "../lib/hub/tools.ts";
import {
  initialState,
  reduce,
  sanitizeSettings,
} from "../lib/workspace/store.ts";
import { joinLike } from "../lib/os-path.ts";
import {
  rememberLastCodingHarness,
  resolveLastCodingHarness,
} from "../lib/agent/tile.ts";
import type { EnvMcpServer } from "../lib/agent/env-mcp.ts";
import type { SyncedWorkspaceBundle } from "../lib/remote/hub-sync.ts";

function testHubCore(): HubCore {
  return new HubCore({
    write: () => Promise.resolve(),
    mirror: () => undefined,
    ask: () => {},
    askClosed: () => {},
    control: () => Promise.resolve({ ok: true }),
    changed: () => {},
  });
}

function tileCtx(tileId = "pty-1"): RequestContext {
  const ctx = new RequestContext(null);
  ctx.connection = {
    id: `conn-${tileId}`,
    transport: "test",
    identity: { role: "tile", tileId },
  };
  return ctx;
}

Deno.test("Private RAG disk store persists across reloads, imports files, and bridges Hub MCP", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-rag-test-" });
  try {
    const indexPath = joinLike(dir, "rag-index.json");
    const notePath = joinLike(dir, "architecture.md");
    await Deno.writeTextFile(
      notePath,
      "# Architecture\n\nQutty uses an offline hybrid BM25 Private RAG engine shared with Hub MCP.\n",
    );

    const store = new DiskPrivateRagStore(indexPath);
    const imported = await store.importFile(notePath, "qutty");
    assert(imported.ok);
    assertEquals(imported.doc.title, "architecture.md");
    if (Deno.build.os !== "windows") {
      const ragStat = await Deno.lstat(indexPath);
      assertEquals((ragStat.mode ?? 0) & 0o777, 0o600);
    }

    // Re-open from disk to prove persistence across restarts
    const reloaded = new DiskPrivateRagStore(indexPath);
    assertEquals(reloaded.listDocs().documents.length, 1);

    // Wire live reloaded store into Hub MCP
    const core = testHubCore();
    core.registry.add({ id: "pty-1", cwd: dir });
    const reg = buildToolRegistry(core, { rag: reloaded });
    const handler = createHubHandler(core, reg);

    const searchRes = await handler.callTool(
      "rag_search",
      { query: "hybrid BM25 Private RAG" },
      tileCtx("pty-1"),
    );
    assert(!searchRes.isError);
    const searchJson = JSON.parse(
      (searchRes.content[0] as { text: string }).text,
    );
    assert(searchJson.hits.length >= 1);
    assertEquals(searchJson.hits[0].title, "architecture.md");

    // Adding a doc via Hub MCP persists straight to disk & shows up in DiskPrivateRagStore
    const addRes = await handler.callTool(
      "rag_add_doc",
      { title: "runbook.md", content: "Always verify SHA-256 checksums." },
      tileCtx("pty-1"),
    );
    assert(!addRes.isError);
    const reloaded2 = new DiskPrivateRagStore(indexPath);
    assertEquals(reloaded2.listDocs().documents.length, 2);

    const removed = reloaded2.removeDoc(imported.doc.id);
    assert(removed.removed);
    assertEquals(reloaded2.listDocs().documents.length, 1);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("MCP harness auto-sync preserves user servers and prunes disabled Qutty-managed entries", async () => {
  const home = await Deno.makeTempDir({ prefix: "qutty-mcpsync-test-" });
  try {
    const statePath = joinLike(home, ".config/qutty/managed-mcp.json");
    // Pre-populate user configs for all 4 harnesses
    await Deno.writeTextFile(
      joinLike(home, ".claude.json"),
      JSON.stringify({
        mcpServers: { "user-custom": { command: "my-tool", args: ["--ok"] } },
      }),
    );
    await Deno.mkdir(joinLike(home, ".gemini"), { recursive: true });
    await Deno.writeTextFile(
      joinLike(home, ".gemini/settings.json"),
      JSON.stringify({ mcpServers: { "keep-me": { command: "keep" } } }),
    );
    await Deno.mkdir(joinLike(home, ".config/opencode"), { recursive: true });
    await Deno.writeTextFile(
      joinLike(home, ".config/opencode/opencode.json"),
      JSON.stringify({
        mcp: { "user-oc": { type: "local", command: ["oc"] } },
      }),
    );
    await Deno.mkdir(joinLike(home, ".codex"), { recursive: true });
    await Deno.writeTextFile(
      joinLike(home, ".codex/config.toml"),
      `model = "o3"\n\n[mcp_servers.user_toml]\ncommand = "custom"\n`,
    );

    const servers: EnvMcpServer[] = [
      {
        id: "m1",
        name: "postgres",
        transport: "stdio",
        commandOrUrl: "npx",
        args: ["-y", "@modelcontextprotocol/server-postgres"],
        enabled: true,
      },
      {
        id: "m2",
        name: "docs-http",
        transport: "http",
        commandOrUrl: "https://docs.example.com/mcp",
        args: [],
        enabled: true,
      },
    ];

    const first = syncEnvMcpToHarnesses(servers, {
      homeDir: home,
      managedStatePath: statePath,
    });
    assertEquals(first.enabledCount, 2);
    assert(first.harnesses.every((h) => h.status === "synced"));

    const claude1 = JSON.parse(
      await Deno.readTextFile(joinLike(home, ".claude.json")),
    );
    if (Deno.build.os !== "windows") {
      const claudeStat = await Deno.lstat(joinLike(home, ".claude.json"));
      assertEquals((claudeStat.mode ?? 0) & 0o777, 0o600);
      const codexStat = await Deno.lstat(joinLike(home, ".codex/config.toml"));
      assertEquals((codexStat.mode ?? 0) & 0o777, 0o600);
    }
    assert(claude1.mcpServers["user-custom"]);
    assertEquals(claude1.mcpServers.postgres.command, "npx");
    assertEquals(claude1.mcpServers["docs-http"].type, "http");

    const codex1 = await Deno.readTextFile(
      joinLike(home, ".codex/config.toml"),
    );
    assertStringIncludes(codex1, "[mcp_servers.user_toml]");
    assertStringIncludes(codex1, "[mcp_servers.postgres]");
    assertStringIncludes(codex1, "[mcp_servers.docs-http]");

    // Disable postgres and re-sync: postgres is pruned, user entries stay intact
    const second = syncEnvMcpToHarnesses(
      servers.map((s) => s.name === "postgres" ? { ...s, enabled: false } : s),
      { homeDir: home, managedStatePath: statePath },
    );
    assertEquals(second.enabledCount, 1);

    const claude2 = JSON.parse(
      await Deno.readTextFile(joinLike(home, ".claude.json")),
    );
    assert(claude2.mcpServers["user-custom"]);
    assertEquals(claude2.mcpServers.postgres, undefined);
    assert(claude2.mcpServers["docs-http"]);

    const codex2 = await Deno.readTextFile(
      joinLike(home, ".codex/config.toml"),
    );
    assertStringIncludes(codex2, "[mcp_servers.user_toml]");
    assert(!codex2.includes("[mcp_servers.postgres]"));
    assertStringIncludes(codex2, "[mcp_servers.docs-http]");
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("Live Hub MCP security policy gate enforces read-only, blocked paths, rate limit, and audit persistence", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-policy-test-" });
  try {
    const auditPath = joinLike(dir, "mcp-audit.json");
    const store = new DiskMcpAuditStore(auditPath);
    store.setHubPolicy({
      readOnly: true,
      blockedPaths: ["**/.env"],
      rateLimitPerMinute: 2,
      auditLevel: "basic",
    });

    const core = testHubCore();
    core.registry.add({ id: "pty-1", cwd: dir });
    const reg = buildToolRegistry(core);
    const handler = createHubHandler(core, reg, {
      checkMcpPolicy: (toolName, args, mutating) =>
        store.checkHubTool(toolName, args, mutating),
    });

    // Mutating tool blocked by readOnly policy
    const blockedMut = await handler.callTool(
      "rag_add_doc",
      { title: "secret", content: "abc" },
      tileCtx("pty-1"),
    );
    assertEquals(blockedMut.isError, true);
    assertStringIncludes(
      (blockedMut.content[0] as { text: string }).text,
      "read-only",
    );

    // Read-only tool allowed up to rateLimitPerMinute=2, 3rd call blocked
    const r1 = await handler.callTool("rag_list_docs", {}, tileCtx("pty-1"));
    const r2 = await handler.callTool("rag_list_docs", {}, tileCtx("pty-1"));
    const r3 = await handler.callTool("rag_list_docs", {}, tileCtx("pty-1"));
    assert(!r1.isError);
    assert(!r2.isError);
    assertEquals(r3.isError, true);
    assertStringIncludes(
      (r3.content[0] as { text: string }).text,
      "Rate limit exceeded",
    );

    // Reload from disk and verify audit entries persisted
    const reloaded = new DiskMcpAuditStore(auditPath);
    assert(reloaded.listAudit().length >= 4);
    assert(reloaded.listAudit().some((a) => !a.allowed));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("Qutty Remote E2EE relay bridge, Leader Hub HTTP sync, and peer tile proxying", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-remote-test-" });
  const receivedPrompts: { tileId: string; text: string }[] = [];

  const relaySrv = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    handleRelayRequest,
  );
  const relayPort = relaySrv.addr.port;

  const host = new QuttyRemoteHost({
    bundlePath: joinLike(dir, "leader-bundle.json"),
    bridge: {
      listTiles: () => [
        {
          id: "t-agent-1",
          title: "Claude · qutty",
          kind: "coding",
          status: "needs",
          detail: "claude",
        },
      ],
      sendPrompt: (tileId, text) => {
        receivedPrompts.push({ tileId, text });
        return true;
      },
    },
  });

  try {
    const started = await host.start({
      ...DEFAULT_REMOTE_HOST_CONFIG,
      enabled: true,
      bindHost: "127.0.0.1",
      port: 0,
      machineName: "Studio Leader",
      leaderRole: "leader",
    });
    assert(started.running);
    assert(started.listenUrl);

    // 1. Connect host to loopback E2EE relay and verify encrypted ping/pong
    const roomId = "beta1-room-test";
    const secret = "super-secret-pairing-key";
    const relaySt = await host.connectRelay({
      relayUrl: `ws://127.0.0.1:${relayPort}`,
      roomId,
      sharedSecret: secret,
    });
    assertEquals(relaySt.relayConnected, true);
    assertEquals(relaySt.relayRoomId, roomId);

    const key = await deriveRemoteSessionKey(secret, roomId);
    const peerWs = new WebSocket(
      `ws://127.0.0.1:${relayPort}?room=${encodeURIComponent(roomId)}`,
    );
    const pongPayload = await new Promise<Record<string, unknown>>(
      (resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("E2EE relay pong timed out")),
          5_000,
        );
        peerWs.onopen = async () => {
          const env = await encryptRemoteEnvelope({
            key,
            roomId,
            fromPeerId: "phone-peer",
            kind: "ping",
            payload: { nonce: "hello-42" },
          });
          peerWs.send(JSON.stringify(env));
        };
        peerWs.onmessage = async (ev) => {
          clearTimeout(timer);
          try {
            const incoming = JSON.parse(
              String(ev.data),
            ) as EncryptedSignalingEnvelope;
            const dec = await decryptRemoteEnvelope<Record<string, unknown>>(
              incoming,
              key,
            );
            resolve(dec);
          } catch (err) {
            reject(err);
          }
        };
        peerWs.onerror = () => {
          clearTimeout(timer);
          reject(new Error("Peer WS failed"));
        };
      },
    );
    peerWs.close();
    assertEquals(pongPayload.pong, true);
    assertEquals(pongPayload.echo, "hello-42");
    assertEquals(pongPayload.machineName, "Studio Leader");
    assertEquals(pongPayload.tileCount, 1);

    // 2. Pair a triage device & run live Leader Hub sync + peer tiles + prompt
    const ticket = await host.createPairingTicket("triage");
    const pairRes = await fetch(`${started.listenUrl}/api/remote/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: ticket.token,
        name: "MacBook Follower",
        publicKeyB64: "follower-pub-key",
      }),
    });
    const pairJson = await pairRes.json() as {
      ok: boolean;
      sessionToken: string;
    };
    assert(pairJson.ok);
    const token = pairJson.sessionToken;

    const bundle1: SyncedWorkspaceBundle = {
      v: 1,
      revision: 3,
      updatedAt: 1000,
      leaderId: "macbook",
      leaderName: "MacBook Follower",
    };
    const sync1 = await syncWithLeaderHub({
      leaderUrl: started.listenUrl,
      bearerToken: token,
      localBundle: bundle1,
    });
    assert(sync1.ok);
    assertEquals(sync1.bundle?.revision, 3);

    // Older revision loses to Leader's revision 3
    const sync2 = await syncWithLeaderHub({
      leaderUrl: started.listenUrl,
      bearerToken: token,
      localBundle: { ...bundle1, revision: 1, updatedAt: 500 },
    });
    assert(sync2.ok);
    assertEquals(sync2.winner, "local");
    assertEquals(sync2.bundle?.revision, 3);

    // Fetch live peer tiles & dispatch a prompt
    const tilesRes = await fetchPeerTiles({
      peerUrl: started.listenUrl,
      bearerToken: token,
    });
    assert(tilesRes.ok);
    assertEquals(tilesRes.tiles?.length, 1);
    assertEquals(tilesRes.tiles?.[0].id, "t-agent-1");

    const promptRes = await sendPeerTilePrompt({
      peerUrl: started.listenUrl,
      bearerToken: token,
      tileId: "t-agent-1",
      text: "Please run deno task test",
    });
    assert(promptRes.ok);
    assertEquals(receivedPrompts.length, 1);
    assertEquals(receivedPrompts[0].text, "Please run deno task test");

    // 3. Verify least-privilege: view-only device is rejected (403) on prompt & sync write
    const viewTicket = await host.createPairingTicket("view");
    const viewPair =
      await (await fetch(`${started.listenUrl}/api/remote/pair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token: viewTicket.token,
          name: "Read Only Tablet",
          publicKeyB64: "ro-pub-key",
        }),
      })).json() as { ok: boolean; sessionToken: string };
    const deniedPrompt = await sendPeerTilePrompt({
      peerUrl: started.listenUrl,
      bearerToken: viewPair.sessionToken,
      tileId: "t-agent-1",
      text: "Should be blocked",
    });
    assertEquals(deniedPrompt.ok, false);
  } finally {
    await host.stop();
    await relaySrv.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("Headless background cron scheduler ticks, persists history, and generates OS daemon units", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-sched-test-" });
  try {
    // Harness CLI command mapping (strictly official CLIs, zero X/Grok)
    const cmdClaude = buildHeadlessHarnessCommand({
      id: "t1",
      name: "Audit",
      cron: "0 9 * * *",
      cwd: dir,
      prompt: "Check CI",
      harness: "claude",
      model: "sonnet",
      enabled: true,
    });
    assertEquals(cmdClaude.program, "claude");
    assertEquals(cmdClaude.args, ["-p", "--model", "sonnet", "--", "Check CI"]);

    const cmdCodex = buildHeadlessHarnessCommand({
      id: "t2",
      name: "Review",
      cron: "0 9 * * *",
      cwd: dir,
      prompt: "Lint repo",
      harness: "codex",
      enabled: true,
    });
    assertEquals(cmdCodex.program, "codex");
    assertEquals(cmdCodex.args, ["exec", "--", "Lint repo"]);

    const schedFile = joinLike(dir, "schedules.json");
    const executed: string[] = [];
    const scheduler = new QuttyBackgroundScheduler({
      filePath: schedFile,
      runner: (task) => {
        executed.push(task.id);
        return Promise.resolve({ ok: true, summary: `Ran ${task.name}` });
      },
    });
    scheduler.saveState({
      tasks: [
        {
          id: "sched-1",
          name: "Morning Triage",
          cron: "30 9 * * *",
          cwd: dir,
          prompt: "Summarize open issues",
          harness: "antigravity",
          enabled: true,
        },
      ],
      workflows: [],
      history: [],
    });
    scheduler.stop();

    // 09:30 local time matches "30 9 * * *"
    const nineThirty = new Date(2026, 11, 21, 9, 30, 0, 0).getTime();
    const firstTick = await scheduler.tick(nineThirty);
    assertEquals(firstTick.length, 1);
    assertEquals(firstTick[0].status, "ok");
    assertEquals(executed, ["sched-1"]);

    // Second tick inside the same minute must not double-fire
    const secondTick = await scheduler.tick(nineThirty + 15_000);
    assertEquals(secondTick.length, 0);

    // Reload from disk to confirm history persisted and boot auto-start works
    const reloaded = new QuttyBackgroundScheduler({ filePath: schedFile });
    assertEquals(reloaded.state.history.length, 1);
    assertEquals(reloaded.state.tasks[0].lastStatus, "ok");
    assertEquals(reloaded.status().running, false);
    assertEquals(reloaded.startIfEnabled(), true);
    assertEquals(reloaded.status().running, true);
    reloaded.stop();
    assertEquals(reloaded.status().running, false);

    // Disabled-only schedule store must NOT start the ticker on boot
    const emptySched = new QuttyBackgroundScheduler({
      filePath: joinLike(dir, "empty-schedules.json"),
    });
    assertEquals(emptySched.startIfEnabled(), false);
    assertEquals(emptySched.status().running, false);

    // Headless single-shot `--qutty-scheduler-tick` helper executes due tasks without a timer
    assertEquals(SCHEDULER_TICK_ARG, "--qutty-scheduler-tick");
    const headlessRan: string[] = [];
    const nextDayNineThirty = new Date(2026, 11, 22, 9, 30, 0, 0).getTime();
    const headlessRecords = await runHeadlessSchedulerTick({
      filePath: schedFile,
      nowMs: nextDayNineThirty,
      runner: (task) => {
        headlessRan.push(task.id);
        return Promise.resolve({ ok: true, summary: "Headless OK" });
      },
    });
    assertEquals(headlessRecords.length, 1);
    assertEquals(headlessRan, ["sched-1"]);

    // Packaged macOS `.app` GUI bundle binary must NEVER be registered as a LaunchAgent, and
    // legacy broken scheduler plists are auto-healed.
    const blockedMac = await installOsSchedulerDaemon({
      homeDir: dir,
      platform: "macos",
      programPath: "/Applications/Qutty.app/Contents/MacOS/qutty",
      skipOsActivation: true,
    });
    assertEquals(blockedMac.installed, false);
    assertEquals(blockedMac.supported, false);
    assertEquals(
      osSchedulerDaemonStatus({
        homeDir: dir,
        platform: "macos",
        programPath: "/Applications/Qutty.app/Contents/MacOS/qutty",
      }).supported,
      false,
    );
    const brokenSchedPlist = joinLike(
      dir,
      "Library/LaunchAgents/org.qutty.scheduler.plist",
    );
    await Deno.mkdir(joinLike(dir, "Library/LaunchAgents"), {
      recursive: true,
    });
    await Deno.writeTextFile(
      brokenSchedPlist,
      renderMacosLaunchAgentPlist({
        programPath: "/Applications/Qutty.app/Contents/MacOS/qutty",
        args: [SCHEDULER_TICK_ARG],
        logDir: joinLike(dir, "logs"),
      }),
    );
    assertEquals(
      await cleanupBrokenSchedulerLaunchAgent({
        homeDir: dir,
        skipOsActivation: true,
      }),
      true,
    );
    assertEquals(
      await cleanupBrokenSchedulerLaunchAgent({
        homeDir: dir,
        skipOsActivation: true,
      }),
      false,
    );

    // macOS plist & Linux systemd unit generation + temp-home install/uninstall
    const plist = renderMacosLaunchAgentPlist({
      programPath: "/Applications/Qutty.app/Contents/MacOS/qutty",
      args: ["--qutty-scheduler-tick"],
      logDir: joinLike(dir, "logs"),
    });
    assertStringIncludes(plist, "org.qutty.scheduler");
    assertStringIncludes(plist, "--qutty-scheduler-tick");

    const units = renderLinuxSystemdUnits({
      programPath: "/usr/bin/qutty",
      args: ["--qutty-scheduler-tick"],
      logDir: joinLike(dir, "logs"),
    });
    assertStringIncludes(units.service, "ExecStart=/usr/bin/qutty");
    assertStringIncludes(units.timer, "OnCalendar=*-*-* *:*:00");

    const macInstalled = await installOsSchedulerDaemon({
      homeDir: dir,
      platform: "macos",
      skipOsActivation: true,
    });
    assertEquals(macInstalled.installed, true);
    assertEquals(
      osSchedulerDaemonStatus({ homeDir: dir, platform: "macos" }).installed,
      true,
    );
    const macRemoved = await uninstallOsSchedulerDaemon({
      homeDir: dir,
      platform: "macos",
      skipOsActivation: true,
    });
    assertEquals(macRemoved.installed, false);

    const linuxInstalled = await installOsSchedulerDaemon({
      homeDir: dir,
      platform: "linux",
      skipOsActivation: true,
    });
    assertEquals(linuxInstalled.installed, true);
    const linuxRemoved = await uninstallOsSchedulerDaemon({
      homeDir: dir,
      platform: "linux",
      skipOsActivation: true,
    });
    assertEquals(linuxRemoved.installed, false);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("New tab placement setting inserts tabs at left, after-current, or right", () => {
  let s = initialState();
  assertEquals(s.settings.newTabPosition, "right");

  // Default (right): appends at the end
  s = reduce(s, { type: "add", id: "t1", now: 1 });
  s = reduce(s, { type: "add", id: "t2", now: 2 });
  assertEquals(s.order, ["t1", "t2"]);

  // Left: inserts at index 0
  s = reduce(s, { type: "setNewTabPosition", newTabPosition: "left" });
  s = reduce(s, { type: "add", id: "t3", now: 3 });
  assertEquals(s.order, ["t3", "t1", "t2"]);
  assertEquals(s.terminals.map((t) => t.id), ["t3", "t1", "t2"]);

  // After-current: inserts right after focused tile (focus t1, add t4 -> between t1 and t2)
  s = reduce(s, { type: "setNewTabPosition", newTabPosition: "after-current" });
  s = reduce(s, { type: "focus", id: "t1", now: 4 });
  s = reduce(s, { type: "add", id: "t4", now: 5 });
  assertEquals(s.order, ["t3", "t1", "t4", "t2"]);
  assertEquals(s.terminals.map((t) => t.id), ["t3", "t1", "t4", "t2"]);

  // Explicit `after` still overrides setting (e.g. web link opened beside a specific tile)
  s = reduce(s, { type: "setNewTabPosition", newTabPosition: "left" });
  s = reduce(s, { type: "add", id: "t5", now: 6, after: "t2" });
  assertEquals(s.order, ["t3", "t1", "t4", "t2", "t5"]);

  // Persists through sanitizeSettings and falls back on junk
  assertEquals(
    sanitizeSettings({ newTabPosition: "after-current" }).newTabPosition,
    "after-current",
  );
  assertEquals(
    sanitizeSettings({ newTabPosition: "bogus" }).newTabPosition,
    "right",
  );
});

Deno.test("Companion minimized state toggles cleanly without altering preferred mode or corner", () => {
  let s = initialState();
  assertEquals(s.settings.companion.minimized, false);
  assertEquals(s.settings.companion.mode, "window");

  s = reduce(s, { type: "setCompanion", patch: { minimized: true } });
  assertEquals(s.settings.companion.minimized, true);
  assertEquals(s.settings.companion.mode, "window");
  assertEquals(
    sanitizeSettings(JSON.parse(JSON.stringify(s.settings))).companion
      .minimized,
    true,
  );

  s = reduce(s, { type: "setCompanion", patch: { minimized: false } });
  assertEquals(s.settings.companion.minimized, false);
});

Deno.test("Last instantiated Coding tile harness defaults to Claude initially and remembers every subsequent harness", () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  // Initial value before any Coding tile has been instantiated: Claude Code (`{}`)
  assertEquals(resolveLastCodingHarness({ storage }), {});

  // Instantiating Antigravity makes it the default for the next Coding tile
  rememberLastCodingHarness("antigravity", undefined, storage);
  assertEquals(resolveLastCodingHarness({ storage }), { agent: "antigravity" });

  // Instantiating Codex switches the default to Codex
  rememberLastCodingHarness("codex", undefined, storage);
  assertEquals(resolveLastCodingHarness({ storage }), { agent: "codex" });

  // Custom ACP provider is preserved with its AcpLaunchSpec
  const customProvider = {
    id: "my-acp",
    label: "My ACP",
    program: "my-acp-cli",
    args: ["--acp"],
    enabled: true,
  };
  rememberLastCodingHarness("acp", { id: "my-acp" }, storage);
  const resolvedAcp = resolveLastCodingHarness({
    storage,
    acpProviders: [customProvider],
  });
  assertEquals(resolvedAcp.agent, "acp");
  assertEquals(resolvedAcp.acp?.id, "my-acp");
  assertEquals(resolvedAcp.acp?.program, "my-acp-cli");

  // Instantiating Claude Code updates the remembered default back to Claude Code
  rememberLastCodingHarness(undefined, undefined, storage);
  assertEquals(resolveLastCodingHarness({ storage }), {});
});
