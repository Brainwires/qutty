// VNC (all RFB servers) + Windows Remote Desktop (RDP) desktop extension (`remote`).
//
// - Persists saved VNC and RDP connections in `<appSupportDir>/remote-connections.json` via libc.
// - Stores optional VNC/RDP passwords exclusively in the OS secure store (`ctx.secureStore`).
// - Bridges binary TCP VNC (`host:port`) sessions for the built-in RFB 3.8 viewer tile via
//   `desktop/tcp-client.ts` (zero `--allow-net` needed).
// - Launches native RDP clients across Windows (`mstsc.exe`), macOS (`Windows App` / `FreeRDP`),
//   and Linux (`xfreerdp3` / `xfreerdp` / `wlfreerdp` / `remmina`) as well as external `vnc://`.

import { defineDesktopExtension } from "denext/desktop";
import { emptyInput, objectSchema, optInt, optStr, str } from "./schema.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { unlinkPath } from "./hub-socket.ts";
import { type CommandRunner, helperRunner } from "./ollama.ts";
import { findProgram } from "./run-command.ts";
import { type HostOs, hostOs, tempDir } from "./os/env.ts";
import { shellOpen } from "./os/win32.ts";
import { connectRawTcp, type RawTcpConn } from "./tcp-client.ts";
import {
  type DetectedRemoteClients,
  type RdpConnection,
  type RdpTile,
  type RemoteConnectionsFile,
  sanitizeConnectionsFile,
  sanitizeRdpConnection,
  sanitizeRdpTile,
  sanitizeVncConnection,
  type VncConnection,
  vncExternalUrl,
} from "../lib/remote/store.ts";
import { freerdpArgv, generateRdpFile } from "../lib/remote/rdp.ts";
import {
  buildRdpConnectionRequest,
  parseRdpConnectionConfirm,
  type RdpProbeResult,
} from "../lib/remote/rdp-protocol.ts";
import type { VncStreamEvent } from "../lib/remote/demo.ts";

const enc = new TextEncoder();

interface SecretBag {
  get(key: string): Promise<string | null | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function pathExists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

export class RemoteService {
  #filePath: string;
  #dir: string;
  #runner: CommandRunner;
  #find: (name: string) => Promise<string | undefined>;
  #os: HostOs;
  #secrets: SecretBag | undefined;
  #connectTcp: (
    host: string,
    port: number,
    opts?: { preferTlsCapable?: boolean },
  ) => Promise<RawTcpConn>;
  #emit: (ev: VncStreamEvent) => void;
  #sessions = new Map<string, { conn: RawTcpConn; upgrading: boolean }>();
  #seq = 0;

  constructor(opts: {
    dir: string;
    runner: CommandRunner;
    find?: (name: string) => Promise<string | undefined>;
    os?: HostOs;
    secrets?: SecretBag;
    connectTcp?: (
      host: string,
      port: number,
      opts?: { preferTlsCapable?: boolean },
    ) => Promise<RawTcpConn>;
    emit: (ev: VncStreamEvent) => void;
  }) {
    this.#dir = opts.dir.replace(/[\\/]+$/, "");
    this.#filePath = `${this.#dir}/remote-connections.json`;
    this.#runner = opts.runner;
    this.#find = opts.find ?? ((name) => findProgram(name));
    this.#os = opts.os ?? hostOs;
    this.#secrets = opts.secrets;
    this.#connectTcp = opts.connectTcp ?? connectRawTcp;
    this.#emit = opts.emit;
  }

  #read(): RemoteConnectionsFile {
    try {
      const txt = Deno.readTextFileSync(this.#filePath);
      return sanitizeConnectionsFile(JSON.parse(txt));
    } catch {
      return { version: 1, vnc: [], rdp: [] };
    }
  }

  #write(data: RemoteConnectionsFile): void {
    ensureDir(this.#dir, 0o700);
    writeFileAtomic(
      this.#filePath,
      enc.encode(`${JSON.stringify(data, null, 2)}\n`),
      0o600,
    );
  }

  list(): RemoteConnectionsFile {
    return this.#read();
  }

