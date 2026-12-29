// The demo backend's agent hub (plain-browser development and the e2e suite), beside the demo SSH
// in lib/ssh-demo.ts. Every demo terminal is a hub tile, kept in the real registry
// (lib/hub/registry.ts: the same default names, `claude`, `claude-2`, `shell-3`); a demo agent tool
// registers with its harness, so the page draws its badge. What the demo agents can do with it
// (see `DemoShell.runAgent` in lib/pty-client.ts):
//
// - any line: the agent is busy for a moment, then idle again;
// - `/ask [question]`: an `ask_user` question with Yes / No. The page's answer is printed in the
//   asking terminal ("(demo) the user answered: Yes"), which proves it reached the caller;
// - `/msg <name> <text>`: a message for another tile. Its unread count goes up until that tile's
//   agent takes its next turn (any line typed into it), which prints the message and clears it.
//
// - `/msg companion <text>`: a message for the companion, handled by the fake brain
//   (lib/companion/demo-brain.ts) under the real companion runtime;
// - `/say <text> [--mood m] [--action id:label] [--wait]`: `qutty-hook say` (the answer to a
//   `--wait` is printed).
//
// The companion's chat box talks to that same fake brain; its privileged actions go to the
// audit list in Settings like the desktop app's. The page's web tiles are hub tiles here too
// (`web-<n>`, lib/hub/web-tiles.ts), and the companion's web tools (lib/hub/web-tools.ts) run
// against them through the page, as in the app: `companion.tool(name, args)` calls one as the
// companion (the e2e suite's `window.__e2eCompanionTool`). The API key brain's key is kept in memory
// (the desktop app keeps it in the OS keychain), set, cleared and asked about, never read back.
//
// Settings → Agent integration runs the real installer (lib/hub/integration.ts) over an in-memory
// home folder (`/Users/demo`) that starts with small agent configs of its own, so Install and
// Uninstall show and do exactly what the desktop app would. With `codexUntrusted` (the page's
// `?codexTrust=untrusted`), the installed Codex integration reports Codex's hooks as untrusted
// (the warning and Re-trust), until it is installed again (Re-trust).
//
// Client-safe: only the hub modules without Deno or npm dependencies are imported.

import {
  type ConfigFs,
  installIntegration,
  integrationFiles,
  integrationStatus,
  uninstallIntegration,
} from "./hub/integration.ts";
import { hubPaths } from "./hub/launch.ts";
import { companionKeys } from "./companion/keys.ts";
import { memorySecretStore } from "./secrets/api-keys.ts";
import { codexTrustWarning } from "./hub/codex-trust.ts";
import { CODEX_HOOK_EVENTS } from "./hub/hooks.ts";
import type {
  AgentDetectionInfo,
  AskRequest,
  HubSnapshot,
  IntegrationStatus,
  IntegrationTarget,
  TileStatus,
} from "./hub/protocol.ts";
import { Registry } from "./hub/registry.ts";
import { Mailboxes } from "./hub/mailbox.ts";
import { COMPANION } from "./hub/protocol.ts";
import {
  type ControlCommand,
  type ControlResult,
  DEFAULT_WEB_OWNER,
  HubError,
} from "./hub/core.ts";
import { type WebTileReport, WebTiles } from "./hub/web-tiles.ts";
import {
  contentText,
  ToolContent,
  WEB_TOOLS,
  webToolHost,
} from "./hub/web-tools.ts";
import { CompanionRuntime } from "./companion/runtime.ts";
import { DemoBrain } from "./companion/demo-brain.ts";
import { AuditLog } from "./companion/audit.ts";
import { parseSayRequest } from "./companion/messages.ts";
import { parseSayArgs } from "./companion/say-args.ts";
import type { CompanionUpdate, SayEvent } from "./companion/protocol.ts";
import {
  DEFAULT_SWARM_CONFIG,
  dismissSwarmMember,
  hireSwarmMember,
  type HireSwarmMemberInput,
  resolveSwarmTarget,
  sanitizeSwarmConfig,
  setLeaderRosterConsent,
  setSwarmLeader,
  type SwarmAuditEvent,
  type SwarmConfig,
  type SwarmEvent,
  type SwarmMember,
  type SwarmMemberRuntimeState,
  type SwarmMessage,
  type SwarmRosterCaller,
  type SwarmSnapshot,
  updateSwarmMember,
} from "./companion/swarm.ts";
import { instantiateSwarmTemplate } from "./companion/swarm-templates.ts";

