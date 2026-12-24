// Headless Background Cron Scheduler & OS Background Daemon Generator.
//
// - Persists scheduled agent tasks, workflows, and run history to
//   `~/.config/qutty/schedules.json`.
// - Runs a lightweight minute-aligned background ticker inside Qutty's desktop
//   main process so schedules keep firing even when all windows are closed.
// - Executes due tasks via each harness's official non-interactive CLI mode
//   (strictly ToS-compliant, zero X/Grok support).
// - Provides 1-click macOS `launchd` LaunchAgent plist and Linux `systemd --user`
//   service+timer unit generation and installation.

import { isAbsolutePath, joinLike, parentDir } from "../lib/os-path.ts";
import { isModelName } from "../lib/agent/claude-stream.ts";
import {
  appendScheduleHistory,
  dueScheduledTasks,
  EMPTY_SCHEDULES_STATE,
  parseCronExpr,
  parseSchedulesState,
  type ScheduledAgentTask,
  type ScheduleRunRecord,
  type SchedulesState,
} from "../lib/agent/schedules.ts";
import { resolveProgram } from "./pty.ts";
import { defaultQuttyConfigDir, writeJsonAtomicSync } from "./rag.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { removeFile } from "./os/remove.ts";
import { isGuiAppBundleBinary } from "./wake-daemon.ts";
import type {
  BackgroundSchedulerStatus,
  OsDaemonStatus,
} from "../lib/agent/tools-client.ts";

export const SCHEDULER_TICK_ARG = "--qutty-scheduler-tick";
const enc = new TextEncoder();
const dec = new TextDecoder();
const MAX_TASK_OUTPUT_CHARS = 4_000;
const TASK_TIMEOUT_MS = 10 * 60_000;

export interface HeadlessTaskExecResult {
  ok: boolean;
  summary: string;
}

export type HeadlessTaskRunner = (
  task: ScheduledAgentTask,
) => Promise<HeadlessTaskExecResult>;

const ALLOWED_SCHEDULER_HARNESSES = new Set<string>([
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "opencode",
  "goose",
  "aider",
  "ollama",
]);

function isSafeScheduleCwd(cwd: string): boolean {
  const trimmed = cwd.trim();
  if (!trimmed || trimmed.includes("\0") || /[\r\n]/.test(trimmed)) {
    return false;
  }
  if (trimmed === ".") return true;
  if (/^\\\\/.test(trimmed)) return false;
  return isAbsolutePath(trimmed);
}

function sanitizeSchedulesState(state: SchedulesState): SchedulesState {
  const tasks = (Array.isArray(state.tasks) ? state.tasks : [])
    .slice(0, 50)
    .filter((t): t is ScheduledAgentTask => {
      if (!t || typeof t !== "object") return false;
      if (typeof t.id !== "string" || !t.id.trim()) return false;
      if (typeof t.name !== "string") return false;
      if (typeof t.cron !== "string" || !parseCronExpr(t.cron)) return false;
      if (
        typeof t.prompt !== "string" || !t.prompt.trim() ||
        t.prompt.includes("\0")
      ) {
        return false;
      }
      if (typeof t.cwd !== "string" || !isSafeScheduleCwd(t.cwd)) return false;
      if (
        typeof t.harness !== "string" ||
        !ALLOWED_SCHEDULER_HARNESSES.has(t.harness)
      ) {
        return false;
      }
      if (t.model !== undefined) {
        if (typeof t.model !== "string") return false;
        const m = t.model.trim();
        if (m && !isModelName(m)) return false;
      }
      return true;
    })
    .map((t) => ({
      ...t,
      name: t.name.trim().slice(0, 80) || "Scheduled Task",
      cron: t.cron.trim(),
      cwd: t.cwd.trim(),
      prompt: t.prompt.trim().slice(0, 16_000),
      ...(t.model?.trim() ? { model: t.model.trim() } : { model: undefined }),
      ...(t.autoApprove === true ? { autoApprove: true } : {}),
      enabled: Boolean(t.enabled),
    }));

  const workflows = (Array.isArray(state.workflows) ? state.workflows : [])
    .slice(0, 32)
    .filter((w) => {
      if (!w || typeof w !== "object") return false;
      if (typeof w.id !== "string" || !w.id.trim()) return false;
      if (typeof w.cwd !== "string" || !isSafeScheduleCwd(w.cwd)) return false;
      if (
        typeof w.harness !== "string" ||
        !ALLOWED_SCHEDULER_HARNESSES.has(w.harness)
      ) {
        return false;
      }
      if (w.model !== undefined) {
        if (typeof w.model !== "string") return false;
        const m = w.model.trim();
        if (m && !isModelName(m)) return false;
      }
      return Array.isArray(w.steps);
    });

  const history = (Array.isArray(state.history) ? state.history : []).slice(
    0,
    100,
  );
  return { tasks, workflows, history };
}

