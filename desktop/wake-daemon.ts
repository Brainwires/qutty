// Always-Running Singleton OS Wake-Word Daemon & Service Installer (`--qutty-wake-daemon`).
//
// Guarantees ONE single background wake-word listener across the entire OS:
// - Exclusive PID lock (`~/.config/qutty/wake-daemon.pid`) so multiple Qutty windows never run
//   duplicate mic listeners.
// - Listens via Qutty's bundled local `rullama-audio-ffi` + offline Whisper model (100% on-device).
// - Supports ANY user-chosen activation phrase (default: `"Hey, Qutty"`, pronounced `"cuttie"`).
// - When triggered, writes an atomic trigger event (`~/.config/qutty/wake-trigger.json`) AND
//   launches/activates Qutty if no instance is running.
// - Generates & installs OS background services:
//   - macOS: `~/Library/LaunchAgents/dev.brainwires.qutty.wake.plist` (`KeepAlive`, `RunAtLoad`)
//   - Linux: `~/.config/systemd/user/qutty-wake.service` (`Restart=always`)
//   - Windows: `%APPDATA%\Qutty\qutty-wake.cmd` + Startup folder shortcut

import { bundledLibraryPath } from "denext/desktop";
import { joinLike, parentDir } from "../lib/os-path.ts";
import { defaultQuttyConfigDir, writeJsonAtomicSync } from "./rag.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { processAlive } from "./hub-socket.ts";
import { removeFile } from "./os/remove.ts";
import {
  DEFAULT_WAKE_CONFIG,
  matchSwarmWakePhrase,
  sanitizeWakeConfig,
  type WakeDaemonStatus,
  type WakeTriggerEvent,
  type WakeWordConfig,
  type WakeWordStateSnapshot,
} from "../lib/voice/wake.ts";
import {
  AUDIO_LIB_NAME,
  AUDIO_SYMBOLS,
  AudioLib,
  audioLibCandidates,
  CaptureState,
} from "../lib/voice/ffi.ts";
import { WHISPER_BASE_EN } from "../lib/voice/model.ts";

export const WAKE_DAEMON_ARG = "--qutty-wake-daemon";
const TRIGGER_MAX_AGE_MS = 20_000;
const WAKE_POLL_MS = 450;
const enc = new TextEncoder();

/**
 * True when `programPath` points inside a packaged macOS `.app` GUI bundle.
 * Denext's packaged macOS binary always boots the native Cocoa GUI shell, so pointing a
 * `launchd` LaunchAgent at it causes infinite window-relaunch loops whenever the daemon exits.
 */
export function isGuiAppBundleBinary(programPath: string): boolean {
  return /\.app\/Contents\/MacOS\//i.test(programPath.replaceAll("\\", "/"));
}

function xmlEscape(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function daemonPlatform(): "macos" | "linux" | "windows" {
  if (Deno.build.os === "darwin") return "macos";
  if (Deno.build.os === "windows") return "windows";
  return "linux";
}

function defaultHomeDir(): string {
  return Deno.env.get("HOME") || Deno.env.get("USERPROFILE") || ".";
}

export function wakeConfigPath(configDir = defaultQuttyConfigDir()): string {
  return joinLike(configDir, "wake-config.json");
}

export function wakePidPath(configDir = defaultQuttyConfigDir()): string {
  return joinLike(configDir, "wake-daemon.pid");
}

export function wakeTriggerPath(configDir = defaultQuttyConfigDir()): string {
  return joinLike(configDir, "wake-trigger.json");
}

export function readWakeConfig(
  configDir = defaultQuttyConfigDir(),
): WakeWordConfig {
  try {
    const raw = Deno.readTextFileSync(wakeConfigPath(configDir));
    return sanitizeWakeConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WAKE_CONFIG, aliases: [] };
  }
}

export function writeWakeConfig(
  config: WakeWordConfig,
  configDir = defaultQuttyConfigDir(),
): WakeWordConfig {
  const clean = sanitizeWakeConfig(config);
  writeJsonAtomicSync(wakeConfigPath(configDir), clean);
  return clean;
}

