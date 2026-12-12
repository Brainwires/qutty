// Built-in ReachMyDevice desktop extension (`rmd`).
//
// Talks to `https://app.reachmy.dev` (or any user-configured self-hosted rendezvous server)
// over `curl` via `helperRunner()` — the same pattern as `desktop/ollama.ts` so the packaged app
// needs no `--allow-net` permission and the UI page hits zero browser CORS restrictions.
//
// Secrets (account passwords during login, opaque session bearer tokens afterwards) are passed to
// `curl` via a temporary `0600` config/body file deleted in `finally`, so credentials never appear
// in process `argv` (`ps`). Passwords are never persisted; opaque session tokens live in-memory
// per server URL for the lifetime of the desktop process.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, optStr, str } from "./schema.ts";
import { type CommandRunner, helperRunner } from "./ollama.ts";
import { findProgram } from "./run-command.ts";
import { writeFileAtomic } from "./libc.ts";
import { unlinkPath } from "./hub-socket.ts";
import {
  DEFAULT_RMD_SERVER,
  normalizeServerUrl,
  type RmdDevice,
  type RmdIceResponse,
  type RmdSessionStatus,
} from "../lib/rmd/client.ts";

const REQUEST_TIMEOUT_MS = 20_000;
const HTTP_MARKER = "\n__QUTTY_HTTP_STATUS__:";
const enc = new TextEncoder();

interface StoredSession {
  token: string;
  username: string;
}

function curlQuote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function defaultTempDir(): string {
  try {
    return (
      Deno.env.get("TMPDIR") ||
      Deno.env.get("TEMP") ||
      Deno.env.get("TMP") ||
      "/tmp"
    ).replace(/[\\/]+$/, "");
  } catch {
    return "/tmp";
  }
}

function parseHttpError(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim();
    }
    if (parsed && typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch { /* plain text */ }
  const line = body.trim().split(/\r?\n/)[0]?.slice(0, 180);
  return line ? `HTTP ${status}: ${line}` : `HTTP ${status}`;
}

export class RmdService {
  #runner: CommandRunner;
  #find: (name: string) => Promise<string | undefined>;
  #tempDir: string;
  #sessions = new Map<string, StoredSession>();
  #seq = 0;

  constructor(opts: {
    runner: CommandRunner;
    find?: (name: string) => Promise<string | undefined>;
    tempDir?: string;
  }) {
    this.#runner = opts.runner;
    this.#find = opts.find ?? ((name) => findProgram(name));
    this.#tempDir = opts.tempDir ?? defaultTempDir();
  }