/**
 * Map a scheduled task's harness to its official non-interactive CLI invocation.
 * Zero X/Grok support; strictly official user-installed CLI entrypoints.
 */
export function buildHeadlessHarnessCommand(
  task: ScheduledAgentTask,
): { program: string; args: string[] } {
  if (!ALLOWED_SCHEDULER_HARNESSES.has(task.harness)) {
    throw new Error(`Unsupported scheduled harness: ${String(task.harness)}`);
  }
  const prompt = task.prompt.trim();
  if (!prompt || prompt.includes("\0")) {
    throw new Error("Scheduled task prompt is empty or contains NUL bytes.");
  }
  const model = task.model?.trim();
  if (model && !isModelName(model)) {
    throw new Error(`Invalid scheduled model name: ${model}`);
  }
  switch (task.harness) {
    case "claude":
      return {
        program: "claude",
        args: [
          "-p",
          ...(model ? ["--model", model] : []),
          "--",
          prompt,
        ],
      };
    case "codex":
      return {
        program: "codex",
        args: [
          "exec",
          ...(model ? ["-m", model] : []),
          "--",
          prompt,
        ],
      };
    case "antigravity":
      return {
        program: "agy",
        args: [
          "-p",
          ...(model ? ["--model", model] : []),
          "--",
          prompt,
        ],
      };
    case "gemini":
      return {
        program: "gemini",
        args: [
          "-p",
          prompt,
          ...(model ? ["-m", model] : []),
        ],
      };
    case "opencode":
      return {
        program: "opencode",
        args: [
          "run",
          ...(model ? ["--model", model] : []),
          "--",
          prompt,
        ],
      };
    case "goose":
      return {
        program: "goose",
        args: ["run", "-t", prompt],
      };
    case "aider":
      return {
        program: "aider",
        args: [
          "--message",
          prompt,
          ...(task.autoApprove === true ? ["--yes"] : []),
          ...(model ? ["--model", model] : []),
        ],
      };
    case "ollama":
      return {
        program: "ollama",
        args: ["run", model || "qwen2.5-coder", "--", prompt],
      };
    default:
      throw new Error(`Unsupported scheduled harness: ${String(task.harness)}`);
  }
}

