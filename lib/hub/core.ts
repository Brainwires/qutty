/**
 * The hub's logic, independent of sockets and the desktop runtime: the registry, the mailboxes,
 * message routing, `ask_user`, hook handling and the companion's actions. desktop/hub.ts wires it
 * to the PTYs, the per-tile sockets and the page; the tests drive it directly.
 *
 * @module
 */

import { Mailboxes } from "./mailbox.ts";
import { Registry, type TileSeed } from "./registry.ts";
import {
  type AskRequest,
  BROADCAST,
  COMPANION,
  type HubIdentity,
  type HubMessage,
  type HubSnapshot,
  type TileInfo,
  type TileStatus,
  USER,
} from "./protocol.ts";
import {
  contextOutput,
  formatMessages,
  type HookOutput,
  hookWaitDetail,
  isHookEvent,
  notificationStatus,
  sessionIntro,
  stopOutput,
  type WaitDetail,
} from "./hooks.ts";
import type { ScrollbackPage } from "./mirror.ts";
import { clipOutputChunk, HubEventStream } from "./events.ts";
import type { TileWorktree } from "../scm/worktree-info.ts";
import type { AgentKind } from "../agent/adapter.ts";
import { type WebTileReport, WebTiles } from "./web-tiles.ts";
import type { PageRequest } from "../web/page-script.ts";
import {
  type SharedContextEntry,
  SharedContextStore,
} from "../agent/interoperable-context.ts";
import type { OscAgentStatus } from "../terminal-protocols.ts";
import {
  type HireSwarmMemberInput,
  parseSwarmPeerId,
  type SwarmMember,
  type SwarmMessage,
  swarmPeerId,
} from "../companion/swarm.ts";
import type {
  HeadcountRequest,
  ResourceLease,
  SwarmActionCheckInput,
} from "../companion/swarm-governance.ts";
import type { SwarmJevSignals } from "../companion/jev-gate.ts";
import {
  createDemoSharedDocsBackend,
  projectKeyForPath,
  type SharedDoc,
  type SharedDocListOptions,
  type SharedDocMeta,
  type SharedDocSaveInput,
  type SharedDocsBackend,
} from "../workspace/shared-docs.ts";
import {
  type AgentWorkflowSpec,
  type CreateAgentWorkflowResult,
  createWorkflowFromAgentSpec,
  type DeclarativeWorkflow,
} from "../agent/schedules.ts";

/** The longest message text. */
const MAX_TEXT = 32 * 1024;
/** How long a waited-for `ask_user` stays open. */
const ASK_TIMEOUT_MS = 10 * 60_000;

/** Summary of one companion member exposed on the Hub peer registry & `swarm_list`. */
export interface SwarmPeerInfo {
  id: string;
  peerId: string;
  name: string;
  roleTitle: string;
  department: string;
  reportsTo: string | null;
  isLeader: boolean;
  engine: string;
  model?: string;
  status: "active" | "paused";
  online: boolean;
  runtimeStatus?: string;
}

/** Result of a 3-layer org-chart governance / semaphore / Jev action check. */
export interface SwarmActionCheckResult {
  decision: string;
  reason: string;
  owner?: { id: string; name: string; roleTitle: string };
  poolId?: string;
  jev?: {
    consulted: boolean;
    decision: string;
    redirectToId?: string;
    reasons: string[];
    signals?: SwarmJevSignals;
    latencyMs: number;
  };
}

/** Optional Companion Swarm bridge wired into {@linkcode HubEnv} by `desktop/hub.ts` or tests. */
export interface SwarmHubBridge {
  /** Company name and leader/consent metadata. */
  meta?(): {
    companyName: string;
    enabled: boolean;
    leaderId: string | null;
    leaderCanManageRoster: boolean;
  };
  /** List all swarm companions and their live status. */
  list(): SwarmPeerInfo[];
  /** Resolve an id, `companion:<id>`, name, wake alias, or unambiguous roleTitle. */
  resolveTarget(
    query: string,
  ): {
    id: string;
    name: string;
    roleTitle: string;
    peerId: string;
    engine?: string;
    status?: "active" | "paused";
  } | null;
  /** Wake the target companion's CLI harness runtime immediately when mail arrives. */
  onMail?(memberId: string): void;
  /** Record a swarm message on the live Swarm Feed. */
  recordMessage?(msg: Omit<SwarmMessage, "id" | "at">): SwarmMessage;
  /** Leader-only consent-gated hire. */
  hire?(
    callerCompanionId: string | undefined,
    input: HireSwarmMemberInput,
  ): Promise<
    { ok: boolean; member?: SwarmMember; error?: string; code?: string }
  >;
  /** Leader-only consent-gated dismiss. */
  dismiss?(
    callerCompanionId: string | undefined,
    target: string,
    reason?: string,
  ): Promise<
    { ok: boolean; dismissed?: SwarmMember; error?: string; code?: string }
  >;
  /** Submit a chain-of-command staffing proposal up `reportsTo`. */
  requestHeadcount?(
    callerCompanionId: string | undefined,
    proposal: HireSwarmMemberInput,
    justification: string,
  ): Promise<{ ok: boolean; request?: HeadcountRequest; error?: string }>;
  /** Endorse (on approval chain) or approve/deny (consented Leader) a headcount request. */
  reviewHeadcount?(
    callerCompanionId: string | undefined,
    requestId: string,
    action: "endorse" | "approve" | "deny",
    reason?: string,
  ): Promise<{
    ok: boolean;
    request?: HeadcountRequest;
    member?: SwarmMember;
    error?: string;
    code?: string;
  }>;
  /** Run 3-layer org policy + semaphore + Jev semantic boundary check. */
  checkAction?(
    callerCompanionId: string | undefined,
    input: Omit<SwarmActionCheckInput, "actorId"> & {
      summary?: string;
      userRequest?: string;
      consultJev?: boolean;
    },
  ): Promise<SwarmActionCheckResult>;
  /** Acquire a finite resource pool semaphore lease. */
  acquireResource?(
    callerCompanionId: string | undefined,
    poolId: string,
    purpose: string,
  ): Promise<{
    ok: boolean;
    lease?: ResourceLease;
    error?: string;
    activeHolders?: ResourceLease[];
  }>;
  /** Release a held finite resource pool semaphore lease. */
  releaseResource?(
    callerCompanionId: string | undefined,
    leaseId: string,
  ): Promise<{ ok: boolean; error?: string }>;
}

