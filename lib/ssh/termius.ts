/**
 * Termius-parity core models, parsers, argv builders, and inheritance helpers for Qutty:
 * - #198 Reusable parameterized Command Snippets (`{{var}}`) + multi-host broadcast
 * - #199 Mosh (Mobile Shell) argv builder
 * - #200 Serial Port Console (`tty` / `COM`) argv builder & validation
 * - #201 Dual-pane SFTP transfer queue + visual `rwx` <-> octal `chmod` helpers
 * - #202 Nested Host Folders with top-down inherited defaults
 * - #203 Reusable Identity Vault profiles (shared across hosts & folders)
 * - #204 Local-CLI Cloud & Tailscale Host Auto-Discovery JSON parsers
 * - #205 Visual `known_hosts` parser/editor + per-host session log naming
 * - #206 Telnet legacy protocol argv builder
 *
 * Client-safe and pure.
 *
 * @module
 */

import {
  isSafeHost,
  type SshHost,
  type SshTarget,
  targetProblem,
} from "../ssh-config.ts";
import type { SshConnectionOptions } from "../ssh-command.ts";

// ---------------------------------------------------------------------------------------------
// #199 / #200 / #206 — Host protocols (SSH, Mosh, Telnet, Serial)
// ---------------------------------------------------------------------------------------------

export type HostProtocol = "ssh" | "mosh" | "telnet" | "serial";

export const HOST_PROTOCOLS: readonly {
  readonly id: HostProtocol;
  readonly label: string;
  readonly hint: string;
}[] = [
  { id: "ssh", label: "SSH", hint: "Standard OpenSSH connection" },
  {
    id: "mosh",
    label: "Mosh",
    hint: "Mobile Shell — survives Wi-Fi & sleep drops",
  },
  { id: "serial", label: "Serial", hint: "TTY / COM hardware console" },
  { id: "telnet", label: "Telnet", hint: "Legacy network switches & labs" },
];

export const SERIAL_BAUD_RATES = [
  9600,
  19200,
  38400,
  57600,
  115200,
  230400,
  460800,
  921600,
] as const;

export interface SerialConfig {
  device: string;
  baudRate: number;
  dataBits?: 7 | 8;
  parity?: "none" | "even" | "odd";
  stopBits?: 1 | 2;
  flowControl?: "none" | "hardware" | "software";
}

const SAFE_UNIX_SERIAL =
  /^\/dev\/(?:tty|cu)\.[A-Za-z0-9._-]+$|^\/dev\/tty(?:USB|ACM|S|AMA)\d+$/;
const SAFE_WIN_SERIAL = /^COM\d{1,3}$/i;

/** Validate a serial device path (`/dev/cu.*`, `/dev/ttyUSB0`, `COM3`) against injection. */
export function isSafeSerialDevice(device: string): boolean {
  const s = device.trim();
  return SAFE_UNIX_SERIAL.test(s) || SAFE_WIN_SERIAL.test(s);
}

/** Build argv for `mosh` (after the `mosh` executable). */
export function moshArgv(
  target: SshTarget,
  opts: SshConnectionOptions = {},
): string[] {
  const err = targetProblem(target);
  if (err) throw new Error(err);
  const sshParts: string[] = ["ssh"];
  if (opts.configFile) sshParts.push("-F", opts.configFile);
  if (!("alias" in target) && target.port !== undefined) {
    sshParts.push("-p", String(target.port));
  }
  const dest = "alias" in target
    ? target.alias
    : `${target.user ? `${target.user}@` : ""}${target.host}`;
  const args: string[] = [];
  if (sshParts.length > 1) {
    args.push(`--ssh=${sshParts.join(" ")}`);
  }
  args.push("--", dest);
  return args;
}

/** Build argv for `telnet` (after the `telnet` executable). */
export function telnetArgv(host: string, port?: number): string[] {
  const clean = host.trim();
  if (!isSafeHost(clean)) throw new Error("bad host");
  if (
    port !== undefined &&
    (!Number.isInteger(port) || port < 1 || port > 65535)
  ) {
    throw new Error("bad port");
  }
  return port !== undefined ? [clean, String(port)] : [clean];
}

