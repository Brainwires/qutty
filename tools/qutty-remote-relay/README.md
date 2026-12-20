# Qutty Remote Relay (Self-Hostable E2EE Signaling)

A tiny, zero-account WebSocket signaling relay for **Qutty Remote** WebRTC /
`rtci` NAT traversal.

- **Zero plaintext visibility:** Every signaling envelope is encrypted
  end-to-end with AES-256-GCM before leaving your desktop or phone. The relay
  only forwards opaque frames between peers in the same room.
- **No database, no Clerk, no cloud lock-in:** Runs in a single container or
  single Deno process.

## Quick Start (Deno)

```sh
PORT=8789 deno run --allow-net --allow-env=PORT tools/qutty-remote-relay/server.ts
```

## Quick Start (Docker)

```sh
docker build -t qutty-remote-relay tools/qutty-remote-relay
docker run -d --restart unless-stopped -p 8789:8789 qutty-remote-relay
```

Then configure `wss://<your-relay-host>` in **Qutty → Command Palette → Qutty
Remote**.
