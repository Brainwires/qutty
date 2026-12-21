// The only route. A Server Component shell (pre-rendered into the static export) around the
// workspace island, which is where everything interactive lives.
import type { PageProps } from "denext/server";
import { WorkspaceRoot } from "./mobile-gate.tsx";
import { FRAME_SRC } from "../lib/web/url.ts";

export const metadata = { title: "Qutty" };

/**
 * Denext's strict CSP plus:
 * - `frame-src` for web tiles: the loopback and local dev origins the iframe engine shows
 *   (lib/web/url.ts), any port.
 * - `connect-src` for built-in ReachMyDevice signaling WebSockets (`wss:` for reachmy.dev and
 *   self-hosted TLS rendezvous servers, plus loopback `ws:` for local dev). Without it,
 *   `connect-src 'self'` blocks every built-in ReachMyDevice connection.
 */
export const csp = {
  frameSrc: [...FRAME_SRC],
  connectSrc: ["wss:", "ws://localhost:*", "ws://127.0.0.1:*", "ws://[::1]:*"],
};

export default function Home(_props: PageProps) {
  return <WorkspaceRoot />;
}