async function defaultHeadlessRunner(
  task: ScheduledAgentTask,
): Promise<HeadlessTaskExecResult> {
  if (!isSafeScheduleCwd(task.cwd)) {
    return {
      ok: false,
      summary: `Invalid working directory "${task.cwd}".`,
    };
  }
  let cmd: { program: string; args: string[] };
  try {
    cmd = buildHeadlessHarnessCommand(task);
  } catch (err) {
    return {
      ok: false,
      summary: err instanceof Error ? err.message : String(err),
    };
  }
  const bin = await resolveProgram(cmd.program);
  if (!bin) {
    return {
      ok: false,
      summary: `Harness CLI "${cmd.program}" not found on PATH.`,
    };
  }
  try {
    const out = await new Deno.Command(bin, {
      args: cmd.args,
      cwd: task.cwd && task.cwd !== "." ? task.cwd : undefined,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(TASK_TIMEOUT_MS),
    }).output();
    const combined = (dec.decode(out.stdout) + "\n" + dec.decode(out.stderr))
      .trim()
      .slice(0, MAX_TASK_OUTPUT_CHARS);
    const firstLine = combined.split(/\r?\n/).find((l) => l.trim()) ?? "";
    if (!out.success) {
      return {
        ok: false,
        summary: firstLine || `Exited with code ${out.code}`,
      };
    }
    return {
      ok: true,
      summary: firstLine || `Completed (${task.harness})`,
    };
  } catch (err) {
    return {
      ok: false,
      summary: err instanceof Error ? err.message : String(err),
    };
  }
}

export class DiskScheduleStore {
  readonly filePath: string;

  constructor(filePath?: string) {
    this.filePath = filePath ??
      joinLike(defaultQuttyConfigDir(), "schedules.json");
  }

  load(): SchedulesState {
    try {
      return sanitizeSchedulesState(
        parseSchedulesState(Deno.readTextFileSync(this.filePath)),
      );
    } catch {
      return EMPTY_SCHEDULES_STATE;
    }
  }

  save(state: SchedulesState): void {
    try {
      writeJsonAtomicSync(this.filePath, state);
    } catch { /* best effort */ }
  }
}

export class QuttyBackgroundScheduler {
  readonly store: DiskScheduleStore;
  readonly #runner: HeadlessTaskRunner;
  #state: SchedulesState;
  #timer: ReturnType<typeof setInterval> | null = null;
  #ticking = false;
  #lastTickAt: number | undefined;
  #runningTasks = new Set<string>();

  constructor(opts?: {
    filePath?: string;
    runner?: HeadlessTaskRunner;
  }) {
    this.store = new DiskScheduleStore(opts?.filePath);
    this.#runner = opts?.runner ?? defaultHeadlessRunner;
    this.#state = this.store.load();
  }

  get state(): SchedulesState {
    return this.#state;
  }

