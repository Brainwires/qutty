// The agent hub's TCP endpoint on Windows: `Deno.listen` on 127.0.0.1, where macOS and Linux bind
// it through libc (desktop/hub-socket.ts `FdTcpListener`).
//
// Windows has no libc for Qutty and no unix sockets: every Windows tile reaches the hub over this
// endpoint with its own token (`QUTTY_HUB=127.0.0.1:<port>` + `QUTTY_TILE_TOKEN`, the Docker
// sandbox's scheme, desktop/hub.ts), through the qutty-relay shims (tools/qutty-relay). This is
// the interim until Denext can grant the hub's own named pipes in a packaged build (ask D1);
// then the tiles move to pipes like the PTY daemon (desktop/ipc.ts).
//
// `Deno.listen` needs a `net` grant for 127.0.0.1, which the source builds (`deno task desktop`,
// `-A`) have; Windows has no packaged release (docs/windows.md). The connections are adapted to
// the hub's {@linkcode HubConnection} (the byte endpoint `StreamServerTransport.from` takes), so
// the token check and the serving are the same code as the libc listener's.

import type { HubConnection, TcpEndpointListener } from "./hub-socket.ts";

/** Connection numbers for logs and ids (a Deno connection has no fd to show). */
let nextConnection = 0;

/** A `Deno.Conn` as a {@linkcode HubConnection}. */
export class DenoConnection implements HubConnection {
  readonly fd: number;
  readonly readable: ReadableStream<Uint8Array>;
  #conn: Deno.Conn;
  #writer: WritableStreamDefaultWriter<Uint8Array>;
  #closed = false;

  constructor(conn: Deno.Conn) {
    this.fd = ++nextConnection;
    this.#conn = conn;
    this.readable = conn.readable;
    this.#writer = conn.writable.getWriter();
  }

  async write(bytes: Uint8Array): Promise<number> {
    if (this.#closed) throw new Error("connection closed");
    await this.#writer.write(bytes);
    return bytes.length;
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    try {
      this.#conn.close();
    } catch { /* already closed by the peer's end */ }
    return Promise.resolve();
  }
}

/**
 * A listening TCP socket on an IPv4 address through `Deno.listen`. Port 0 picks a free one
 * ({@linkcode port} says which). Anyone on this machine can connect: the hub admits a connection
 * only with a tile's token as its first line.
 */
export class DenoTcpListener implements TcpEndpointListener {
  readonly host: string;
  readonly port: number;
  #listener: Deno.TcpListener;
  #closed = false;

  private constructor(host: string, listener: Deno.TcpListener) {
    this.host = host;
    this.port = listener.addr.port;
    this.#listener = listener;
  }

  static listen(
    host: string,
    port: number,
    onConnection: (conn: HubConnection) => void,
  ): DenoTcpListener {
    const listener = new DenoTcpListener(
      host,
      Deno.listen({ hostname: host, port, transport: "tcp" }),
    );
    void listener.#accept(onConnection);
    return listener;
  }

  async #accept(onConnection: (conn: HubConnection) => void): Promise<void> {
    for (;;) {
      let conn: Deno.TcpConn;
      try {
        conn = await this.#listener.accept();
      } catch (e) {
        if (this.#closed) return;
        // A client that gave up before the accept: keep listening.
        if (e instanceof Deno.errors.ConnectionAborted) continue;
        console.error("hub: the TCP listener stopped", e);
        return;
      }
      try {
        conn.setNoDelay(true);
        onConnection(new DenoConnection(conn));
      } catch (e) {
        try {
          conn.close();
        } catch { /* gone */ }
        console.error("hub: connection setup failed", e);
      }
    }
  }

  /** Stop listening. Connections already accepted stay open. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#listener.close();
    } catch { /* already closed */ }
  }
}
