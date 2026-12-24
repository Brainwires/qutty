// Built-in Docker / Podman Desktop Workbench & Local Listening Ports Tile.
//
// Full-featured Docker Desktop replacement built right into Qutty: works seamlessly with
// Docker Desktop, standalone Docker Engine (Linux/systemd, Colima, OrbStack, Lima, Rancher),
// and Podman.

import { useCallback, useEffect, useMemo, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { ContainersBackend } from "../lib/containers/demo.ts";
import {
  type ComposeActionKind,
  type ContainerAction,
  type ContainerEntry,
  type ContainerRuntime,
  type ContainersSnapshot,
  type ContainersTab,
  type ContainersTile,
  formatByteSize,
  type HubSearchResult,
  type ImageEntry,
  type NetworkEntry,
  type PruneScope,
  type RunContainerSpec,
  type VolumeEntry,
} from "../lib/containers/parse.ts";
import {
  ContainerDetailDrawer,
  CreateResourceModal,
  type InspectorState,
  RunContainerModal,
} from "./containers-inspector.tsx";
import {
  BuildsDiskSection,
  ComposeSection,
  ContainersSection,
  HubSection,
  ImagesSection,
  NetworksSection,
  PortsSection,
  VolumesSection,
} from "./containers-views.tsx";

export interface ContainersTileHooks {
  backend: ContainersBackend;
  onChange?(id: string, patch: Partial<ContainersTile>): void;
  onOpenTerminal?(program: string, args: string[], title: string): void;
  onOpenUrl?(url: string): void;
}

const NAV_ITEMS: { id: ContainersTab; label: string; icon: string }[] = [
  { id: "containers", label: "Containers", icon: "◫" },
  { id: "images", label: "Images", icon: "◰" },
  { id: "volumes", label: "Volumes", icon: "⛁" },
  { id: "networks", label: "Networks", icon: "☍" },
  { id: "compose", label: "Compose", icon: "⧉" },
  { id: "builds", label: "Builds & Disk", icon: "⚙" },
  { id: "hub", label: "Registry / Hub", icon: "☁" },
  { id: "ports", label: "Listening Ports", icon: "⇄" },
];

export function ContainersBody(props: {
  id: string;
  tile: ContainersTile;
  hooks: ContainersTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const { backend, onChange, onOpenTerminal, onOpenUrl } = props.hooks;
  const [tab, setTab] = useState<ContainersTab>(
    props.tile.tab ?? "containers",
  );
  const [filter, setFilter] = useState(props.tile.filter ?? "");
  const [snap, setSnap] = useState<ContainersSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [liveRefresh, setLiveRefresh] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [inspector, setInspector] = useState<InspectorState | null>(null);
  const [runImage, setRunImage] = useState<string | null>(null);
  const [createKind, setCreateKind] = useState<"volume" | "network" | null>(
    null,
  );
  const [hubResults, setHubResults] = useState<HubSearchResult[]>([]);
  const [hubSearching, setHubSearching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runtime: ContainerRuntime = snap?.runtime ?? "docker";

  const refresh = useCallback(async () => {
    setLoading(true);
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

  useEffect(() => {
    if (!liveRefresh) return;
    const timer = setInterval(() => void refresh(), 5_000);
    return () => clearInterval(timer);
  }, [liveRefresh, refresh]);

  const switchTab = (next: ContainersTab) => {
    setTab(next);
    onChange?.(props.id, { tab: next });
  };

  const withBusy = async (key: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyKey(null);
    }
  };

  const runAction = (c: ContainerEntry, action: ContainerAction) =>
    void withBusy(`${c.id}:${action}`, async () => {
      const res = await backend.containersAction({
        runtime: c.runtime,
        id: c.id,
        action,
      });
      if (!res.ok) setError(res.error ?? `Failed to ${action} ${c.name}`);
      else {
        setNotice(`${action} → ${c.name}`);
        if (action === "remove" && inspector?.id === c.id) setInspector(null);
        await refresh();
      }
    });

  const runBulkAction = (
    list: readonly ContainerEntry[],
    action: ContainerAction,
  ) =>
    void withBusy(`bulk:${action}`, async () => {
      for (const c of list) {
        await backend.containersAction({
          runtime: c.runtime,
          id: c.id,
          action,
        });
      }
      setNotice(`${action} → ${list.length} container(s)`);
      await refresh();
    });

  const loadInspectorTab = async (
    target: InspectorState,
    nextTab: InspectorState["tab"],
    tail = target.logsTail ?? 250,
    timestamps = Boolean(target.logsTimestamps),
  ) => {
    setInspector({
      ...target,
      tab: nextTab,
      logsTail: tail,
      logsTimestamps: timestamps,
      loading: true,
      error: undefined,
    });
    if (nextTab === "logs") {
      const res = await backend.containersLogs({
        runtime,
        id: target.id,
        tail,
        timestamps,
      });
      setInspector((cur) =>
        cur?.id === target.id
          ? {
            ...cur,
            logs: res.logs,
            loading: false,
            error: res.ok ? undefined : res.error,
          }
          : cur
      );
    } else if (nextTab === "inspect" && backend.containersInspect) {
      const res = await backend.containersInspect({
        runtime,
        kind: target.kind,
        id: target.id,
      });
      setInspector((cur) =>
        cur?.id === target.id
          ? {
            ...cur,
            inspectJson: res.json,
            loading: false,
            error: res.ok ? undefined : res.error,
          }
          : cur
      );
    } else if (nextTab === "files" && backend.containersDiff) {
      const res = await backend.containersDiff({ runtime, id: target.id });
      setInspector((cur) =>
        cur?.id === target.id
          ? {
            ...cur,
            diff: res.changes,
            loading: false,
            error: res.ok ? undefined : res.error,
          }
          : cur
      );
    } else if (nextTab === "layers" && backend.imagesHistory) {
      const res = await backend.imagesHistory({ runtime, id: target.id });
      setInspector((cur) =>
        cur?.id === target.id
          ? {
            ...cur,
            layers: res.layers,
            loading: false,
            error: res.ok ? undefined : res.error,
          }
          : cur
      );
    } else {
      setInspector((cur) => (cur ? { ...cur, loading: false } : null));
    }
  };

  const inspectContainer = (
    c: ContainerEntry,
    openTab: "logs" | "inspect" | "stats" | "files",
  ) => {
    const base: InspectorState = {
      kind: "container",
      id: c.id,
      name: c.name,
      tab: openTab,
      container: c,
      logsTail: 250,
    };
    void loadInspectorTab(base, openTab);
  };

  const inspectImage = (img: ImageEntry, openTab: "layers" | "inspect") => {
    const name = img.tag !== "<none>" ? `${img.repository}:${img.tag}` : img.id;
    const base: InspectorState = {
      kind: "image",
      id: img.id,
      name,
      tab: openTab,
    };
    void loadInspectorTab(base, openTab);
  };

  const inspectNamed = (
    kind: "volume" | "network",
    id: string,
    name: string,
  ) => {
    const base: InspectorState = { kind, id, name, tab: "inspect" };
    void loadInspectorTab(base, "inspect");
  };

  const pullImage = (ref: string) =>
    void withBusy(`pull:${ref}`, async () => {
      if (!backend.imagesPull) return;
      const res = await backend.imagesPull({ runtime, ref });
      if (!res.ok) setError(res.error ?? `Failed to pull ${ref}`);
      else {
        setNotice(`Pulled ${ref}`);
        await refresh();
      }
    });

  const removeImage = (img: ImageEntry, force = false) =>
    void withBusy(`rmi:${img.id}`, async () => {
      if (!backend.imagesRemove) return;
      const res = await backend.imagesRemove({ runtime, id: img.id, force });
      if (!res.ok) setError(res.error ?? `Could not delete ${img.repository}`);
      else {
        setNotice(`Deleted image ${img.repository}:${img.tag}`);
        await refresh();
      }
    });

  const runFromImage = (spec: RunContainerSpec) =>
    void withBusy("run", async () => {
      if (!backend.containersRun) return;
      const res = await backend.containersRun(spec);
      if (!res.ok) setError(res.error ?? "Failed to run container");
      else {
        setRunImage(null);
        setNotice(`Started container ${spec.name || res.id || spec.image}`);
        switchTab("containers");
        await refresh();
      }
    });

  const runPrune = (scope: PruneScope) =>
    void withBusy(`prune:${scope}`, async () => {
      if (!backend.systemPrune) return;
      const res = await backend.systemPrune({ runtime, scope });
      if (!res.ok) setError(res.error ?? `Prune ${scope} failed`);
      else {
        setNotice(res.output?.split("\n").pop() || `Pruned ${scope}`);
        await refresh();
      }
    });

  const runCompose = (project: string, action: ComposeActionKind) =>
    void withBusy(`compose:${project}:${action}`, async () => {
      if (!backend.composeAction) return;
      const res = await backend.composeAction({ runtime, project, action });
      if (!res.ok) setError(res.error ?? `Compose ${action} failed`);
      else {
        setNotice(`Compose ${action} → ${project}`);
        await refresh();
      }
    });

  const searchHub = async (query: string) => {
    if (!backend.hubSearch) return;
    setHubSearching(true);
    setError(null);
    try {
      const res = await backend.hubSearch({ runtime, query });
      if (!res.ok) setError(res.error ?? "Hub search failed");
      else setHubResults(res.results);
    } finally {
      setHubSearching(false);
    }
  };

  const killPort = (pid: number, port: number) =>
    void withBusy(`kill:${pid}`, async () => {
      const res = await backend.portsKill({ pid });
      if (!res.ok) setError(res.error ?? `Could not terminate PID ${pid}`);
      else {
        setNotice(`Sent SIGTERM to PID ${pid} (port ${port})`);
        await refresh();
      }
    });

  const q = filter.trim().toLowerCase();
  const containers = useMemo(() => {
    const all = snap?.containers ?? [];
    if (!q) return all;
    return all.filter((c) =>
      c.name.toLowerCase().includes(q) ||
      c.image.toLowerCase().includes(q) ||
      c.id.toLowerCase().includes(q) ||
      (c.composeProject?.toLowerCase().includes(q) ?? false) ||
      c.ports.some((p) => String(p.hostPort ?? p.containerPort).includes(q))
    );
  }, [q, snap?.containers]);

  const images = useMemo(() => {
    const all = snap?.images ?? [];
    if (!q) return all;
    return all.filter((i) =>
      i.repository.toLowerCase().includes(q) ||
      i.tag.toLowerCase().includes(q) ||
      i.id.toLowerCase().includes(q)
    );
  }, [q, snap?.images]);

  const volumes = useMemo(() => {
    const all = snap?.volumes ?? [];
    if (!q) return all;
    return all.filter((v) =>
      v.name.toLowerCase().includes(q) || v.driver.toLowerCase().includes(q)
    );
  }, [q, snap?.volumes]);

  const networks = useMemo(() => {
    const all = snap?.networks ?? [];
    if (!q) return all;
    return all.filter((n) =>
      n.name.toLowerCase().includes(q) ||
      n.driver.toLowerCase().includes(q) ||
      (n.subnet?.toLowerCase().includes(q) ?? false)
    );
  }, [q, snap?.networks]);

  const stacks = useMemo(() => {
    const all = snap?.composeStacks ?? [];
    if (!q) return all;
    return all.filter((s) => s.name.toLowerCase().includes(q));
  }, [q, snap?.composeStacks]);

  const ports = useMemo(() => {
    const all = snap?.ports ?? [];
    if (!q) return all;
    return all.filter((p) =>
      String(p.port).includes(q) ||
      p.process.toLowerCase().includes(q) ||
      String(p.pid).includes(q)
    );
  }, [q, snap?.ports]);

  const countFor = (id: ContainersTab): number | undefined => {
    switch (id) {
      case "containers":
        return snap?.containers.length;
      case "images":
        return snap?.images?.length;
      case "volumes":
        return snap?.volumes?.length;
      case "networks":
        return snap?.networks?.length;
      case "compose":
        return snap?.composeStacks?.length;
      case "ports":
        return snap?.ports.length;
      default:
        return undefined;
    }
  };

  const eng = snap?.engine;
  const engRunning = eng?.engineState === "running";
  const activeNav = NAV_ITEMS.find((n) => n.id === tab) ?? NAV_ITEMS[0];

  return (
    <div class="ctr-tile" data-testid="containers-tile">
      <div class="ctr-workbench">
        <aside class="ctr-sidebar" aria-label="Container Workbench navigation">
          <div class="ctr-brand">
            <span class="ctr-brand-icon">🐳</span>
            <div class="ctr-brand-text">
              <strong>{eng?.flavor ?? "Containers"}</strong>
              {eng?.version && <span>v{eng.version}</span>}
            </div>
          </div>
          <nav class="ctr-nav" role="tablist">
            {NAV_ITEMS.map((item) => {
              const count = countFor(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  data-testid={`ctr-nav-${item.id}`}
                  class={`ctr-nav-item${tab === item.id ? " is-active" : ""}${
                    item.id === "ports" ? " is-separated" : ""
                  }`}
                  onClick={() => switchTab(item.id)}
                >
                  <span class="ctr-nav-ico" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span class="ctr-nav-label">{item.label}</span>
                  {count !== undefined && (
                    <span class="ctr-nav-count">{count}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        <div class="ctr-main">
          <TileToolbarPortal
            host={props.toolbarHost}
            active={props.toolbarActive}
          >
            <header class="ctr-topbar">
              <h2 class="ctr-view-title">{activeNav.label}</h2>
              <input
                type="text"
                class="ctr-filter"
                placeholder={`Search ${activeNav.label.toLowerCase()}…`}
                value={filter}
                onInput={(e) => setFilter(e.currentTarget.value)}
              />
              <button
                type="button"
                class={`editor-btn${liveRefresh ? " is-primary" : ""}`}
                title="Toggle 5s auto-refresh"
                onClick={() => setLiveRefresh((v) => !v)}
              >
                {liveRefresh ? "● Live" : "Auto"}
              </button>
              <button
                type="button"
                class="editor-btn"
                disabled={loading}
                onClick={() => void refresh()}
              >
                {loading ? "…" : "↻ Refresh"}
              </button>
            </header>
          </TileToolbarPortal>

          {error && <div class="ctr-banner is-error">{error}</div>}
          {notice && <div class="ctr-banner is-ok">{notice}</div>}

          <div class="ctr-content">
            {tab !== "ports" && snap?.runtimeError && (
              <div class="ctr-engine-alert">
                <div class="ctr-engine-alert-msg">{snap.runtimeError}</div>
                {backend.engineWake && (
                  <button
                    type="button"
                    class="editor-btn is-primary"
                    disabled={busyKey !== null}
                    onClick={() =>
                      void withBusy("wake", async () => {
                        const res = await backend.engineWake!();
                        if (!res.ok) {
                          setError(res.error ?? "Could not start engine");
                        } else {
                          setNotice(res.message ?? "Starting engine…");
                          setTimeout(() => void refresh(), 2_500);
                        }
                      })}
                  >
                    Start Engine
                  </button>
                )}
              </div>
            )}

            {tab === "containers" && !snap?.runtimeError && (
              <ContainersSection
                containers={containers}
                busyKey={busyKey}
                selectedId={inspector?.id}
                onAction={runAction}
                onBulkAction={runBulkAction}
                onInspect={inspectContainer}
                onExec={onOpenTerminal
                  ? (c) =>
                    onOpenTerminal(
                      c.runtime,
                      ["exec", "-it", c.id, "/bin/sh"],
                      `${c.name} shell`,
                    )
                  : undefined}
                onOpenUrl={onOpenUrl}
                onComposeAction={runCompose}
              />
            )}

            {tab === "images" && !snap?.runtimeError && (
              <ImagesSection
                images={images}
                busyKey={busyKey}
                onRun={(ref) => setRunImage(ref)}
                onPull={pullImage}
                onRemove={removeImage}
                onBulkRemove={(imgs) =>
                  void withBusy("bulk-rmi", async () => {
                    if (!backend.imagesRemove) return;
                    for (const img of imgs) {
                      await backend.imagesRemove({ runtime, id: img.id });
                    }
                    setNotice(`Deleted ${imgs.length} image(s)`);
                    await refresh();
                  })}
                onInspect={inspectImage}
                onPrune={() => runPrune("images")}
              />
            )}

            {tab === "volumes" && !snap?.runtimeError && (
              <VolumesSection
                volumes={volumes}
                runtime={runtime}
                busyKey={busyKey}
                onCreate={() => setCreateKind("volume")}
                onRemove={(v: VolumeEntry) =>
                  void withBusy(`rmv:${v.name}`, async () => {
                    if (!backend.volumesRemove) return;
                    const res = await backend.volumesRemove({
                      runtime,
                      name: v.name,
                    });
                    if (!res.ok) {
                      setError(res.error ?? "Could not delete volume");
                    } else {
                      setNotice(`Deleted volume ${v.name}`);
                      await refresh();
                    }
                  })}
                onInspect={(v) => inspectNamed("volume", v.name, v.name)}
                onPrune={() => runPrune("volumes")}
                onBrowseVolume={onOpenTerminal
                  ? (v) =>
                    onOpenTerminal(
                      runtime,
                      [
                        "run",
                        "--rm",
                        "-it",
                        "-v",
                        `${v.name}:/vol`,
                        "alpine",
                        "/bin/sh",
                        "-c",
                        "cd /vol && ls -la && exec /bin/sh",
                      ],
                      `vol: ${v.name}`,
                    )
                  : undefined}
              />
            )}

            {tab === "networks" && !snap?.runtimeError && (
              <NetworksSection
                networks={networks}
                busyKey={busyKey}
                onCreate={() => setCreateKind("network")}
                onRemove={(n: NetworkEntry) =>
                  void withBusy(`rmn:${n.id}`, async () => {
                    if (!backend.networksRemove) return;
                    const res = await backend.networksRemove({
                      runtime,
                      id: n.id,
                    });
                    if (!res.ok) {
                      setError(res.error ?? "Could not delete network");
                    } else {
                      setNotice(`Deleted network ${n.name}`);
                      await refresh();
                    }
                  })}
                onInspect={(n) => inspectNamed("network", n.name, n.name)}
                onPrune={() => runPrune("networks")}
              />
            )}

            {tab === "compose" && !snap?.runtimeError && (
              <ComposeSection
                stacks={stacks}
                busyKey={busyKey}
                onAction={runCompose}
                onOpenLogs={onOpenTerminal
                  ? (project) =>
                    onOpenTerminal(
                      runtime,
                      ["compose", "-p", project, "logs", "-f", "--tail", "100"],
                      `compose: ${project}`,
                    )
                  : undefined}
              />
            )}

            {tab === "builds" && !snap?.runtimeError && (
              <BuildsDiskSection
                rows={snap?.diskUsage ?? []}
                busyKey={busyKey}
                onPrune={runPrune}
              />
            )}

            {tab === "hub" && !snap?.runtimeError && (
              <HubSection
                results={hubResults}
                searching={hubSearching}
                busyKey={busyKey}
                onSearch={(query) => void searchHub(query)}
                onPull={pullImage}
              />
            )}

            {tab === "ports" && (
              <PortsSection
                ports={ports}
                busyKey={busyKey}
                onOpenUrl={onOpenUrl}
                onKill={killPort}
              />
            )}
          </div>

          {inspector && (
            <ContainerDetailDrawer
              inspector={inspector}
              onClose={() => setInspector(null)}
              onSelectTab={(nextTab) =>
                void loadInspectorTab(inspector, nextTab)}
              onReloadLogs={(tail, timestamps) =>
                void loadInspectorTab(inspector, "logs", tail, timestamps)}
              onOpenShell={onOpenTerminal
                ? (c) =>
                  onOpenTerminal(
                    c.runtime,
                    ["exec", "-it", c.id, "/bin/sh"],
                    `${c.name} shell`,
                  )
                : undefined}
            />
          )}
        </div>
      </div>

      <footer class="ctr-footer" data-testid="ctr-footer">
        <div class="ctr-footer-left">
          <span
            class={`ctr-engine-pill is-${eng?.engineState ?? "stopped"}`}
          >
            <span class="ctr-engine-dot" />
            {engRunning
              ? "Engine running"
              : eng?.engineState === "resource-saver"
              ? "Resource Saver"
              : eng?.engineState === "missing"
              ? "No runtime found"
              : "Engine stopped"}
          </span>
          {(snap?.contexts?.length ?? 0) > 1 && backend.contextUse && (
            <select
              class="ctr-context-select"
              aria-label="Docker context"
              value={snap!.contexts!.find((c) => c.current)?.name ?? ""}
              onChange={(e) => {
                const name = e.currentTarget.value;
                void withBusy(`ctx:${name}`, async () => {
                  const res = await backend.contextUse!({ name });
                  if (!res.ok) setError(res.error ?? "Context switch failed");
                  else {
                    setNotice(`Switched context → ${name}`);
                    await refresh();
                  }
                });
              }}
            >
              {snap!.contexts!.map((c) => (
                <option key={c.name} value={c.name}>
                  ctx: {c.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div class="ctr-footer-stats">
          {eng && engRunning && (
            <>
              <span>
                RAM{" "}
                <strong>
                  {formatByteSize(eng.memUsedBytes)}
                  {eng.memTotalBytes > 0
                    ? ` / ${formatByteSize(eng.memTotalBytes)}`
                    : ""}
                </strong>
              </span>
              <span>
                CPU <strong>{eng.cpuTotalPercent.toFixed(2)}%</strong>
              </span>
              <span>
                Disk <strong>{formatByteSize(eng.diskUsedBytes)}</strong>
              </span>
            </>
          )}
          {onOpenTerminal && (
            <button
              type="button"
              class="ctr-footer-term"
              title="Open terminal shell"
              onClick={() => onOpenTerminal("sh", [], "Docker CLI")}
            >
              &gt;_
            </button>
          )}
        </div>
      </footer>

      {runImage && (
        <RunContainerModal
          runtime={runtime}
          image={runImage}
          busy={busyKey === "run"}
          onRun={runFromImage}
          onClose={() => setRunImage(null)}
        />
      )}

      {createKind && (
        <CreateResourceModal
          kind={createKind}
          busy={busyKey === "create-res"}
          onClose={() => setCreateKind(null)}
          onCreate={(payload) =>
            void withBusy("create-res", async () => {
              if (createKind === "volume" && backend.volumesCreate) {
                const res = await backend.volumesCreate({
                  runtime,
                  name: payload.name,
                  driver: payload.driver,
                });
                if (!res.ok) setError(res.error ?? "Could not create volume");
                else {
                  setCreateKind(null);
                  setNotice(`Created volume ${payload.name}`);
                  await refresh();
                }
              } else if (createKind === "network" && backend.networksCreate) {
                const res = await backend.networksCreate({
                  runtime,
                  name: payload.name,
                  driver: payload.driver,
                  subnet: payload.subnet,
                });
                if (!res.ok) setError(res.error ?? "Could not create network");
                else {
                  setCreateKind(null);
                  setNotice(`Created network ${payload.name}`);
                  await refresh();
                }
              }
            })}
        />
      )}
    </div>
  );
}
