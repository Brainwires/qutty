/**
 * Multi-Account Quota Tracking, Space-Level Account Binding, Auto-Failover, and
 * Wait-and-Resume planning for Qutty's Coding tiles and Companion brain.
 *
 * Manages pools of user-configured CLI harness accounts (e.g. multiple Claude Code,
 * Codex, Gemini CLI, or Antigravity logins isolated via `configDir` or `envOverrides`),
 * tracks per-account usage percentages and rate-limit cooldowns, resolves the best
 * account per Space, fails over automatically when an account hits a quota wall, and
 * computes bounded wait-and-resume windows when every account for a harness is cooling down.
 *
 * Client-safe and pure.
 *
 * @module
 */

import { AGENT_KINDS, type AgentKind } from "./adapter.ts";
import type { BrainEngine } from "../companion/settings.ts";

/** Any coding-agent or companion-brain harness that can hold pooled accounts. */
export type AccountHarness = AgentKind | BrainEngine;

/** Live availability state of a single pooled account. */
export type AccountStatus =
  | "ok"
  | "near-limit"
  | "exhausted"
  | "cooldown"
  | "disabled";

/** A single configured account for a coding-agent or companion harness. */
export interface AgentAccount {
  /** Stable unique identifier for this account within the pool. */
  id: string;
  /** Which harness this account authenticates (`claude`, `codex`, `gemini`, …). */
  harness: AccountHarness;
  /** Human-readable display label (e.g. `"Work"`, `"Personal Pro"`). */
  label: string;
  /** Optional account email shown in pickers and tooltips. */
  email?: string;
  /** Optional environment overrides applied when launching the harness CLI. */
  envOverrides?: Record<string, string>;
  /** Optional isolated config directory (e.g. `CLAUDE_CONFIG_DIR` / `CODEX_HOME`). */
  configDir?: string;
  /** Current quota consumption as a percentage (`0..100`). */
  usagePct: number;
  /** Optional tokens consumed in the active quota window. */
  tokensUsed?: number;
  /** Optional token ceiling for the active quota window. */
  tokenLimit?: number;
  /** Epoch ms when the current quota window resets, or `null` if unknown. */
  resetAt: number | null;
  /** Epoch ms until an active rate-limit cooldown clears, or `null` if none. */
  rateLimitedUntil: number | null;
  /** Whether this account is the preferred default for its harness. */
  isDefault?: boolean;
  /** Temporarily excluded from selection, failover, and wait-and-resume. */
  disabled?: boolean;
  /** Epoch ms when this account was last dispatched a turn. */
  lastUsedAt?: number;
}

/** Persistent pool configuration across all harnesses and Spaces. */
export interface AccountPoolConfig {
  /** Configured accounts across all harnesses. */
  accounts: AgentAccount[];
  /** Per-Space preferred account overrides: `spaceId -> harness -> accountId`. */
  spaceBindings: Record<string, Record<string, string>>;
  /** Automatically switch to an alternate usable account on rate limit. */
  autoFailover: boolean;
  /** Automatically wait and resume when all accounts are rate-limited within `maxWaitMs`. */
  autoWaitAndResume: boolean;
  /** Maximum delay (ms) allowed for automatic wait-and-resume. */
  maxWaitMs: number;
}

/** Decision returned by {@linkcode computeWaitAndResume}. */
export interface WaitAndResumePlan {
  /** Whether the caller should pause and retry at `resumeAt`. */
  shouldWait: boolean;
  /** Epoch ms when the earliest account is expected to become usable, or `null`. */
  resumeAt: number | null;
  /** Delay in milliseconds until `resumeAt` (`0` when no wait applies). */
  waitMs: number;
  /** Account expected to be ready first (or already ready), or `null`. */
  accountId: string | null;
  /** Short human-readable explanation for UI banners and logs. */
  reason: string;
}