  async clients(): Promise<DetectedRemoteClients> {
    const rdp: string[] = [];
    const vnc: string[] = ["Built-in RFB 3.8 (Tight/ZRLE/TLS)"];
    if (this.#os === "darwin") {
      vnc.push("macOS Screen Sharing");
      if (pathExists("/Applications/Windows App.app")) rdp.push("Windows App");
      else if (pathExists("/Applications/Microsoft Remote Desktop.app")) {
        rdp.push("Microsoft Remote Desktop");
      }
      for (const bin of ["xfreerdp3", "xfreerdp", "sdl-freerdp"]) {
        if (await this.#find(bin)) {
          rdp.push(bin);
          break;
        }
      }
    } else if (this.#os === "windows") {
      rdp.push("mstsc.exe");
      if (await this.#find("vncviewer")) vnc.push("vncviewer");
    } else {
      for (const bin of ["xfreerdp3", "xfreerdp", "wlfreerdp", "sdl-freerdp"]) {
        if (await this.#find(bin)) rdp.push(bin);
      }
      if (await this.#find("remmina")) rdp.push("remmina");
      if (await this.#find("vncviewer")) vnc.push("vncviewer");
    }
    return { os: this.#os, rdp, vnc };
  }

  async saveVnc(
    raw: VncConnection,
    password?: string,
  ): Promise<VncConnection> {
    const clean = sanitizeVncConnection(raw);
    if (!clean) throw new Error("Invalid VNC connection settings");
    const cur = this.#read();
    const existing = cur.vnc.find((c) => c.id === clean.id);
    let hasPassword = existing?.hasPassword === true;
    if (password !== undefined && this.#secrets) {
      if (password.length > 0) {
        await this.#secrets.set(`vnc:${clean.id}`, password);
        hasPassword = true;
      } else {
        await this.#secrets.delete(`vnc:${clean.id}`);
        hasPassword = false;
      }
    }
    const next: VncConnection = {
      ...clean,
      ...(hasPassword ? { hasPassword: true } : {}),
    };
    cur.vnc = [...cur.vnc.filter((c) => c.id !== next.id), next];
    this.#write(cur);
    return next;
  }

  async deleteVnc(id: string): Promise<void> {
    const cur = this.#read();
    cur.vnc = cur.vnc.filter((c) => c.id !== id);
    this.#write(cur);
    await this.#secrets?.delete(`vnc:${id}`).catch(() => {});
  }

  async saveRdp(
    raw: RdpConnection,
    password?: string,
  ): Promise<RdpConnection> {
    const clean = sanitizeRdpConnection(raw);
    if (!clean) throw new Error("Invalid RDP connection settings");
    const cur = this.#read();
    const existing = cur.rdp.find((c) => c.id === clean.id);
    let hasPassword = existing?.hasPassword === true;
    if (password !== undefined && this.#secrets) {
      if (password.length > 0) {
        await this.#secrets.set(`rdp:${clean.id}`, password);
        hasPassword = true;
      } else {
        await this.#secrets.delete(`rdp:${clean.id}`);
        hasPassword = false;
      }
    }
    const next: RdpConnection = {
      ...clean,
      ...(hasPassword ? { hasPassword: true } : {}),
    };
    cur.rdp = [...cur.rdp.filter((c) => c.id !== next.id), next];
    this.#write(cur);
    return next;
  }

  async deleteRdp(id: string): Promise<void> {
    const cur = this.#read();
    cur.rdp = cur.rdp.filter((c) => c.id !== id);
    this.#write(cur);
    await this.#secrets?.delete(`rdp:${id}`).catch(() => {});
  }

  async vncSavedPassword(connectionId: string): Promise<{ password?: string }> {
    const pw = await this.#secrets?.get(`vnc:${connectionId}`).catch(() =>
      undefined
    );
    return pw ? { password: pw } : {};
  }

  async vncSavePassword(
    connectionId: string,
    password: string,
  ): Promise<void> {
    if (!this.#secrets) return;
    if (password.length > 0) {
      await this.#secrets.set(`vnc:${connectionId}`, password);
    } else {
      await this.#secrets.delete(`vnc:${connectionId}`);
    }
    const cur = this.#read();
    const entry = cur.vnc.find((c) => c.id === connectionId);
    if (entry) {
      if (password.length > 0) entry.hasPassword = true;
      else delete entry.hasPassword;
      this.#write(cur);
    }
  }

  async rdpSavePassword(
    connectionId: string,
    password: string,
  ): Promise<void> {
    if (!this.#secrets) return;
    if (password.length > 0) {
      await this.#secrets.set(`rdp:${connectionId}`, password);
    } else {
      await this.#secrets.delete(`rdp:${connectionId}`);
    }
    const cur = this.#read();
    const entry = cur.rdp.find((c) => c.id === connectionId);
    if (entry) {
      if (password.length > 0) entry.hasPassword = true;
      else delete entry.hasPassword;
      this.#write(cur);
    }
  }

  /**
   * Perform a live MS-RDPBCGR TPKT / X.224 Connection Request handshake probe to discover
   * reachability, RTT, and negotiated security protocol (CredSSP/NLA, TLS, or Standard RDP).
   */
  async rdpProbe(args: {
    host: string;
    port: number;
    username?: string;
    connectionId?: string;
  }): Promise<RdpProbeResult> {
    const t0 = Date.now();
    const [det, savedPw] = await Promise.all([
      this.clients(),
      args.connectionId
        ? this.#secrets?.get(`rdp:${args.connectionId}`).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    const hasSavedPassword = Boolean(savedPw);

    let conn: RawTcpConn | undefined;
    try {
      conn = await this.#connectTcp(args.host, args.port);
      const req = buildRdpConnectionRequest({
        ...(args.username ? { username: args.username } : {}),
      });
      await conn.write(req);

      let buf = new Uint8Array(0);
      let negotiation = undefined;
      for (let i = 0; i < 8; i++) {
        const chunk = await conn.read();
        if (!chunk || chunk.length === 0) break;
        const next = new Uint8Array(buf.length + chunk.length);
        next.set(buf, 0);
        next.set(chunk, buf.length);
        buf = next;
        negotiation = parseRdpConnectionConfirm(buf);
        if (negotiation) break;
      }
      const rttMs = Math.max(1, Date.now() - t0);
      if (!negotiation) {
        return {
          reachable: true,
          rttMs,
          hasSavedPassword,
          detectedClients: det.rdp,
          error:
            "Connected on TCP, but server did not return an X.224 RDP Confirm PDU",
        };
      }
      return {
        reachable: true,
        rttMs,
        negotiation,
        hasSavedPassword,
        detectedClients: det.rdp,
        ...(negotiation.ok ? {} : { error: negotiation.failureReason }),
      };
    } catch (e) {
      return {
        reachable: false,
        rttMs: Math.max(1, Date.now() - t0),
        hasSavedPassword,
        detectedClients: det.rdp,
        error: e instanceof Error ? e.message : String(e),
      };
    } finally {
      conn?.close();
    }
  }

  async launchRdpTile(rawTile: RdpTile): Promise<{ launcher: string }> {
    const tile = sanitizeRdpTile(rawTile);
    if (!tile) throw new Error("Invalid RDP tile settings");
    const conn: RdpConnection = {
      id: tile.connectionId ?? `adhoc-${Date.now()}`,
      name: tile.name,
      host: tile.host,
      port: tile.port,
      ...(tile.username ? { username: tile.username } : {}),
      ...(tile.domain ? { domain: tile.domain } : {}),
      width: tile.width,
      height: tile.height,
      fullscreen: tile.fullscreen,
      clipboard: tile.clipboard,
      driveRedirect: tile.driveRedirect,
      ...(tile.gateway ? { gateway: tile.gateway } : {}),
      ...(tile.webUrl ? { webUrl: tile.webUrl } : {}),
      ignoreCert: tile.ignoreCert,
    };
    if (tile.connectionId) {
      const cur = this.#read();
      const saved = cur.rdp.find((c) => c.id === tile.connectionId);
      if (saved) {
        saved.lastConnectedAt = Date.now();
        this.#write(cur);
      }
    }
    return await this.#launchRdpConn(conn);
  }

  async launchRdp(id: string): Promise<{ launcher: string }> {
    const cur = this.#read();
    const conn = cur.rdp.find((c) => c.id === id);
    if (!conn) throw new Error("RDP connection not found");

    // Update lastConnectedAt
    conn.lastConnectedAt = Date.now();
    this.#write(cur);

    return await this.#launchRdpConn(conn);
  }

  async #launchRdpConn(conn: RdpConnection): Promise<{ launcher: string }> {
    const rdpText = generateRdpFile(conn);
    const tmp = tempDir().replace(/[\\/]+$/, "");
    const rdpPath = `${tmp}/qutty-rdp-${Deno.pid}-${++this.#seq}.rdp`;

    if (this.#os === "windows") {
      writeFileAtomic(rdpPath, enc.encode(rdpText), 0o600);
      setTimeout(() => {
        try {
          unlinkPath(rdpPath);
        } catch { /* cleaned */ }
      }, 30_000);
      shellOpen(rdpPath);
      return { launcher: "mstsc.exe" };
    }

    if (this.#os === "darwin") {
      const hasWinApp = pathExists("/Applications/Windows App.app") ||
        pathExists("/Applications/Microsoft Remote Desktop.app");
      if (hasWinApp) {
        writeFileAtomic(rdpPath, enc.encode(rdpText), 0o600);
        setTimeout(() => {
          try {
            unlinkPath(rdpPath);
          } catch { /* cleaned */ }
        }, 30_000);
        const r = await this.#runner.run("/usr/bin/open", [rdpPath], {
          timeoutMs: 15_000,
        });
        if (r.code !== 0) {
          throw new Error(`Could not launch Windows App (exit ${r.code})`);
        }
        return { launcher: "Windows App" };
      }
      for (const bin of ["xfreerdp3", "xfreerdp", "sdl-freerdp"]) {
        const prog = await this.#find(bin);
        if (prog) {
          void this.#runner.run(prog, freerdpArgv(conn), {
            timeoutMs: 3_600_000,
          }).catch(() => {});
          return { launcher: bin };
        }
      }
      // Fallback: still open .rdp via macOS default handler (shows helpful OS app dialog if none)
      writeFileAtomic(rdpPath, enc.encode(rdpText), 0o600);
      setTimeout(() => {
        try {
          unlinkPath(rdpPath);
        } catch { /* cleaned */ }
      }, 30_000);
      const r = await this.#runner.run("/usr/bin/open", [rdpPath], {
        timeoutMs: 15_000,
      });
      if (r.code !== 0) {
        throw new Error(
          "No RDP client found. Install Microsoft Windows App (Mac App Store) or FreeRDP (`brew install freerdp`).",
        );
      }
      return { launcher: "open" };
    }

    // Linux: prefer FreeRDP, then Remmina, then xdg-open on `.rdp`
    for (const bin of ["xfreerdp3", "xfreerdp", "wlfreerdp", "sdl-freerdp"]) {
      const prog = await this.#find(bin);
      if (prog) {
        void this.#runner.run(prog, freerdpArgv(conn), {
          timeoutMs: 3_600_000,
        }).catch(() => {});
        return { launcher: bin };
      }
    }
    const remmina = await this.#find("remmina");
    if (remmina) {
      writeFileAtomic(rdpPath, enc.encode(rdpText), 0o600);
      setTimeout(() => {
        try {
          unlinkPath(rdpPath);
        } catch { /* cleaned */ }
      }, 30_000);
      void this.#runner.run(remmina, ["-c", rdpPath], { timeoutMs: 3_600_000 })
        .catch(() => {});
      return { launcher: "remmina" };
    }
    throw new Error(
      "No RDP client found. Install FreeRDP (`sudo apt install freerdp3-x11` or `freerdp2-x11`) or Remmina.",
    );
  }

  async launchVncExternal(args: {
    host: string;
    port: number;
    username?: string;
  }): Promise<void> {
    const url = vncExternalUrl(args);
    if (this.#os === "windows") {
      shellOpen(url);
      return;
    }
    if (this.#os === "darwin") {
      const r = await this.#runner.run("/usr/bin/open", [url], {
        timeoutMs: 15_000,
      });
      if (r.code !== 0) throw new Error(`open exited with ${r.code}`);
      return;
    }
    const vncviewer = await this.#find("vncviewer");
    if (vncviewer) {
      void this.#runner.run(vncviewer, [`${args.host}:${args.port}`], {
        timeoutMs: 3_600_000,
      }).catch(() => {});
      return;
    }
    const xdg = await this.#find("xdg-open");
    if (!xdg) {
      throw new Error("No external VNC viewer found (install vncviewer)");
    }
    await this.#runner.run(xdg, [url], { timeoutMs: 15_000 });
  }

  async vncConnect(args: {
    host: string;
    port: number;
    connectionId?: string;
    tls?: boolean;
  }): Promise<{ sessionId: string; hasSavedPassword: boolean }> {
    const conn = await this.#connectTcp(args.host, args.port, {
      preferTlsCapable: args.tls === true,
    });
    const sessionId = `vnc-${Date.now()}-${++this.#seq}`;
    const session = { conn, upgrading: false };
    this.#sessions.set(sessionId, session);

    let hasSavedPassword = false;
    try {
      if (args.connectionId) {
        const pw = await this.#secrets?.get(`vnc:${args.connectionId}`).catch(
          () => undefined,
        );
        if (this.#sessions.get(sessionId) !== session) {
          conn.close();
          throw new Error("VNC session disconnected");
        }
        hasSavedPassword = Boolean(pw);
        // Update lastConnectedAt
        const cur = this.#read();
        const entry = cur.vnc.find((c) => c.id === args.connectionId);
        if (entry) {
          entry.lastConnectedAt = Date.now();
          this.#write(cur);
        }
      }
    } catch (e) {
      if (this.#sessions.get(sessionId) === session) {
        this.#sessions.delete(sessionId);
      }
      conn.close();
      throw e;
    }

    if (this.#sessions.get(sessionId) !== session) {
      conn.close();
      throw new Error("VNC session disconnected");
    }

    this.#pumpVnc(sessionId, session, conn);
    return { sessionId, hasSavedPassword };
  }

  #pumpVnc(
    sessionId: string,
    session: { conn: RawTcpConn; upgrading: boolean },
    conn: RawTcpConn,
  ): void {
    // Pump incoming RFB bytes to the page as base64 chunks
    void (async () => {
      let handedOff = false;
      try {
        while (
          this.#sessions.get(sessionId) === session &&
          session.conn === conn &&
          !session.upgrading
        ) {
          const chunk = await conn.read();
          if (
            this.#sessions.get(sessionId) !== session ||
            session.conn !== conn ||
            session.upgrading
          ) {
            handedOff = session.upgrading || session.conn !== conn;
            break;
          }
          if (!chunk) break;
          this.#emit({
            sessionId,
            kind: "data",
            dataBase64: bytesToBase64(chunk),
          });
        }
        if (
          !handedOff &&
          this.#sessions.get(sessionId) === session &&
          session.conn === conn &&
          !session.upgrading
        ) {
          this.#sessions.delete(sessionId);
          this.#emit({ sessionId, kind: "close" });
        } else if (session.upgrading || session.conn !== conn) {
          handedOff = true;
        }
      } catch (e) {
        if (session.upgrading || session.conn !== conn) {
          handedOff = true;
        } else if (this.#sessions.get(sessionId) === session) {
          this.#sessions.delete(sessionId);
          this.#emit({
            sessionId,
            kind: "error",
            message: e instanceof Error ? e.message : String(e),
          });
        }
      } finally {
        if (!handedOff) {
          conn.close();
        }
      }
    })();
  }

  async vncStartTls(
    sessionId: string,
    host: string,
  ): Promise<{ ok: boolean }> {
    const session = this.#sessions.get(sessionId);
    if (!session) throw new Error("VNC session not found");
    if (session.upgrading) {
      throw new Error("VNC TLS upgrade already in progress");
    }
    const conn = session.conn;
    if (!conn.startTls) {
      throw new Error(
        "TLS upgrade requires a TLS-capable TCP socket (enable TLS on the connection or use wss:// WebSocket VNC)",
      );
    }
    // Pause the old pump loop synchronously so it never starts another read or closes `conn` mid-upgrade.
    session.upgrading = true;
    let tlsConn: RawTcpConn;
    try {
      tlsConn = await conn.startTls(host);
    } catch (e) {
      if (
        this.#sessions.get(sessionId) === session &&
        session.conn === conn
      ) {
        this.#sessions.delete(sessionId);
        conn.close();
      }
      throw e;
    }
    // Re-check session identity after await (vncDisconnect may have run mid-upgrade).
    if (
      this.#sessions.get(sessionId) !== session ||
      session.conn !== conn
    ) {
      tlsConn.close();
      throw new Error("VNC session disconnected during TLS upgrade");
    }
    session.conn = tlsConn;
    session.upgrading = false;
    this.#pumpVnc(sessionId, session, tlsConn);
    return { ok: true };
  }

  async vncSend(sessionId: string, dataBase64: string): Promise<void> {
    const session = this.#sessions.get(sessionId);
    if (!session || session.upgrading) return;
    await session.conn.write(base64ToBytes(dataBase64));
  }

  vncDisconnect(sessionId: string): void {
    const session = this.#sessions.get(sessionId);
    if (!session) return;
    this.#sessions.delete(sessionId);
    session.conn.close();
  }
}

