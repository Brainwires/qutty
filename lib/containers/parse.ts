/**
 * Built-in Docker / Podman Desktop Workbench & Local Listening Ports helpers.
 *
 * Works across Docker Desktop, standalone Docker Engine (Linux/systemd, Colima, OrbStack,
 * Lima, Rancher Desktop), and Podman without requiring Docker Desktop.
 *
 * Client-safe and pure.
 *
 * @module
 */

export type ContainerRuntime = "docker" | "podman";
export type ContainerAction =
  | "start"
  | "stop"
  | "restart"
  | "pause"
  | "unpause"
  | "remove";
export type ContainersTab =
  | "containers"
  | "images"
  | "volumes"
  | "networks"
  | "compose"
  | "builds"
  | "hub"
  | "ports";

export type EngineFlavor =
  | "Docker Desktop"
  | "OrbStack"
  | "Colima"
  | "Lima"
  | "Rancher Desktop"
  | "Docker Engine"
  | "Podman";

export type InspectTargetKind = "container" | "image" | "volume" | "network";
export type ComposeActionKind = "up" | "stop" | "restart" | "down";
export type PruneScope =
  | "build-cache"
  | "images"
  | "containers"
  | "volumes"
  | "networks"
  | "all";

export interface ContainerPortMapping {
  hostPort?: number;
  containerPort: number;
  protocol: string;
  raw: string;
}

export interface ContainerEntry {
  id: string;
  name: string;
  image: string;
  state: "running" | "exited" | "paused" | "restarting" | "created" | "other";
  status: string;
  ports: ContainerPortMapping[];
  runtime: ContainerRuntime;
  created?: string;
  size?: string;
  composeProject?: string;
  composeService?: string;
  networks?: string[];
  cpuPercent?: number;
  memUsage?: string;
  memUsageBytes?: number;
  memLimitBytes?: number;
  memPercent?: number;
  netIO?: string;
  blockIO?: string;
  pids?: number;
}

export interface ContainerStatsRow {
  id: string;
  name: string;
  cpuPercent: number;
  memUsage: string;
  memUsageBytes: number;
  memLimitBytes: number;
  memPercent: number;
  netIO: string;
  blockIO: string;
  pids: number;
}

export interface ImageEntry {
  id: string;
  repository: string;
  tag: string;
  created: string;
  size: string;
  sizeBytes: number;
  inUse: boolean;
  containers: number;
}

export interface ImageHistoryRow {
  id: string;
  createdSince: string;
  createdBy: string;
  size: string;
  comment: string;
}

export interface VolumeEntry {
  name: string;
  driver: string;
  mountpoint: string;
  scope: string;
  size?: string;
  sizeBytes?: number;
  created?: string;
  inUse: boolean;
}

export interface NetworkEntry {
  id: string;
  name: string;
  driver: string;
  scope: string;
  subnet?: string;
  gateway?: string;
  internal?: boolean;
  builtIn?: boolean;
}

export interface ComposeStackEntry {
  name: string;
  status: string;
  configFiles: string;
  running: number;
  total: number;
}

export interface DiskUsageRow {
  type: "Images" | "Containers" | "Local Volumes" | "Build Cache";
  totalCount: number;
  active: number;
  size: string;
  sizeBytes: number;
  reclaimable: string;
  reclaimableBytes: number;
  reclaimablePercent: number;
}

export interface DockerContextEntry {
  name: string;
  description: string;
  endpoint: string;
  current: boolean;
}

export interface EngineInfo {
  flavor: EngineFlavor;
  version: string;
  os: string;
  arch: string;
  cpus: number;
  memTotalBytes: number;
  memUsedBytes: number;
  cpuTotalPercent: number;
  diskUsedBytes: number;
  running: number;
  paused: number;
  stopped: number;
  images: number;
  engineState: "running" | "stopped" | "resource-saver" | "missing";
  hasDockerDesktop?: boolean;
}

export interface HubSearchResult {
  name: string;
  description: string;
  stars: number;
  official: boolean;
  automated: boolean;
}

export interface ContainerFileChange {
  kind: "A" | "C" | "D";
  path: string;
}

export interface RunContainerSpec {
  runtime: ContainerRuntime;
  image: string;
  name?: string;
  ports?: string[];
  env?: string[];
  volumes?: string[];
  restart?: "no" | "always" | "unless-stopped" | "on-failure";
  command?: string;
}

