// Built-in ReachMyDevice dialog: sign in at reachmy.dev (or a self-hosted rendezvous server),
// manage and connect directly to registered `rmdd` hosts in a Qutty tile, or open the
// reachmy.dev web console internally inside a Qutty web tile.

import { useCallback, useEffect, useState } from "denext";
import type { RmdBackend } from "../lib/rmd/demo.ts";
import {
  consoleUrlFor,
  DEFAULT_RMD_SERVER,
  normalizeServerUrl,
  RMD_PROJECT_URL,
  type RmdDevice,
  type RmdSessionStatus,
  rmdSettingsStore,
  type RmdTile,
} from "../lib/rmd/client.ts";
import { useSynced } from "./web-stores.ts";
import { Modal } from "./modal.tsx";

export interface RmdDialogProps {
  rmd: RmdBackend;
  onClose(): void;
  onConnect(tile: RmdTile): void;
  onOpenConsole(url: string): void;
  onOpenProject(url: string): void;
}

function formatLastSeen(ts: number | null): string {
  if (!ts) return "never seen";
  const sec = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export function RmdDialog(props: RmdDialogProps) {
  const settings = useSynced(rmdSettingsStore);
  const [serverDraft, setServerDraft] = useState(settings.serverUrl);
  const [session, setSession] = useState<RmdSessionStatus | null>(null);
  const [devices, setDevices] = useState<RmdDevice[]>([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const activeServer = normalizeServerUrl(serverDraft) ?? settings.serverUrl ??
    DEFAULT_RMD_SERVER;

  const refresh = useCallback(async (serverUrl: string) => {
    setError(null);
    try {
      const st = await props.rmd.rmdSession(serverUrl);
      setSession(st);
      if (st.signedIn) {
        const list = await props.rmd.rmdDevices(serverUrl);
        setDevices(list);
      } else {
        setDevices([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [props.rmd]);

  useEffect(() => {
    void refresh(settings.serverUrl);
  }, [settings.serverUrl, refresh]);

  const applyServer = () => {
    const norm = normalizeServerUrl(serverDraft);
    if (!norm) {
      setError(
        "Server URL must be https:// (or http://localhost for local dev)",
      );
      return;
    }
    setServerDraft(norm);
    rmdSettingsStore.set({ serverUrl: norm });
    void refresh(norm);
  };

  const signIn = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    const norm = normalizeServerUrl(serverDraft);
    if (!norm) {
      setError(
        "Server URL must be https:// (or http://localhost for local dev)",
      );
      return;
    }
    rmdSettingsStore.set({ serverUrl: norm });
    setBusy(true);
    setError(null);
    try {
      const st = await props.rmd.rmdLogin({
        serverUrl: norm,
        username,
        password,
      });
      setPassword("");
      setSession(st);
      const list = await props.rmd.rmdDevices(norm);
      setDevices(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    try {
      const st = await props.rmd.rmdLogout(activeServer);
      setSession(st);
      setDevices([]);
    } finally {
      setBusy(false);
    }
  };

  const commitRename = async (deviceId: string) => {
    const next = renameDraft.trim();
    if (!next) {
      setRenamingId(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.rmd.rmdRenameDevice({
        serverUrl: activeServer,
        deviceId,
        name: next,
      });
      setRenamingId(null);
      await refresh(activeServer);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const removeDevice = async (deviceId: string) => {
    setBusy(true);
    setError(null);
    try {
      await props.rmd.rmdDeleteDevice({ serverUrl: activeServer, deviceId });
      await refresh(activeServer);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const isHosted = activeServer === DEFAULT_RMD_SERVER;

  return (
    <Modal
      label="RTCI Access"
      onClose={props.onClose}
      testid="rmd-dialog"
      class="rmd-dialog"
    >
      <div class="dialog-head">
        <span class="dialog-title">RTCI Access</span>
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
        <div class="rmd-server-row">
          <label class="field rmd-server-field">
            <span class="field-label">Rendezvous server</span>
            <div class="rmd-inline-group">
              <input
                type="text"
                class="field-input"
                data-testid="rmd-server-input"
                value={serverDraft}
                placeholder={DEFAULT_RMD_SERVER}
                onInput={(e) =>
                  setServerDraft((e.currentTarget as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyServer();
                  }
                }}
              />
              <button
                type="button"
                class="btn-quiet"
                data-testid="rmd-server-apply"
                onClick={applyServer}
              >
                Use
              </button>
            </div>
          </label>
        </div>

        <div class="rmd-quick-actions">
          <button
            type="button"
            class="btn-quiet"
            data-testid="rmd-open-console"
            onClick={() => {
              props.onClose();
              props.onOpenConsole(consoleUrlFor(activeServer));
            }}
          >
            {isHosted
              ? "Open reachmy.dev Console in Qutty"
              : "Open Web Console in Qutty"}
          </button>
          <button
            type="button"
            class="btn-quiet"
            data-testid="rmd-open-project"
            onClick={() => props.onOpenProject(RMD_PROJECT_URL)}
          >
            Install rmdd / Self-host Rendezvous ↗
          </button>
        </div>

        {error && (
          <div class="rmd-error" role="alert" data-testid="rmd-error">
            {error}
          </div>
        )}

        {session?.signedIn
          ? (
            <div class="rmd-devices-section" data-testid="rmd-signed-in">
              <div class="rmd-session-bar">
                <span>
                  Signed in as <strong>{session.username}</strong> on{" "}
                  <code>{session.serverUrl}</code>
                </span>
                <div class="rmd-inline-group">
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="rmd-refresh"
                    disabled={busy}
                    onClick={() => void refresh(activeServer)}
                  >
                    Refresh
                  </button>
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="rmd-logout"
                    disabled={busy}
                    onClick={() => void signOut()}
                  >
                    Sign out
                  </button>
                </div>
              </div>

              {devices.length === 0
                ? (
                  <p class="field-hint">
                    No <code>rmdd</code>{" "}
                    hosts registered on this account yet. Install{" "}
                    <code>rmdd</code> on a machine you want to reach and run
                    {" "}
                    <code>rmdd register</code>.
                  </p>
                )
                : (
                  <div class="rmd-device-list" data-testid="rmd-device-list">
                    {devices.map((d) => (
                      <div
                        class="rmd-device-row"
                        data-testid="rmd-device-row"
                        key={d.device_id}
                      >
                        <div class="rmd-device-info">
                          {renamingId === d.device_id
                            ? (
                              <div class="rmd-inline-group">
                                <input
                                  type="text"
                                  class="field-input"
                                  value={renameDraft}
                                  onInput={(e) =>
                                    setRenameDraft(
                                      (e.currentTarget as HTMLInputElement)
                                        .value,
                                    )}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      void commitRename(d.device_id);
                                    } else if (e.key === "Escape") {
                                      setRenamingId(null);
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  class="btn-quiet"
                                  onClick={() => void commitRename(d.device_id)}
                                >
                                  Save
                                </button>
                              </div>
                            )
                            : (
                              <>
                                <div class="rmd-device-name">
                                  <strong>{d.name}</strong>
                                  {d.key_bound === false && (
                                    <span class="rmd-warn-pill">
                                      needs rmdd register
                                    </span>
                                  )}
                                </div>
                                <div class="rmd-device-meta">
                                  <code>{d.device_id.slice(0, 12)}</code> ·{" "}
                                  {d.role} · {formatLastSeen(d.last_seen)}
                                </div>
                              </>
                            )}
                        </div>
                        <div class="rmd-inline-group">
                          <button
                            type="button"
                            class="btn-primary"
                            data-testid="rmd-connect-btn"
                            disabled={busy}
                            onClick={() => {
                              props.onClose();
                              props.onConnect({
                                serverUrl: activeServer,
                                hostId: d.device_id,
                                hostName: d.name,
                              });
                            }}
                          >
                            Connect
                          </button>
                          <button
                            type="button"
                            class="btn-quiet"
                            disabled={busy}
                            onClick={() => {
                              setRenamingId(d.device_id);
                              setRenameDraft(d.name);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            class="btn-quiet"
                            disabled={busy}
                            onClick={() => void removeDevice(d.device_id)}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
            </div>
          )
          : (
            <form
              class="rmd-login-form"
              data-testid="rmd-login-form"
              onSubmit={(e) => void signIn(e)}
            >
              <label class="field">
                <span class="field-label">Username</span>
                <input
                  type="text"
                  class="field-input"
                  data-testid="rmd-username"
                  autoComplete="username"
                  value={username}
                  onInput={(e) =>
                    setUsername((e.currentTarget as HTMLInputElement).value)}
                />
              </label>
              <label class="field">
                <span class="field-label">Password</span>
                <input
                  type="password"
                  class="field-input"
                  data-testid="rmd-password"
                  autoComplete="current-password"
                  value={password}
                  onInput={(e) =>
                    setPassword((e.currentTarget as HTMLInputElement).value)}
                />
              </label>
              <div class="rmd-login-actions">
                <button
                  type="submit"
                  class="btn-primary"
                  data-testid="rmd-signin-btn"
                  disabled={busy || !username.trim() || !password}
                >
                  {busy ? "Signing in…" : "Sign in"}
                </button>
                <span class="field-hint">
                  Passkey sign-in & account setup are also available via the
                  built-in Console tile above.
                </span>
              </div>
            </form>
          )}

        <p class="field-hint rmd-footer-note">
          RTCI Access (formerly ReachMyDevice) is built into Qutty — no viewer
          install needed. End-to-end encrypted via WebRTC DTLS-SRTP with Ed25519
          host verification. To reach a remote machine, install{" "}
          <code>rmdd</code>{" "}
          (and optionally self-host your own rendezvous/TURN server) from{" "}
          <strong>github.com/Brainwires/reachmydevice</strong>.
        </p>
      </div>
    </Modal>
  );
}