let service: RemoteService | undefined;

function requireService(): RemoteService {
  if (!service) throw new Error("remote connections service not initialized");
  return service;
}

const idInput = objectSchema<{ id: string }>((v, issues) => ({
  id: str(v, "id", issues, 64),
}));

const saveVncInput = objectSchema<{ conn: VncConnection; password?: string }>(
  (v, issues) => ({
    conn: v.conn as VncConnection,
    ...(typeof v.password === "string" ? { password: v.password } : {}),
    ...(v.conn && typeof v.conn === "object" ? {} : (() => {
      issues.push({ message: "conn object required", path: ["conn"] });
      return {};
    })()),
  }),
);

const saveRdpInput = objectSchema<{ conn: RdpConnection; password?: string }>(
  (v, issues) => ({
    conn: v.conn as RdpConnection,
    ...(typeof v.password === "string" ? { password: v.password } : {}),
    ...(v.conn && typeof v.conn === "object" ? {} : (() => {
      issues.push({ message: "conn object required", path: ["conn"] });
      return {};
    })()),
  }),
);

const vncExtInput = objectSchema<
  { host: string; port: number; username?: string }
>((v, issues) => ({
  host: str(v, "host", issues, 253),
  port: optInt(v, "port", issues, 1, 65535) ?? 5900,
  username: optStr(v, "username", issues, 128),
}));

