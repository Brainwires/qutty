/**
 * Built-in Containers & Local Listening Ports Tile helpers (Docker/Podman/OrbStack + Dev Ports).
 *
 * Pure parsers for:
 * - `docker ps --format json` / `podman ps --format json` NDJSON & JSON arrays
 * - `lsof -iTCP -sTCP:LISTEN -P -n` (macOS/Linux) & `ss -tulpn` (Linux) & `netstat -ano` (Windows)
 * - Safe container action & localhost URL helpers
 * - Tile state sanitization & title (`ContainersTile`, `sanitizeContainersTile`, `containersTitle`)
 *
 * Client-safe and pure.
 *
 * @module
 */

export type ContainerRuntime = "docker" | "podman";
export type ContainerAction = "start" | "stop" | "restart" | "remove";
export type ContainersTab = "containers" | "ports";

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
  containers: ContainerEntry[];
  ports: ListeningPortEntry[];
  checkedAt: number;
}

export interface ContainersTile {
  tab?: ContainersTab;
  filter?: string;
}

export function sanitizeContainersTile(
  raw: unknown,
): ContainersTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const tab: ContainersTab | undefined =
    r.tab === "containers" || r.tab === "ports" ? r.tab : undefined;
  const filter = typeof r.filter === "string" && r.filter.trim()
    ? r.filter.trim().slice(0, 128)
    : undefined;
  return {
    ...(tab ? { tab } : {}),
    ...(filter ? { filter } : {}),
  };
}

export function containersTitle(tile: ContainersTile): string {
  return tile.tab === "ports" ? "Dev Ports" : "Containers & Ports";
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
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const rawObjects: Record<string, unknown>[] = [];
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item === "object") {
            rawObjects.push(item as Record<string, unknown>);
          }
        }
      }
    } catch { /* ignore */ }
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === "object") {
          rawObjects.push(obj as Record<string, unknown>);
        }
      } catch { /* skip malformed line */ }
    }
  }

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
    out.push({ id, name, image, state, status, ports, runtime });
  }
  out.sort((a, b) =>
    (a.state === "running" ? 0 : 1) - (b.state === "running" ? 0 : 1) ||
    a.name.localeCompare(b.name)
  );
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

/** Safe container ID validator (hex / container name characters only). */
export function isSafeContainerId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id.trim());
}
