// VNC & Windows Remote Desktop (RDP) Connection Managers dialog.
//
// Manages saved VNC connections (all RFB 3.3/3.7/3.8 servers: TigerVNC, TightVNC, RealVNC, Apple
// Screen Sharing, x11vnc, WayVNC, QEMU/KVM, websockify) and saved Windows Remote Desktop (RDP)
// connections with `.rdp` import/export, OS secure-store password storage, and one-click launch.

import { useCallback, useEffect, useState } from "denext";
import type { RemoteBackend } from "../lib/remote/demo.ts";
import {
  clampPort,
  type DetectedRemoteClients,
  parseVncQuickTarget,
  type RdpConnection,
  type RdpTile,
  type VncConnection,
  type VncTile,
} from "../lib/remote/store.ts";
import { generateRdpFile, parseRdpFile } from "../lib/remote/rdp.ts";
import { parseRdpQuickTarget } from "../lib/remote/rdp-protocol.ts";
import { Modal } from "./modal.tsx";

export type RemoteManagerTab = "vnc" | "rdp";

export interface RemoteConnectionsDialogProps {
  remote: RemoteBackend;
  initialTab?: RemoteManagerTab;
  onClose(): void;
  onConnectVnc(tile: VncTile): void;
  onConnectRdp?(tile: RdpTile): void;
  onOpenRmd(): void;
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${
    Math.random().toString(36).slice(2, 6)
  }`;
}

export function RemoteConnectionsDialog(props: RemoteConnectionsDialogProps) {
  const [tab, setTab] = useState<RemoteManagerTab>(props.initialTab ?? "vnc");
  const [vncList, setVncList] = useState<VncConnection[]>([]);
  const [rdpList, setRdpList] = useState<RdpConnection[]>([]);
  const [clients, setClients] = useState<DetectedRemoteClients | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [quickVnc, setQuickVnc] = useState("");
  const [quickRdp, setQuickRdp] = useState("");

  // VNC editor state
  const [vncForm, setVncForm] = useState<
    (Partial<VncConnection> & { password?: string }) | null
  >(null);

  // RDP editor state
  const [rdpForm, setRdpForm] = useState<
    (Partial<RdpConnection> & { password?: string }) | null
  >(null);

  const reload = useCallback(async () => {
    try {
      const [data, det] = await Promise.all([
        props.remote.remoteList(),
        props.remote.remoteClients(),
      ]);
      setVncList(data.vnc);
      setRdpList(data.rdp);
      setClients(det);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [props.remote]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const submitQuickVnc = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const parsed = parseVncQuickTarget(quickVnc);
    if (!parsed) {
      setError(
        "Enter a valid VNC target (e.g. host:5900, host:1, or wss://...)",
      );
      return;
    }
    props.onClose();
    props.onConnectVnc({
      name: parsed.wsUrl ?? `${parsed.host}:${parsed.port}`,
      host: parsed.host,
      port: parsed.port,
      ...(parsed.wsUrl ? { wsUrl: parsed.wsUrl } : {}),
    });
  };

  const submitQuickRdp = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const parsed = parseRdpQuickTarget(quickRdp);
    if (!parsed) {
      setError(
        "Enter a valid RDP target (e.g. win-box.local, 10.0.0.5:3389, or CORP\\admin@win-box.local)",
      );
      return;
    }
    props.onClose();
    props.onConnectRdp?.({
      name: parsed.port === 3389
        ? parsed.host
        : `${parsed.host}:${parsed.port}`,
      host: parsed.host,
      port: parsed.port,
      ...(parsed.username ? { username: parsed.username } : {}),
      ...(parsed.domain ? { domain: parsed.domain } : {}),
      width: 1920,
      height: 1080,
      fullscreen: false,
      clipboard: true,
      driveRedirect: false,
      ignoreCert: false,
    });
  };

  const saveVnc = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!vncForm) return;
    setError(null);
    try {
      const conn: VncConnection = {
        id: vncForm.id || newId("vnc"),
        name: (vncForm.name ?? "").trim() || (vncForm.host ?? "").trim() ||
          "VNC Host",
        host: (vncForm.host ?? "").trim(),
        port: clampPort(vncForm.port, 5900),
        ...(vncForm.wsUrl?.trim() ? { wsUrl: vncForm.wsUrl.trim() } : {}),
        ...(vncForm.username?.trim()
          ? { username: vncForm.username.trim() }
          : {}),
        viewOnly: vncForm.viewOnly === true,
        shared: vncForm.shared !== false,
        ...(vncForm.tls === true ? { tls: true } : {}),
        ...(vncForm.notes?.trim() ? { notes: vncForm.notes.trim() } : {}),
      };
      await props.remote.remoteSaveVnc(
        conn,
        vncForm.password !== undefined ? vncForm.password : undefined,
      );
      setVncForm(null);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const saveRdp = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!rdpForm) return;
    setError(null);
    try {
      const conn: RdpConnection = {
        id: rdpForm.id || newId("rdp"),
        name: (rdpForm.name ?? "").trim() || (rdpForm.host ?? "").trim() ||
          "Windows PC",
        host: (rdpForm.host ?? "").trim(),
        port: clampPort(rdpForm.port, 3389),
        ...(rdpForm.username?.trim()
          ? { username: rdpForm.username.trim() }
          : {}),
        ...(rdpForm.domain?.trim() ? { domain: rdpForm.domain.trim() } : {}),
        width: rdpForm.width ?? 1920,
        height: rdpForm.height ?? 1080,
        fullscreen: rdpForm.fullscreen === true,
        clipboard: rdpForm.clipboard !== false,
        driveRedirect: rdpForm.driveRedirect === true,
        ...(rdpForm.gateway?.trim() ? { gateway: rdpForm.gateway.trim() } : {}),
        ...(rdpForm.webUrl?.trim() ? { webUrl: rdpForm.webUrl.trim() } : {}),
        ignoreCert: rdpForm.ignoreCert === true,
        ...(rdpForm.notes?.trim() ? { notes: rdpForm.notes.trim() } : {}),
      };
      await props.remote.remoteSaveRdp(
        conn,
        rdpForm.password !== undefined ? rdpForm.password : undefined,
      );
      setRdpForm(null);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const importRdpFile = (e: { currentTarget: EventTarget | null }) => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    void file.text().then(async (text) => {
      const parsed = parseRdpFile(
        text,
        file.name.replace(/\.rdp$/i, ""),
      );
      if (!parsed) {
        setError("Could not parse .rdp file (missing 'full address:s:')");
        return;
      }
      await props.remote.remoteSaveRdp({ id: newId("rdp"), ...parsed });
      setNotice(`Imported ${parsed.name}`);
      await reload();
    });
  };

  const exportRdpFile = (conn: RdpConnection) => {
    const blob = new Blob([generateRdpFile(conn)], {
      type: "application/x-rdp",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${conn.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.rdp`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const launchRdp = async (conn: RdpConnection) => {
    setError(null);
    setNotice(null);
    try {
      const res = await props.remote.remoteLaunchRdp(conn.id);
      setNotice(`Launched ${conn.name} via ${res.launcher}`);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal
      label="VNC & Remote Desktop Connections"
      onClose={props.onClose}
      testid="remote-connections-dialog"
      class="rmd-dialog"
    >
      <div class="dialog-head">
        <span class="dialog-title">VNC &amp; Remote Desktop</span>
        <button
          type="button"
          class="dialog-close"
          aria-label="Close"
          onClick={props.onClose}
        >
          ×
        </button>
      </div>

      <div class="rmd-dialog-body">
        <div class="remote-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "vnc"}
            class={`remote-tab${tab === "vnc" ? " is-active" : ""}`}
            data-testid="remote-tab-vnc"
            onClick={() => {
              setTab("vnc");
              setError(null);
            }}
          >
            VNC ({vncList.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "rdp"}
            class={`remote-tab${tab === "rdp" ? " is-active" : ""}`}
            data-testid="remote-tab-rdp"
            onClick={() => {
              setTab("rdp");
              setError(null);
            }}
          >
            Windows RDP ({rdpList.length})
          </button>
          <span class="rmd-toolbar-spacer" />
          <button
            type="button"
            class="btn-quiet"
            onClick={() => {
              props.onClose();
              props.onOpenRmd();
            }}
          >
            ReachMyDevice…
          </button>
        </div>

        {error && (
          <div class="rmd-error" role="alert" data-testid="remote-error">
            {error}
          </div>
        )}
        {notice && (
          <div class="field-hint" data-testid="remote-notice">{notice}</div>
        )}

        {tab === "vnc" && (
          <div class="remote-tab-body" data-testid="remote-vnc-panel">
            <form class="rmd-inline-group" onSubmit={submitQuickVnc}>
              <input
                type="text"
                class="field-input"
                data-testid="vnc-quick-input"
                placeholder="Quick VNC connect: host:5900, host:1, or wss://host/websockify"
                value={quickVnc}
                onInput={(e) =>
                  setQuickVnc((e.currentTarget as HTMLInputElement).value)}
              />
              <button
                type="submit"
                class="btn-primary"
                data-testid="vnc-quick-connect"
                disabled={!quickVnc.trim()}
              >
                Connect
              </button>
              <button
                type="button"
                class="btn-quiet"
                data-testid="vnc-add-btn"
                onClick={() =>
                  setVncForm({ port: 5900, shared: true, viewOnly: false })}
              >
                + New
              </button>
            </form>

            {vncForm && (
              <form
                class="remote-edit-card"
                data-testid="vnc-edit-form"
                onSubmit={(e) => void saveVnc(e)}
              >
                <div class="remote-form-grid">
                  <label class="field">
                    <span class="field-label">Name</span>
                    <input
                      type="text"
                      class="field-input"
                      data-testid="vnc-form-name"
                      value={vncForm.name ?? ""}
                      placeholder="Lab Mac / Server VNC"
                      onInput={(e) =>
                        setVncForm({
                          ...vncForm,
                          name: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">Host</span>
                    <input
                      type="text"
                      class="field-input"
                      data-testid="vnc-form-host"
                      value={vncForm.host ?? ""}
                      placeholder="192.168.1.50"
                      onInput={(e) =>
                        setVncForm({
                          ...vncForm,
                          host: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">Port</span>
                    <input
                      type="number"
                      class="field-input"
                      value={String(vncForm.port ?? 5900)}
                      onInput={(e) =>
                        setVncForm({
                          ...vncForm,
                          port: clampPort(
                            (e.currentTarget as HTMLInputElement).value,
                            5900,
                          ),
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">
                      Password (saved in OS Keychain)
                    </span>
                    <input
                      type="password"
                      class="field-input"
                      placeholder={vncForm.hasPassword
                        ? "Saved (leave blank to keep)"
                        : "Optional"}
                      value={vncForm.password ?? ""}
                      onInput={(e) =>
                        setVncForm({
                          ...vncForm,
                          password: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">
                      WebSocket URL (optional, websockify/noVNC)
                    </span>
                    <input
                      type="text"
                      class="field-input"
                      placeholder="wss://vnc.example.com/websockify"
                      value={vncForm.wsUrl ?? ""}
                      onInput={(e) =>
                        setVncForm({
                          ...vncForm,
                          wsUrl: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">
                      Username (optional, Apple Screen Sharing)
                    </span>
                    <input
                      type="text"
                      class="field-input"
                      value={vncForm.username ?? ""}
                      onInput={(e) =>
                        setVncForm({
                          ...vncForm,
                          username: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                </div>
                <div class="rmd-inline-group">
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={vncForm.shared !== false}
                      onChange={(e) =>
                        setVncForm({
                          ...vncForm,
                          shared: (e.currentTarget as HTMLInputElement).checked,
                        })}
                    />
                    Shared session
                  </label>
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={vncForm.viewOnly === true}
                      onChange={(e) =>
                        setVncForm({
                          ...vncForm,
                          viewOnly: (e.currentTarget as HTMLInputElement)
                            .checked,
                        })}
                    />
                    View only
                  </label>
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={vncForm.tls === true}
                      onChange={(e) =>
                        setVncForm({
                          ...vncForm,
                          tls: (e.currentTarget as HTMLInputElement).checked,
                        })}
                    />
                    Prefer TLS (VeNCrypt)
                  </label>
                  <span class="rmd-toolbar-spacer" />
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={() =>
                      setVncForm(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    class="btn-primary"
                    data-testid="vnc-form-save"
                  >
                    Save
                  </button>
                </div>
              </form>
            )}

            <div class="rmd-device-list" data-testid="vnc-connection-list">
              {vncList.length === 0 && (
                <p class="field-hint">
                  No saved VNC connections yet. Supports TigerVNC, TightVNC,
                  RealVNC, Apple Screen Sharing, x11vnc, WayVNC, QEMU/KVM, and
                  websockify/noVNC.
                </p>
              )}
              {vncList.map((c) => (
                <div
                  class="rmd-device-row"
                  data-testid="vnc-connection-row"
                  key={c.id}
                >
                  <div class="rmd-device-info">
                    <div class="rmd-device-name">
                      <strong>{c.name}</strong>
                      {c.hasPassword && (
                        <span class="remote-pill">keychain</span>
                      )}
                      {c.tls && <span class="remote-pill">TLS</span>}
                      {c.wsUrl && <span class="remote-pill">WS</span>}
                    </div>
                    <div class="rmd-device-meta">
                      <code>{c.wsUrl ?? `${c.host}:${c.port}`}</code>
                      {c.viewOnly ? " · view-only" : ""}
                    </div>
                  </div>
                  <div class="rmd-inline-group">
                    <button
                      type="button"
                      class="btn-primary"
                      data-testid="vnc-connect-btn"
                      onClick={() => {
                        props.onClose();
                        props.onConnectVnc({
                          connectionId: c.id,
                          name: c.name,
                          host: c.host,
                          port: c.port,
                          ...(c.wsUrl ? { wsUrl: c.wsUrl } : {}),
                          ...(c.username ? { username: c.username } : {}),
                          viewOnly: c.viewOnly,
                          shared: c.shared,
                          ...(c.tls ? { tls: true } : {}),
                        });
                      }}
                    >
                      Connect
                    </button>
                    {c.host && (
                      <button
                        type="button"
                        class="btn-quiet"
                        title="Open vnc:// in macOS Screen Sharing or system VNC viewer"
                        onClick={() =>
                          void props.remote.remoteLaunchVncExternal({
                            host: c.host,
                            port: c.port,
                            ...(c.username ? { username: c.username } : {}),
                          }).catch((e) =>
                            setError(
                              e instanceof Error ? e.message : String(e),
                            )
                          )}
                      >
                        System
                      </button>
                    )}
                    <button
                      type="button"
                      class="btn-quiet"
                      onClick={() => setVncForm({ ...c })}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      class="btn-quiet"
                      onClick={() =>
                        void props.remote.remoteDeleteVnc(c.id).then(reload)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "rdp" && (
          <div class="remote-tab-body" data-testid="remote-rdp-panel">
            {props.onConnectRdp && (
              <form class="rmd-inline-group" onSubmit={submitQuickRdp}>
                <input
                  type="text"
                  class="field-input"
                  data-testid="rdp-quick-input"
                  placeholder="Quick RDP tile: win-box.local, 10.0.0.5:3389, or CORP\user@host"
                  value={quickRdp}
                  onInput={(e) =>
                    setQuickRdp((e.currentTarget as HTMLInputElement).value)}
                />
                <button
                  type="submit"
                  class="btn-primary"
                  data-testid="rdp-quick-connect"
                  disabled={!quickRdp.trim()}
                >
                  Open Tile
                </button>
              </form>
            )}
            <div class="rmd-inline-group">
              <button
                type="button"
                class="btn-primary"
                data-testid="rdp-add-btn"
                onClick={() =>
                  setRdpForm({
                    port: 3389,
                    width: 1920,
                    height: 1080,
                    clipboard: true,
                    fullscreen: false,
                    driveRedirect: false,
                    ignoreCert: false,
                  })}
              >
                + New Windows RDP
              </button>
              <label class="btn-quiet remote-import-label">
                Import .rdp…
                <input
                  type="file"
                  accept=".rdp"
                  style={{ display: "none" }}
                  onChange={importRdpFile}
                />
              </label>
              <span class="rmd-toolbar-spacer" />
              {clients && (
                <span class="field-hint">
                  Detected RDP: {clients.rdp.length > 0
                    ? clients.rdp.join(", ")
                    : "none (install Windows App or FreeRDP)"}
                </span>
              )}
            </div>

            {rdpForm && (
              <form
                class="remote-edit-card"
                data-testid="rdp-edit-form"
                onSubmit={(e) => void saveRdp(e)}
              >
                <div class="remote-form-grid">
                  <label class="field">
                    <span class="field-label">Name</span>
                    <input
                      type="text"
                      class="field-input"
                      data-testid="rdp-form-name"
                      value={rdpForm.name ?? ""}
                      placeholder="Office Windows Workstation"
                      onInput={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          name: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">Host / IP</span>
                    <input
                      type="text"
                      class="field-input"
                      data-testid="rdp-form-host"
                      value={rdpForm.host ?? ""}
                      placeholder="win-box.local"
                      onInput={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          host: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">Port</span>
                    <input
                      type="number"
                      class="field-input"
                      value={String(rdpForm.port ?? 3389)}
                      onInput={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          port: clampPort(
                            (e.currentTarget as HTMLInputElement).value,
                            3389,
                          ),
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">Username</span>
                    <input
                      type="text"
                      class="field-input"
                      value={rdpForm.username ?? ""}
                      placeholder="Administrator"
                      onInput={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          username: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">Domain (optional)</span>
                    <input
                      type="text"
                      class="field-input"
                      value={rdpForm.domain ?? ""}
                      onInput={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          domain: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">RD Gateway (optional)</span>
                    <input
                      type="text"
                      class="field-input"
                      value={rdpForm.gateway ?? ""}
                      onInput={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          gateway: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">Resolution</span>
                    <div class="rmd-inline-group">
                      <input
                        type="number"
                        class="field-input"
                        value={String(rdpForm.width ?? 1920)}
                        onInput={(e) =>
                          setRdpForm({
                            ...rdpForm,
                            width: Number(
                              (e.currentTarget as HTMLInputElement).value,
                            ) || 1920,
                          })}
                      />
                      <span>×</span>
                      <input
                        type="number"
                        class="field-input"
                        value={String(rdpForm.height ?? 1080)}
                        onInput={(e) =>
                          setRdpForm({
                            ...rdpForm,
                            height: Number(
                              (e.currentTarget as HTMLInputElement).value,
                            ) || 1080,
                          })}
                      />
                    </div>
                  </label>
                  <label class="field">
                    <span class="field-label">
                      Password (saved in OS Keychain)
                    </span>
                    <input
                      type="password"
                      class="field-input"
                      placeholder={rdpForm.hasPassword
                        ? "Saved (leave blank to keep)"
                        : "Optional"}
                      value={rdpForm.password ?? ""}
                      onInput={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          password: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                </div>
                <div class="rmd-inline-group">
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={rdpForm.fullscreen === true}
                      onChange={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          fullscreen: (e.currentTarget as HTMLInputElement)
                            .checked,
                        })}
                    />
                    Fullscreen
                  </label>
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={rdpForm.clipboard !== false}
                      onChange={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          clipboard: (e.currentTarget as HTMLInputElement)
                            .checked,
                        })}
                    />
                    Clipboard
                  </label>
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={rdpForm.driveRedirect === true}
                      onChange={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          driveRedirect: (e.currentTarget as HTMLInputElement)
                            .checked,
                        })}
                    />
                    Share drives
                  </label>
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={rdpForm.ignoreCert === true}
                      onChange={(e) =>
                        setRdpForm({
                          ...rdpForm,
                          ignoreCert: (e.currentTarget as HTMLInputElement)
                            .checked,
                        })}
                    />
                    Ignore cert
                  </label>
                  <span class="rmd-toolbar-spacer" />
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={() =>
                      setRdpForm(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    class="btn-primary"
                    data-testid="rdp-form-save"
                  >
                    Save
                  </button>
                </div>
              </form>
            )}

            <div class="rmd-device-list" data-testid="rdp-connection-list">
              {rdpList.length === 0 && (
                <p class="field-hint">
                  No saved Windows Remote Desktop (RDP) connections yet. Add one
                  above or import a standard <code>.rdp</code> file.
                </p>
              )}
              {rdpList.map((c) => (
                <div
                  class="rmd-device-row"
                  data-testid="rdp-connection-row"
                  key={c.id}
                >
                  <div class="rmd-device-info">
                    <div class="rmd-device-name">
                      <strong>{c.name}</strong>
                      {c.hasPassword && (
                        <span class="remote-pill">keychain</span>
                      )}
                    </div>
                    <div class="rmd-device-meta">
                      <code>
                        {c.domain ? `${c.domain}\\` : ""}
                        {c.username ? `${c.username}@` : ""}
                        {c.host}:{c.port}
                      </code>{" "}
                      · {c.fullscreen ? "Fullscreen" : `${c.width}×${c.height}`}
                    </div>
                  </div>
                  <div class="rmd-inline-group">
                    {props.onConnectRdp && (
                      <button
                        type="button"
                        class="btn-primary"
                        data-testid="rdp-open-tile-btn"
                        onClick={() => {
                          props.onClose();
                          props.onConnectRdp?.({
                            connectionId: c.id,
                            name: c.name,
                            host: c.host,
                            port: c.port,
                            ...(c.username ? { username: c.username } : {}),
                            ...(c.domain ? { domain: c.domain } : {}),
                            width: c.width,
                            height: c.height,
                            fullscreen: c.fullscreen,
                            clipboard: c.clipboard,
                            driveRedirect: c.driveRedirect,
                            ...(c.gateway ? { gateway: c.gateway } : {}),
                            ...(c.webUrl ? { webUrl: c.webUrl } : {}),
                            ignoreCert: c.ignoreCert,
                          });
                        }}
                      >
                        Open Tile
                      </button>
                    )}
                    <button
                      type="button"
                      class={props.onConnectRdp ? "btn-quiet" : "btn-primary"}
                      data-testid="rdp-connect-btn"
                      onClick={() => void launchRdp(c)}
                    >
                      {props.onConnectRdp ? "Native" : "Connect"}
                    </button>
                    <button
                      type="button"
                      class="btn-quiet"
                      onClick={() => exportRdpFile(c)}
                    >
                      .rdp
                    </button>
                    <button
                      type="button"
                      class="btn-quiet"
                      onClick={() => setRdpForm({ ...c })}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      class="btn-quiet"
                      onClick={() =>
                        void props.remote.remoteDeleteRdp(c.id).then(reload)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