/** Quota percentage at or above which an account is reported as `"near-limit"`. */
const NEAR_LIMIT_PCT = 80;
/** Default automatic wait-and-resume cap: 30 minutes. */
const DEFAULT_MAX_WAIT_MS = 30 * 60 * 1000;
/** Upper bound for sanitized `maxWaitMs`: 24 hours. */
const MAX_ALLOWED_WAIT_MS = 24 * 60 * 60 * 1000;
/** Maximum number of accounts kept in a pool. */
const MAX_ACCOUNTS = 64;
/** Valid POSIX-style environment variable identifier. */
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Default empty account pool configuration. */
export const DEFAULT_ACCOUNT_POOL_CONFIG: AccountPoolConfig = {
  accounts: [],
  spaceBindings: {},
  autoFailover: true,
  autoWaitAndResume: true,
  maxWaitMs: DEFAULT_MAX_WAIT_MS,
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function isAccountHarness(v: unknown): v is AccountHarness {
  return typeof v === "string" &&
    (AGENT_KINDS as readonly string[]).includes(v);
}

function clampUsagePct(v: number): number {
  const clamped = Math.min(100, Math.max(0, v));
  return Math.round(clamped * 10) / 10;
}

function sanitizeEnvOverrides(
  raw: unknown,
): Record<string, string> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 32) break;
    if (!ENV_KEY_RE.test(k) || typeof v !== "string") continue;
    out[k] = v.slice(0, 4096);
    count++;
  }
  return count > 0 ? out : undefined;
}

function sanitizeTimestampOrNull(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  return null;
}

/**
 * Validate and normalize an untrusted {@linkcode AccountPoolConfig} payload from storage
 * or IPC. Deduplicates account IDs, enforces at most one default account per harness,
 * clamps numeric ranges, and prunes stale or mismatched Space bindings.
 */
export function sanitizeAccountPoolConfig(raw: unknown): AccountPoolConfig {
  const base: AccountPoolConfig = {
    accounts: [],
    spaceBindings: {},
    autoFailover: DEFAULT_ACCOUNT_POOL_CONFIG.autoFailover,
    autoWaitAndResume: DEFAULT_ACCOUNT_POOL_CONFIG.autoWaitAndResume,
    maxWaitMs: DEFAULT_ACCOUNT_POOL_CONFIG.maxWaitMs,
  };
  if (!isRecord(raw)) return base;

  const accounts: AgentAccount[] = [];
  const seenIds = new Set<string>();
  const defaultByHarness = new Set<AccountHarness>();
  const accountHarnessById = new Map<string, AccountHarness>();

  if (Array.isArray(raw.accounts)) {
    for (const item of raw.accounts) {
      if (accounts.length >= MAX_ACCOUNTS) break;
      if (!isRecord(item)) continue;
      if (typeof item.id !== "string") continue;
      const id = item.id.trim().slice(0, 64);
      if (!id || seenIds.has(id)) continue;
      if (!isAccountHarness(item.harness)) continue;

      const email = typeof item.email === "string"
        ? item.email.trim().slice(0, 120)
        : "";
      const rawLabel = typeof item.label === "string"
        ? item.label.trim().slice(0, 64)
        : "";
      const label = rawLabel || email || id;

      const envOverrides = sanitizeEnvOverrides(item.envOverrides);
      const configDir = typeof item.configDir === "string"
        ? item.configDir.trim().slice(0, 512)
        : "";

      const tokensUsed = typeof item.tokensUsed === "number" &&
          Number.isFinite(item.tokensUsed) && item.tokensUsed >= 0
        ? Math.round(item.tokensUsed)
        : undefined;
      const tokenLimit = typeof item.tokenLimit === "number" &&
          Number.isFinite(item.tokenLimit) && item.tokenLimit > 0
        ? Math.round(item.tokenLimit)
        : undefined;

      let usagePct = 0;
      if (typeof item.usagePct === "number" && Number.isFinite(item.usagePct)) {
        usagePct = clampUsagePct(item.usagePct);
      } else if (tokensUsed !== undefined && tokenLimit !== undefined) {
        usagePct = clampUsagePct((tokensUsed / tokenLimit) * 100);
      }

      const resetAt = sanitizeTimestampOrNull(item.resetAt);
      const rateLimitedUntil = sanitizeTimestampOrNull(item.rateLimitedUntil);
      const disabled = item.disabled === true ? true : undefined;
      const lastUsedAt = typeof item.lastUsedAt === "number" &&
          Number.isFinite(item.lastUsedAt) && item.lastUsedAt >= 0
        ? Math.round(item.lastUsedAt)
        : undefined;

      let isDefault: boolean | undefined;
      if (item.isDefault === true && !defaultByHarness.has(item.harness)) {
        isDefault = true;
        defaultByHarness.add(item.harness);
      }

      const account: AgentAccount = {
        id,
        harness: item.harness,
        label,
        ...(email ? { email } : {}),
        ...(envOverrides ? { envOverrides } : {}),
        ...(configDir ? { configDir } : {}),
        usagePct,
        ...(tokensUsed !== undefined ? { tokensUsed } : {}),
        ...(tokenLimit !== undefined ? { tokenLimit } : {}),
        resetAt,
        rateLimitedUntil,
        ...(isDefault ? { isDefault } : {}),
        ...(disabled ? { disabled } : {}),
        ...(lastUsedAt !== undefined ? { lastUsedAt } : {}),
      };

      seenIds.add(id);
      accountHarnessById.set(id, item.harness);
      accounts.push(account);
    }
  }

  const spaceBindings: Record<string, Record<string, string>> = {};
  if (isRecord(raw.spaceBindings)) {
    for (const [rawSpaceId, rawMap] of Object.entries(raw.spaceBindings)) {
      const spaceId = rawSpaceId.trim().slice(0, 128);
      if (!spaceId || !isRecord(rawMap)) continue;
      const cleanMap: Record<string, string> = {};
      let count = 0;
      for (const [harnessKey, rawAccId] of Object.entries(rawMap)) {
        if (!isAccountHarness(harnessKey) || typeof rawAccId !== "string") {
          continue;
        }
        const accId = rawAccId.trim();
        if (accountHarnessById.get(accId) !== harnessKey) continue;
        cleanMap[harnessKey] = accId;
        count++;
      }
      if (count > 0) spaceBindings[spaceId] = cleanMap;
    }
  }

  const autoFailover = typeof raw.autoFailover === "boolean"
    ? raw.autoFailover
    : base.autoFailover;
  const autoWaitAndResume = typeof raw.autoWaitAndResume === "boolean"
    ? raw.autoWaitAndResume
    : base.autoWaitAndResume;
  const maxWaitMs =
    typeof raw.maxWaitMs === "number" && Number.isFinite(raw.maxWaitMs)
      ? Math.round(
        Math.min(MAX_ALLOWED_WAIT_MS, Math.max(0, raw.maxWaitMs)),
      )
      : base.maxWaitMs;

  return {
    accounts,
    spaceBindings,
    autoFailover,
    autoWaitAndResume,
    maxWaitMs,
  };
}