/** Check whether a numeric PID is currently alive on this OS (signal 0 on POSIX, OpenProcess on Windows). */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  if (pid === Deno.pid) return true;
  return processAlive(pid);
}

/** Read singleton PID lockfile and verify whether that wake daemon process is alive. */
export function readAliveDaemonPid(
  configDir = defaultQuttyConfigDir(),
): number | undefined {
  try {
    const text = Deno.readTextFileSync(wakePidPath(configDir)).trim();
    const pid = Number.parseInt(text, 10);
    if (Number.isInteger(pid) && pid > 1 && isPidAlive(pid)) return pid;
  } catch { /* missing */ }
  return undefined;
}

/** Acquire exclusive singleton PID lock; returns false if another live daemon already holds it. */
export function acquireWakeSingletonLock(
  configDir = defaultQuttyConfigDir(),
  selfPid = Deno.pid,
): boolean {
  const existing = readAliveDaemonPid(configDir);
  if (existing !== undefined && existing !== selfPid) {
    return false;
  }
  const path = wakePidPath(configDir);
  const dir = parentDir(path);
  if (dir) ensureDir(dir, 0o700);
  writeFileAtomic(path, enc.encode(`${selfPid}\n`), 0o600);
  return true;
}

export function releaseWakeSingletonLock(
  configDir = defaultQuttyConfigDir(),
  selfPid = Deno.pid,
): void {
  try {
    const text = Deno.readTextFileSync(wakePidPath(configDir)).trim();
    if (Number.parseInt(text, 10) === selfPid) {
      removeFile(wakePidPath(configDir));
    }
  } catch { /* already gone */ }
}