/** What the hub needs from its environment (desktop/hub.ts; fakes in tests). */
export interface HubEnv {
  /** A tile's screen mirror. */
  mirror(tileId: string):
    | {
      screen(): Promise<string[]>;
      scrollback(
        opts: { offset?: number; lines?: number; grep?: string },
      ): Promise<ScrollbackPage>;
    }
    | undefined;
  /** Type into a tile (companion only). */
  write(tileId: string, text: string): Promise<void>;
  /** Show an `ask_user` question on the page. */
  ask(request: AskRequest): void;
  /** The question was answered or withdrawn: take it off the page. */
  askClosed(id: string): void;
  /**
   * A companion command the page carries out (spawn / close / focus a tile); resolves with the
   * page's answer (a spawned tile's id).
   */
  control(command: ControlCommand): Promise<ControlResult>;
  /** The registry changed. */
  changed(snapshot: HubSnapshot): void;
  /** The git checkout a folder is in, for each tile's `worktree` (absent: none). */
  worktreeOf?(cwd: string): TileWorktree | undefined;
  /** A message for the companion was queued (the companion runtime picks it up). */
  companionMail?(): void;
  /**
   * Why tile `tileId` is about to wait on the user (a hook's permission prompt or last reply, an
   * `ask_user` question): told just before its status changes, for the system notifications.
   */
  waitDetail?(tileId: string, detail: WaitDetail): void;
  /** Shared workspace context changed (Interoperable Context bridge). */
  contextChanged?(entries: SharedContextEntry[]): void;
  /** Multi-companion swarm bridge for direct cross-harness messaging & roster governance. */
  swarm?: SwarmHubBridge;
  /** Branch-independent shared project docs backend (desktop/hub.ts: DiskSharedDocsStore). */
  sharedDocs?: SharedDocsBackend;
  /** Save an agent-authored workflow routine into Qutty's scheduler (desktop/hub.ts). */
  saveWorkflowRoutine?(
    spec: AgentWorkflowSpec,
  ): Promise<CreateAgentWorkflowResult> | CreateAgentWorkflowResult;
}

/**
 * A companion command for the page. `spawn` opens a tile from the `+` picker entry `profile`
 * (an entry id, `shell:/bin/zsh`, `agent:claude`, `ssh:host`; default: the login shell); with
 * `command`, the hub types that line into the new tile once it exists.
 */
export type ControlCommand =
  | { kind: "spawn"; command?: string; profile?: string }
  | CodingCommand
  | { kind: "close"; tileId: string }
  /**
   * `owner` (the tile's workspace) sends it to that workspace's window rather than the active one:
   * a click on a system notification (desktop/agent-notify.ts).
   */
  | { kind: "focus"; tileId: string; owner?: string }
  | WebCommand;

/**
 * Open a Coding tile (the companion's `spawn_tile` with `kind: "coding"`), the way + ▾ → Coding
 * does: its agent (absent: Claude Code), its folder (`~` is the home folder), a preset of Settings
 * → Agents (its name or id) and a model. The page answers with the new session's hub id
 * (`agent-3`).
 */
export interface CodingCommand {
  kind: "coding";
  agent?: AgentKind;
  folder: string;
  preset?: string;
  model?: string;
}

/**
 * A web tile command (the companion's web tools, lib/hub/web-tools.ts): `op` for the page's tile
 * `tileId` (its own id, `t7`) in the window showing workspace `owner`. `open` has no tile: it
 * opens one (beside `beside`, a PTY id or a page tile id; in `owner`'s window when given).
 */
export interface WebCommand {
  kind: "web";
  op: WebOp;
  tileId?: string;
  owner?: string;
}

/** What a web command does. */
export type WebOp =
  | PageRequest
  | { op: "open"; url?: string; beside?: string }
  | { op: "navigate"; url: string }
  | { op: "go"; action: "back" | "forward" | "reload" }
  | { op: "eval"; script: string }
  | { op: "screenshot" }
  | { op: "close" }
  | { op: "focus" };

/**
 * The page's answer to a {@linkcode ControlCommand}: the spawned tile's PTY id, a web command's
 * `value` (JSON), or why not. `owner` is the workspace of the window that answered (the desktop
 * extension adds it).
 */
export type ControlResult =
  | { ok: true; tileId?: string; value?: unknown; owner?: string }
  | { ok: false; error: string };

/** The owner of web tiles a page reports without one (the browser demo's single window). */
export const DEFAULT_WEB_OWNER = "demo";

/** A hook input's `session_id` when it is a plausible id (a uuid, in both harnesses). */
function sessionIdOf(
  input: Record<string, unknown>,
): string | undefined {
  const v = input.session_id;
  return typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v)
    ? v
    : undefined;
}

/** A user-facing failure (bad target, bad name, …): becomes an `isError` tool result. */
export class HubError extends Error {
  override name = "HubError";
}

interface OpenAsk {
  request: AskRequest;
  /** Who gets the answer as a message when nobody waits for it. */
  replyTo: HubIdentity;
  resolve?: (action: string | null) => void;
  /** The asking tile's status before its question put it in `waiting`, given back after. */
  before?: TileStatus;
}

/** The hub. */
export class HubCore {
  readonly registry: Registry;
  readonly mailboxes: Mailboxes;
  /** The windows' web tiles, in the registry as `web-<n>`. */
  readonly webTiles: WebTiles;
  /** Workspace-scoped shared context bridge readable/writable by every Coding tile. */
  readonly context: SharedContextStore;
  /** Sequenced hub event stream (`tile-open`, `tile-close`, `status`, `output`, `message`). */
  readonly events = new HubEventStream();
  #env: HubEnv;
  #asks = new Map<string, OpenAsk>();
  #nextAsk = 0;
  #nextTask = 0;
  #seenTiles = new Map<string, TileInfo>();
  #oscStatus = new Map<string, OscAgentStatus>();
  #fallbackSharedDocs: SharedDocsBackend | undefined;
  #fallbackWorkflows: DeclarativeWorkflow[] = [];

  constructor(env: HubEnv) {
    this.#env = env;
    this.registry = new Registry(
      () => this.#onRegistryChange(),
      (cwd) => this.#env.worktreeOf?.(cwd),
    );
    this.mailboxes = new Mailboxes((owner) => {
      const swarmMemberId = parseSwarmPeerId(owner);
      if (swarmMemberId !== null) {
        if (this.mailboxes.unread(owner) > 0) {
          this.#env.swarm?.onMail?.(swarmMemberId);
        }
        return;
      }
      if (owner !== COMPANION) {
        this.registry.setUnread(owner, this.mailboxes.unread(owner));
      } else if (this.mailboxes.unread(COMPANION) > 0) {
        this.#env.companionMail?.();
      }
    });
    this.webTiles = new WebTiles(this.registry, (id) => this.removeTile(id));
    this.context = new SharedContextStore([], (entries) => {
      this.#env.contextChanged?.(entries);
    });
  }

