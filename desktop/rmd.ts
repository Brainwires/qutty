// Built-in ReachMyDevice desktop extension (`rmd`).
//
// Talks to `https://app.reachmy.dev` (or any user-configured self-hosted rendezvous server)
// over `curl` via `helperRunner()` — the same pattern as `desktop/ollama.ts` so the packaged app
// needs no `--allow-net` permission and the UI page hits zero browser CORS restrictions.
//
// Secrets (account passwords during login, opaque session bearer tokens afterwards, and optional
// saved host connection passwords) are passed to `curl` via a temporary `0600` config/body file
// deleted in `finally`, so credentials never appear in process `argv` (`ps`). Opaque session tokens
// and optional host connection passwords are persisted exclusively in the OS keychain
// (`ctx.secureStore`) so signing into `reachmy.dev` survives Qutty restarts.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, optStr, str } from "./schema.ts";
import { type CommandRunner, helperRunner } from "./ollama.ts";
import { findProgram } from "./run-command.ts";
import { writeFileAtomic } from "./libc.ts";
import { privateUserDir, unlinkPath } from "./hub-socket.ts";
import { joinLike } from "../lib/os-path.ts";
import {
  DEFAULT_RMD_SERVER,
  normalizeServerUrl,
  type RmdDevice,
  type RmdIceResponse,
  type RmdSessionStatus,
} from "../lib/rmd/client.ts";

const REQUEST_TIMEOUT_MS = 20_000;
const HTTP_MARKER = "\n__QUTTY_HTTP_STATUS__:";
/** Strict bearer session token charset (no whitespace, quotes, or newlines). */
const SESSION_TOKEN_RE = /^[A-Za-z0-9._~+/=-]{1,1024}$/;
const enc = new TextEncoder();

interface StoredSession {
  token: string;
  username: string;
}