/** Render macOS `launchd` LaunchAgent plist for a headless singleton wake daemon. */
export function renderWakeMacosPlist(opts: {
  programPath: string;
  args: readonly string[];
  logDir: string;
  label?: string;
}): string {
  const label = opts.label ?? "dev.brainwires.qutty.wake";
  const allArgs = [opts.programPath, ...opts.args]
    .map((a) => `      <string>${xmlEscape(a)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${xmlEscape(label)}</string>
    <key>ProgramArguments</key>
    <array>
${allArgs}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
      <key>SuccessfulExit</key>
      <false/>
    </dict>
    <key>ThrottleInterval</key>
    <integer>15</integer>
    <key>ProcessType</key>
    <string>Background</string>
    <key>StandardOutPath</key>
    <string>${xmlEscape(joinLike(opts.logDir, "wake-daemon.out.log"))}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(joinLike(opts.logDir, "wake-daemon.err.log"))}</string>
  </dict>
</plist>
`;
}

/** Render Linux `systemd --user` unit for a headless singleton wake daemon. */
export function renderWakeLinuxSystemdUnit(opts: {
  programPath: string;
  args: readonly string[];
}): string {
  const execLine = [opts.programPath, ...opts.args]
    .map((a) => (/\s/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a))
    .join(" ");
  return `[Unit]
Description=Qutty Always-On Voice Wake-Word Listener (Singleton)
After=default.target sound.target

[Service]
Type=simple
ExecStart=${execLine}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;
}

/** Render Windows Startup launcher batch file for the singleton wake daemon. */
export function renderWakeWindowsLauncher(opts: {
  programPath: string;
  args: readonly string[];
}): string {
  const cmd = `"${opts.programPath}" ${opts.args.join(" ")}`;
  return `@echo off\r\nstart "" /B ${cmd}\r\n`;
}

function wakeUnitPaths(
  platform: "macos" | "linux" | "windows",
  homeDir: string,
): string[] {
  if (platform === "macos") {
    return [
      joinLike(
        homeDir,
        "Library/LaunchAgents/dev.brainwires.qutty.wake.plist",
      ),
    ];
  }
  if (platform === "linux") {
    return [joinLike(homeDir, ".config/systemd/user/qutty-wake.service")];
  }
  return [
    joinLike(
      homeDir,
      "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/qutty-wake.cmd",
    ),
  ];
}

function fileExists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Auto-heal any legacy macOS LaunchAgent plist that pointed directly at a `.app/Contents/MacOS/`
 * GUI bundle binary or used unconditional `<key>KeepAlive</key><true/>` (which caused Qutty to
 * relaunch in a loop on macOS). Returns true if a broken plist was found and removed.
 */
export async function cleanupBrokenWakeLaunchAgent(opts?: {
  homeDir?: string;
  skipOsActivation?: boolean;
}): Promise<boolean> {
  if (!opts?.homeDir && Deno.build.os !== "darwin") return false;
  const home = opts?.homeDir?.trim() || defaultHomeDir();
  const plistPath = wakeUnitPaths("macos", home)[0];
  let content: string;
  try {
    content = Deno.readTextFileSync(plistPath);
  } catch {
    return false;
  }
  const hasGuiBundle = isGuiAppBundleBinary(content);
  const hasUnconditionalKeepAlive = /<key>\s*KeepAlive\s*<\/key>\s*<true\s*\/>/i
    .test(content);
  if (!hasGuiBundle && !hasUnconditionalKeepAlive) {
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

export function wakeDaemonStatus(opts?: {
  homeDir?: string;
  configDir?: string;
  platform?: "macos" | "linux" | "windows";
  programPath?: string;
}): WakeDaemonStatus {
  const platform = opts?.platform ?? daemonPlatform();
  const home = opts?.homeDir?.trim() || defaultHomeDir();
  const configDir = opts?.configDir ?? defaultQuttyConfigDir();
  const unitPaths = wakeUnitPaths(platform, home);
  const installed = unitPaths.length > 0 && unitPaths.every(fileExists);
  const pid = readAliveDaemonPid(configDir);
  const running = pid !== undefined;
  const currentProgram = opts?.programPath ?? Deno.execPath();
  const guiBundleBlocked = platform === "macos" &&
    !opts?.homeDir &&
    isGuiAppBundleBinary(currentProgram);
  const detail = running
    ? guiBundleBlocked
      ? `In-app singleton wake listener active (PID ${pid})`
      : `Singleton wake listener active (PID ${pid})`
    : installed
    ? platform === "macos"
      ? "macOS LaunchAgent installed (starting on login)"
      : platform === "linux"
      ? "Linux systemd --user service installed"
      : "Windows Startup launcher installed"
    : guiBundleBlocked
    ? "In-app singleton listener manages all Qutty windows (turn Always-On Wake Word on to listen while Qutty runs)"
    : "Background listener not installed";
  return {
    platform,
    supported: !guiBundleBlocked,
    installed,
    running,
    ...(pid !== undefined ? { pid } : {}),
    unitPaths,
    detail,
  };
}

export async function installWakeDaemon(opts?: {
  homeDir?: string;
  configDir?: string;
  platform?: "macos" | "linux" | "windows";
  programPath?: string;
  skipOsActivation?: boolean;
}): Promise<WakeDaemonStatus> {
  const platform = opts?.platform ?? daemonPlatform();
  const home = opts?.homeDir?.trim() || defaultHomeDir();
  const configDir = opts?.configDir ?? defaultQuttyConfigDir();
  const logDir = joinLike(configDir, "logs");
  const programPath = opts?.programPath ?? Deno.execPath();
  const args = [WAKE_DAEMON_ARG];
  const unitPaths = wakeUnitPaths(platform, home);

  // Never register a macOS `.app` GUI bundle executable as a LaunchAgent — launching it boots
  // the Cocoa GUI shell and relaunches Qutty in a loop.
  if (platform === "macos" && isGuiAppBundleBinary(programPath)) {
    await cleanupBrokenWakeLaunchAgent({
      homeDir: opts?.homeDir,
      skipOsActivation: opts?.skipOsActivation,
    });
    const pid = readAliveDaemonPid(configDir);
    return {
      platform,
      supported: false,
      installed: false,
      running: pid !== undefined,
      ...(pid !== undefined ? { pid } : {}),
      unitPaths,
      detail: pid !== undefined
        ? `In-app singleton wake listener active (PID ${pid})`
        : "In-app singleton listener manages all Qutty windows while Qutty runs (packaged macOS .app cannot run as a headless LaunchAgent)",
    };
  }

  ensureDir(logDir, 0o755);
  for (const p of unitPaths) {
    const dir = parentDir(p);
    if (dir) ensureDir(dir, 0o755);
  }

  if (platform === "macos") {
    writeFileAtomic(
      unitPaths[0],
      enc.encode(renderWakeMacosPlist({ programPath, args, logDir })),
      0o644,
    );
    if (!opts?.skipOsActivation && !opts?.homeDir) {
      try {
        await new Deno.Command("launchctl", {
          args: ["unload", "-w", unitPaths[0]],
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).output();
      } catch { /* ignore */ }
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
    writeFileAtomic(
      unitPaths[0],
      enc.encode(renderWakeLinuxSystemdUnit({ programPath, args })),
      0o644,
    );
    if (!opts?.skipOsActivation && !opts?.homeDir) {
      try {
        await new Deno.Command("systemctl", {
          args: ["--user", "daemon-reload"],
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).output();
        await new Deno.Command("systemctl", {
          args: ["--user", "enable", "--now", "qutty-wake.service"],
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).output();
      } catch { /* best effort */ }
    }
  } else {
    writeFileAtomic(
      unitPaths[0],
      enc.encode(renderWakeWindowsLauncher({ programPath, args })),
      0o644,
    );
    if (
      !opts?.skipOsActivation && !opts?.homeDir &&
      readAliveDaemonPid(configDir) === undefined
    ) {
      try {
        new Deno.Command(programPath, {
          args,
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).spawn();
      } catch { /* best effort */ }
    }
  }
  return wakeDaemonStatus({ homeDir: home, configDir, platform });
}

export async function uninstallWakeDaemon(opts?: {
  homeDir?: string;
  configDir?: string;
  platform?: "macos" | "linux" | "windows";
  skipOsActivation?: boolean;
}): Promise<WakeDaemonStatus> {
  const platform = opts?.platform ?? daemonPlatform();
  const home = opts?.homeDir?.trim() || defaultHomeDir();
  const configDir = opts?.configDir ?? defaultQuttyConfigDir();
  const unitPaths = wakeUnitPaths(platform, home);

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
        args: ["--user", "disable", "--now", "qutty-wake.service"],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).output();
    } catch { /* ignore */ }
  }

  const runningPid = readAliveDaemonPid(configDir);
  if (
    runningPid !== undefined && runningPid !== Deno.pid &&
    !opts?.skipOsActivation && !opts?.homeDir
  ) {
    try {
      Deno.kill(runningPid, "SIGTERM");
    } catch { /* ignore */ }
  }

  for (const p of unitPaths) {
    removeFile(p);
  }
  return wakeDaemonStatus({ homeDir: home, configDir, platform });
}

export function getWakeStateSnapshot(opts?: {
  homeDir?: string;
  configDir?: string;
}): WakeWordStateSnapshot {
  const configDir = opts?.configDir ?? defaultQuttyConfigDir();
  return {
    config: readWakeConfig(configDir),
    daemon: wakeDaemonStatus(opts),
  };
}

/** Write an atomic wake trigger event for Qutty's desktop main process to pick up. */
export function writeWakeTrigger(
  event: WakeTriggerEvent,
  configDir = defaultQuttyConfigDir(),
): void {
  writeJsonAtomicSync(wakeTriggerPath(configDir), event);
}

/** Read a fresh wake trigger event (returns null if missing, invalid, or expired). */
export function readFreshWakeTrigger(
  configDir = defaultQuttyConfigDir(),
  now = Date.now(),
): WakeTriggerEvent | null {
  try {
    const raw = JSON.parse(
      Deno.readTextFileSync(wakeTriggerPath(configDir)),
    ) as Partial<WakeTriggerEvent>;
    if (
      typeof raw.id !== "string" || typeof raw.triggeredAt !== "number" ||
      now - raw.triggeredAt > TRIGGER_MAX_AGE_MS
    ) {
      return null;
    }
    return {
      id: raw.id,
      triggeredAt: raw.triggeredAt,
      phrase: typeof raw.phrase === "string" ? raw.phrase : "",
      matchedVariant: typeof raw.matchedVariant === "string"
        ? raw.matchedVariant
        : "",
      transcript: typeof raw.transcript === "string" ? raw.transcript : "",
      remainder: typeof raw.remainder === "string" ? raw.remainder : "",
      ...(typeof raw.targetId === "string" && raw.targetId.trim()
        ? { targetId: raw.targetId.trim() }
        : {}),
      ...(typeof raw.targetName === "string" && raw.targetName.trim()
        ? { targetName: raw.targetName.trim() }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Launch or activate Qutty on the host OS when a wake phrase is detected. */
async function launchOrActivateQutty(): Promise<void> {
  try {
    if (Deno.build.os === "darwin") {
      await new Deno.Command("open", {
        args: ["-a", "Qutty"],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).output();
      return;
    }
    if (Deno.build.os === "windows") {
      new Deno.Command(Deno.execPath(), {
        args: [],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).spawn();
      return;
    }
    new Deno.Command(Deno.execPath(), {
      args: [],
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn();
  } catch (err) {
    console.warn("wake-daemon: could not launch Qutty", err);
  }
}

/**
 * Watch `~/.config/qutty/wake-trigger.json` inside Qutty's desktop main process (singleton,
 * deduplicated by event ID so multiple windows never double-fire).
 */
export function startWakeTriggerWatcher(
  onTrigger: (event: WakeTriggerEvent) => void,
  configDir = defaultQuttyConfigDir(),
): () => void {
  let lastSeenId: string | null = null;
  const check = () => {
    const ev = readFreshWakeTrigger(configDir);
    if (!ev || ev.id === lastSeenId) return;
    lastSeenId = ev.id;
    onTrigger(ev);
  };
  check();
  const timer = setInterval(check, WAKE_POLL_MS);
  return () => clearInterval(timer);
}

/**
 * Candidate Qutty app-support directories in priority order, starting with `org.qutty.Qutty`
 * (matching `desktop.app.identifier` in `denext.config.ts`, where `desktop/voice.ts` stores
 * downloaded Whisper models and optional native audio libraries).
 */
export function wakeAppSupportDirs(opts?: {
  os?: string;
  homeDir?: string;
  xdgDataHome?: string;
  appData?: string;
}): string[] {
  const os = opts?.os ?? Deno.build.os;
  const home = opts?.homeDir?.trim() || defaultHomeDir();
  if (os === "darwin") {
    return [
      joinLike(home, "Library/Application Support/org.qutty.Qutty"),
      joinLike(home, "Library/Application Support/Qutty"),
      joinLike(home, "Library/Application Support/dev.brainwires.qutty"),
    ];
  }
  if (os === "windows") {
    const appData = opts?.appData?.trim() || Deno.env.get("APPDATA")?.trim() ||
      joinLike(home, "AppData/Roaming");
    return [
      joinLike(appData, "org.qutty.Qutty"),
      joinLike(appData, "Qutty"),
    ];
  }
  const xdgData = opts?.xdgDataHome?.trim() ||
    Deno.env.get("XDG_DATA_HOME")?.trim() ||
    joinLike(home, ".local/share");
  return [
    joinLike(xdgData, "org.qutty.Qutty"),
    joinLike(xdgData, "qutty"),
  ];
}

/** Locate Qutty's local Whisper model path (`<app support>/models/ggml-base.en-q5_1.bin`). */
export function findWhisperModelPath(opts?: {
  os?: string;
  homeDir?: string;
  xdgDataHome?: string;
  appData?: string;
}): string | null {
  const file = WHISPER_BASE_EN.file;
  for (const dir of wakeAppSupportDirs(opts)) {
    const candidate = joinLike(dir, `models/${file}`);
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

/** Open the bundled native `rullama-audio-ffi` library if present. */
function openAudioLib(): AudioLib | null {
  let bundled: string | null = null;
  try {
    bundled = bundledLibraryPath(AUDIO_LIB_NAME);
  } catch { /* standalone without runtime bundle metadata */ }
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const supportDir of wakeAppSupportDirs()) {
    for (
      const path of audioLibCandidates({
        os: Deno.build.os,
        env: Deno.env.get("QUTTY_AUDIO_LIB") || undefined,
        bundled,
        appSupportDir: supportDir,
      })
    ) {
      if (!seen.has(path)) {
        seen.add(path);
        candidates.push(path);
      }
    }
  }
  for (const path of candidates) {
    if (!fileExists(path)) continue;
    try {
      const dl = Deno.dlopen(path, AUDIO_SYMBOLS);
      return new AudioLib(dl.symbols);
    } catch { /* try next */ }
  }
  return null;
}

let wakeConfigNudge: (() => void) | null = null;

/** Nudge any active in-process wake listener when wake config changes. */
export function notifyWakeConfigChanged(): void {
  wakeConfigNudge?.();
}

/**
 * In-process singleton wake listener for Qutty's desktop main process.
 * Guarantees at most ONE mic listener across all Qutty windows and never spawns a separate
 * GUI process or relaunches Qutty after quit.
 */
export function startInProcessWakeListener(
  onTrigger: (event: WakeTriggerEvent) => void,
  configDir = defaultQuttyConfigDir(),
): () => void {
  let stopping = false;
  let holdsLock = false;
  let wakeResolve: (() => void) | null = null;
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        if (wakeResolve === done) wakeResolve = null;
        resolve();
      }, ms);
      const done = () => {
        clearTimeout(t);
        if (wakeResolve === done) wakeResolve = null;
        resolve();
      };
      wakeResolve = done;
    });
  wakeConfigNudge = () => wakeResolve?.();

  let lib: AudioLib | null = null;
  let lastTriggerAt = 0;

  void (async () => {
    try {
      while (!stopping) {
        const cfg = readWakeConfig(configDir);
        if (!cfg.enabled) {
          if (holdsLock) {
            releaseWakeSingletonLock(configDir);
            holdsLock = false;
          }
          await wait(2_000);
          continue;
        }
        if (!holdsLock) {
          if (!acquireWakeSingletonLock(configDir)) {
            await wait(3_000);
            continue;
          }
          holdsLock = true;
        }
        if (!lib) lib = openAudioLib();
        const modelPath = findWhisperModelPath();
        if (!lib || !modelPath) {
          await wait(5_000);
          continue;
        }
        try {
          if (!lib.modelLoaded()) lib.loadModel(modelPath);
          if (lib.state() !== CaptureState.idle) lib.cancel();
          lib.startCapture();
          let sawSpeech = false;
          const startAt = Date.now();
          while (!stopping && Date.now() - startAt < 2_800) {
            if (lib.level() > 0.08) sawSpeech = true;
            if (lib.state() === CaptureState.error) break;
            await wait(60);
          }
          if (!sawSpeech || stopping) {
            lib.cancel();
            await wait(250);
            continue;
          }
          lib.stopCapture();
          const deadline = Date.now() + 30_000;
          while (!stopping && lib.state() === CaptureState.transcribing) {
            if (Date.now() > deadline) {
              lib.cancel();
              break;
            }
            await wait(50);
          }
          if (
            stopping || lib.state() === CaptureState.idle ||
            lib.state() === CaptureState.error
          ) {
            continue;
          }
          const transcript = lib.take();
          const match = matchSwarmWakePhrase(transcript, cfg);
          if (match.matched && Date.now() - lastTriggerAt > 2_500) {
            lastTriggerAt = Date.now();
            onTrigger({
              id: `wake-${Date.now()}-${
                Math.random().toString(36).slice(2, 7)
              }`,
              triggeredAt: Date.now(),
              phrase: cfg.phrase,
              matchedVariant: match.matchedVariant,
              transcript: transcript.trim(),
              remainder: cfg.autoSubmitCommand ? match.remainder : "",
              ...(match.targetId !== undefined
                ? { targetId: match.targetId }
                : {}),
              ...(match.targetName !== undefined
                ? { targetName: match.targetName }
                : {}),
            });
          }
        } catch {
          await wait(1_500);
        }
      }
    } finally {
      if (holdsLock) {
        releaseWakeSingletonLock(configDir);
        holdsLock = false;
      }
      wakeConfigNudge = null;
    }
  })();

  return () => {
    stopping = true;
    wakeResolve?.();
    if (holdsLock) {
      releaseWakeSingletonLock(configDir);
      holdsLock = false;
    }
  };
}

/**
 * Standalone singleton wake-word daemon loop (`qutty --qutty-wake-daemon`).
 * Captures short local speech bursts gated by WebRTC VAD, transcribes offline via Whisper,
 * matches against the user's custom phrase, writes the trigger event, and launches/focuses Qutty.
 */
export async function runStandaloneWakeDaemon(
  configDir = defaultQuttyConfigDir(),
): Promise<void> {
  if (!acquireWakeSingletonLock(configDir)) {
    // Another singleton wake listener is already active — exit cleanly.
    return;
  }
  let stopping = false;
  const cleanup = () => {
    stopping = true;
    releaseWakeSingletonLock(configDir);
  };
  try {
    Deno.addSignalListener("SIGTERM", cleanup);
    Deno.addSignalListener("SIGINT", cleanup);
  } catch { /* Windows signal subset */ }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let lib: AudioLib | null = null;
  let lastTriggerAt = 0;

  try {
    while (!stopping) {
      const cfg = readWakeConfig(configDir);
      if (!cfg.enabled) {
        await sleep(2_000);
        continue;
      }
      if (!lib) lib = openAudioLib();
      const modelPath = findWhisperModelPath();
      if (!lib || !modelPath) {
        await sleep(5_000);
        continue;
      }
      try {
        // Short VAD-gated listen window (2.8s); if speech detected, transcribe locally & check wake phrase.
        if (!lib.modelLoaded()) lib.loadModel(modelPath);
        if (lib.state() !== CaptureState.idle) lib.cancel();
        lib.startCapture();
        let sawSpeech = false;
        const startAt = Date.now();
        while (!stopping && Date.now() - startAt < 2_800) {
          if (lib.level() > 0.08) sawSpeech = true;
          if (lib.state() === CaptureState.error) break;
          await sleep(60);
        }
        if (!sawSpeech || stopping) {
          lib.cancel();
          await sleep(250);
          continue;
        }
        lib.stopCapture();
        const deadline = Date.now() + 30_000;
        while (!stopping && lib.state() === CaptureState.transcribing) {
          if (Date.now() > deadline) {
            lib.cancel();
            break;
          }
          await sleep(50);
        }
        if (
          stopping || lib.state() === CaptureState.idle ||
          lib.state() === CaptureState.error
        ) {
          continue;
        }
        const transcript = lib.take();
        const match = matchSwarmWakePhrase(transcript, cfg);
        if (match.matched && Date.now() - lastTriggerAt > 2_500) {
          lastTriggerAt = Date.now();
          writeWakeTrigger({
            id: `wake-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            triggeredAt: Date.now(),
            phrase: cfg.phrase,
            matchedVariant: match.matchedVariant,
            transcript: transcript.trim(),
            remainder: cfg.autoSubmitCommand ? match.remainder : "",
            ...(match.targetId !== undefined
              ? { targetId: match.targetId }
              : {}),
            ...(match.targetName !== undefined
              ? { targetName: match.targetName }
              : {}),
          }, configDir);
          if (cfg.launchAppOnWake) {
            await launchOrActivateQutty();
          }
        }
      } catch {
        await sleep(1_500);
      }
    }
  } finally {
    releaseWakeSingletonLock(configDir);
  }
}
