// Multi-companion mixed-harness Hub & MCP tools (lib/hub/core.ts, lib/hub/tools.ts),
// SwarmHost desktop runtime (desktop/companion-swarm.ts), and DemoHub / PtyBackend swarm bridge
// (lib/hub-demo.ts, lib/pty-client.ts).

import {
  assert,
  assertEquals,
  assertMatch,
  assertStringIncludes,
} from "@std/assert";
import { HubCore } from "../lib/hub/core.ts";
import { canCall, type HubIdentity, SWARM_TOOLS } from "../lib/hub/protocol.ts";
import {
  buildToolRegistry,
  companionToolbox,
  createHubHandler,
} from "../lib/hub/tools.ts";
import { defaultToolSettings } from "../lib/companion/tool-policy.ts";
import type { BrainAdapter, BrainSink } from "../lib/companion/brain.ts";
import {
  type SwarmConfig,
  type SwarmEvent,
  type SwarmMessage,
  swarmPeerId,
  type SwarmWakeTarget,
} from "../lib/companion/swarm.ts";
import { instantiateSwarmTemplate } from "../lib/companion/swarm-templates.ts";
import type {
  JevAnswerFor,
  JevDecisionModel,
  JevEvaluateRequest,
  JevEvaluateResult,
  JevQuestion,
} from "../lib/companion/jev-gate.ts";
import { memorySecretStore } from "../lib/secrets/api-keys.ts";
import { SwarmHost } from "../desktop/companion-swarm.ts";
import { createDemoHub } from "../lib/hub-demo.ts";
import { createDemoBackend } from "../lib/pty-client.ts";
import { ctxFor, FakeEnv, resultText, tile, waitUntil } from "./hub_helpers.ts";

function companion(id: string): HubIdentity {
  return { role: "companion", companionId: id };
}

/** Minimal fake BrainAdapter that captures its system prompt and every turn sent to it. */
class FakeSwarmBrain implements BrainAdapter {
  readonly label: string;
  readonly systemPrompt: string;
  readonly turns: string[] = [];
  #sink: BrainSink | undefined;
  #onTurn?: (text: string, sink: BrainSink) => void;

  constructor(
    label: string,
    systemPrompt: string,
    onTurn?: (text: string, sink: BrainSink) => void,
  ) {
    this.label = label;
    this.systemPrompt = systemPrompt;
    this.#onTurn = onTurn;
  }

  start(sink: BrainSink): Promise<void> {
    this.#sink = sink;
    sink.event({ kind: "ready" });
    return Promise.resolve();
  }

  send(text: string): Promise<void> {
    this.turns.push(text);
    const sink = this.#sink!;
    if (this.#onTurn) {
      this.#onTurn(text, sink);
    } else {
      sink.event({
        kind: "turnEnd",
        text: `[mood: success] Ack from ${this.label}`,
        isError: false,
      });
    }
    return Promise.resolve();
  }

  stop(): void {
    this.#sink = undefined;
  }
}

/** Build a mixed-harness 3-member swarm (CEO on claude, CTO on codex, Design on gemini). */
function mixedSwarmConfig(leaderCanManageRoster = false): SwarmConfig {
  return {
    version: 1,
    enabled: true,
    companyName: "Nova Labs",
    leaderId: "ceo",
    leaderCanManageRoster,
    leaderConsentGrantedAt: leaderCanManageRoster ? 1_700_000_000_000 : null,
    activeMemberId: "ceo",
    members: [
      {
        id: "ceo",
        name: "Elena",
        roleTitle: "CEO",
        department: "Executive",
        reportsTo: null,
        charter: "Lead strategy and executive coordination.",
        identityLocked: true,
        lookId: "human-01",
        engine: "claude",
        model: "",
        wakeAliases: ["Elina"],
        status: "active",
        createdAt: 1000,
        createdBy: "user",
      },
      {
        id: "cto",
        name: "Marcus",
        roleTitle: "CTO",
        department: "Engineering",
        reportsTo: "ceo",
        charter: "Own architecture and backend reliability.",
        identityLocked: true,
        lookId: "human-02",
        engine: "codex",
        model: "",
        wakeAliases: ["Mark"],
        status: "active",
        createdAt: 1001,
        createdBy: "user",
      },
      {
        id: "design",
        name: "Kenji",
        roleTitle: "Design Director",
        department: "Design",
        reportsTo: "ceo",
        charter: "Craft product UX and visual polish.",
        identityLocked: true,
        lookId: "human-04",
        engine: "gemini",
        model: "",
        wakeAliases: ["Ken"],
        status: "active",
        createdAt: 1002,
        createdBy: "user",
      },
    ],
  };
}

