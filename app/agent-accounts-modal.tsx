// Agent Accounts & Quota Manager Modal (Feature #1):
// Multi-account pool management per harness, live quota progress & countdowns,
// per-Space account binding, Auto-Failover & Wait-and-Resume toggles,
// stream privacy email redaction, and interactive rate-limit failover simulation.

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import {
  type AccountHarness,
  type AccountPoolConfig,
  type AccountStatus,
  accountStatus,
  type AgentAccount,
  computeWaitAndResume,
  DEFAULT_ACCOUNT_POOL_CONFIG,
  formatQuotaSummary,
  markAccountRateLimited,
  pickFailoverAccount,
  resolveAccountForSpace,
  sanitizeAccountPoolConfig,
} from "../lib/agent/accounts.ts";
import {
  AGENT_KINDS,
  type AgentKind,
  agentLabel,
} from "../lib/agent/adapter.ts";
import {
  redactForStream,
  type StreamPrivacyConfig,
} from "../lib/privacy/stream-privacy.ts";
import { Modal } from "./modal.tsx";

const FALLBACK_STORAGE_KEY = "qutty.agent.accountPool";

export interface AgentAccountsModalProps {
  backend?: {
    load(): Promise<AccountPoolConfig>;
    save(pool: AccountPoolConfig): Promise<AccountPoolConfig>;
  };
  activeSpaceId?: string | null;
  spaces?: readonly { id: string; name: string }[];
  privacy?: StreamPrivacyConfig;
  onClose(): void;
}

function loadLocalPool(): AccountPoolConfig {
  try {
    const raw = globalThis.localStorage?.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ACCOUNT_POOL_CONFIG };
    return sanitizeAccountPoolConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ACCOUNT_POOL_CONFIG };
  }
}

function saveLocalPool(pool: AccountPoolConfig): AccountPoolConfig {
  const clean = sanitizeAccountPoolConfig(pool);
  try {
    globalThis.localStorage?.setItem(
      FALLBACK_STORAGE_KEY,
      JSON.stringify(clean),
    );
  } catch {
    // Storage unavailable or full; keep in-memory state.
  }
  return clean;
}

function statusColors(status: AccountStatus): {
  bg: string;
  fg: string;
  border: string;
  bar: string;
} {
  switch (status) {
    case "ok":
      return {
        bg: "rgba(var(--accent-rgb, 127, 216, 194), 0.14)",
        fg: "var(--accent, #7fd8c2)",
        border: "rgba(var(--accent-rgb, 127, 216, 194), 0.45)",
        bar: "var(--accent, #7fd8c2)",
      };
    case "near-limit":
      return {
        bg: "rgba(243, 195, 122, 0.16)",
        fg: "var(--amber, #f3c37a)",
        border: "rgba(243, 195, 122, 0.5)",
        bar: "var(--amber, #f3c37a)",
      };
    case "exhausted":
    case "cooldown":
      return {
        bg: "rgba(var(--red-rgb, 224, 122, 116), 0.16)",
        fg: "var(--red, #e07a74)",
        border: "rgba(var(--red-rgb, 224, 122, 116), 0.5)",
        bar: "var(--red, #e07a74)",
      };
    case "disabled":
      return {
        bg: "rgba(var(--text-2-rgb, 156, 166, 180), 0.12)",
        fg: "var(--text-3, #7b8592)",
        border: "var(--line, #222a35)",
        bar: "var(--text-3, #7b8592)",
      };
  }
}

function harnessDisplayName(harness: AccountHarness): string {
  if ((AGENT_KINDS as readonly string[]).includes(harness)) {
    return agentLabel(harness as AgentKind);
  }
  return harness;
}

function maskField(
  value: string,
  privacy: StreamPrivacyConfig | undefined,
): string {
  if (!privacy || !privacy.enabled) return value;
  return redactForStream(value, privacy);
}