  #server(raw?: string): string {
    const norm = normalizeServerUrl(raw ?? "");
    if (!norm) {
      throw new Error(
        "Server URL must be https:// (or http://localhost for local dev)",
      );
    }
    return norm;
  }

  #requireSession(serverUrl: string): StoredSession {
    const s = this.#sessions.get(serverUrl);
    if (!s) throw new Error("Not signed in to this ReachMyDevice server");
    return s;
  }

  async #requestJson<T>(opts: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    url: string;
    token?: string;
    body?: unknown;
  }): Promise<T> {
    const curl = await this.#find("curl");
    if (!curl) throw new Error("curl is required to reach the server");

    const id = `${Deno.pid}-${Date.now()}-${++this.#seq}`;
    const cfgPath = `${this.#tempDir}/qutty-rmd-${id}.cfg`;
    const bodyPath = opts.body !== undefined
      ? `${this.#tempDir}/qutty-rmd-${id}.json`
      : undefined;

    const lines = [
      `request = ${curlQuote(opts.method)}`,
      `url = ${curlQuote(opts.url)}`,
      `header = "Accept: application/json"`,
      `header = "User-Agent: Qutty (ReachMyDevice client)"`,
    ];
    if (opts.token) {
      lines.push(
        `header = ${curlQuote(`Authorization: Bearer ${opts.token}`)}`,
      );
    }
    if (bodyPath) {
      lines.push(`header = "Content-Type: application/json"`);
      lines.push(`data-binary = ${curlQuote(`@${bodyPath}`)}`);
    }

    try {
      if (bodyPath) {
        writeFileAtomic(bodyPath, enc.encode(JSON.stringify(opts.body)), 0o600);
      }
      writeFileAtomic(cfgPath, enc.encode(`${lines.join("\n")}\n`), 0o600);

      const r = await this.#runner.run(
        curl,
        [
          "-sS",
          "-L",
          "--max-time",
          "18",
          "--config",
          cfgPath,
          "-w",
          `${HTTP_MARKER}%{http_code}`,
        ],
        { timeoutMs: REQUEST_TIMEOUT_MS },
      );

      if (r.code !== 0) {
        const msg = r.out.trim().split(/\r?\n/).at(-1) ?? "";
        throw new Error(
          `Could not reach server (curl exit ${r.code}${
            msg ? `: ${msg.slice(0, 180)}` : ""
          })`,
        );
      }

      const idx = r.out.lastIndexOf(HTTP_MARKER);
      if (idx < 0) throw new Error("Unexpected response from server");
      const rawBody = r.out.slice(0, idx);
      const status = Number.parseInt(
        r.out.slice(idx + HTTP_MARKER.length).trim(),
        10,
      );
      if (!Number.isFinite(status) || status < 200 || status >= 300) {
        throw new Error(parseHttpError(status || 0, rawBody));
      }
      if (!rawBody.trim()) return undefined as T;
      return JSON.parse(rawBody) as T;
    } finally {
      try {
        unlinkPath(cfgPath);
      } catch { /* already gone */ }
      if (bodyPath) {
        try {
          unlinkPath(bodyPath);
        } catch { /* already gone */ }
      }
    }
  }

  session(serverUrl?: string): RmdSessionStatus {
    const s = this.#server(serverUrl);
    const cur = this.#sessions.get(s);
    return {
      serverUrl: s,
      signedIn: cur !== undefined,
      ...(cur ? { username: cur.username } : {}),
    };
  }

  async login(args: {
    serverUrl?: string;
    username: string;
    password: string;
  }): Promise<RmdSessionStatus> {
    const serverUrl = this.#server(args.serverUrl);
    const username = args.username.trim();
    if (!username || !args.password) {
      throw new Error("Username and password are required");
    }
    const res = await this.#requestJson<
      { session?: string; username?: string }
    >(
      {
        method: "POST",
        url: `${serverUrl}/api/login`,
        body: { username, password: args.password },
      },
    );
    if (!res?.session) {
      throw new Error("Server did not return a session token");
    }
    const resolvedUser = res.username?.trim() || username;
    this.#sessions.set(serverUrl, {
      token: res.session,
      username: resolvedUser,
    });
    return { serverUrl, signedIn: true, username: resolvedUser };
  }

  logout(serverUrl?: string): RmdSessionStatus {
    const s = this.#server(serverUrl);
    this.#sessions.delete(s);
    return { serverUrl: s, signedIn: false };
  }

  async devices(serverUrl?: string): Promise<RmdDevice[]> {
    const s = this.#server(serverUrl);
    const { token } = this.#requireSession(s);
    const res = await this.#requestJson<
      RmdDevice[] | { devices?: RmdDevice[] }
    >(
      {
        method: "GET",
        url: `${s}/api/devices`,
        token,
      },
    );
    return Array.isArray(res) ? res : (res?.devices ?? []);
  }

  async renameDevice(args: {
    serverUrl?: string;
    deviceId: string;
    name: string;
  }): Promise<void> {
    const s = this.#server(args.serverUrl);
    const { token } = this.#requireSession(s);
    await this.#requestJson({
      method: "PATCH",
      url: `${s}/api/devices/${encodeURIComponent(args.deviceId)}`,
      token,
      body: { name: args.name.trim() },
    });
  }

  async deleteDevice(args: {
    serverUrl?: string;
    deviceId: string;
  }): Promise<void> {
    const s = this.#server(args.serverUrl);
    const { token } = this.#requireSession(s);
    await this.#requestJson({
      method: "DELETE",
      url: `${s}/api/devices/${encodeURIComponent(args.deviceId)}`,
      token,
    });
  }

  async ice(serverUrl?: string): Promise<RmdIceResponse> {
    const s = this.#server(serverUrl);
    const { token } = this.#requireSession(s);
    const res = await this.#requestJson<RmdIceResponse>({
      method: "GET",
      url: `${s}/api/ice`,
      token,
    });
    return {
      ice_servers: Array.isArray(res?.ice_servers) ? res.ice_servers : [],
      ...(res?.relay ? { relay: res.relay } : {}),
    };
  }

  async wsTicket(serverUrl?: string): Promise<{ ticket: string }> {
    const s = this.#server(serverUrl);
    const { token } = this.#requireSession(s);
    const res = await this.#requestJson<{ ticket?: string }>({
      method: "GET",
      url: `${s}/api/ws-ticket`,
      token,
    });
    if (!res?.ticket) {
      throw new Error("Server did not issue a WebSocket signaling ticket");
    }
    return { ticket: res.ticket };
  }
}

