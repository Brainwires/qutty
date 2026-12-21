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

import { joinLike, parentDir } from "../lib/os-path.ts";
import {
  appendScheduleHistory,
  dueScheduledTasks,
  EMPTY_SCHEDULES_STATE,
  parseSchedulesState,
  type ScheduledAgentTask,
  type ScheduleRunRecord,
  type SchedulesState,
} from "../lib/agent/schedules.ts";
import { resolveProgram } from "./pty.ts";
import { defaultQuttyConfigDir, writeJsonAtomicSync } from "./rag.ts";
import type {
  BackgroundSchedulerStatus,
  OsDaemonStatus,
} from "../lib/agent/tools-client.ts";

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

/**
 * Map a scheduled task's harness to its official non-interactive CLI invocation.
 * Zero X/Grok support; strictly official user-installed CLI entrypoints.
 */
export function buildHeadlessHarnessCommand(
  task: ScheduledAgentTask,
): { program: string; args: string[] } {
  const prompt = task.prompt.trim();
  const model = task.model?.trim();
  switch (task.harness) {
    case "claude":
      return {
        program: "claude",
        args: [
          "-p",
          prompt,
          ...(model ? ["--model", model] : []),
        ],
      };
    case "codex":
      return {
        program: "codex",
        args: [
          "exec",
          ...(model ? ["-m", model] : []),
          prompt,
        ],
      };
    case "antigravity":
      return {
        program: "agy",
        args: [
          "-p",
          prompt,
          ...(model ? ["--model", model] : []),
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
          "--yes",
          ...(model ? ["--model", model] : []),
        ],
      };
    case "ollama":
      return {
        program: "ollama",
        args: ["run", model || "qwen2.5-coder", prompt],
      };
    default:
      return {
        program: "claude",
        args: ["-p", prompt],
      };
  }
}

async function defaultHeadlessRunner(
  task: ScheduledAgentTask,
): Promise<HeadlessTaskExecResult> {
  const cmd = buildHeadlessHarnessCommand(task);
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
      return parseSchedulesState(Deno.readTextFileSync(this.filePath));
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
    // Merge history by id so background runs recorded while the modal was open are never lost.
    const seen = new Set<string>();
    const mergedHistory: ScheduleRunRecord[] = [];
    for (const r of [...next.history, ...this.#state.history]) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      mergedHistory.push(r);
    }
    mergedHistory.sort((a, b) => b.startedAt - a.startedAt);
    this.#state = {
      tasks: next.tasks.slice(0, 50),
      workflows: next.workflows.slice(0, 32),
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

export function osSchedulerDaemonStatus(opts?: {
  homeDir?: string;
  platform?: "macos" | "linux" | "windows";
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
  const installed = unitPaths.length > 0 && unitPaths.every(existsSync);
  return {
    platform,
    supported: true,
    installed,
    unitPaths,
    detail: installed
      ? platform === "macos"
        ? "macOS launchd LaunchAgent installed"
        : "Linux systemd --user timer installed"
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
  const args = ["--qutty-scheduler-tick"];
  const unitPaths = daemonUnitPaths(platform, home);
  if (platform === "windows") {
    return osSchedulerDaemonStatus({ homeDir: home, platform });
  }

  Deno.mkdirSync(logDir, { recursive: true });
  for (const p of unitPaths) {
    const dir = parentDir(p);
    if (dir) Deno.mkdirSync(dir, { recursive: true });
  }

  if (platform === "macos") {
    const plist = renderMacosLaunchAgentPlist({
      programPath,
      args,
      logDir,
    });
    Deno.writeTextFileSync(unitPaths[0], plist);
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
    Deno.writeTextFileSync(unitPaths[0], service);
    Deno.writeTextFileSync(unitPaths[1], timer);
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
    try {
      Deno.removeSync(p);
    } catch { /* already gone */ }
  }
  return osSchedulerDaemonStatus({ homeDir: home, platform });
}