/** Where the demo hub's events go (the demo backend's fan-outs to the page). */
export interface DemoHubEmit {
  /** A full snapshot after every change (coalesced: one per burst, after the current task). */
  tiles(snapshot: HubSnapshot): void;
  ask(request: AskRequest): void;
  askClosed(id: string): void;
  companion(update: CompanionUpdate): void;
  say(say: SayEvent): void;
  control(request: { requestId: string; command: ControlCommand }): void;
  swarm?(event: SwarmEvent): void;
}

/** A message one demo tile queued for another. */
interface DemoMessage {
  fromName: string;
  text: string;
}

const DEMO_HOME = "/Users/demo";

/** The demo home's agent configs before any Install (the user's own settings, to be kept). */
function demoConfigFiles(): Map<string, string> {
  return new Map([
    [
      `${DEMO_HOME}/.claude.json`,
      '{\n  "numStartups": 12,\n  "theme": "dark"\n}\n',
    ],
    [
      `${DEMO_HOME}/.claude/settings.json`,
      '{\n  "model": "opus",\n  "hooks": {}\n}\n',
    ],
    [`${DEMO_HOME}/.codex/config.toml`, 'model = "gpt-5-codex"\n'],
  ]);
}

/** {@linkcode ConfigFs} over a map of path → text (no symlinks; every file is 0644). */
export function memoryFs(files: Map<string, string>): ConfigFs {
  return {
    read: (path) => Promise.resolve(files.get(path)),
    write(path, text) {
      files.set(path, text);
      return Promise.resolve();
    },
    remove(path) {
      files.delete(path);
      return Promise.resolve();
    },
    mode: (path) => Promise.resolve(files.has(path) ? 0o644 : undefined),
    realPath: (path) => Promise.resolve(path),
  };
}

/**
 * A new demo hub. `emit` delivers its events to the page; the demo backend's terminals call the
 * tile half (`add`, `remove`, `setStatus`, `ask`, `send`, `take`). `codexUntrusted`: fake a Codex
 * that does not trust Qutty's installed hooks, until Re-trust.
 */
