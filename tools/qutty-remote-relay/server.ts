// Self-hostable Qutty Remote E2EE WebRTC / rtci Signaling Relay (Phase 2).
//
// Zero accounts, zero Clerk, zero plaintext inspection: clients exchange
// AES-256-GCM encrypted signaling envelopes by opaque `roomId`. Run on any VPS,
// Tailscale node, or `biscuits` with:
//   deno run --allow-net tools/qutty-remote-relay/server.ts

const PORT = Number(Deno.env.get("PORT") || "8789");
const MAX_FRAME_BYTES = 64 * 1024;
const MAX_ROOM_PEERS = 8;

const rooms = new Map<string, Set<WebSocket>>();

function joinRoom(roomId: string, ws: WebSocket): boolean {
  let set = rooms.get(roomId);
  if (!set) {
    set = new Set();
    rooms.set(roomId, set);
  }
  if (set.size >= MAX_ROOM_PEERS) return false;
  set.add(ws);
  return true;
}

function leaveRoom(roomId: string, ws: WebSocket): void {
  const set = rooms.get(roomId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) rooms.delete(roomId);
}

export function handleRelayRequest(req: Request): Response {
  const url = new URL(req.url);
  if (url.pathname === "/health") {
    return Response.json({
      ok: true,
      service: "qutty-remote-relay",
      activeRooms: rooms.size,
    });
  }

  const roomId = url.searchParams.get("room")?.trim();
  if (!roomId || roomId.length > 128 || !/^[A-Za-z0-9._-]+$/.test(roomId)) {
    return new Response("Missing or invalid ?room=<id>", { status: 400 });
  }

  if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return new Response("WebSocket upgrade required", { status: 426 });
  }

  const { socket, response } = Deno.upgradeWebSocket(req);
  socket.onopen = () => {
    if (!joinRoom(roomId, socket)) {
      socket.close(1013, "Room full");
    }
  };
  socket.onmessage = (ev) => {
    if (typeof ev.data !== "string" || ev.data.length > MAX_FRAME_BYTES) return;
    const peers = rooms.get(roomId);
    if (!peers) return;
    // Blindly forward opaque E2EE ciphertext to sibling peers in the same room.
    for (const peer of peers) {
      if (peer !== socket && peer.readyState === WebSocket.OPEN) {
        peer.send(ev.data);
      }
    }
  };
  socket.onclose = () => leaveRoom(roomId, socket);
  socket.onerror = () => leaveRoom(roomId, socket);
  return response;
}

if (import.meta.main) {
  console.log(`[qutty-remote-relay] listening on :${PORT}`);
  Deno.serve({ port: PORT }, handleRelayRequest);
}
