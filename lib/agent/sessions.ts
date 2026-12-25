/**
 * The agent tiles' sessions, one per tile, between the page and the adapters: each session has an
 * id (`agent-3`, its hub tile id too), an adapter started on its first message, a transcript kept
 * here as well as in the page (a page that comes back attaches to it; `read_screen` reads it), a
 * queue of the messages typed while a turn runs (editable until they go; an interrupt keeps it,
 * paused, for Send now or Clear), and its permission questions (with the question cards' and
 * plan cards' answers: lib/agent/interactive.ts).
 *
 * Everything the page sees is an {@linkcode AgentUpdate}: an event (numbered per session, so a
 * page that attaches mid-stream drops what its snapshot already has) or a whole snapshot (a new
 * session, a rename). A session belongs to the workspace that opened it (`owner`); its tile moving
 * to another window hands it over (`handOver`) without touching anything else, and the page that
 * shows it then attaches the way a reloaded page does. The hub side (`AgentHubSide`) makes each session a hub tile: its socket and
 * name, and its status (busy while a turn runs, waiting on a question or an error, idle after).
 *
 * The desktop app runs it in the hub extension with the Claude Code, Codex, ACP and inference
 * adapters (desktop/hub.ts, desktop/agent-host.ts); the demo backend runs it in the page with the
 * scripted adapters (lib/agent/demo.ts, lib/agent/codex-demo.ts, lib/agent/acp-demo.ts).
 *
 * Pure (no Deno APIs): the adapters and the hub come in through {@linkcode AgentSessionsDeps}.
 *
 * @module
 */

import type { AcpLaunchSpec } from "./acp-registry.ts";
import {
  type AgentAdapter,
  agentDefaultName,
  type AgentEvent,
  type AgentKind,
  type AgentLivePatch,
  type AgentMessage,
  type AgentSessionSpec,
  type AnswerDetail,
  type PermissionAnswer,
  type PermissionDecision,
  type PermissionMode,
  type PermissionRequest,
  sanitizeMessage,
} from "./adapter.ts";
import { isPlanApproval } from "./interactive.ts";
import { editedPaths, shortPath } from "./changes.ts";
import { PermissionBroker } from "./permissions.ts";
import {
  emptyTranscript,
  reduceTranscript,
  type Row,
  type Transcript,
  transcriptText,
  withNotice,
} from "./transcript.ts";
import { type RecheckReason, recheckVerdict } from "./login.ts";
import type { TileStatus } from "../hub/protocol.ts";
import type { WaitDetail } from "../hub/hooks.ts";

/**
 * What `restart` changes: another model, effort (`""`: the default) or mode, the sandbox, or a
 * new session (`fresh`).
 */
export interface AgentRestartPatch {
  model?: string;
  permissionMode?: PermissionMode;
  effort?: string;
  /** An ACP agent's session mode. */
  agentMode?: string;
  sandbox?: boolean;
  fresh?: boolean;
}

/** What the page asks for when it opens (or reopens) an agent tile. */
export interface AgentStartRequest {
  /** The backend (absent: Claude Code). */
  agent?: AgentKind;
  /** Runtime launch details when `agent === "acp"` (a custom ACP provider). */
  acp?: AcpLaunchSpec;
  cwd: string;
  model?: string;
  /** Resume this Claude Code session. */
  resumeId?: string;
  permissionMode?: PermissionMode;
  /** A preset's system prompt, added to the harness's own. */
  systemPrompt?: string;
  /** A preset's tools allowed without asking. */
  allowedTools?: string[];
  /** How hard the model thinks (`--effort`, Codex's `effort`). */
  effort?: string;
  /** The agent's own session mode (an ACP agent's). */
  agentMode?: string;
  /** Run the agent's commands in its own sandbox (Antigravity's `--sandbox`). */
  sandbox?: boolean;
  /** The tile's name (the hub name), when it had one. */
  name?: string;
  /** The session this tile had: attach to it when it still runs. */
  attach?: string;
  /** The tile's saved transcript, shown above a resumed session. */
  rows?: Row[];
  /** Who owns it (the workspace): `stopOwnedBy` ends its sessions. */
  owner?: string;
}

