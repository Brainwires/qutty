/**
 * Local per-user Tile API IPC server & live workspace tile registry (#222).
 *
 * Workspace windows publish their live `LiveTileSnapshot[]` whenever tiles change. External CLI
 * callers (`qutty tile list / inspect / call`) connect over a per-user Unix domain socket
 * (`/tmp/qutty-<uid>/api-1.sock` on macOS/Linux, or `QUTTY_API_SOCK`), or loopback TCP with a
 * `0o600` endpoint file on Windows.
 *
 * @module
 */

import {
  inspectTileSchema,
  type LiveTileSnapshot,
  TILE_API_SCHEMAS,
  type TileApiCallRequest,
  type TileApiCallResult,
  type TileApiIpcRequest,
  type TileApiIpcResponse,
  type TileApiKind,
  validateTileCall,
} from "../lib/workspace/tile-api.ts";
import { privateUserDir } from "./hub-socket.ts";

const CALL_TIMEOUT_MS = 5_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

export interface TileApiDispatchHook {
  (req: TileApiCallRequest): void;
}

/** Singleton in-process registry + local IPC server for Qutty's introspectable Tile API. */
export class TileApiServer {
  readonly #tilesByWindow = new Map<string, readonly LiveTileSnapshot[]>();
  readonly #pendingCalls = new Map<
    string,
    {
      resolve: (res: TileApiCallResult) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  readonly #listeners = new Set<TileApiDispatchHook>();
  #listener: Deno.Listener | null = null;
  #socketPath: string | null = null;
  #callSeq = 0;

  /** Register a listener (typically the `agentTools` extension emitter) for incoming `tile.call`s. */
  onCall(hook: TileApiDispatchHook): () => void {
    this.#listeners.add(hook);
    return () => this.#listeners.delete(hook);
  }

  /** Update the live tile list published by a workspace window. */
  publishTiles(windowId: string, tiles: readonly LiveTileSnapshot[]): void {
    this.#tilesByWindow.set(windowId || "main", tiles);
  }

  /** Return all live tiles across open windows. */
  listTiles(): LiveTileSnapshot[] {
    const out: LiveTileSnapshot[] = [];
    for (const list of this.#tilesByWindow.values()) {
      for (const t of list) out.push(t);
    }
    return out;
  }

  /** Resolve a pending `tile.call` sent from the workspace page back to the CLI caller. */
  resolveCall(result: TileApiCallResult): void {
    const pending = this.#pendingCalls.get(result.callId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pendingCalls.delete(result.callId);
    pending.resolve(result);
  }

  /** Execute one structured Tile API request (used by both IPC transport and unit tests). */
  async handleRequest(req: TileApiIpcRequest): Promise<TileApiIpcResponse> {
    switch (req.op) {
      case "tile.list":
        return { id: req.id, ok: true, data: this.listTiles() };

      case "schema.list":
        return {
          id: req.id,
          ok: true,
          data: Object.values(TILE_API_SCHEMAS).map((s) => ({
            kind: s.kind,
            label: s.label,
            description: s.description,
            methods: s.methods.map((m) => m.name),
            events: s.events.map((e) => e.name),
          })),
        };

      case "schema.get": {
        const schema = TILE_API_SCHEMAS[req.kind as TileApiKind];
        if (!schema) {
          return {
            id: req.id,
            ok: false,
            error: `Unknown tile kind "${req.kind}"`,
          };
        }
        return { id: req.id, ok: true, data: schema };
      }

      case "tile.inspect": {
        const tile = this.listTiles().find((t) => t.id === req.tileId);
        if (!tile) {
          // If the caller passed a tile kind (e.g. `qutty tile inspect terminal`), return schema.
          const schema = TILE_API_SCHEMAS[req.tileId as TileApiKind];
          if (schema) {
            return { id: req.id, ok: true, data: { schema } };
          }
          return {
            id: req.id,
            ok: false,
            error: `Tile "${req.tileId}" not found`,
          };
        }
        return { id: req.id, ok: true, data: inspectTileSchema(tile) };
      }

      case "tile.call": {
        const tile = this.listTiles().find((t) => t.id === req.tileId);
        if (!tile) {
          return {
            id: req.id,
            ok: false,
            error: `Tile "${req.tileId}" not found`,
          };
        }
        const check = validateTileCall(tile, req.method, req.params);
        if (!check.ok) {
          return { id: req.id, ok: false, error: check.error };
        }
        if (req.method === "snapshot") {
          return { id: req.id, ok: true, data: tile };
        }
        if (req.method === "process" && tile.kind === "terminal") {
          return {
            id: req.id,
            ok: true,
            data: {
              id: tile.id,
              title: tile.title,
              cwd: tile.cwd ?? null,
              process: tile.process ?? null,
              remoteHost: tile.remoteHost ?? null,
            },
          };
        }
        if (req.method === "url" && tile.kind === "web") {
          return { id: req.id, ok: true, data: { url: tile.url ?? null } };
        }
        if (req.method === "status" && tile.kind === "agent") {
          return {
            id: req.id,
            ok: true,
            data: {
              agent: tile.agent ?? null,
              status: tile.agentStatus ?? "idle",
              cwd: tile.cwd ?? null,
            },
          };
        }
        if (this.#listeners.size === 0) {
          return {
            id: req.id,
            ok: false,
            error:
              "No active Qutty workspace window is attached to handle calls.",
          };
        }
        const callId = `call_${++this.#callSeq}_${Date.now()}`;
        const result = await new Promise<TileApiCallResult>((resolve) => {
          const timer = setTimeout(() => {
            this.#pendingCalls.delete(callId);
            resolve({
              callId,
              ok: false,
              error: `Timed out waiting for workspace to handle ${req.method}`,
            });
          }, CALL_TIMEOUT_MS);
          this.#pendingCalls.set(callId, { resolve, timer });
          const payload: TileApiCallRequest = {
            callId,
            tileId: req.tileId,
            method: req.method,
            ...(req.params ? { params: req.params } : {}),
          };
          for (const hook of this.#listeners) hook(payload);
        });
        return {
          id: req.id,
          ok: result.ok,
          ...(result.data !== undefined ? { data: result.data } : {}),
          ...(result.error ? { error: result.error } : {}),
        };
      }
    }
  }

  /** Start listening on the per-user local Unix socket (POSIX) so `qutty` CLI can connect. */
  async start(customSocketPath?: string): Promise<string | null> {
    if (this.#listener) return this.#socketPath;
    if (Deno.build.os === "windows") return null;
    try {
      const sockPath = customSocketPath ||
        Deno.env.get("QUTTY_API_SOCK")?.trim() ||
        `${await privateUserDir()}/api-1.sock`;
      try {
        await Deno.remove(sockPath);
      } catch { /* stale socket may not exist */ }
      const listener = Deno.listen({
        transport: "unix",
        path: sockPath,
      });
      try {
        await Deno.chmod(sockPath, 0o600);
      } catch { /* best-effort */ }
      this.#listener = listener;
      this.#socketPath = sockPath;
      void this.#acceptLoop(listener);
      return sockPath;
    } catch {
      return null;
    }
  }

  async #acceptLoop(listener: Deno.Listener): Promise<void> {
    try {
      for await (const conn of listener) {
        void this.#serveConn(conn);
      }
    } catch { /* listener closed */ }
  }

  async #serveConn(conn: Deno.Conn): Promise<void> {
    try {
      const buf = new Uint8Array(64 * 1024);
      let carry = "";
      while (true) {
        const n = await conn.read(buf);
        if (n === null) break;
        carry += dec.decode(buf.subarray(0, n), { stream: true });
        let nl = carry.indexOf("\n");
        while (nl >= 0) {
          const line = carry.slice(0, nl).trim();
          carry = carry.slice(nl + 1);
          if (line) {
            let resp: TileApiIpcResponse;
            try {
              const req = JSON.parse(line) as TileApiIpcRequest;
              resp = await this.handleRequest(req);
            } catch (e) {
              resp = {
                id: "err",
                ok: false,
                error: e instanceof Error ? e.message : String(e),
              };
            }
            await conn.write(enc.encode(JSON.stringify(resp) + "\n"));
          }
          nl = carry.indexOf("\n");
        }
      }
    } catch {
      /* peer disconnected */
    } finally {
      try {
        conn.close();
      } catch { /* ignore */ }
    }
  }

  stop(): void {
    try {
      this.#listener?.close();
    } catch { /* ignore */ }
    this.#listener = null;
    if (this.#socketPath) {
      try {
        Deno.removeSync(this.#socketPath);
      } catch { /* ignore */ }
      this.#socketPath = null;
    }
  }
}

let shared: TileApiServer | null = null;

/** Process-wide shared Tile API server instance. */
export function sharedTileApiServer(): TileApiServer {
  if (!shared) shared = new TileApiServer();
  return shared;
}