/** Whether an account's stored quota/cooldown window has already elapsed by `now`. */
function hasRecovered(account: AgentAccount, now: number): boolean {
  if (account.rateLimitedUntil !== null && account.rateLimitedUntil > now) {
    return false;
  }
  if (account.resetAt !== null && account.resetAt <= now) return true;
  if (
    account.resetAt === null &&
    account.rateLimitedUntil !== null &&
    account.rateLimitedUntil <= now
  ) {
    return true;
  }
  return false;
}

/** Effective usage percentage at `now` (`0` once a tracked reset/cooldown has passed). */
function effectiveUsagePct(account: AgentAccount, now: number): number {
  return hasRecovered(account, now) ? 0 : clampUsagePct(account.usagePct);
}

/**
 * Compute an account's current availability state at `now`:
 * - `"disabled"`: explicitly disabled by the user
 * - `"cooldown"`: active `rateLimitedUntil` in the future
 * - `"exhausted"`: usage is at 100% and its reset window has not elapsed
 * - `"near-limit"`: usage is at or above 80%
 * - `"ok"`: healthy and ready for dispatch
 */
export function accountStatus(
  account: AgentAccount,
  now = Date.now(),
): AccountStatus {
  if (account.disabled) return "disabled";
  if (account.rateLimitedUntil !== null && account.rateLimitedUntil > now) {
    return "cooldown";
  }
  const usage = effectiveUsagePct(account, now);
  if (usage >= 100) return "exhausted";
  if (usage >= NEAR_LIMIT_PCT) return "near-limit";
  return "ok";
}

function isUsable(account: AgentAccount, now: number): boolean {
  const status = accountStatus(account, now);
  return status === "ok" || status === "near-limit";
}

function compareUsableAccounts(
  a: AgentAccount,
  b: AgentAccount,
  now: number,
): number {
  return effectiveUsagePct(a, now) - effectiveUsagePct(b, now) ||
    (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0) ||
    a.id.localeCompare(b.id);
}

