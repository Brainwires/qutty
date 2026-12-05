// The accept loop of the hub's and the PTY daemon's TCP listener (desktop/hub-tcp.ts) on every OS:
// a client that went away before the accept (Windows says ConnectionReset, macOS and Linux
// ConnectionAborted) and a passing failure never stop the listener; a closed one does.

import { assertEquals } from "@std/assert";
import { acceptLoop } from "../desktop/hub-tcp.ts";

function fakeConn(): Deno.TcpConn {
  return {
    setNoDelay() {},
    close() {},
    readable: new ReadableStream<Uint8Array>(),
    writable: new WritableStream<Uint8Array>(),
  } as unknown as Deno.TcpConn;
}

Deno.test("acceptLoop: keeps listening after a reset, an abort and a passing failure", async () => {
  const steps: (() => Deno.TcpConn)[] = [
    () => {
      throw new Deno.errors.ConnectionReset("WSAECONNRESET");
    },
    fakeConn,
    () => {
      throw new Deno.errors.ConnectionAborted("ECONNABORTED");
    },
    () => {
      throw new Error("WSAENOBUFS");
    },
    fakeConn,
    () => {
      throw new Deno.errors.BadResource("listener closed");
    },
  ];
  let accepted = 0;
  const pauses: number[] = [];
  const warn = console.warn;
  console.warn = () => {};
  try {
    await acceptLoop(
      () => Promise.resolve().then(() => steps.shift()!()),
      () => accepted++,
      () => false,
      (ms) => {
        pauses.push(ms);
        return Promise.resolve();
      },
    );
  } finally {
    console.warn = warn;
  }
  assertEquals(accepted, 2, "both connections after the failures");
  assertEquals(steps.length, 0, "it ran until the listener was gone");
  assertEquals(
    pauses.length,
    1,
    "a pause only after the failure that is not a client's",
  );
});

Deno.test("acceptLoop: stops once the listener is closed, and after too many failures in a row", async () => {
  let closed = false;
  let calls = 0;
  await acceptLoop(
    () => {
      calls++;
      closed = true;
      return Promise.reject(new Error("closed under it"));
    },
    () => {},
    () => closed,
  );
  assertEquals(calls, 1);

  calls = 0;
  const error = console.error;
  const warn = console.warn;
  console.error = console.warn = () => {};
  try {
    await acceptLoop(
      () => {
        calls++;
        return Promise.reject(new Error("broken"));
      },
      () => {},
      () => false,
      () => Promise.resolve(),
    );
  } finally {
    console.error = error;
    console.warn = warn;
  }
  assertEquals(calls, 50);
});
