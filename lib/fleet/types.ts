// Fleet awareness & built-in Fleet tile data types, path discovery, and safe snapshot parsers.
// Reads Fleet's local cache (`snapshot.json`, `fleet-events.jsonl`, `machines.json`) strictly
// read-only so Qutty stays Fleet-aware without spending extra GitHub API budget.

export interface FleetPool {
  id: string;
  label: string;
  state: string;
  reason: string;
  slots: number;
  busy: number;
  running: number;
  queued: number;
  oldestQueuedSince?: string;
}

export interface FleetRun {
  repo: string;
  runId: number;
  workflow: string;
  branch: string;
  sha: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  untrusted: boolean;
}

export interface FleetJob {
  repo: string;
  runId: number;
  jobId: number;
  name: string;
  status: string;
  conclusion: string | null;
  pool: string;
  runnerName: string;
  failedStep?: string;
  htmlUrl: string;
}

export interface FleetEventRow {
  seq: number;
  at: string;
  kind: string;
  severity: "ok" | "warn" | "bad" | "info";
  repo?: string;
  branch?: string;
  text: string;
  untrusted: boolean;
}

export interface FleetMachineRow {
  id: string;
  host: string;
  os?: string;
  online: boolean;
  cpuPct?: number;
  memPct?: number;
  diskPct?: number;
}

export interface FleetSnapshotView {
  available: boolean;
  stale: boolean;
  dataDir?: string;
  updatedAt?: string;
  writtenAt?: string;
  summary: {
    running: number;
    queued: number;
    severity: "ok" | "warn" | "alert" | "unknown";
    reasons: string[];
  };
  pools: FleetPool[];
  runs: FleetRun[];
  jobs: FleetJob[];
  rateRemaining?: number;
  rateLimit?: number;
  hooksState?: string;
  fleetAppInstalled: boolean;
}

export interface FleetEmbedInfo {
  /** Whether a live local Fleet daemon serving the embedded tile UI (`/ui/health`) is reachable. */
  ready: boolean;
  /** Loopback origin (e.g. `http://127.0.0.1:8790`) for strict `postMessage` origin checks. */
  origin?: string;
  /** Embedded Fleet tile URL (`http://127.0.0.1:8790/?mode=tile`). */
  url?: string;
  /** Per-install 0600 stream token (sent only over `postMessage`, never in URLs). */
  token?: string;
  /** Fleet version reported by `/ui/health`. */
  version?: string;
  /** Whether Fleet is installed locally (can be started in background). */
  fleetAppInstalled: boolean;
  /** Whether Fleet's loopback daemon responded on `fleet-stream.json` (even if older without `/ui/`). */
  daemonRunning: boolean;
}

export interface FleetStreamState {
  port: number;
  pid?: number;
}

/** Parse Fleet's `fleet-stream.json` into a validated loopback port (1..65535). */
export function parseFleetStreamState(raw: unknown): FleetStreamState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const port = Number(r.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const pid = typeof r.pid === "number" && Number.isInteger(r.pid) && r.pid > 0
    ? r.pid
    : undefined;
  return { port, ...(pid !== undefined ? { pid } : {}) };
}

export type FleetTileTab = "overview" | "runs" | "machines" | "events";

export interface FleetTile {
  filterRepo?: string;
  tab?: FleetTileTab;
}

export const FLEET_PROJECT_URL = "https://github.com/Brainwires/fleet";

const SAFE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isSafeGitHubRepo(repo: string): boolean {
  return SAFE_REPO_RE.test(repo.trim());
}

/** Candidate Fleet data directories by OS (matching `fleet/docs/data-files.md`). */
export function fleetDataDirCandidates(
  os: "darwin" | "linux" | "windows",
  env: { home?: string; xdgData?: string; appData?: string },
): string[] {
  const out: string[] = [];
  if (os === "darwin" && env.home) {
    out.push(
      `${
        env.home.replace(/\/+$/, "")
      }/Library/Application Support/dev.brainwires.fleet`,
    );
  } else if (os === "windows" && env.appData) {
    out.push(`${env.appData.replace(/[\\/]+$/, "")}\\dev.brainwires.fleet`);
  } else {
    if (env.xdgData) {
      out.push(`${env.xdgData.replace(/\/+$/, "")}/dev.brainwires.fleet`);
    }
    if (env.home) {
      const h = env.home.replace(/\/+$/, "");
      out.push(`${h}/.local/share/dev.brainwires.fleet`);
      out.push(`${h}/.config/dev.brainwires.fleet`);
    }
  }
  return out;
}