/** Create a wired HubCore + SwarmHost + MCP handler with fake brains and captured events. */
function makeSwarmRig(opts: {
  appSupportDir?: string;
  leaderCanManageRoster?: boolean;
  config?: SwarmConfig;
  secrets?: {
    get(k: string): Promise<string | null | undefined>;
    set(k: string, v: string): Promise<void>;
    delete(k: string): Promise<void>;
  };
  jevModel?: JevDecisionModel;
  onTurn?: (memberId: string, text: string, sink: BrainSink) => void;
} = {}) {
  const env = new FakeEnv();
  const woken: string[] = [];
  const events: SwarmEvent[] = [];
  const wakeSyncs: SwarmWakeTarget[][] = [];
  const brains = new Map<string, FakeSwarmBrain[]>();

  const hostRef: { current?: SwarmHost } = {};
  const core = new HubCore({
    mirror: (id) => env.mirror(id),
    write: (id, text) => env.write(id, text),
    ask: (req) => env.ask(req),
    askClosed: (id) => env.askClosed(id),
    control: (cmd) => env.control(cmd),
    changed: (snap) => env.changed(snap),
    companionMail: () => env.companionMail(),
    swarm: {
      meta: () => hostRef.current!.hubBridge().meta!(),
      list: () => hostRef.current!.hubBridge().list(),
      resolveTarget: (q) => hostRef.current!.hubBridge().resolveTarget(q),
      onMail: (memberId) => {
        woken.push(memberId);
        hostRef.current!.hubBridge().onMail?.(memberId);
      },
      recordMessage: (msg) => hostRef.current!.hubBridge().recordMessage!(msg),
      hire: (callerId, input) =>
        hostRef.current!.hubBridge().hire!(callerId, input),
      dismiss: (callerId, target, reason) =>
        hostRef.current!.hubBridge().dismiss!(callerId, target, reason),
      requestHeadcount: (callerId, proposal, justification) =>
        hostRef.current!.hubBridge().requestHeadcount!(
          callerId,
          proposal,
          justification,
        ),
      reviewHeadcount: (callerId, requestId, action, reason) =>
        hostRef.current!.hubBridge().reviewHeadcount!(
          callerId,
          requestId,
          action,
          reason,
        ),
      checkAction: (callerId, input) =>
        hostRef.current!.hubBridge().checkAction!(callerId, input),
      acquireResource: (callerId, poolId, purpose) =>
        hostRef.current!.hubBridge().acquireResource!(
          callerId,
          poolId,
          purpose,
        ),
      releaseResource: (callerId, leaseId) =>
        hostRef.current!.hubBridge().releaseResource!(callerId, leaseId),
    },
  });
  core.addTile({ id: "pty-1", harness: "claude" });

  const handler = createHubHandler(core, buildToolRegistry(core), {
    companionTools: () => defaultToolSettings(),
  });

  const host = new SwarmHost({
    core,
    socketDir: "/tmp/qutty-swarm-test-unused",
    mcpShim: "/x/qutty-mcp",
    quttyDir: "/tmp/qutty-swarm-test-home",
    ...(opts.appSupportDir ? { appSupportDir: opts.appSupportDir } : {}),
    ...(opts.secrets ? { secrets: opts.secrets } : {}),
    ...(opts.jevModel ? { jevModel: opts.jevModel } : {}),
    emit: (ev) => events.push(ev),
    listen: () => ({ QUTTY_SOCK: "/tmp/mock.sock" }),
    toolsForMember: (memberId) => companionToolbox(handler, memberId),
    syncWakeTargets: (targets) => wakeSyncs.push(targets),
    createBrain: (cfg) => {
      const b = new FakeSwarmBrain(
        `${cfg.member.name} (${cfg.member.engine})`,
        cfg.systemPrompt,
        opts.onTurn
          ? (text, sink) => opts.onTurn!(cfg.member.id, text, sink)
          : undefined,
      );
      const list = brains.get(cfg.member.id) ?? [];
      list.push(b);
      brains.set(cfg.member.id, list);
      return b;
    },
  });
  hostRef.current = host;

  host.configure(
    opts.config ?? mixedSwarmConfig(opts.leaderCanManageRoster ?? false),
  );

  const call = (
    who: HubIdentity,
    tool: string,
    args: Record<string, unknown> = {},
  ) => handler.callTool(tool, args, ctxFor(who));

  return { core, host, handler, call, woken, events, wakeSyncs, brains };
}

Deno.test("swarm hub: mixed-harness swarm_list, list_peers, whoami, and permission checks", async () => {
  const { call, host } = makeSwarmRig();
  try {
    // Tiles cannot call swarm tools; companions (default or swarm member) can.
    for (const tool of SWARM_TOOLS) {
      assertEquals(canCall(tile("pty-1"), tool), false, tool);
      assertEquals(canCall(companion("ceo"), tool), true, tool);
    }
    const tileDenied = await call(tile("pty-1"), "swarm_list");
    assert(tileDenied.isError);

    // swarm_list returns full mixed-harness org chart + leader/consent status + caller identity.
    const listRes = await call(companion("ceo"), "swarm_list");
    assertEquals(listRes.isError, undefined);
    const data = JSON.parse(resultText(listRes));
    assertEquals(data.companyName, "Nova Labs");
    assertEquals(data.leaderId, "ceo");
    assertEquals(data.leaderCanManageRoster, false);
    assertEquals(data.you.id, "ceo");
    assertEquals(data.you.peerId, "companion:ceo");
    assertEquals(data.you.isLeader, true);
    assertEquals(
      data.members.map((m: Record<string, unknown>) => [
        m.id,
        m.name,
        m.roleTitle,
        m.engine,
        m.isLeader,
      ]),
      [
        ["ceo", "Elena", "CEO", "claude", true],
        ["cto", "Marcus", "CTO", "codex", false],
        ["design", "Kenji", "Design Director", "gemini", false],
      ],
    );

    // list_peers exposes all swarm companions alongside terminal tiles.
    const peers = JSON.parse(
      resultText(await call(companion("cto"), "list_peers")),
    );
    assertEquals(peers.you, "companion:cto");
    assertEquals(peers.companions.length, 3);
    assertEquals(peers.companions[1].id, "companion:cto");
    assertEquals(peers.companions[1].engine, "codex");

    // whoami identifies the exact swarm companion bound to the connection.
    const who = JSON.parse(
      resultText(await call(companion("design"), "whoami")),
    );
    assertEquals(who.companionId, "design");
    assertEquals(who.name, "Kenji");
    assertEquals(who.engine, "gemini");
  } finally {
    await host.stop();
  }
});

Deno.test("swarm hub: cross-harness swarm_message by name and role wakes target CLI harness & records feed", async () => {
  // Keep target mail unread in mailbox until swarm_read_inbox reads it by using a paused-before-send check
  // AND verifying direct onMail wakeup on an active runtime.
  const { call, host, woken, brains } = makeSwarmRig({
    onTurn: (_memberId, _text, sink) => {
      sink.event({ kind: "turnEnd", text: "(quiet)", isError: false });
    },
  });
  try {
    // 1. Direct message from CEO (Claude) to CTO (Codex) by name ("Marcus").
    const res1 = await call(companion("ceo"), "swarm_message", {
      to: "Marcus",
      text: "Review the auth architecture before release.",
      priority: "high",
    });
    assertEquals(res1.isError, undefined);
    const sent1 = JSON.parse(resultText(res1));
    assertEquals(sent1.to, "cto");
    assertEquals(sent1.toPeerId, swarmPeerId("cto"));
    assertEquals(sent1.toName, "Marcus");
    assertEquals(sent1.toRole, "CTO");

    // Target CLI harness was woken immediately by onMail("cto")!
    assert(woken.includes("cto"));
    await waitUntil(() => (brains.get("cto")?.[0]?.turns.length ?? 0) >= 1);
    const ctoBrain = brains.get("cto")![0];
    assertStringIncludes(
      ctoBrain.systemPrompt,
      "You are Marcus, CTO at Nova Labs",
    );
    assertStringIncludes(
      ctoBrain.turns[0],
      "[HIGH PRIORITY] Review the auth architecture before release.",
    );

    // 2. Also verify swarm_read_inbox by pausing automatic delivery (send while runtime is off)
    // and addressing by roleTitle ("CTO")!
    host.updateMember("cto", { status: "paused" });
    const res2 = await call(companion("ceo"), "swarm_message", {
      to: "CTO",
      text: "Confirm API latency budget.",
    });
    assertEquals(res2.isError, undefined);
    assertEquals(JSON.parse(resultText(res2)).to, "cto");

    // Peek without marking read.
    const peek = JSON.parse(
      resultText(
        await call(companion("cto"), "swarm_read_inbox", { markRead: false }),
      ),
    );
    assertEquals(peek.owner, "companion:cto");
    assertEquals(peek.unread, 1);
    assertEquals(peek.messages.length, 1);
    assertEquals(peek.messages[0].text, "Confirm API latency budget.");

    // Consume and mark read.
    const read = JSON.parse(
      resultText(await call(companion("cto"), "swarm_read_inbox")),
    );
    assertEquals(read.unread, 0);
    assertEquals(read.messages.length, 1);

    // 3. Plain `send_message` from a tile addressed to a swarm companion by name also routes & records!
    const tileMsg = await call(tile("pty-1"), "send_message", {
      to: "Kenji",
      text: "Build finished; check the UI screenshot.",
    });
    assertEquals(tileMsg.isError, undefined);
    assert(woken.includes("design"));

    // Swarm Feed recorded all cross-harness messages.
    const feed = host.snapshot().messages;
    assert(
      feed.some((m: SwarmMessage) =>
        m.fromId === "ceo" && m.toId === "cto" && m.kind === "direct" &&
        m.text === "Review the auth architecture before release."
      ),
    );
    assert(
      feed.some((m: SwarmMessage) =>
        m.fromId === "ceo" && m.toId === "cto" && m.kind === "direct" &&
        m.text === "Confirm API latency budget."
      ),
    );
  } finally {
    await host.stop();
  }
});