const vncConnectInput = objectSchema<
  { host: string; port: number; connectionId?: string; tls?: boolean }
>((v, issues) => ({
  host: str(v, "host", issues, 253),
  port: optInt(v, "port", issues, 1, 65535) ?? 5900,
  connectionId: optStr(v, "connectionId", issues, 64),
  ...(typeof v.tls === "boolean" ? { tls: v.tls } : {}),
}));

const vncStartTlsInput = objectSchema<{ sessionId: string; host: string }>(
  (v, issues) => ({
    sessionId: str(v, "sessionId", issues, 128),
    host: str(v, "host", issues, 253),
  }),
);

const savePwInput = objectSchema<{ connectionId: string; password: string }>(
  (v, issues) => ({
    connectionId: str(v, "connectionId", issues, 64),
    password: typeof v.password === "string"
      ? v.password.slice(0, 512)
      : (() => {
        issues.push({
          message: "password string required",
          path: ["password"],
        });
        return "";
      })(),
  }),
);

const rdpProbeInput = objectSchema<
  { host: string; port: number; username?: string; connectionId?: string }
>((v, issues) => ({
  host: str(v, "host", issues, 253),
  port: optInt(v, "port", issues, 1, 65535) ?? 3389,
  username: optStr(v, "username", issues, 128),
  connectionId: optStr(v, "connectionId", issues, 64),
}));

