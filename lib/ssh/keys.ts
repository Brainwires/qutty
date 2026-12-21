/**
 * SSH Key Manager helpers: safe key-name validation, `~/.ssh/*.pub` line parser,
 * `ssh-add -l` agent fingerprint parser, and `ssh-copy-id` command builder.
 *
 * Never reads or returns private key material. Client-safe and pure.
 *
 * @module
 */

import type { SshHost } from "../ssh-config.ts";

export type SshKeyType =
  | "ed25519"
  | "ed25519-sk"
  | "rsa"
  | "ecdsa"
  | "ecdsa-sk";

export interface SshKeyEntry {
  name: string;
  privatePath: string;
  publicPath: string;
  keyType: string;
  bits?: number;
  fingerprint?: string;
  comment?: string;
  publicKey?: string;
  loadedInAgent: boolean;
}

export interface AgentLoadedKey {
  bits?: number;
  fingerprint: string;
  comment: string;
  keyType: string;
}

const SAFE_KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Validate a new SSH key filename under `~/.ssh/` (prevents path traversal & flags). */
export function validateKeyGenName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Key name is required.";
  if (!SAFE_KEY_NAME.test(trimmed) || trimmed.includes("..")) {
    return "Use letters, digits, dots, underscores, or hyphens (no slashes).";
  }
  if (
    trimmed === "config" || trimmed === "known_hosts" ||
    trimmed === "authorized_keys"
  ) {
    return `"${trimmed}" is a reserved OpenSSH filename.`;
  }
  return null;
}

/** Parse a standard OpenSSH `.pub` line (`ssh-ed25519 AAAA... user@host`). */
export function parsePublicKeyLine(
  raw: string,
): { keyType: string; comment?: string; publicKey: string } | null {
  const line = raw.trim().split(/\r?\n/).find((l) => l.trim().length > 0);
  if (!line) return null;
  const parts = line.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const rawType = parts[0];
  const keyType = rawType.startsWith("sk-ssh-ed25519")
    ? "ED25519-SK (FIDO2)"
    : rawType.startsWith("sk-ecdsa-")
    ? "ECDSA-SK (FIDO2)"
    : rawType.startsWith("ssh-ed25519")
    ? "ED25519"
    : rawType.startsWith("ssh-rsa")
    ? "RSA"
    : rawType.startsWith("ecdsa-")
    ? "ECDSA"
    : rawType.toUpperCase();
  const comment = parts.length >= 3 ? parts.slice(2).join(" ") : undefined;
  return {
    keyType,
    ...(comment ? { comment } : {}),
    publicKey: line.trim(),
  };
}

/** Parse output of `ssh-add -l` into loaded agent key records. */
export function parseSshAddList(stdout: string): AgentLoadedKey[] {
  const out: AgentLoadedKey[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /has no identities/i.test(line)) continue;
    // Example: `256 SHA256:abcd1234 user@mac (ED25519)`
    const m = /^(\d+)\s+((?:SHA256|MD5):[^\s]+)\s+(.*?)\s+\(([^)]+)\)$/.exec(
      line,
    );
    if (!m) continue;
    out.push({
      bits: Number(m[1]),
      fingerprint: m[2],
      comment: m[3].trim(),
      keyType: m[4].trim().toUpperCase(),
    });
  }
  return out;
}

/** Build a copyable `ssh-copy-id` command for deploying a public key to a host. */
export function buildCopyIdCommand(
  publicPath: string,
  host?: Pick<SshHost, "alias" | "user" | "hostName" | "port">,
): string {
  const quotedPub = /\s/.test(publicPath) ? `"${publicPath}"` : publicPath;
  if (!host) return `ssh-copy-id -i ${quotedPub} user@hostname`;
  const target = host.alias
    ? host.alias
    : host.user
    ? `${host.user}@${host.hostName ?? ""}`
    : host.hostName ?? "hostname";
  const portFlag = !host.alias && host.port && host.port !== 22
    ? ` -p ${host.port}`
    : "";
  return `ssh-copy-id -i ${quotedPub}${portFlag} ${target}`;
}