Deno.test("swarm hub: swarm_broadcast delivers to all active peers (and filters by department) excluding sender", async () => {
  const { call, host, woken } = makeSwarmRig();
  try {
    // Pause nothing yet: CEO broadcasts to everyone -> CTO + Design receive it, CEO does not.
    const allRes = await call(companion("ceo"), "swarm_broadcast", {
      text: "All-hands standup at 10:00.",
    });
    assertEquals(allRes.isError, undefined);
    const all = JSON.parse(resultText(allRes));
    assertEquals(all.count, 2);
    assertEquals(
      all.recipients.map((r: { id: string }) => r.id).sort(),
      ["cto", "design"],
    );
    assert(woken.includes("cto") && woken.includes("design"));
    assert(!woken.includes("ceo"));

    // Department filter: only Engineering ("cto") receives it.
    woken.length = 0;
    const engRes = await call(companion("ceo"), "swarm_broadcast", {
      text: "Freeze deploys for release cut.",
      department: "Engineering",
    });
    assertEquals(engRes.isError, undefined);
    const eng = JSON.parse(resultText(engRes));
    assertEquals(eng.count, 1);
    assertEquals(eng.recipients[0].id, "cto");
    assertEquals(woken, ["cto"]);

    const feed = host.snapshot().messages;
    assert(
      feed.some((m) =>
        m.kind === "broadcast" && m.toId === "all" &&
        m.text === "Freeze deploys for release cut."
      ),
    );
  } finally {
    await host.stop();
  }
});

Deno.test("swarm hub: swarm_delegate creates taskId and delivers structured delegation across harnesses", async () => {
  const { call, host, woken, brains } = makeSwarmRig({
    onTurn: (_id, _text, sink) => {
      sink.event({ kind: "turnEnd", text: "(quiet)", isError: false });
    },
  });
  try {
    const res = await call(companion("ceo"), "swarm_delegate", {
      to: "Kenji",
      task: "Design the onboarding flow for Companion Swarms.",
      context: "Must showcase mixed CLI harnesses and human avatars.",
    });
    assertEquals(res.isError, undefined);
    const payload = JSON.parse(resultText(res));
    assertMatch(payload.taskId, /^task-\d+-/);
    assertEquals(payload.to, "design");
    assertEquals(payload.toName, "Kenji");
    assert(woken.includes("design"));

    await waitUntil(() => (brains.get("design")?.[0]?.turns.length ?? 0) >= 1);
    const turn = brains.get("design")![0].turns[0];
    assertStringIncludes(
      turn,
      `[DELEGATION taskId=${payload.taskId} from Elena (CEO)]`,
    );
    assertStringIncludes(
      turn,
      "Design the onboarding flow for Companion Swarms.",
    );
    assertStringIncludes(
      turn,
      "Context: Must showcase mixed CLI harnesses and human avatars.",
    );

    const feed = host.snapshot().messages;
    assert(
      feed.some((m) =>
        m.kind === "delegate" && m.taskId === payload.taskId &&
        m.fromId === "ceo" && m.toId === "design"
      ),
    );
  } finally {
    await host.stop();
  }
});

Deno.test("swarm hub: strict Leader + explicit user consent governance for swarm_hire & swarm_dismiss", async () => {
  const { call, host } = makeSwarmRig({ leaderCanManageRoster: false });
  try {
    const hireInput = {
      name: "Sofia",
      roleTitle: "Security Lead",
      department: "Security",
      charter: "Audit permissions and threat-model changes.",
      engine: "opencode",
    };

    // 1. Non-leader (CTO) calling swarm_hire -> rejected (not-leader), roster unchanged.
    const nonLeaderHire = await call(companion("cto"), "swarm_hire", hireInput);
    assert(nonLeaderHire.isError);
    assertStringIncludes(resultText(nonLeaderHire), "not-leader");
    assertEquals(host.snapshot().config.members.length, 3);

    // 2. Non-leader (CTO) calling swarm_dismiss -> rejected (not-leader), roster unchanged.
    const nonLeaderDismiss = await call(companion("cto"), "swarm_dismiss", {
      target: "Kenji",
      reason: "Unauthorized attempt",
    });
    assert(nonLeaderDismiss.isError);
    assertStringIncludes(resultText(nonLeaderDismiss), "not-leader");
    assertEquals(host.snapshot().config.members.length, 3);

    // 3. Leader (CEO) calling swarm_hire WITHOUT consent -> rejected (no-consent), roster unchanged.
    const noConsentHire = await call(companion("ceo"), "swarm_hire", hireInput);
    assert(noConsentHire.isError);
    assertStringIncludes(resultText(noConsentHire), "no-consent");
    assertEquals(host.snapshot().config.members.length, 3);

    // 4. User grants explicit consent -> Leader (CEO) calling swarm_hire SUCCEEDS!
    host.setConsent(true);
    const okHire = await call(companion("ceo"), "swarm_hire", hireInput);
    assertEquals(okHire.isError, undefined);
    const hired = JSON.parse(resultText(okHire));
    assertEquals(hired.ok, true);
    assertEquals(hired.member.name, "Sofia");
    assertEquals(hired.member.engine, "opencode");
    assertEquals(hired.member.createdBy, "ceo");

    // New companion appears in swarm_list immediately.
    const listAfterHire = JSON.parse(
      resultText(await call(companion("ceo"), "swarm_list")),
    );
    assertEquals(listAfterHire.members.length, 4);
    assert(
      listAfterHire.members.some((m: { name: string }) => m.name === "Sofia"),
    );

    // 5. Leader (CEO) calling swarm_dismiss on themselves -> rejected (self-dismiss)!
    const selfDismiss = await call(companion("ceo"), "swarm_dismiss", {
      target: "Elena",
      reason: "Stepping down",
    });
    assert(selfDismiss.isError);
    assertStringIncludes(resultText(selfDismiss), "self-dismiss");
    assertEquals(host.snapshot().config.members.length, 4);

    // 6. Leader (CEO) calling swarm_dismiss on another member WITH consent -> SUCCEEDS!
    const okDismiss = await call(companion("ceo"), "swarm_dismiss", {
      target: "Sofia",
      reason: "Security audit complete",
    });
    assertEquals(okDismiss.isError, undefined);
    const dismissed = JSON.parse(resultText(okDismiss));
    assertEquals(dismissed.ok, true);
    assertEquals(dismissed.dismissed.name, "Sofia");
    assertEquals(host.snapshot().config.members.length, 3);

    // Audit trail recorded both denied and allowed attempts.
    const audit = host.snapshot().audit;
    assert(
      audit.some((a) => a.action === "hire" && !a.allowed && a.actor === "cto"),
    );
    assert(
      audit.some((a) => a.action === "hire" && !a.allowed && a.actor === "ceo"),
    );
    assert(
      audit.some((a) =>
        a.action === "hire" && a.allowed && a.targetName === "Sofia"
      ),
    );
    assert(
      audit.some((a) =>
        a.action === "dismiss" && !a.allowed && a.targetName === "Elena"
      ),
    );
    assert(
      audit.some((a) =>
        a.action === "dismiss" && a.allowed && a.targetName === "Sofia"
      ),
    );
  } finally {
    await host.stop();
  }
});

