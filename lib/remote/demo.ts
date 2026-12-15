// Demo VNC + Windows Remote Desktop (RDP) backend for plain-browser dev & E2E tests.

import {
  type DetectedRemoteClients,
  type RdpConnection,
  type RdpTile,
  type RemoteConnectionsFile,
  sanitizeRdpConnection,
  sanitizeVncConnection,
  type VncConnection,
} from "./store.ts";
import { RDP_PROTO_HYBRID, type RdpProbeResult } from "./rdp-protocol.ts";

export interface VncStreamEvent {
  sessionId: string;
  kind: "data" | "close" | "error";
  dataBase64?: string;
  message?: string;
}

export interface RemoteBackend {
  remoteList(): Promise<RemoteConnectionsFile>;
  remoteClients(): Promise<DetectedRemoteClients>;
  remoteSaveVnc(
    conn: VncConnection,
    password?: string,
  ): Promise<VncConnection>;
  remoteDeleteVnc(id: string): Promise<void>;
  remoteSaveRdp(
    conn: RdpConnection,
    password?: string,
  ): Promise<RdpConnection>;
  remoteDeleteRdp(id: string): Promise<void>;
  remoteLaunchRdp(id: string): Promise<{ launcher: string }>;
  remoteLaunchVncExternal(args: {
    host: string;
    port: number;
    username?: string;
  }): Promise<void>;
  remoteVncConnect(args: {
    host: string;
    port: number;
    connectionId?: string;
    tls?: boolean;
  }): Promise<{ sessionId: string; hasSavedPassword: boolean }>;
  remoteVncStartTls(sessionId: string, host: string): Promise<{ ok: boolean }>;
  remoteVncSend(sessionId: string, dataBase64: string): Promise<void>;
  remoteVncDisconnect(sessionId: string): Promise<void>;
  remoteVncSavedPassword(connectionId: string): Promise<{ password?: string }>;
  remoteVncSavePassword(connectionId: string, password: string): Promise<void>;
  remoteRdpProbe(args: {
    host: string;
    port: number;
    username?: string;
    connectionId?: string;
  }): Promise<RdpProbeResult>;
  remoteRdpSavePassword(connectionId: string, password: string): Promise<void>;
  remoteRdpLaunchTile(tile: RdpTile): Promise<{ launcher: string }>;
  onRemoteVnc(cb: (ev: VncStreamEvent) => void): () => void;
}

export function createDemoRemote(): RemoteBackend {
  let vnc: VncConnection[] = [
    {
      id: "vnc-demo-1",
      name: "Lab Mac Mini (Screen Sharing)",
      host: "192.168.1.42",
      port: 5900,
      viewOnly: false,
      shared: true,
      hasPassword: true,
    },
  ];
  let rdp: RdpConnection[] = [
    {
      id: "rdp-demo-1",
      name: "Windows Build PC",
      host: "win-build.local",
      port: 3389,
      username: "builder",
      width: 1920,
      height: 1080,
      fullscreen: false,
      clipboard: true,
      driveRedirect: false,
      ignoreCert: false,
      hasPassword: true,
    },
  ];
  const passwords = new Map<string, string>([
    ["vnc:vnc-demo-1", "demo"],
    ["rdp:rdp-demo-1", "demo"],
  ]);
  const listeners = new Set<(ev: VncStreamEvent) => void>();
  let seq = 0;

  return {
    remoteList: () =>
      Promise.resolve({
        version: 1,
        vnc: vnc.map((c) => ({ ...c })),
        rdp: rdp.map((c) => ({ ...c })),
      }),
    remoteClients: () =>
      Promise.resolve({
        os: "darwin",
        rdp: ["Windows App"],
        vnc: ["Built-in RFB 3.8", "Screen Sharing"],
      }),
    remoteSaveVnc(conn, password) {
      const clean = sanitizeVncConnection(conn);
      if (!clean) return Promise.reject(new Error("Invalid VNC connection"));
      if (password !== undefined) {
        if (password) passwords.set(`vnc:${clean.id}`, password);
        else passwords.delete(`vnc:${clean.id}`);
      }
      const next: VncConnection = {
        ...clean,
        hasPassword: passwords.has(`vnc:${clean.id}`),
      };
      vnc = [...vnc.filter((c) => c.id !== next.id), next];
      return Promise.resolve(next);
    },
    remoteDeleteVnc(id) {
      vnc = vnc.filter((c) => c.id !== id);
      passwords.delete(`vnc:${id}`);
      return Promise.resolve();
    },
    remoteSaveRdp(conn, password) {
      const clean = sanitizeRdpConnection(conn);
      if (!clean) return Promise.reject(new Error("Invalid RDP connection"));
      if (password !== undefined) {
        if (password) passwords.set(`rdp:${clean.id}`, password);
        else passwords.delete(`rdp:${clean.id}`);
      }
      const next: RdpConnection = {
        ...clean,
        hasPassword: passwords.has(`rdp:${clean.id}`),
      };
      rdp = [...rdp.filter((c) => c.id !== next.id), next];
      return Promise.resolve(next);
    },
    remoteDeleteRdp(id) {
      rdp = rdp.filter((c) => c.id !== id);
      passwords.delete(`rdp:${id}`);
      return Promise.resolve();
    },
    remoteLaunchRdp(id) {
      const found = rdp.find((c) => c.id === id);
      if (!found) return Promise.reject(new Error("RDP connection not found"));
      return Promise.resolve({ launcher: "demo-rdp" });
    },
    remoteLaunchVncExternal: () => Promise.resolve(),
    remoteVncConnect({ connectionId }) {
      const sessionId = `demo-vnc-${++seq}`;
      const hasSavedPassword = Boolean(
        connectionId && passwords.has(`vnc:${connectionId}`),
      );
      setTimeout(() => {
        for (const cb of listeners) {
          cb({
            sessionId,
            kind: "error",
            message:
              "Demo mode: connect from the desktop app to reach real TCP VNC servers",
          });
        }
      }, 20);
      return Promise.resolve({ sessionId, hasSavedPassword });
    },
    remoteVncStartTls: () => Promise.resolve({ ok: true }),
    remoteVncSend: () => Promise.resolve(),
    remoteVncDisconnect: () => Promise.resolve(),
    remoteVncSavedPassword(connectionId) {
      return Promise.resolve({
        password: passwords.get(`vnc:${connectionId}`),
      });
    },
    remoteVncSavePassword(connectionId, password) {
      if (password) passwords.set(`vnc:${connectionId}`, password);
      else passwords.delete(`vnc:${connectionId}`);
      return Promise.resolve();
    },
    remoteRdpProbe({ connectionId }) {
      return Promise.resolve({
        reachable: true,
        rttMs: 12,
        negotiation: {
          ok: true,
          selectedProtocol: RDP_PROTO_HYBRID,
          protocolName: "CredSSP / NLA (TLS)",
          flags: 0,
        },
        hasSavedPassword: Boolean(
          connectionId && passwords.has(`rdp:${connectionId}`),
        ),
        detectedClients: ["Windows App", "xfreerdp3"],
      });
    },
    remoteRdpSavePassword(connectionId, password) {
      if (password) passwords.set(`rdp:${connectionId}`, password);
      else passwords.delete(`rdp:${connectionId}`);
      return Promise.resolve();
    },
    remoteRdpLaunchTile: () => Promise.resolve({ launcher: "demo-rdp" }),
    onRemoteVnc(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