export interface ListeningPortEntry {
  port: number;
  address: string;
  pid: number;
  process: string;
  protocol: "tcp" | "udp";
  url?: string;
}

export interface ContainersSnapshot {
  runtime?: ContainerRuntime;
  runtimeError?: string;
  engine?: EngineInfo;
  contexts?: DockerContextEntry[];
  containers: ContainerEntry[];
  images?: ImageEntry[];
  volumes?: VolumeEntry[];
  networks?: NetworkEntry[];
  composeStacks?: ComposeStackEntry[];
  diskUsage?: DiskUsageRow[];
  ports: ListeningPortEntry[];
  checkedAt: number;
}

export interface ContainersTile {
  tab?: ContainersTab;
  filter?: string;
}

const VALID_TABS = new Set<ContainersTab>([
  "containers",
  "images",
  "volumes",
  "networks",
  "compose",
  "builds",
  "hub",
  "ports",
]);

export function sanitizeContainersTile(
  raw: unknown,
): ContainersTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const tab = typeof r.tab === "string" &&
      VALID_TABS.has(r.tab as ContainersTab)
    ? (r.tab as ContainersTab)
    : undefined;
  const filter = typeof r.filter === "string" && r.filter.trim()
    ? r.filter.trim().slice(0, 128)
    : undefined;
  return {
    ...(tab ? { tab } : {}),
    ...(filter ? { filter } : {}),
  };
}

export function containersTitle(tile: ContainersTile): string {
  switch (tile.tab) {
    case "ports":
      return "Dev Ports";
    case "images":
      return "Docker · Images";
    case "volumes":
      return "Docker · Volumes";
    case "networks":
      return "Docker · Networks";
    case "compose":
      return "Docker · Compose";
    case "builds":
      return "Docker · Builds & Disk";
    case "hub":
      return "Docker · Registry";
    default:
      return "Containers & Ports";
  }
}

/** Parse human-readable sizes like `6.16GB`, `585.16 MiB`, `0B`, `1.07 GiB` into bytes. */
export function parseByteSize(raw: string): number {
  const m = /^\s*([\d.]+)\s*([kmgtp]?i?b)?/i.exec(raw);
  if (!m) return 0;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num < 0) return 0;
  const unit = (m[2] ?? "b").toLowerCase();
  const table: Record<string, number> = {
    b: 1,
    kb: 1e3,
    kib: 1024,
    mb: 1e6,
    mib: 1024 ** 2,
    gb: 1e9,
    gib: 1024 ** 3,
    tb: 1e12,
    tib: 1024 ** 4,
    pb: 1e15,
    pib: 1024 ** 5,
  };
  return Math.round(num * (table[unit] ?? 1));
}

/** Format byte counts cleanly for display (`0 B`, `585.2 MB`, `6.16 GB`). */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let i = 0;
  while (val >= 1000 && i < units.length - 1) {
    val /= 1000;
    i++;
  }
  const fixed = val >= 100 || i === 0 ? 0 : val >= 10 ? 1 : 2;
  return `${val.toFixed(fixed)} ${units[i]}`;
}

/** Parse either NDJSON (Docker `--format '{{json .}}'`) or a JSON array (Podman `--format json`). */
function parseJsonLinesOrArray(
  stdout: string,
): Record<string, unknown>[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const out: Record<string, unknown>[] = [];
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item === "object") {
            out.push(item as Record<string, unknown>);
          }
        }
        return out;
      }
    } catch { /* fall through to NDJSON */ }
  }
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === "object") {
        out.push(obj as Record<string, unknown>);
      }
    } catch { /* skip malformed line */ }
  }
  return out;
}

function parseLabelMap(raw: unknown): Record<string, string> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      out[k] = String(v ?? "");
    }
    return out;
  }
  if (typeof raw !== "string" || !raw.trim()) return {};
  const out: Record<string, string> = {};
  for (const part of raw.split(",")) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
  }
  return out;
}

function normalizeState(raw: string): ContainerEntry["state"] {
  const s = raw.toLowerCase();
  if (s.includes("running") || s.startsWith("up")) return "running";
  if (s.includes("paused")) return "paused";
  if (s.includes("restarting")) return "restarting";
  if (s.includes("created")) return "created";
  if (s.includes("exited") || s.includes("stopped")) return "exited";
  return "other";
}

