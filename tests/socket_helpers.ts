// Shared helpers for the hub's real-socket tests (hub_socket_test.ts, companion_socket_test.ts;
// not a test module itself): the shipped shims, whether this system's `nc` speaks unix sockets,
// a hub in a private /tmp folder, and an MCP client through the qutty-mcp shim.
//
// The TCP + token transport (every tile's on Windows, `localTransport: "tcp"` elsewhere) is
// driven through the shims too: the bash scripts on macOS and Linux (bash's /dev/tcp), the
// qutty-relay executable on Windows, where CI builds it first (`deno task relay:build`).

import type { McpClient } from "@rullama/mcp-client";
import { fromFileUrl } from "@std/path";
import {
  type HubEvent,
  HubService,
  type HubServiceOptions,
  prepareSocketDir,
} from "../desktop/hub.ts";
import { setPtyTaps } from "../desktop/pty.ts";
import type { ShellBrainDeps } from "../desktop/shell-agent.ts";
import type { ListedCodexHook } from "../lib/hub/codex-trust.ts";

const ROOT = new URL("../", import.meta.url).pathname;
export const MCP_SHIM = `${ROOT}resources/bin/qutty-mcp`;
const HOOK_SHIM = `${ROOT}resources/bin/qutty-hook`;

const IS_WINDOWS = Deno.build.os === "windows";

/** The relay as `deno task relay:build` leaves it (tools/qutty-relay). */
export const RELAY = fromFileUrl(
  new URL(
    `../tools/qutty-relay/target/release/qutty-relay${
      IS_WINDOWS ? ".exe" : ""
    }`,
    import.meta.url,
  ),
);

/** Whether the relay is built here. */
export const HAS_RELAY = (() => {
  try {
    return Deno.statSync(RELAY).isFile;
  } catch {
    return false;
  }
})();

/**
 * Whether the shims can run here: the bash scripts on macOS and Linux, the relay on Windows
 * (when it is built: CI's Windows leg builds it before the tests).
 */
export const SHIMS_RUN = IS_WINDOWS ? HAS_RELAY : true;

/** How to start `qutty-mcp`: the relay on Windows, the bash script elsewhere. */
export function mcpShimCommand(): { command: string; args: string[] } {
  return IS_WINDOWS
    ? { command: RELAY, args: ["mcp"] }
    : { command: "bash", args: [MCP_SHIM] };
}

/** How to start `qutty-hook <args>`: the relay on Windows, the bash script elsewhere. */
export function hookShimCommand(
  args: string[],
): { command: string; args: string[] } {
  return IS_WINDOWS
    ? { command: RELAY, args: ["hook", ...args] }
    : { command: "bash", args: [HOOK_SHIM, ...args] };
}

function ncHasUnix(): boolean {
  if (Deno.build.os === "windows") return false;
  try {
    const out = new Deno.Command("sh", {
      args: ["-c", "nc -h 2>&1"],
      stdout: "piped",
    })
      .outputSync();
    return new TextDecoder().decode(out.stdout).includes("-U");
  } catch {
    return false;
  }
}

/** Whether `nc -U` exists (busybox's nc has no `-U`; the shims fall back to socat there). */
export const HAS_NC = ncHasUnix();

export interface Fixture {
  hub: HubService;
  events: { event: HubEvent; data: unknown }[];
  base: string;
  home: string;
  socketDir: string;
  dispose(): Promise<void>;
}

/**
 * A hub in a private /tmp folder (no tiles yet). `write` types into a tile (default: nowhere);
 * `shellBrains`: the shell agent's model backends (default: the real ones); `codexHooks`:
 * Codex's `hooks/list` (default: the real `codex`, run over the temp home).
 */
