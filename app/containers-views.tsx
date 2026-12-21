// Section views for Qutty's Docker / Podman Desktop Workbench tile.

import { useMemo, useState } from "denext";
import {
  type ComposeActionKind,
  type ComposeStackEntry,
  type ContainerAction,
  type ContainerEntry,
  type ContainerRuntime,
  type DiskUsageRow,
  formatByteSize,
  type HubSearchResult,
  type ImageEntry,
  type ListeningPortEntry,
  localhostUrlForPort,
  type NetworkEntry,
  type PruneScope,
  type VolumeEntry,
} from "../lib/containers/parse.ts";

export function ContainersSection(props: {
  containers: readonly ContainerEntry[];
  busyKey: string | null;
  selectedId?: string;
  onAction(c: ContainerEntry, action: ContainerAction): void;
  onBulkAction(list: readonly ContainerEntry[], action: ContainerAction): void;
  onInspect(
    c: ContainerEntry,
    tab: "logs" | "inspect" | "stats" | "files",
  ): void;
  onExec?(c: ContainerEntry): void;
  onOpenUrl?(url: string): void;
  onComposeAction(project: string, action: ComposeActionKind): void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [stateFilter, setStateFilter] = useState<"all" | "running" | "stopped">(
    "all",
  );
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const list = useMemo(() => {
    if (stateFilter === "running") {
      return props.containers.filter((c) => c.state === "running");
    }
    if (stateFilter === "stopped") {
      return props.containers.filter((c) => c.state !== "running");
    }
    return props.containers;
  }, [props.containers, stateFilter]);

  const groups = useMemo(() => {
    const byProject = new Map<string, ContainerEntry[]>();
    const standalone: ContainerEntry[] = [];
    for (const c of list) {
      if (c.composeProject) {
        const arr = byProject.get(c.composeProject) ?? [];
        arr.push(c);
        byProject.set(c.composeProject, arr);
      } else {
        standalone.push(c);
      }
    }
    return {
      stacks: [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b)),
      standalone,
    };
  }, [list]);

  const selectedList = list.filter((c) => selected.has(c.id));
  const toggleOne = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected((cur) =>
      cur.size === list.length && list.length > 0
        ? new Set()
        : new Set(list.map((c) => c.id))
    );
  const toggleStack = (name: string) =>
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const renderRow = (c: ContainerEntry, nested: boolean) => (
    <tr
      key={c.id}
      class={`ctr-tr is-${c.state}${
        props.selectedId === c.id ? " is-selected" : ""
      }${nested ? " is-nested" : ""}`}
      data-testid="ctr-row"
    >
      <td class="ctr-col-check">
        <input
          type="checkbox"
          checked={selected.has(c.id)}
          onChange={() => toggleOne(c.id)}
          aria-label={`Select ${c.name}`}
        />
      </td>
      <td>
        <div class="ctr-name-cell">
          <span class={`ctr-dot is-${c.state}`} title={c.state} />
          <button
            type="button"
            class="ctr-link-name"
            onClick={() => props.onInspect(c, "logs")}
          >
            {c.name}
          </button>
          <code class="ctr-id-chip">{c.id.slice(0, 12)}</code>
        </div>
      </td>
      <td>
        <code class="ctr-img-ref">{c.image}</code>
      </td>
      <td>
        <span class={`ctr-state-pill is-${c.state}`}>
          {c.status || c.state}
        </span>
      </td>
      <td>
        <div class="ctr-ports">
          {c.ports.length === 0
            ? <span class="ctr-muted">—</span>
            : c.ports.map((p, idx) => (
              <button
                key={`${c.id}:${p.raw}:${idx}`}
                type="button"
                class="ctr-port-chip"
                disabled={!p.hostPort || !props.onOpenUrl}
                title={p.hostPort
                  ? `Open localhost:${p.hostPort} in Qutty Web Tile`
                  : p.raw}
                onClick={() =>
                  p.hostPort &&
                  props.onOpenUrl?.(localhostUrlForPort(p.hostPort))}
              >
                {p.hostPort
                  ? `:${p.hostPort}`
                  : `${p.containerPort}/${p.protocol}`}
              </button>
            ))}
        </div>
      </td>
      <td class="ctr-num">
        {c.cpuPercent !== undefined
          ? `${c.cpuPercent.toFixed(1)}%`
          : <span class="ctr-muted">—</span>}
      </td>
      <td class="ctr-num">
        {c.memUsage
          ? c.memUsage.split("/")[0].trim()
          : <span class="ctr-muted">—</span>}
      </td>
      <td class="ctr-ops">
        {c.state === "running"
          ? (
            <>
              {props.onExec && (
                <button
                  type="button"
                  class="ctr-icon-btn"
                  title="Exec interactive shell in Qutty terminal"
                  onClick={() => props.onExec!(c)}
                >
                  &gt;_
                </button>
              )}
              <button
                type="button"
                class="ctr-icon-btn"
                title="Pause"
                disabled={props.busyKey !== null}
                onClick={() => props.onAction(c, "pause")}
              >
                ⏸
              </button>
              <button
                type="button"
                class="ctr-icon-btn"
                title="Restart"
                disabled={props.busyKey !== null}
                onClick={() => props.onAction(c, "restart")}
              >
                ↻
              </button>
              <button
                type="button"
                class="ctr-icon-btn"
                title="Stop"
                disabled={props.busyKey !== null}
                onClick={() => props.onAction(c, "stop")}
              >
                ■
              </button>
            </>
          )
          : c.state === "paused"
          ? (
            <button
              type="button"
              class="ctr-icon-btn is-accent"
              title="Resume"
              disabled={props.busyKey !== null}
              onClick={() => props.onAction(c, "unpause")}
            >
              ▶
            </button>
          )
          : (
            <button
              type="button"
              class="ctr-icon-btn is-accent"
              title="Start"
              disabled={props.busyKey !== null}
              onClick={() => props.onAction(c, "start")}
            >
              ▶
            </button>
          )}
        <button
          type="button"
          class="ctr-icon-btn"
          title="Logs"
          onClick={() => props.onInspect(c, "logs")}
        >
          Logs
        </button>
        <button
          type="button"
          class="ctr-icon-btn"
          title="Inspect"
          onClick={() => props.onInspect(c, "inspect")}
        >
          Inspect
        </button>
        <button
          type="button"
          class="ctr-icon-btn is-danger"
          title="Delete container"
          disabled={props.busyKey !== null}
          onClick={() => props.onAction(c, "remove")}
        >
          🗑
        </button>
      </td>
    </tr>
  );

  return (
    <div class="ctr-section">
      <div class="ctr-subbar">
        <div class="ctr-pill-group">
          {(["all", "running", "stopped"] as const).map((f) => (
            <button
              key={f}
              type="button"
              class={`ctr-filter-pill${stateFilter === f ? " is-active" : ""}`}
              onClick={() => setStateFilter(f)}
            >
              {f === "all"
                ? `All (${props.containers.length})`
                : f === "running"
                ? `Running (${
                  props.containers.filter((c) => c.state === "running").length
                })`
                : `Stopped (${
                  props.containers.filter((c) => c.state !== "running").length
                })`}
            </button>
          ))}
        </div>
        {selectedList.length > 0 && (
          <div class="ctr-bulk-bar">
            <span>{selectedList.length} selected</span>
            <button
              type="button"
              class="editor-btn"
              disabled={props.busyKey !== null}
              onClick={() => {
                props.onBulkAction(selectedList, "start");
                setSelected(new Set());
              }}
            >
              Start
            </button>
            <button
              type="button"
              class="editor-btn"
              disabled={props.busyKey !== null}
              onClick={() => {
                props.onBulkAction(selectedList, "stop");
                setSelected(new Set());
              }}
            >
              Stop
            </button>
            <button
              type="button"
              class="editor-btn is-danger"
              disabled={props.busyKey !== null}
              onClick={() => {
                props.onBulkAction(selectedList, "remove");
                setSelected(new Set());
              }}
            >
              Delete
            </button>
          </div>
        )}
      </div>

      {list.length === 0
        ? (
          <div class="ctr-empty">
            No containers found matching filter. Switch to{" "}
            <strong>Images</strong> or <strong>Registry / Hub</strong>{" "}
            to run one!
          </div>
        )
        : (
          <table class="ctr-table">
            <thead>
              <tr>
                <th class="ctr-col-check">
                  <input
                    type="checkbox"
                    checked={selected.size === list.length && list.length > 0}
                    onChange={toggleAll}
                    aria-label="Select all containers"
                  />
                </th>
                <th>Name</th>
                <th>Image</th>
                <th>Status</th>
                <th>Port(s)</th>
                <th class="ctr-num">CPU</th>
                <th class="ctr-num">Memory</th>
                <th class="ctr-col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {groups.stacks.map(([project, members]) => {
                const running = members.filter((m) =>
                  m.state === "running"
                ).length;
                const isClosed = collapsed.has(project);
                return [
                  <tr key={`stack:${project}`} class="ctr-stack-row">
                    <td />
                    <td colSpan={6}>
                      <button
                        type="button"
                        class="ctr-stack-toggle"
                        onClick={() => toggleStack(project)}
                      >
                        <span>{isClosed ? "▸" : "▾"}</span>
                        <strong>{project}</strong>
                        <span class="ctr-stack-badge">
                          Compose · {running}/{members.length} running
                        </span>
                      </button>
                    </td>
                    <td class="ctr-ops">
                      <button
                        type="button"
                        class="ctr-icon-btn is-accent"
                        title={`Start stack ${project}`}
                        disabled={props.busyKey !== null}
                        onClick={() => props.onComposeAction(project, "up")}
                      >
                        ▶
                      </button>
                      <button
                        type="button"
                        class="ctr-icon-btn"
                        title={`Restart stack ${project}`}
                        disabled={props.busyKey !== null}
                        onClick={() =>
                          props.onComposeAction(project, "restart")}
                      >
                        ↻
                      </button>
                      <button
                        type="button"
                        class="ctr-icon-btn"
                        title={`Stop stack ${project}`}
                        disabled={props.busyKey !== null}
                        onClick={() => props.onComposeAction(project, "stop")}
                      >
                        ■
                      </button>
                    </td>
                  </tr>,
                  ...(isClosed ? [] : members.map((m) => renderRow(m, true))),
                ];
              })}
              {groups.standalone.map((c) => renderRow(c, false))}
            </tbody>
          </table>
        )}
    </div>
  );
}

