// Container / Image / Volume / Network Detail Inspector Drawer & Run/Create Modals.

import { useMemo, useState } from "denext";
import {
  type ContainerEntry,
  type ContainerFileChange,
  type ContainerRuntime,
  type ImageHistoryRow,
  type InspectTargetKind,
  type RunContainerSpec,
} from "../lib/containers/parse.ts";

export interface InspectorState {
  kind: InspectTargetKind;
  id: string;
  name: string;
  tab: "logs" | "inspect" | "stats" | "files" | "layers";
  container?: ContainerEntry;
  logs?: string;
  logsTimestamps?: boolean;
  logsTail?: number;
  inspectJson?: string;
  diff?: ContainerFileChange[];
  layers?: ImageHistoryRow[];
  loading?: boolean;
  error?: string;
}

interface ParsedContainerSummary {
  image?: string;
  restart?: string;
  cmd?: string;
  env: string[];
  mounts: string[];
  networks: string[];
}

function summarizeInspectJson(raw?: string): ParsedContainerSummary | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const obj = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!obj || typeof obj !== "object") return null;
    const cfg = (obj.Config ?? {}) as Record<string, unknown>;
    const hostCfg = (obj.HostConfig ?? {}) as Record<string, unknown>;
    const restartObj = (hostCfg.RestartPolicy ?? {}) as Record<string, unknown>;
    const env = Array.isArray(cfg.Env) ? cfg.Env.map(String) : [];
    const mounts = Array.isArray(obj.Mounts)
      ? obj.Mounts.map((m: Record<string, unknown>) =>
        `${String(m.Source ?? m.Name ?? "")} → ${String(m.Destination ?? "")}`
      )
      : [];
    const netObj = (obj.NetworkSettings?.Networks ?? {}) as Record<
      string,
      unknown
    >;
    const networks = Object.keys(netObj);
    const cmdArr = Array.isArray(cfg.Cmd) ? cfg.Cmd.map(String).join(" ") : "";
    return {
      image: typeof cfg.Image === "string" ? cfg.Image : undefined,
      restart: typeof restartObj.Name === "string"
        ? restartObj.Name
        : undefined,
      cmd: cmdArr || undefined,
      env,
      mounts,
      networks,
    };
  } catch {
    return null;
  }
}