/** A session as the page draws it. */
export interface AgentSnapshot {
  id: string;
  /** The number of the last event in it. */
  seq: number;
  /** Its hub name. */
  name: string;
  /** What it was started with (the model and mode the header shows). */
  spec: AgentSessionSpec;
  transcript: Transcript;
}

/** What goes to the page. */
export type AgentUpdate =
  | { id: string; seq: number; event: AgentEvent }
  | { id: string; seq: number; snapshot: AgentSnapshot }
  /** The session ended for good (its tile closed). */
  | { id: string; seq: number; closed: true };

/**
 * A change to the queue from the page: edit or remove the message at `index` (`text` is what the
 * page saw there: a queue that moved on since is left alone), clear it, or send it now (a turn
 * under way is interrupted and the queue goes on after it; a paused queue goes on).
 */
export type QueueOp =
  | { op: "edit"; index: number; was: string; text: string }
  | { op: "remove"; index: number; was: string }
  | { op: "reorder"; index: number; delta: -1 | 1; was: string }
  | { op: "clear" }
  | { op: "sendNow" };

/** The hub's side of an agent tile. */
export interface AgentHubSide {
  /**
   * Make `id` a hub tile; its environment (the socket) and its name (`name`, else a free one
   * like `agent`'s default name).
   */
  open(id: string, info: { cwd: string; name?: string; agent?: AgentKind }): {
    env: Record<string, string>;
    name: string;
  };
  close(id: string): void;
  setStatus(id: string, status: TileStatus, note?: string): void;
  /** Rename the tile (throws with the reason when the name is unusable); the name. */
  rename(id: string, name: string): string;
  /**
   * Why the tile is about to wait on the user (a permission question, a finished turn's reply),
   * told just before its status changes: the system notifications' text.
   */
  waitDetail?(id: string, detail: WaitDetail): void;
}

export interface AgentSessionsDeps {
  /** A new adapter for a session (its tile id and hub environment). */
  createAdapter(
    spec: AgentSessionSpec,
    tile: { id: string; env: Record<string, string> },
  ): AgentAdapter;
  emit(update: AgentUpdate): void;
  hub?: AgentHubSide;
  now?(): number;
  /**
   * Session ids count up from here (`agent-<idBase + n>`; default 0). The demo's pages, each with
   * sessions of its own, start apart so a Coding tile moved between them keeps a unique id
   * (lib/demo-windows.ts).
   */
  idBase?: number;
  /**
   * Whether a session's backend is logged in, as its CLI says (`claude auth status`, `codex login
   * status`: lib/agent/login.ts `authStatusCommand`); `undefined` when it cannot tell. Absent:
   * never asked.
   */
  authStatus?(spec: AgentSessionSpec): Promise<boolean | undefined>;
}

interface Session {
  id: string;
  name: string;
  owner?: string;
  spec: AgentSessionSpec;
  env: Record<string, string>;
  transcript: Transcript;
  seq: number;
  adapter?: AgentAdapter;
  starting?: Promise<boolean>;
  startingAdapter?: AgentAdapter;
  broker: PermissionBroker;
  queue: AgentMessage[];
  /** The queue waits for the user (an interrupt kept it). */
  queuePaused: boolean;
  /** The last message sent (Retry sends it again). */
  last?: AgentMessage;
  stopped: boolean;
  /**
   * The adapter's first start reports the resumed session's history (a past session picked:
   * the tile has no rows of its own). Once only.
   */
  history: boolean;
  /** When the turn under way (or the last one) started. */
  turnStart: number;
  /** The files this turn edited (absolute), and when. */
  turnEdits: Map<string, number>;
  /** The same-folder warnings this turn gave already (`<other session>:<path>`). */
  warned: Set<string>;
}

/** The longest name a page may give. */
const MAX_NAME = 40;

/** The agent tiles' sessions. */
export class AgentSessions {
  #deps: AgentSessionsDeps;
  #sessions = new Map<string, Session>();
  #listeners = new Set<(id: string) => void>();
  #next = 0;