Deno.test("SwarmHost: persists swarm-config.json & swarm-audit.jsonl and syncs wake targets", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-swarm-persist-" });
  try {
    const rig1 = makeSwarmRig({ appSupportDir: dir });
    await rig1.host.start();
    rig1.host.applyTemplate("startup-exec", { companyName: "Persisted Co." });
    assert(rig1.wakeSyncs.length >= 1);
    const lastTargets = rig1.wakeSyncs.at(-1)!;
    assertEquals(lastTargets.length, 4);
    assert(lastTargets.some((t) => t.name === "Elena"));
    assert(lastTargets.some((t) => t.name === "Marcus"));
    await rig1.host.stop();

    // Reload into a fresh SwarmHost from disk.
    const env = new FakeEnv();
    const core = new HubCore(env);
    const rig2 = new SwarmHost({
      core,
      socketDir: "/tmp/qutty-swarm-test-unused",
      mcpShim: "/x/qutty-mcp",
      quttyDir: "/tmp/qutty-swarm-test-home",
      appSupportDir: dir,
      emit: () => {},
      listen: () => ({ QUTTY_SOCK: "/tmp/mock.sock" }),
      syncWakeTargets: false,
      createBrain: (cfg) =>
        new FakeSwarmBrain(cfg.member.name, cfg.systemPrompt),
    });
    await rig2.start();
    const snap = rig2.snapshot();
    assertEquals(snap.config.companyName, "Persisted Co.");
    assertEquals(snap.config.members.length, 4);
    assertEquals(snap.config.leaderId, "ceo");
    assertEquals(snap.config.leaderCanManageRoster, false);
    await rig2.stop();
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("demo backend & DemoHub: swarm* RPC round-trip, cross-harness simulation, and Leader+consent rules", async () => {
  const backend = createDemoBackend();
  const seen: SwarmEvent[] = [];
  const unsub = backend.onSwarm!((ev) => seen.push(ev));

  // 1. Apply template & inspect snapshot.
  const snap = await backend.swarmApplyTemplate!("startup-exec", {
    companyName: "Demo Labs",
  });
  assertEquals(snap.config.companyName, "Demo Labs");
  assertEquals(snap.config.members.length, 4);
  assertEquals(snap.config.leaderId, "ceo");
  assertEquals(snap.config.leaderCanManageRoster, false);

  // 2. Toggle consent & update member engine.
  const consented = await backend.swarmSetConsent!(true);
  assertEquals(consented.config.leaderCanManageRoster, true);
  const updated = await backend.swarmUpdateMember!("cto", { engine: "gemini" });
  assertEquals(
    updated.config.members.find((m) => m.id === "cto")?.engine,
    "gemini",
  );

  // 3. Switching leader revokes prior consent automatically.
  const switched = await backend.swarmSetLeader!("cto");
  assertEquals(switched.config.leaderId, "cto");
  assertEquals(switched.config.leaderCanManageRoster, false);

  // 4. User hire & dismiss round-trip.
  const hired = await backend.swarmHire!({
    name: "Aria",
    roleTitle: "QA Lead",
    department: "Quality",
    charter: "Keep tests green.",
    engine: "codex",
  });
  assertEquals(hired.ok, true);
  assertEquals(hired.snapshot.config.members.length, 5);

  const dismissed = await backend.swarmDismiss!("Aria", "Done");
  assertEquals(dismissed.ok, true);
  assertEquals(dismissed.snapshot.config.members.length, 4);

  // 5. Simulated cross-harness coordination when asking Elena to coordinate with Marcus.
  const sent = await backend.swarmSend!(
    "ceo",
    "Ask Marcus to confirm the deployment checklist.",
  );
  assertEquals(sent.memberId, "ceo");
  await waitUntil(async () => {
    const cur = await backend.swarmSnapshot!();
    return cur.messages.some((m) => m.fromId === "ceo" && m.toId === "user");
  });
  const afterSend = await backend.swarmSnapshot!();
  assert(
    afterSend.messages.some((m) =>
      m.kind === "direct" && m.fromId === "ceo" && m.toId === "cto"
    ),
    "simulated direct message from CEO to CTO",
  );
  assert(
    afterSend.messages.some((m) =>
      m.kind === "direct" && m.fromId === "cto" && m.toId === "ceo"
    ),
    "simulated reply from CTO back to CEO",
  );

  // 6. Broadcast to a department.
  const bcast = await backend.swarmBroadcast!("Ship it!", "Engineering");
  assertEquals(bcast.count, 1);
  assertEquals(bcast.memberIds, ["cto"]);
  await waitUntil(async () => {
    const cur = await backend.swarmSnapshot!();
    return cur.messages.some((m) =>
      m.fromId === "cto" && m.toId === "user" && m.text.includes("Ship it!")
    );
  });

  assert(seen.some((e) => e.kind === "snapshot"));
  assert(seen.some((e) => e.kind === "message"));
  assert(seen.some((e) => e.kind === "audit"));
  unsub();

  // 7. Direct DemoHub companion-caller governance enforcement (not-leader / no-consent / self-dismiss).
  const demoHub = createDemoHub({
    tiles: () => {},
    ask: () => {},
    askClosed: () => {},
    companion: () => {},
    say: () => {},
    control: () => {},
  });
  try {
    await demoHub.swarm.applyTemplate("startup-exec");
    const deniedNonLeader = await demoHub.swarm.hire(
      { name: "Sam", roleTitle: "Ops", charter: "Run ops." },
      { kind: "companion", companionId: "cto" },
    );
    assertEquals(deniedNonLeader.ok, false);
    assertEquals(deniedNonLeader.code, "not-leader");

    const deniedNoConsent = await demoHub.swarm.hire(
      { name: "Sam", roleTitle: "Ops", charter: "Run ops." },
      { kind: "companion", companionId: "ceo" },
    );
    assertEquals(deniedNoConsent.ok, false);
    assertEquals(deniedNoConsent.code, "no-consent");

    await demoHub.swarm.setConsent(true);
    const selfDismiss = await demoHub.swarm.dismiss(
      "ceo",
      "bye",
      { kind: "companion", companionId: "ceo" },
    );
    assertEquals(selfDismiss.ok, false);
    assertEquals(selfDismiss.code, "self-dismiss");

    const allowedHire = await demoHub.swarm.hire(
      { name: "Sam", roleTitle: "Ops", charter: "Run ops." },
      { kind: "companion", companionId: "ceo" },
    );
    assertEquals(allowedHire.ok, true);
  } finally {
    demoHub.dispose();
  }
});

Deno.test("swarm hub phase 2: swarm_request_headcount & swarm_review_headcount enforce consent and attenuate capabilities", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-swarm-hc-" });
  const denextOrg = instantiateSwarmTemplate("denext-engineering");
  const { call, host } = makeSwarmRig({
    appSupportDir: dir,
    config: denextOrg,
  });
  try {
    // 1. Denext PM submits a staffing proposal up the reportsTo chain requesting restricted capabilities too.
    const reqRes = await call(
      companion("denext-pm"),
      "swarm_request_headcount",
      {
        name: "Sora",
        role_title: "WebView Lead",
        department: "Framework",
        engine: "claude",
        charter: "Own native WebView bridge & targeted tests.",
        capabilities: [
          "code:edit",
          "test:targeted",
          "roster:manage",
          "test:full-suite",
          "ci:dispatch",
        ],
        repo_scopes: ["Brainwires/denext", "Brainwires/unrelated"],
        justification:
          "Need dedicated native WebView lead under Denext PM to parallelize WKWebView/CEF fixes.",
      },
    );
    assertEquals(reqRes.isError, undefined);
    const reqPayload = JSON.parse(resultText(reqRes));
    assertEquals(reqPayload.ok, true);
    const requestId: string = reqPayload.request.id;
    assertEquals(reqPayload.request.requestedById, "denext-pm");
    assertEquals(reqPayload.request.chain, ["ceo"]);
    assertEquals(reqPayload.request.currentApproverId, "ceo");

    // 2. Non-leader (framework-lead) attempting to approve -> refused (not-leader).
    const nonLeaderApprove = await call(
      companion("framework-lead"),
      "swarm_review_headcount",
      { request_id: requestId, action: "approve" },
    );
    assert(nonLeaderApprove.isError);
    assertStringIncludes(resultText(nonLeaderApprove), "not-leader");

    // 3. Unconsented Leader (ceo) attempting to approve -> refused (no-consent).
    const unconsentedApprove = await call(
      companion("ceo"),
      "swarm_review_headcount",
      { request_id: requestId, action: "approve" },
    );
    assert(unconsentedApprove.isError);
    assertStringIncludes(resultText(unconsentedApprove), "no-consent");

    // 4. User grants explicit consent -> Leader approves -> new sub-lead hired with attenuated capabilities!
    host.setConsent(true);
    const okApprove = await call(
      companion("ceo"),
      "swarm_review_headcount",
      {
        request_id: requestId,
        action: "approve",
        reason: "Approved for Q3 WebView milestone.",
      },
    );
    assertEquals(okApprove.isError, undefined);
    const approved = JSON.parse(resultText(okApprove));
    assertEquals(approved.ok, true);
    assertEquals(approved.request.status, "approved");
    assertEquals(approved.member.name, "Sora");
    assertEquals(approved.member.reportsTo, "denext-pm");
    // Attenuation invariants: roster:manage and Denext PM's retained duties (test:full-suite, ci:dispatch) stripped!
    const hiredCaps: string[] = approved.member.responsibility.capabilities;
    assert(hiredCaps.includes("code:edit"));
    assert(hiredCaps.includes("test:targeted"));
    assert(!hiredCaps.includes("roster:manage"));
    assert(!hiredCaps.includes("test:full-suite"));
    assert(!hiredCaps.includes("ci:dispatch"));
    // Repo scope bounded within Denext PM's scopes (Brainwires/unrelated stripped).
    assertEquals(approved.member.responsibility.repoScopes, [
      "Brainwires/denext",
    ]);

    // Verify snapshot & disk persistence in swarm-headcount.json.
    const snap = host.snapshot();
    assertEquals(snap.headcountRequests?.length, 1);
    assertEquals(snap.headcountRequests?.[0].status, "approved");

    const env2 = new FakeEnv();
    const core2 = new HubCore(env2);
    const reloaded = new SwarmHost({
      core: core2,
      socketDir: "/tmp/qutty-swarm-test-unused",
      mcpShim: "/x/qutty-mcp",
      quttyDir: "/tmp/qutty-swarm-test-home",
      appSupportDir: dir,
      emit: () => {},
      listen: () => ({ QUTTY_SOCK: "/tmp/mock.sock" }),
      syncWakeTargets: false,
      createBrain: (cfg) =>
        new FakeSwarmBrain(cfg.member.name, cfg.systemPrompt),
    });
    await reloaded.start();
    assertEquals(reloaded.snapshot().headcountRequests?.length, 1);
    assertEquals(reloaded.snapshot().headcountRequests?.[0].id, requestId);
    await reloaded.stop();
  } finally {
    await host.stop();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("swarm hub phase 2: swarm_resource_acquire & swarm_resource_release enforce pool caps", async () => {
  const denextOrg = instantiateSwarmTemplate("denext-engineering");
  const { call, host } = makeSwarmRig({ config: denextOrg });
  try {
    // 1. First companion (denext-pm) acquires `full-test-suite` (maxConcurrent = 1).
    const first = JSON.parse(
      resultText(
        await call(companion("denext-pm"), "swarm_resource_acquire", {
          pool_id: "full-test-suite",
          purpose: "Running release validation suite",
        }),
      ),
    );
    assertEquals(first.ok, true);
    const leaseId: string = first.lease.id;
    assertEquals(first.lease.poolId, "full-test-suite");
    assertEquals(first.lease.holderId, "denext-pm");
    assertEquals(host.snapshot().resourceLeases?.length, 1);

    // 2. Second companion (runtime-lead) attempting to acquire the same pool is blocked with holder info.
    const blocked = JSON.parse(
      resultText(
        await call(companion("runtime-lead"), "swarm_resource_acquire", {
          pool_id: "full-test-suite",
          purpose: "Testing runtime branch",
        }),
      ),
    );
    assertEquals(blocked.ok, false);
    assertStringIncludes(blocked.error, "at capacity");
    assertStringIncludes(blocked.error, "Viktor");
    assertEquals(blocked.activeHolders.length, 1);
    assertEquals(blocked.activeHolders[0].holderId, "denext-pm");

    // 3. First companion releases lease -> second companion can now acquire!
    const released = JSON.parse(
      resultText(
        await call(companion("denext-pm"), "swarm_resource_release", {
          lease_id: leaseId,
        }),
      ),
    );
    assertEquals(released.ok, true);
    assertEquals(host.snapshot().resourceLeases?.length, 0);

    const second = JSON.parse(
      resultText(
        await call(companion("runtime-lead"), "swarm_resource_acquire", {
          pool_id: "full-test-suite",
          purpose: "Testing runtime branch",
        }),
      ),
    );
    assertEquals(second.ok, true);
    assertEquals(second.lease.holderId, "runtime-lead");
  } finally {
    await host.stop();
  }
});

Deno.test("swarm hub phase 2: swarm_check_action denies & redirects to owner, then swarm_request_service wakes owner inbox", async () => {
  const denextOrg = instantiateSwarmTemplate("denext-engineering");
  const { call, host, woken, brains } = makeSwarmRig({
    config: denextOrg,
    onTurn: (_id, _text, sink) => {
      sink.event({ kind: "turnEnd", text: "(quiet)", isError: false });
    },
  });
  try {
    // 1. Deno Runtime Lead checks `deno task test` -> denied with redirect owner `denext-pm`.
    const checkRes = await call(
      companion("runtime-lead"),
      "swarm_check_action",
      {
        command: "deno task test",
        repo_path: "Brainwires/deno",
      },
    );
    assertEquals(checkRes.isError, undefined);
    const check = JSON.parse(resultText(checkRes));
    assertEquals(check.decision, "deny");
    assertEquals(check.owner.id, "denext-pm");
    assertEquals(check.owner.name, "Viktor");
    assertEquals(check.poolId, "full-test-suite");

    // 2. Runtime Lead sends structured service request to Denext PM -> lands in inbox, feed, and wakes onMail!
    const svcRes = await call(
      companion("runtime-lead"),
      "swarm_request_service",
      {
        to: check.owner.id,
        capability: "test:full-suite",
        summary: "Please run full test suite on branch feat/ops-fix",
        details: "All targeted runtime ops tests already pass locally.",
      },
    );
    assertEquals(svcRes.isError, undefined);
    const svc = JSON.parse(resultText(svcRes));
    assertMatch(svc.requestId, /^svc-\d+-/);
    assertEquals(svc.to, "denext-pm");
    assertEquals(svc.capability, "test:full-suite");
    assert(woken.includes("denext-pm"));

    await waitUntil(
      () => (brains.get("denext-pm")?.[0]?.turns.length ?? 0) >= 1,
    );
    const pmTurn = brains.get("denext-pm")![0].turns[0];
    assertStringIncludes(
      pmTurn,
      `[SERVICE REQUEST id=${svc.requestId} capability=test:full-suite from Marcus (Deno Runtime Lead)]`,
    );
    assertStringIncludes(
      pmTurn,
      "Please run full test suite on branch feat/ops-fix",
    );

    // Recorded on Swarm Feed too.
    assert(
      host.snapshot().messages.some((m) =>
        m.fromId === "runtime-lead" && m.toId === "denext-pm" &&
        m.taskId === svc.requestId
      ),
    );
  } finally {
    await host.stop();
  }
});

Deno.test("swarm hub phase 2: swarm_check_action consults injected JevDecisionModel & records jev-judgment audit", async () => {
  const denextOrg = instantiateSwarmTemplate("denext-engineering");
  denextOrg.jevGovernance = {
    enabled: true,
    model: "systemone-mini",
    autoThreshold: 0.85,
    reviewThreshold: 0.55,
    baseUrl: "https://api.typesafe.ai",
  };

  let evalCalls = 0;
  const mockJevModel: JevDecisionModel = {
    name: "mock-systemone-mini",
    evaluate<Q extends Record<string, JevQuestion>>(
      _req: JevEvaluateRequest<Q>,
    ): Promise<JevEvaluateResult<Q>> {
      evalCalls += 1;
      const answers = {
        within_role_scope: { type: "noul", noul: 0.12 },
        triggers_restricted_resource: { type: "noul", noul: 0.94 },
        rightful_owner: {
          type: "choice",
          choice: "denext-pm",
          probabilities: {
            "denext-pm": 0.93,
            "runtime-lead": 0.05,
            none: 0.02,
          },
          confidence: 0.93,
        },
        blast_radius: {
          type: "score",
          score: 2.5,
          legend: { "0": "low", "2": "high", "3": "critical" },
          confidence: 0.88,
        },
      } as unknown as { [K in keyof Q]: JevAnswerFor<Q[K]> };
      return Promise.resolve({
        model: "mock-systemone-mini",
        answers,
        usage: { input_tokens: 120, output_tokens: 24 },
        latency_ms: 19,
      });
    },
  };

  const secrets = memorySecretStore();
  const { call, host } = makeSwarmRig({
    config: denextOrg,
    jevModel: mockJevModel,
    secrets,
  });
  try {
    // Opaque script passes Layer 1 as `needs_jev` -> consults mock Jev -> returns calibrated redirect!
    const res = await call(companion("runtime-lead"), "swarm_check_action", {
      command: "./scripts/check-all.sh",
      repo_path: "Brainwires/deno",
      summary: "Run workspace-wide validation script",
    });
    assertEquals(res.isError, undefined);
    const data = JSON.parse(resultText(res));
    assertEquals(evalCalls, 1);
    assertEquals(data.decision, "redirect");
    assertEquals(data.owner.id, "denext-pm");
    assertEquals(data.jev.consulted, true);
    assertEquals(data.jev.decision, "redirect");
    assertEquals(data.jev.redirectToId, "denext-pm");
    assertEquals(data.jev.signals.withinRoleScope, 0.12);
    assertEquals(data.jev.signals.triggersRestrictedResource, 0.94);
    assertEquals(data.jev.latencyMs, 19);

    // Audit trail contains a jev-judgment entry!
    const audit = host.snapshot().audit;
    const jevAudit = audit.find((a) => a.action === "jev-judgment");
    assert(jevAudit, "expected jev-judgment audit entry");
    assertEquals(jevAudit.actor, "runtime-lead");
    assertEquals(jevAudit.targetId, "denext-pm");
    assertEquals(jevAudit.allowed, false);

    // Keychain set/has/delete never exposes raw key.
    assertEquals(await host.hasJevKey(), { hasKey: false, fromEnv: false });
    assertEquals(await host.setJevKey("ts_live_secret_123"), { hasKey: true });
    assertEquals(await host.hasJevKey(), { hasKey: true, fromEnv: false });
    assertEquals(secrets.items.get("typesafe-api-key"), "ts_live_secret_123");
    assertEquals(await host.setJevKey(null), { hasKey: false });
    assertEquals(await host.hasJevKey(), { hasKey: false, fromEnv: false });
  } finally {
    await host.stop();
  }
});

Deno.test("demo backend phase 2: all 7 governance/semaphore/Jev RPCs round-trip offline", async () => {
  const backend = createDemoBackend();
  await backend.swarmApplyTemplate!("denext-engineering");

  // 1. Headcount request -> endorse/approve flow
  const req = await backend.swarmRequestHeadcount!(
    "denext-pm",
    {
      name: "Nora",
      roleTitle: "IPC Lead",
      department: "Framework",
      charter: "Own IPC bridge.",
      responsibility: {
        capabilities: ["code:edit", "test:targeted", "roster:manage"],
        retainedDuties: [],
        repoScopes: ["Brainwires/denext"],
        maxSubAgents: 1,
        allowSubAgentCapabilities: ["code:edit"],
      },
    },
    "Need dedicated IPC specialist",
  );
  assertEquals(req.ok, true);
  assert(req.request);

  const approved = await backend.swarmReviewHeadcount!(
    req.request.id,
    "approve",
    { reason: "User approved" },
  );
  assertEquals(approved.ok, true);
  assertEquals(approved.member?.name, "Nora");
  assert(
    !approved.member?.responsibility?.capabilities.includes("roster:manage"),
  );

  // 2. Resource pool acquire / contention / release
  const acq1 = await backend.swarmAcquireResource!(
    "full-test-suite",
    "denext-pm",
    "CI run",
  );
  assertEquals(acq1.ok, true);
  const acq2 = await backend.swarmAcquireResource!(
    "full-test-suite",
    "runtime-lead",
    "Second run",
  );
  assertEquals(acq2.ok, false);
  assertEquals(acq2.activeHolders?.length, 1);
  const rel = await backend.swarmReleaseResource!(acq1.lease!.id);
  assertEquals(rel.ok, true);

  // 3. Action check (deterministic deny + demo Jev simulation when enabled)
  const denied = await backend.swarmCheckAction!({
    actorId: "runtime-lead",
    command: "deno task test",
    repoPath: "Brainwires/deno",
  });
  assertEquals(denied.decision, "deny");
  assertEquals(denied.owner?.id, "denext-pm");

  await backend.swarmConfigure!({
    jevGovernance: {
      enabled: true,
      model: "systemone-mini",
      autoThreshold: 0.85,
      reviewThreshold: 0.55,
      baseUrl: "https://api.typesafe.ai",
    },
  });
  const jevCheck = await backend.swarmCheckAction!({
    actorId: "runtime-lead",
    command: "./scripts/check-all.sh",
    repoPath: "Brainwires/deno",
    summary: "Run full workspace check script",
  });
  assertEquals(jevCheck.decision, "redirect");
  assertEquals(jevCheck.jev?.consulted, true);
  assertEquals(jevCheck.owner?.id, "denext-pm");

  // 4. Demo Jev key set/has/delete
  assertEquals(await backend.swarmHasJevKey!(), {
    hasKey: false,
    fromEnv: false,
  });
  assertEquals(await backend.swarmSetJevKey!("demo-key-abc"), {
    hasKey: true,
  });
  assertEquals(await backend.swarmHasJevKey!(), {
    hasKey: true,
    fromEnv: false,
  });
  assertEquals(await backend.swarmSetJevKey!(null), { hasKey: false });
});

Deno.test("SwarmHost: preserves conversation context across harness switches, broadcasts, and restarts", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-swarm-ctx-" });
  try {
    const rig = makeSwarmRig({
      appSupportDir: dir,
      onTurn: (memberId, _text, sink) => {
        if (memberId === "ceo") {
          sink.event({
            kind: "turnEnd",
            text: "Going well, and yes, I'm ready to lead.",
            isError: false,
          });
          return;
        }
        sink.event({
          kind: "turnEnd",
          text: `Ack from ${memberId}`,
          isError: false,
        });
      },
    });
    await rig.host.start();
    rig.host.configure(mixedSwarmConfig(false));

    // 1. User talks to Elena (CEO) on Claude Code.
    const firstQuestion =
      "How's it going today? Are you ready to lead a swarm?";
    rig.host.send("ceo", firstQuestion);
    await waitUntil(() =>
      rig.host.snapshot().messages.some((m) =>
        m.fromId === "ceo" && m.text.includes("ready to lead")
      )
    );

    const claudeBrain = rig.brains.get("ceo")![0];
    assertEquals(claudeBrain.turns, [firstQuestion]);
    assert(
      !claudeBrain.systemPrompt.includes("Preserved Conversation Memory"),
      "initial fresh session should not have preserved memory header",
    );

    // 2. Switch Elena from Claude Code -> Antigravity.
    const afterSwitch = rig.host.updateMember("ceo", { engine: "antigravity" });
    const switchAudit = afterSwitch.audit.at(-1);
    assertEquals(switchAudit?.action, "update-member");
    assertStringIncludes(
      switchAudit?.reason ?? "",
      "claude -> antigravity (carrying 2 prior messages)",
    );

    // 3. Send follow-up question to Elena on Antigravity.
    const followUp =
      "Checking context preservation after switching harness's... What was my first question?";
    rig.host.send("ceo", followUp);
    await waitUntil(() => (rig.brains.get("ceo")?.length ?? 0) === 2);
    await waitUntil(() => rig.brains.get("ceo")![1].turns.includes(followUp));

    const agyBrain = rig.brains.get("ceo")![1];
    assertStringIncludes(
      agyBrain.systemPrompt,
      "Preserved Conversation Memory",
    );
    assertStringIncludes(agyBrain.systemPrompt, firstQuestion);
    assertStringIncludes(
      agyBrain.systemPrompt,
      "Going well, and yes, I'm ready to lead.",
    );
    assert(
      !agyBrain.systemPrompt.includes(followUp),
      "in-flight follow-up must not be duplicated inside prior memory block",
    );
    assertEquals(agyBrain.turns, [followUp]);

    // 4. Broadcast is shared with Marcus, while Elena's 1:1 stays isolated from Marcus.
    rig.host.broadcast("Company all-hands at 3pm.");
    await waitUntil(() =>
      rig.host.snapshot().messages.some((m) =>
        m.fromId === "cto" && m.text === "Ack from cto"
      )
    );
    rig.host.updateMember("cto", { engine: "gemini" });
    rig.host.send("cto", "When is all-hands?");
    await waitUntil(() => (rig.brains.get("cto")?.length ?? 0) === 2);
    const marcusGemini = rig.brains.get("cto")![1];
    assertStringIncludes(
      marcusGemini.systemPrompt,
      "Company all-hands at 3pm.",
    );
    assert(
      !marcusGemini.systemPrompt.includes(firstQuestion),
      "Marcus should not receive Elena's private 1:1 conversation",
    );

    await rig.host.stop();

    // 5. Restart SwarmHost from the same appSupportDir -> messages & context survive restart.
    const rig2 = makeSwarmRig({ appSupportDir: dir });
    await rig2.host.start();
    assert(
      rig2.host.snapshot().messages.some((m) => m.text === firstQuestion),
      "persisted swarm messages should reload on start()",
    );
    rig2.host.send("ceo", "Still remember after restart?");
    await waitUntil(() => (rig2.brains.get("ceo")?.length ?? 0) === 1);
    const restartedBrain = rig2.brains.get("ceo")![0];
    assertStringIncludes(restartedBrain.systemPrompt, firstQuestion);
    assertStringIncludes(restartedBrain.systemPrompt, followUp);
    assert(
      !restartedBrain.systemPrompt.includes("Still remember after restart?"),
    );
    await rig2.host.stop();
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("SwarmHost: multiple profiles keep setups, rosters, and messages isolated across switches and restarts", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-swarm-profiles-" });
  try {
    const rig = makeSwarmRig({ appSupportDir: dir });
    await rig.host.start();

    // Setup Profile 1 ("default") with startup-exec + a message to Elena.
    rig.host.applyTemplate("startup-exec", { companyName: "Brainwires HQ" });
    rig.host.send("ceo", "Profile 1 secret memo");
    await waitUntil(() =>
      rig.host.snapshot().messages.some((m) => m.fromId === "ceo")
    );
    const snap1 = rig.host.snapshot();
    assertEquals(snap1.activeProfileId, "default");
    assertEquals(snap1.profiles?.length, 1);

    // Create Profile 2 from engineering-org template -> Profile 1 stays intact.
    const created = rig.host.createProfile({
      name: "Eng Experiment",
      templateId: "engineering-org",
    });
    assertEquals(created.ok, true);
    assertEquals(created.profile?.id, "eng-experiment");
    assertEquals(created.snapshot.activeProfileId, "eng-experiment");
    assertEquals(created.snapshot.config.companyName, "Forge Engineering");
    assertEquals(created.snapshot.messages.length, 0);
    assertEquals(created.snapshot.profiles?.length, 2);

    // Send a message inside Profile 2.
    rig.host.send("vp-eng", "Profile 2 engineering note");
    await waitUntil(() =>
      rig.host.snapshot().messages.some((m) => m.fromId === "vp-eng")
    );

    // Switch back to Profile 1 -> Brainwires HQ + Elena's chat are untouched.
    const back1 = rig.host.switchProfile("default");
    assertEquals(back1.ok, true);
    assertEquals(back1.snapshot.config.companyName, "Brainwires HQ");
    assert(
      back1.snapshot.messages.some((m) => m.text === "Profile 1 secret memo"),
      "Profile 1 messages must remain intact",
    );
    assert(
      !back1.snapshot.messages.some((m) =>
        m.text === "Profile 2 engineering note"
      ),
      "Profile 2 messages must not leak into Profile 1",
    );

    // Duplicate Profile 1 into Profile 3 -> clones roster cleanly with consent OFF.
    const dup = rig.host.createProfile({
      name: "Brainwires Sandbox",
      duplicateFromId: "default",
    });
    assertEquals(dup.ok, true);
    assertEquals(dup.snapshot.config.companyName, "Brainwires HQ");
    assertEquals(dup.snapshot.config.members.length, 4);
    assertEquals(dup.snapshot.config.leaderCanManageRoster, false);
    assertEquals(dup.snapshot.profiles?.length, 3);

    // Rename Profile 3.
    const renamed = rig.host.renameProfile(
      dup.profile!.id,
      "Brainwires Staging",
    );
    assertEquals(renamed.ok, true);
    assertEquals(
      renamed.snapshot.profiles?.find((p) => p.id === dup.profile!.id)?.name,
      "Brainwires Staging",
    );

    // Delete Profile 3 -> falls back cleanly to another remaining profile.
    const del = rig.host.deleteProfile(dup.profile!.id);
    assertEquals(del.ok, true);
    assertEquals(del.snapshot.profiles?.length, 2);

    await rig.host.stop();

    // Restart SwarmHost from same appSupportDir -> both profiles & active selection reload!
    const rig2 = makeSwarmRig({ appSupportDir: dir });
    await rig2.host.start();
    const reloaded = rig2.host.snapshot();
    assertEquals(reloaded.profiles?.length, 2);
    const sw2 = rig2.host.switchProfile("eng-experiment");
    assertEquals(sw2.ok, true);
    assertEquals(sw2.snapshot.config.companyName, "Forge Engineering");
    assert(
      sw2.snapshot.messages.some((m) =>
        m.text === "Profile 2 engineering note"
      ),
      "Profile 2 persisted messages should reload after restart",
    );

    // Refuses deleting the last remaining profile.
    assertEquals(rig2.host.deleteProfile("default").ok, true);
    const lastDel = rig2.host.deleteProfile("eng-experiment");
    assertEquals(lastDel.ok, false);
    await rig2.host.stop();
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});
