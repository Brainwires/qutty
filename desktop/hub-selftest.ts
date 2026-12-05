// `QUTTY_PTY_SELFTEST=hub`: a check, in the running app, that the agent hub serves a tile through
// the shims the app installed (desktop/hub.ts runs it once the hub is up). On Windows that is the
// whole Phase B path: the qutty-relay copied to `~\.qutty\bin` as `qutty-mcp.exe` and
// `qutty-hook.exe`, the hub's TCP endpoint on 127.0.0.1 and a tile's token; on macOS and Linux the
// bash shims and the tile's unix socket.
//
// It registers a tile as a terminal's spawn does (`HubService.spawning`), runs the hook command
// with a Claude Code SessionStart (the hub answers with the tile's context) and an MCP session
// through the MCP shim (`initialize`, `tools/list`, `whoami`), checks the answers, ends the tile,
// logs `hub self-test: OK` and the app exits (1 on failure).
//
// Run it headless under a temporary home, so the user's own `~/.qutty` and app data are untouched
// (docs/windows.md has the Windows commands):
//
//   HOME=$(mktemp -d) QUTTY_PTY_SELFTEST=hub DENEXT_DESKTOP_HEADLESS=1 deno task desktop

import type { HubService } from "./hub.ts";

const TIMEOUT_MS = 30_000;
const TILE = "hub-selftest";

const log = (m: string) => console.error(`hub self-test: ${m}`);

/** A JSON-RPC message as the MCP shim relays it (one per line). */
interface RpcMessage {
  id?: number;
  result?: unknown;
  error?: { message?: string };
}

