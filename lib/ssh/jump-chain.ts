/**
 * Bastion / ProxyJump Chain Builder, Visual Port-Forward Map & Multi-Host Cluster Grouping
 * for Qutty's SSH Connection Manager.
 *
 * Client-safe and pure.
 *
 * @module
 */

import { isSafeProxyJump, type SshHost } from "../ssh-config.ts";
import {
  configuredForwards,
  forwardKey,
  parseFavorite,
  type SshForward,
} from "../ssh-forward.ts";

export interface JumpHop {
  raw: string;
  user?: string;
  host: string;
  port?: number;
}

export interface TunnelEdge {
  spec: string;
  kind: "L" | "R" | "D";
  leftEnd: string;
  direction: "→" | "←" | "⇒";
  rightEnd: string;
  label: string;
}

export interface HostClusterGroup {
  tag: string;
  hosts: SshHost[];
}

/** Parse a comma-separated OpenSSH `ProxyJump` string into structured hops. */
export function parseJumpChain(proxyJump: string | undefined): JumpHop[] {
  if (!proxyJump?.trim()) return [];
  const out: JumpHop[] = [];
  for (const part of proxyJump.split(",")) {
    const raw = part.trim();
    if (!raw) continue;
    let rest = raw;
    let user: string | undefined;
    const at = rest.indexOf("@");
    if (at > 0) {
      user = rest.slice(0, at);
      rest = rest.slice(at + 1);
    }
    let host = rest;
    let port: number | undefined;
    const portMatch = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(rest);
    if (portMatch) {
      host = portMatch[1];
      const p = Number(portMatch[2]);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) port = p;
    }
    out.push({
      raw,
      ...(user ? { user } : {}),
      host,
      ...(port ? { port } : {}),
    });
  }
  return out;
}

/** Format a list of hop identifiers into a safe OpenSSH `ProxyJump` string. */
export function formatJumpChain(hops: readonly string[]): string {
  const clean = hops.map((h) => h.trim()).filter((h) => h.length > 0);
  const joined = clean.join(",");
  return joined && isSafeProxyJump(joined) ? joined : "";
}

/**
 * Recursively resolve the full Bastion / ProxyJump hop path for `host` across known SSH
 * hosts (guarded against cycles), ordered from nearest jump host to the final destination.
 */
export function resolveHostJumpPath(
  host: Pick<SshHost, "alias" | "proxyJump">,
  allHosts: readonly Pick<SshHost, "alias" | "proxyJump">[],
): string[] {
  const byAlias = new Map(allHosts.map((h) => [h.alias, h]));
  const chain: string[] = [];
  const visited = new Set<string>([host.alias]);

  const walk = (pj: string | undefined) => {
    for (const hop of parseJumpChain(pj)) {
      if (visited.has(hop.host)) continue;
      visited.add(hop.host);
      const match = byAlias.get(hop.host);
      if (match?.proxyJump) walk(match.proxyJump);
      chain.push(hop.raw);
    }
  };

  walk(host.proxyJump);
  chain.push(host.alias);
  return chain;
}

/** Build a visual tunnel topology list from a host's saved favorites and config directives. */
export function buildPortForwardMap(
  host: Pick<SshHost, "alias" | "forwards" | "directives">,
): TunnelEdge[] {
  const all: SshForward[] = [];
  const seen = new Set<string>();
  const add = (f: SshForward | undefined) => {
    if (!f) return;
    const key = forwardKey(f);
    if (seen.has(key)) return;
    seen.add(key);
    all.push(f);
  };
  for (const spec of host.forwards ?? []) add(parseFavorite(spec));
  for (const f of configuredForwards(host.directives ?? [])) add(f);

  const edges: TunnelEdge[] = [];
  for (const parsed of all) {
    const spec = forwardKey(parsed);
    if (parsed.kind === "local") {
      const leftEnd = `${parsed.bind ?? "localhost"}:${parsed.port}`;
      const rightEnd = `${parsed.host ?? "localhost"}:${parsed.hostPort ?? 0}`;
      edges.push({
        spec,
        kind: "L",
        leftEnd,
        direction: "→",
        rightEnd,
        label: `Local ${leftEnd} → ${rightEnd}`,
      });
    } else if (parsed.kind === "remote") {
      const leftEnd = `${host.alias}:${parsed.port}`;
      const rightEnd = `${parsed.host ?? "localhost"}:${parsed.hostPort ?? 0}`;
      edges.push({
        spec,
        kind: "R",
        leftEnd,
        direction: "←",
        rightEnd,
        label: `Remote ${leftEnd} ← ${rightEnd}`,
      });
    } else {
      const leftEnd = `${parsed.bind ?? "localhost"}:${parsed.port}`;
      edges.push({
        spec,
        kind: "D",
        leftEnd,
        direction: "⇒",
        rightEnd: `SOCKS5 (${host.alias})`,
        label: `Dynamic SOCKS5 on ${leftEnd}`,
      });
    }
  }
  return edges;
}

/** Group saved SSH hosts by tag for Multi-Host Cluster Broadcast launching. */
export function clusterGroupsFromHosts(
  hosts: readonly SshHost[],
): HostClusterGroup[] {
  const map = new Map<string, SshHost[]>();
  for (const h of hosts) {
    for (const rawTag of h.tags ?? []) {
      const tag = rawTag.trim().toLowerCase();
      if (!tag) continue;
      const list = map.get(tag) ?? [];
      list.push(h);
      map.set(tag, list);
    }
  }
  return [...map.entries()]
    .filter(([, list]) => list.length >= 2)
    .map(([tag, list]) => ({ tag, hosts: list }))
    .sort((a, b) =>
      b.hosts.length - a.hosts.length || a.tag.localeCompare(b.tag)
    );
}