/** Build program + argv for opening a serial console on Unix (`screen`) or Windows (`plink`). */
export function serialCommand(
  cfg: SerialConfig,
  os: "darwin" | "linux" | "windows" = "darwin",
): { program: string; args: string[] } {
  const device = cfg.device.trim();
  if (!isSafeSerialDevice(device)) {
    throw new Error(
      "Serial device must be /dev/tty.*, /dev/cu.*, /dev/ttyUSB*, /dev/ttyACM*, or COM*",
    );
  }
  const baud = Number.isInteger(cfg.baudRate) && cfg.baudRate >= 300 &&
      cfg.baudRate <= 4_000_000
    ? cfg.baudRate
    : 115200;
  if (os === "windows") {
    const dataBits = cfg.dataBits ?? 8;
    const stopBits = cfg.stopBits ?? 1;
    const parity = cfg.parity === "even"
      ? "e"
      : cfg.parity === "odd"
      ? "o"
      : "n";
    const flow = cfg.flowControl === "hardware"
      ? "R"
      : cfg.flowControl === "software"
      ? "X"
      : "N";
    return {
      program: "plink",
      args: [
        "-serial",
        device.toUpperCase(),
        "-sercfg",
        `${baud},${dataBits},${parity},${stopBits},${flow}`,
      ],
    };
  }
  return {
    program: "screen",
    args: [device, String(baud)],
  };
}

// ---------------------------------------------------------------------------------------------
// #198 — Reusable Parameterized Command Snippets (`{{var}}`)
// ---------------------------------------------------------------------------------------------

export interface CommandSnippet {
  id: string;
  title: string;
  command: string;
  description?: string;
  tags: string[];
  /** Append newline `\r` when inserting into terminal (default true). */
  autoExecute?: boolean;
}

export const BUILTIN_SNIPPETS: readonly CommandSnippet[] = [
  {
    id: "sys-disk",
    title: "Disk & Memory Overview",
    command: "df -h && free -h 2>/dev/null || vm_stat",
    description: "Quick filesystem & memory health check",
    tags: ["system", "ops"],
    autoExecute: true,
  },
  {
    id: "sys-ports",
    title: "Listening TCP Ports",
    command: "ss -tulpn 2>/dev/null || lsof -iTCP -sTCP:LISTEN -nP",
    description: "Inspect listening network sockets",
    tags: ["network", "ops"],
    autoExecute: true,
  },
  {
    id: "sys-service-restart",
    title: "Restart systemd Service",
    command:
      "sudo systemctl restart {{service}} && sudo systemctl status {{service}} --no-pager",
    description: "Restart and immediately check service status",
    tags: ["systemd", "ops"],
    autoExecute: true,
  },
  {
    id: "sys-tail-log",
    title: "Tail Log File",
    command: "tail -n {{lines}} -f {{log_path}}",
    description: "Stream a remote or local log file",
    tags: ["logs"],
    autoExecute: true,
  },
  {
    id: "docker-ps",
    title: "Running Containers & Stats",
    command: 'docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}"',
    description: "Compact Docker container overview",
    tags: ["docker"],
    autoExecute: true,
  },
  {
    id: "git-deploy-sha",
    title: "Git Status & Deployed SHA",
    command: "cd {{repo_dir}} && git status -sb && git log -1 --oneline",
    description: "Verify deployed revision in a directory",
    tags: ["git", "deploy"],
    autoExecute: true,
  },
];

const SNIPPET_VAR_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.-]{0,48})\s*\}\}/g;