const launchRdpTileInput = objectSchema<{ tile: RdpTile }>((v, issues) => ({
  tile: v.tile as RdpTile,
  ...(v.tile && typeof v.tile === "object" ? {} : (() => {
    issues.push({ message: "tile object required", path: ["tile"] });
    return {};
  })()),
}));

const vncSendInput = objectSchema<{ sessionId: string; dataBase64: string }>(
  (v, issues) => ({
    sessionId: str(v, "sessionId", issues, 128),
    dataBase64: str(v, "dataBase64", issues, 2_000_000),
  }),
);

const vncSessionInput = objectSchema<{ sessionId: string }>((v, issues) => ({
  sessionId: str(v, "sessionId", issues, 128),
}));

const vncPwInput = objectSchema<{ connectionId: string }>((v, issues) => ({
  connectionId: str(v, "connectionId", issues, 64),
}));

export default defineDesktopExtension({
  name: "remote",
  events: ["vncData"],
  setup: (host) => {
    service = new RemoteService({
      dir: host.appSupportDir,
      runner: helperRunner(),
      secrets: host.secureStore,
      emit: (ev) => host.emit("vncData", ev),
    });
  },
  methods: {
    remoteList: {
      input: emptyInput,
      handler: (): Promise<RemoteConnectionsFile> =>
        Promise.resolve(requireService().list()),
    },
    remoteClients: {
      input: emptyInput,
      handler: (): Promise<DetectedRemoteClients> => requireService().clients(),
    },
    remoteSaveVnc: {
      input: saveVncInput,
      handler: (args: unknown): Promise<VncConnection> => {
        const a = args as { conn: VncConnection; password?: string };
        return requireService().saveVnc(a.conn, a.password);
      },
    },
    remoteDeleteVnc: {
      input: idInput,
      handler: (args: unknown): Promise<void> =>
        requireService().deleteVnc((args as { id: string }).id),
    },
    remoteSaveRdp: {
      input: saveRdpInput,
      handler: (args: unknown): Promise<RdpConnection> => {
        const a = args as { conn: RdpConnection; password?: string };
        return requireService().saveRdp(a.conn, a.password);
      },
    },
    remoteDeleteRdp: {
      input: idInput,
      handler: (args: unknown): Promise<void> =>
        requireService().deleteRdp((args as { id: string }).id),
    },
    remoteLaunchRdp: {
      input: idInput,
      handler: (args: unknown): Promise<{ launcher: string }> =>
        requireService().launchRdp((args as { id: string }).id),
    },
    remoteLaunchVncExternal: {
      input: vncExtInput,
      handler: (args: unknown): Promise<void> =>
        requireService().launchVncExternal(
          args as { host: string; port: number; username?: string },
        ),
    },
    remoteVncConnect: {
      input: vncConnectInput,
      handler: (
        args: unknown,
      ): Promise<{ sessionId: string; hasSavedPassword: boolean }> =>
        requireService().vncConnect(
          args as {
            host: string;
            port: number;
            connectionId?: string;
            tls?: boolean;
          },
        ),
    },
    remoteVncStartTls: {
      input: vncStartTlsInput,
      handler: (args: unknown): Promise<{ ok: boolean }> => {
        const a = args as { sessionId: string; host: string };
        return requireService().vncStartTls(a.sessionId, a.host);
      },
    },
    remoteVncSavePassword: {
      input: savePwInput,
      handler: (args: unknown): Promise<void> => {
        const a = args as { connectionId: string; password: string };
        return requireService().vncSavePassword(a.connectionId, a.password);
      },
    },
    remoteRdpProbe: {
      input: rdpProbeInput,
      handler: (args: unknown): Promise<RdpProbeResult> =>
        requireService().rdpProbe(
          args as {
            host: string;
            port: number;
            username?: string;
            connectionId?: string;
          },
        ),
    },
    remoteRdpSavePassword: {
      input: savePwInput,
      handler: (args: unknown): Promise<void> => {
        const a = args as { connectionId: string; password: string };
        return requireService().rdpSavePassword(a.connectionId, a.password);
      },
    },
    remoteRdpLaunchTile: {
      input: launchRdpTileInput,
      handler: (args: unknown): Promise<{ launcher: string }> =>
        requireService().launchRdpTile((args as { tile: RdpTile }).tile),
    },
    remoteVncSend: {
      input: vncSendInput,
      handler: (args: unknown): Promise<void> => {
        const a = args as { sessionId: string; dataBase64: string };
        return requireService().vncSend(a.sessionId, a.dataBase64);
      },
    },
    remoteVncDisconnect: {
      input: vncSessionInput,
      handler: (args: unknown): Promise<void> => {
        requireService().vncDisconnect(
          (args as { sessionId: string }).sessionId,
        );
        return Promise.resolve();
      },
    },
    remoteVncSavedPassword: {
      input: vncPwInput,
      handler: (args: unknown): Promise<{ password?: string }> =>
        requireService().vncSavedPassword(
          (args as { connectionId: string }).connectionId,
        ),
    },
  },
});
