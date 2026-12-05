// The in-browser stand-in for moving tiles between windows (desktop/tile-move.ts): pages of the
// demo opened with `?peers=<name>` find each other over a BroadcastChannel and are each other's
// "windows" (`Workspace <name>`). The e2e suite opens two of them to drive the header menu's
// "Move to Window". A demo terminal lives in its page's JavaScript, so moving one takes its state
// and replay record to the other page, which starts it again under an id of its own (the desktop
// app's PTY keeps its id: only its owner changes). The demo cannot open windows, so there is no
// tear-off and no cross-window drag here.
//
// A Coding tile's session (lib/agent/sessions.ts) lives in the page that opened it, as the
// desktop app's lives in the hub: it keeps running there when its tile moves. The page the tile
// moved to reaches it over the channel (`DemoAgentRelay`): its calls (send, answer, interrupt,
// the queue, …) run in that page, and that page posts the session's updates for it. Each page's
// session ids start apart (`demoAgentIdBase`), so a moved one keeps its id everywhere.
//
// Client-safe.

import type { DemoTileMoves } from "./session-client.ts";
import type { MovedTile } from "./workspace/session.ts";
import type {
  DragHover,
  MoveResult,
  MoveTarget,
  TileArrival,
} from "../desktop/session.ts";
import type { JoinedPty } from "./workspace/session.ts";
import type { AgentUpdate } from "./agent/sessions.ts";

/** A demo terminal on its way to another page: whatever its page needs to start it again. */
export interface DemoPtyState {
  shell: unknown;
  record: unknown;
}

/** What the demo backend does for a Coding tile's session (lib/pty-client.ts). */
export interface DemoAgentHooks {
  /** Whether session `id` runs in this page (it may lend it to another). */
  local(id: string): boolean;
  /** Run another page's call (`method`, `args`) on this page's session; its result. */
  serve(method: string, args: unknown[]): Promise<unknown>;
  /** An update of a session another page runs for a tile shown here. */
  update(update: AgentUpdate): void;
}

/** What the demo backend does for a move (lib/pty-client.ts). */
export interface DemoMoveHooks {
  /** Take terminal `id` out of this page (no exit is reported), or `undefined` when unknown. */
  exportPty(id: string): DemoPtyState | undefined;
  /** Start a terminal from another page's state here: its new id and replay. */
  importPty(state: DemoPtyState): JoinedPty;
  /** The Coding tiles' sessions (absent: a Coding tile moves without one). */
  agents?: DemoAgentHooks;
}

/** A Coding tile's session reached through the page that runs it. */
export interface DemoAgentRelay {
  /** The page running session `id` when it is another page (its tile moved here). */
  originOf(id: string): string | undefined;
  /** Call `method` on session `id` in the page running it; rejects when that page is gone. */
  call(id: string, method: string, args: unknown[]): Promise<unknown>;
  /** This page's session changed: the page showing its tile hears it. */
  published(update: AgentUpdate): void;
  /** Stop reaching session `id` through another page (it ended there, or could not attach). */
  release(id: string): void;
}

/** A session's id base in page `name`'s demo (`agent-<base + n>`): apart for each name. */
export function demoAgentIdBase(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 997;
  return (h + 1) * 1000;
}

const CHANNEL = "qutty-demo-windows";
/** How long a call waits for the page running the session. */
const CALL_TIMEOUT_MS = 10_000;

type Message =
  | { type: "hello"; self: MoveTarget; reply?: boolean }
  | { type: "bye"; window: string }
  | {
    type: "move";
    to: string;
    move: string;
    tile: MovedTile;
    pty?: DemoPtyState;
    /** A Coding tile's session and the page that runs it. */
    agent?: { id: string; origin: string };
  }
  | {
    type: "agentCall";
    to: string;
    from: string;
    call: number;
    method: string;
    args: unknown[];
  }
  | {
    type: "agentReply";
    to: string;
    call: number;
    ok: boolean;
    value?: unknown;
    error?: string;
  }
  | { type: "agentUpdate"; from: string; update: AgentUpdate };

/** A small fan-out of callbacks. */
function listeners<T>() {
  const set = new Set<(v: T) => void>();
  return {
    on(cb: (v: T) => void) {
      set.add(cb);
      return () => void set.delete(cb);
    },
    emit(v: T) {
      for (const cb of [...set]) cb(v);
    },
  };
}