function unwrapUntrustedStr(v: unknown): { value: string; untrusted: boolean } {
  if (typeof v === "string") return { value: v, untrusted: false };
  if (
    v && typeof v === "object" &&
    typeof (v as Record<string, unknown>).untrusted === "string"
  ) {
    return {
      value: String((v as Record<string, unknown>).untrusted),
      untrusted: true,
    };
  }
  return { value: "", untrusted: false };
}

function safeHttpUrl(v: unknown): string {
  if (typeof v !== "string") return "";
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

/** Parse Fleet's `snapshot.json` into a clean, bounded UI model. */
export function parseFleetSnapshot(
  raw: unknown,
  opts: { dataDir?: string; fleetAppInstalled?: boolean; nowMs?: number } = {},
): FleetSnapshotView {
  const empty: FleetSnapshotView = {
    available: false,
    stale: true,
    dataDir: opts.dataDir,
    summary: { running: 0, queued: 0, severity: "unknown", reasons: [] },
    pools: [],
    runs: [],
    jobs: [],
    fleetAppInstalled: opts.fleetAppInstalled === true,
  };
  if (!raw || typeof raw !== "object") return empty;
  const r = raw as Record<string, unknown>;
  const writtenAt = typeof r.written_at === "string" ? r.written_at : undefined;
  const updatedAt = typeof r.updated_at === "string" ? r.updated_at : writtenAt;
  const now = opts.nowMs ?? Date.now();
  const ageMs = writtenAt ? now - Date.parse(writtenAt) : Infinity;
  const stale = !Number.isFinite(ageMs) || ageMs > 5 * 60_000;

  const rawSum = (r.summary && typeof r.summary === "object")
    ? r.summary as Record<string, unknown>
    : {};
  const sevRaw = String(rawSum.severity ?? "ok");
  const severity = sevRaw === "alert" || sevRaw === "bad"
    ? "alert"
    : sevRaw === "warn"
    ? "warn"
    : sevRaw === "ok"
    ? "ok"
    : "unknown";
  const reasons = Array.isArray(rawSum.reasons)
    ? rawSum.reasons.filter((x): x is string => typeof x === "string").slice(
      0,
      8,
    )
    : [];

  const pools: FleetPool[] = Array.isArray(r.pools)
    ? r.pools.slice(0, 40).map((p) => {
      const o = (p && typeof p === "object" ? p : {}) as Record<
        string,
        unknown
      >;
      return {
        id: String(o.id ?? o.pool ?? "unknown"),
        label: String(o.label ?? o.id ?? ""),
        state: String(o.state ?? "unknown"),
        reason: String(o.reason ?? ""),
        slots: Number(o.slots ?? 0) || 0,
        busy: Number(o.busy ?? 0) || 0,
        running: Number(o.running ?? 0) || 0,
        queued: Number(o.queued ?? 0) || 0,
        ...(typeof o.oldest_queued_since === "string"
          ? { oldestQueuedSince: o.oldest_queued_since }
          : {}),
      };
    })
    : [];

  const runs: FleetRun[] = Array.isArray(r.runs)
    ? r.runs.slice(0, 100).map((x) => {
      const o = (x && typeof x === "object" ? x : {}) as Record<
        string,
        unknown
      >;
      const wf = unwrapUntrustedStr(o.workflow);
      const br = unwrapUntrustedStr(o.branch);
      return {
        repo: String(o.repo ?? ""),
        runId: Number(o.run_id ?? 0) || 0,
        workflow: wf.value || "Workflow",
        branch: br.value || "",
        sha: String(o.sha ?? "").slice(0, 12),
        status: String(o.status ?? "unknown"),
        conclusion: typeof o.conclusion === "string" ? o.conclusion : null,
        htmlUrl: safeHttpUrl(o.html_url),
        untrusted: o.untrusted === true || wf.untrusted || br.untrusted,
      };
    })
    : [];

  const jobs: FleetJob[] = Array.isArray(r.jobs)
    ? r.jobs.slice(0, 200).map((x) => {
      const o = (x && typeof x === "object" ? x : {}) as Record<
        string,
        unknown
      >;
      const name = unwrapUntrustedStr(o.name).value || "Job";
      const failedStep = unwrapUntrustedStr(o.failed_step).value || undefined;
      return {
        repo: String(o.repo ?? ""),
        runId: Number(o.run_id ?? 0) || 0,
        jobId: Number(o.job_id ?? 0) || 0,
        name,
        status: String(o.status ?? "unknown"),
        conclusion: typeof o.conclusion === "string" ? o.conclusion : null,
        pool: String(o.pool ?? "github"),
        runnerName: String(o.runner_name ?? ""),
        ...(failedStep ? { failedStep } : {}),
        htmlUrl: safeHttpUrl(o.html_url),
      };
    })
    : [];

  const rate = (r.rate && typeof r.rate === "object")
    ? r.rate as Record<string, unknown>
    : undefined;
  const hooks = (r.hooks && typeof r.hooks === "object")
    ? r.hooks as Record<string, unknown>
    : undefined;

  return {
    available: true,
    stale,
    dataDir: opts.dataDir,
    updatedAt,
    writtenAt,
    summary: {
      running: Number(rawSum.running ?? 0) || 0,
      queued: Number(rawSum.queued ?? 0) || 0,
      severity,
      reasons,
    },
    pools,
    runs,
    jobs,
    ...(typeof rate?.remaining === "number"
      ? { rateRemaining: rate.remaining }
      : {}),
    ...(typeof rate?.limit === "number" ? { rateLimit: rate.limit } : {}),
    ...(typeof hooks?.state === "string" ? { hooksState: hooks.state } : {}),
    fleetAppInstalled: opts.fleetAppInstalled === true,
  };
}

/** Parse trailing JSONL lines from `fleet-events.jsonl`. */
export function parseFleetEvents(jsonl: string, limit = 100): FleetEventRow[] {
  const lines = jsonl.trim().split(/\r?\n/).filter(Boolean).slice(-limit);
  const out: FleetEventRow[] = [];
  for (const line of lines) {
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      const txt = unwrapUntrustedStr(o.text ?? o.message ?? "");
      const sevRaw = String(o.severity ?? o.level ?? "info").toLowerCase();
      const severity: FleetEventRow["severity"] =
        sevRaw === "bad" || sevRaw === "error" || sevRaw === "alert"
          ? "bad"
          : sevRaw === "warn" || sevRaw === "warning"
          ? "warn"
          : sevRaw === "ok" || sevRaw === "good"
          ? "ok"
          : "info";
      out.push({
        seq: Number(o.seq ?? 0) || 0,
        at: String(o.at ?? o.ts ?? ""),
        kind: String(o.kind ?? "event"),
        severity,
        ...(typeof o.repo === "string" ? { repo: o.repo } : {}),
        ...(typeof o.branch === "string" ? { branch: o.branch } : {}),
        text: txt.value.slice(0, 400),
        untrusted: o.untrusted === true || txt.untrusted,
      });
    } catch { /* skip partial line */ }
  }
  return out.reverse();
}