function effectiveBarPct(account: AgentAccount, now: number): number {
  const st = accountStatus(account, now);
  if (st === "cooldown" || st === "exhausted") return 100;
  if (
    account.resetAt !== null && account.resetAt <= now &&
    (account.rateLimitedUntil === null || account.rateLimitedUntil <= now)
  ) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(account.usagePct)));
}

export function AgentAccountsModal(props: AgentAccountsModalProps) {
  const { backend, activeSpaceId, privacy, onClose } = props;

  const [pool, setPool] = useState<AccountPoolConfig>(() =>
    backend ? { ...DEFAULT_ACCOUNT_POOL_CONFIG } : loadLocalPool()
  );
  const [loading, setLoading] = useState<boolean>(Boolean(backend));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const [filterHarness, setFilterHarness] = useState<"all" | AccountHarness>(
    "all",
  );
  const [showAddForm, setShowAddForm] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newHarness, setNewHarness] = useState<AgentKind>("claude");
  const [newEmail, setNewEmail] = useState("");
  const [newConfigDir, setNewConfigDir] = useState("");
  const [newUsagePct, setNewUsagePct] = useState("0");
  const [failoverNotice, setFailoverNotice] = useState<string | null>(null);

  const labelInputRef = useRef<HTMLInputElement | null>(null);

  // Build Space list for Per-Space Account Binding (includes activeSpaceId even if spaces omitted).
  const spaceOptions = useMemo(() => {
    const list: { id: string; name: string }[] = [];
    const seen = new Set<string>();
    for (const s of props.spaces ?? []) {
      if (!s.id || seen.has(s.id)) continue;
      seen.add(s.id);
      list.push({ id: s.id, name: s.name || s.id });
    }
    if (activeSpaceId && !seen.has(activeSpaceId)) {
      list.unshift({ id: activeSpaceId, name: activeSpaceId });
    }
    return list;
  }, [props.spaces, activeSpaceId]);

  const [selectedSpaceId, setSelectedSpaceId] = useState<string>(() =>
    activeSpaceId ?? props.spaces?.[0]?.id ?? ""
  );

  useEffect(() => {
    if (
      selectedSpaceId && spaceOptions.some((s) => s.id === selectedSpaceId)
    ) {
      return;
    }
    setSelectedSpaceId(activeSpaceId ?? spaceOptions[0]?.id ?? "");
  }, [activeSpaceId, selectedSpaceId, spaceOptions]);

  // Tick once per second while open so cooldown/reset countdowns stay live.
  useEffect(() => {
    const timer = globalThis.setInterval(() => setNow(Date.now()), 1000);
    return () => globalThis.clearInterval(timer);
  }, []);

  // Load initial pool from backend when supplied.
  useEffect(() => {
    if (!backend) return;
    let alive = true;
    setLoading(true);
    void backend.load().then(
      (loaded) => {
        if (!alive) return;
        setPool(sanitizeAccountPoolConfig(loaded));
        setError(null);
      },
      (err) => {
        if (!alive) return;
        setError(
          err instanceof Error ? err.message : "Failed to load account pool.",
        );
      },
    ).finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [backend]);

  useEffect(() => {
    if (showAddForm) {
      labelInputRef.current?.focus();
    }
  }, [showAddForm]);

  const persistPool = useCallback(async (nextRaw: AccountPoolConfig) => {
    const clean = sanitizeAccountPoolConfig(nextRaw);
    setPool(clean);
    setError(null);
    if (!backend) {
      saveLocalPool(clean);
      return clean;
    }
    setSaving(true);
    try {
      const saved = await backend.save(clean);
      const normalized = sanitizeAccountPoolConfig(saved);
      setPool(normalized);
      return normalized;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save account pool.",
      );
      return clean;
    } finally {
      setSaving(false);
    }
  }, [backend]);

  const harnessesPresent = useMemo(() => {
    const set = new Set<AccountHarness>();
    for (const acc of pool.accounts) set.add(acc.harness);
    return Array.from(set);
  }, [pool.accounts]);

  const groupedAccounts = useMemo(() => {
    const map = new Map<AccountHarness, AgentAccount[]>();
    for (const acc of pool.accounts) {
      if (filterHarness !== "all" && acc.harness !== filterHarness) continue;
      const list = map.get(acc.harness) ?? [];
      list.push(acc);
      map.set(acc.harness, list);
    }
    return Array.from(map.entries());
  }, [pool.accounts, filterHarness]);

  const handleAddAccount = async () => {
    const trimmedLabel = newLabel.trim();
    const trimmedEmail = newEmail.trim();
    if (!trimmedLabel && !trimmedEmail) {
      setError("Enter a label or email for the new account.");
      return;
    }
    const parsedUsage = Number.parseFloat(newUsagePct);
    const usagePct = Number.isFinite(parsedUsage)
      ? Math.max(0, Math.min(100, parsedUsage))
      : 0;
    const id = `acc-${newHarness}-${Date.now().toString(36)}-${
      Math.random().toString(36).slice(2, 6)
    }`;
    const hasHarnessDefault = pool.accounts.some(
      (a) => a.harness === newHarness && a.isDefault,
    );
    const account: AgentAccount = {
      id,
      harness: newHarness,
      label: trimmedLabel || trimmedEmail,
      ...(trimmedEmail ? { email: trimmedEmail } : {}),
      ...(newConfigDir.trim() ? { configDir: newConfigDir.trim() } : {}),
      usagePct,
      resetAt: null,
      rateLimitedUntil: null,
      ...(!hasHarnessDefault ? { isDefault: true } : {}),
    };
    await persistPool({
      ...pool,
      accounts: [...pool.accounts, account],
    });
    setNewLabel("");
    setNewEmail("");
    setNewConfigDir("");
    setNewUsagePct("0");
    setShowAddForm(false);
    setFailoverNotice(null);
  };

  const handleSetDefault = (target: AgentAccount) => {
    const accounts = pool.accounts.map((a) =>
      a.harness === target.harness ? { ...a, isDefault: a.id === target.id } : a
    );
    void persistPool({ ...pool, accounts });
  };

  const handleToggleDisabled = (target: AgentAccount) => {
    const accounts = pool.accounts.map((a) =>
      a.id === target.id ? { ...a, disabled: !a.disabled } : a
    );
    void persistPool({ ...pool, accounts });
  };

  const handleResetQuota = (target: AgentAccount) => {
    const accounts = pool.accounts.map((a) =>
      a.id === target.id
        ? { ...a, usagePct: 0, rateLimitedUntil: null, resetAt: null }
        : a
    );
    void persistPool({ ...pool, accounts });
  };

  const handleRemoveAccount = (targetId: string) => {
    const accounts = pool.accounts.filter((a) => a.id !== targetId);
    void persistPool({ ...pool, accounts });
  };

  const handleSpaceBindingChange = (
    spaceId: string,
    harness: AccountHarness,
    accountId: string,
  ) => {
    if (!spaceId) return;
    const nextBindings: Record<string, Record<string, string>> = {
      ...pool.spaceBindings,
    };
    const forSpace = { ...(nextBindings[spaceId] ?? {}) };
    if (!accountId) {
      delete forSpace[harness];
    } else {
      forSpace[harness] = accountId;
    }
    if (Object.keys(forSpace).length === 0) {
      delete nextBindings[spaceId];
    } else {
      nextBindings[spaceId] = forSpace;
    }
    void persistPool({ ...pool, spaceBindings: nextBindings });
  };

  const handleTestFailover = async () => {
    const currentNow = Date.now();
    setNow(currentNow);
    const targetHarness: AccountHarness | undefined = filterHarness !== "all"
      ? filterHarness
      : harnessesPresent[0];

    if (!targetHarness) {
      setFailoverNotice("Add at least one account to simulate failover.");
      return;
    }

    const active = resolveAccountForSpace(
      pool,
      targetHarness,
      selectedSpaceId || undefined,
      currentNow,
    ) ??
      pool.accounts.find((a) => a.harness === targetHarness && !a.disabled) ??
      null;

    if (!active) {
      setFailoverNotice(
        `No enabled ${harnessDisplayName(targetHarness)} account available.`,
      );
      return;
    }

    const nextPool = markAccountRateLimited(
      pool,
      active.id,
      { retryAfterMs: 2 * 60 * 1000, resetAt: currentNow + 15 * 60 * 1000 },
      currentNow,
    );
    await persistPool(nextPool);

    const failover = pickFailoverAccount(
      nextPool,
      targetHarness,
      active.id,
      currentNow,
    );

    if (failover) {
      setFailoverNotice(
        `Rate-limited "${active.label}" -> failed over to "${failover.label}" (${
          formatQuotaSummary(failover, currentNow)
        }).`,
      );
      return;
    }

    const waitPlan = computeWaitAndResume(nextPool, targetHarness, currentNow);
    setFailoverNotice(
      `Rate-limited "${active.label}" -> no alternate ${
        harnessDisplayName(targetHarness)
      } account. ${waitPlan.reason}`,
    );
  };

  return (
    <Modal
      label="Agent Accounts & Quota Manager"
      testid="agent-accounts-modal"
      class="agent-env-modal"
      onClose={onClose}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>Agent Accounts &amp; Quota</h3>
          <span class="agent-env-badge">
            {pool.accounts.length}{" "}
            {pool.accounts.length === 1 ? "account" : "accounts"}
          </span>
          {privacy?.enabled && (
            <span
              class="agent-env-badge"
              data-testid="accounts-privacy-badge"
              title="Stream Privacy Mode is masking account emails and paths"
            >
              Privacy Masking On
            </span>
          )}
          <button
            type="button"
            class="btn-primary agent-btn"
            data-testid="accounts-add-btn"
            onClick={() => setShowAddForm((v) => !v)}
          >
            {showAddForm ? "Cancel Add" : "+ Add Account"}
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="accounts-test-failover"
            disabled={pool.accounts.length === 0 || saving}
            title="Simulate hitting a rate limit on the active account to verify failover or wait-and-resume"
            onClick={() => void handleTestFailover()}
          >
            Simulate Rate Limit / Failover
          </button>
          <button
            type="button"
            class="btn-quiet agent-btn"
            data-testid="accounts-close-btn"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        {error && (
          <div
            role="alert"
            data-testid="accounts-error"
            style={{
              padding: "8px 10px",
              borderRadius: "6px",
              border: "1px solid rgba(var(--red-rgb, 224, 122, 116), 0.5)",
              background: "rgba(var(--red-rgb, 224, 122, 116), 0.12)",
              color: "var(--red, #e07a74)",
              fontSize: "12px",
            }}
          >
            {error}
          </div>
        )}

        {failoverNotice && (
          <div
            role="status"
            data-testid="accounts-failover-result"
            style={{
              padding: "8px 10px",
              borderRadius: "6px",
              border: "1px solid rgba(var(--accent-rgb, 127, 216, 194), 0.45)",
              background: "rgba(var(--accent-rgb, 127, 216, 194), 0.1)",
              color: "var(--text)",
              fontSize: "12px",
            }}
          >
            {failoverNotice}
          </div>
        )}

        {/* Global failover & wait-and-resume policy toggles */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: "8px",
          }}
        >
          <label class="agent-env-toggle">
            <input
              type="checkbox"
              checked={pool.autoFailover}
              data-testid="accounts-auto-failover"
              onChange={(e) =>
                void persistPool({
                  ...pool,
                  autoFailover: (e.currentTarget as HTMLInputElement).checked,
                })}
            />
            <span>
              <strong>Auto-Failover</strong>
              <div class="agent-dim" style={{ fontSize: "11.5px" }}>
                Automatically switch to the lowest-usage alternate account on
                rate limits.
              </div>
            </span>
          </label>

          <label class="agent-env-toggle">
            <input
              type="checkbox"
              checked={pool.autoWaitAndResume}
              data-testid="accounts-wait-resume"
              onChange={(e) =>
                void persistPool({
                  ...pool,
                  autoWaitAndResume: (e.currentTarget as HTMLInputElement)
                    .checked,
                })}
            />
            <span>
              <strong>Wait-and-Resume</strong>
              <div class="agent-dim" style={{ fontSize: "11.5px" }}>
                Pause and resume automatically when all accounts are cooling
                down (up to {Math.round(pool.maxWaitMs / 60000)}m).
              </div>
            </span>
          </label>
        </div>

        {/* Add Account inline form */}
        {showAddForm && (
          <div
            class="agent-env-form is-col"
            data-testid="accounts-add-form"
            style={{
              padding: "10px 12px",
              border: "1px solid var(--line)",
              borderRadius: "8px",
              background: "rgba(var(--hi-rgb, 255, 255, 255), 0.02)",
            }}
          >
            <div style={{ fontWeight: 600, fontSize: "12.5px" }}>
              Add Harness Account
            </div>
            <div class="agent-env-form">
              <input
                ref={labelInputRef}
                type="text"
                placeholder="Label (e.g. Work Pro, Personal)"
                data-testid="accounts-new-label"
                value={newLabel}
                onInput={(e) =>
                  setNewLabel((e.currentTarget as HTMLInputElement).value)}
              />
              <select
                aria-label="Harness"
                data-testid="accounts-new-harness"
                value={newHarness}
                onChange={(e) =>
                  setNewHarness(
                    (e.currentTarget as HTMLSelectElement).value as AgentKind,
                  )}
              >
                {AGENT_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {agentLabel(kind)}
                  </option>
                ))}
              </select>
              <input
                type="email"
                placeholder="Email (optional, e.g. dev@company.com)"
                data-testid="accounts-new-email"
                value={newEmail}
                onInput={(e) =>
                  setNewEmail((e.currentTarget as HTMLInputElement).value)}
              />
            </div>
            <div class="agent-env-form">
              <input
                type="text"
                placeholder="Isolated config dir (optional, e.g. ~/.claude-work)"
                data-testid="accounts-new-config-dir"
                value={newConfigDir}
                onInput={(e) =>
                  setNewConfigDir((e.currentTarget as HTMLInputElement).value)}
              />
              <input
                type="number"
                min="0"
                max="100"
                placeholder="Usage %"
                aria-label="Initial usage percentage"
                data-testid="accounts-new-usage"
                style={{ maxWidth: "110px" }}
                value={newUsagePct}
                onInput={(e) =>
                  setNewUsagePct((e.currentTarget as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn-primary agent-btn"
                data-testid="accounts-new-save"
                disabled={saving}
                onClick={() => void handleAddAccount()}
              >
                Save Account
              </button>
            </div>
          </div>
        )}

        {/* Harness filter bar */}
        {harnessesPresent.length > 0 && (
          <div class="agent-env-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                filterHarness === "all" ? " is-active" : ""
              }`}
              data-testid="accounts-filter-all"
              aria-selected={filterHarness === "all"}
              onClick={() =>
                setFilterHarness("all")}
            >
              All ({pool.accounts.length})
            </button>
            {harnessesPresent.map((h) => {
              const count = pool.accounts.filter((a) =>
                a.harness === h
              ).length;
              return (
                <button
                  key={h}
                  type="button"
                  role="tab"
                  class={`btn-quiet agent-btn${
                    filterHarness === h ? " is-active" : ""
                  }`}
                  data-testid={`accounts-filter-${h}`}
                  aria-selected={filterHarness === h}
                  onClick={() => setFilterHarness(h)}
                >
                  {harnessDisplayName(h)} ({count})
                </button>
              );
            })}
          </div>
        )}

        {/* Account list grouped by harness */}
        {loading
          ? <div class="agent-dim">Loading accounts…</div>
          : groupedAccounts.length === 0
          ? (
            <div
              class="agent-dim"
              data-testid="accounts-empty"
              style={{
                padding: "16px",
                textAlign: "center",
                border: "1px dashed var(--line)",
                borderRadius: "8px",
              }}
            >
              No accounts configured yet. Click <strong>+ Add Account</strong>
              {" "}
              to pool multiple CLI logins with automatic failover.
            </div>
          )
          : (
            <div class="agent-env-list" data-testid="accounts-list">
              {groupedAccounts.map(([harness, accounts]) => {
                const waitPlan = computeWaitAndResume(pool, harness, now);
                const resolved = resolveAccountForSpace(
                  pool,
                  harness,
                  selectedSpaceId || undefined,
                  now,
                );
                return (
                  <div
                    key={harness}
                    data-testid={`accounts-group-${harness}`}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        fontSize: "12px",
                        fontWeight: 600,
                        color: "var(--text-2)",
                      }}
                    >
                      <span>{harnessDisplayName(harness)}</span>
                      {resolved && (
                        <span
                          class="agent-env-badge"
                          data-testid={`accounts-active-${harness}`}
                        >
                          Active: {resolved.label}
                        </span>
                      )}
                      {waitPlan.shouldWait && (
                        <span
                          class="agent-env-badge"
                          data-testid={`accounts-wait-plan-${harness}`}
                          style={{ color: "var(--amber, #f3c37a)" }}
                        >
                          {waitPlan.reason}
                        </span>
                      )}
                    </div>

                    {accounts.map((acc) => {
                      const status = accountStatus(acc, now);
                      const colors = statusColors(status);
                      const pct = effectiveBarPct(acc, now);
                      const displayEmail = acc.email
                        ? maskField(acc.email, privacy)
                        : null;
                      const displayConfigDir = acc.configDir
                        ? maskField(acc.configDir, privacy)
                        : null;

                      return (
                        <div
                          key={acc.id}
                          data-testid="account-card"
                          data-account-id={acc.id}
                          data-harness={acc.harness}
                          data-status={status}
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: "6px",
                            padding: "10px 12px",
                            border: `1px solid ${colors.border}`,
                            borderRadius: "8px",
                            background:
                              "rgba(var(--hi-rgb, 255, 255, 255), 0.02)",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                              flexWrap: "wrap",
                            }}
                          >
                            <strong data-testid="account-label">
                              {acc.label}
                            </strong>
                            {acc.isDefault && (
                              <span class="agent-env-badge">Default</span>
                            )}
                            <span
                              data-testid="account-status-pill"
                              data-status={status}
                              style={{
                                padding: "2px 8px",
                                borderRadius: "999px",
                                fontSize: "11px",
                                fontWeight: 600,
                                background: colors.bg,
                                color: colors.fg,
                                border: `1px solid ${colors.border}`,
                              }}
                            >
                              {status}
                            </span>
                            {displayEmail && (
                              <span
                                class="agent-dim"
                                data-testid="account-email"
                                style={{ fontSize: "12px" }}
                              >
                                {displayEmail}
                              </span>
                            )}
                            {displayConfigDir && (
                              <code
                                style={{
                                  fontSize: "11px",
                                  color: "var(--text-3)",
                                }}
                              >
                                {displayConfigDir}
                              </code>
                            )}
                            <span style={{ marginLeft: "auto" }} />
                            {!acc.isDefault && !acc.disabled && (
                              <button
                                type="button"
                                class="btn-quiet agent-btn"
                                data-testid="account-set-default"
                                onClick={() => handleSetDefault(acc)}
                              >
                                Set Default
                              </button>
                            )}
                            {(status === "cooldown" ||
                              status === "exhausted" ||
                              acc.usagePct > 0) && (
                              <button
                                type="button"
                                class="btn-quiet agent-btn"
                                data-testid="account-reset-quota"
                                onClick={() => handleResetQuota(acc)}
                              >
                                Reset Quota
                              </button>
                            )}
                            <button
                              type="button"
                              class="btn-quiet agent-btn"
                              data-testid="account-toggle-disabled"
                              onClick={() => handleToggleDisabled(acc)}
                            >
                              {acc.disabled ? "Enable" : "Disable"}
                            </button>
                            <button
                              type="button"
                              class="btn-quiet agent-btn"
                              data-testid="account-remove"
                              onClick={() => handleRemoveAccount(acc.id)}
                            >
                              Remove
                            </button>
                          </div>

                          {/* Live quota progress bar & countdown */}
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "10px",
                            }}
                          >
                            <div
                              role="progressbar"
                              aria-valuenow={pct}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              data-testid="account-quota-bar"
                              style={{
                                flex: 1,
                                height: "6px",
                                borderRadius: "999px",
                                background: "var(--line, #222a35)",
                                overflow: "hidden",
                              }}
                            >
                              <div
                                style={{
                                  width: `${pct}%`,
                                  height: "100%",
                                  background: colors.bar,
                                  transition: "width 180ms ease",
                                }}
                              />
                            </div>
                            <span
                              data-testid="account-quota-summary"
                              style={{
                                fontSize: "11.5px",
                                color: "var(--text-2)",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {formatQuotaSummary(acc, now)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}

        {/* Per-Space Account Binding */}
        {spaceOptions.length > 0 && harnessesPresent.length > 0 && (
          <div
            data-testid="accounts-space-bindings"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              padding: "10px 12px",
              border: "1px solid var(--line)",
              borderRadius: "8px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                flexWrap: "wrap",
              }}
            >
              <strong style={{ fontSize: "12.5px" }}>
                Per-Space Account Binding
              </strong>
              <select
                aria-label="Space for account binding"
                data-testid="accounts-space-select"
                value={selectedSpaceId}
                onChange={(e) =>
                  setSelectedSpaceId(
                    (e.currentTarget as HTMLSelectElement).value,
                  )}
                style={{
                  border: "1px solid var(--line)",
                  borderRadius: "6px",
                  background: "var(--panel)",
                  color: "var(--text)",
                  padding: "4px 8px",
                  font: "inherit",
                  fontSize: "12px",
                }}
              >
                {spaceOptions.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name}
                    {sp.id === activeSpaceId ? " (active)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div class="agent-env-list">
              {harnessesPresent.map((harness) => {
                const forHarness = pool.accounts.filter((a) =>
                  a.harness === harness
                );
                const boundId =
                  pool.spaceBindings[selectedSpaceId]?.[harness] ?? "";
                return (
                  <div class="agent-env-row" key={harness}>
                    <span style={{ minWidth: "110px", fontWeight: 500 }}>
                      {harnessDisplayName(harness)}
                    </span>
                    <select
                      aria-label={`Account binding for ${
                        harnessDisplayName(harness)
                      }`}
                      data-testid={`accounts-space-binding-${harness}`}
                      value={boundId}
                      onChange={(e) =>
                        handleSpaceBindingChange(
                          selectedSpaceId,
                          harness,
                          (e.currentTarget as HTMLSelectElement).value,
                        )}
                      style={{
                        flex: 1,
                        border: "1px solid var(--line)",
                        borderRadius: "6px",
                        background: "var(--panel)",
                        color: "var(--text)",
                        padding: "4px 8px",
                        font: "inherit",
                        fontSize: "12px",
                      }}
                    >
                      <option value="">Auto (Default / Lowest Usage)</option>
                      {forHarness.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                          {a.email ? ` (${maskField(a.email, privacy)})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