/** The demo's moves for a page named `name` (`?peers=<name>`). */
export function createDemoMoves(
  name: string,
  hooks: DemoMoveHooks,
): DemoTileMoves & { agents: DemoAgentRelay } {
  const self: MoveTarget = {
    window: `demo-${name}`,
    workspace: `demo-${name}`,
    name: `Workspace ${name}`,
  };
  const peers = new Map<string, MoveTarget>();
  const pending: TileArrival[] = [];
  const arrived = listeners<void>();
  const left = listeners<{ tile: string; move: string }>();
  /** Sessions run by another page for tiles shown here: their page. */
  const remote = new Map<string, string>();
  /** This page's sessions whose tile another page shows. */
  const lent = new Set<string>();
  const calls = new Map<
    number,
    { resolve(v: unknown): void; reject(e: Error): void; timer: number }
  >();
  let n = 0;
  let nextCall = 0;
  const ch = typeof BroadcastChannel === "function"
    ? new BroadcastChannel(CHANNEL)
    : null;
  const post = (m: Message) => ch?.postMessage(m);
  /** A session another page ran for a tile here ended (its page went away). */
  const lost = (id: string) => {
    remote.delete(id);
    hooks.agents?.update({ id, seq: Number.MAX_SAFE_INTEGER, closed: true });
  };
  ch?.addEventListener("message", (e) => {
    const m = (e as MessageEvent<Message>).data;
    if (m.type === "hello") {
      peers.set(m.self.window, m.self);
      if (!m.reply) post({ type: "hello", self, reply: true });
    } else if (m.type === "bye") {
      peers.delete(m.window);
      for (const [id, origin] of [...remote]) {
        if (origin === m.window) lost(id);
      }
    } else if (m.type === "move" && m.to === self.window) {
      const pty = m.pty ? hooks.importPty(m.pty) : undefined;
      const tile: MovedTile = pty && "ptyId" in m.tile.tile
        ? { ...m.tile, tile: { ...m.tile.tile, ptyId: pty.id } }
        : m.tile;
      // Its session: this page's again (it came back), or reached through the page running it.
      if (m.agent) {
        if (m.agent.origin === self.window) lent.delete(m.agent.id);
        else remote.set(m.agent.id, m.agent.origin);
      }
      pending.push({ move: m.move, tile, ...(pty ? { pty } : {}) });
      arrived.emit();
    } else if (m.type === "agentCall" && m.to === self.window) {
      const serve = hooks.agents?.serve(m.method, m.args) ??
        Promise.reject(new Error("no agents here"));
      serve.then(
        (value) =>
          post({
            type: "agentReply",
            to: m.from,
            call: m.call,
            ok: true,
            value,
          }),
        (err) =>
          post({
            type: "agentReply",
            to: m.from,
            call: m.call,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
      );
    } else if (m.type === "agentReply" && m.to === self.window) {
      const c = calls.get(m.call);
      if (!c) return;
      calls.delete(m.call);
      clearTimeout(c.timer);
      if (m.ok) c.resolve(m.value);
      else c.reject(new Error(m.error ?? "failed"));
    } else if (m.type === "agentUpdate") {
      if (remote.get(m.update.id) !== m.from) return;
      if ("closed" in m.update) remote.delete(m.update.id);
      hooks.agents?.update(m.update);
    }
  });
  post({ type: "hello", self });
  globalThis.addEventListener?.("pagehide", () => {
    post({ type: "bye", window: self.window });
  });

  const agents: DemoAgentRelay = {
    originOf: (id) => remote.get(id),
    call(id, method, args) {
      const origin = remote.get(id);
      if (!origin) return Promise.reject(new Error(`no such agent: ${id}`));
      const call = ++nextCall;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          calls.delete(call);
          reject(new Error("the window running this agent did not answer"));
        }, CALL_TIMEOUT_MS) as unknown as number;
        calls.set(call, { resolve, reject, timer });
        post({
          type: "agentCall",
          to: origin,
          from: self.window,
          call,
          method,
          args,
        });
      });
    },
    published(update) {
      if (!lent.has(update.id)) return;
      if ("closed" in update) lent.delete(update.id);
      post({ type: "agentUpdate", from: self.window, update });
    },
    release: (id) => void remote.delete(id),
  };

  return {
    workspace: { id: self.workspace, name: self.name },
    newWindow: false,
    drag: false,
    agents,
    targets: () => Promise.resolve([...peers.values()]),
    move(request): Promise<MoveResult> {
      const to = "window" in request.to ? peers.get(request.to.window) : null;
      if (!to) return Promise.resolve({ moved: false, reason: "no-window" });
      const tile = request.tile as MovedTile;
      const ptyId = "ptyId" in tile.tile ? tile.tile.ptyId : null;
      const pty = ptyId !== null ? hooks.exportPty(ptyId) : undefined;
      if (ptyId !== null && !pty) {
        return Promise.resolve({ moved: false, reason: "not-owner" });
      }
      // A Coding tile: its session stays where it runs; the other page reaches it there.
      const agentId = "chat" in tile.tile ? tile.tile.chat.agentId : undefined;
      let agent: { id: string; origin: string } | undefined;
      if (agentId !== undefined) {
        const origin = remote.get(agentId);
        if (origin !== undefined) {
          remote.delete(agentId);
          agent = { id: agentId, origin };
        } else if (hooks.agents?.local(agentId)) {
          lent.add(agentId);
          agent = { id: agentId, origin: self.window };
        }
      }
      const move = `demo-mv-${name}-${++n}`;
      post({
        type: "move",
        to: to.window,
        move,
        tile,
        ...(pty ? { pty } : {}),
        ...(agent ? { agent } : {}),
      });
      left.emit({ tile: request.tileId, move });
      return Promise.resolve({
        moved: true,
        move,
        window: to.window,
        created: false,
      });
    },
    arrivals: () => Promise.resolve([...pending]),
    ack(moves) {
      for (let i = pending.length - 1; i >= 0; i--) {
        if (moves.includes(pending[i].move)) pending.splice(i, 1);
      }
    },
    dragOver: () => Promise.resolve({ target: null }),
    dragEnd: () => Promise.resolve(),
    onArrived: (cb) => arrived.on(cb),
    onLeft: (cb) => left.on(cb),
    onHover: (_cb: (e: DragHover) => void) => () => {},
    onRequest: () => () => {},
  };
}
