// Built-in Fleet CI & Runner Pool Dashboard tile rendered inside Qutty's TileCluster.

import { useCallback, useEffect, useRef, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { FleetBackend } from "../lib/fleet/demo.ts";
import {
  FLEET_PROJECT_URL,
  type FleetEmbedInfo,
  type FleetEventRow,
  type FleetMachineRow,
  type FleetSnapshotView,
  type FleetTile,
  type FleetTileTab,
} from "../lib/fleet/types.ts";

export interface FleetTileHooks {
  fleet: FleetBackend;
  onOpenWebUrl(url: string, opts?: { background?: boolean }): void;
  onInstallFleet?(): void;
  themeScheme?: "dark" | "light";
}

interface EmbeddedFleetStatus {
  running: number;
  queued: number;
  severity: "ok" | "warn" | "alert" | "unknown";
  reasons: string[];
}

const POLL_MS = 5000;
const HTTP_URL_RE = /^https?:\/\//i;

export function FleetBody(props: {
  tile: FleetTile;
  hooks: FleetTileHooks;
  zoom?: number;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const [tab, setTab] = useState<FleetTileTab>(props.tile.tab ?? "overview");
  const [embed, setEmbed] = useState<FleetEmbedInfo | null>(null);
  const [embedStatus, setEmbedStatus] = useState<EmbeddedFleetStatus | null>(
    null,
  );
  const [embedReloadKey, setEmbedReloadKey] = useState(0);
  const [startingDaemon, setStartingDaemon] = useState(false);
  const [snap, setSnap] = useState<FleetSnapshotView | null>(null);
  const [events, setEvents] = useState<FleetEventRow[]>([]);
  const [machines, setMachines] = useState<FleetMachineRow[]>([]);
  const [repoFilter, setRepoFilter] = useState(props.tile.filterRepo ?? "");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const themeScheme = props.hooks.themeScheme ?? "dark";
  const tileZoom = props.zoom ?? 1;

  const probeEmbed = useCallback(async () => {
    try {
      const info = await props.hooks.fleet.fleetEmbedInfo();
      setEmbed(info);
      return info;
    } catch {
      return null;
    }
  }, [props.hooks.fleet]);

  const refresh = useCallback(async () => {
    try {
      const info = await probeEmbed();
      if (info?.ready) return;
      const s = await props.hooks.fleet.fleetSnapshot();
      setSnap(s);
      if (s.available) {
        if (tab === "events") {
          setEvents(await props.hooks.fleet.fleetEvents(120));
        } else if (tab === "machines") {
          setMachines(await props.hooks.fleet.fleetMachines());
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [probeEmbed, props.hooks.fleet, tab]);

  useEffect(() => {
    void refresh();
    // While live Fleet app is embedded, Fleet drives its own SSE/poll loop; only poll when not connected.
    if (embed?.ready) return;
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [embed?.ready, refresh]);

  // Two-way postMessage bridge with the embedded real Fleet app (`?mode=tile`).
  useEffect(() => {
    if (!embed?.ready || !embed.origin || !embed.token) return;
    const targetOrigin = embed.origin;
    const token = embed.token;
    const sendInit = () => {
      try {
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: "fleet:embed-init",
            token,
            theme: themeScheme,
            zoom: tileZoom,
          },
          targetOrigin,
        );
      } catch { /* ignore */ }
    };
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== targetOrigin) return;
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const data = ev.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "fleet:embed-ready") {
        sendInit();
        return;
      }
      if (data.type === "fleet:open-url" && typeof data.url === "string") {
        if (!HTTP_URL_RE.test(data.url)) return;
        props.hooks.onOpenWebUrl(data.url, {
          background: data.background === true,
        });
        return;
      }
      if (data.type === "fleet:status") {
        const sevRaw = String(data.severity ?? "ok");
        const severity: EmbeddedFleetStatus["severity"] =
          sevRaw === "alert" || sevRaw === "bad"
            ? "alert"
            : sevRaw === "warn"
            ? "warn"
            : sevRaw === "ok"
            ? "ok"
            : "unknown";
        setEmbedStatus({
          running: Number(data.running ?? 0) || 0,
          queued: Number(data.queued ?? 0) || 0,
          severity,
          reasons: Array.isArray(data.reasons)
            ? data.reasons.filter((x): x is string => typeof x === "string")
              .slice(0, 6)
            : [],
        });
      }
    };
    globalThis.addEventListener("message", onMessage);
    return () => globalThis.removeEventListener("message", onMessage);
  }, [embed?.origin, embed?.ready, embed?.token, props.hooks.onOpenWebUrl]);

  // Sync Qutty theme & tile zoom live into the embedded Fleet iframe.
  useEffect(() => {
    if (!embed?.ready || !embed.origin) return;
    try {
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: "fleet:embed-config",
          theme: themeScheme,
          zoom: tileZoom,
        },
        embed.origin,
      );
    } catch { /* ignore */ }
  }, [embed?.origin, embed?.ready, themeScheme, tileZoom]);

  const startFleetBackground = async () => {
    setStartingDaemon(true);
    setError(null);
    setBusyMsg("Starting Fleet background service…");
    try {
      await props.hooks.fleet.fleetStartBackground();
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 750));
        const info = await probeEmbed();
        if (info?.ready) {
          setBusyMsg(null);
          return;
        }
      }
      await refresh();
      setBusyMsg(null);
    } catch (e) {
      setBusyMsg(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingDaemon(false);
    }
  };

  const needle = repoFilter.trim().toLowerCase();
  const matchRepo = (repo: string) =>
    !needle || repo.toLowerCase().includes(needle);

  const activeJobs = (snap?.jobs ?? []).filter((j) =>
    (j.status === "in_progress" || j.status === "queued") && matchRepo(j.repo)
  );
  const runningJobs = activeJobs.filter((j) => j.status === "in_progress");
  const queuedJobs = activeJobs.filter((j) => j.status === "queued");
  const runs = (snap?.runs ?? []).filter((r) => matchRepo(r.repo));
  const filteredEvents = events.filter((ev) =>
    (!problemsOnly || ev.severity === "warn" || ev.severity === "bad") &&
    (!needle || (ev.repo ?? "").toLowerCase().includes(needle) ||
      ev.text.toLowerCase().includes(needle))
  );

  const rerunFailed = async (repo: string, runId: number) => {
    setBusyMsg(`Re-running failed jobs for #${runId}…`);
    setError(null);
    try {
      await props.hooks.fleet.fleetRerunFailed({ repo, runId });
      setBusyMsg(`Re-run requested for #${runId}`);
      setTimeout(() => setBusyMsg(null), 2500);
    } catch (e) {
      setBusyMsg(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const cancelRun = async (repo: string, runId: number) => {
    setBusyMsg(`Cancelling run #${runId}…`);
    setError(null);
    try {
      await props.hooks.fleet.fleetCancelRun({ repo, runId });
      setBusyMsg(`Cancelled run #${runId}`);
      setTimeout(() => setBusyMsg(null), 2500);
    } catch (e) {
      setBusyMsg(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const liveSeverity = embed?.ready
    ? (embedStatus?.severity ?? "ok")
    : (snap?.summary.severity ?? "unknown");
  const liveStatusText = embed?.ready
    ? (embedStatus
      ? `Fleet${
        embed.version ? ` v${embed.version}` : ""
      }: ${embedStatus.running} running · ${embedStatus.queued} queued`
      : `Fleet${embed.version ? ` v${embed.version}` : ""} (live)`)
    : snap?.available
    ? `Fleet: ${snap.summary.running} running · ${snap.summary.queued} queued${
      snap.stale ? " (stale)" : ""
    }`
    : embed?.fleetAppInstalled
    ? "Fleet installed (background service stopped)"
    : "Fleet not detected locally";

  return (
    <div class="fleet-tile-body" data-testid="fleet-tile-body">
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="rmd-tile-toolbar">
          <span
            class={`rmd-status-dot fleet-sev-${liveSeverity}`}
          />
          <span class="rmd-status-text">{liveStatusText}</span>
          {!embed?.ready && snap?.rateRemaining !== undefined && (
            <span class="remote-pill" title="GitHub REST API budget remaining">
              API {snap.rateRemaining}/{snap.rateLimit ?? 5000}
            </span>
          )}
          <span class="rmd-toolbar-spacer" />
          {!embed?.ready && (
            <input
              type="text"
              class="fleet-filter-input"
              placeholder="Filter repo…"
              value={repoFilter}
              onInput={(e) =>
                setRepoFilter((e.currentTarget as HTMLInputElement).value)}
            />
          )}
          <button
            type="button"
            class="rmd-toolbar-btn"
            onClick={() => {
              if (embed?.ready) {
                setEmbedReloadKey((k) => k + 1);
                void probeEmbed();
              } else {
                void refresh();
              }
            }}
          >
            {embed?.ready ? "Reload" : "Refresh"}
          </button>
          {(embed?.fleetAppInstalled || snap?.fleetAppInstalled) && (
            <button
              type="button"
              class="rmd-toolbar-btn"
              onClick={() =>
                void props.hooks.fleet.fleetOpenApp().catch((e) =>
                  setError(e instanceof Error ? e.message : String(e))
                )}
            >
              Fleet App
            </button>
          )}
        </div>
      </TileToolbarPortal>

      {embed?.ready && embed.url
        ? (
          <iframe
            key={`${embed.url}-${embedReloadKey}`}
            ref={iframeRef}
            class="fleet-embed-frame"
            src={embed.url}
            title="Fleet"
            data-testid="fleet-embed-frame"
            onLoad={() => {
              if (!embed.origin || !embed.token) return;
              try {
                iframeRef.current?.contentWindow?.postMessage(
                  {
                    type: "fleet:embed-init",
                    token: embed.token,
                    theme: themeScheme,
                    zoom: tileZoom,
                  },
                  embed.origin,
                );
              } catch { /* ignore */ }
            }}
          />
        )
        : (
          <>
            <div class="fleet-subtabs" role="tablist">
              {(
                [
                  ["overview", "Pools & Live Lanes"],
                  ["runs", `Runs (${runs.length})`],
                  ["machines", "Machines"],
                  ["events", "Events"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  class={`remote-tab${tab === id ? " is-active" : ""}`}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            {error && <div class="rmd-error fleet-banner">{error}</div>}
            {busyMsg && <div class="field-hint fleet-banner">{busyMsg}</div>}

            {!snap?.available
              ? (
                <div class="fleet-empty">
                  <strong>
                    {embed?.fleetAppInstalled
                      ? "Fleet background service is not running"
                      : "Fleet is not installed on this machine"}
                  </strong>
                  <p class="field-hint">
                    {embed?.fleetAppInstalled
                      ? "Start Fleet's background service to embed the full live Fleet dashboard directly inside this Qutty tile (GitHub links open as Qutty tabs)."
                      : "Install Fleet separately and Qutty will automatically embed the live Fleet dashboard as a tile when Fleet's background service is running."}
                  </p>
                  <div
                    class="updates-actions"
                    style={{ justifyContent: "center" }}
                  >
                    {embed?.fleetAppInstalled && (
                      <button
                        type="button"
                        class="btn-primary"
                        data-testid="fleet-start-bg-btn"
                        disabled={startingDaemon}
                        onClick={() => void startFleetBackground()}
                      >
                        {startingDaemon
                          ? "Starting Fleet…"
                          : "Start Fleet Background Service"}
                      </button>
                    )}
                    {!embed?.fleetAppInstalled && props.hooks.onInstallFleet &&
                      (
                        <button
                          type="button"
                          class="btn-primary"
                          data-testid="fleet-install-btn"
                          onClick={props.hooks.onInstallFleet}
                        >
                          Install Fleet
                        </button>
                      )}
                    <button
                      type="button"
                      class="btn-quiet"
                      onClick={() =>
                        props.hooks.onOpenWebUrl(FLEET_PROJECT_URL)}
                    >
                      Open github.com/Brainwires/fleet in Qutty
                    </button>
                  </div>
                </div>
              )
              : (
                <div class="fleet-scroll">
                  {tab === "overview" && (
                    <div class="fleet-overview">
                      {snap.summary.reasons.length > 0 && (
                        <div class="fleet-reasons">
                          {snap.summary.reasons.map((r, i) => (
                            <span class="rmd-warn-pill" key={i}>{r}</span>
                          ))}
                        </div>
                      )}
                      <div class="fleet-section-title">Runner Pools</div>
                      <div class="fleet-pool-grid">
                        {snap.pools.map((p) => (
                          <div
                            class={`fleet-pool-card fleet-pool-${p.state}`}
                            key={p.id}
                          >
                            <div class="fleet-pool-head">
                              <strong>{p.id}</strong>
                              <span class="remote-pill">{p.state}</span>
                            </div>
                            <div class="fleet-pool-stats">
                              <span>
                                {p.busy}/{p.slots} busy
                              </span>
                              <span>{p.running} running</span>
                              <span>{p.queued} queued</span>
                            </div>
                            {p.reason && (
                              <div class="fleet-pool-reason">{p.reason}</div>
                            )}
                          </div>
                        ))}
                      </div>

                      <div class="fleet-lanes">
                        <div class="fleet-lane">
                          <div class="fleet-section-title">
                            Running ({runningJobs.length})
                          </div>
                          {runningJobs.length === 0 && (
                            <p class="field-hint">No jobs running.</p>
                          )}
                          {runningJobs.map((j) => (
                            <button
                              type="button"
                              class="fleet-job-row"
                              key={j.jobId}
                              onClick={() =>
                                j.htmlUrl &&
                                props.hooks.onOpenWebUrl(j.htmlUrl)}
                            >
                              <span class="fleet-job-name">{j.name}</span>
                              <span class="fleet-job-meta">
                                {j.repo} · {j.pool}
                              </span>
                            </button>
                          ))}
                        </div>
                        <div class="fleet-lane">
                          <div class="fleet-section-title">
                            Queued ({queuedJobs.length})
                          </div>
                          {queuedJobs.length === 0 && (
                            <p class="field-hint">Queue is clear.</p>
                          )}
                          {queuedJobs.map((j) => (
                            <button
                              type="button"
                              class="fleet-job-row"
                              key={j.jobId}
                              onClick={() =>
                                j.htmlUrl &&
                                props.hooks.onOpenWebUrl(j.htmlUrl)}
                            >
                              <span class="fleet-job-name">{j.name}</span>
                              <span class="fleet-job-meta">
                                {j.repo} · {j.pool}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {tab === "runs" && (
                    <div class="fleet-list">
                      {runs.map((r) => {
                        const isActive = r.status !== "completed";
                        const isFailed = r.conclusion === "failure" ||
                          r.conclusion === "timed_out";
                        const isProtected = r.branch === "main" ||
                          r.branch === "master";
                        return (
                          <div class="fleet-run-row" key={r.runId}>
                            <div class="fleet-run-info">
                              <div class="rmd-device-name">
                                <strong>{r.workflow}</strong>
                                <span
                                  class={`remote-pill fleet-status-${
                                    r.conclusion ?? r.status
                                  }`}
                                >
                                  {r.conclusion ?? r.status}
                                </span>
                                {r.untrusted && (
                                  <span class="rmd-warn-pill">fork</span>
                                )}
                              </div>
                              <div class="rmd-device-meta">
                                {r.repo} · <code>{r.branch}</code> ·{" "}
                                <code>{r.sha}</code>
                              </div>
                            </div>
                            <div class="rmd-inline-group">
                              {r.htmlUrl && (
                                <button
                                  type="button"
                                  class="btn-quiet"
                                  onClick={() =>
                                    props.hooks.onOpenWebUrl(r.htmlUrl)}
                                >
                                  Open
                                </button>
                              )}
                              {isFailed && (
                                <button
                                  type="button"
                                  class="btn-quiet"
                                  onClick={() =>
                                    void rerunFailed(r.repo, r.runId)}
                                >
                                  Re-run failed
                                </button>
                              )}
                              {isActive && !isProtected && (
                                <button
                                  type="button"
                                  class="btn-quiet"
                                  onClick={() =>
                                    void cancelRun(r.repo, r.runId)}
                                >
                                  Cancel
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {tab === "machines" && (
                    <div class="fleet-pool-grid">
                      {machines.length === 0 && (
                        <p class="field-hint">
                          No machine telemetry in Fleet&apos;s machines.json.
                        </p>
                      )}
                      {machines.map((m) => (
                        <div class="fleet-pool-card" key={m.id}>
                          <div class="fleet-pool-head">
                            <strong>{m.host}</strong>
                            <span class="remote-pill">
                              {m.online ? "online" : "offline"}
                            </span>
                          </div>
                          <div class="fleet-pool-stats">
                            {m.cpuPct !== undefined && (
                              <span>CPU {Math.round(m.cpuPct)}%</span>
                            )}
                            {m.memPct !== undefined && (
                              <span>MEM {Math.round(m.memPct)}%</span>
                            )}
                            {m.diskPct !== undefined && (
                              <span>DISK {Math.round(m.diskPct)}%</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {tab === "events" && (
                    <div class="fleet-events-wrap">
                      <label class="remote-check">
                        <input
                          type="checkbox"
                          checked={problemsOnly}
                          onChange={(e) =>
                            setProblemsOnly(
                              (e.currentTarget as HTMLInputElement).checked,
                            )}
                        />
                        Problems only (failures, stalls, health transitions)
                      </label>
                      <div class="fleet-list">
                        {filteredEvents.map((ev, i) => (
                          <div
                            class={`fleet-event-row fleet-ev-${ev.severity}`}
                            key={`${ev.seq}-${i}`}
                          >
                            <span class="fleet-ev-seq">#{ev.seq}</span>
                            <span class="fleet-ev-kind">{ev.kind}</span>
                            <span class="fleet-ev-text">{ev.text}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
          </>
        )}
    </div>
  );
}
