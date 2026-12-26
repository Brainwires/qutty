/**
 * Remote SSH Workspace Host model (Issue #267):
 * - Canonical remote path addressing: `ssh://<hostAlias>/<remoteAbsPath>`
 * - Strict host-alias & remote-path validation (rejecting option injection & shell metacharacters)
 * - POSIX single-quote shell escaping
 * - Strict discriminated-union connection lifecycle (`RemoteHostPhase` + `reduceRemoteHost`)
 * - Remote capabilities probe parser (`rg`, `git`, `python3`, `node`, `deno`, `lspServers`)
 * - Unified Host Tree data model (`UnifiedHostEntry` + `buildUnifiedHostTree`)
 *
 * Pure and client-safe.
 *
 * @module
 */

import { isAbsolutePath } from "../os-path.ts";
import {
  isSafeAlias,
  isSafeHost,
  isSafeUser,
  type SshHost,
  type SshTarget,
} from "../ssh-config.ts";
import type { DiscoveredHost } from "./termius.ts";
import type { RemoteMachineProbe } from "../remote-machines.ts";

// ---------------------------------------------------------------------------------------------
// Canonical `ssh://<hostAlias>/<remoteAbsPath>` URI & address model
// ---------------------------------------------------------------------------------------------

const REMOTE_SSH_SCHEME = "ssh://";
const MAX_REMOTE_PATH = 4096;

/** Parsed canonical remote SSH path (`ssh://<host>/<remotePath>`). */
export interface RemoteSshPath {
  readonly host: string;
  /** Always POSIX absolute (`/...`). */
  readonly remotePath: string;
}

