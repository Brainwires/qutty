/**
 * Per-Server MCP Security Policies & Tool Audit Log.
 *
 * Salvaged from Brainwires Studio's `mcp-security-manager.ts`:
 * - Enforces per-server read-only mode, allowed/blocked path globs, max file size,
 *   per-minute rate limits, and confirmation gates across all Coding harnesses.
 * - Maintains a bounded, inspectable audit trail of allowed and blocked MCP tool invocations.
 *
 * Pure and client-safe.
 *
 * @module
 */

export type McpAuditLevel = "none" | "basic" | "detailed";

export interface McpSecurityPolicy {
  serverId: string;
  readOnly: boolean;
  requireConfirmation: boolean;
  allowedPaths: string[];
  blockedPaths: string[];
  maxFileSizeBytes: number;
  rateLimitPerMinute: number;
  auditLevel: McpAuditLevel;
}

export interface McpToolCheckInput {
  serverId: string;
  toolName: string;
  mutating?: boolean;
  path?: string;
  fileSizeBytes?: number;
  nowMs?: number;
}

export interface McpPolicyDecision {
  allowed: boolean;
  requiresConfirmation?: boolean;
  reason?: string;
}

export interface McpAuditEntry {
  id: string;
  timestamp: number;
  serverId: string;
  toolName: string;
  allowed: boolean;
  requiresConfirmation?: boolean;
  reason?: string;
  path?: string;
  durationMs?: number;
}

export function defaultMcpSecurityPolicy(serverId: string): McpSecurityPolicy {
  return {
    serverId,
    readOnly: false,
    requireConfirmation: false,
    allowedPaths: [],
    blockedPaths: ["**/.env", "**/.env.*", "**/id_rsa*", "**/*.pem"],
    maxFileSizeBytes: 10 * 1024 * 1024,
    rateLimitPerMinute: 60,
    auditLevel: "basic",
  };
}

/** Normalize `.` / `..` segments and path separators so traversal cannot bypass glob rules. */
function normalizePolicyPath(raw: string): string {
  const trimmed = raw.trim().replaceAll("\\", "/");
  if (!trimmed) return "";
  const isAbs = trimmed.startsWith("/");
  const driveMatch = /^([A-Za-z]:)(?:\/(.*))?$/.exec(trimmed);
  const prefix = driveMatch ? driveMatch[1] : isAbs ? "/" : "";
  const rest = driveMatch
    ? (driveMatch[2] ?? "")
    : isAbs
    ? trimmed.slice(1)
    : trimmed;
  const parts: string[] = [];
  for (const seg of rest.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") {
        parts.pop();
      } else if (!isAbs && !driveMatch) {
        parts.push("..");
      }
    } else {
      parts.push(seg);
    }
  }
  if (driveMatch) {
    return parts.length ? `${prefix}/${parts.join("/")}` : `${prefix}/`;
  }
  if (isAbs) return `/${parts.join("/")}`;
  return parts.join("/");
}

/** Simple cross-platform glob matcher (`*`, `**`, `?`) with `.` / `..` normalization. */
export function matchSecurityGlob(
  pattern: string,
  targetPath: string,
): boolean {
  const normPattern = pattern.trim().replaceAll("\\", "/");
  const normTarget = normalizePolicyPath(targetPath);
  if (!normPattern || !normTarget) return false;
  let re = "^";
  for (let i = 0; i < normPattern.length; i++) {
    const ch = normPattern[i];
    if (ch === "*" && normPattern[i + 1] === "*") {
      if (normPattern[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      re += "[^/]*";
    } else if (ch === "?") {
      re += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re).test(normTarget);
}

/**
 * Evaluate whether an MCP tool invocation is permitted under `policy`, given recent
 * timestamps (ms) for rate-limiting on this server.
 */
export function evaluateMcpSecurityPolicy(
  policy: McpSecurityPolicy,
  op: McpToolCheckInput,
  recentServerCallTimestamps: readonly number[] = [],
): McpPolicyDecision {
  const now = op.nowMs ?? Date.now();

  if (policy.readOnly && op.mutating) {
    return {
      allowed: false,
      reason:
        `Server "${policy.serverId}" is in read-only mode (blocked ${op.toolName}).`,
    };
  }

  if (
    typeof op.fileSizeBytes === "number" && policy.maxFileSizeBytes > 0 &&
    op.fileSizeBytes > policy.maxFileSizeBytes
  ) {
    return {
      allowed: false,
      reason:
        `File size (${op.fileSizeBytes} B) exceeds policy limit (${policy.maxFileSizeBytes} B).`,
    };
  }

  if (op.path) {
    for (const blocked of policy.blockedPaths) {
      if (matchSecurityGlob(blocked, op.path)) {
        return {
          allowed: false,
          reason: `Path "${op.path}" matches blocked pattern "${blocked}".`,
        };
      }
    }
    if (policy.allowedPaths.length > 0) {
      const ok = policy.allowedPaths.some((p) =>
        matchSecurityGlob(p, op.path!)
      );
      if (!ok) {
        return {
          allowed: false,
          reason:
            `Path "${op.path}" is outside allowed paths for "${policy.serverId}".`,
        };
      }
    }
  }

  if (policy.rateLimitPerMinute > 0) {
    const windowStart = now - 60_000;
    const recentCount = recentServerCallTimestamps.filter((t) =>
      t >= windowStart
    )
      .length;
    if (recentCount >= policy.rateLimitPerMinute) {
      return {
        allowed: false,
        reason:
          `Rate limit exceeded (${policy.rateLimitPerMinute}/min) on "${policy.serverId}".`,
      };
    }
  }

  if (policy.requireConfirmation) {
    return {
      allowed: true,
      requiresConfirmation: true,
    };
  }

  return { allowed: true };
}

/** Append an audit entry to a bounded ring-buffer log (newest first). */
export function appendMcpAuditEntry(
  log: readonly McpAuditEntry[],
  entry: Omit<McpAuditEntry, "id" | "timestamp"> & {
    id?: string;
    timestamp?: number;
  },
  maxEntries = 200,
): McpAuditEntry[] {
  const next: McpAuditEntry = {
    id: entry.id ?? `aud-${Date.now().toString(36)}-${log.length + 1}`,
    timestamp: entry.timestamp ?? Date.now(),
    serverId: entry.serverId,
    toolName: entry.toolName,
    allowed: entry.allowed,
    ...(entry.requiresConfirmation ? { requiresConfirmation: true } : {}),
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(entry.path ? { path: entry.path } : {}),
    ...(typeof entry.durationMs === "number"
      ? { durationMs: entry.durationMs }
      : {}),
  };
  return [next, ...log].slice(0, Math.max(10, maxEntries));
}