export function ImagesSection(props: {
  images: readonly ImageEntry[];
  busyKey: string | null;
  onRun(imageRef: string): void;
  onPull(imageRef: string): void;
  onRemove(img: ImageEntry, force?: boolean): void;
  onBulkRemove(imgs: readonly ImageEntry[]): void;
  onInspect(img: ImageEntry, tab: "layers" | "inspect"): void;
  onPrune(): void;
}) {
  const [usageFilter, setUsageFilter] = useState<"all" | "in-use" | "unused">(
    "all",
  );
  const [pullRef, setPullRef] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const totalBytes = props.images.reduce((a, i) => a + i.sizeBytes, 0);
  const inUseBytes = props.images
    .filter((i) => i.inUse)
    .reduce((a, i) => a + i.sizeBytes, 0);
  const pct = totalBytes > 0
    ? Math.min(100, (inUseBytes / totalBytes) * 100)
    : 0;

  const list = useMemo(() => {
    if (usageFilter === "in-use") return props.images.filter((i) => i.inUse);
    if (usageFilter === "unused") return props.images.filter((i) => !i.inUse);
    return props.images;
  }, [props.images, usageFilter]);

  const selectedImgs = list.filter((i) => selected.has(`${i.id}:${i.tag}`));

  return (
    <div class="ctr-section" data-testid="ctr-images">
      <div class="ctr-usage-header">
        <div class="ctr-usage-bar-wrap">
          <div class="ctr-usage-track">
            <div class="ctr-usage-fill" style={{ width: `${pct}%` }} />
          </div>
          <div class="ctr-usage-meta">
            <span>
              <strong>{formatByteSize(inUseBytes)}</strong> /{" "}
              {formatByteSize(totalBytes)} in use
            </span>
            <span class="ctr-muted">{props.images.length} images</span>
          </div>
        </div>
        <form
          class="ctr-pull-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pullRef.trim()) return;
            props.onPull(pullRef.trim());
            setPullRef("");
          }}
        >
          <input
            type="text"
            class="ctr-search-sm"
            placeholder="Pull image (e.g. postgres:16-alpine)…"
            value={pullRef}
            onInput={(e) => setPullRef(e.currentTarget.value)}
          />
          <button
            type="submit"
            class="editor-btn is-primary"
            disabled={props.busyKey !== null || !pullRef.trim()}
          >
            {props.busyKey?.startsWith("pull:") ? "Pulling…" : "Pull"}
          </button>
          <button
            type="button"
            class="editor-btn"
            disabled={props.busyKey !== null}
            onClick={props.onPrune}
            title="Remove dangling / unused images"
          >
            Prune Unused
          </button>
        </form>
      </div>

      <div class="ctr-subbar">
        <div class="ctr-pill-group">
          {(["all", "in-use", "unused"] as const).map((f) => (
            <button
              key={f}
              type="button"
              class={`ctr-filter-pill${usageFilter === f ? " is-active" : ""}`}
              onClick={() => setUsageFilter(f)}
            >
              {f === "all"
                ? `All (${props.images.length})`
                : f === "in-use"
                ? `In use (${props.images.filter((i) => i.inUse).length})`
                : `Unused (${props.images.filter((i) => !i.inUse).length})`}
            </button>
          ))}
        </div>
        {selectedImgs.length > 0 && (
          <div class="ctr-bulk-bar">
            <span>{selectedImgs.length} selected</span>
            <button
              type="button"
              class="editor-btn is-danger"
              disabled={props.busyKey !== null}
              onClick={() => {
                props.onBulkRemove(selectedImgs);
                setSelected(new Set());
              }}
            >
              Delete Selected
            </button>
          </div>
        )}
      </div>

      {list.length === 0
        ? <div class="ctr-empty">No local images found.</div>
        : (
          <table class="ctr-table">
            <thead>
              <tr>
                <th class="ctr-col-check">
                  <input
                    type="checkbox"
                    checked={selected.size === list.length && list.length > 0}
                    onChange={() =>
                      setSelected((cur) =>
                        cur.size === list.length
                          ? new Set()
                          : new Set(list.map((i) => `${i.id}:${i.tag}`))
                      )}
                  />
                </th>
                <th>Name</th>
                <th>Tag</th>
                <th>Image ID</th>
                <th>Created</th>
                <th class="ctr-num">Size</th>
                <th class="ctr-col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((img) => {
                const key = `${img.id}:${img.tag}`;
                const fullRef = img.tag !== "<none>"
                  ? `${img.repository}:${img.tag}`
                  : img.id;
                return (
                  <tr key={key} class="ctr-tr">
                    <td class="ctr-col-check">
                      <input
                        type="checkbox"
                        checked={selected.has(key)}
                        onChange={() =>
                          setSelected((cur) => {
                            const next = new Set(cur);
                            if (next.has(key)) next.delete(key);
                            else next.add(key);
                            return next;
                          })}
                      />
                    </td>
                    <td>
                      <div class="ctr-name-cell">
                        <span
                          class={`ctr-dot ${
                            img.inUse ? "is-running" : "is-exited"
                          }`}
                          title={img.inUse ? "In use by a container" : "Unused"}
                        />
                        <button
                          type="button"
                          class="ctr-link-name"
                          onClick={() => props.onInspect(img, "layers")}
                        >
                          {img.repository}
                        </button>
                      </div>
                    </td>
                    <td>
                      <code class="ctr-tag-chip">{img.tag}</code>
                    </td>
                    <td>
                      <code class="ctr-id-chip">{img.id}</code>
                    </td>
                    <td class="ctr-muted">{img.created}</td>
                    <td class="ctr-num">{img.size}</td>
                    <td class="ctr-ops">
                      <button
                        type="button"
                        class="ctr-icon-btn is-accent"
                        title={`Run container from ${fullRef}`}
                        onClick={() => props.onRun(fullRef)}
                      >
                        ▶ Run
                      </button>
                      <button
                        type="button"
                        class="ctr-icon-btn"
                        title="Image layers"
                        onClick={() => props.onInspect(img, "layers")}
                      >
                        Layers
                      </button>
                      <button
                        type="button"
                        class="ctr-icon-btn"
                        title="Inspect image"
                        onClick={() => props.onInspect(img, "inspect")}
                      >
                        Inspect
                      </button>
                      <button
                        type="button"
                        class="ctr-icon-btn is-danger"
                        title="Delete image"
                        disabled={props.busyKey !== null}
                        onClick={() => props.onRemove(img)}
                      >
                        🗑
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
    </div>
  );
}

export function VolumesSection(props: {
  volumes: readonly VolumeEntry[];
  runtime: ContainerRuntime;
  busyKey: string | null;
  onCreate(): void;
  onRemove(v: VolumeEntry): void;
  onInspect(v: VolumeEntry): void;
  onPrune(): void;
  onBrowseVolume?(v: VolumeEntry): void;
}) {
  return (
    <div class="ctr-section" data-testid="ctr-volumes">
      <div class="ctr-subbar">
        <span class="ctr-muted">{props.volumes.length} volumes</span>
        <div class="ctr-ops">
          <button
            type="button"
            class="editor-btn is-primary"
            onClick={props.onCreate}
          >
            + Create Volume
          </button>
          <button
            type="button"
            class="editor-btn"
            disabled={props.busyKey !== null}
            onClick={props.onPrune}
          >
            Prune Unused
          </button>
        </div>
      </div>
      {props.volumes.length === 0
        ? <div class="ctr-empty">No volumes found.</div>
        : (
          <table class="ctr-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Driver</th>
                <th>Status</th>
                <th>Mountpoint</th>
                <th class="ctr-col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {props.volumes.map((v) => (
                <tr key={v.name} class="ctr-tr">
                  <td>
                    <button
                      type="button"
                      class="ctr-link-name"
                      onClick={() => props.onInspect(v)}
                    >
                      {v.name}
                    </button>
                  </td>
                  <td>
                    <code>{v.driver}</code>
                  </td>
                  <td>
                    <span
                      class={`ctr-state-pill ${
                        v.inUse ? "is-running" : "is-exited"
                      }`}
                    >
                      {v.inUse ? "In use" : "Unused"}
                    </span>
                  </td>
                  <td>
                    <code class="ctr-mount-path">{v.mountpoint || "—"}</code>
                  </td>
                  <td class="ctr-ops">
                    {props.onBrowseVolume && (
                      <button
                        type="button"
                        class="ctr-icon-btn"
                        title="Mount volume in an interactive Alpine shell"
                        onClick={() => props.onBrowseVolume!(v)}
                      >
                        &gt;_ Browse
                      </button>
                    )}
                    <button
                      type="button"
                      class="ctr-icon-btn"
                      onClick={() => props.onInspect(v)}
                    >
                      Inspect
                    </button>
                    <button
                      type="button"
                      class="ctr-icon-btn is-danger"
                      disabled={props.busyKey !== null}
                      onClick={() => props.onRemove(v)}
                    >
                      🗑
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </div>
  );
}

export function NetworksSection(props: {
  networks: readonly NetworkEntry[];
  busyKey: string | null;
  onCreate(): void;
  onRemove(n: NetworkEntry): void;
  onInspect(n: NetworkEntry): void;
  onPrune(): void;
}) {
  return (
    <div class="ctr-section" data-testid="ctr-networks">
      <div class="ctr-subbar">
        <span class="ctr-muted">{props.networks.length} networks</span>
        <div class="ctr-ops">
          <button
            type="button"
            class="editor-btn is-primary"
            onClick={props.onCreate}
          >
            + Create Network
          </button>
          <button
            type="button"
            class="editor-btn"
            disabled={props.busyKey !== null}
            onClick={props.onPrune}
          >
            Prune Unused
          </button>
        </div>
      </div>
      {props.networks.length === 0
        ? <div class="ctr-empty">No networks found.</div>
        : (
          <table class="ctr-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>ID</th>
                <th>Driver</th>
                <th>Scope</th>
                <th>Subnet</th>
                <th class="ctr-col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {props.networks.map((n) => (
                <tr key={n.id + n.name} class="ctr-tr">
                  <td>
                    <button
                      type="button"
                      class="ctr-link-name"
                      onClick={() => props.onInspect(n)}
                    >
                      {n.name}
                    </button>
                    {n.builtIn && <span class="ctr-stack-badge">built-in</span>}
                  </td>
                  <td>
                    <code class="ctr-id-chip">{n.id}</code>
                  </td>
                  <td>
                    <code>{n.driver}</code>
                  </td>
                  <td class="ctr-muted">{n.scope}</td>
                  <td>
                    <code>{n.subnet || "—"}</code>
                  </td>
                  <td class="ctr-ops">
                    <button
                      type="button"
                      class="ctr-icon-btn"
                      onClick={() => props.onInspect(n)}
                    >
                      Inspect
                    </button>
                    {!n.builtIn && (
                      <button
                        type="button"
                        class="ctr-icon-btn is-danger"
                        disabled={props.busyKey !== null}
                        onClick={() => props.onRemove(n)}
                      >
                        🗑
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </div>
  );
}

export function ComposeSection(props: {
  stacks: readonly ComposeStackEntry[];
  busyKey: string | null;
  onAction(project: string, action: ComposeActionKind): void;
  onOpenLogs?(project: string): void;
}) {
  return (
    <div class="ctr-section" data-testid="ctr-compose">
      {props.stacks.length === 0
        ? (
          <div class="ctr-empty">
            No Compose stacks detected. Containers started with{" "}
            <code>docker compose up</code> appear here automatically.
          </div>
        )
        : (
          <table class="ctr-table">
            <thead>
              <tr>
                <th>Stack</th>
                <th>Status</th>
                <th>Config Files</th>
                <th class="ctr-col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {props.stacks.map((s) => (
                <tr key={s.name} class="ctr-tr">
                  <td>
                    <div class="ctr-name-cell">
                      <span
                        class={`ctr-dot ${
                          s.running > 0 ? "is-running" : "is-exited"
                        }`}
                      />
                      <strong>{s.name}</strong>
                    </div>
                  </td>
                  <td>
                    <span
                      class={`ctr-state-pill ${
                        s.running > 0 ? "is-running" : "is-exited"
                      }`}
                    >
                      {s.status || `${s.running}/${s.total} running`}
                    </span>
                  </td>
                  <td>
                    <code class="ctr-mount-path">
                      {s.configFiles || "(detected via container labels)"}
                    </code>
                  </td>
                  <td class="ctr-ops">
                    <button
                      type="button"
                      class="ctr-icon-btn is-accent"
                      disabled={props.busyKey !== null}
                      onClick={() => props.onAction(s.name, "up")}
                    >
                      ▶ Start
                    </button>
                    <button
                      type="button"
                      class="ctr-icon-btn"
                      disabled={props.busyKey !== null}
                      onClick={() => props.onAction(s.name, "restart")}
                    >
                      ↻ Restart
                    </button>
                    <button
                      type="button"
                      class="ctr-icon-btn"
                      disabled={props.busyKey !== null}
                      onClick={() => props.onAction(s.name, "stop")}
                    >
                      ■ Stop
                    </button>
                    {props.onOpenLogs && (
                      <button
                        type="button"
                        class="ctr-icon-btn"
                        onClick={() => props.onOpenLogs!(s.name)}
                      >
                        Logs &gt;_
                      </button>
                    )}
                    <button
                      type="button"
                      class="ctr-icon-btn is-danger"
                      disabled={props.busyKey !== null}
                      onClick={() => props.onAction(s.name, "down")}
                    >
                      Down
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </div>
  );
}

export function BuildsDiskSection(props: {
  rows: readonly DiskUsageRow[];
  busyKey: string | null;
  onPrune(scope: PruneScope): void;
}) {
  const totalBytes = props.rows.reduce((a, r) => a + r.sizeBytes, 0);
  const reclaimBytes = props.rows.reduce((a, r) => a + r.reclaimableBytes, 0);

  const scopeFor = (t: DiskUsageRow["type"]): PruneScope => {
    switch (t) {
      case "Images":
        return "images";
      case "Containers":
        return "containers";
      case "Local Volumes":
        return "volumes";
      case "Build Cache":
        return "build-cache";
    }
  };

  return (
    <div class="ctr-section" data-testid="ctr-builds">
      <div class="ctr-subbar">
        <div>
          <strong>{formatByteSize(totalBytes)}</strong> total disk used ·{" "}
          <span class="ctr-accent-text">
            {formatByteSize(reclaimBytes)} reclaimable
          </span>
        </div>
        <div class="ctr-ops">
          <button
            type="button"
            class="editor-btn"
            disabled={props.busyKey !== null}
            onClick={() => props.onPrune("build-cache")}
          >
            Prune Build Cache
          </button>
          <button
            type="button"
            class="editor-btn is-danger"
            disabled={props.busyKey !== null}
            onClick={() => props.onPrune("all")}
          >
            System Prune
          </button>
        </div>
      </div>

      {props.rows.length === 0
        ? (
          <div class="ctr-empty">
            Disk usage breakdown unavailable for this runtime.
          </div>
        )
        : (
          <div class="ctr-df-grid">
            {props.rows.map((r) => (
              <div key={r.type} class="ctr-df-card">
                <div class="ctr-df-top">
                  <strong>{r.type}</strong>
                  <span class="ctr-muted">
                    {r.active} active / {r.totalCount} total
                  </span>
                </div>
                <div class="ctr-df-size">{r.size}</div>
                <div class="ctr-usage-track">
                  <div
                    class="ctr-usage-fill is-reclaim"
                    style={{ width: `${Math.min(100, r.reclaimablePercent)}%` }}
                  />
                </div>
                <div class="ctr-df-foot">
                  <span class="ctr-muted">
                    Reclaimable: <strong>{r.reclaimable}</strong> (
                    {r.reclaimablePercent}%)
                  </span>
                  <button
                    type="button"
                    class="ctr-icon-btn"
                    disabled={props.busyKey !== null}
                    onClick={() => props.onPrune(scopeFor(r.type))}
                  >
                    Prune
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
    </div>
  );
}

export function HubSection(props: {
  results: readonly HubSearchResult[];
  searching: boolean;
  busyKey: string | null;
  onSearch(query: string): void;
  onPull(ref: string): void;
}) {
  const [query, setQuery] = useState("");
  const [directRef, setDirectRef] = useState("");

  return (
    <div class="ctr-section" data-testid="ctr-hub">
      <div class="ctr-hub-bars">
        <form
          class="ctr-pull-form is-grow"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) props.onSearch(query.trim());
          }}
        >
          <input
            type="text"
            class="ctr-input"
            placeholder="Search Docker Hub (e.g. postgres, redis, nginx, deno)…"
            value={query}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
          <button
            type="submit"
            class="editor-btn is-primary"
            disabled={props.searching || !query.trim()}
          >
            {props.searching ? "Searching…" : "Search Hub"}
          </button>
        </form>
        <form
          class="ctr-pull-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (directRef.trim()) {
              props.onPull(directRef.trim());
              setDirectRef("");
            }
          }}
        >
          <input
            type="text"
            class="ctr-input"
            placeholder="Pull any registry ref (ghcr.io/…)"
            value={directRef}
            onInput={(e) => setDirectRef(e.currentTarget.value)}
          />
          <button
            type="submit"
            class="editor-btn"
            disabled={props.busyKey !== null || !directRef.trim()}
          >
            Pull Ref
          </button>
        </form>
      </div>

      {props.results.length === 0
        ? (
          <div class="ctr-empty">
            Search Docker Hub above, or pull directly from Docker Hub, GHCR,
            ECR, Quay, or any private registry.
          </div>
        )
        : (
          <table class="ctr-table">
            <thead>
              <tr>
                <th>Repository</th>
                <th>Description</th>
                <th class="ctr-num">Stars</th>
                <th class="ctr-col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {props.results.map((r) => (
                <tr key={r.name} class="ctr-tr">
                  <td>
                    <div class="ctr-name-cell">
                      <strong>{r.name}</strong>
                      {r.official && (
                        <span class="ctr-official-badge">Official</span>
                      )}
                    </div>
                  </td>
                  <td class="ctr-muted">{r.description || "—"}</td>
                  <td class="ctr-num">★ {r.stars.toLocaleString()}</td>
                  <td class="ctr-ops">
                    <button
                      type="button"
                      class="ctr-icon-btn is-accent"
                      disabled={props.busyKey !== null}
                      onClick={() => props.onPull(`${r.name}:latest`)}
                    >
                      {props.busyKey === `pull:${r.name}:latest`
                        ? "Pulling…"
                        : "↓ Pull"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </div>
  );
}

export function PortsSection(props: {
  ports: readonly ListeningPortEntry[];
  busyKey: string | null;
  onOpenUrl?(url: string): void;
  onKill(pid: number, port: number): void;
}) {
  return (
    <div class="ctr-section">
      <table class="ctr-table ctr-ports-table" data-testid="ctr-ports-table">
        <thead>
          <tr>
            <th>Port</th>
            <th>Process</th>
            <th>PID</th>
            <th>Bind</th>
            <th class="ctr-col-actions">Actions</th>
          </tr>
        </thead>
        <tbody>
          {props.ports.map((p) => (
            <tr key={`${p.pid}:${p.port}:${p.address}`} class="ctr-tr">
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
                {p.url && props.onOpenUrl && (
                  <button
                    type="button"
                    class="ctr-icon-btn is-accent"
                    onClick={() => props.onOpenUrl!(p.url!)}
                  >
                    Open Web Tile
                  </button>
                )}
                {p.pid > 1 && (
                  <button
                    type="button"
                    class="ctr-icon-btn is-danger"
                    disabled={props.busyKey !== null}
                    onClick={() => props.onKill(p.pid, p.port)}
                    title={`Send SIGTERM to PID ${p.pid}`}
                  >
                    Stop PID
                  </button>
                )}
              </td>
            </tr>
          ))}
          {props.ports.length === 0 && (
            <tr>
              <td colSpan={5} class="ctr-empty">
                No local listening TCP ports detected.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
