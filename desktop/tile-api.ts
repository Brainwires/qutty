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
import {
  type FdConnection,
  FdReactor,
  FdUnixListener,
  getuid,
  peerUid,
  privateUserDir,
  unlinkPath,
} from "./hub-socket.ts";

const CALL_TIMEOUT_MS = 5_000;
const MAX_LINE_BYTES = 64 * 1024;
const enc = new TextEncoder();

async function writeAll(
  conn: Pick<FdConnection, "write">,
  bytes: Uint8Array,
): Promise<void> {
  let off = 0;
  while (off < bytes.length) {
    const n = await conn.write(bytes.subarray(off));
    if (n <= 0) throw new Error("short write on tile-api socket");
    off += n;
  }
}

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
  readonly #reactor = new FdReactor();
  readonly #connections = new Set<FdConnection>();
  #listener: FdUnixListener | null = null;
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

  /** Remove a closed workspace window's published tiles from the live registry. */
  removeWindow(windowKey: string): void {
    this.#tilesByWindow.delete(windowKey || "main");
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
    if (!req || typeof req !== "object" || Array.isArray(req)) {
      return { id: "err", ok: false, error: "Invalid request object" };
    }
    const id = typeof req.id === "string" ? req.id : "err";
    switch (req.op) {
      case "tile.list":
        return { id, ok: true, data: this.listTiles() };

      case "schema.list":
        return {
          id,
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
            id,
            ok: false,
            error: `Unknown tile kind "${req.kind}"`,
          };
        }
        return { id, ok: true, data: schema };
      }

      case "tile.inspect": {
        const tile = this.listTiles().find((t) => t.id === req.tileId);
        if (!tile) {
          // If the caller passed a tile kind (e.g. `qutty tile inspect terminal`), return schema.
          const schema = TILE_API_SCHEMAS[req.tileId as TileApiKind];
          if (schema) {
            return { id, ok: true, data: { schema } };
          }
          return {
            id,
            ok: false,
            error: `Tile "${req.tileId}" not found`,
          };
        }
        return { id, ok: true, data: inspectTileSchema(tile) };
      }

      case "tile.call": {
        const tile = this.listTiles().find((t) => t.id === req.tileId);
        if (!tile) {
          return {
            id,
            ok: false,
            error: `Tile "${req.tileId}" not found`,
          };
        }
        const check = validateTileCall(tile, req.method, req.params);
        if (!check.ok) {
          return { id, ok: false, error: check.error };
        }
        if (req.method === "snapshot") {
          return { id, ok: true, data: tile };
        }
        if (req.method === "process" && tile.kind === "terminal") {
          return {
            id,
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
          return { id, ok: true, data: { url: tile.url ?? null } };
        }
        if (req.method === "status" && tile.kind === "agent") {
          return {
            id,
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
            id,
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
          id,
          ok: result.ok,
          ...(result.data !== undefined ? { data: result.data } : {}),
          ...(result.error ? { error: result.error } : {}),
        };
      }

      default:
        return {
          id,
          ok: false,
          error: "Unknown op",
        };
    }
  }

  /** Start listening on the per-user local Unix socket (POSIX, via libc FFI) so `qutty` CLI can connect. */
  async start(customSocketPath?: string): Promise<string | null> {
    if (this.#listener) return this.#socketPath;
    if (Deno.build.os === "windows") return null;
    try {
      const sockPath = customSocketPath ||
        Deno.env.get("QUTTY_API_SOCK")?.trim() ||
        `${await privateUserDir()}/api-1.sock`;
      const expectedUid = getuid();
      const listener = FdUnixListener.listen(
        sockPath,
        this.#reactor,
        (conn) => {
          const uid = peerUid(conn.fd);
          if (uid === undefined || uid !== expectedUid) {
            void conn.close();
            return;
          }
          void this.#serveConn(conn);
        },
      );
      this.#listener = listener;
      this.#socketPath = sockPath;
      return sockPath;
    } catch {
      return null;
    }
  }

  async #serveConn(conn: FdConnection): Promise<void> {
    this.#connections.add(conn);
    const reader = conn.readable.getReader();
    const dec = new TextDecoder();
    try {
      let carry = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        carry += dec.decode(value, { stream: true });
        let nl = carry.indexOf("\n");
        while (nl >= 0) {
          if (nl > MAX_LINE_BYTES) return;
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
            await writeAll(conn, enc.encode(JSON.stringify(resp) + "\n"));
          }
          nl = carry.indexOf("\n");
        }
        if (carry.length > MAX_LINE_BYTES) return;
      }
    } catch {
      /* peer disconnected */
    } finally {
      this.#connections.delete(conn);
      try {
        reader.releaseLock();
      } catch { /* ignore */ }
      try {
        await conn.close();
      } catch { /* ignore */ }
    }
  }

  stop(): void {
    try {
      this.#listener?.close();
    } catch { /* ignore */ }
    this.#listener = null;
    for (const conn of this.#connections) {
      void conn.close();
    }
    this.#connections.clear();
    if (this.#socketPath) {
      try {
        unlinkPath(this.#socketPath);
      } catch { /* ignore */ }
      this.#socketPath = null;
    }
    for (const pending of this.#pendingCalls.values()) {
      clearTimeout(pending.timer);
    }
    this.#pendingCalls.clear();
  }
}

let shared: TileApiServer | null = null;

/** Process-wide shared Tile API server instance. */
export function sharedTileApiServer(): TileApiServer {
  if (!shared) shared = new TileApiServer();
  return shared;
}