  #onRegistryChange(): void {
    const snap = this.snapshot();
    const next = new Map<string, TileInfo>();
    for (const tile of snap.tiles) {
      next.set(tile.id, tile);
      const prev = this.#seenTiles.get(tile.id);
      if (!prev) {
        this.events.emit({
          type: "tile-open",
          tileId: tile.id,
          name: tile.name,
          tile,
        });
      } else if (prev.status !== tile.status || prev.note !== tile.note) {
        this.events.emit({
          type: "status",
          tileId: tile.id,
          name: tile.name,
          status: tile.status,
          previous: prev.status,
          ...(tile.note !== undefined ? { note: tile.note } : {}),
        });
      }
    }
    for (const [id, prev] of this.#seenTiles) {
      if (!next.has(id)) {
        this.events.emit({ type: "tile-close", tileId: id, name: prev.name });
      }
    }
    this.#seenTiles = next;
    this.#env.changed(snap);
  }

  /** Record a terminal output chunk on the event stream (for `wait_for_output` & event streams). */
  recordOutput(tileId: string, chunk: string): void {
    if (!chunk) return;
    this.events.emit({
      type: "output",
      tileId,
      chunk: clipOutputChunk(chunk),
    });
  }

  snapshot(): HubSnapshot {
    return { running: true, tiles: this.registry.list() };
  }

  addTile(seed: TileSeed): TileInfo {
    return this.registry.add(seed);
  }

  /** A tile closed: forget it, its mailbox and its open questions. */
  removeTile(id: string): void {
    this.#oscStatus.delete(id);
    this.registry.remove(id);
    this.mailboxes.drop(id);
    for (const [askId, ask] of this.#asks) {
      if (ask.replyTo.role === "tile" && ask.replyTo.tileId === id) {
        this.answer(askId, null);
      }
    }
  }

  // --- Universal OSC 7501 Agent Status -------------------------------------------------------

  /** Active explicit `OSC 7501` status for tile `tileId`, if any. */
  oscStatus(tileId: string): OscAgentStatus | undefined {
    return this.#oscStatus.get(tileId);
  }

  /**
   * Apply a parsed Universal `OSC 7501` status update for tile `tileId`:
   * - `working` -> `busy` (clears attention)
   * - `blocked` -> `waiting` (records waitDetail message for OS notifications)
   * - `done`    -> `idle` + `attention` (records finished detail for OS notifications / inbox)
   * - `idle`    -> clears explicit OSC status override, note, and attention
   */
  applyOscStatus(tileId: string, status: OscAgentStatus): boolean {
    const tile = this.registry.get(tileId);
    if (!tile || tile.kind === "web") return false;
    switch (status.state) {
      case "working":
        this.#oscStatus.set(tileId, status);
        this.registry.setStatus(tileId, "busy", status.message, {
          oscStatus: "working",
        });
        return true;
      case "blocked":
        this.#oscStatus.set(tileId, status);
        if (status.message) {
          this.#env.waitDetail?.(tileId, { kind: "ask", text: status.message });
        }
        this.registry.setStatus(tileId, "waiting", status.message, {
          oscStatus: "blocked",
        });
        return true;
      case "done":
        this.#oscStatus.set(tileId, status);
        this.#env.waitDetail?.(tileId, {
          kind: "finished",
          ...(status.message ? { reply: status.message } : {}),
        });
        this.registry.setStatus(tileId, "idle", status.message, {
          attention: true,
          oscStatus: "done",
        });
        return true;
      case "idle":
        this.#oscStatus.delete(tileId);
        this.registry.setStatus(tileId, "idle", undefined, {
          attention: false,
          oscStatus: null,
        });
        return true;
    }
  }

  /**
   * Handle `OSC 133;D` (shell command finished) for tile `tileId`: any active `working` or
   * `blocked` explicit `OSC 7501` status transitions cleanly to `idle` so stale badges never
   * stick after a script exits or is interrupted. An explicit `done` status keeps its `attention`
   * and `note` until the user looks at the tile, while releasing OSC override ownership for
   * subsequent commands. Returns `true` when any explicit OSC status ownership was released.
   */
  handleOscCommandDone(tileId: string): boolean {
    const cur = this.#oscStatus.get(tileId);
    if (!cur) return false;
    this.#oscStatus.delete(tileId);
    if (cur.state === "working" || cur.state === "blocked") {
      this.registry.setStatus(tileId, "idle", undefined, {
        attention: false,
        oscStatus: null,
      });
    }
    return true;
  }

  /** The tile behind a tile identity (throws when it is gone). */
  self(identity: HubIdentity): TileInfo {
    if (identity.role !== "tile") {
      throw new HubError("the companion is not a tile");
    }
    const tile = this.registry.get(identity.tileId);
    if (!tile) throw new HubError("this tile is gone");
    return tile;
  }

  /** Peer/mailbox key for any hub identity (`pty-3`, `companion`, or `companion:<id>`). */
  peerIdOf(identity: HubIdentity): string {
    if (identity.role === "tile") return identity.tileId;
    return identity.companionId ? swarmPeerId(identity.companionId) : COMPANION;
  }

  /** The mailbox owner, display name, and optional swarm role/engine of an identity. */
  #who(identity: HubIdentity): {
    id: string;
    name: string;
    memberId?: string;
    roleTitle: string;
    engine: string;
  } {
    if (identity.role === "companion") {
      if (identity.companionId) {
        const peerId = swarmPeerId(identity.companionId);
        const found = this.#env.swarm?.list().find((m) =>
          m.id === identity.companionId
        ) ?? this.#env.swarm?.resolveTarget(identity.companionId);
        return {
          id: peerId,
          name: found?.name ?? identity.companionId,
          memberId: identity.companionId,
          roleTitle: found?.roleTitle ?? "Companion",
          engine: found?.engine ?? "companion",
        };
      }
      return {
        id: COMPANION,
        name: COMPANION,
        roleTitle: "Companion",
        engine: "companion",
      };
    }
    const tile = this.self(identity);
    return {
      id: tile.id,
      name: tile.name,
      roleTitle: tile.harness ?? "Tile",
      engine: tile.harness ?? "terminal",
    };
  }

  /** `list_peers`: every tile, the default companion, and active swarm companions when present. */
  listPeers(who: HubIdentity) {
    const swarmMembers = this.#env.swarm?.list() ?? [];
    const companions = swarmMembers.map((m) => ({
      id: m.peerId || swarmPeerId(m.id),
      memberId: m.id,
      name: m.name,
      role: "companion" as const,
      title: m.roleTitle,
      department: m.department,
      reportsTo: m.reportsTo,
      engine: m.engine,
      isLeader: m.isLeader,
      status: m.status,
      online: m.online,
    }));
    return {
      you: this.peerIdOf(who),
      tiles: this.registry.list(),
      companion: {
        name: "companion",
        note:
          "the window's companion (its assistant): it talks to the user and can act on any tile",
      },
      ...(companions.length > 0 ? { companions } : {}),
    };
  }

  /** The tile `target` names (id or name), or a {@linkcode HubError}. */
  tile(target: string): TileInfo {
    const tile = this.registry.resolve(target);
    if (!tile) {
      throw new HubError(
        `no tile is called "${target}" (list_peers shows the names)`,
      );
    }
    return tile;
  }

  /** Tile `id`'s screen mirror, or a {@linkcode HubError} when it has none. */
  envMirror(id: string): NonNullable<ReturnType<HubEnv["mirror"]>> {
    const mirror = this.#env.mirror(id);
    if (!mirror) {
      throw new HubError(
        this.webTiles.place(id)
          ? `${id} is a web tile: it has no terminal screen (read_page reads its page)`
          : `${id} has no screen to read`,
      );
    }
    return mirror;
  }

  // --- web tiles --------------------------------------------------------------------------------

  /** Window `owner`'s page reported its web tiles (all of them). */
  setWebTiles(owner: string, tiles: readonly WebTileReport[]): void {
    this.webTiles.sync(owner, tiles);
  }

  /**
   * Send web command `command` to the page (the web tools, lib/hub/web-tools.ts `webToolHost`);
   * the page's answer.
   */
  webControl(command: WebCommand): Promise<ControlResult> {
    return this.#env.control(command);
  }

  /**
   * Route a message: to a tile (id or name), to `companion`, to a swarm companion (id,
   * `companion:<id>`, name, or roleTitle), or to `all` (every other tile).
   * Returns the queued messages.
   */
  send(
    from: HubIdentity,
    to: string,
    text: string,
    replyTo?: string,
  ): HubMessage[] {
    if (text.length === 0) throw new HubError("the message is empty");
    if (text.length > MAX_TEXT) {
      throw new HubError(`a message has at most ${MAX_TEXT} characters`);
    }
    const sender = this.#who(from);
    const lower = to.toLowerCase();
    if (lower !== BROADCAST && lower !== COMPANION) {
      let swarmTarget = null;
      if (parseSwarmPeerId(to) !== null) {
        swarmTarget = this.#env.swarm?.resolveTarget(to) ?? null;
        if (!swarmTarget) {
          throw new HubError(`no swarm companion matches "${to}"`);
        }
      } else if (!this.registry.resolve(to)) {
        swarmTarget = this.#env.swarm?.resolveTarget(to) ?? null;
      }
      if (swarmTarget) {
        if (swarmTarget.peerId === sender.id) {
          throw new HubError("a companion cannot message itself");
        }
        const msg = this.mailboxes.post({
          from: sender.id,
          fromName: sender.name,
          to: swarmTarget.peerId,
          text,
          ...(replyTo ? { replyTo } : {}),
        });
        this.#env.swarm?.recordMessage?.({
          fromId: sender.memberId ?? sender.id,
          fromName: sender.name,
          fromRole: sender.roleTitle,
          fromEngine: sender.engine,
          toId: swarmTarget.id,
          toName: swarmTarget.name,
          kind: "direct",
          text,
          ...(replyTo ? { replyTo } : {}),
        });
        this.events.emit({
          type: "message",
          id: msg.id,
          from: msg.from,
          fromName: msg.fromName,
          to: msg.to,
        });
        return [msg];
      }
    }
    const recipients = lower === BROADCAST
      ? this.registry.list().filter((t) => t.kind !== "web").map((t) => t.id)
        .filter((id) => id !== sender.id)
      : lower === COMPANION
      ? [COMPANION]
      : [this.#agentTile(to).id];
    if (recipients.length === 0) {
      throw new HubError("there are no other tiles to send to");
    }
    if (recipients.length === 1 && recipients[0] === sender.id) {
      throw new HubError("a tile cannot message itself");
    }
    return recipients.map((r) => {
      const msg = this.mailboxes.post({
        from: sender.id,
        fromName: sender.name,
        to: r,
        text,
        ...(replyTo ? { replyTo } : {}),
      });
      this.events.emit({
        type: "message",
        id: msg.id,
        from: msg.from,
        fromName: msg.fromName,
        to: msg.to,
      });
      return msg;
    });
  }

  // --- Companion Swarm tools --------------------------------------------------------------------

  /** `swarm_list`: live company org chart, leader & consent status, and caller identity. */
  swarmList(who: HubIdentity) {
    const members = this.#env.swarm?.list() ?? [];
    const meta = this.#env.swarm?.meta?.();
    const callerPeerId = this.peerIdOf(who);
    const callerId = who.role === "companion"
      ? (who.companionId ?? COMPANION)
      : who.tileId;
    const callerMember = who.role === "companion" && who.companionId
      ? members.find((m) => m.id === who.companionId)
      : undefined;
    return {
      enabled: meta?.enabled ?? members.length > 0,
      companyName: meta?.companyName ?? "Qutty Co.",
      leaderId: meta?.leaderId ?? members.find((m) => m.isLeader)?.id ?? null,
      leaderCanManageRoster: meta?.leaderCanManageRoster ?? false,
      you: {
        id: callerId,
        peerId: callerPeerId,
        ...(callerMember
          ? {
            name: callerMember.name,
            roleTitle: callerMember.roleTitle,
            department: callerMember.department,
            engine: callerMember.engine,
            isLeader: callerMember.isLeader,
          }
          : {}),
      },
      members,
    };
  }

  /** `swarm_message`: direct cross-harness message to another swarm companion. */
  swarmMessage(
    who: HubIdentity,
    args: {
      to: string;
      text: string;
      replyTo?: string;
      priority?: "normal" | "high";
    },
  ) {
    const swarm = this.#env.swarm;
    if (!swarm) throw new HubError("companion swarm is not active");
    const text = args.text.trim();
    if (!text) throw new HubError("the message is empty");
    if (text.length > MAX_TEXT) {
      throw new HubError(`a message has at most ${MAX_TEXT} characters`);
    }
    const target = swarm.resolveTarget(args.to);
    if (!target) {
      throw new HubError(
        `no swarm companion matches "${args.to}" (call swarm_list to inspect members)`,
      );
    }
    const sender = this.#who(who);
    if (target.peerId === sender.id || target.id === sender.memberId) {
      throw new HubError("a companion cannot message itself");
    }
    const deliveredText = args.priority === "high"
      ? `[HIGH PRIORITY] ${text}`
      : text;
    const msg = this.mailboxes.post({
      from: sender.id,
      fromName: sender.name,
      to: target.peerId,
      text: deliveredText,
      ...(args.replyTo ? { replyTo: args.replyTo } : {}),
    });
    this.events.emit({
      type: "message",
      id: msg.id,
      from: msg.from,
      fromName: msg.fromName,
      to: msg.to,
    });
    const feed = swarm.recordMessage?.({
      fromId: sender.memberId ?? sender.id,
      fromName: sender.name,
      fromRole: sender.roleTitle,
      fromEngine: sender.engine,
      toId: target.id,
      toName: target.name,
      kind: "direct",
      text,
      ...(args.replyTo ? { replyTo: args.replyTo } : {}),
    });
    return {
      id: msg.id,
      to: target.id,
      toPeerId: target.peerId,
      toName: target.name,
      toRole: target.roleTitle,
      priority: args.priority ?? "normal",
      ...(feed ? { feedId: feed.id } : {}),
    };
  }

  /** `swarm_broadcast`: broadcast to all active swarm members (or one department), excluding sender. */
  swarmBroadcast(
    who: HubIdentity,
    args: { text: string; department?: string },
  ) {
    const swarm = this.#env.swarm;
    if (!swarm) throw new HubError("companion swarm is not active");
    const text = args.text.trim();
    if (!text) throw new HubError("the broadcast message is empty");
    if (text.length > MAX_TEXT) {
      throw new HubError(`a message has at most ${MAX_TEXT} characters`);
    }
    const sender = this.#who(who);
    const dept = args.department?.trim().toLowerCase();
    const recipients = swarm.list().filter((m) => {
      if (m.status !== "active") return false;
      if (m.peerId === sender.id || m.id === sender.memberId) return false;
      if (dept && m.department.toLowerCase() !== dept) return false;
      return true;
    });
    if (recipients.length === 0) {
      throw new HubError(
        dept
          ? `no other active companions in department "${args.department}"`
          : "no other active companions to broadcast to",
      );
    }
    const delivered = recipients.map((r) => {
      const msg = this.mailboxes.post({
        from: sender.id,
        fromName: sender.name,
        to: r.peerId,
        text,
      });
      this.events.emit({
        type: "message",
        id: msg.id,
        from: msg.from,
        fromName: msg.fromName,
        to: msg.to,
      });
      return {
        id: r.id,
        name: r.name,
        roleTitle: r.roleTitle,
        peerId: r.peerId,
        messageId: msg.id,
      };
    });
    const feed = swarm.recordMessage?.({
      fromId: sender.memberId ?? sender.id,
      fromName: sender.name,
      fromRole: sender.roleTitle,
      fromEngine: sender.engine,
      toId: "all",
      toName: args.department?.trim()
        ? `${args.department.trim()} Department`
        : "All Companions",
      kind: "broadcast",
      text,
    });
    return {
      count: delivered.length,
      ...(args.department?.trim()
        ? { department: args.department.trim() }
        : {}),
      recipients: delivered,
      ...(feed ? { feedId: feed.id } : {}),
    };
  }

  /** `swarm_read_inbox`: read incoming messages from the caller's companion mailbox. */
  swarmReadInbox(who: HubIdentity, args: { markRead?: boolean } = {}) {
    const owner = this.peerIdOf(who);
    const markRead = args.markRead ?? true;
    const messages = markRead
      ? this.mailboxes.take(owner, "read")
      : this.mailboxes.history(owner).filter((m) => m.state === "queued");
    return {
      owner,
      unread: this.mailboxes.unread(owner),
      messages,
    };
  }

  /** `swarm_delegate`: assign a scoped task to another swarm companion with a unique `taskId`. */
  swarmDelegate(
    who: HubIdentity,
    args: { to: string; task: string; context?: string },
  ) {
    const swarm = this.#env.swarm;
    if (!swarm) throw new HubError("companion swarm is not active");
    const task = args.task.trim();
    if (!task) throw new HubError("the delegated task is empty");
    const context = args.context?.trim();
    const sender = this.#who(who);
    const target = swarm.resolveTarget(args.to);
    if (!target) {
      throw new HubError(
        `no swarm companion matches "${args.to}" (call swarm_list to inspect members)`,
      );
    }
    if (target.peerId === sender.id || target.id === sender.memberId) {
      throw new HubError("a companion cannot delegate a task to itself");
    }
    const taskId = `task-${++this.#nextTask}-${Date.now().toString(36)}`;
    const body = [
      `[DELEGATION taskId=${taskId} from ${sender.name} (${sender.roleTitle})]`,
      task,
      ...(context ? [`Context: ${context}`] : []),
    ].join("\n");
    if (body.length > MAX_TEXT) {
      throw new HubError(`a delegation has at most ${MAX_TEXT} characters`);
    }
    const msg = this.mailboxes.post({
      from: sender.id,
      fromName: sender.name,
      to: target.peerId,
      text: body,
    });
    this.events.emit({
      type: "message",
      id: msg.id,
      from: msg.from,
      fromName: msg.fromName,
      to: msg.to,
    });
    const feed = swarm.recordMessage?.({
      fromId: sender.memberId ?? sender.id,
      fromName: sender.name,
      fromRole: sender.roleTitle,
      fromEngine: sender.engine,
      toId: target.id,
      toName: target.name,
      kind: "delegate",
      text: context ? `${task}\nContext: ${context}` : task,
      taskId,
    });
    return {
      taskId,
      id: msg.id,
      to: target.id,
      toPeerId: target.peerId,
      toName: target.name,
      toRole: target.roleTitle,
      ...(feed ? { feedId: feed.id } : {}),
    };
  }

  /** `swarm_hire`: Leader-only consent-gated companion hire. */
  async swarmHire(who: HubIdentity, input: HireSwarmMemberInput) {
    const swarm = this.#env.swarm;
    if (!swarm?.hire) {
      throw new HubError("companion swarm roster management is not available");
    }
    if (who.role !== "companion") {
      throw new HubError(
        "not-leader: only the designated swarm Leader companion may hire members",
      );
    }
    const res = await swarm.hire(who.companionId, input);
    if (!res.ok) {
      throw new HubError(
        `${res.code ? `${res.code}: ` : ""}${
          res.error ?? "failed to hire swarm member"
        }`,
      );
    }
    return { ok: true, member: res.member };
  }

  /** `swarm_dismiss`: Leader-only consent-gated companion dismissal (never self). */
  async swarmDismiss(
    who: HubIdentity,
    args: { target: string; reason?: string },
  ) {
    const swarm = this.#env.swarm;
    if (!swarm?.dismiss) {
      throw new HubError("companion swarm roster management is not available");
    }
    if (who.role !== "companion") {
      throw new HubError(
        "not-leader: only the designated swarm Leader companion may dismiss members",
      );
    }
    const res = await swarm.dismiss(who.companionId, args.target, args.reason);
    if (!res.ok) {
      throw new HubError(
        `${res.code ? `${res.code}: ` : ""}${
          res.error ?? "failed to dismiss swarm member"
        }`,
      );
    }
    return { ok: true, dismissed: res.dismissed };
  }

  /** `swarm_request_headcount`: non-leader submits a staffing proposal up the `reportsTo` chain. */
  async swarmRequestHeadcount(
    who: HubIdentity,
    proposal: HireSwarmMemberInput,
    justification: string,
  ) {
    const swarm = this.#env.swarm;
    if (!swarm?.requestHeadcount) {
      throw new HubError(
        "companion swarm headcount governance is not available",
      );
    }
    if (who.role !== "companion") {
      throw new HubError("only swarm companions may submit headcount requests");
    }
    const res = await swarm.requestHeadcount(
      who.companionId,
      proposal,
      justification,
    );
    if (!res.ok) {
      throw new HubError(res.error ?? "failed to submit headcount request");
    }
    return { ok: true, request: res.request };
  }

  /** `swarm_review_headcount`: endorse on approval chain, or approve/deny as consented Leader. */
  async swarmReviewHeadcount(
    who: HubIdentity,
    args: {
      requestId: string;
      action: "endorse" | "approve" | "deny";
      reason?: string;
    },
  ) {
    const swarm = this.#env.swarm;
    if (!swarm?.reviewHeadcount) {
      throw new HubError(
        "companion swarm headcount governance is not available",
      );
    }
    if (who.role !== "companion") {
      throw new HubError("only swarm companions may review headcount requests");
    }
    const res = await swarm.reviewHeadcount(
      who.companionId,
      args.requestId,
      args.action,
      args.reason,
    );
    if (!res.ok) {
      throw new HubError(
        `${res.code ? `${res.code}: ` : ""}${
          res.error ?? "failed to review headcount request"
        }`,
      );
    }
    return {
      ok: true,
      request: res.request,
      ...(res.member ? { member: res.member } : {}),
    };
  }

  /** `swarm_check_action`: 3-layer org-chart boundary check (policy + semaphore + Jev). */
  async swarmCheckAction(
    who: HubIdentity,
    input: Omit<SwarmActionCheckInput, "actorId"> & {
      summary?: string;
      userRequest?: string;
      consultJev?: boolean;
    },
  ): Promise<SwarmActionCheckResult> {
    const swarm = this.#env.swarm;
    if (!swarm?.checkAction) {
      throw new HubError("companion swarm governance is not available");
    }
    if (who.role !== "companion") {
      throw new HubError("only swarm companions may run swarm_check_action");
    }
    return await swarm.checkAction(who.companionId, input);
  }

  /** `swarm_resource_acquire`: acquire a company-wide finite resource pool semaphore lease. */
  async swarmAcquireResource(
    who: HubIdentity,
    args: { poolId: string; purpose: string },
  ) {
    const swarm = this.#env.swarm;
    if (!swarm?.acquireResource) {
      throw new HubError("companion swarm resource pools are not available");
    }
    if (who.role !== "companion") {
      throw new HubError(
        "only swarm companions may acquire resource pool leases",
      );
    }
    const res = await swarm.acquireResource(
      who.companionId,
      args.poolId,
      args.purpose,
    );
    if (!res.ok) {
      return {
        ok: false,
        error: res.error ?? "resource pool is unavailable",
        ...(res.activeHolders ? { activeHolders: res.activeHolders } : {}),
      };
    }
    return { ok: true, lease: res.lease };
  }

  /** `swarm_resource_release`: release a held resource pool semaphore lease. */
  async swarmReleaseResource(who: HubIdentity, args: { leaseId: string }) {
    const swarm = this.#env.swarm;
    if (!swarm?.releaseResource) {
      throw new HubError("companion swarm resource pools are not available");
    }
    if (who.role !== "companion") {
      throw new HubError(
        "only swarm companions may release resource pool leases",
      );
    }
    const res = await swarm.releaseResource(who.companionId, args.leaseId);
    return {
      ok: res.ok,
      leaseId: args.leaseId,
      ...(res.error ? { error: res.error } : {}),
    };
  }

  /** `swarm_request_service`: send a structured capability-service request to the rightful owner. */
  swarmRequestService(
    who: HubIdentity,
    args: {
      to: string;
      capability: string;
      summary: string;
      details?: string;
    },
  ) {
    const swarm = this.#env.swarm;
    if (!swarm) throw new HubError("companion swarm is not active");
    const capability = args.capability.trim();
    if (!capability) throw new HubError("capability is empty");
    const summary = args.summary.trim();
    if (!summary) throw new HubError("service request summary is empty");
    const details = args.details?.trim();
    const sender = this.#who(who);
    const target = swarm.resolveTarget(args.to);
    if (!target) {
      throw new HubError(
        `no swarm companion matches "${args.to}" (call swarm_list to inspect members)`,
      );
    }
    if (target.peerId === sender.id || target.id === sender.memberId) {
      throw new HubError("a companion cannot request a service from itself");
    }
    const requestId = `svc-${++this.#nextTask}-${Date.now().toString(36)}`;
    const body = [
      `[SERVICE REQUEST id=${requestId} capability=${capability} from ${sender.name} (${sender.roleTitle})]`,
      summary,
      ...(details ? [`Details: ${details}`] : []),
    ].join("\n");
    if (body.length > MAX_TEXT) {
      throw new HubError(
        `a service request has at most ${MAX_TEXT} characters`,
      );
    }
    const msg = this.mailboxes.post({
      from: sender.id,
      fromName: sender.name,
      to: target.peerId,
      text: body,
    });
    this.events.emit({
      type: "message",
      id: msg.id,
      from: msg.from,
      fromName: msg.fromName,
      to: msg.to,
    });
    const feed = swarm.recordMessage?.({
      fromId: sender.memberId ?? sender.id,
      fromName: sender.name,
      fromRole: sender.roleTitle,
      fromEngine: sender.engine,
      toId: target.id,
      toName: target.name,
      kind: "delegate",
      text: details
        ? `[${capability}] ${summary}\nDetails: ${details}`
        : `[${capability}] ${summary}`,
      taskId: requestId,
    });
    return {
      requestId,
      id: msg.id,
      to: target.id,
      toPeerId: target.peerId,
      toName: target.name,
      toRole: target.roleTitle,
      capability,
      ...(feed ? { feedId: feed.id } : {}),
    };
  }

  /** The tile `target` names, unless it is a web tile (no agent reads messages there). */
  #agentTile(target: string): TileInfo {
    const tile = this.tile(target);
    if (tile.kind === "web") {
      throw new HubError(
        `${tile.id} is a web tile: it has no agent to message`,
      );
    }
    return tile;
  }

  // --- Branch-independent Shared Project Docs & Agent-Authored Workflows ---------------------

  #sharedDocsBackend(): SharedDocsBackend {
    if (this.#env.sharedDocs) return this.#env.sharedDocs;
    return (this.#fallbackSharedDocs ??= createDemoSharedDocsBackend());
  }

  /** `shared_doc_list`: list branch-independent shared docs for `projectPath`. */
  async sharedDocList(
    projectPath: string,
    opts?: SharedDocListOptions,
  ): Promise<{ projectKey: string; docs: SharedDocMeta[] }> {
    const trimmed = projectPath.trim();
    if (!trimmed) throw new HubError("project_path is required");
    const projectKey = projectKeyForPath(trimmed);
    const docs = await this.#sharedDocsBackend().list(projectKey, opts);
    return { projectKey, docs };
  }

  /** `shared_doc_read`: read a branch-independent shared doc by `slug`. */
  async sharedDocRead(projectPath: string, slug: string): Promise<SharedDoc> {
    const trimmedPath = projectPath.trim();
    if (!trimmedPath) throw new HubError("project_path is required");
    const trimmedSlug = slug.trim();
    if (!trimmedSlug) throw new HubError("slug is required");
    const projectKey = projectKeyForPath(trimmedPath);
    const doc = await this.#sharedDocsBackend().read(projectKey, trimmedSlug);
    if (!doc) {
      throw new HubError(
        `no shared doc "${trimmedSlug}" in project (${projectKey})`,
      );
    }
    return doc;
  }

  /**
   * `shared_doc_write`: create or update a branch-independent shared doc with optimistic
   * `baseRevision` conflict preservation.
   */
  async sharedDocWrite(
    who: HubIdentity,
    projectPath: string,
    input: Omit<SharedDocSaveInput, "updatedBy"> & { updatedBy?: string },
  ): Promise<
    | { ok: true; projectKey: string; doc: SharedDoc }
    | {
      ok: false;
      conflict: true;
      projectKey: string;
      current: SharedDoc;
      error: string;
    }
  > {
    const trimmedPath = projectPath.trim();
    if (!trimmedPath) throw new HubError("project_path is required");
    const projectKey = projectKeyForPath(trimmedPath);
    let updatedBy = input.updatedBy?.trim();
    if (!updatedBy) {
      if (who.role === "tile") {
        const self = this.registry.get(who.tileId);
        updatedBy = self?.harness || self?.name || who.tileId;
      } else {
        updatedBy = this.#who(who).name;
      }
    }
    const res = await this.#sharedDocsBackend().save(projectKey, {
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      title: input.title,
      content: input.content,
      ...(input.baseRevision !== undefined
        ? { baseRevision: input.baseRevision }
        : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      updatedBy,
    });
    if (!res.ok) {
      if (res.conflict) {
        return {
          ok: false,
          conflict: true,
          projectKey,
          current: res.current,
          error: res.error,
        };
      }
      throw new HubError(res.error);
    }
    return { ok: true, projectKey, doc: res.doc };
  }

  /** `workflow_save_routine`: validate and persist an agent-authored workflow routine. */
  async saveWorkflowRoutine(
    who: HubIdentity,
    spec: AgentWorkflowSpec,
  ): Promise<{ ok: true; workflow: DeclarativeWorkflow }> {
    const cwd = spec.cwd?.trim() ||
      (who.role === "tile" ? this.registry.get(who.tileId)?.cwd : undefined);
    const fullSpec: AgentWorkflowSpec = {
      ...spec,
      ...(cwd ? { cwd } : {}),
    };
    const res = this.#env.saveWorkflowRoutine
      ? await this.#env.saveWorkflowRoutine(fullSpec)
      : (() => {
        const created = createWorkflowFromAgentSpec(
          fullSpec,
          this.#fallbackWorkflows,
        );
        if (created.ok) {
          this.#fallbackWorkflows = [
            ...this.#fallbackWorkflows,
            created.workflow,
          ];
        }
        return created;
      })();
    if (!res.ok) throw new HubError(res.error);
    return { ok: true, workflow: res.workflow };
  }

  /** `read_messages`: the pending messages (marked read), or with `all` the recent history. */
  read(identity: HubIdentity, all = false): HubMessage[] {
    const owner = this.#who(identity).id;
    if (!all) return this.mailboxes.take(owner, "read");
    const history = this.mailboxes.history(owner);
    this.mailboxes.take(owner, "read");
    return history;
  }

  /** `wait_for_message`: block until a message arrives, the timeout passes or the call is cancelled. */
  wait(
    identity: HubIdentity,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<HubMessage[]> {
    return this.mailboxes.waitFor(this.#who(identity).id, timeoutMs, signal);
  }

  /**
   * `ask_user`: show the question on the page. With `wait`, resolve with the button picked
   * (`null`: dismissed, timed out or cancelled); without, return at once and post the answer to
   * the asker's mailbox when it comes.
   */
  ask(
    from: HubIdentity,
    text: string,
    actions: readonly string[],
    opts: { wait: boolean; signal?: AbortSignal; timeoutMs?: number },
  ): { id: string; answer: Promise<string | null> | null } {
    if (text.length === 0) throw new HubError("the question is empty");
    if (text.length > MAX_TEXT) {
      throw new HubError(`a question has at most ${MAX_TEXT} characters`);
    }
    const sender = this.#who(from);
    const request: AskRequest = {
      id: `ask-${++this.#nextAsk}`,
      from: sender.id,
      fromName: sender.name,
      text,
      actions: actions.length > 0 ? [...actions] : ["OK"],
    };
    const open: OpenAsk = { request, replyTo: from };
    // The asking tile waits for the user while its question is open (the badges, the app icon).
    const asker = from.role === "tile"
      ? this.registry.get(from.tileId)
      : undefined;
    if (asker && asker.kind !== "web") {
      this.#env.waitDetail?.(asker.id, { kind: "ask", text });
      open.before = this.#askBefore(asker.id) ?? asker.status;
      this.registry.setStatus(asker.id, "waiting");
    }
    this.#asks.set(request.id, open);
    let answer: Promise<string | null> | null = null;
    if (opts.wait) {
      answer = new Promise((resolve) => {
        const timer = setTimeout(
          () => this.answer(request.id, null),
          opts.timeoutMs ?? ASK_TIMEOUT_MS,
        );
        const onAbort = () => this.answer(request.id, null);
        opts.signal?.addEventListener("abort", onAbort);
        open.resolve = (action) => {
          clearTimeout(timer);
          opts.signal?.removeEventListener("abort", onAbort);
          resolve(action);
        };
      });
    }
    this.#env.ask(request);
    return { id: request.id, answer };
  }

  /** The status an open question of tile `id` found it in (`undefined`: none open). */
  #askBefore(id: string): TileStatus | undefined {
    for (const a of this.#asks.values()) {
      if (a.replyTo.role === "tile" && a.replyTo.tileId === id) return a.before;
    }
    return undefined;
  }

  /**
   * A question closed: once the tile has none open, it gets back the status it had, unless
   * something (a hook) has moved it on since.
   */
  #askDone(open: OpenAsk): void {
    if (open.before === undefined || open.replyTo.role !== "tile") return;
    const id = open.replyTo.tileId;
    if (this.#askBefore(id) !== undefined) return;
    if (this.registry.get(id)?.status === "waiting") {
      this.registry.setStatus(id, open.before);
    }
  }

  /** The questions on screen (a page that reloads shows them again). */
  openAsks(): AskRequest[] {
    return [...this.#asks.values()].map((a) => ({ ...a.request }));
  }

  /** The user answered (or dismissed: `null`) question `id`. Unknown ids are ignored. */
  answer(id: string, action: string | null): boolean {
    const open = this.#asks.get(id);
    if (!open) return false;
    this.#asks.delete(id);
    this.#env.askClosed(id);
    this.#askDone(open);
    if (open.resolve) {
      open.resolve(action);
      return true;
    }
    const owner = this.peerIdOf(open.replyTo);
    if (
      owner === COMPANION || parseSwarmPeerId(owner) !== null ||
      this.registry.get(owner)
    ) {
      this.mailboxes.post({
        from: USER,
        fromName: USER,
        to: owner,
        text: action === null
          ? `The user dismissed your question (${id}).`
          : `The user answered your question (${id}): ${action}`,
        replyTo: id,
      });
    }
    return true;
  }

  // --- the companion's actions ---------------------------------------------------------------

  async writeTile(target: string, text: string): Promise<void> {
    if (text.length > MAX_TEXT) {
      throw new HubError(`at most ${MAX_TEXT} characters at a time`);
    }
    const tile = this.tile(target);
    if (tile.kind === "web") {
      throw new HubError(
        `${tile.id} is a web tile, not a terminal: web_type types into its page`,
      );
    }
    await this.#env.write(tile.id, text);
  }

  /**
   * `deliver`: nudge an agent tile whose agent has no hooks: type a one-line notice of its
   * pending messages into its prompt and press Enter, so the agent takes a turn and reads them.
   * Only an agent tile (one with a harness; a plain shell would run the line) that is not busy (a
   * busy agent with hooks gets them at its next tool call). Returns how many messages wait.
   */
  async deliver(target: string): Promise<number> {
    const tile = this.tile(target);
    const n = this.mailboxes.unread(tile.id);
    if (n === 0) return 0;
    if (!tile.harness) {
      throw new HubError(
        `${tile.name} is not an agent tile; typing a notice would run it as a command`,
      );
    }
    if (tile.status === "busy") {
      throw new HubError(
        `${tile.name} is busy; its hooks hand it the messages at its next step`,
      );
    }
    await this.#env.write(
      tile.id,
      `You have ${n} new Qutty message${
        n === 1 ? "" : "s"
      } — call the qutty read_messages tool.\r`,
    );
    return n;
  }

  /**
   * Carry out a companion command through the page. A `spawn` with a `command` types it into the
   * new tile. Throws a {@linkcode HubError} with the page's reason when it fails.
   */
  async control(command: ControlCommand): Promise<{ tileId?: string }> {
    if (command.kind === "web") throw new HubError("use webControl");
    // A web tile is closed or focused by its page.
    const place = command.kind === "spawn" || command.kind === "coding"
      ? undefined
      : this.webTiles.place(this.tile(command.tileId).id);
    if (command.kind !== "spawn" && command.kind !== "coding" && place) {
      const r = await this.#env.control({
        kind: "web",
        op: { op: command.kind },
        tileId: place.local,
        owner: place.owner,
      });
      if (!r.ok) throw new HubError(r.error);
      return {};
    }
    const result = await this.#env.control(command);
    if (!result.ok) throw new HubError(result.error);
    if (command.kind === "spawn" && command.command && result.tileId) {
      await this.#env.write(result.tileId, `${command.command}\r`);
    }
    return result.tileId ? { tileId: result.tileId } : {};
  }

  // --- hooks -----------------------------------------------------------------------------------

  /**
   * A hook fired in tile `tileId` (forwarded by `qutty-hook <harness>`): update the tile's state
   * and answer with what the harness should do. Unknown events answer `{}`.
   */
  hook(
    tileId: string,
    event: string,
    input: Record<string, unknown>,
    harness?: string,
  ): HookOutput {
    const tile = this.registry.get(tileId);
    if (!tile || !isHookEvent(event)) return {};
    if (harness) this.registry.setHarness(tileId, harness);
    if (typeof input.cwd === "string" && input.cwd.startsWith("/")) {
      this.registry.setMeta(tileId, { cwd: input.cwd });
    }
    // A new session (the harness restarted, `/clear`) replaces the id, or clears one it lacks.
    const session = sessionIdOf(input);
    if (event === "SessionStart" || session) {
      this.registry.setSession(tileId, session);
    }
    const take = () => this.mailboxes.take(tileId, "delivered");
    // Why it is about to wait, ahead of the status change (the system notifications' text).
    const detail = hookWaitDetail(event, input);
    if (detail) this.#env.waitDetail?.(tileId, detail);
    switch (event) {
      case "SessionStart": {
        const self = this.registry.get(tileId)!;
        const pending = take();
        const intro = sessionIntro(self, this.registry.list());
        return contextOutput(
          "SessionStart",
          pending.length > 0 ? `${intro}\n${formatMessages(pending)}` : intro,
        );
      }
      case "UserPromptSubmit":
      case "PostToolUse": {
        this.registry.setStatus(tileId, "busy");
        const pending = take();
        return contextOutput(
          event,
          pending.length > 0 ? formatMessages(pending) : "",
        );
      }
      case "Stop": {
        const pending = take();
        if (pending.length > 0) {
          this.registry.setStatus(tileId, "busy");
          return stopOutput(pending);
        }
        this.registry.setStatus(tileId, "idle");
        return {};
      }
      case "Notification": {
        const status = notificationStatus(input.notification_type);
        if (status) this.registry.setStatus(tileId, status);
        // Idle at its prompt for a while: it waits for the user (the app icon's badge).
        if (input.notification_type === "idle_prompt") {
          this.registry.setAttention(tileId, true);
        }
        return {};
      }
      // Codex: an approval prompt is about to show ({} leaves the decision to the user), or the
      // user interrupted the turn (no Stop follows).
      case "PermissionRequest":
        this.registry.setStatus(tileId, "waiting");
        return {};
      case "Interrupt":
        this.registry.setStatus(tileId, "idle");
        return {};
    }
  }
}