/** Run the hook shim once with `input` on stdin: its exit code and what it printed. */
async function runHook(
  hook: string,
  env: Record<string, string>,
  input: string,
): Promise<{ code: number; out: string; err: string }> {
  const child = new Deno.Command(hook, {
    args: ["claude"],
    env,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  await w.write(new TextEncoder().encode(input));
  await w.close();
  const timer = setTimeout(() => {
    try {
      child.kill();
    } catch { /* ended */ }
  }, TIMEOUT_MS);
  try {
    const out = await child.output();
    const dec = new TextDecoder();
    return {
      code: out.code,
      out: dec.decode(out.stdout),
      err: dec.decode(out.stderr),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** An MCP session through the MCP shim: requests in order, each answer by its id. */
class McpSession {
  #child: Deno.ChildProcess;
  #writer: WritableStreamDefaultWriter<Uint8Array>;
  #answers = new Map<number, RpcMessage>();
  #waiters = new Map<number, (m: RpcMessage) => void>();
  #nextId = 1;
  #stderr = "";
  #ended = false;

  constructor(command: string, env: Record<string, string>) {
    const child = new Deno.Command(command, {
      env,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    this.#child = child;
    this.#writer = child.stdin.getWriter();
    void this.#read();
    void (async () => {
      for await (
        const chunk of child.stderr.pipeThrough(new TextDecoderStream())
      ) this.#stderr += chunk;
    })().catch(() => {});
  }

  async #read(): Promise<void> {
    let buf = "";
    try {
      for await (
        const chunk of this.#child.stdout.pipeThrough(new TextDecoderStream())
      ) {
        buf += chunk;
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg: RpcMessage;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (typeof msg.id !== "number") continue;
          this.#answers.set(msg.id, msg);
          this.#waiters.get(msg.id)?.(msg);
        }
      }
    } finally {
      this.#ended = true;
    }
  }

  async #send(message: Record<string, unknown>): Promise<void> {
    const line = JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n";
    await this.#writer.write(new TextEncoder().encode(line));
  }

  /** Send a notification (no answer). */
  async notify(method: string, params?: unknown): Promise<void> {
    await this.#send(params === undefined ? { method } : { method, params });
  }

  /** Send a request and wait for its result (an error answer throws). */
  async request(method: string, params?: unknown): Promise<unknown> {
    const id = this.#nextId++;
    const answer = new Promise<RpcMessage>((resolve, reject) => {
      const had = this.#answers.get(id);
      if (had) return resolve(had);
      const timer = setTimeout(() => {
        this.#waiters.delete(id);
        reject(
          new Error(
            `no answer to ${method} in time${
              this.#ended ? " (the MCP shim exited)" : ""
            }${this.#stderr ? `: ${this.#stderr.trim().slice(0, 300)}` : ""}`,
          ),
        );
      }, TIMEOUT_MS);
      this.#waiters.set(id, (m) => {
        clearTimeout(timer);
        this.#waiters.delete(id);
        resolve(m);
      });
    });
    await this.#send(
      params === undefined ? { id, method } : {
        id,
        method,
        params,
      },
    );
    const msg = await answer;
    if (msg.error) {
      throw new Error(`${method}: ${msg.error.message ?? "error"}`);
    }
    return msg.result;
  }

  async close(): Promise<void> {
    await this.#writer.close().catch(() => {});
    const timer = setTimeout(() => {
      try {
        this.#child.kill();
      } catch { /* ended */ }
    }, 3000);
    await this.#child.status.catch(() => {});
    clearTimeout(timer);
  }
}

function exists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/** The check itself (see the module docs). */
export async function hubSelfTest(hub: HubService): Promise<void> {
  const { mcp, hook } = hub.paths;
  for (const shim of [mcp, hook]) {
    if (!exists(shim)) {
      throw new Error(
        `${shim} is missing (on Windows: build the relay with \`deno task relay:build\`)`,
      );
    }
  }
  log(`shims ${mcp}, ${hook}`);
  const home = hub.paths.dir;
  const spawned = hub.spawning(TILE, { cwd: home, cols: 80, rows: 24 });
  const env = spawned.env;
  log(
    `tile ${TILE}: ${
      env.QUTTY_HUB
        ? `QUTTY_HUB=${env.QUTTY_HUB} with a token`
        : "a unix socket"
    }`,
  );
  try {
    // The hook command: Claude Code's SessionStart, answered with the tile's context.
    const started = await runHook(
      hook,
      env,
      JSON.stringify({
        hook_event_name: "SessionStart",
        source: "startup",
        cwd: home,
        session_id: "hub-selftest",
      }),
    );
    if (started.code !== 0) {
      throw new Error(`the hook exited ${started.code}: ${started.err.trim()}`);
    }
    let context = "";
    try {
      context = JSON.parse(started.out).hookSpecificOutput?.additionalContext ??
        "";
    } catch {
      throw new Error(
        `the hook printed no JSON: ${
          JSON.stringify(started.out.slice(0, 200))
        }`,
      );
    }
    if (!context.includes(TILE)) {
      throw new Error(
        `the hook's context does not name the tile: ${context.slice(0, 200)}`,
      );
    }
    if (hub.core.registry.get(TILE)?.harness !== "claude") {
      throw new Error("the hub did not record the tile's harness");
    }
    log("hook round trip: SessionStart answered with the tile's context");

    // An MCP session through the MCP shim.
    const session = new McpSession(mcp, env);
    try {
      await session.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "qutty-selftest", version: "1" },
      });
      await session.notify("notifications/initialized");
      const listed = await session.request("tools/list") as {
        tools?: { name: string }[];
      };
      const tools = (listed.tools ?? []).map((t) => t.name);
      if (!tools.includes("send_message") || !tools.includes("whoami")) {
        throw new Error(`tools/list: ${tools.join(", ") || "none"}`);
      }
      const who = await session.request("tools/call", {
        name: "whoami",
        arguments: {},
      }) as { content?: { text?: string }[] };
      const text = who.content?.[0]?.text ?? "";
      let id: unknown;
      try {
        id = JSON.parse(text).id;
      } catch { /* checked below */ }
      if (id !== TILE) throw new Error(`whoami answered ${text.slice(0, 200)}`);
      log(`MCP round trip: ${tools.length} tools, whoami is ${TILE}`);
    } finally {
      await session.close();
    }
  } finally {
    hub.ended(TILE);
  }
  log("OK");
}