  constructor(deps: AgentSessionsDeps) {
    this.#deps = deps;
    this.#next = deps.idBase ?? 0;
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  /** Open an agent tile's session, or attach to the one it had. */
  start(req: AgentStartRequest): AgentSnapshot {
    const old = req.attach ? this.#sessions.get(req.attach) : undefined;
    if (old && !old.stopped) return this.#snapshot(old);
    const id = `agent-${++this.#next}`;
    const spec: AgentSessionSpec = {
      ...(req.agent && req.agent !== "claude" ? { agent: req.agent } : {}),
      ...(req.acp ? { acp: req.acp } : {}),
      cwd: req.cwd,
      ...(req.model ? { model: req.model } : {}),
      ...(req.resumeId ? { resumeId: req.resumeId } : {}),
      ...(req.permissionMode ? { permissionMode: req.permissionMode } : {}),
      ...(req.systemPrompt ? { systemPrompt: req.systemPrompt } : {}),
      ...(req.allowedTools?.length ? { allowedTools: req.allowedTools } : {}),
      ...(req.effort ? { effort: req.effort } : {}),
      ...(req.agentMode ? { agentMode: req.agentMode } : {}),
      ...(req.sandbox ? { sandbox: true } : {}),
    };
    const hub = this.#deps.hub?.open(id, {
      cwd: req.cwd,
      ...(req.name ? { name: req.name } : {}),
      ...(spec.agent ? { agent: spec.agent } : {}),
    });
    let transcript = emptyTranscript(req.rows ?? []);
    transcript = {
      ...transcript,
      cwd: req.cwd,
      ...(req.resumeId ? { sessionId: req.resumeId } : {}),
      ...(req.model ? { model: req.model } : {}),
    };
    if (req.resumeId) {
      transcript = withNotice(
        transcript,
        `Resumed session ${req.resumeId.slice(0, 8)}`,
        this.#now(),
      );
    }
    const s: Session = {
      id,
      name: hub?.name ?? req.name ?? agentDefaultName(req.agent, req.acp),
      ...(req.owner ? { owner: req.owner } : {}),
      spec,
      env: hub?.env ?? {},
      transcript,
      seq: 0,
      // Codex keeps "Allow always" itself (`acceptForSession`, for that request); the others
      // remember a scoped rule here (lib/agent/permission-rules.ts).
      broker: new PermissionBroker(id, {
        rememberAlways: req.agent !== "codex",
        cwd: req.cwd,
      }),
      queue: [],
      queuePaused: false,
      stopped: false,
      history: !!req.resumeId && !req.rows?.length,
      turnStart: 0,
      turnEdits: new Map(),
      warned: new Set(),
    };
    this.#sessions.set(id, s);
    return this.#snapshot(s);
  }

  has(id: string): boolean {
    return this.#sessions.has(id);
  }

  /** The workspace session `id` belongs to (`undefined`: none given, or no such session). */
  ownerOf(id: string): string | undefined {
    return this.#sessions.get(id)?.owner;
  }

  /**
   * Session `id`'s tile moved to workspace `owner` (desktop/tile-move.ts): it belongs there from
   * now on, so ending the workspace it left no longer ends it (`stopOwnedBy`). Nothing else
   * changes: the adapter, the turn under way, its open questions, its queue and its transcript go
   * on, and the page that shows the tile now attaches to it. False: no such session (or it ended).
   */
  handOver(id: string, owner: string): boolean {
    const s = this.#sessions.get(id);
    if (!s || s.stopped) return false;
    s.owner = owner;
    return true;
  }

  /** Whether a session still running belongs to workspace `owner`. */
  owns(owner: string): boolean {
    for (const s of this.#sessions.values()) {
      if (s.owner === owner && !s.stopped) return true;
    }
    return false;
  }

  /** Session `id` as the page draws it. */
  snapshot(id: string): AgentSnapshot | undefined {
    const s = this.#sessions.get(id);
    return s ? this.#snapshot(s) : undefined;
  }

  #snapshot(s: Session): AgentSnapshot {
    return {
      id: s.id,
      seq: s.seq,
      name: s.name,
      spec: { ...s.spec },
      transcript: s.transcript,
    };
  }

  /** The transcript as text (the hub's `read_screen`). */
  screen(id: string, lines = 200): string[] | undefined {
    const s = this.#sessions.get(id);
    return s ? transcriptText(s.transcript, lines) : undefined;
  }

  /** A message from the page (queued while a turn runs). False: no such session or no message. */
  send(id: string, raw: unknown): boolean {
    const s = this.#sessions.get(id);
    const message = sanitizeMessage(raw);
    if (!s || s.stopped || !message) return false;
    if (s.transcript.running || s.queue.length > 0) {
      s.queue.push(message);
      this.#queueChanged(s);
      return true;
    }
    void this.#dispatch(s, message);
    return true;
  }

  /** Change the queue (edit, remove, clear, send now); false when nothing changed. */
  queue(id: string, op: QueueOp): boolean {
    const s = this.#sessions.get(id);
    if (!s || s.stopped) return false;
    switch (op.op) {
      case "edit":
      case "remove": {
        const m = s.queue[op.index];
        if (!m || m.text !== op.was) return false;
        if (op.op === "remove") s.queue.splice(op.index, 1);
        else {
          const text = op.text.slice(0, 100_000);
          if (!text.trim() && !m.attachments?.length) {
            s.queue.splice(op.index, 1);
          } else s.queue[op.index] = { ...m, text };
        }
        if (s.queue.length === 0) s.queuePaused = false;
        this.#queueChanged(s);
        return true;
      }
      case "reorder": {
        const m = s.queue[op.index];
        const nextIdx = op.index + op.delta;
        if (!m || m.text !== op.was) return false;
        if (nextIdx < 0 || nextIdx >= s.queue.length) return false;
        const swap = s.queue[nextIdx]!;
        s.queue[nextIdx] = m;
        s.queue[op.index] = swap;
        this.#queueChanged(s);
        return true;
      }
      case "clear":
        if (s.queue.length === 0) return false;
        s.queue = [];
        s.queuePaused = false;
        this.#queueChanged(s);
        return true;
      case "sendNow": {
        if (s.queue.length === 0) return false;
        s.queuePaused = false;
        if (s.transcript.running && s.adapter) {
          // The turn under way stops; its end sends the queue on.
          this.#queueChanged(s);
          void this.#interruptTurn(s);
          return true;
        }
        if (s.transcript.running) return false;
        const next = s.queue.shift()!;
        this.#queueChanged(s);
        void this.#dispatch(s, next);
        return true;
      }
    }
  }

  /**
   * Text typed into the tile from outside (the companion's `write_tile`): a prompt once it ends
   * with Enter. Throws when it does not.
   */
  typed(id: string, text: string): void {
    const m = /^([\s\S]*?)\r\n?$|^([\s\S]*?)\n$/.exec(text);
    const prompt = m ? (m[1] ?? m[2] ?? "").trim() : "";
    if (!m) {
      throw new Error(
        "an agent tile takes whole prompts: write the text with enter: true",
      );
    }
    if (!prompt) return;
    this.send(id, { text: prompt });
  }

  #queueChanged(s: Session): void {
    if (s.queue.length === 0) s.queuePaused = false;
    this.#emit(s, {
      kind: "queue",
      items: s.queue.map((m) => m.text),
      ...(s.queuePaused ? { paused: true } : {}),
      at: this.#now(),
    });
  }

  /**
   * Send the last message again (the login card's Retry, once the user logged in): the agent
   * starts over (resumed), so it reads the new login. False when there is nothing to retry or a
   * turn runs.
   */
  retry(id: string): boolean {
    const s = this.#sessions.get(id);
    if (!s || s.stopped || !s.last || s.transcript.running) return false;
    this.#stopAdapter(s);
    void this.#dispatch(s, s.last);
    return true;
  }

  /**
   * Ask the backend's CLI again whether it is logged in, while the login card shows (its login
   * tile exited, `reason: "login"`; the tile or the app came back into focus, `"focus"`): logged
   * in clears the card and lets the agent go, so the next message starts it on the new login;
   * still logged out keeps it (lib/agent/login.ts `recheckVerdict`). True when the card is gone.
   */
  async recheckAuth(
    id: string,
    reason: RecheckReason,
    loginOk = false,
  ): Promise<boolean> {
    const s = this.#sessions.get(id);
    if (!s || s.stopped) return false;
    if (!s.transcript.auth) return true;
    const status = await this.#deps.authStatus?.(s.spec).catch(() => undefined);
    if (s.stopped || !s.transcript.auth) return !s.stopped;
    if (recheckVerdict(status, reason, loginOk) === "keep") return false;
    if (!s.transcript.running) this.#stopAdapter(s);
    this.#emit(s, { kind: "auth", ok: true, at: this.#now() });
    return true;
  }

  async #dispatch(s: Session, message: AgentMessage): Promise<void> {
    s.last = message;
    s.turnStart = this.#now();
    s.turnEdits = new Map();
    s.warned = new Set();
    this.#emit(s, {
      kind: "user",
      text: message.text,
      ...(message.attachments?.length
        ? {
          attachments: message.attachments.map((a) => ({
            name: a.name,
            kind: a.kind,
          })),
        }
        : {}),
      at: this.#now(),
    });
    this.#deps.hub?.setStatus(s.id, "busy");
    if (!await this.#ensure(s)) return;
    if (s.stopped || !s.adapter) return;
    const adapter = s.adapter;
    try {
      await adapter.send(message);
    } catch (e) {
      this.#fail(s, e);
    }
  }

  /** Start the adapter if it is not running; false when it could not start. */
  #ensure(s: Session): Promise<boolean> {
    if (s.stopped) return Promise.resolve(false);
    if (s.starting) return s.starting;
    if (s.adapter) return Promise.resolve(true);
    const spec: AgentSessionSpec = {
      ...s.spec,
      // A session that ran before (this process crashed, the model changed) goes on from there.
      ...(s.transcript.sessionId ? { resumeId: s.transcript.sessionId } : {}),
      ...(s.history ? { history: true } : {}),
    };
    s.history = false;
    const adapter = this.#deps.createAdapter(spec, { id: s.id, env: s.env });
    s.startingAdapter = adapter;
    const startPromise = adapter.start(spec, {
      event: (e) => {
        if (
          (s.adapter === adapter || s.startingAdapter === adapter) &&
          !s.stopped
        ) {
          this.#adapterEvent(s, e);
        }
      },
    }, {
      approve: (req) => this.#ask(s, req).then((a) => a.decision),
      ask: (req) => this.#ask(s, req),
    }).then(
      () => {
        if (s.stopped || s.startingAdapter !== adapter) {
          adapter.stop();
          return false;
        }
        s.startingAdapter = undefined;
        s.adapter = adapter;
        return true;
      },
      (e) => {
        if (s.startingAdapter === adapter) s.startingAdapter = undefined;
        if (s.adapter === adapter) s.adapter = undefined;
        this.#fail(s, e);
        return false;
      },
    ).finally(() => {
      if (s.starting === startPromise) s.starting = undefined;
    });
    s.starting = startPromise;
    return startPromise;
  }

  #fail(s: Session, e: unknown): void {
    if (s.stopped) return;
    const message = e instanceof Error ? e.message : String(e);
    this.#emit(s, { kind: "error", message, at: this.#now() });
    this.#deps.hub?.setStatus(s.id, "waiting", "error");
    // A message that could not go out takes the queue with it.
    if (s.queue.length > 0) {
      s.queue = [];
      this.#queueChanged(s);
    }
  }

  #adapterEvent(s: Session, e: AgentEvent): void {
    this.#emit(s, e);
    switch (e.kind) {
      case "toolResult":
        if (!e.isError) this.#edited(s, e.id);
        return;
      case "turnEnd": {
        // A question left open by the turn can no longer be answered.
        s.broker.withdrawAll();
        const last = s.transcript.rows.at(-1);
        const failed = last?.type === "footer" && last.outcome === "failed";
        if (!failed) {
          const reply = lastReply(s.transcript.rows);
          this.#deps.hub?.waitDetail?.(s.id, {
            kind: "finished",
            ...(reply ? { reply } : {}),
          });
        }
        this.#deps.hub?.setStatus(
          s.id,
          failed ? "waiting" : "idle",
          failed ? "error" : undefined,
        );
        // A paused queue (an interrupt kept it) waits for Send now.
        const next = s.queuePaused ? undefined : s.queue.shift();
        if (next) {
          this.#queueChanged(s);
          void this.#dispatch(s, next);
        }
        return;
      }
      case "permissionMode":
        // The mode the agent went on in (a plan approved): a restart goes on in it.
        if (e.mode !== s.spec.permissionMode) {
          s.spec = { ...s.spec, permissionMode: e.mode };
        }
        return;
      case "modes":
        // The agent's mode is the session's: a restart, or the tile reopened, goes on in it.
        if (e.current && e.current !== s.spec.agentMode) {
          s.spec = { ...s.spec, agentMode: e.current };
        }
        return;
      case "exit":
        s.adapter = undefined;
        s.broker.withdrawAll();
        if (s.queue.length > 0) {
          s.queue = [];
          this.#queueChanged(s);
        }
        this.#deps.hub?.setStatus(s.id, "idle", "exited");
        return;
    }
  }

  /**
   * A permission question from the agent (the hub's `approve_tool`, or an adapter): the whole
   * answer (a question card's answers, the mode a plan was approved into).
   */
  approve(id: string, req: PermissionRequest): Promise<PermissionAnswer> {
    const s = this.#sessions.get(id);
    if (!s || s.stopped) return Promise.resolve({ decision: "deny" });
    return this.#ask(s, req);
  }

  async #ask(s: Session, req: PermissionRequest): Promise<PermissionAnswer> {
    const { requestId, reply } = s.broker.ask(req);
    if (!requestId) return reply;
    this.#emit(s, {
      kind: "permission",
      requestId,
      toolName: req.toolName,
      input: req.input,
      ...(req.toolUseId ? { toolUseId: req.toolUseId } : {}),
      at: this.#now(),
    });
    this.#deps.hub?.waitDetail?.(s.id, {
      kind: "permission",
      tool: req.toolName,
      input: req.input,
    });
    this.#deps.hub?.setStatus(s.id, "waiting", "permission");
    const answer = await reply;
    if (!s.stopped) {
      this.#emit(s, {
        kind: "permissionDone",
        requestId,
        decision: answer.decision,
        ...(answer.answers ? { answers: answer.answers } : {}),
        ...(answer.mode ? { mode: answer.mode } : {}),
        at: this.#now(),
      });
      // A plan approved: Claude Code leaves plan mode, into the mode picked (else the default;
      // its next `system/init` says which it is in, and the header follows).
      if (
        isPlanApproval(req.toolName) && answer.decision !== "deny" &&
        (s.spec.agent ?? "claude") === "claude"
      ) {
        this.#adapterEvent(s, {
          kind: "permissionMode",
          mode: answer.mode ?? "default",
          at: this.#now(),
        });
      }
      if (s.transcript.running && s.transcript.asking.length === 0) {
        this.#deps.hub?.setStatus(s.id, "busy");
      }
    }
    return answer;
  }

  /**
   * The user answered question `requestId` (with a question card's answers, the mode a plan was
   * approved into, a note with a refusal).
   */
  answer(
    id: string,
    requestId: string,
    decision: PermissionDecision,
    detail?: AnswerDetail,
  ): boolean {
    return this.#sessions.get(id)?.broker.answer(requestId, decision, detail) ??
      false;
  }

  /**
   * Stop the turn under way (Escape, Stop): its questions are denied; the queue stays, paused
   * (Send now sends it, Clear drops it).
   */
  async interrupt(id: string): Promise<boolean> {
    const s = this.#sessions.get(id);
    if (!s || s.stopped) return false;
    if (s.queue.length > 0 && !s.queuePaused) {
      s.queuePaused = true;
      this.#queueChanged(s);
    }
    return await this.#interruptTurn(s);
  }

  /** Interrupt the turn under way (its questions denied); false when none runs. */
  async #interruptTurn(s: Session): Promise<boolean> {
    s.broker.withdrawAll();
    if (!s.transcript.running || !s.adapter) return false;
    this.#emit(s, { kind: "interrupted", at: this.#now() });
    try {
      await s.adapter.interrupt();
    } catch (e) {
      this.#fail(s, e);
    }
    return true;
  }

  /**
   * Start over with another model or mode (the session goes on, resumed), or as a new session
   * (`fresh`: an empty transcript). An adapter that can change the model, effort or its own mode
   * while it runs (`configure`: an ACP agent) is not started over for those: the turn under way
   * and the queue go on.
   */
  restart(id: string, patch: AgentRestartPatch): AgentSnapshot | undefined {
    const s = this.#sessions.get(id);
    if (!s || s.stopped) return undefined;
    const adapter = s.adapter;
    const live: AgentLivePatch | undefined =
      !patch.fresh && !s.starting && adapter?.configure &&
        patch.permissionMode === undefined && patch.sandbox === undefined &&
        (patch.model !== undefined || patch.effort !== undefined ||
          patch.agentMode !== undefined)
        ? {
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
          ...(patch.agentMode !== undefined
            ? { agentMode: patch.agentMode }
            : {}),
        }
        : undefined;
    if (!live) {
      this.#stopAdapter(s);
      s.queue = [];
      s.queuePaused = false;
    }
    const spec = { ...s.spec };
    if (patch.fresh) delete spec.resumeId;
    if (patch.model !== undefined) {
      if (patch.model) spec.model = patch.model;
      else delete spec.model;
    }
    if (patch.permissionMode) spec.permissionMode = patch.permissionMode;
    if (patch.effort !== undefined) {
      if (patch.effort) spec.effort = patch.effort;
      else delete spec.effort;
    }
    if (patch.agentMode !== undefined) {
      if (patch.agentMode) spec.agentMode = patch.agentMode;
      else delete spec.agentMode;
    }
    if (patch.sandbox !== undefined) {
      if (patch.sandbox) spec.sandbox = true;
      else delete spec.sandbox;
    }
    s.spec = spec;
    const now = this.#now();
    if (patch.fresh) {
      s.transcript = withNotice(
        { ...emptyTranscript(), cwd: s.spec.cwd },
        "New session",
        now,
      );
    } else {
      s.transcript = withNotice(
        {
          ...(live ? s.transcript : halted(s.transcript)),
          ...(s.spec.model ? { model: s.spec.model } : {}),
          // The mode the header shows at once (the agent confirms it).
          ...(patch.agentMode ? { mode: patch.agentMode } : {}),
        },
        patch.model !== undefined
          ? `Model: ${patch.model || "default"}`
          : patch.effort !== undefined
          ? `Effort: ${patch.effort || "default"}`
          : patch.agentMode !== undefined
          ? `Mode: ${patch.agentMode || "default"}`
          : patch.sandbox !== undefined
          ? `Sandbox: ${patch.sandbox ? "on" : "off"}`
          : `Mode: ${s.spec.permissionMode ?? "default"}`,
        now,
      );
    }
    if (!live) this.#deps.hub?.setStatus(s.id, "idle");
    this.#emitSnapshot(s);
    if (live && adapter?.configure) {
      // It could not (the agent does not offer the value, or refused): start over, resumed, as
      // any other backend does.
      const startOver = () => {
        if (s.stopped || s.adapter !== adapter) return;
        this.#stopAdapter(s);
        s.queue = [];
        s.queuePaused = false;
        s.transcript = halted(s.transcript);
        this.#deps.hub?.setStatus(s.id, "idle");
        this.#emitSnapshot(s);
      };
      adapter.configure(live).then((ok) => {
        if (!ok) startOver();
      }, startOver);
    }
    return this.#snapshot(s);
  }

  /**
   * Tool call `rowId` finished: when it edited files, and another session in the same folder
   * edited one of them during this turn (or is in a turn that did), both are told.
   */
  #edited(s: Session, rowId: string): void {
    const row = s.transcript.rows.findLast((r) =>
      r.type === "tool" && r.id === rowId
    );
    if (!row) return;
    const paths = editedPaths(row, s.spec.cwd);
    if (paths.length === 0) return;
    const at = this.#now();
    for (const p of paths) s.turnEdits.set(p, at);
    for (const o of this.#sessions.values()) {
      if (o === s || o.stopped || o.spec.cwd !== s.spec.cwd) continue;
      for (const p of paths) {
        const when = o.turnEdits.get(p);
        if (when === undefined) continue;
        if (when < s.turnStart && !o.transcript.running) continue;
        const key = `${o.id}:${p}`;
        if (s.warned.has(key)) continue;
        s.warned.add(key);
        o.warned.add(`${s.id}:${p}`);
        const file = shortPath(p, s.spec.cwd);
        this.#emit(s, {
          kind: "notice",
          text: `${o.name} also edited ${file} in this folder during this turn`,
          topic: "warning",
          tone: "warning",
          at,
        });
        this.#emit(o, {
          kind: "notice",
          text: `${s.name} also edited ${file} in this folder during this turn`,
          topic: "warning",
          tone: "warning",
          at,
        });
      }
    }
  }

  /** A line of the session layer's own in the transcript ("Reverted notes.md"). */
  notice(id: string, text: string): boolean {
    const s = this.#sessions.get(id);
    if (!s || s.stopped) return false;
    s.transcript = withNotice(s.transcript, text, this.#now());
    this.#emitSnapshot(s);
    return true;
  }

  /** Rename the session's tile (its hub name); the name it got. Throws with the reason. */
  rename(id: string, name: string): string {
    const s = this.#sessions.get(id);
    if (!s) throw new Error(`no such agent: ${id}`);
    const clean = name.trim().slice(0, MAX_NAME);
    s.name = this.#deps.hub ? this.#deps.hub.rename(id, clean) : clean;
    this.#emitSnapshot(s);
    return s.name;
  }

  /** End session `id` (its tile closed). */
  stop(id: string): void {
    const s = this.#sessions.get(id);
    if (!s) return;
    s.stopped = true;
    this.#stopAdapter(s);
    this.#sessions.delete(id);
    this.#deps.hub?.close(id);
    this.#deps.emit({ id, seq: s.seq + 1, closed: true });
  }

  /** End the sessions `owner` opened (its workspace ended). */
  stopOwnedBy(owner: string): void {
    for (const s of [...this.#sessions.values()]) {
      if (s.owner === owner) this.stop(s.id);
    }
  }

  stopAll(): void {
    for (const id of [...this.#sessions.keys()]) this.stop(id);
  }

  /** The ids of the sessions running now. */
  ids(): string[] {
    return [...this.#sessions.keys()];
  }

  #stopAdapter(s: Session): void {
    s.broker.withdrawAll();
    const adapter = s.adapter;
    const startingAdapter = s.startingAdapter;
    s.adapter = undefined;
    s.startingAdapter = undefined;
    s.starting = undefined;
    adapter?.stop();
    if (startingAdapter && startingAdapter !== adapter) {
      startingAdapter.stop();
    }
  }

  /** Subscribe to session transcript updates (returns an unsubscribe callback). */
  onUpdate(fn: (id: string) => void): () => void {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  }

  #notifyListeners(id: string): void {
    for (const fn of [...this.#listeners]) {
      try {
        fn(id);
      } catch { /* never break session event handling */ }
    }
  }

  #emit(s: Session, event: AgentEvent): void {
    s.transcript = reduceTranscript(s.transcript, event);
    s.seq++;
    if (event.kind === "log") return;
    this.#deps.emit({ id: s.id, seq: s.seq, event });
    this.#notifyListeners(s.id);
  }

  #emitSnapshot(s: Session): void {
    s.seq++;
    this.#deps.emit({ id: s.id, seq: s.seq, snapshot: this.#snapshot(s) });
    this.#notifyListeners(s.id);
  }
}

/** `t` with no turn under way: its agent was stopped (its questions and queue went with it). */
function halted(t: Transcript): Transcript {
  const { queuePaused: _p, ...rest } = t;
  return { ...rest, running: false, asking: [], queue: [] };
}

/** The assistant's last text in the turn that just ended (`undefined`: it said nothing). */
function lastReply(rows: readonly Row[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.type === "user") return undefined;
    if (row.type === "text" && row.text.trim() !== "") return row.text;
  }
  return undefined;
}