/** Extract unique `{{variable}}` names from a snippet command (ignoring Go template `{{.Field}}`). */
export function extractSnippetVars(command: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of command.matchAll(SNIPPET_VAR_RE)) {
    const name = m[1];
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** Substitute `{{variable}}` placeholders in a snippet command with user-provided values. */
export function renderSnippetCommand(
  command: string,
  values: Readonly<Record<string, string>>,
): string {
  return command.replace(SNIPPET_VAR_RE, (full, name: string) => {
    const v = values[name];
    return v !== undefined && v !== "" ? v : full;
  });
}

/** Filter snippets by text query (title, command, description, tags) and optional tag chip. */
export function filterSnippets(
  snippets: readonly CommandSnippet[],
  query: string,
  tag?: string,
): CommandSnippet[] {
  const q = query.trim().toLowerCase();
  return snippets.filter((s) => {
    if (tag && !s.tags.includes(tag)) return false;
    if (!q) return true;
    return s.title.toLowerCase().includes(q) ||
      s.command.toLowerCase().includes(q) ||
      (s.description?.toLowerCase().includes(q) ?? false) ||
      s.tags.some((t) => t.toLowerCase().includes(q));
  });
}

const SNIPPETS_STORAGE_KEY = "qutty.ssh.snippets.v1";

export function loadSnippets(
  storage?: Pick<Storage, "getItem"> | null,
): CommandSnippet[] {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const raw = store?.getItem(SNIPPETS_STORAGE_KEY);
    if (!raw) return [...BUILTIN_SNIPPETS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...BUILTIN_SNIPPETS];
    return parsed.filter(
      (s): s is CommandSnippet =>
        s && typeof s === "object" && typeof s.id === "string" &&
        typeof s.title === "string" && typeof s.command === "string",
    ).map((s) => ({
      ...s,
      tags: Array.isArray(s.tags)
        ? s.tags.filter((t): t is string => typeof t === "string")
        : [],
    }));
  } catch {
    return [...BUILTIN_SNIPPETS];
  }
}

export function saveSnippets(
  snippets: readonly CommandSnippet[],
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem(SNIPPETS_STORAGE_KEY, JSON.stringify(snippets));
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------------------------
// #202 & #203 — Nested Host Folders with Inherited Defaults + Reusable Identity Vault
// ---------------------------------------------------------------------------------------------

export interface SshIdentity {
  id: string;
  name: string;
  user?: string;
  identityFile?: string;
  note?: string;
}

export interface HostFolderDefaults {
  /** Normalized slash path, e.g. `"Client A / Prod / US-East"`. */
  path: string;
  user?: string;
  identityFile?: string;
  identityId?: string;
  proxyJump?: string;
  tint?: string;
  protocol?: HostProtocol;
}

/** Normalize a nested folder path (`"Client / Prod / US-East"`), dropping empty segments. */
export function normalizeFolderPath(raw: string): string {
  return raw
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6)
    .join(" / ");
}

/** Return top-down ancestor folder paths (`["Client", "Client / Prod", "Client / Prod / US-East"]`). */
export function folderAncestors(raw: string): string[] {
  const norm = normalizeFolderPath(raw);
  if (!norm) return [];
  const parts = norm.split(" / ");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    out.push(parts.slice(0, i + 1).join(" / "));
  }
  return out;
}

/**
 * Resolve a host's effective connection settings by cascading:
 * 1. Top-down ancestor folder defaults (`Client` -> `Client / Prod` -> `Client / Prod / US-East`)
 * 2. Reusable Identity Vault profile (either inherited from folder or attached directly to host)
 * 3. Host's own explicit fields (always win).
 */
export function resolveInheritedHost(
  host: SshHost,
  folders: readonly HostFolderDefaults[],
  identities: readonly SshIdentity[],
): SshHost & { inheritedFrom?: string } {
  const byFolder = new Map(
    folders.map((f) => [normalizeFolderPath(f.path), f]),
  );
  const byId = new Map(identities.map((id) => [id.id, id]));

  const merged: SshHost & { inheritedFrom?: string } = { ...host };
  const ancestors = host.folder ? folderAncestors(host.folder) : [];
  let effectiveIdentityId = host.identityId;

  // Apply folder defaults from root down to deepest ancestor (more specific folder overrides parent).
  let fUser: string | undefined;
  let fKey: string | undefined;
  let fJump: string | undefined;
  let fTint: string | undefined;
  let fProto: HostProtocol | undefined;
  let fId: string | undefined;
  let matchedFolder: string | undefined;

  for (const anc of ancestors) {
    const def = byFolder.get(anc);
    if (!def) continue;
    matchedFolder = anc;
    if (def.user) fUser = def.user;
    if (def.identityFile) fKey = def.identityFile;
    if (def.proxyJump) fJump = def.proxyJump;
    if (def.tint) fTint = def.tint;
    if (def.protocol) fProto = def.protocol;
    if (def.identityId) fId = def.identityId;
  }

  effectiveIdentityId = effectiveIdentityId ?? fId;
  const identity = effectiveIdentityId
    ? byId.get(effectiveIdentityId)
    : undefined;

  if (!merged.user) merged.user = identity?.user ?? fUser;
  if (!merged.identityFile) {
    merged.identityFile = identity?.identityFile ?? fKey;
  }
  if (!merged.proxyJump && fJump) merged.proxyJump = fJump;
  if (!merged.tint && fTint) merged.tint = fTint;
  if (!merged.protocol && fProto) merged.protocol = fProto;
  if (matchedFolder) merged.inheritedFrom = matchedFolder;
  return merged;
}