/**
 * Pick the active account for `harness` in an optional `spaceId`:
 * 1. The Space-bound account, if configured and currently usable.
 * 2. The harness's `isDefault` account, if usable.
 * 3. The usable account with the lowest effective `usagePct` (tie-breaking by LRU then ID).
 *
 * Returns `null` when no usable account exists for `harness`.
 */
export function resolveAccountForSpace(
  pool: AccountPoolConfig,
  harness: AccountHarness,
  spaceId?: string,
  now = Date.now(),
): AgentAccount | null {
  const forHarness = pool.accounts.filter((a) => a.harness === harness);
  if (forHarness.length === 0) return null;

  if (spaceId) {
    const boundId = pool.spaceBindings[spaceId]?.[harness];
    if (boundId) {
      const bound = forHarness.find((a) => a.id === boundId);
      if (bound && isUsable(bound, now)) return bound;
    }
  }

  const defaultAccount = forHarness.find((a) =>
    a.isDefault === true && isUsable(a, now)
  );
  if (defaultAccount) return defaultAccount;

  const usable = forHarness.filter((a) => isUsable(a, now));
  if (usable.length === 0) return null;
  usable.sort((a, b) => compareUsableAccounts(a, b, now));
  return usable[0];
}

/**
 * Select the best alternate usable account for `harness` after `failedAccountId` hits a
 * rate limit or quota error, preferring the lowest effective `usagePct`.
 *
 * Returns `null` if `pool.autoFailover` is off or no other usable account exists.
 */
export function pickFailoverAccount(
  pool: AccountPoolConfig,
  harness: AccountHarness,
  failedAccountId: string,
  now = Date.now(),
): AgentAccount | null {
  if (!pool.autoFailover) return null;
  const candidates = pool.accounts.filter((a) =>
    a.harness === harness && a.id !== failedAccountId && isUsable(a, now)
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => compareUsableAccounts(a, b, now));
  return candidates[0];
}

/**
 * Immutably mark `accountId` as rate-limited at `now`, setting `usagePct` to `100`
 * and updating `rateLimitedUntil` and/or `resetAt`.
 */
export function markAccountRateLimited(
  pool: AccountPoolConfig,
  accountId: string,
  opts: { resetAt?: number | null; retryAfterMs?: number } = {},
  now = Date.now(),
): AccountPoolConfig {
  const idx = pool.accounts.findIndex((a) => a.id === accountId);
  if (idx === -1) return pool;

  const target = pool.accounts[idx];
  const nextResetAt = opts.resetAt !== undefined
    ? sanitizeTimestampOrNull(opts.resetAt)
    : target.resetAt;

  let nextRateLimitedUntil = target.rateLimitedUntil;
  if (
    typeof opts.retryAfterMs === "number" &&
    Number.isFinite(opts.retryAfterMs) &&
    opts.retryAfterMs > 0
  ) {
    nextRateLimitedUntil = Math.round(now + opts.retryAfterMs);
  } else if (nextResetAt !== null && nextResetAt > now) {
    nextRateLimitedUntil = nextResetAt;
  }

  const updated: AgentAccount = {
    ...target,
    usagePct: 100,
    resetAt: nextResetAt,
    rateLimitedUntil: nextRateLimitedUntil,
  };

  const accounts = pool.accounts.slice();
  accounts[idx] = updated;
  return { ...pool, accounts };
}

