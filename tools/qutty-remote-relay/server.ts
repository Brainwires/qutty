// Self-hostable Qutty Remote E2EE WebRTC / rtci Signaling Relay (Phase 2).
//
// Zero accounts, zero Clerk, zero plaintext inspection: clients exchange
// AES-256-GCM encrypted signaling & RPC envelopes by opaque `roomId`. Run on any VPS,
// Tailscale node, or `biscuits` with:
//   deno run --allow-net tools/qutty-remote-relay/server.ts

const PORT = Number(Deno.env.get("PORT") || "8789");
const DEFAULT_MAX_FRAME_BYTES = 64 * 1024;
const DEFAULT_MAX_ROOM_PEERS = 8;
const DEFAULT_MAX_ROOMS = 512;
const DEFAULT_MAX_TOTAL_CONNS = 2048;
const DEFAULT_MAX_CONNS_PER_IP = 32;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;

const encoder = new TextEncoder();

export interface RelayLimits {
  maxFrameBytes?: number;
  maxRoomPeers?: number;
  maxRooms?: number;
  maxTotalConns?: number;
  maxConnsPerIp?: number;
  idleTimeoutMs?: number;
}

interface ConnMeta {
  roomId: string;
  ip: string;
  idleTimer: ReturnType<typeof setTimeout>;
}

function resolveClientIp(
  req: Request,
  info?: Deno.ServeHandlerInfo<Deno.NetAddr>,
): string {
  const remote = info?.remoteAddr?.hostname;
  if (remote) return remote;
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return "unknown";
}

/** Create an isolated E2EE signaling relay handler with enforceable DoS & idle limits. */
export function createRelayHandler(limits: RelayLimits = {}): {
  handleRequest: (
    req: Request,
    info?: Deno.ServeHandlerInfo<Deno.NetAddr>,
  ) => Response;
  stats: () => {
    activeRooms: number;
    activeConnections: number;
  };
  closeAll: () => void;
} {
  const maxFrameBytes = limits.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const maxRoomPeers = limits.maxRoomPeers ?? DEFAULT_MAX_ROOM_PEERS;
  const maxRooms = limits.maxRooms ?? DEFAULT_MAX_ROOMS;
  const maxTotalConns = limits.maxTotalConns ?? DEFAULT_MAX_TOTAL_CONNS;
  const maxConnsPerIp = limits.maxConnsPerIp ?? DEFAULT_MAX_CONNS_PER_IP;
  const idleTimeoutMs = limits.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;

  const rooms = new Map<string, Set<WebSocket>>();
  const ipCounts = new Map<string, number>();
  const metaBySocket = new Map<WebSocket, ConnMeta>();
  let totalConns = 0;

  function scheduleIdle(ws: WebSocket): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      try {
        ws.close(1000, "Idle timeout");
      } catch { /* already closed */ }
      cleanup(ws);
    }, idleTimeoutMs);
  }

  function cleanup(ws: WebSocket): void {
    const meta = metaBySocket.get(ws);
    if (!meta) return;
    metaBySocket.delete(ws);
    clearTimeout(meta.idleTimer);
    totalConns = Math.max(0, totalConns - 1);
    const nextIp = (ipCounts.get(meta.ip) ?? 1) - 1;
    if (nextIp <= 0) ipCounts.delete(meta.ip);
    else ipCounts.set(meta.ip, nextIp);
    const set = rooms.get(meta.roomId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) rooms.delete(meta.roomId);
    }
  }

  function joinRoom(roomId: string, ip: string, ws: WebSocket): string | null {
    if (totalConns >= maxTotalConns) return "Relay at connection capacity";
    if ((ipCounts.get(ip) ?? 0) >= maxConnsPerIp) {
      return "Too many connections from this IP";
    }
    let set = rooms.get(roomId);
    if (!set) {
      if (rooms.size >= maxRooms) return "Relay at room capacity";
      set = new Set();
      rooms.set(roomId, set);
    }
    if (set.size >= maxRoomPeers) return "Room full";
    set.add(ws);
    totalConns++;
    ipCounts.set(ip, (ipCounts.get(ip) ?? 0) + 1);
    metaBySocket.set(ws, {
      roomId,
      ip,
      idleTimer: scheduleIdle(ws),
    });
    return null;
  }

  function handleRequest(
    req: Request,
    info?: Deno.ServeHandlerInfo<Deno.NetAddr>,
  ): Response {
    const url = new URL(req.url);
    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "qutty-remote-relay",
        activeRooms: rooms.size,
        activeConnections: totalConns,
      });
    }

    const roomId = url.searchParams.get("room")?.trim();
    if (!roomId || roomId.length > 128 || !/^[A-Za-z0-9._-]+$/.test(roomId)) {
      return new Response("Missing or invalid ?room=<id>", { status: 400 });
    }

    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }

    const ip = resolveClientIp(req, info);
    if (totalConns >= maxTotalConns) {
      return new Response("Relay at connection capacity", { status: 503 });
    }
    if ((ipCounts.get(ip) ?? 0) >= maxConnsPerIp) {
      return new Response("Too many connections from this IP", { status: 429 });
    }
    const existingRoom = rooms.get(roomId);
    if (!existingRoom && rooms.size >= maxRooms) {
      return new Response("Relay at room capacity", { status: 503 });
    }
    if (existingRoom && existingRoom.size >= maxRoomPeers) {
      return new Response("Room full", { status: 429 });
    }

    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.onopen = () => {
      const err = joinRoom(roomId, ip, socket);
      if (err) {
        socket.close(1013, err);
      }
    };
    socket.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      if (encoder.encode(ev.data).byteLength > maxFrameBytes) return;
      const peers = rooms.get(roomId);
      if (!peers || !peers.has(socket)) return;
      const meta = metaBySocket.get(socket);
      if (meta) {
        clearTimeout(meta.idleTimer);
        meta.idleTimer = scheduleIdle(socket);
      }
      // Blindly forward opaque E2EE ciphertext to sibling peers in the same room.
      for (const peer of peers) {
        if (peer !== socket && peer.readyState === WebSocket.OPEN) {
          peer.send(ev.data);
        }
      }
    };
    socket.onclose = () => cleanup(socket);
    socket.onerror = () => cleanup(socket);
    return response;
  }

  return {
    handleRequest,
    stats: () => ({
      activeRooms: rooms.size,
      activeConnections: totalConns,
    }),
    closeAll: () => {
      for (const ws of [...metaBySocket.keys()]) {
        try {
          ws.close(1001, "Relay shutting down");
        } catch { /* ignore */ }
        cleanup(ws);
      }
    },
  };
}

const defaultRelay = createRelayHandler();

export function handleRelayRequest(
  req: Request,
  info?: Deno.ServeHandlerInfo<Deno.NetAddr>,
): Response {
  return defaultRelay.handleRequest(req, info);
}

if (import.meta.main) {
  console.log(`[qutty-remote-relay] listening on :${PORT}`);
  Deno.serve({ port: PORT }, (req, info) => handleRelayRequest(req, info));
}