let service: RmdService | undefined;

function requireService(): RmdService {
  if (!service) {
    service = new RmdService({ runner: helperRunner() });
  }
  return service;
}

const serverInput = objectSchema<{ serverUrl?: string }>((v, issues) => ({
  serverUrl: optStr(v, "serverUrl", issues, 512) ?? DEFAULT_RMD_SERVER,
}));

const loginInput = objectSchema<
  { serverUrl?: string; username: string; password: string }
>((v, issues) => ({
  serverUrl: optStr(v, "serverUrl", issues, 512) ?? DEFAULT_RMD_SERVER,
  username: str(v, "username", issues, 128),
  password: str(v, "password", issues, 1024),
}));

const renameInput = objectSchema<
  { serverUrl?: string; deviceId: string; name: string }
>((v, issues) => ({
  serverUrl: optStr(v, "serverUrl", issues, 512) ?? DEFAULT_RMD_SERVER,
  deviceId: str(v, "deviceId", issues, 128),
  name: str(v, "name", issues, 128),
}));

const deviceInput = objectSchema<{ serverUrl?: string; deviceId: string }>(
  (v, issues) => ({
    serverUrl: optStr(v, "serverUrl", issues, 512) ?? DEFAULT_RMD_SERVER,
    deviceId: str(v, "deviceId", issues, 128),
  }),
);

export default defineDesktopExtension({
  name: "rmd",
  setup: () => {
    service = new RmdService({ runner: helperRunner() });
  },
  methods: {
    rmdSession: {
      input: serverInput,
      handler: (args: unknown): Promise<RmdSessionStatus> =>
        Promise.resolve(
          requireService().session((args as { serverUrl?: string }).serverUrl),
        ),
    },
    rmdLogin: {
      input: loginInput,
      handler: (args: unknown): Promise<RmdSessionStatus> =>
        requireService().login(
          args as { serverUrl?: string; username: string; password: string },
        ),
    },
    rmdLogout: {
      input: serverInput,
      handler: (args: unknown): Promise<RmdSessionStatus> =>
        Promise.resolve(
          requireService().logout((args as { serverUrl?: string }).serverUrl),
        ),
    },
    rmdDevices: {
      input: serverInput,
      handler: (args: unknown): Promise<RmdDevice[]> =>
        requireService().devices((args as { serverUrl?: string }).serverUrl),
    },
    rmdRenameDevice: {
      input: renameInput,
      handler: (args: unknown): Promise<void> =>
        requireService().renameDevice(
          args as { serverUrl?: string; deviceId: string; name: string },
        ),
    },
    rmdDeleteDevice: {
      input: deviceInput,
      handler: (args: unknown): Promise<void> =>
        requireService().deleteDevice(
          args as { serverUrl?: string; deviceId: string },
        ),
    },
    rmdIce: {
      input: serverInput,
      handler: (args: unknown): Promise<RmdIceResponse> =>
        requireService().ice((args as { serverUrl?: string }).serverUrl),
    },
    rmdWsTicket: {
      input: serverInput,
      handler: (args: unknown): Promise<{ ticket: string }> =>
        requireService().wsTicket((args as { serverUrl?: string }).serverUrl),
    },
  },
});