/** Shell metacharacters, whitespace, and control characters forbidden in host aliases. */
// deno-lint-ignore no-control-regex
const FORBIDDEN_HOST_CHARS = /[\x00-\x20\x7f;|&$`()<>\\"'*?~!#/]/;

/**
 * Validate a host alias (or `user@host[:port]` destination) for use in `ssh://<host>/...`.
 * Strictly rejects leading `-` (SSH option injection such as `-oProxyCommand=...`),
 * whitespace, NUL/control chars, and shell metacharacters.
 */
export function isValidRemoteHostAlias(host: string): boolean {
  if (!host || host.length > 320) return false;
  if (host.startsWith("-")) return false;
  if (FORBIDDEN_HOST_CHARS.test(host)) return false;

  if (!host.includes("@") && !host.includes(":")) {
    return isSafeAlias(host);
  }

  let rest = host;
  const at = host.lastIndexOf("@");
  if (at >= 0) {
    const user = host.slice(0, at);
    rest = host.slice(at + 1);
    if (!user || !isSafeUser(user)) return false;
    if (user.startsWith("-")) return false;
  }

  let hostPart = rest;
  let portText: string | undefined;
  const colon = rest.indexOf(":");
  if (colon >= 0) {
    // Reject multiple colons (ambiguous/unbracketed) unless strict single :port
    if (rest.indexOf(":", colon + 1) >= 0) return false;
    hostPart = rest.slice(0, colon);
    portText = rest.slice(colon + 1);
  }
  if (!hostPart || hostPart.startsWith("-") || !isSafeHost(hostPart)) {
    return false;
  }
  if (portText !== undefined) {
    if (!/^\d{1,5}$/.test(portText)) return false;
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

/** Validate a remote POSIX absolute path (no NUL/CR/LF, no `..` traversal segments). */
export function isValidRemoteAbsPath(path: string): boolean {
  if (!path || path.length > MAX_REMOTE_PATH) return false;
  if (!path.startsWith("/")) return false;
  if (/[\0\r\n]/.test(path)) return false;
  const segs = path.split("/");
  if (segs.some((s) => s === "..")) return false;
  return true;
}

/** Fast check for whether `value` uses the `ssh://` remote workspace scheme. */
export function isRemoteSshUri(value: string): boolean {
  return value.startsWith(REMOTE_SSH_SCHEME);
}

/** Normalize redundant slashes and trailing slash (preserving `"/"`). */
function normalizeRemotePosixPath(raw: string): string {
  const collapsed = raw.replace(/\/{2,}/g, "/");
  if (collapsed.length > 1 && collapsed.endsWith("/")) {
    return collapsed.slice(0, -1);
  }
  return collapsed || "/";
}

/**
 * Parse `ssh://<hostAlias>/<remoteAbsPath>` into `{ host, remotePath }`, or `null` if invalid.
 *
 * Examples:
 * - `"ssh://devbox/home/alice/repo"` -> `{ host: "devbox", remotePath: "/home/alice/repo" }`
 * - `"ssh://devbox/"` -> `{ host: "devbox", remotePath: "/" }`
 * - `"ssh://-oProxyCommand=id/tmp"` -> `null`
 */
export function parseRemoteSshUri(uri: string): RemoteSshPath | null {
  if (!isRemoteSshUri(uri)) return null;
  if (/[\0\r\n]/.test(uri)) return null;
  const rest = uri.slice(REMOTE_SSH_SCHEME.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const host = rest.slice(0, slash);
  const rawPath = rest.slice(slash);
  if (!isValidRemoteHostAlias(host)) return null;
  const remotePath = normalizeRemotePosixPath(rawPath);
  if (!isValidRemoteAbsPath(remotePath)) return null;
  return { host, remotePath };
}

/** Format `{ host, remoteAbsPath }` as a canonical `ssh://<host>/<remoteAbsPath>` URI. */
export function formatRemoteSshUri(
  host: string,
  remoteAbsPath: string,
): string {
  if (!isValidRemoteHostAlias(host)) {
    throw new Error(`Invalid SSH host alias: ${host}`);
  }
  if (!isValidRemoteAbsPath(remoteAbsPath)) {
    throw new Error(`Invalid remote absolute path: ${remoteAbsPath}`);
  }
  const normalized = normalizeRemotePosixPath(remoteAbsPath);
  return `${REMOTE_SSH_SCHEME}${host}${normalized}`;
}

/** True when `path` is either a valid local absolute path or a valid `ssh://<host>/<path>` URI. */
export function isAbsoluteOrRemotePath(path: string): boolean {
  return isAbsolutePath(path) || parseRemoteSshUri(path) !== null;
}

/** Return the parent `ssh://` URI for `uri` (clamped at `ssh://<host>/`). */
export function remoteParentUri(uri: string): string {
  const parsed = parseRemoteSshUri(uri);
  if (!parsed) return uri;
  if (parsed.remotePath === "/") return formatRemoteSshUri(parsed.host, "/");
  const idx = parsed.remotePath.lastIndexOf("/");
  const parent = idx <= 0 ? "/" : parsed.remotePath.slice(0, idx);
  return formatRemoteSshUri(parsed.host, parent);
}

/** Join POSIX path segments onto a `ssh://<host>/<path>` URI safely. */
export function remoteJoinUri(baseUri: string, ...parts: string[]): string {
  const parsed = parseRemoteSshUri(baseUri);
  if (!parsed) throw new Error(`Invalid remote SSH URI: ${baseUri}`);
  let cur = parsed.remotePath;
  for (const part of parts) {
    if (!part) continue;
    if (/[\0\r\n]/.test(part)) {
      throw new Error("Remote path segment must not contain control chars");
    }
    const clean = part.replace(/^\/+|\/+$/g, "");
    if (!clean) continue;
    if (clean.split("/").some((s) => s === "..")) {
      throw new Error("Remote path segment must not contain '..'");
    }
    cur = cur === "/" ? `/${clean}` : `${cur}/${clean}`;
  }
  return formatRemoteSshUri(parsed.host, cur);
}

/**
 * Compute the relative path of `fullUri` inside `rootUri` on the same SSH host,
 * or `null` if on different hosts or outside `rootUri`.
 */
export function remoteRelPath(fullUri: string, rootUri: string): string | null {
  const full = parseRemoteSshUri(fullUri);
  const root = parseRemoteSshUri(rootUri);
  if (!full || !root || full.host !== root.host) return null;
  if (root.remotePath === "/") {
    return full.remotePath === "/" ? "" : full.remotePath.slice(1);
  }
  if (full.remotePath === root.remotePath) return "";
  if (full.remotePath.startsWith(`${root.remotePath}/`)) {
    return full.remotePath.slice(root.remotePath.length + 1);
  }
  return null;
}

/** Convert a validated remote host string (`devbox` or `user@host:port`) into an `SshTarget`. */
export function remoteTargetFromHost(host: string): SshTarget {
  if (!isValidRemoteHostAlias(host)) {
    throw new Error(`Invalid SSH host alias: ${host}`);
  }
  if (!host.includes("@") && !host.includes(":")) {
    return { alias: host };
  }
  let user: string | undefined;
  let rest = host;
  const at = host.lastIndexOf("@");
  if (at >= 0) {
    user = host.slice(0, at);
    rest = host.slice(at + 1);
  }
  const colon = rest.indexOf(":");
  const hostName = colon >= 0 ? rest.slice(0, colon) : rest;
  const port = colon >= 0 ? Number(rest.slice(colon + 1)) : undefined;
  return {
    ...(user ? { user } : {}),
    host: hostName,
    ...(port !== undefined ? { port } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// POSIX shell escaping (NEVER interpolate untrusted strings unquoted!)
// ---------------------------------------------------------------------------------------------

/** Single-quote a value for a POSIX `/bin/sh` command line; rejects NUL bytes. */
export function posixShellQuote(value: string): string {
  if (value.includes("\0")) {
    throw new Error("Shell argument must not contain NUL bytes");
  }
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Join an argv array into a strictly single-quoted POSIX shell command string. */
export function posixShellJoin(argv: readonly string[]): string {
  return argv.map(posixShellQuote).join(" ");
}

// ---------------------------------------------------------------------------------------------
// Strict discriminated-union connection lifecycle (`RemoteHostPhase`)
// ---------------------------------------------------------------------------------------------

export interface RemoteHostCapabilities {
  readonly rg: boolean;
  readonly git: boolean;
  readonly python3: boolean;
  readonly node: boolean;
  readonly deno: boolean;
  readonly lspServers: readonly string[];
}

export const EMPTY_REMOTE_CAPABILITIES: RemoteHostCapabilities = {
  rg: false,
  git: false,
  python3: false,
  node: false,
  deno: false,
  lspServers: [],
};

export type RemoteHostPhase =
  | { readonly kind: "disconnected" }
  | {
    readonly kind: "connecting";
    readonly host: string;
    readonly attempt: number;
  }
  | {
    readonly kind: "connected";
    readonly host: string;
    readonly remoteHome: string;
    readonly capabilities: RemoteHostCapabilities;
    readonly connectedAt: number;
  }
  | {
    readonly kind: "reconnecting";
    readonly host: string;
    readonly attempt: number;
    readonly lastError: string;
  }
  | {
    readonly kind: "error";
    readonly host: string;
    readonly message: string;
  };

export type RemoteHostAction =
  | { readonly type: "connect"; readonly host: string }
  | {
    readonly type: "connected";
    readonly host: string;
    readonly remoteHome: string;
    readonly capabilities: RemoteHostCapabilities;
    readonly connectedAt: number;
  }
  | {
    readonly type: "connectionLost";
    readonly host: string;
    readonly error: string;
  }
  | { readonly type: "reconnect"; readonly host: string }
  | {
    readonly type: "error";
    readonly host: string;
    readonly message: string;
  }
  | { readonly type: "disconnect" };

export const INITIAL_REMOTE_HOST_PHASE: RemoteHostPhase = {
  kind: "disconnected",
};

/** Pure state machine reducer for {@linkcode RemoteHostPhase}. */
export function reduceRemoteHost(
  phase: RemoteHostPhase,
  action: RemoteHostAction,
): RemoteHostPhase {
  switch (action.type) {
    case "disconnect":
      return INITIAL_REMOTE_HOST_PHASE;

    case "connect": {
      if (phase.kind === "connecting" && phase.host === action.host) {
        return {
          kind: "connecting",
          host: action.host,
          attempt: phase.attempt + 1,
        };
      }
      if (phase.kind === "reconnecting" && phase.host === action.host) {
        return {
          kind: "reconnecting",
          host: action.host,
          attempt: phase.attempt + 1,
          lastError: phase.lastError,
        };
      }
      return { kind: "connecting", host: action.host, attempt: 1 };
    }

    case "connected":
      return {
        kind: "connected",
        host: action.host,
        remoteHome: action.remoteHome,
        capabilities: action.capabilities,
        connectedAt: action.connectedAt,
      };

    case "connectionLost": {
      const nextAttempt =
        phase.kind === "reconnecting" && phase.host === action.host
          ? phase.attempt + 1
          : 1;
      return {
        kind: "reconnecting",
        host: action.host,
        attempt: nextAttempt,
        lastError: action.error,
      };
    }

    case "reconnect": {
      if (phase.kind === "reconnecting" && phase.host === action.host) {
        return {
          kind: "reconnecting",
          host: action.host,
          attempt: phase.attempt + 1,
          lastError: phase.lastError,
        };
      }
      return {
        kind: "reconnecting",
        host: action.host,
        attempt: 1,
        lastError: "Reconnecting to remote host",
      };
    }

    case "error":
      return {
        kind: "error",
        host: action.host,
        message: action.message,
      };
  }
}

// ---------------------------------------------------------------------------------------------
// Remote capabilities probe & disconnect error classifier
// ---------------------------------------------------------------------------------------------

const KNOWN_LSP_PROGS = [
  "deno",
  "typescript-language-server",
  "rust-analyzer",
  "basedpyright-langserver",
  "pyright-langserver",
  "pylsp",
  "gopls",
  "clangd",
  "zls",
  "sourcekit-lsp",
  "lua-language-server",
  "bash-language-server",
  "taplo",
  "terraform-ls",
  "nil",
  "yaml-language-server",
] as const;

/** Read-only POSIX `/bin/sh` probe script detecting `$HOME`, CLI tools, and LSP binaries. */
export const REMOTE_CAPABILITIES_PROBE_SCRIPT = [
  'printf "HOME=%s\\n" "${HOME:-/}"',
  'for t in rg git python3 node deno; do command -v "$t" >/dev/null 2>&1 && printf "TOOL=%s\\n" "$t"; done',
  `for l in ${
    KNOWN_LSP_PROGS.join(" ")
  }; do command -v "$l" >/dev/null 2>&1 && printf "LSP=%s\\n" "$l"; done`,
  "true",
].join("; ");

/** Parse stdout from {@linkcode REMOTE_CAPABILITIES_PROBE_SCRIPT}. */
export function parseRemoteCapabilitiesProbe(stdout: string): {
  remoteHome: string;
  capabilities: RemoteHostCapabilities;
} {
  let remoteHome = "/";
  const tools = new Set<string>();
  const lspServers: string[] = [];
  const seenLsp = new Set<string>();

  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("HOME=")) {
      const candidate = line.slice("HOME=".length).trim();
      if (isValidRemoteAbsPath(candidate)) {
        remoteHome = normalizeRemotePosixPath(candidate);
      }
    } else if (line.startsWith("TOOL=")) {
      tools.add(line.slice("TOOL=".length).trim());
    } else if (line.startsWith("LSP=")) {
      const lsp = line.slice("LSP=".length).trim();
      if (lsp && !seenLsp.has(lsp)) {
        seenLsp.add(lsp);
        lspServers.push(lsp);
      }
    }
  }

  return {
    remoteHome,
    capabilities: {
      rg: tools.has("rg"),
      git: tools.has("git"),
      python3: tools.has("python3"),
      node: tools.has("node"),
      deno: tools.has("deno"),
      lspServers,
    },
  };
}

const DISCONNECT_PATTERNS =
  /broken pipe|connection reset|connection closed|connection timed out|connection refused|closed by remote host|no route to host|network is unreachable|control socket connect|mux_client|client_loop: send disconnect|ssh_exchange_identification|remote host .* disconnected|transport closed/i;

/** Detect whether an SSH exit code / error message indicates a network or ControlMaster drop. */
export function isDisconnectError(
  message: string,
  exitCode?: number,
): boolean {
  if (exitCode === 255) return true;
  return DISCONNECT_PATTERNS.test(message);
}

// ---------------------------------------------------------------------------------------------
// Unified Host Tree Data Model (`UnifiedHostEntry`)
// ---------------------------------------------------------------------------------------------

export interface RemoteAgentStatusRollup {
  readonly total: number;
  readonly busy: number;
  readonly harnesses: readonly string[];
}

export interface UnifiedHostEntry {
  readonly id: string;
  readonly kind: "local" | "ssh" | "tailscale";
  readonly label: string;
  readonly hostAlias?: string;
  readonly detail?: string;
  readonly phase: RemoteHostPhase;
  readonly openFolders: readonly string[];
  readonly agentRollup: RemoteAgentStatusRollup;
}

export interface UnifiedHostTreeInput {
  readonly localHome?: string;
  readonly localFolders?: readonly string[];
  readonly localAgents?: {
    readonly total: number;
    readonly busy: number;
    readonly harnesses: readonly string[];
  };
  readonly sshHosts: readonly SshHost[];
  readonly discoveredHosts?: readonly DiscoveredHost[];
  readonly phases: Readonly<Record<string, RemoteHostPhase>>;
  readonly openRemoteFolders?: readonly string[];
  readonly probes?: Readonly<Record<string, RemoteMachineProbe>>;
}

/**
 * Build the Unified Host Tree combining Local + configured SSH hosts + discovered Tailscale hosts,
 * enriched with live connection phase, open folders, and running agent rollup.
 */
export function buildUnifiedHostTree(
  input: UnifiedHostTreeInput,
): UnifiedHostEntry[] {
  const remoteFoldersByHost = new Map<string, string[]>();
  for (const uri of input.openRemoteFolders ?? []) {
    const parsed = parseRemoteSshUri(uri);
    if (!parsed) continue;
    const list = remoteFoldersByHost.get(parsed.host) ?? [];
    if (!list.includes(uri)) list.push(uri);
    remoteFoldersByHost.set(parsed.host, list);
  }

  const localEntry: UnifiedHostEntry = {
    id: "local",
    kind: "local",
    label: "Local Machine",
    detail: input.localHome ?? "This computer",
    phase: {
      kind: "connected",
      host: "local",
      remoteHome: input.localHome ?? "/",
      capabilities: {
        rg: true,
        git: true,
        python3: true,
        node: true,
        deno: true,
        lspServers: [],
      },
      connectedAt: 0,
    },
    openFolders: [...new Set(input.localFolders ?? [])],
    agentRollup: input.localAgents ?? { total: 0, busy: 0, harnesses: [] },
  };

  const remoteEntries: UnifiedHostEntry[] = [];
  const seenAliases = new Set<string>();

  const rollupFor = (alias: string): RemoteAgentStatusRollup => {
    const probe = input.probes?.[alias];
    if (!probe || probe.agents.length === 0) {
      return { total: 0, busy: 0, harnesses: [] };
    }
    const harnesses = [...new Set(probe.agents.map((a) => a.harness))];
    return {
      total: probe.agents.length,
      busy: probe.agents.length,
      harnesses,
    };
  };

  for (const h of input.sshHosts) {
    if (h.protocol && h.protocol !== "ssh") continue;
    if (!isValidRemoteHostAlias(h.alias)) continue;
    seenAliases.add(h.alias);
    const detail = [
      h.user ? `${h.user}@${h.hostName ?? h.alias}` : (h.hostName ?? h.alias),
      h.port && h.port !== 22 ? `:${h.port}` : "",
    ].join("");
    remoteEntries.push({
      id: `ssh:${h.alias}`,
      kind: "ssh",
      label: h.alias,
      hostAlias: h.alias,
      detail,
      phase: input.phases[h.alias] ?? INITIAL_REMOTE_HOST_PHASE,
      openFolders: remoteFoldersByHost.get(h.alias) ?? [],
      agentRollup: rollupFor(h.alias),
    });
  }

  for (const d of input.discoveredHosts ?? []) {
    if (d.provider !== "tailscale") continue;
    const candidate = isValidRemoteHostAlias(d.alias)
      ? d.alias
      : isValidRemoteHostAlias(d.hostName)
      ? d.hostName
      : null;
    if (!candidate || seenAliases.has(candidate)) continue;
    seenAliases.add(candidate);
    remoteEntries.push({
      id: `tailscale:${candidate}`,
      kind: "tailscale",
      label: d.alias || candidate,
      hostAlias: candidate,
      detail: d.detail || d.hostName,
      phase: input.phases[candidate] ?? INITIAL_REMOTE_HOST_PHASE,
      openFolders: remoteFoldersByHost.get(candidate) ?? [],
      agentRollup: rollupFor(candidate),
    });
  }

  const phaseRank = (p: RemoteHostPhase): number => {
    if (p.kind === "connected") return 0;
    if (p.kind === "connecting" || p.kind === "reconnecting") return 1;
    if (p.kind === "error") return 2;
    return 3;
  };

  remoteEntries.sort((a, b) =>
    phaseRank(a.phase) - phaseRank(b.phase) ||
    b.openFolders.length - a.openFolders.length ||
    a.label.localeCompare(b.label)
  );

  return [localEntry, ...remoteEntries];
}