export async function fixture(
  opts: {
    write?: (id: string, text: string) => Promise<void>;
    shellBrains?: ShellBrainDeps;
    codexHooks?: () => Promise<ListedCodexHook[] | undefined>;
    /** The agent tiles' backend (default: Claude Code). */
    createAgent?: HubServiceOptions["createAgent"];
    /** The config files (default: the real ones, in the temporary home). */
    fs?: HubServiceOptions["fs"];
    /** The tiles after each change (the system notifications' feed). */
    tilesChanged?: HubServiceOptions["tilesChanged"];
    /** Unix sockets, or TCP + token (default: the OS's, TCP on Windows). */
    localTransport?: HubServiceOptions["localTransport"];
  } = {},
): Promise<Fixture> {
  // /tmp, not $TMPDIR: macOS's is long, and sun_path holds 104 bytes. Windows: %TEMP%.
  const base = await Deno.makeTempDir(
    IS_WINDOWS ? { prefix: "qh" } : { dir: "/tmp", prefix: "qh" },
  );
  const home = await Deno.makeTempDir({ prefix: "qutty-home" });
  const socketDir = await prepareSocketDir(base);
  const events: { event: HubEvent; data: unknown }[] = [];
  const hub = new HubService({
    home,
    socketDir,
    emit: (event, data) => events.push({ event, data }),
    write: opts.write ?? (() => Promise.resolve()),
    ...(opts.shellBrains ? { shellBrains: opts.shellBrains } : {}),
    ...(opts.codexHooks ? { codexHooks: opts.codexHooks } : {}),
    ...(opts.createAgent ? { createAgent: opts.createAgent } : {}),
    ...(opts.fs ? { fs: opts.fs } : {}),
    ...(opts.tilesChanged ? { tilesChanged: opts.tilesChanged } : {}),
    ...(opts.localTransport ? { localTransport: opts.localTransport } : {}),
  });
  return {
    hub,
    events,
    base,
    home,
    socketDir,
    async dispose() {
      await hub.stop();
      // Let the reactor's last poll finish before the folders go.
      await new Promise((r) => setTimeout(r, 150));
      await Deno.remove(base, { recursive: true }).catch(() => {});
      await Deno.remove(home, { recursive: true }).catch(() => {});
    },
  };
}

/** An MCP client connected to `sock` through the qutty-mcp shim (`nc -U`). */
export async function connect(
  client: McpClient,
  name: string,
  sock: string,
): Promise<void> {
  await client.connect({
    name,
    command: "bash",
    args: [MCP_SHIM],
    env: { QUTTY_SOCK: sock },
  });
}

/**
 * An MCP client connected through the qutty-mcp shim with the hub variables `env` (a TCP tile's
 * `QUTTY_HUB` + `QUTTY_TILE_TOKEN`, or a `QUTTY_SOCK`).
 */
export async function connectEnv(
  client: McpClient,
  name: string,
  env: Record<string, string>,
): Promise<void> {
  await client.connect({ name, ...mcpShimCommand(), env });
}

/** The hub variables of a TCP tile's environment (what the shims need, nothing else). */
export function tcpEnv(env: Record<string, string>): Record<string, string> {
  return {
    QUTTY_HUB: env.QUTTY_HUB,
    QUTTY_TILE_TOKEN: env.QUTTY_TILE_TOKEN,
    ...(env.QUTTY_TILE_ID ? { QUTTY_TILE_ID: env.QUTTY_TILE_ID } : {}),
  };
}

/** Tap the PTY extension's host into `hub` (undo with `setPtyTaps(undefined)`). */
export function tapHub(hub: HubService): void {
  setPtyTaps({
    spawning: (id, info) => hub.spawning(id, info),
    data: (id, text) => hub.data(id, text),
    resized: (id, c, r) => hub.resized(id, c, r),
    ended: (id) => hub.ended(id),
  });
}

/** Run the qutty-hook shim with `input` on stdin. */
export async function runHook(
  input: unknown,
  env: Record<string, string>,
  harness = "claude",
): Promise<{ code: number; out: string }> {
  const { command, args } = hookShimCommand([harness]);
  const child = new Deno.Command(command, {
    args,
    env,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  try {
    await w.write(new TextEncoder().encode(JSON.stringify(input, null, 2)));
    await w.close();
  } catch (err) {
    // Outside Qutty the shim exits without reading stdin (that's the behaviour under test), so
    // the write can race its exit and see a broken pipe; the exit code and output still count.
    if (!(err instanceof Deno.errors.BrokenPipe)) throw err;
  }
  const out = await child.output();
  return { code: out.code, out: new TextDecoder().decode(out.stdout) };
}