export function ContainerDetailDrawer(props: {
  inspector: InspectorState;
  onClose(): void;
  onSelectTab(tab: InspectorState["tab"]): void;
  onReloadLogs(tail: number, timestamps: boolean): void;
  onOpenShell?(c: ContainerEntry): void;
}) {
  const { inspector } = props;
  const [logSearch, setLogSearch] = useState("");
  const [copied, setCopied] = useState(false);

  const filteredLogs = useMemo(() => {
    const text = inspector.logs ?? "";
    const q = logSearch.trim().toLowerCase();
    if (!q) return text;
    return text.split("\n").filter((l) => l.toLowerCase().includes(q)).join(
      "\n",
    );
  }, [inspector.logs, logSearch]);

  const summary = useMemo(
    () =>
      inspector.kind === "container"
        ? summarizeInspectJson(inspector.inspectJson)
        : null,
    [inspector.kind, inspector.inspectJson],
  );

  const copyText = (text: string) => {
    void globalThis.navigator?.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }).catch(() => {});
  };

  const tabs: { id: InspectorState["tab"]; label: string }[] =
    inspector.kind === "container"
      ? [
        { id: "logs", label: "Logs" },
        { id: "inspect", label: "Inspect" },
        { id: "stats", label: "Stats" },
        { id: "files", label: "Files" },
      ]
      : inspector.kind === "image"
      ? [
        { id: "layers", label: "Layers" },
        { id: "inspect", label: "Inspect" },
      ]
      : [{ id: "inspect", label: "Inspect" }];

  return (
    <section class="ctr-drawer" data-testid="ctr-drawer">
      <div class="ctr-drawer-head">
        <div class="ctr-drawer-title">
          <span class="ctr-drawer-kind">{inspector.kind}</span>
          <strong>{inspector.name}</strong>
          <code class="ctr-id-chip">{inspector.id.slice(0, 12)}</code>
        </div>
        <div class="ctr-drawer-tabs" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={inspector.tab === t.id}
              class={`ctr-drawer-tab${
                inspector.tab === t.id ? " is-active" : ""
              }`}
              onClick={() => props.onSelectTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div class="ctr-drawer-actions">
          {inspector.container?.state === "running" && props.onOpenShell && (
            <button
              type="button"
              class="editor-btn"
              onClick={() => props.onOpenShell!(inspector.container!)}
            >
              Exec &gt;_
            </button>
          )}
          <button
            type="button"
            class="editor-btn"
            aria-label="Close inspector"
            onClick={props.onClose}
          >
            ×
          </button>
        </div>
      </div>

      {inspector.error && (
        <div class="ctr-banner is-error">{inspector.error}</div>
      )}

      {inspector.tab === "logs" && (
        <div class="ctr-drawer-pane" data-testid="ctr-logs">
          <div class="ctr-logs-toolbar">
            <input
              type="text"
              class="ctr-search-sm"
              placeholder="Filter logs…"
              value={logSearch}
              onInput={(e) =>
                setLogSearch(e.currentTarget.value)}
            />
            <select
              class="ctr-select-sm"
              value={String(inspector.logsTail ?? 250)}
              onChange={(e) =>
                props.onReloadLogs(
                  Number(e.currentTarget.value),
                  Boolean(inspector.logsTimestamps),
                )}
            >
              <option value="100">Tail 100</option>
              <option value="250">Tail 250</option>
              <option value="500">Tail 500</option>
              <option value="1000">Tail 1000</option>
            </select>
            <label class="ctr-check-inline">
              <input
                type="checkbox"
                checked={Boolean(inspector.logsTimestamps)}
                onChange={(e) =>
                  props.onReloadLogs(
                    inspector.logsTail ?? 250,
                    e.currentTarget.checked,
                  )}
              />
              Timestamps
            </label>
            <button
              type="button"
              class="editor-btn"
              onClick={() =>
                props.onReloadLogs(
                  inspector.logsTail ?? 250,
                  Boolean(inspector.logsTimestamps),
                )}
            >
              Reload
            </button>
            <button
              type="button"
              class="editor-btn"
              onClick={() =>
                copyText(filteredLogs)}
            >
              {copied ? "Copied ✓" : "Copy"}
            </button>
          </div>
          <pre class="ctr-logs-pre">
            {inspector.loading
              ? "Loading logs…"
              : filteredLogs || "(no log output)"}
          </pre>
        </div>
      )}

      {inspector.tab === "inspect" && (
        <div class="ctr-drawer-pane">
          {summary && (
            <div class="ctr-inspect-summary">
              {summary.image && (
                <div>
                  <span class="ctr-kv-k">Image</span>
                  <code>{summary.image}</code>
                </div>
              )}
              {summary.restart && (
                <div>
                  <span class="ctr-kv-k">Restart</span>
                  <code>{summary.restart}</code>
                </div>
              )}
              {summary.cmd && (
                <div>
                  <span class="ctr-kv-k">Command</span>
                  <code>{summary.cmd}</code>
                </div>
              )}
              {summary.networks.length > 0 && (
                <div>
                  <span class="ctr-kv-k">Networks</span>
                  <code>{summary.networks.join(", ")}</code>
                </div>
              )}
              {summary.mounts.length > 0 && (
                <div>
                  <span class="ctr-kv-k">Mounts</span>
                  <code>{summary.mounts.slice(0, 4).join(" · ")}</code>
                </div>
              )}
              {summary.env.length > 0 && (
                <div>
                  <span class="ctr-kv-k">Env ({summary.env.length})</span>
                  <code>{summary.env.slice(0, 4).join(" · ")}</code>
                </div>
              )}
            </div>
          )}
          <div class="ctr-logs-toolbar">
            <span class="ctr-muted">Raw JSON</span>
            <button
              type="button"
              class="editor-btn"
              onClick={() => copyText(inspector.inspectJson ?? "")}
            >
              {copied ? "Copied ✓" : "Copy JSON"}
            </button>
          </div>
          <pre class="ctr-logs-pre">
            {inspector.loading
              ? "Inspecting…"
              : inspector.inspectJson || "(empty)"}
          </pre>
        </div>
      )}

      {inspector.tab === "stats" && inspector.container && (
        <div class="ctr-drawer-pane ctr-stats-grid">
          <div class="ctr-stat-card">
            <span class="ctr-kv-k">CPU Usage</span>
            <strong>
              {inspector.container.cpuPercent !== undefined
                ? `${inspector.container.cpuPercent.toFixed(2)}%`
                : "—"}
            </strong>
          </div>
          <div class="ctr-stat-card">
            <span class="ctr-kv-k">Memory</span>
            <strong>{inspector.container.memUsage ?? "—"}</strong>
            {inspector.container.memPercent !== undefined && (
              <span class="ctr-muted">
                {inspector.container.memPercent.toFixed(1)}% of limit
              </span>
            )}
          </div>
          <div class="ctr-stat-card">
            <span class="ctr-kv-k">Network I/O</span>
            <strong>{inspector.container.netIO || "—"}</strong>
          </div>
          <div class="ctr-stat-card">
            <span class="ctr-kv-k">Block I/O</span>
            <strong>{inspector.container.blockIO || "—"}</strong>
          </div>
          <div class="ctr-stat-card">
            <span class="ctr-kv-k">PIDs</span>
            <strong>{inspector.container.pids ?? "—"}</strong>
          </div>
          <div class="ctr-stat-card">
            <span class="ctr-kv-k">State</span>
            <strong>{inspector.container.status}</strong>
          </div>
        </div>
      )}

      {inspector.tab === "files" && (
        <div class="ctr-drawer-pane">
          {inspector.loading
            ? <div class="ctr-empty">Reading container filesystem diff…</div>
            : (inspector.diff?.length ?? 0) === 0
            ? (
              <div class="ctr-empty">
                No modified container filesystem paths (`docker diff` is clean).
              </div>
            )
            : (
              <ul class="ctr-diff-list">
                {inspector.diff!.slice(0, 300).map((f, idx) => (
                  <li key={`${f.kind}:${f.path}:${idx}`} class="ctr-diff-row">
                    <span class={`ctr-diff-badge is-${f.kind.toLowerCase()}`}>
                      {f.kind}
                    </span>
                    <code>{f.path}</code>
                  </li>
                ))}
              </ul>
            )}
        </div>
      )}

      {inspector.tab === "layers" && (
        <div class="ctr-drawer-pane">
          {inspector.loading
            ? <div class="ctr-empty">Loading image history…</div>
            : (inspector.layers?.length ?? 0) === 0
            ? <div class="ctr-empty">No image layers returned.</div>
            : (
              <table class="ctr-table">
                <thead>
                  <tr>
                    <th>Layer</th>
                    <th>Size</th>
                    <th>Created</th>
                    <th>Instruction</th>
                  </tr>
                </thead>
                <tbody>
                  {inspector.layers!.map((l, i) => (
                    <tr key={`${l.id}:${i}`}>
                      <td>
                        <code>{l.id}</code>
                      </td>
                      <td>
                        <code>{l.size}</code>
                      </td>
                      <td class="ctr-muted">{l.createdSince}</td>
                      <td>
                        <code class="ctr-layer-cmd">{l.createdBy}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </div>
      )}
    </section>
  );
}

export function RunContainerModal(props: {
  runtime: ContainerRuntime;
  image: string;
  busy: boolean;
  onRun(spec: RunContainerSpec): void;
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [portsRaw, setPortsRaw] = useState("");
  const [envRaw, setEnvRaw] = useState("");
  const [volsRaw, setVolsRaw] = useState("");
  const [restart, setRestart] = useState<RunContainerSpec["restart"]>("no");
  const [command, setCommand] = useState("");

  const splitLines = (s: string) =>
    s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  return (
    <div class="ctr-modal-backdrop" onClick={props.onClose}>
      <form
        class="ctr-modal"
        data-testid="ctr-run-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          props.onRun({
            runtime: props.runtime,
            image: props.image,
            ...(name.trim() ? { name: name.trim() } : {}),
            ...(portsRaw.trim() ? { ports: splitLines(portsRaw) } : {}),
            ...(envRaw.trim() ? { env: splitLines(envRaw) } : {}),
            ...(volsRaw.trim() ? { volumes: splitLines(volsRaw) } : {}),
            restart,
            ...(command.trim() ? { command: command.trim() } : {}),
          });
        }}
      >
        <div class="ctr-modal-head">
          <strong>Run New Container</strong>
          <button
            type="button"
            class="editor-btn"
            onClick={props.onClose}
          >
            ×
          </button>
        </div>
        <div class="ctr-modal-body">
          <div class="ctr-field">
            <label>Image</label>
            <code>{props.image}</code>
          </div>
          <div class="ctr-field">
            <label for="ctr-run-name">Container name (optional)</label>
            <input
              id="ctr-run-name"
              type="text"
              class="ctr-input"
              placeholder="my-service"
              value={name}
              onInput={(e) => setName(e.currentTarget.value)}
            />
          </div>
          <div class="ctr-field-row">
            <div class="ctr-field">
              <label for="ctr-run-ports">
                Ports (one per line, host:container)
              </label>
              <textarea
                id="ctr-run-ports"
                class="ctr-textarea"
                rows={2}
                placeholder="8080:80&#10;5432:5432"
                value={portsRaw}
                onInput={(e) => setPortsRaw(e.currentTarget.value)}
              />
            </div>
            <div class="ctr-field">
              <label for="ctr-run-restart">Restart policy</label>
              <select
                id="ctr-run-restart"
                class="ctr-input"
                value={restart}
                onChange={(e) =>
                  setRestart(
                    e.currentTarget.value as RunContainerSpec["restart"],
                  )}
              >
                <option value="no">No</option>
                <option value="unless-stopped">Unless stopped</option>
                <option value="always">Always</option>
                <option value="on-failure">On failure</option>
              </select>
            </div>
          </div>
          <div class="ctr-field">
            <label for="ctr-run-env">
              Environment variables (KEY=VALUE per line)
            </label>
            <textarea
              id="ctr-run-env"
              class="ctr-textarea"
              rows={2}
              placeholder="POSTGRES_PASSWORD=dev&#10;NODE_ENV=development"
              value={envRaw}
              onInput={(e) => setEnvRaw(e.currentTarget.value)}
            />
          </div>
          <div class="ctr-field">
            <label for="ctr-run-vols">Volumes (host:container per line)</label>
            <textarea
              id="ctr-run-vols"
              class="ctr-textarea"
              rows={2}
              placeholder="./data:/var/lib/data"
              value={volsRaw}
              onInput={(e) => setVolsRaw(e.currentTarget.value)}
            />
          </div>
          <div class="ctr-field">
            <label for="ctr-run-cmd">Command override (optional)</label>
            <input
              id="ctr-run-cmd"
              type="text"
              class="ctr-input"
              placeholder="sh -c 'echo hello'"
              value={command}
              onInput={(e) => setCommand(e.currentTarget.value)}
            />
          </div>
        </div>
        <div class="ctr-modal-foot">
          <button type="button" class="editor-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button
            type="submit"
            class="editor-btn is-primary"
            disabled={props.busy}
          >
            {props.busy ? "Starting…" : "Run Container"}
          </button>
        </div>
      </form>
    </div>
  );
}

export function CreateResourceModal(props: {
  kind: "volume" | "network";
  busy: boolean;
  onCreate(payload: { name: string; driver?: string; subnet?: string }): void;
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [driver, setDriver] = useState(
    props.kind === "volume" ? "local" : "bridge",
  );
  const [subnet, setSubnet] = useState("");

  return (
    <div class="ctr-modal-backdrop" onClick={props.onClose}>
      <form
        class="ctr-modal is-compact"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          props.onCreate({
            name: name.trim(),
            driver: driver.trim() || undefined,
            ...(props.kind === "network" && subnet.trim()
              ? { subnet: subnet.trim() }
              : {}),
          });
        }}
      >
        <div class="ctr-modal-head">
          <strong>
            Create {props.kind === "volume" ? "Volume" : "Network"}
          </strong>
          <button type="button" class="editor-btn" onClick={props.onClose}>
            ×
          </button>
        </div>
        <div class="ctr-modal-body">
          <div class="ctr-field">
            <label for="ctr-res-name">Name</label>
            <input
              id="ctr-res-name"
              type="text"
              class="ctr-input"
              placeholder={props.kind === "volume" ? "pg_data" : "app-net"}
              value={name}
              onInput={(e) => setName(e.currentTarget.value)}
              autoFocus
            />
          </div>
          <div class="ctr-field">
            <label for="ctr-res-driver">Driver</label>
            <input
              id="ctr-res-driver"
              type="text"
              class="ctr-input"
              value={driver}
              onInput={(e) => setDriver(e.currentTarget.value)}
            />
          </div>
          {props.kind === "network" && (
            <div class="ctr-field">
              <label for="ctr-res-subnet">Subnet CIDR (optional)</label>
              <input
                id="ctr-res-subnet"
                type="text"
                class="ctr-input"
                placeholder="172.28.0.0/16"
                value={subnet}
                onInput={(e) => setSubnet(e.currentTarget.value)}
              />
            </div>
          )}
        </div>
        <div class="ctr-modal-foot">
          <button type="button" class="editor-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button
            type="submit"
            class="editor-btn is-primary"
            disabled={props.busy || !name.trim()}
          >
            Create
          </button>
        </div>
      </form>
    </div>
  );
}