interface SecretBag {
  get(key: string): Promise<string | null | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const sessionKey = (serverUrl: string) => `rmd:session:${serverUrl}`;
const hostPwKey = (serverUrl: string, hostId: string) =>
  `rmd:hostpw:${serverUrl}:${hostId}`;

function curlQuote(value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(
      "curl config value must not contain newlines or NUL bytes",
    );
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" ||
    hostname === "::1" || hostname === "[::1]";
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
  #tempDir: string | undefined;
  #secrets: SecretBag | undefined;
  #sessions = new Map<string, StoredSession>();
  #seq = 0;

  constructor(opts: {
    runner: CommandRunner;
    find?: (name: string) => Promise<string | undefined>;
    tempDir?: string;
    secrets?: SecretBag;
  }) {
    this.#runner = opts.runner;
    this.#find = opts.find ?? ((name) => findProgram(name));
    this.#tempDir = opts.tempDir;
    this.#secrets = opts.secrets;
  }

  async #resolveTempDir(): Promise<string> {
    if (this.#tempDir) return this.#tempDir;
    this.#tempDir = await privateUserDir();
    return this.#tempDir;
  }

  async #loadSession(serverUrl: string): Promise<StoredSession | undefined> {
    const cached = this.#sessions.get(serverUrl);
    if (cached) return cached;
    if (!this.#secrets) return undefined;
    try {
      const raw = await this.#secrets.get(sessionKey(serverUrl));
      if (!raw) return undefined;
      const parsed = JSON.parse(raw) as Partial<StoredSession>;
      if (
        typeof parsed.token === "string" &&
        SESSION_TOKEN_RE.test(parsed.token) &&
        typeof parsed.username === "string" && parsed.username
      ) {
        const s: StoredSession = {
          token: parsed.token,
          username: parsed.username,
        };
        this.#sessions.set(serverUrl, s);
        return s;
      }
    } catch { /* corrupt or unavailable keychain entry */ }
    return undefined;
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

  async #requireSession(serverUrl: string): Promise<StoredSession> {
    const s = await this.#loadSession(serverUrl);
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

    if (opts.token !== undefined && !SESSION_TOKEN_RE.test(opts.token)) {
      throw new Error("Invalid session token");
    }

    const parsedUrl = new URL(opts.url);
    const proto = isLoopbackHost(parsedUrl.hostname) ? "=http,https" : "=https";

    const tempDir = await this.#resolveTempDir();
    const id = `${Deno.pid}-${Date.now()}-${++this.#seq}-${
      crypto.randomUUID().slice(0, 8)
    }`;
    const cfgPath = joinLike(tempDir, `qutty-rmd-${id}.cfg`);
    const bodyPath = opts.body !== undefined
      ? joinLike(tempDir, `qutty-rmd-${id}.json`)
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
          "--proto",
          proto,
          "--max-redirs",
          "0",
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

  async session(serverUrl?: string): Promise<RmdSessionStatus> {
    const s = this.#server(serverUrl);
    const cur = await this.#loadSession(s);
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
    if (!SESSION_TOKEN_RE.test(res.session)) {
      throw new Error("Server returned an invalid session token");
    }
    const resolvedUser = res.username?.trim() || username;
    const stored: StoredSession = {
      token: res.session,
      username: resolvedUser,
    };
    this.#sessions.set(serverUrl, stored);
    await this.#secrets?.set(sessionKey(serverUrl), JSON.stringify(stored))
      .catch(() => {});
    return { serverUrl, signedIn: true, username: resolvedUser };
  }

  async logout(serverUrl?: string): Promise<RmdSessionStatus> {
    const s = this.#server(serverUrl);
    this.#sessions.delete(s);
    await this.#secrets?.delete(sessionKey(s)).catch(() => {});
    return { serverUrl: s, signedIn: false };
  }

  async saveHostPassword(args: {
    serverUrl?: string;
    deviceId: string;
    password: string;
  }): Promise<void> {
    const s = this.#server(args.serverUrl);
    if (!this.#secrets || !args.password) return;
    await this.#secrets.set(hostPwKey(s, args.deviceId), args.password);
  }

  async getHostPassword(args: {
    serverUrl?: string;
    deviceId: string;
  }): Promise<string | null> {
    const s = this.#server(args.serverUrl);
    if (!this.#secrets) return null;
    try {
      return (await this.#secrets.get(hostPwKey(s, args.deviceId))) ?? null;
    } catch {
      return null;
    }
  }

  async clearHostPassword(args: {
    serverUrl?: string;
    deviceId: string;
  }): Promise<void> {
    const s = this.#server(args.serverUrl);
    await this.#secrets?.delete(hostPwKey(s, args.deviceId)).catch(() => {});
  }

  async devices(serverUrl?: string): Promise<RmdDevice[]> {
    const s = this.#server(serverUrl);
    const { token } = await this.#requireSession(s);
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
    const { token } = await this.#requireSession(s);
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
    const { token } = await this.#requireSession(s);
    await this.#requestJson({
      method: "DELETE",
      url: `${s}/api/devices/${encodeURIComponent(args.deviceId)}`,
      token,
    });
  }

  async ice(serverUrl?: string): Promise<RmdIceResponse> {
    const s = this.#server(serverUrl);
    const { token } = await this.#requireSession(s);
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
    const { token } = await this.#requireSession(s);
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

const hostPwInput = objectSchema<
  { serverUrl?: string; deviceId: string; password: string }
>((v, issues) => ({
  serverUrl: optStr(v, "serverUrl", issues, 512) ?? DEFAULT_RMD_SERVER,
  deviceId: str(v, "deviceId", issues, 128),
  password: str(v, "password", issues, 1024),
}));

export default defineDesktopExtension({
  name: "rmd",
  setup: (ctx) => {
    service = new RmdService({
      runner: helperRunner(),
      secrets: ctx?.secureStore,
    });
  },
  methods: {
    rmdSession: {
      input: serverInput,
      handler: (args: unknown): Promise<RmdSessionStatus> =>
        requireService().session((args as { serverUrl?: string }).serverUrl),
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
        requireService().logout((args as { serverUrl?: string }).serverUrl),
    },
    rmdSaveHostPassword: {
      input: hostPwInput,
      handler: (args: unknown): Promise<void> =>
        requireService().saveHostPassword(
          args as { serverUrl?: string; deviceId: string; password: string },
        ),
    },
    rmdGetHostPassword: {
      input: deviceInput,
      handler: (args: unknown): Promise<string | null> =>
        requireService().getHostPassword(
          args as { serverUrl?: string; deviceId: string },
        ),
    },
    rmdClearHostPassword: {
      input: deviceInput,
      handler: (args: unknown): Promise<void> =>
        requireService().clearHostPassword(
          args as { serverUrl?: string; deviceId: string },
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