const FOLDERS_STORAGE_KEY = "qutty.ssh.folders.v1";
const IDENTITIES_STORAGE_KEY = "qutty.ssh.identities.v1";

export function loadHostFolders(
  storage?: Pick<Storage, "getItem"> | null,
): HostFolderDefaults[] {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const raw = store?.getItem(FOLDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((f): f is HostFolderDefaults =>
        f && typeof f === "object" && typeof f.path === "string" &&
        normalizeFolderPath(f.path).length > 0
      ).map((f) => ({ ...f, path: normalizeFolderPath(f.path) }))
      : [];
  } catch {
    return [];
  }
}

export function saveHostFolders(
  folders: readonly HostFolderDefaults[],
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem(FOLDERS_STORAGE_KEY, JSON.stringify(folders));
  } catch { /* ignore */ }
}

export function loadIdentities(
  storage?: Pick<Storage, "getItem"> | null,
): SshIdentity[] {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const raw = store?.getItem(IDENTITIES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((i): i is SshIdentity =>
        i && typeof i === "object" && typeof i.id === "string" &&
        typeof i.name === "string"
      )
      : [];
  } catch {
    return [];
  }
}

export function saveIdentities(
  identities: readonly SshIdentity[],
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem(IDENTITIES_STORAGE_KEY, JSON.stringify(identities));
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------------------------
// #204 — Local-CLI Cloud & Tailscale Host Auto-Discovery Parsers
// ---------------------------------------------------------------------------------------------

export type DiscoveryProvider =
  | "tailscale"
  | "aws"
  | "gcp"
  | "azure"
  | "digitalocean"
  | "multipass";

export interface DiscoveredHost {
  provider: DiscoveryProvider;
  alias: string;
  hostName: string;
  user?: string;
  tags: string[];
  state?: string;
  region?: string;
  detail?: string;
}

function safeDiscoveredAlias(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

/** Parse `tailscale status --json` peer table into importable SSH hosts. */
export function parseTailscaleStatusJson(jsonText: string): DiscoveredHost[] {
  try {
    const data = JSON.parse(jsonText) as {
      Peer?: Record<string, {
        HostName?: string;
        DNSName?: string;
        TailscaleIPs?: string[];
        OS?: string;
        Online?: boolean;
        Tags?: string[];
      }>;
    };
    const out: DiscoveredHost[] = [];
    for (const peer of Object.values(data.Peer ?? {})) {
      const ip = peer.TailscaleIPs?.[0];
      const dns = peer.DNSName?.replace(/\.$/, "");
      const hostName = dns || ip;
      if (!hostName) continue;
      const base = peer.HostName || dns?.split(".")[0] || ip || "ts-node";
      const extraTags = (peer.Tags ?? []).map((t) =>
        t.replace(/^tag:/, "").replace(/[^a-zA-Z0-9._-]/g, "-")
      ).filter(Boolean);
      out.push({
        provider: "tailscale",
        alias: safeDiscoveredAlias(base, "ts-node"),
        hostName,
        tags: ["tailscale", ...extraTags].slice(0, 5),
        state: peer.Online ? "online" : "offline",
        detail: [peer.OS, ip].filter(Boolean).join(" · "),
      });
    }
    out.sort((a, b) => {
      const aOn = a.state === "online" ? 0 : 1;
      const bOn = b.state === "online" ? 0 : 1;
      if (aOn !== bOn) return aOn - bOn;
      return a.alias.localeCompare(b.alias);
    });
    return out;
  } catch {
    return [];
  }
}

/** Parse `aws ec2 describe-instances --output json`. */
export function parseAwsEc2Json(jsonText: string): DiscoveredHost[] {
  try {
    const data = JSON.parse(jsonText) as {
      Reservations?: {
        Instances?: {
          InstanceId?: string;
          PublicIpAddress?: string;
          PrivateIpAddress?: string;
          State?: { Name?: string };
          Placement?: { AvailabilityZone?: string };
          Tags?: { Key?: string; Value?: string }[];
        }[];
      }[];
    };
    const out: DiscoveredHost[] = [];
    for (const r of data.Reservations ?? []) {
      for (const inst of r.Instances ?? []) {
        const hostName = inst.PublicIpAddress || inst.PrivateIpAddress;
        if (!hostName) continue;
        const nameTag = inst.Tags?.find((t) => t.Key === "Name")?.Value;
        const alias = safeDiscoveredAlias(
          nameTag || inst.InstanceId || hostName,
          "ec2-host",
        );
        out.push({
          provider: "aws",
          alias,
          hostName,
          user: "ec2-user",
          tags: ["aws"],
          state: inst.State?.Name,
          region: inst.Placement?.AvailabilityZone,
          detail: inst.InstanceId,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Parse `gcloud compute instances list --format=json`. */
export function parseGcloudInstancesJson(jsonText: string): DiscoveredHost[] {
  try {
    const list = JSON.parse(jsonText) as {
      name?: string;
      status?: string;
      zone?: string;
      networkInterfaces?: {
        networkIP?: string;
        accessConfigs?: { natIP?: string }[];
      }[];
    }[];
    if (!Array.isArray(list)) return [];
    const out: DiscoveredHost[] = [];
    for (const vm of list) {
      const nic = vm.networkInterfaces?.[0];
      const hostName = nic?.accessConfigs?.[0]?.natIP || nic?.networkIP;
      if (!hostName || !vm.name) continue;
      const zone = vm.zone?.split("/").at(-1);
      out.push({
        provider: "gcp",
        alias: safeDiscoveredAlias(vm.name, "gcp-vm"),
        hostName,
        tags: ["gcp"],
        state: vm.status?.toLowerCase(),
        ...(zone ? { region: zone } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Parse `az vm list -d --output json`. */
export function parseAzureVmsJson(jsonText: string): DiscoveredHost[] {
  try {
    const list = JSON.parse(jsonText) as {
      name?: string;
      publicIps?: string;
      privateIps?: string;
      location?: string;
      powerState?: string;
      osProfile?: { adminUsername?: string };
    }[];
    if (!Array.isArray(list)) return [];
    const out: DiscoveredHost[] = [];
    for (const vm of list) {
      const hostName = (vm.publicIps || vm.privateIps || "").split(",")[0]
        ?.trim();
      if (!hostName || !vm.name) continue;
      out.push({
        provider: "azure",
        alias: safeDiscoveredAlias(vm.name, "az-vm"),
        hostName,
        ...(vm.osProfile?.adminUsername
          ? { user: vm.osProfile.adminUsername }
          : {}),
        tags: ["azure"],
        state: vm.powerState,
        region: vm.location,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Parse `doctl compute droplet list --output json`. */
export function parseDoctlDropletsJson(jsonText: string): DiscoveredHost[] {
  try {
    const list = JSON.parse(jsonText) as {
      name?: string;
      status?: string;
      region?: { slug?: string };
      networks?: { v4?: { ip_address?: string; type?: string }[] };
    }[];
    if (!Array.isArray(list)) return [];
    const out: DiscoveredHost[] = [];
    for (const d of list) {
      const v4 = d.networks?.v4 ?? [];
      const hostName = v4.find((n) => n.type === "public")?.ip_address ||
        v4[0]?.ip_address;
      if (!hostName || !d.name) continue;
      out.push({
        provider: "digitalocean",
        alias: safeDiscoveredAlias(d.name, "droplet"),
        hostName,
        user: "root",
        tags: ["digitalocean"],
        state: d.status,
        region: d.region?.slug,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Parse `multipass list --format json`. */
export function parseMultipassJson(jsonText: string): DiscoveredHost[] {
  try {
    const data = JSON.parse(jsonText) as {
      list?: {
        name?: string;
        state?: string;
        ipv4?: string[];
        release?: string;
      }[];
    };
    const out: DiscoveredHost[] = [];
    for (const vm of data.list ?? []) {
      const hostName = vm.ipv4?.[0];
      if (!hostName || !vm.name) continue;
      out.push({
        provider: "multipass",
        alias: safeDiscoveredAlias(vm.name, "vm"),
        hostName,
        user: "ubuntu",
        tags: ["multipass"],
        state: vm.state?.toLowerCase(),
        detail: vm.release,
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------------------
// #205 — Visual `known_hosts` Manager & Per-Host Session Logging
// ---------------------------------------------------------------------------------------------

export interface KnownHostEntry {
  /** 1-based line number in `~/.ssh/known_hosts`. */
  lineNumber: number;
  hosts: string;
  hashed: boolean;
  keyType: string;
  keyPreview: string;
}

/** Parse `~/.ssh/known_hosts` lines into structured inspectable entries. */
export function parseKnownHosts(text: string): KnownHostEntry[] {
  const out: KnownHostEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    // Optional `@cert-authority` or `@revoked` marker in col 0
    const offset = parts[0].startsWith("@") ? 1 : 0;
    const hosts = parts[offset];
    const keyType = parts[offset + 1];
    const keyData = parts[offset + 2];
    if (!hosts || !keyType || !keyData) continue;
    out.push({
      lineNumber: i + 1,
      hosts,
      hashed: hosts.startsWith("|1|"),
      keyType,
      keyPreview: keyData.length > 26
        ? `${keyData.slice(0, 14)}…${keyData.slice(-8)}`
        : keyData,
    });
  }
  return out;
}

/** Remove a single 1-based line from `~/.ssh/known_hosts` text without touching other lines. */
export function removeKnownHostLine(text: string, lineNumber: number): string {
  const lines = text.split("\n");
  if (lineNumber < 1 || lineNumber > lines.length) return text;
  lines.splice(lineNumber - 1, 1);
  return lines.join("\n");
}

/** Generate a clean timestamped SSH session log filename. */
export function buildSessionLogFilename(
  alias: string,
  now: Date = new Date(),
): string {
  const safe = alias.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 48) || "host";
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${
    pad(now.getUTCDate())
  }-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${
    pad(now.getUTCSeconds())
  }`;
  return `${safe}-${stamp}.log`;
}

// ---------------------------------------------------------------------------------------------
// #201 — Dual-Pane SFTP Permissions (`chmod` visual checkboxes) & Transfer Queue
// ---------------------------------------------------------------------------------------------

export interface ChmodTriad {
  r: boolean;
  w: boolean;
  x: boolean;
}

export interface ChmodBits {
  owner: ChmodTriad;
  group: ChmodTriad;
  other: ChmodTriad;
}

function digitToTriad(d: number): ChmodTriad {
  return {
    r: Boolean(d & 4),
    w: Boolean(d & 2),
    x: Boolean(d & 1),
  };
}

function triadToDigit(t: ChmodTriad): number {
  return (t.r ? 4 : 0) + (t.w ? 2 : 0) + (t.x ? 1 : 0);
}

/** Convert 3- or 4-digit octal string (`"755"` / `"0644"`) into visual r/w/x checkbox flags. */
export function octalToChmodBits(mode: string): ChmodBits {
  const m = mode.trim().replace(/^0(?=[0-7]{3}$)/, "");
  if (!/^[0-7]{3}$/.test(m)) {
    return {
      owner: { r: true, w: true, x: false },
      group: { r: true, w: false, x: false },
      other: { r: true, w: false, x: false },
    };
  }
  return {
    owner: digitToTriad(Number(m[0])),
    group: digitToTriad(Number(m[1])),
    other: digitToTriad(Number(m[2])),
  };
}

/** Convert visual r/w/x checkbox flags into a 3-digit octal chmod string (`"755"`). */
export function chmodBitsToOctal(bits: ChmodBits): string {
  return `${triadToDigit(bits.owner)}${triadToDigit(bits.group)}${
    triadToDigit(bits.other)
  }`;
}

/** Convert visual r/w/x checkbox flags into symbolic notation (`"rwxr-xr-x"`). */
export function chmodBitsToSymbolic(bits: ChmodBits): string {
  const fmt = (t: ChmodTriad) =>
    `${t.r ? "r" : "-"}${t.w ? "w" : "-"}${t.x ? "x" : "-"}`;
  return `${fmt(bits.owner)}${fmt(bits.group)}${fmt(bits.other)}`;
}

export interface SftpQueueItem {
  id: string;
  direction: "upload" | "download";
  name: string;
  source: string;
  dest: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  percent: number;
  error?: string;
}
