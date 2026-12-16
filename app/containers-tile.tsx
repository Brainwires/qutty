// Built-in Containers & Local Listening Ports Tile (Docker/Podman/OrbStack + Dev Ports).

import { useCallback, useEffect, useMemo, useState } from "denext";
import type { ContainersBackend } from "../lib/containers/demo.ts";
import {
  type ContainerAction,
  type ContainerEntry,
  type ContainersSnapshot,
  type ContainersTab,
  type ContainersTile,
  localhostUrlForPort,
} from "../lib/containers/parse.ts";

export interface ContainersTileHooks {
  backend: ContainersBackend;
  onChange?(id: string, patch: Partial<ContainersTile>): void;
  onOpenTerminal?(program: string, args: string[], title: string): void;
  onOpenUrl?(url: string): void;
}

export function ContainersBody(props: {
  id: string;
  tile: ContainersTile;
  hooks: ContainersTileHooks;
}) {
  const { backend, onChange, onOpenTerminal, onOpenUrl } = props.hooks;
  const [tab, setTab] = useState<ContainersTab>(
    props.tile.tab ?? "containers",
  );
  const [filter, setFilter] = useState(props.tile.filter ?? "");
  const [snap, setSnap] = useState<ContainersSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [logsView, setLogsView] = useState<
    { id: string; name: string; text: string } | null
  >(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await backend.containersSnapshot();
      setSnap(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [backend]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const switchTab = (next: ContainersTab) => {
    setTab(next);
    onChange?.(props.id, { tab: next });
  };

  const runAction = async (c: ContainerEntry, action: ContainerAction) => {
    setBusyKey(`${c.id}:${action}`);
    setError(null);
    setNotice(null);
    try {
      const res = await backend.containersAction({
        runtime: c.runtime,
        id: c.id,
        action,
      });
      if (!res.ok) setError(res.error ?? `Failed to ${action} ${c.name}`);
      else {
        setNotice(`${action} → ${c.name}`);
        await refresh();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const openLogs = async (c: ContainerEntry) => {
    setBusyKey(`${c.id}:logs`);
    setError(null);
    try {
      const res = await backend.containersLogs({
        runtime: c.runtime,
        id: c.id,
        tail: 200,
      });
      setLogsView({
        id: c.id,
        name: c.name,
        text: res.logs || res.error || "(no logs)",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const killPort = async (pid: number, port: number) => {
    setBusyKey(`kill:${pid}`);
    setError(null);
    setNotice(null);
    try {
      const res = await backend.portsKill({ pid });
      if (!res.ok) setError(res.error ?? `Could not terminate PID ${pid}`);
      else {
        setNotice(`Sent SIGTERM to PID ${pid} (port ${port})`);
        await refresh();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const q = filter.trim().toLowerCase();
  const filteredContainers = useMemo(() => {
    const list = snap?.containers ?? [];
    if (!q) return list;
    return list.filter((c) =>
      c.name.toLowerCase().includes(q) ||
      c.image.toLowerCase().includes(q) ||
      c.id.toLowerCase().includes(q) ||
      c.ports.some((p) => String(p.hostPort ?? p.containerPort).includes(q))
    );
  }, [q, snap?.containers]);

  const filteredPorts = useMemo(() => {
    const list = snap?.ports ?? [];
    if (!q) return list;
    return list.filter((p) =>
      String(p.port).includes(q) ||
      p.process.toLowerCase().includes(q) ||
      String(p.pid).includes(q)
    );
  }, [q, snap?.ports]);

  const runningCount =
    (snap?.containers ?? []).filter((c) => c.state === "running").length;

  return (
    <div class="ctr-tile" data-testid="containers-tile">
      <div class="ctr-head">
        <div class="ctr-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "containers"}
            class={`editor-mode-btn${tab === "containers" ? " is-active" : ""}`}
            onClick={() => switchTab("containers")}
          >
            Containers ({runningCount}/{snap?.containers.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "ports"}
            class={`editor-mode-btn${tab === "ports" ? " is-active" : ""}`}
            onClick={() => switchTab("ports")}
          >
            Listening Ports ({snap?.ports.length ?? 0})
          </button>
        </div>

        <input
          type="text"
          class="ctr-filter"
          placeholder="Filter containers, images, or ports…"
          value={filter}
          onInput={(e) => setFilter(e.currentTarget.value)}
        />
        {snap?.runtime && <span class="tag">{snap.runtime}</span>}
        <button
          type="button"
          class="editor-btn"
          disabled={loading}
          onClick={() => void refresh()}
        >
          {loading ? "…" : "Refresh"}
        </button>
      </div>

      {error && <div class="ctr-banner is-error">{error}</div>}
      {notice && <div class="ctr-banner is-ok">{notice}</div>}

      <div class="ctr-body">
        {tab === "containers"
          ? (
            <>
              {snap?.runtimeError && (
                <div class="ctr-empty">{snap.runtimeError}</div>
              )}
              {!snap?.runtimeError && filteredContainers.length === 0 && (
                <div class="ctr-empty">
                  {loading
                    ? "Scanning containers…"
                    : "No containers found matching filter."}
                </div>
              )}
              <ul class="ctr-list">
                {filteredContainers.map((c) => (
                  <li
                    key={c.id}
                    class={`ctr-row is-${c.state}`}
                    data-testid="ctr-row"
                  >
                    <div class="ctr-row-main">
                      <span class={`ctr-dot is-${c.state}`} />
                      <div class="ctr-row-info">
                        <strong>{c.name}</strong>
                        <span class="ctr-meta">
                          <code>{c.image}</code> · {c.status}
                        </span>
                      </div>
                      <div class="ctr-ports">
                        {c.ports.map((p, idx) => (
                          <button
                            key={`${c.id}:${p.raw}:${idx}`}
                            type="button"
                            class="ctr-port-chip"
                            disabled={!p.hostPort || !onOpenUrl}
                            title={p.hostPort
                              ? `Open localhost:${p.hostPort} in Web Tile`
                              : p.raw}
                            onClick={() =>
                              p.hostPort &&
                              onOpenUrl?.(localhostUrlForPort(p.hostPort))}
                          >
                            {p.hostPort
                              ? `:${p.hostPort} → ${p.containerPort}`
                              : `${p.containerPort}/${p.protocol}`}
                          </button>
                        ))}
                      </div>
                      <div class="ctr-ops">
                        {c.state === "running"
                          ? (
                            <>
                              {onOpenTerminal && (
                                <button
                                  type="button"
                                  class="editor-btn"
                                  onClick={() =>
                                    onOpenTerminal(
                                      c.runtime,
                                      ["exec", "-it", c.id, "/bin/sh"],
                                      `${c.name} shell`,
                                    )}
                                  title="Open interactive shell inside container"
                                >
                                  Exec
                                </button>
                              )}
                              <button
                                type="button"
                                class="editor-btn"
                                disabled={busyKey !== null}
                                onClick={() => void runAction(c, "restart")}
                              >
                                Restart
                              </button>
                              <button
                                type="button"
                                class="editor-btn"
                                disabled={busyKey !== null}
                                onClick={() => void runAction(c, "stop")}
                              >
                                Stop
                              </button>
                            </>
                          )
                          : (
                            <button
                              type="button"
                              class="editor-btn"
                              disabled={busyKey !== null}
                              onClick={() => void runAction(c, "start")}
                            >
                              Start
                            </button>
                          )}
                        <button
                          type="button"
                          class="editor-btn"
                          disabled={busyKey !== null}
                          onClick={() => void openLogs(c)}
                        >
                          Logs
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
              {logsView && (
                <section class="ctr-logs" data-testid="ctr-logs">
                  <div class="ctr-logs-head">
                    <strong>Logs · {logsView.name}</strong>
                    <button
                      type="button"
                      class="editor-btn"
                      onClick={() => setLogsView(null)}
                    >
                      ×
                    </button>
                  </div>
                  <pre class="ctr-logs-pre">{logsView.text}</pre>
                </section>
              )}
            </>
          )
          : (
            <table class="ctr-ports-table" data-testid="ctr-ports-table">
              <thead>
                <tr>
                  <th>Port</th>
                  <th>Process</th>
                  <th>PID</th>
                  <th>Bind</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredPorts.map((p) => (
                  <tr key={`${p.pid}:${p.port}:${p.address}`}>
                    <td>
                      <strong>:{p.port}</strong>
                    </td>
                    <td>
                      <code>{p.process}</code>
                    </td>
                    <td>
                      <code>{p.pid}</code>
                    </td>
                    <td>
                      <code>{p.address}</code>
                    </td>
                    <td class="ctr-ops">
                      {p.url && onOpenUrl && (
                        <button
                          type="button"
                          class="editor-btn"
                          onClick={() => onOpenUrl(p.url!)}
                        >
                          Open Web Tile
                        </button>
                      )}
                      {p.pid > 1 && (
                        <button
                          type="button"
                          class="editor-btn"
                          disabled={busyKey !== null}
                          onClick={() => void killPort(p.pid, p.port)}
                          title={`Send SIGTERM to PID ${p.pid}`}
                        >
                          Stop PID
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredPorts.length === 0 && (
                  <tr>
                    <td colSpan={5} class="ctr-empty">
                      No local listening TCP ports detected.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
      </div>
    </div>
  );
}
