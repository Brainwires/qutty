// Demo ReachMyDevice backend for plain-browser development and E2E tests.

import {
  DEFAULT_RMD_SERVER,
  normalizeServerUrl,
  type RmdDevice,
  type RmdIceResponse,
  type RmdSessionStatus,
} from "./client.ts";

export interface RmdBackend {
  rmdSession(serverUrl?: string): Promise<RmdSessionStatus>;
  rmdLogin(
    args: { serverUrl?: string; username: string; password: string },
  ): Promise<RmdSessionStatus>;
  rmdLogout(serverUrl?: string): Promise<RmdSessionStatus>;
  rmdDevices(serverUrl?: string): Promise<RmdDevice[]>;
  rmdRenameDevice(
    args: { serverUrl?: string; deviceId: string; name: string },
  ): Promise<void>;
  rmdDeleteDevice(
    args: { serverUrl?: string; deviceId: string },
  ): Promise<void>;
  rmdIce(serverUrl?: string): Promise<RmdIceResponse>;
  rmdWsTicket(serverUrl?: string): Promise<{ ticket: string }>;
  rmdSaveHostPassword?(
    args: { serverUrl?: string; deviceId: string; password: string },
  ): Promise<void>;
  rmdGetHostPassword?(
    args: { serverUrl?: string; deviceId: string },
  ): Promise<string | null>;
  rmdClearHostPassword?(
    args: { serverUrl?: string; deviceId: string },
  ): Promise<void>;
}

const DEMO_DEVICES: RmdDevice[] = [
  {
    device_id: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    name: "studio-mac",
    public_key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    role: "host",
    created_at: 1730000000,
    last_seen: Math.floor(Date.now() / 1000) - 12,
    key_bound: true,
  },
  {
    device_id: "102030405060708090a0b0c0d0e0f001",
    name: "linux-workstation",
    public_key: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
    role: "host",
    created_at: 1731000000,
    last_seen: Math.floor(Date.now() / 1000) - 340,
    key_bound: true,
  },
];

export function createDemoRmd(): RmdBackend {
  const sessions = new Map<string, string>();
  const hostPasswords = new Map<string, string>();
  let devices = DEMO_DEVICES.map((d) => ({ ...d }));

  const norm = (raw?: string) =>
    normalizeServerUrl(raw ?? "") ?? DEFAULT_RMD_SERVER;

  return {
    rmdSession(serverUrl) {
      const s = norm(serverUrl);
      const username = sessions.get(s);
      return Promise.resolve({
        serverUrl: s,
        signedIn: username !== undefined,
        ...(username ? { username } : {}),
      });
    },
    rmdLogin({ serverUrl, username, password }) {
      const s = norm(serverUrl);
      if (!username.trim() || !password) {
        return Promise.reject(new Error("username and password required"));
      }
      sessions.set(s, username.trim());
      return Promise.resolve({
        serverUrl: s,
        signedIn: true,
        username: username.trim(),
      });
    },
    rmdLogout(serverUrl) {
      const s = norm(serverUrl);
      sessions.delete(s);
      return Promise.resolve({ serverUrl: s, signedIn: false });
    },
    rmdDevices(serverUrl) {
      const s = norm(serverUrl);
      if (!sessions.has(s)) {
        return Promise.reject(new Error("not signed in"));
      }
      return Promise.resolve(devices.map((d) => ({ ...d })));
    },
    rmdRenameDevice({ serverUrl, deviceId, name }) {
      const s = norm(serverUrl);
      if (!sessions.has(s)) {
        return Promise.reject(new Error("not signed in"));
      }
      devices = devices.map((d) =>
        d.device_id === deviceId ? { ...d, name: name.trim() || d.name } : d
      );
      return Promise.resolve();
    },
    rmdDeleteDevice({ serverUrl, deviceId }) {
      const s = norm(serverUrl);
      if (!sessions.has(s)) {
        return Promise.reject(new Error("not signed in"));
      }
      devices = devices.filter((d) => d.device_id !== deviceId);
      return Promise.resolve();
    },
    rmdIce(serverUrl) {
      const s = norm(serverUrl);
      if (!sessions.has(s)) {
        return Promise.reject(new Error("not signed in"));
      }
      return Promise.resolve({
        ice_servers: [{ urls: "stun:stun.l.google.com:19302" }],
        relay: { allowed: true },
      });
    },
    rmdWsTicket(serverUrl) {
      const s = norm(serverUrl);
      if (!sessions.has(s)) {
        return Promise.reject(new Error("not signed in"));
      }
      return Promise.resolve({ ticket: "demo-ws-ticket" });
    },
    rmdSaveHostPassword({ serverUrl, deviceId, password }) {
      hostPasswords.set(`${norm(serverUrl)}:${deviceId}`, password);
      return Promise.resolve();
    },
    rmdGetHostPassword({ serverUrl, deviceId }) {
      return Promise.resolve(
        hostPasswords.get(`${norm(serverUrl)}:${deviceId}`) ?? null,
      );
    },
    rmdClearHostPassword({ serverUrl, deviceId }) {
      hostPasswords.delete(`${norm(serverUrl)}:${deviceId}`);
      return Promise.resolve();
    },
  };
}