/** Parse Docker/Podman port mappings string (e.g. `0.0.0.0:3000->3000/tcp, 8080/tcp`). */
export function parseDockerPorts(raw: string): ContainerPortMapping[] {
  if (!raw.trim()) return [];
  const out: ContainerPortMapping[] = [];
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const mapped = /(?:[\d.:\[\]*]+:)?(\d+)->(\d+)\/(tcp|udp)/i.exec(token);
    if (mapped) {
      out.push({
        hostPort: Number(mapped[1]),
        containerPort: Number(mapped[2]),
        protocol: mapped[3].toLowerCase(),
        raw: token,
      });
      continue;
    }
    const exposed = /^(\d+)\/(tcp|udp)$/i.exec(token);
    if (exposed) {
      out.push({
        containerPort: Number(exposed[1]),
        protocol: exposed[2].toLowerCase(),
        raw: token,
      });
    }
  }
  return out;
}

/** Parse `docker ps -a --format '{{json .}}'` (NDJSON) or `podman ps -a --format json` (JSON array). */
export function parseContainersJson(
  stdout: string,
  runtime: ContainerRuntime,
): ContainerEntry[] {
  const rawObjects = parseJsonLinesOrArray(stdout);
  const out: ContainerEntry[] = [];
  for (const o of rawObjects) {
    const id = String(o.ID ?? o.Id ?? "").slice(0, 12);
    if (!id) continue;
    const rawNames = o.Names ?? o.Name ?? id;
    const name = Array.isArray(rawNames)
      ? String(rawNames[0] ?? id).replace(/^\//, "")
      : String(rawNames).split(",")[0].replace(/^\//, "");
    const image = String(o.Image ?? "unknown");
    const status = String(o.Status ?? o.State ?? "");
    const state = normalizeState(String(o.State ?? status));
    const labels = parseLabelMap(o.Labels);
    const composeProject = labels["com.docker.compose.project"] ||
      labels["io.podman.compose.project"] || undefined;
    const composeService = labels["com.docker.compose.service"] ||
      labels["io.podman.compose.service"] || undefined;
    const created = typeof o.RunningFor === "string" && o.RunningFor
      ? o.RunningFor
      : typeof o.CreatedAt === "string" && o.CreatedAt
      ? o.CreatedAt
      : undefined;
    const size = typeof o.Size === "string" && o.Size ? o.Size : undefined;
    const networks = typeof o.Networks === "string" && o.Networks
      ? o.Networks.split(",").map((s) => s.trim()).filter(Boolean)
      : Array.isArray(o.Networks)
      ? o.Networks.map((n) => String(n)).filter(Boolean)
      : undefined;

    let ports: ContainerPortMapping[] = [];
    if (typeof o.Ports === "string") {
      ports = parseDockerPorts(o.Ports);
    } else if (Array.isArray(o.Ports)) {
      for (const p of o.Ports) {
        if (!p || typeof p !== "object") continue;
        const po = p as Record<string, unknown>;
        const hostPort = typeof po.host_port === "number" && po.host_port > 0
          ? po.host_port
          : undefined;
        const containerPort = Number(po.container_port ?? 0);
        if (containerPort > 0) {
          ports.push({
            ...(hostPort ? { hostPort } : {}),
            containerPort,
            protocol: String(po.protocol ?? "tcp").toLowerCase(),
            raw: hostPort
              ? `${hostPort}->${containerPort}`
              : String(containerPort),
          });
        }
      }
    }
    out.push({
      id,
      name,
      image,
      state,
      status,
      ports,
      runtime,
      ...(created ? { created } : {}),
      ...(size ? { size } : {}),
      ...(composeProject ? { composeProject } : {}),
      ...(composeService ? { composeService } : {}),
      ...(networks?.length ? { networks } : {}),
    });
  }
  out.sort((a, b) =>
    (a.state === "running" ? 0 : 1) - (b.state === "running" ? 0 : 1) ||
    a.name.localeCompare(b.name)
  );
  return out;
}

/** Parse `docker stats --no-stream --format '{{json .}}'` / `podman stats --no-stream --format json`. */
export function parseContainerStatsJson(stdout: string): ContainerStatsRow[] {
  const rows = parseJsonLinesOrArray(stdout);
  const out: ContainerStatsRow[] = [];
  for (const o of rows) {
    const id = String(o.ID ?? o.Container ?? o.id ?? "").slice(0, 12);
    if (!id) continue;
    const name = String(o.Name ?? o.name ?? id).replace(/^\//, "");
    const cpuRaw = String(o.CPUPerc ?? o.cpu_percent ?? "0").replace(/%/g, "");
    const cpuPercent = Number.parseFloat(cpuRaw) || 0;
    const memUsageRaw = String(o.MemUsage ?? o.mem_usage ?? "");
    const [usedPart, limitPart] = memUsageRaw.split("/").map((s) => s.trim());
    const memUsageBytes = parseByteSize(usedPart ?? "");
    const memLimitBytes = parseByteSize(limitPart ?? "");
    const memPercRaw = String(o.MemPerc ?? o.mem_percent ?? "0").replace(
      /%/g,
      "",
    );
    const memPercent = Number.parseFloat(memPercRaw) || 0;
    const netIO = String(o.NetIO ?? o.net_io ?? "");
    const blockIO = String(o.BlockIO ?? o.block_io ?? "");
    const pids = Number.parseInt(String(o.PIDs ?? o.pids ?? "0"), 10) || 0;
    out.push({
      id,
      name,
      cpuPercent,
      memUsage: memUsageRaw || formatByteSize(memUsageBytes),
      memUsageBytes,
      memLimitBytes,
      memPercent,
      netIO,
      blockIO,
      pids,
    });
  }
  return out;
}

/** Parse `docker images --format '{{json .}}'` / `podman images --format json`. */
export function parseImagesJson(
  stdout: string,
  usedImages?: ReadonlySet<string>,
): ImageEntry[] {
  const rows = parseJsonLinesOrArray(stdout);
  const out: ImageEntry[] = [];
  for (const o of rows) {
    const rawId = String(o.ID ?? o.Id ?? "").replace(/^sha256:/, "");
    const id = rawId.slice(0, 12);
    if (!id) continue;
    let repository = String(o.Repository ?? "");
    let tag = String(o.Tag ?? "");
    if (!repository && Array.isArray(o.Names) && o.Names.length > 0) {
      const full = String(o.Names[0]);
      const colon = full.lastIndexOf(":");
      if (colon > full.lastIndexOf("/")) {
        repository = full.slice(0, colon);
        tag = full.slice(colon + 1);
      } else {
        repository = full;
        tag = "latest";
      }
    }
    if (!repository) repository = "<none>";
    if (!tag) tag = "<none>";
    const created = String(
      o.CreatedSince ?? o.CreatedAt ?? o.Created ?? "",
    );
    const rawSize = o.Size;
    const sizeBytes = typeof rawSize === "number"
      ? rawSize
      : parseByteSize(String(rawSize ?? "0B"));
    const size = typeof rawSize === "string" && rawSize
      ? rawSize
      : formatByteSize(sizeBytes);
    const fullRef = tag !== "<none>" ? `${repository}:${tag}` : repository;
    const containers = Number.parseInt(String(o.Containers ?? "0"), 10) || 0;
    const inUse = containers > 0 ||
      Boolean(
        usedImages &&
          (usedImages.has(fullRef) || usedImages.has(id) ||
            usedImages.has(repository)),
      );
    out.push({
      id,
      repository,
      tag,
      created,
      size,
      sizeBytes,
      inUse,
      containers: Math.max(containers, inUse ? 1 : 0),
    });
  }
  out.sort((a, b) =>
    (a.inUse === b.inUse ? 0 : a.inUse ? -1 : 1) ||
    b.sizeBytes - a.sizeBytes ||
    a.repository.localeCompare(b.repository)
  );
  return out;
}

/** Parse `docker volume ls --format '{{json .}}'` / `podman volume ls --format json`. */
export function parseVolumesJson(
  stdout: string,
  inUseNames?: ReadonlySet<string>,
): VolumeEntry[] {
  const rows = parseJsonLinesOrArray(stdout);
  const out: VolumeEntry[] = [];
  for (const o of rows) {
    const name = String(o.Name ?? "").trim();
    if (!name) continue;
    const driver = String(o.Driver ?? "local");
    const mountpoint = String(o.Mountpoint ?? "");
    const scope = String(o.Scope ?? "local");
    const created = typeof o.CreatedAt === "string" && o.CreatedAt
      ? o.CreatedAt
      : undefined;
    const rawSize = o.Size;
    const sizeBytes = typeof rawSize === "number"
      ? rawSize
      : typeof rawSize === "string" && rawSize && rawSize !== "N/A"
      ? parseByteSize(rawSize)
      : undefined;
    const size = typeof rawSize === "string" && rawSize && rawSize !== "N/A"
      ? rawSize
      : sizeBytes !== undefined
      ? formatByteSize(sizeBytes)
      : undefined;
    const links = Number.parseInt(String(o.Links ?? "0"), 10) || 0;
    const inUse = links > 0 || Boolean(inUseNames?.has(name));
    out.push({
      name,
      driver,
      mountpoint,
      scope,
      ...(size ? { size } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(created ? { created } : {}),
      inUse,
    });
  }
  out.sort((a, b) =>
    (a.inUse === b.inUse ? 0 : a.inUse ? -1 : 1) ||
    a.name.localeCompare(b.name)
  );
  return out;
}

/** Parse `docker network ls --format '{{json .}}'` / `podman network ls --format json`. */
export function parseNetworksJson(stdout: string): NetworkEntry[] {
  const rows = parseJsonLinesOrArray(stdout);
  const builtIns = new Set(["bridge", "host", "none", "podman"]);
  const out: NetworkEntry[] = [];
  for (const o of rows) {
    const id = String(o.ID ?? o.id ?? "").slice(0, 12);
    const name = String(o.Name ?? o.name ?? "").trim();
    if (!name) continue;
    const driver = String(o.Driver ?? o.driver ?? "bridge");
    const scope = String(o.Scope ?? "local");
    let subnet: string | undefined;
    let gateway: string | undefined;
    if (Array.isArray(o.subnets) && o.subnets.length > 0) {
      const s0 = o.subnets[0] as Record<string, unknown>;
      if (typeof s0?.subnet === "string") subnet = s0.subnet;
      if (typeof s0?.gateway === "string") gateway = s0.gateway;
    }
    const internal = Boolean(o.Internal ?? o.internal);
    out.push({
      id: id || name.slice(0, 12),
      name,
      driver,
      scope,
      ...(subnet ? { subnet } : {}),
      ...(gateway ? { gateway } : {}),
      internal,
      builtIn: builtIns.has(name),
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Parse `docker compose ls --all --format json` and merge label-detected projects. */
export function parseComposeLsJson(
  stdout: string,
  containers: readonly ContainerEntry[] = [],
): ComposeStackEntry[] {
  const byName = new Map<string, ComposeStackEntry>();
  const rows = parseJsonLinesOrArray(stdout);
  for (const o of rows) {
    const name = String(o.Name ?? "").trim();
    if (!name) continue;
    const status = String(o.Status ?? "");
    const configFiles = String(o.ConfigFiles ?? "");
    const runningMatch = /running\((\d+)\)/i.exec(status);
    const exitedMatch = /exited\((\d+)\)/i.exec(status);
    const running = runningMatch ? Number(runningMatch[1]) : 0;
    const exited = exitedMatch ? Number(exitedMatch[1]) : 0;
    byName.set(name, {
      name,
      status,
      configFiles,
      running,
      total: Math.max(running + exited, running),
    });
  }
  // Enrich / discover stacks from container labels (works on standalone Docker & Podman too)
  const fromLabels = new Map<string, { running: number; total: number }>();
  for (const c of containers) {
    if (!c.composeProject) continue;
    const cur = fromLabels.get(c.composeProject) ?? { running: 0, total: 0 };
    cur.total++;
    if (c.state === "running") cur.running++;
    fromLabels.set(c.composeProject, cur);
  }
  for (const [name, counts] of fromLabels) {
    const existing = byName.get(name);
    if (existing) {
      existing.running = counts.running;
      existing.total = Math.max(existing.total, counts.total);
    } else {
      byName.set(name, {
        name,
        status: counts.running > 0
          ? `running(${counts.running})`
          : `exited(${counts.total})`,
        configFiles: "",
        running: counts.running,
        total: counts.total,
      });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Parse `docker system df --format '{{json .}}'` into structured storage rows. */
export function parseSystemDfJson(stdout: string): DiskUsageRow[] {
  const rows = parseJsonLinesOrArray(stdout);
  const validTypes = new Set<DiskUsageRow["type"]>([
    "Images",
    "Containers",
    "Local Volumes",
    "Build Cache",
  ]);
  const out: DiskUsageRow[] = [];
  for (const o of rows) {
    const rawType = String(o.Type ?? "");
    if (!validTypes.has(rawType as DiskUsageRow["type"])) continue;
    const totalCount = Number.parseInt(String(o.TotalCount ?? "0"), 10) || 0;
    const active = Number.parseInt(String(o.Active ?? "0"), 10) || 0;
    const size = String(o.Size ?? "0B");
    const sizeBytes = parseByteSize(size);
    const reclaimableRaw = String(o.Reclaimable ?? "0B");
    const reclaimableBytes = parseByteSize(reclaimableRaw);
    const pctMatch = /\((\d+)%\)/.exec(reclaimableRaw);
    const reclaimablePercent = pctMatch
      ? Number(pctMatch[1])
      : sizeBytes > 0
      ? Math.round((reclaimableBytes / sizeBytes) * 100)
      : 0;
    out.push({
      type: rawType as DiskUsageRow["type"],
      totalCount,
      active,
      size,
      sizeBytes,
      reclaimable: reclaimableRaw.replace(/\s*\(\d+%\)\s*$/, "").trim() || "0B",
      reclaimableBytes,
      reclaimablePercent,
    });
  }
  return out;
}

/** Parse `docker context ls --format '{{json .}}'`. */
export function parseContextsJson(stdout: string): DockerContextEntry[] {
  const rows = parseJsonLinesOrArray(stdout);
  const out: DockerContextEntry[] = [];
  for (const o of rows) {
    const name = String(o.Name ?? "").trim();
    if (!name) continue;
    out.push({
      name,
      description: String(o.Description ?? ""),
      endpoint: String(o.DockerEndpoint ?? ""),
      current: Boolean(o.Current),
    });
  }
  return out;
}

/** Detect friendly engine flavor (Docker Desktop vs standalone Docker Engine / OrbStack / Colima / Lima / Podman). */
export function detectEngineFlavor(
  runtime: ContainerRuntime,
  infoText: string,
  activeContext?: string,
): EngineFlavor {
  if (runtime === "podman") return "Podman";
  const hay = `${infoText} ${activeContext ?? ""}`.toLowerCase();
  if (hay.includes("orbstack")) return "OrbStack";
  if (hay.includes("colima")) return "Colima";
  if (hay.includes("rancher-desktop") || hay.includes("rancher desktop")) {
    return "Rancher Desktop";
  }
  if (hay.includes("lima")) return "Lima";
  if (hay.includes("docker desktop") || hay.includes("desktop-linux")) {
    return "Docker Desktop";
  }
  return "Docker Engine";
}

/** Parse `docker info --format '{{json .}}'` / `podman info --format json`. */
export function parseEngineInfoJson(
  stdout: string,
  runtime: ContainerRuntime,
  activeContext?: string,
  hasDockerDesktop = false,
): EngineInfo | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  try {
    const o = JSON.parse(trimmed) as Record<string, unknown>;
    const host = (o.host && typeof o.host === "object" ? o.host : {}) as Record<
      string,
      unknown
    >;
    const verObj =
      (o.version && typeof o.version === "object" ? o.version : {}) as Record<
        string,
        unknown
      >;
    const store =
      (o.store && typeof o.store === "object" ? o.store : {}) as Record<
        string,
        unknown
      >;
    const version = String(
      o.ServerVersion ?? verObj.Version ?? "",
    );
    const os = String(
      o.OperatingSystem ?? o.OSType ?? host.os ?? "",
    );
    const arch = String(
      o.Architecture ?? host.arch ?? "",
    );
    const cpus = Number(o.NCPU ?? (host.cpus as number | undefined) ?? 0) || 0;
    const memTotalBytes =
      Number(o.MemTotal ?? (host.memTotal as number | undefined) ?? 0) || 0;
    const running = Number(o.ContainersRunning ?? 0) || 0;
    const paused = Number(o.ContainersPaused ?? 0) || 0;
    const stopped = Number(o.ContainersStopped ?? 0) || 0;
    const images = Number(o.Images ?? store.imageStore ?? 0) || 0;
    const flavor = detectEngineFlavor(
      runtime,
      `${os} ${String(o.Name ?? "")}`,
      activeContext,
    );
    return {
      flavor,
      version,
      os,
      arch,
      cpus,
      memTotalBytes,
      memUsedBytes: 0,
      cpuTotalPercent: 0,
      diskUsedBytes: 0,
      running,
      paused,
      stopped,
      images,
      engineState: "running",
      hasDockerDesktop: hasDockerDesktop || flavor === "Docker Desktop",
    };
  } catch {
    return undefined;
  }
}

/** Parse `docker search --format '{{json .}}' <query>`. */
export function parseHubSearchJson(stdout: string): HubSearchResult[] {
  const rows = parseJsonLinesOrArray(stdout);
  const out: HubSearchResult[] = [];
  for (const o of rows) {
    const name = String(o.Name ?? "").trim();
    if (!name) continue;
    const stars = Number.parseInt(String(o.StarCount ?? o.Stars ?? "0"), 10) ||
      0;
    const official = String(o.IsOfficial ?? "").toLowerCase() === "true" ||
      String(o.IsOfficial ?? "").includes("OK");
    const automated = String(o.IsAutomated ?? "").toLowerCase() === "true" ||
      String(o.IsAutomated ?? "").includes("OK");
    out.push({
      name,
      description: String(o.Description ?? ""),
      stars,
      official,
      automated,
    });
  }
  return out;
}

/** Parse `docker history --no-trunc --format '{{json .}}' <image>`. */
export function parseImageHistoryJson(stdout: string): ImageHistoryRow[] {
  const rows = parseJsonLinesOrArray(stdout);
  return rows.map((o) => ({
    id: String(o.ID ?? "<missing>").replace(/^sha256:/, "").slice(0, 12),
    createdSince: String(o.CreatedSince ?? o.CreatedAt ?? ""),
    createdBy: String(o.CreatedBy ?? ""),
    size: String(o.Size ?? "0B"),
    comment: String(o.Comment ?? ""),
  }));
}

/** Parse `docker diff <container>` output (`A /path`, `C /path`, `D /path`). */
export function parseContainerDiff(stdout: string): ContainerFileChange[] {
  const out: ContainerFileChange[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^([ACD])\s+(.+)$/.exec(line.trim());
    if (m) {
      out.push({ kind: m[1] as "A" | "C" | "D", path: m[2] });
    }
  }
  return out;
}

/** Build a localhost preview URL for a listening port when it looks like a dev HTTP port. */
export function localhostUrlForPort(port: number): string {
  const proto = port === 443 || port === 8443 ? "https" : "http";
  return `${proto}://localhost:${port}`;
}

/** Parse `lsof -iTCP -sTCP:LISTEN -P -n` output (macOS & Linux). */
export function parseLsofListeningPorts(stdout: string): ListeningPortEntry[] {
  const out: ListeningPortEntry[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("COMMAND")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 9) continue;
    const process = parts[0];
    const pid = Number(parts[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const nameField = parts.slice(8).join(" ");
    const addrMatch = /([^\s:]+|\[[^\]]+\]):(\d+)\s*\(LISTEN\)/i.exec(
      nameField,
    );
    if (!addrMatch) continue;
    const address = addrMatch[1];
    const port = Number(addrMatch[2]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
    const key = `${pid}:${port}:${address}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      port,
      address,
      pid,
      process,
      protocol: "tcp",
      url: localhostUrlForPort(port),
    });
  }
  out.sort((a, b) => a.port - b.port || a.pid - b.pid);
  return out;
}

/** Parse Linux `ss -tlnp` output when `lsof` is unavailable. */
export function parseSsListeningPorts(stdout: string): ListeningPortEntry[] {
  const out: ListeningPortEntry[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("State")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 5) continue;
    const local = parts[3];
    const lastColon = local.lastIndexOf(":");
    if (lastColon < 0) continue;
    const address = local.slice(0, lastColon);
    const port = Number(local.slice(lastColon + 1));
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
    const procMatch = /users:\(\("([^"]+)",pid=(\d+)/.exec(line);
    const process = procMatch ? procMatch[1] : "unknown";
    const pid = procMatch ? Number(procMatch[2]) : 0;
    const key = `${pid}:${port}:${address}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      port,
      address,
      pid,
      process,
      protocol: "tcp",
      url: localhostUrlForPort(port),
    });
  }
  out.sort((a, b) => a.port - b.port || a.pid - b.pid);
  return out;
}

/** Safe container ID / name validator (hex / container name characters only). */
export function isSafeContainerId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id.trim());
}

/** Safe image reference validator (e.g. `postgres:16-alpine`, `ghcr.io/org/app@sha256:...`). */
export function isSafeImageRef(ref: string): boolean {
  const s = ref.trim();
  return s.length > 0 && s.length <= 256 &&
    /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/.test(s);
}

/** Safe volume/network/compose/context name validator. */
export function isSafeResourceName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name.trim());
}