  saveState(next: SchedulesState): SchedulesState {
    const validated = sanitizeSchedulesState(next);
    // Merge history by id so background runs recorded while the modal was open are never lost.
    const seen = new Set<string>();
    const mergedHistory: ScheduleRunRecord[] = [];
    for (const r of [...validated.history, ...this.#state.history]) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      mergedHistory.push(r);
    }
    mergedHistory.sort((a, b) => b.startedAt - a.startedAt);
    this.#state = {
      tasks: validated.tasks.slice(0, 50),
      workflows: validated.workflows.slice(0, 32),
      history: mergedHistory.slice(0, 100),
    };
    this.store.save(this.#state);
    if (this.#state.tasks.some((t) => t.enabled) && !this.#timer) {
      this.start();
    }
    return this.#state;
  }

  start(intervalMs = 30_000): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      void this.tick(Date.now());
    }, Math.max(5_000, intervalMs));
    try {
      Deno.unrefTimer(this.#timer as unknown as number);
    } catch { /* not supported in all contexts */ }
  }

  /** Start the in-process ticker immediately if at least one persisted schedule is enabled. */
  startIfEnabled(intervalMs = 30_000): boolean {
    if (!this.#state.tasks.some((t) => t.enabled)) return false;
    this.start(intervalMs);
    return true;
  }

  stop(): void {
    if (!this.#timer) return;
    clearInterval(this.#timer);
    this.#timer = null;
  }

  async #executeTask(
    task: ScheduledAgentTask,
    nowMs: number,
  ): Promise<ScheduleRunRecord> {
    this.#runningTasks.add(task.id);
    const startedAt = nowMs;
    try {
      const res = await this.#runner(task);
      const finishedAt = Date.now();
      const record: ScheduleRunRecord = {
        id: `run-${startedAt.toString(36)}-${crypto.randomUUID().slice(0, 6)}`,
        taskId: task.id,
        taskName: task.name,
        startedAt,
        finishedAt,
        status: res.ok ? "ok" : "failed",
        summary: res.summary.slice(0, 300),
      };
      this.#state = appendScheduleHistory(
        {
          ...this.#state,
          tasks: this.#state.tasks.map((t) =>
            t.id === task.id
              ? {
                ...t,
                lastRunAt: startedAt,
                lastStatus: res.ok ? "ok" : "failed",
              }
              : t
          ),
        },
        record,
      );
      this.store.save(this.#state);
      return record;
    } finally {
      this.#runningTasks.delete(task.id);
    }
  }

  async tick(nowMs = Date.now()): Promise<ScheduleRunRecord[]> {
    if (this.#ticking) return [];
    this.#ticking = true;
    this.#lastTickAt = nowMs;
    try {
      const due = dueScheduledTasks(this.#state.tasks, nowMs)
        .filter((t) => !this.#runningTasks.has(t.id));
      const records: ScheduleRunRecord[] = [];
      for (const task of due) {
        records.push(await this.#executeTask(task, nowMs));
      }
      return records;
    } finally {
      this.#ticking = false;
    }
  }

  async runTaskNow(taskId: string): Promise<ScheduleRunRecord | null> {
    const task = this.#state.tasks.find((t) => t.id === taskId);
    if (!task || this.#runningTasks.has(task.id)) return null;
    return await this.#executeTask(task, Date.now());
  }

  status(daemonOpts?: { homeDir?: string }): BackgroundSchedulerStatus {
    return {
      running: this.#timer !== null,
      taskCount: this.#state.tasks.length,
      enabledCount: this.#state.tasks.filter((t) => t.enabled).length,
      ...(this.#lastTickAt !== undefined
        ? { lastTickAt: this.#lastTickAt }
        : {}),
      schedulesPath: this.store.filePath,
      daemon: osSchedulerDaemonStatus(daemonOpts),
      state: this.#state,
    };
  }
}

/** Run a single headless scheduler tick (used by `--qutty-scheduler-tick` CLI invocations). */
export async function runHeadlessSchedulerTick(opts?: {
  filePath?: string;
  runner?: HeadlessTaskRunner;
  nowMs?: number;
}): Promise<ScheduleRunRecord[]> {
  const scheduler = new QuttyBackgroundScheduler({
    ...(opts?.filePath ? { filePath: opts.filePath } : {}),
    ...(opts?.runner ? { runner: opts.runner } : {}),
  });
  return await scheduler.tick(opts?.nowMs ?? Date.now());
}

function xmlEscape(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Generate a macOS `launchd` LaunchAgent plist that triggers Qutty's headless scheduler. */
export function renderMacosLaunchAgentPlist(opts: {
  label?: string;
  programPath: string;
  args: string[];
  logDir: string;
  intervalSeconds?: number;
}): string {
  const label = opts.label ?? "org.qutty.scheduler";
  const interval = Math.max(60, opts.intervalSeconds ?? 60);
  const argv = [opts.programPath, ...opts.args]
    .map((a) => `    <string>${xmlEscape(a)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
${argv}
  </array>
  <key>StartInterval</key>
  <integer>${interval}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(joinLike(opts.logDir, "scheduler.out.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(joinLike(opts.logDir, "scheduler.err.log"))}</string>
</dict>
</plist>
`;
}

/** Generate Linux `systemd --user` service + timer units for Qutty's headless scheduler. */
export function renderLinuxSystemdUnits(opts: {
  programPath: string;
  args: string[];
  logDir: string;
}): { service: string; timer: string } {
  const exec = [opts.programPath, ...opts.args]
    .map((a) => (/[\s"'\\]/.test(a) ? JSON.stringify(a) : a))
    .join(" ");
  const service = `[Unit]
Description=Qutty Headless Agent Task Scheduler
After=network-online.target

[Service]
Type=oneshot
ExecStart=${exec}
StandardOutput=append:${joinLike(opts.logDir, "scheduler.out.log")}
StandardError=append:${joinLike(opts.logDir, "scheduler.err.log")}
`;
  const timer = `[Unit]
Description=Run Qutty Scheduled Agent Tasks every minute

[Timer]
OnCalendar=*-*-* *:*:00
Persistent=true
Unit=qutty-scheduler.service

[Install]
WantedBy=timers.target
`;
  return { service, timer };
}

function daemonPlatform(): "macos" | "linux" | "windows" {
  if (Deno.build.os === "darwin") return "macos";
  if (Deno.build.os === "linux") return "linux";
  return "windows";
}

function daemonUnitPaths(
  platform: "macos" | "linux" | "windows",
  homeDir: string,
): string[] {
  if (platform === "macos") {
    return [
      joinLike(homeDir, "Library/LaunchAgents/org.qutty.scheduler.plist"),
    ];
  }
  if (platform === "linux") {
    return [
      joinLike(homeDir, ".config/systemd/user/qutty-scheduler.service"),
      joinLike(homeDir, ".config/systemd/user/qutty-scheduler.timer"),
    ];
  }
  return [];
}

function existsSync(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Auto-heal any legacy macOS scheduler LaunchAgent plist that pointed directly at a
 * `.app/Contents/MacOS/` GUI bundle binary (which caused launchd to relaunch Qutty's GUI
 * every 60 seconds). Returns true if a broken plist was found and removed.
 */
export async function cleanupBrokenSchedulerLaunchAgent(opts?: {
  homeDir?: string;
  skipOsActivation?: boolean;
}): Promise<boolean> {
  if (!opts?.homeDir && Deno.build.os !== "darwin") return false;
  const home = opts?.homeDir?.trim() || Deno.env.get("HOME") ||
    Deno.env.get("USERPROFILE") || ".";
  const plistPath = daemonUnitPaths("macos", home)[0];
  let content: string;
  try {
    content = Deno.readTextFileSync(plistPath);
  } catch {
    return false;
  }
  if (!isGuiAppBundleBinary(content)) {
    return false;
  }
  if (!opts?.skipOsActivation && !opts?.homeDir) {
    try {
      await new Deno.Command("launchctl", {
        args: ["unload", "-w", plistPath],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).output();
    } catch { /* ignore */ }
  }
  removeFile(plistPath);
  return true;
}

export function osSchedulerDaemonStatus(opts?: {
  homeDir?: string;
  platform?: "macos" | "linux" | "windows";
  programPath?: string;
}): OsDaemonStatus {
  const platform = opts?.platform ?? daemonPlatform();
  const home = opts?.homeDir?.trim() || Deno.env.get("HOME") ||
    Deno.env.get("USERPROFILE") || ".";
  const unitPaths = daemonUnitPaths(platform, home);
  if (platform === "windows") {
    return {
      platform,
      supported: false,
      installed: false,
      unitPaths: [],
      detail:
        "In-process background ticker runs while Qutty stays in the system tray.",
    };
  }
  const currentProgram = opts?.programPath ?? Deno.execPath();
  const guiBundleBlocked = platform === "macos" &&
    (opts?.programPath !== undefined || !opts?.homeDir) &&
    isGuiAppBundleBinary(currentProgram);
  const installed = unitPaths.length > 0 && unitPaths.every(existsSync);
  return {
    platform,
    supported: !guiBundleBlocked,
    installed,
    unitPaths,
    detail: installed
      ? platform === "macos"
        ? "macOS launchd LaunchAgent installed"
        : "Linux systemd --user timer installed"
      : guiBundleBlocked
      ? "In-process background ticker runs while Qutty is open (packaged macOS .app cannot run as a headless LaunchAgent)"
      : "Not installed (in-process background ticker active while Qutty runs)",
  };
}

export async function installOsSchedulerDaemon(opts?: {
  homeDir?: string;
  platform?: "macos" | "linux" | "windows";
  programPath?: string;
  skipOsActivation?: boolean;
}): Promise<OsDaemonStatus> {
  const platform = opts?.platform ?? daemonPlatform();
  const home = opts?.homeDir?.trim() || Deno.env.get("HOME") ||
    Deno.env.get("USERPROFILE") || ".";
  const logDir = joinLike(defaultQuttyConfigDir(), "logs");
  const programPath = opts?.programPath ?? Deno.execPath();
  const args = [SCHEDULER_TICK_ARG];
  const unitPaths = daemonUnitPaths(platform, home);
  if (platform === "windows") {
    return osSchedulerDaemonStatus({ homeDir: home, platform });
  }

  // Never register a macOS `.app` GUI bundle executable as a LaunchAgent — launching it every
  // 60 seconds boots the Cocoa GUI shell and relaunches Qutty in an infinite loop.
  if (platform === "macos" && isGuiAppBundleBinary(programPath)) {
    await cleanupBrokenSchedulerLaunchAgent({
      homeDir: opts?.homeDir,
      skipOsActivation: opts?.skipOsActivation,
    });
    return {
      platform,
      supported: false,
      installed: false,
      unitPaths,
      detail:
        "In-process background ticker runs while Qutty is open (packaged macOS .app cannot run as a headless LaunchAgent)",
    };
  }

  ensureDir(logDir, 0o755);
  for (const p of unitPaths) {
    const dir = parentDir(p);
    if (dir) ensureDir(dir, 0o755);
  }

  if (platform === "macos") {
    const plist = renderMacosLaunchAgentPlist({
      programPath,
      args,
      logDir,
    });
    writeFileAtomic(unitPaths[0], enc.encode(plist), 0o644);
    if (!opts?.skipOsActivation && !opts?.homeDir) {
      try {
        await new Deno.Command("launchctl", {
          args: ["load", "-w", unitPaths[0]],
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).output();
      } catch { /* best effort */ }
    }
  } else if (platform === "linux") {
    const { service, timer } = renderLinuxSystemdUnits({
      programPath,
      args,
      logDir,
    });
    writeFileAtomic(unitPaths[0], enc.encode(service), 0o644);
    writeFileAtomic(unitPaths[1], enc.encode(timer), 0o644);
    if (!opts?.skipOsActivation && !opts?.homeDir) {
      try {
        await new Deno.Command("systemctl", {
          args: ["--user", "daemon-reload"],
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).output();
        await new Deno.Command("systemctl", {
          args: ["--user", "enable", "--now", "qutty-scheduler.timer"],
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).output();
      } catch { /* best effort */ }
    }
  }
  return osSchedulerDaemonStatus({ homeDir: home, platform });
}

export async function uninstallOsSchedulerDaemon(opts?: {
  homeDir?: string;
  platform?: "macos" | "linux" | "windows";
  skipOsActivation?: boolean;
}): Promise<OsDaemonStatus> {
  const platform = opts?.platform ?? daemonPlatform();
  const home = opts?.homeDir?.trim() || Deno.env.get("HOME") ||
    Deno.env.get("USERPROFILE") || ".";
  const unitPaths = daemonUnitPaths(platform, home);
  if (platform === "macos" && !opts?.skipOsActivation && !opts?.homeDir) {
    try {
      await new Deno.Command("launchctl", {
        args: ["unload", "-w", unitPaths[0]],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).output();
    } catch { /* ignore */ }
  } else if (
    platform === "linux" && !opts?.skipOsActivation && !opts?.homeDir
  ) {
    try {
      await new Deno.Command("systemctl", {
        args: ["--user", "disable", "--now", "qutty-scheduler.timer"],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).output();
    } catch { /* ignore */ }
  }
  for (const p of unitPaths) {
    removeFile(p);
  }
  return osSchedulerDaemonStatus({ homeDir: home, platform });
}