/** Compact countdown duration formatter (`45s`, `12m`, `2h 15m`, `1d 3h`). */
function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  if (ms < 1000) return "<1s";
  const totalSeconds = Math.ceil(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const remSeconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return remSeconds > 0 && totalMinutes < 10
      ? `${totalMinutes}m ${remSeconds}s`
      : `${totalMinutes}m`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0 ? `${totalHours}h ${remMinutes}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function earliestResumeTimestamp(
  account: AgentAccount,
  now: number,
): number | null {
  const times: number[] = [];
  if (account.rateLimitedUntil !== null && account.rateLimitedUntil > now) {
    times.push(account.rateLimitedUntil);
  }
  if (account.resetAt !== null && account.resetAt > now) {
    times.push(account.resetAt);
  }
  if (times.length === 0) return null;
  return Math.min(...times);
}

/**
 * Determine whether to wait and automatically resume when all enabled accounts for
 * `harness` are currently cooling down or exhausted. Picks the earliest future
 * `resetAt` or `rateLimitedUntil` across enabled accounts and approves waiting only
 * when `pool.autoWaitAndResume` is enabled and the delay fits within `pool.maxWaitMs`.
 */
export function computeWaitAndResume(
  pool: AccountPoolConfig,
  harness: AccountHarness,
  now = Date.now(),
): WaitAndResumePlan {
  if (!pool.autoWaitAndResume) {
    return {
      shouldWait: false,
      resumeAt: null,
      waitMs: 0,
      accountId: null,
      reason: "Auto wait-and-resume is disabled.",
    };
  }

  const enabled = pool.accounts.filter((a) =>
    a.harness === harness && !a.disabled
  );
  if (enabled.length === 0) {
    return {
      shouldWait: false,
      resumeAt: null,
      waitMs: 0,
      accountId: null,
      reason: "No enabled accounts configured for this harness.",
    };
  }

  const usable = enabled.filter((a) => isUsable(a, now));
  if (usable.length > 0) {
    usable.sort((a, b) => compareUsableAccounts(a, b, now));
    return {
      shouldWait: false,
      resumeAt: null,
      waitMs: 0,
      accountId: usable[0].id,
      reason: `Account "${usable[0].label}" is already available.`,
    };
  }

  let best: { account: AgentAccount; resumeAt: number } | null = null;
  for (const account of enabled) {
    const resumeAt = earliestResumeTimestamp(account, now);
    if (resumeAt === null) continue;
    if (
      !best ||
      resumeAt < best.resumeAt ||
      (resumeAt === best.resumeAt &&
        account.id.localeCompare(best.account.id) < 0)
    ) {
      best = { account, resumeAt };
    }
  }

  if (!best) {
    return {
      shouldWait: false,
      resumeAt: null,
      waitMs: 0,
      accountId: null,
      reason: "All accounts are exhausted with no known reset time.",
    };
  }

  const waitMs = Math.max(0, best.resumeAt - now);
  if (waitMs > pool.maxWaitMs) {
    return {
      shouldWait: false,
      resumeAt: best.resumeAt,
      waitMs,
      accountId: best.account.id,
      reason: `Earliest reset for "${best.account.label}" (${
        formatCountdown(waitMs)
      }) exceeds max wait (${formatCountdown(pool.maxWaitMs)}).`,
    };
  }

  return {
    shouldWait: true,
    resumeAt: best.resumeAt,
    waitMs,
    accountId: best.account.id,
    reason: `Waiting ${
      formatCountdown(waitMs)
    } for "${best.account.label}" to recover.`,
  };
}

/**
 * Format a concise human-readable quota and reset-countdown string for an account
 * (for account pickers, tile headers, and status tooltips).
 */
export function formatQuotaSummary(
  account: AgentAccount,
  now = Date.now(),
): string {
  const status = accountStatus(account, now);
  if (status === "disabled") return "Disabled";

  if (status === "cooldown") {
    const retryMs = (account.rateLimitedUntil ?? now) - now;
    const parts = [`Rate limited · retries in ${formatCountdown(retryMs)}`];
    if (
      account.resetAt !== null &&
      account.resetAt > now &&
      account.resetAt !== account.rateLimitedUntil
    ) {
      parts.push(`resets in ${formatCountdown(account.resetAt - now)}`);
    }
    return parts.join(" · ");
  }

  const recovered = hasRecovered(account, now);
  const pct = Math.round(effectiveUsagePct(account, now));
  const tokenPart = !recovered && account.tokensUsed !== undefined &&
      account.tokenLimit !== undefined && account.tokenLimit > 0
    ? ` (${formatCompactCount(account.tokensUsed)} / ${
      formatCompactCount(account.tokenLimit)
    })`
    : "";
  const resetPart = account.resetAt !== null && account.resetAt > now
    ? `resets in ${formatCountdown(account.resetAt - now)}`
    : "";

  if (status === "exhausted") {
    return resetPart
      ? `100% used${tokenPart} · ${resetPart}`
      : `100% used${tokenPart} · exhausted`;
  }

  if (status === "near-limit") {
    return resetPart
      ? `${pct}% used${tokenPart} · ${resetPart}`
      : `${pct}% used${tokenPart} · near limit`;
  }

  return resetPart
    ? `${pct}% used${tokenPart} · ${resetPart}`
    : `${pct}% used${tokenPart}`;
}