export function createDemoHub(
  emit: DemoHubEmit,
  opts: { codexUntrusted?: boolean } = {},
) {
  let pendingTiles: ReturnType<typeof setTimeout> | undefined;
  const snapshot = (): HubSnapshot => ({
    running: true,
    tiles: registry.list(),
  });
  // Coalesced and a little late, like the desktop event: the page learns a terminal's PTY id
  // from `spawn` before it hears about the tile.
  const registry = new Registry(() => {
    pendingTiles ??= setTimeout(() => {
      pendingTiles = undefined;
      emit.tiles(snapshot());
    }, 0);
  });
  const asks = new Map<
    string,
    { request: AskRequest; reply(action: string | null): void }
  >();
  const inboxes = new Map<string, DemoMessage[]>();
  let nextAsk = 0;

  // The companion: the real runtime over the fake brain, the companion's real mailbox.
  const companionBox = new Mailboxes((owner) => {
    if (owner === COMPANION && companionBox.unread(COMPANION) > 0) {
      runtime.mailArrived();
    }
  });
  // The API key brain's key, in memory (the desktop app's hub keeps it in the OS keychain).
  const keyStore = memorySecretStore();
  const keys = companionKeys(() => keyStore);
  const audit = new AuditLog(
    undefined,
    (entry) => emit.companion({ kind: "activity", entry }),
  );
  const controls = new Map<string, (r: ControlResult) => void>();
  let nextControl = 0;
  /** A command for the page, answered by its `controlDone`. */
  const ask = (command: ControlCommand): Promise<ControlResult> => {
    const requestId = `demo-ctl-${++nextControl}`;
    return new Promise<ControlResult>((resolve) => {
      controls.set(requestId, resolve);
      emit.control({ requestId, command });
    });
  };
  const control = (command: ControlCommand): Promise<ControlResult> =>
    ask(command).then((result) => {
      audit.record({
        tool: `${command.kind}_tile`,
        by: COMPANION,
        args: { ...command },
        ok: result.ok,
        ...(result.ok ? {} : { error: result.error }),
      });
      return result;
    });
  // The page's web tiles, and the companion's web tools over them (each call audited).
  const webTiles = new WebTiles(registry);
  const web = webToolHost({
    tiles: webTiles,
    tile: (target) => {
      const t = registry.resolve(target);
      if (!t) {
        throw new HubError(
          `no tile is called "${target}" (list_peers shows the names)`,
        );
      }
      return t;
    },
    control: ask,
  });
  const tool = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> => {
    const spec = WEB_TOOLS.find((t) => t.name === name);
    let out: { text: string; isError: boolean };
    if (!spec) out = { text: `unknown tool: ${name}`, isError: true };
    else {
      try {
        const v = await spec.run(args, web);
        out = {
          text: v instanceof ToolContent
            ? contentText(v.content)
            : typeof v === "string"
            ? v
            : JSON.stringify(v, null, 2),
          isError: false,
        };
      } catch (e) {
        if (!(e instanceof HubError)) throw e;
        out = { text: e.message, isError: true };
      }
    }
    if (name !== "read_page") {
      audit.record({
        tool: name,
        by: COMPANION,
        args,
        ok: !out.isError,
        ...(out.isError ? { error: out.text } : {}),
      });
    }
    return out;
  };
  const runtime = new CompanionRuntime({
    mailbox: companionBox,
    adapter: "Demo brain",
    enabled: false, // until the page sends its settings
    emit: (update) => emit.companion(update),
    createBrain: () =>
      new DemoBrain({
        tiles: () => registry.list(),
        send: (to, text) => deliverTo(COMPANION, COMPANION, to, text),
        control,
      }),
  });
  const says = new Map<string, (action: string | null) => void>();

  // --- Demo Companion Swarm engine (mixed harnesses + real Leader/consent enforcement) ---------
  let swarmConfig: SwarmConfig = { ...DEFAULT_SWARM_CONFIG, members: [] };
  const swarmRuntime = new Map<string, SwarmMemberRuntimeState>();
  const swarmMessages: SwarmMessage[] = [];
  const swarmAudit: SwarmAuditEvent[] = [];
  const swarmTimers = new Set<ReturnType<typeof setTimeout>>();
  let swarmSeq = 0;

  const scheduleSwarm = (fn: () => void, ms: number): void => {
    const t = setTimeout(() => {
      swarmTimers.delete(t);
      fn();
    }, ms);
    swarmTimers.add(t);
  };

  const emitSwarm = (ev: SwarmEvent) => emit.swarm?.(ev);

  const ensureDemoMemberStates = () => {
    const live = new Set(swarmConfig.members.map((m) => m.id));
    for (const id of [...swarmRuntime.keys()]) {
      if (!live.has(id)) swarmRuntime.delete(id);
    }
    for (const m of swarmConfig.members) {
      if (!swarmRuntime.has(m.id)) {
        swarmRuntime.set(m.id, {
          memberId: m.id,
          status: swarmConfig.enabled && m.status === "active"
            ? "idle"
            : "offline",
          unreadCount: 0,
        });
      }
    }
  };

  const getSwarmSnapshot = (): SwarmSnapshot => {
    ensureDemoMemberStates();
    const rt: Record<string, SwarmMemberRuntimeState> = {};
    for (const m of swarmConfig.members) {
      rt[m.id] = {
        ...(swarmRuntime.get(m.id) ?? {
          memberId: m.id,
          status: "offline",
          unreadCount: 0,
        }),
      };
    }
    return {
      config: structuredClone(swarmConfig),
      runtime: rt,
      messages: [...swarmMessages],
      audit: [...swarmAudit],
    };
  };

  const pushSwarmMessage = (
    msg: Omit<SwarmMessage, "id" | "at">,
  ): SwarmMessage => {
    const full: SwarmMessage = {
      ...msg,
      id: `demo-smsg-${Date.now()}-${++swarmSeq}`,
      at: Date.now(),
    };
    swarmMessages.push(full);
    if (swarmMessages.length > 200) {
      swarmMessages.splice(0, swarmMessages.length - 200);
    }
    emitSwarm({ kind: "message", message: full });
    return full;
  };

  const pushSwarmAudit = (ev: SwarmAuditEvent): void => {
    swarmAudit.push(ev);
    if (swarmAudit.length > 200) {
      swarmAudit.splice(0, swarmAudit.length - 200);
    }
    emitSwarm({ kind: "audit", event: ev });
  };

  const setDemoMemberState = (
    memberId: string,
    patch: Partial<Omit<SwarmMemberRuntimeState, "memberId">>,
    extra?: {
      text?: string;
      done?: boolean;
      isError?: boolean;
      mood?: string;
    },
  ) => {
    const prev = swarmRuntime.get(memberId) ?? {
      memberId,
      status: "idle" as const,
      unreadCount: 0,
    };
    const next: SwarmMemberRuntimeState = { ...prev, ...patch, memberId };
    swarmRuntime.set(memberId, next);
    emitSwarm({
      kind: "member-update",
      memberId,
      state: next,
      ...(extra ?? {}),
    });
  };

  /** Find another active colleague mentioned in `text` so the demo simulates cross-harness sync. */
  const findMentionedColleague = (
    sender: SwarmMember,
    text: string,
  ): SwarmMember | undefined => {
    const lower = text.toLowerCase();
    return swarmConfig.members.find((m) =>
      m.id !== sender.id &&
      m.status === "active" &&
      (lower.includes(m.name.toLowerCase()) ||
        (m.roleTitle.length >= 3 &&
          lower.includes(m.roleTitle.toLowerCase())))
    );
  };

  const simulateDemoTurn = (member: SwarmMember, text: string): number => {
    const turn = ++swarmSeq;
    setDemoMemberState(member.id, { status: "thinking" }, { done: false });
    const colleague = findMentionedColleague(member, text);
    if (colleague) {
      // Simulate direct cross-harness inter-companion coordination on the live Swarm Feed.
      pushSwarmMessage({
        fromId: member.id,
        fromName: member.name,
        fromRole: member.roleTitle,
        fromEngine: member.engine,
        toId: colleague.id,
        toName: colleague.name,
        kind: "direct",
        text:
          `Checking in from ${member.roleTitle} (${member.engine}): ${text}`,
      });
      setDemoMemberState(colleague.id, { status: "thinking" }, { done: false });
      scheduleSwarm(() => {
        const peerReply =
          `Confirmed from ${colleague.name} (${colleague.roleTitle} on ${colleague.engine}) — aligned and ready.`;
        pushSwarmMessage({
          fromId: colleague.id,
          fromName: colleague.name,
          fromRole: colleague.roleTitle,
          fromEngine: colleague.engine,
          toId: member.id,
          toName: member.name,
          kind: "direct",
          text: peerReply,
        });
        setDemoMemberState(
          colleague.id,
          { status: "idle", lastText: peerReply, mood: "success" },
          { text: peerReply, done: true, mood: "success" },
        );
        const reply =
          `As ${member.roleTitle} (${member.engine}), I checked directly with ${colleague.name} (${colleague.roleTitle}, ${colleague.engine}) and we're aligned on "${text}".`;
        pushSwarmMessage({
          fromId: member.id,
          fromName: member.name,
          fromRole: member.roleTitle,
          fromEngine: member.engine,
          toId: "user",
          toName: "User",
          kind: "chat",
          text: reply,
        });
        setDemoMemberState(
          member.id,
          { status: "idle", lastText: reply, mood: "success" },
          { text: reply, done: true, mood: "success" },
        );
      }, 20);
      return turn;
    }

    scheduleSwarm(() => {
      const reply =
        `${member.name} (${member.roleTitle} · ${member.engine}) at ${swarmConfig.companyName}: on it — "${text}".`;
      pushSwarmMessage({
        fromId: member.id,
        fromName: member.name,
        fromRole: member.roleTitle,
        fromEngine: member.engine,
        toId: "user",
        toName: "User",
        kind: "chat",
        text: reply,
      });
      setDemoMemberState(
        member.id,
        { status: "idle", lastText: reply },
        { text: reply, done: true },
      );
    }, 15);
    return turn;
  };

  const swarm = {
    snapshot: (): Promise<SwarmSnapshot> => Promise.resolve(getSwarmSnapshot()),
    configure: (raw: Partial<SwarmConfig>): Promise<SwarmSnapshot> => {
      swarmConfig = sanitizeSwarmConfig({
        ...swarmConfig,
        ...raw,
        version: 1,
      });
      ensureDemoMemberStates();
      for (const m of swarmConfig.members) {
        swarmRuntime.set(m.id, {
          ...(swarmRuntime.get(m.id) ?? {
            memberId: m.id,
            status: "offline",
            unreadCount: 0,
          }),
          status: swarmConfig.enabled && m.status === "active"
            ? "idle"
            : "offline",
        });
      }
      const snap = getSwarmSnapshot();
      emitSwarm({ kind: "snapshot", snapshot: snap });
      return Promise.resolve(snap);
    },
    applyTemplate: (
      templateId: string,
      opts?: { companyName?: string; enableLeader?: boolean },
    ): Promise<SwarmSnapshot> => {
      swarmConfig = instantiateSwarmTemplate(templateId, opts);
      swarmRuntime.clear();
      ensureDemoMemberStates();
      pushSwarmAudit({
        id: `demo-audit-${Date.now()}-${++swarmSeq}`,
        at: Date.now(),
        actor: "user",
        actorName: "User",
        action: "apply-template",
        reason: `Applied template "${templateId}" (${swarmConfig.companyName})`,
        allowed: true,
      });
      const snap = getSwarmSnapshot();
      emitSwarm({ kind: "snapshot", snapshot: snap });
      return Promise.resolve(snap);
    },
    send: (
      memberIdOrQuery: string,
      text: string,
      _via: "chat" | "voice" = "chat",
    ): Promise<{ turn: number; memberId: string }> => {
      const clean = text.trim();
      if (!clean) return Promise.reject(new Error("message text is empty"));
      const member = resolveSwarmTarget(swarmConfig, memberIdOrQuery);
      if (!member) {
        return Promise.reject(
          new Error(`No swarm companion matching "${memberIdOrQuery}".`),
        );
      }
      if (!swarmConfig.enabled) {
        swarmConfig = sanitizeSwarmConfig({ ...swarmConfig, enabled: true });
      }
      if (member.status === "paused") {
        return Promise.reject(
          new Error(`${member.name} (${member.roleTitle}) is paused.`),
        );
      }
      pushSwarmMessage({
        fromId: "user",
        fromName: "User",
        fromRole: "User",
        fromEngine: "user",
        toId: member.id,
        toName: member.name,
        kind: "chat",
        text: clean,
      });
      const turn = simulateDemoTurn(member, clean);
      return Promise.resolve({ turn, memberId: member.id });
    },
    broadcast: (
      text: string,
      department?: string,
    ): Promise<{ count: number; memberIds: string[] }> => {
      const clean = text.trim();
      if (!clean) return Promise.reject(new Error("broadcast text is empty"));
      if (!swarmConfig.enabled) {
        swarmConfig = sanitizeSwarmConfig({ ...swarmConfig, enabled: true });
      }
      const dept = department?.trim().toLowerCase();
      const targets = swarmConfig.members.filter((m) =>
        m.status === "active" &&
        (!dept || m.department.toLowerCase() === dept)
      );
      if (targets.length === 0) {
        return Promise.reject(
          new Error(
            dept
              ? `No active companions in department "${department}".`
              : "No active companions in the swarm.",
          ),
        );
      }
      pushSwarmMessage({
        fromId: "user",
        fromName: "User",
        fromRole: "User",
        fromEngine: "user",
        toId: "all",
        toName: department?.trim()
          ? `${department.trim()} Department`
          : "All Companions",
        kind: "broadcast",
        text: clean,
      });
      for (const m of targets) simulateDemoTurn(m, clean);
      return Promise.resolve({
        count: targets.length,
        memberIds: targets.map((m) => m.id),
      });
    },
    hire: (
      input: HireSwarmMemberInput,
      caller: SwarmRosterCaller = { kind: "user" },
    ): Promise<{
      ok: boolean;
      member?: SwarmMember;
      error?: string;
      code?: string;
      snapshot: SwarmSnapshot;
    }> => {
      const res = hireSwarmMember(swarmConfig, input, caller);
      pushSwarmAudit(res.audit);
      if (!res.ok) {
        return Promise.resolve({
          ok: false,
          code: res.code,
          error: res.error,
          snapshot: getSwarmSnapshot(),
        });
      }
      swarmConfig = res.config;
      ensureDemoMemberStates();
      const snap = getSwarmSnapshot();
      emitSwarm({ kind: "snapshot", snapshot: snap });
      return Promise.resolve({ ok: true, member: res.member, snapshot: snap });
    },
    dismiss: (
      target: string,
      reason?: string,
      caller: SwarmRosterCaller = { kind: "user" },
    ): Promise<{
      ok: boolean;
      dismissed?: SwarmMember;
      error?: string;
      code?: string;
      snapshot: SwarmSnapshot;
    }> => {
      const res = dismissSwarmMember(swarmConfig, target, caller, reason);
      pushSwarmAudit(res.audit);
      if (!res.ok) {
        return Promise.resolve({
          ok: false,
          code: res.code,
          error: res.error,
          snapshot: getSwarmSnapshot(),
        });
      }
      swarmConfig = res.config;
      ensureDemoMemberStates();
      const snap = getSwarmSnapshot();
      emitSwarm({ kind: "snapshot", snapshot: snap });
      return Promise.resolve({
        ok: true,
        dismissed: res.dismissed,
        snapshot: snap,
      });
    },
    updateMember: (
      memberId: string,
      patch: Partial<Omit<SwarmMember, "id" | "createdAt" | "createdBy">>,
    ): Promise<SwarmSnapshot> => {
      swarmConfig = updateSwarmMember(swarmConfig, memberId, patch);
      ensureDemoMemberStates();
      const m = swarmConfig.members.find((x) => x.id === memberId);
      if (m) {
        pushSwarmAudit({
          id: `demo-audit-${Date.now()}-${++swarmSeq}`,
          at: Date.now(),
          actor: "user",
          actorName: "User",
          action: "update-member",
          targetId: m.id,
          targetName: m.name,
          roleTitle: m.roleTitle,
          allowed: true,
        });
        setDemoMemberState(m.id, {
          status: swarmConfig.enabled && m.status === "active"
            ? "idle"
            : "offline",
        });
      }
      const snap = getSwarmSnapshot();
      emitSwarm({ kind: "snapshot", snapshot: snap });
      return Promise.resolve(snap);
    },
    setLeader: (
      leaderId: string | null,
      allowRosterManagement = false,
    ): Promise<SwarmSnapshot> => {
      const { config, audit: ev } = setSwarmLeader(
        swarmConfig,
        leaderId,
        allowRosterManagement,
      );
      pushSwarmAudit(ev);
      if (ev.allowed) swarmConfig = config;
      const snap = getSwarmSnapshot();
      emitSwarm({ kind: "snapshot", snapshot: snap });
      return Promise.resolve(snap);
    },
    setConsent: (allowed: boolean): Promise<SwarmSnapshot> => {
      const { config, audit: ev } = setLeaderRosterConsent(
        swarmConfig,
        allowed,
      );
      pushSwarmAudit(ev);
      swarmConfig = config;
      const snap = getSwarmSnapshot();
      emitSwarm({ kind: "snapshot", snapshot: snap });
      return Promise.resolve(snap);
    },
  };

  /** Queue `text` from `fromName` for the tile `to` names; its name, or `undefined`. */
  const deliverTo = (
    from: string,
    fromName: string,
    to: string,
    text: string,
  ): string | undefined => {
    const recipient = registry.resolve(to);
    if (!recipient || recipient.id === from) return undefined;
    const inbox = inboxes.get(recipient.id) ?? [];
    inbox.push({ fromName, text });
    inboxes.set(recipient.id, inbox);
    registry.setUnread(recipient.id, inbox.length);
    return recipient.name;
  };

  const fs = memoryFs(demoConfigFiles());
  const paths = hubPaths(DEMO_HOME);
  const files = integrationFiles(DEMO_HOME, paths);
  let codexTrusted = !opts.codexUntrusted;
  const status = async () => {
    const rows = await integrationStatus(fs, files, paths);
    const codex = rows.find((r) => r.target === "codex");
    if (codex?.installed && !codexTrusted) {
      codex.trust = "untrusted";
      codex.warning = codexTrustWarning({
        trusted: false,
        untrusted: [...CODEX_HOOK_EVENTS],
        hashChanged: false,
      });
    }
    return rows;
  };

  /** Close question `id` (answered, or its tile went away) without replying. */
  const close = (id: string) => {
    const a = asks.get(id);
    if (!a) return undefined;
    asks.delete(id);
    emit.askClosed(id);
    return a;
  };

  return {
    // --- The page's half (what the `hub` desktop extension offers) -------------------------

    snapshot(): Promise<HubSnapshot & { asks: AskRequest[] }> {
      return Promise.resolve({
        ...snapshot(),
        asks: [...asks.values()].map((a) => ({ ...a.request })),
      });
    },
    /** The user's answer (`null`: dismissed); false when the question is already closed. */
    answer(id: string, action: string | null): Promise<boolean> {
      const a = close(id);
      a?.reply(action);
      return Promise.resolve(a !== undefined);
    },
    setLabel(id: string, label: string): Promise<void> {
      registry.setMeta(id, { label });
      return Promise.resolve();
    },
    /** The page's web tiles (all of them). */
    setWebTiles(tiles: WebTileReport[]): Promise<void> {
      webTiles.sync(DEFAULT_WEB_OWNER, tiles);
      return Promise.resolve();
    },
    integrationStatus: (): Promise<IntegrationStatus[]> => status(),
    async integrationInstall(
      target: IntegrationTarget,
    ): Promise<IntegrationStatus[]> {
      // Installing the installed Codex block again is Re-trust.
      const before = (await status()).find((r) => r.target === target);
      if (target === "codex" && before?.installed) codexTrusted = true;
      await installIntegration(fs, files, paths, target);
      return await status();
    },
    async integrationUninstall(
      target: IntegrationTarget,
    ): Promise<IntegrationStatus[]> {
      await uninstallIntegration(fs, files, paths, target);
      return await status();
    },

    // --- The demo terminals' half ----------------------------------------------------------

    /** Register terminal `id` (an agent tool with its `harness`); returns its hub name. */
    add(id: string, harness?: string, sandbox = false, model?: string): string {
      const name = registry.add({
        id,
        ...(harness ? { harness } : {}),
        ...(model ? { model } : {}),
        ...(sandbox ? { sandbox } : {}),
      }).name;
      // A demo agent's SessionStart hook would send its session id.
      if (harness) registry.setSession(id, `demo-session-${id}`);
      return name;
    },
    /** Terminal `id` ended: its tile, mailbox and open questions go. */
    remove(id: string): void {
      registry.remove(id);
      inboxes.delete(id);
      for (const [askId, a] of [...asks]) {
        if (a.request.from === id) close(askId);
      }
    },
    setStatus(id: string, status: TileStatus, note?: string): void {
      registry.setStatus(id, status, note);
    },
    /** Rename tile `id` (an agent tile's header); the name. Throws with the reason. */
    rename(id: string, name: string): string {
      return registry.rename(id, name).name;
    },
    /** Tile `id`'s "Don't resume this agent" (its header menu). */
    setNoResume(id: string, on: boolean): Promise<void> {
      registry.setNoResume(id, on);
      return Promise.resolve();
    },
    /** The user saw tile `id` (focused in the front window): its finished turn is noticed. */
    seen(id: string): Promise<void> {
      registry.setAttention(id, false);
      return Promise.resolve();
    },
    /** Mark tile `id` resumed after a restart (the demo agent's `/resumed`). */
    setResumed(id: string): void {
      registry.setResumed(id, true);
    },
    /** The agent detection debug command: the demo has no screen detection, only the hub. */
    detection(id: string): Promise<AgentDetectionInfo> {
      const tile = registry.get(id);
      return Promise.resolve({
        tileId: id,
        ...(tile?.harness
          ? { agent: tile.harness, via: "harness" as const }
          : {}),
        hooked: tile?.harness !== undefined,
        ...(tile ? { status: tile.status } : {}),
        errors: [],
      });
    },
    /**
     * Ask the user from tile `from`: the tile waits until `reply` gets the answer (`null` when
     * dismissed). Returns the question's id.
     */
    ask(
      from: string,
      text: string,
      actions: string[],
      reply: (action: string | null) => void,
    ): string {
      const id = `demo-ask-${++nextAsk}`;
      const request: AskRequest = {
        id,
        from,
        fromName: registry.get(from)?.name ?? from,
        text,
        actions: [...actions],
      };
      registry.setStatus(from, "waiting");
      asks.set(id, {
        request,
        reply(action) {
          registry.setStatus(from, "idle");
          reply(action);
        },
      });
      emit.ask({ ...request, actions: [...actions] });
      return id;
    },
    /**
     * Queue a message from tile `from` for the tile named (or with id) `to`. Returns the
     * recipient's name, or `undefined` when there is no other tile by that name.
     */
    send(from: string, to: string, text: string): string | undefined {
      const fromName = registry.get(from)?.name ?? from;
      if (to.toLowerCase() === COMPANION) {
        companionBox.post({ from, fromName, to: COMPANION, text });
        return COMPANION;
      }
      return deliverTo(from, fromName, to, text);
    },
    /**
     * `qutty-hook say …` from tile `from`: the bubble shows it; `reply` gets the button pressed
     * when the args ask to `--wait`. Returns an error to print, if any.
     */
    say(
      from: string,
      args: string[],
      reply: (action: string | null) => void,
    ): string | undefined {
      try {
        const { message, wait } = parseSayRequest(parseSayArgs(args));
        if (wait) says.set(message.id, reply);
        emit.say({
          message: { ...message, from: registry.get(from)?.name ?? from },
          wait,
        });
        return undefined;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    },
    /** The companion's page half (the `hub` extension's companion methods). */
    companion: {
      /** Call web tool `name` as the companion (what its brain would call over MCP). */
      tool,
      keyStatus: () => keys.presence(),
      keySet: (key: string) => keys.set("anthropic", key),
      keyClear: () => keys.clear("anthropic"),
      status: () =>
        Promise.resolve({
          status: runtime.status(),
          activity: audit.recent(),
        }),
      send: (text: string, via: "chat" | "voice" = "chat") =>
        Promise.resolve({ turn: runtime.userSays(text, via) }),
      configure(
        enabled: boolean,
        model: string,
        engine = "claude",
        _name?: string,
      ) {
        // The demo brain answers either way (it has no system prompt to name it in); the label
        // says which one Settings picked.
        runtime.setAdapter(
          engine === "ollama"
            ? `Demo brain (Ollama ${model || "?"})`
            : engine === "anthropic"
            ? `Demo brain (Anthropic API ${model || "default"})`
            : engine === "antigravity"
            ? `Demo brain (Antigravity${model ? ` ${model}` : ""})`
            : engine === "gemini"
            ? `Demo brain (Gemini CLI${model ? ` ${model}` : ""})`
            : engine === "codex"
            ? `Demo brain (Codex${model ? ` ${model}` : ""})`
            : engine === "opencode"
            ? `Demo brain (OpenCode${model ? ` ${model}` : ""})`
            : engine === "goose"
            ? `Demo brain (Goose${model ? ` ${model}` : ""})`
            : "Demo brain",
        );
        runtime.setEnabled(enabled);
        return Promise.resolve(runtime.status());
      },
      sayDone(id: string, action: string | null): Promise<boolean> {
        const done = says.get(id);
        says.delete(id);
        done?.(action);
        return Promise.resolve(done !== undefined);
      },
      controlDone(requestId: string, result: ControlResult): Promise<boolean> {
        const done = controls.get(requestId);
        controls.delete(requestId);
        done?.(result);
        return Promise.resolve(done !== undefined);
      },
    },
    /** Companion Swarm page half (matching `desktop/hub.ts` `swarm*` methods). */
    swarm,
    /** Hand tile `id` its queued messages (its unread count drops to 0). */
    take(id: string): DemoMessage[] {
      const inbox = inboxes.get(id) ?? [];
      inboxes.delete(id);
      if (inbox.length > 0) registry.setUnread(id, 0);
      return inbox;
    },
    /** Stop the pending snapshot timer (tests). */
    dispose(): void {
      clearTimeout(pendingTiles);
      pendingTiles = undefined;
      for (const t of swarmTimers) clearTimeout(t);
      swarmTimers.clear();
      runtime.stop();
    },
  };
}

/** The demo hub (see {@linkcode createDemoHub}). */
export type DemoHub = ReturnType<typeof createDemoHub>;