/** Parse `machines.json` telemetry into clean rows. */
export function parseFleetMachines(raw: unknown): FleetMachineRow[] {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.machines)
    ? obj.machines
    : Array.isArray(raw)
    ? raw
    : Object.entries(obj).map(([k, v]) =>
      v && typeof v === "object"
        ? { id: k, ...(v as Record<string, unknown>) }
        : null
    ).filter(Boolean);

  return (list as Record<string, unknown>[]).slice(0, 64).map((m, idx) => ({
    id: String(m.id ?? m.host ?? m.name ?? `m-${idx}`),
    host: String(m.host ?? m.hostname ?? m.name ?? m.id ?? `machine-${idx}`),
    ...(typeof m.os === "string" ? { os: m.os } : {}),
    online: m.online !== false && m.status !== "offline",
    ...(typeof m.cpu_pct === "number"
      ? { cpuPct: m.cpu_pct }
      : typeof m.cpu === "number"
      ? { cpuPct: m.cpu }
      : {}),
    ...(typeof m.mem_pct === "number"
      ? { memPct: m.mem_pct }
      : typeof m.memory_pct === "number"
      ? { memPct: m.memory_pct }
      : {}),
    ...(typeof m.disk_pct === "number" ? { diskPct: m.disk_pct } : {}),
  }));
}

export function sanitizeFleetTile(raw: unknown): FleetTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const filterRepo = typeof r.filterRepo === "string"
    ? r.filterRepo.trim().slice(0, 128)
    : undefined;
  const tab = r.tab === "overview" || r.tab === "runs" ||
      r.tab === "machines" || r.tab === "events"
    ? r.tab
    : "overview";
  return {
    ...(filterRepo ? { filterRepo } : {}),
    tab,
  };
}

export function fleetTitle(tile: FleetTile): string {
  return tile.filterRepo ? `Fleet — ${tile.filterRepo}` : "Fleet CI";
}
