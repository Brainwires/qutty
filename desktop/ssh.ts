// The SSH backend: a second desktop extension (`ssh`), next to `pty`. It owns what is not a
// terminal: the host list (OpenSSH config + ~/.ssh/qutty.conf), the recents, the ssh argv a tile
// is spawned with, and the scp/sftp transfers that ride the shared connection. The page reaches
// it through `lib/pty-client.ts` (`desktopExtension("ssh")` + `onDesktopEvent("ssh", "transfer")`).
// Port forwards are added to and removed from a tile's live connection with `ssh -O forward` /
// `-O cancel` on its control socket, in a hidden PTY like the transfers (lib/ssh-forward.ts).
//
// Nothing here speaks SSH: the system `ssh`, `scp` and `sftp` do, and every prompt (password,
// 2FA, host key) appears in the tile, where the user answers it.
//
// How scp/sftp run, and why not `Deno.Command`
// --------------------------------------------
// Every program the app starts goes through the PTY path (desktop/pty.ts, the runtime's
// `Deno.openPty`). Transfers take the same path: scp/sftp run in a hidden PTY of
// their own (a `PtyHost` this module owns, never shown in a tile) and their output is parsed here.
// That costs nothing we would not want anyway: scp draws its progress meter only when stdout is a
// tty, so the hidden PTY is what makes progress reporting possible, and the exit code arrives
// through the same exit callback a shell's does. The transfers pass `BatchMode=yes`, so a lost
// master connection makes them fail at once instead of prompting into a PTY nobody sees.
//
// Files are written through the libc helpers pty.ts exports (no `--allow-write` either): only
// ~/.ssh/qutty.conf, the recents file in the app-support folder, and the single `Include` line
// (plus a backup) in the user's ~/.ssh/config. See lib/ssh-config.ts for the rules.
//
// Windows
// -------
// The programs are Windows' own OpenSSH (`%SystemRoot%\System32\OpenSSH\ssh.exe`, `scp.exe`,
// `sftp.exe`; `PATH` only when that is missing). Win32-OpenSSH has no ControlMaster, so nothing is
// multiplexed: a tile connects on its own, and transfers and listings run as plain processes
// (desktop/run-command.ts, no PTY: no progress meter, just done or failed) that sign in by
// themselves with `BatchMode=yes`, so they need a key without a passphrase or the ssh-agent
// service. When one fails to authenticate while that service is off, the error says how to turn
// it on. Port forwards on a live connection (`ssh -O`) need the control socket: not on Windows.
// (Git for Windows' ssh could multiplex, but its MSYS sockets are unreliable; Qutty uses the
// system one.)

import { defineDesktopExtension, DesktopCapError } from "denext/desktop";
import { expandGlob } from "@std/fs";
import { join, resolve } from "@std/path";
import {
  emptyInput,
  type Issue,
  objectSchema,
  optBool,
  optInt,
  optStr,
  optStrList,
  str,
  strList,
} from "./schema.ts";
import { type PtyDataEvent, type PtyExitEvent, PtyHost } from "./pty.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import {
  deleteHost,
  ensureInclude,
  isSafeAlias,
  isSafeConfigValue,
  isSafeHost,
  isSafeProxyJump,
  isSafeUser,
  loadSshHosts,
  quttyConfPath,
  setHostForwards,
  type SshHost,
  type SshHostInput,
  type SshTarget,
  targetLabel,
  targetProblem,
  upsertHost,
  userConfigPath,
} from "../lib/ssh-config.ts";
import {
  addForward,
  favoriteText,
  forwardProblem,
  removeForward,
  type SshForward,
} from "../lib/ssh-forward.ts";
import {
  controlArgv,
  type ControlOp,
  controlPathFor,
  lastErrorLine,
  masterRunning,
  parseScpProgress,
  parseSftpListing,
  pushRecent,
  remoteBaseName,
  remoteProbeArgv,
  scpArgv,
  sftpArgv,
  type SftpFileOp,
  sftpFileOpBatch,
  sftpListBatch,
  sshArgv,
  type SshConnectionOptions,
  type SshListing,
  type SshRecent,
  terminfoInstallArgv,
  uniqueName,
} from "../lib/ssh-command.ts";
import {
  parsePublicKeyLine,
  parseSshAddList,
  type SshKeyEntry,
  type SshKeyType,
  validateKeyGenName,
} from "../lib/ssh/keys.ts";
import {
  type DiscoveredHost,
  type HostProtocol,
  isSafeSerialDevice,
  type KnownHostEntry,
  moshArgv,
  normalizeFolderPath,
  parseAwsEc2Json,
  parseAzureVmsJson,
  parseDoctlDropletsJson,
  parseGcloudInstancesJson,
  parseKnownHosts,
  parseMultipassJson,
  parseTailscaleStatusJson,
  removeKnownHostLine,
  serialCommand,
  telnetArgv,
} from "../lib/ssh/termius.ts";
import { homeDir, type HostOs, hostOs } from "./os/env.ts";
import {
  findProgram,
  type ProcessHandle,
  startProcess,
} from "./run-command.ts";
import { isAbsolutePath } from "../lib/os-path.ts";
import {
  parseRemoteProbeOutput,
  type RemoteMachineProbe,
} from "../lib/remote-machines.ts";
import {
  defaultHostTransports,
  type HostTransportRegistry,
} from "./host-transport.ts";
import {
  isValidRemoteHostAlias,
  type RemoteHostCapabilities,
  type RemoteHostPhase,
} from "../lib/ssh/workspace-host.ts";

// ---------------------------------------------------------------------------------------------
// Windows: the system's OpenSSH, and the ssh-agent hint
// ---------------------------------------------------------------------------------------------

/** `Deno.env.get`, undefined without permission. */
function readEnv(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

/** Windows' own OpenSSH program (an optional feature, on by default since Windows 10 1809). */
export function windowsOpenSshPath(
  name: "ssh" | "scp" | "sftp",
  systemRoot: string = readEnv("SystemRoot") || "C:\\Windows",
): string {
  return `${systemRoot.replace(/[\\/]+$/, "")}\\System32\\OpenSSH\\${name}.exe`;
}

/** Whether `sc.exe query ssh-agent` says the service runs (`STATE : 4 RUNNING`). */
export function agentServiceRunning(scOutput: string): boolean {
  return /STATE\s*:\s*4\s+RUNNING/i.test(scOutput);
}

/** Whether an ssh error is about signing in (the agent would have helped). */
function authError(message: string): boolean {
  return /permission denied|publickey|authenticat|passphrase|password|too many/i
    .test(message);
}

/** What a failed sign-in adds on Windows while the ssh-agent service is off. */
export const AGENT_HINT =
  "Windows' ssh cannot reuse the tile's connection, so transfers and the remote browser sign in on their own, without a prompt. The OpenSSH Authentication Agent service is off: start it (in an administrator PowerShell: Get-Service ssh-agent | Set-Service -StartupType Automatic; Start-Service ssh-agent) and add your key with ssh-add.";

/** Ask the service manager about `ssh-agent` (true when that cannot be asked: no hint then). */
async function windowsAgentRunning(): Promise<boolean> {
  try {
    const sc = `${readEnv("SystemRoot") || "C:\\Windows"}\\System32\\sc.exe`;
    const r = await startProcess(sc, ["query", "ssh-agent"], {
      timeoutMs: 5_000,
    }).done;
    return agentServiceRunning(new TextDecoder().decode(r.stdout));
  } catch {
    return true;
  }
}

/** Port forwards ride the master's control socket, which Windows' ssh does not have. */
const NO_MUX =
  "Port forwards on a live connection need ssh's ControlMaster, which Windows' OpenSSH does not have. Add the forward to the host (LocalForward in its ssh config) and reconnect.";

// ---------------------------------------------------------------------------------------------
// Public shapes (the page sees these through the typed client)
// ---------------------------------------------------------------------------------------------

/** `sshHosts` result. */
export interface SshHostsResult {
  hosts: SshHost[];
  recents: SshRecent[];
}

/** `sshCommand` result: what to pass to `pty.spawn` as `program` + `args`. */
export interface SshCommand {
  program: string;
  args: string[];
  /** The alias, or `user@host:port`: the tile's label. */
  label: string;
  /** The saved host, when the target is an alias Qutty knows. */
  host?: SshHost;
}

/** `sshUpload` arguments. */
export interface SshUploadArgs {
  target: SshTarget;
  /** Absolute local paths (files or folders). */
  localPaths: string[];
  /** The remote folder (`~` is the home). */
  remoteDir: string;
}

/** `sshDownload` arguments. */
export interface SshDownloadArgs {
  target: SshTarget;
  /** The remote file or folder. */
  remotePath: string;
  /** Where to save it (default `~/Downloads`). Never overwrites: `name (1)` and so on. */
  localDir?: string;
}

/** `sshList` arguments. */
export interface SshListArgs {
  target: SshTarget;
  /** The remote folder (default `~`). */
  path?: string;
}

/** `sshFileOp` arguments: SFTP file manager mutation (`mkdir`, `rename`, `remove`, `chmod`). */
export interface SshFileOpArgs {
  target: SshTarget;
  op: "mkdir" | "rename" | "remove" | "chmod";
  path: string;
  to?: string;
  isDir?: boolean;
  mode?: string;
}

/** `sshForwardAdd` / `sshForwardCancel` arguments. */
export interface SshForwardArgs {
  target: SshTarget;
  forward: SshForward;
}

/** `sshSaveForwards` arguments: a Qutty host's favourite forwards (replacing the old ones). */
export interface SshSaveForwardsArgs {
  alias: string;
  forwards: SshForward[];
}

/**
 * A connection's forwards: whether its master is up (`ssh -O check`), and the forwards added on
 * it from the panel. ssh cannot list forwards, so those are what Qutty added and ssh accepted.
 */
export interface SshForwardStatus {
  master: boolean;
  active: SshForward[];
}

/** A started transfer. */
export interface SshTransferStarted {
  transferId: string;
  /** Downloads: where the file will land. */
  localPath?: string;
}

/**
 * The `transfer` event: progress, then completion. `seq` increases by 1 per event per transfer
 * (the desktop event stream is at-least-once; the client drops repeats).
 */
export interface SshTransferEvent {
  transferId: string;
  seq: number;
  kind: "upload" | "download";
  /** The file in flight (as scp's meter shows it, truncated when long). */
  file?: string;
  /** Percent of the current file. */
  percent: number;
  /** Files finished so far. */
  filesDone: number;
  /** How many files there are (uploads only: counted locally). */
  fileCount?: number;
  done: boolean;
  /** Set with `done` when the transfer failed; `"cancelled"` after `sshCancel`. */
  error?: string;
}

// ---------------------------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------------------------

const MAX_PATH = 4096;
const MAX_UPLOAD_PATHS = 256;
const TINT = /^[a-z][a-z0-9-]{0,31}$/;
const TAG = /^[A-Za-z0-9._-]{1,32}$/;

/** A string that may go into qutty.conf (or an scp operand): no newline, NUL or `"`. */
function configValue(
  v: Record<string, unknown>,
  key: string,
  issues: Issue[],
): string | undefined {
  const s = optStr(v, key, issues, MAX_PATH);
  if (s !== undefined && !isSafeConfigValue(s)) {
    issues.push({
      message: `${key} holds a character ssh config cannot`,
      path: [key],
    });
    return undefined;
  }
  return s;
}

function checked(
  v: Record<string, unknown>,
  key: string,
  issues: Issue[],
  ok: (s: string) => boolean,
  what: string,
): string | undefined {
  const s = optStr(v, key, issues, MAX_PATH);
  if (s !== undefined && !ok(s)) {
    issues.push({ message: `${key} must be ${what}`, path: [key] });
    return undefined;
  }
  return s;
}

const SAFE_ALIAS_WHAT =
  "letters, digits, `.`, `_` or `-`, not starting with `-`";

function alias(
  v: Record<string, unknown>,
  key: string,
  issues: Issue[],
): string {
  const s = str(v, key, issues, 255);
  if (s && !isSafeAlias(s)) {
    issues.push({ message: `${key} must be ${SAFE_ALIAS_WHAT}`, path: [key] });
  }
  return s;
}

/** `v.target`: `{ alias }` or `{ host, user?, port? }`. */
function target(v: Record<string, unknown>, issues: Issue[]): SshTarget {
  const t = v.target;
  if (typeof t !== "object" || t === null || Array.isArray(t)) {
    issues.push({ message: "target must be an object", path: ["target"] });
    return { alias: "" };
  }
  const o = t as Record<string, unknown>;
  if (typeof o.alias === "string") return { alias: alias(o, "alias", issues) };
  if (o.host === undefined) {
    issues.push({
      message: "target needs an alias or a host",
      path: ["target"],
    });
  }
  return {
    host: checked(o, "host", issues, isSafeHost, "a host name or address") ??
      "",
    user: checked(o, "user", issues, isSafeUser, "a user name"),
    port: optInt(o, "port", issues, 1, 65535),
  };
}

/** An absolute local path. */
function absolutePath(
  s: string,
  key: string,
  i: number | undefined,
  issues: Issue[],
) {
  if (s && !isAbsolutePath(s)) {
    issues.push({
      message: `${key} must be absolute`,
      path: i === undefined ? [key] : [key, i],
    });
  }
}

const hostInput = objectSchema<SshHostInput>((v, issues) => {
  const tags = optStrList(v, "tags", issues, 16, 32);
  if (tags?.some((t) => !TAG.test(t))) {
    issues.push({ message: "tags must be short words", path: ["tags"] });
  }
  const previousAlias = v.previousAlias === undefined
    ? undefined
    : alias(v, "previousAlias", issues);
  const protocol = (v.protocol === "ssh" || v.protocol === "mosh" ||
      v.protocol === "telnet" || v.protocol === "serial")
    ? (v.protocol as HostProtocol)
    : undefined;
  const folder = typeof v.folder === "string" && v.folder.trim()
    ? normalizeFolderPath(v.folder)
    : undefined;
  const identityId = optStr(v, "identityId", issues, 64);
  const serialDevice = checked(
    v,
    "serialDevice",
    issues,
    isSafeSerialDevice,
    "a serial device path",
  );
  const serialBaud = optInt(v, "serialBaud", issues, 300, 4_000_000);
  const logSession = optBool(v, "logSession", issues);
  return {
    alias: alias(v, "alias", issues),
    previousAlias,
    hostName: checked(
      v,
      "hostName",
      issues,
      (s) => isSafeConfigValue(s) && !/\s/.test(s) && !s.startsWith("-"),
      "a host name",
    ),
    user: checked(v, "user", issues, isSafeUser, "a user name"),
    port: optInt(v, "port", issues, 1, 65535),
    identityFile: configValue(v, "identityFile", issues),
    proxyJump: checked(v, "proxyJump", issues, isSafeProxyJump, "a jump host"),
    tint: checked(v, "tint", issues, (s) => TINT.test(s), "a color id"),
    tags,
    favorite: optBool(v, "favorite", issues),
    tmux: optBool(v, "tmux", issues),
    remoteCommand: optStr(v, "remoteCommand", issues, MAX_PATH),
    ...(protocol ? { protocol } : {}),
    ...(folder ? { folder } : {}),
    ...(identityId ? { identityId } : {}),
    ...(serialDevice ? { serialDevice } : {}),
    ...(serialBaud !== undefined ? { serialBaud } : {}),
    ...(logSession !== undefined ? { logSession } : {}),
  };
});

const aliasInput = objectSchema<{ alias: string }>((v, issues) => ({
  alias: alias(v, "alias", issues),
}));

const targetInput = objectSchema<{ target: SshTarget }>((v, issues) => ({
  target: target(v, issues),
}));

const uploadInput = objectSchema<SshUploadArgs>((v, issues) => {
  const localPaths = strList(
    v,
    "localPaths",
    issues,
    MAX_UPLOAD_PATHS,
    MAX_PATH,
  );
  localPaths.forEach((p, i) => absolutePath(p, "localPaths", i, issues));
  if (
    localPaths.length === 0 && !issues.some((i) => i.path?.[0] === "localPaths")
  ) {
    issues.push({
      message: "localPaths must not be empty",
      path: ["localPaths"],
    });
  }
  return {
    target: target(v, issues),
    localPaths,
    remoteDir: configValue(v, "remoteDir", issues) ?? "~",
  };
});

const downloadInput = objectSchema<SshDownloadArgs>((v, issues) => {
  const localDir = configValue(v, "localDir", issues);
  if (localDir !== undefined) {
    absolutePath(localDir, "localDir", undefined, issues);
  }
  const remotePath = str(v, "remotePath", issues, MAX_PATH);
  if (remotePath && /[\r\n\0]/.test(remotePath)) {
    issues.push({
      message: "remotePath must not contain newlines or NUL bytes",
      path: ["remotePath"],
    });
  }
  return {
    target: target(v, issues),
    remotePath,
    localDir,
  };
});

const listInput = objectSchema<SshListArgs>((v, issues) => ({
  target: target(v, issues),
  path: configValue(v, "path", issues),
}));

const fileOpInput = objectSchema<SshFileOpArgs>((v, issues) => {
  const op = (["mkdir", "rename", "remove", "chmod"] as const).find(
    (k) => k === v.op,
  );
  if (!op) {
    issues.push({
      message: "op must be mkdir, rename, remove or chmod",
      path: ["op"],
    });
  }
  const to = configValue(v, "to", issues);
  const mode = configValue(v, "mode", issues);
  const path = str(v, "path", issues, MAX_PATH);
  if (path && /[\r\n\0]/.test(path)) {
    issues.push({
      message: "path must not contain newlines or NUL bytes",
      path: ["path"],
    });
  }
  return {
    target: target(v, issues),
    op: op ?? "mkdir",
    path,
    ...(to ? { to } : {}),
    ...(v.isDir === true ? { isDir: true } : {}),
    ...(mode ? { mode } : {}),
  };
});

const MAX_FAVORITE_FORWARDS = 32;

/** `v[key]`: a forward, every field checked (lib/ssh-forward.ts `forwardProblem`). */
function forwardAt(
  value: unknown,
  path: (string | number)[],
  issues: Issue[],
): SshForward {
  const problem = forwardProblem(value);
  if (problem) {
    issues.push({ message: `forward: ${problem}`, path });
    return { kind: "dynamic", port: 1 };
  }
  const f = value as SshForward;
  return f.kind === "dynamic"
    ? { kind: f.kind, ...(f.bind ? { bind: f.bind } : {}), port: f.port }
    : {
      kind: f.kind,
      ...(f.bind ? { bind: f.bind } : {}),
      port: f.port,
      host: f.host,
      hostPort: f.hostPort,
    };
}

const forwardInput = objectSchema<SshForwardArgs>((v, issues) => ({
  target: target(v, issues),
  forward: forwardAt(v.forward, ["forward"], issues),
}));

const saveForwardsInput = objectSchema<SshSaveForwardsArgs>((v, issues) => {
  const list = Array.isArray(v.forwards) ? v.forwards : undefined;
  if (!list || list.length > MAX_FAVORITE_FORWARDS) {
    issues.push({
      message: `forwards must be a list of at most ${MAX_FAVORITE_FORWARDS}`,
      path: ["forwards"],
    });
  }
  return {
    alias: alias(v, "alias", issues),
    forwards: (list ?? []).slice(0, MAX_FAVORITE_FORWARDS).map((f, i) =>
      forwardAt(f, ["forwards", i], issues)
    ),
  };
});

const transferIdInput = objectSchema<{ transferId: string }>((v, issues) => ({
  transferId: str(v, "transferId", issues, 64),
}));

// ---------------------------------------------------------------------------------------------
// The service (exported for tests; the extension below wraps one)
// ---------------------------------------------------------------------------------------------

/** How the service reports events (the extension passes `ctx.emit`). */
export type SshEmit = (event: "transfer", data: SshTransferEvent) => void;

/** Options for {@linkcode SshService}. */
export interface SshServiceOptions {
  /** The home whose `~/.ssh` is read and written (tests use a temporary one). */
  home: string;
  /** Where the recents live and where pty.ts may copy spawn-helper. */
  appSupportDir?: string;
  /** An ssh config to use instead of `~/.ssh/config` (`-F`; ssh never reads `$HOME`'s). */
  configFile?: string;
  /** Overrides the ControlPath (tests keep it short). */
  controlPath?: string;
  emit: SshEmit;
  /**
   * The OS (default: this one). Windows: Win32-OpenSSH, no ControlPath, transfers and listings as
   * plain processes.
   */
  os?: HostOs;
  /** Windows: where ssh, scp and sftp are (default: the system's OpenSSH, else `PATH`). */
  program?: (name: "ssh" | "scp" | "sftp") => Promise<string>;
  /** Windows: whether the ssh-agent service runs (default: `sc.exe query ssh-agent`). */
  agentRunning?: () => Promise<boolean>;
  /** Optional PTY host factory (tests inject a deterministic fake PTY). */
  ptyFactory?: (
    onEvent: (
      event: "data" | "exit",
      data: PtyDataEvent | PtyExitEvent,
    ) => void,
  ) => Pick<
    PtyHost,
    "spawn" | "write" | "kill" | "killOwnedBy" | "killAllNow" | "dispose"
  >;
  /** Optional host transport registry for Remote SSH Workspace RPCs (#267). */
  transports?: HostTransportRegistry;
}

/** The system OpenSSH program, else the one on `PATH`, else the bare name. */
async function defaultWindowsProgram(
  name: "ssh" | "scp" | "sftp",
): Promise<string> {
  const system = windowsOpenSshPath(name);
  try {
    if (Deno.statSync(system).isFile) return system;
  } catch { /* not installed: look on PATH */ }
  return (await findProgram(name)) ?? name;
}

interface Transfer {
  id: string;
  ptyId: string;
  /** A plain process's transfer (Windows): ends it. */
  kill?: () => void;
  kind: "upload" | "download";
  owner: string;
  seq: number;
  /** Output since the last line break (a meter update can straddle two chunks). */
  tail: string;
  /** All output (bounded), for the error message. */
  text: string;
  file?: string;
  percent: number;
  filesDone: number;
  fileCount?: number;
  cancelled: boolean;
}

/** A hidden-PTY run whose whole output is wanted at its exit (an sftp listing, an `ssh -O`). */
interface Capture {
  ptyId: string;
  text: string;
  max: number;
  resolve: (result: { exitCode: number | null; text: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Output kept per transfer for the error message (the meter repeats a lot). */
const MAX_TRANSFER_TEXT = 32 * 1024;
/** Output kept for a listing (a big folder). */
const MAX_LISTING_TEXT = 8 * 1024 * 1024;
const LIST_TIMEOUT_MS = 45_000;
/** An `ssh -O` answers at once from the local socket (a forward is set up by the master). */
const CONTROL_TIMEOUT_MS = 20_000;
const MAX_CONTROL_TEXT = 16 * 1024;
/** How many files an upload's folder walk counts before giving up on a total. */
const MAX_COUNTED_FILES = 5000;
const RECENTS_FILE = "ssh-recents.json";

const notFound = (what: string) =>
  new DesktopCapError("not_found", `no such ${what}`, { status: 404 });

/** Host list, config edits, recents, argv and transfers for one home. */
export class SshService {
  readonly #home: string;
  readonly #appSupportDir?: string;
  readonly #conn: SshConnectionOptions;
  #emit: SshEmit;
  readonly #pty: Pick<
    PtyHost,
    "spawn" | "write" | "kill" | "killOwnedBy" | "killAllNow" | "dispose"
  >;
  readonly #transfers = new Map<string, Transfer>();
  readonly #byPty = new Map<string, Transfer | Capture>();
  /** The forwards added through the panel, per connection (`targetLabel`), while its master lives. */
  readonly #forwards = new Map<string, SshForward[]>();
  readonly #terminfoDone = new Set<string>();
  /** Plain processes (Windows) and the window that owns each. */
  readonly #piped = new Map<ProcessHandle, string>();
  readonly #windows: boolean;
  readonly #program: (name: "ssh" | "scp" | "sftp") => Promise<string>;
  readonly #agentRunning: () => Promise<boolean>;
  readonly #transports: HostTransportRegistry;
  #nextId = 0;

  constructor(opts: SshServiceOptions) {
    this.#home = opts.home;
    this.#appSupportDir = opts.appSupportDir;
    this.#windows = (opts.os ?? hostOs) === "windows";
    this.#conn = {
      controlPath: opts.controlPath ??
        controlPathFor(opts.home, this.#windows ? "windows" : "posix"),
      configFile: opts.configFile,
    };
    this.#emit = opts.emit;
    this.#program = opts.program ??
      (this.#windows ? defaultWindowsProgram : (name) => Promise.resolve(name));
    this.#agentRunning = opts.agentRunning ?? windowsAgentRunning;
    this.#transports = opts.transports ?? defaultHostTransports;
    this.#pty = opts.ptyFactory
      ? opts.ptyFactory((event, data) => this.#onPty(event, data))
      : new PtyHost((event, data) => this.#onPty(event, data));
  }

  /** Replace the event sink (the extension re-binds to the latest handler's `ctx.emit`). */
  setEmit(emit: SshEmit): void {
    this.#emit = emit;
  }

  /** How many transfers and listings are running. */
  get size(): number {
    return this.#byPty.size + this.#piped.size;
  }

  /** `message`, with how to turn ssh-agent on when it is a Windows sign-in failure and it is off. */
  async #withAgentHint(message: string): Promise<string> {
    if (!this.#windows || !authError(message)) return message;
    return (await this.#agentRunning()) ? message : `${message}\n${AGENT_HINT}`;
  }

  // --- hosts ---------------------------------------------------------------------------------

  async hosts(): Promise<SshHostsResult> {
    const hosts = await loadSshHosts(this.#home, {
      readText: readTextOrUndefined,
      glob: async (pattern) => {
        const files: string[] = [];
        try {
          for await (const e of expandGlob(pattern, { includeDirs: false })) {
            files.push(e.path);
          }
        } catch { /* an unreadable folder: nothing matched */ }
        return files.sort();
      },
    });
    return { hosts, recents: await this.#recents() };
  }

  async saveHost(input: SshHostInput): Promise<SshHost> {
    this.#ensureSshDir();
    const path = quttyConfPath(this.#home);
    const text = await readTextOrUndefined(path) ?? "";
    write(path, encode(upsertHost(text, input)), 0o600);
    await this.#ensureInclude();
    const saved = await this.#findHost(input.alias, true);
    if (!saved) throw new DesktopCapError("internal", "the host was not saved");
    return saved;
  }

  async deleteHost(alias: string): Promise<void> {
    const path = quttyConfPath(this.#home);
    const text = await readTextOrUndefined(path);
    if (text === undefined) throw notFound("host");
    const next = deleteHost(text, alias);
    if (next === text) throw notFound("host");
    write(path, encode(next), 0o600);
  }

  /**
   * The one edit ever made to the user's own config: `Include ~/.ssh/qutty.conf` at the top,
   * once, after copying the original to `config.qutty-backup` (an existing backup is kept).
   * Mode is preserved; a symlinked config is rewritten through its target, so the link stays.
   */
  async #ensureInclude(): Promise<void> {
    const path = userConfigPath(this.#home);
    const original = await readTextOrUndefined(path);
    const { text, changed } = ensureInclude(original ?? "", this.#home);
    if (!changed) return;
    let mode = 0o600;
    let writeTo = path;
    if (original !== undefined) {
      const st = await Deno.stat(path);
      mode = (st.mode ?? 0o600) & 0o777;
      writeTo = await Deno.realPath(path);
      const backup = `${path}.qutty-backup`;
      if (await readTextOrUndefined(backup) === undefined) {
        write(backup, encode(original), mode);
      }
    }
    write(writeTo, encode(text), mode);
  }

  #ensureSshDir(): void {
    ensureDir(join(this.#home, ".ssh"), 0o700);
  }

  /** The saved host for `alias` (qutty.conf first: with the Include at the top, ssh reads it first). */
  async #findHost(
    alias: string,
    editableOnly = false,
  ): Promise<SshHost | undefined> {
    const { hosts } = await this.hosts();
    const matches = hosts.filter((h) => h.aliases.includes(alias));
    return matches.find((h) => h.editable) ??
      (editableOnly ? undefined : matches[0]);
  }

  // --- recents -------------------------------------------------------------------------------

  async #recents(): Promise<SshRecent[]> {
    if (!this.#appSupportDir) return [];
    const text = await readTextOrUndefined(
      join(this.#appSupportDir, RECENTS_FILE),
    );
    if (text === undefined) return [];
    try {
      const raw = JSON.parse(text);
      if (!Array.isArray(raw)) return [];
      return raw.filter((r): r is SshRecent =>
        typeof r === "object" && r !== null && typeof r.label === "string" &&
        typeof r.at === "number" && typeof r.target === "object" &&
        r.target !== null && targetProblem(r.target) === undefined
      );
    } catch {
      return [];
    }
  }

  async #recordRecent(target: SshTarget): Promise<void> {
    if (!this.#appSupportDir) return;
    const next = pushRecent(await this.#recents(), target, Date.now());
    ensureDir(this.#appSupportDir, 0o755);
    write(
      join(this.#appSupportDir, RECENTS_FILE),
      encode(JSON.stringify(next)),
      0o600,
    );
  }

  // --- connecting ----------------------------------------------------------------------------

  /** The ssh/mosh/telnet/serial argv for a tile; records the connection as recent. */
  async command(target: SshTarget): Promise<SshCommand> {
    const problem = targetProblem(target);
    if (problem) throw new DesktopCapError("validation", problem);
    const host = "alias" in target
      ? await this.#findHost(target.alias)
      : undefined;
    const protocol = host?.protocol ?? "ssh";
    await this.#recordRecent(target);

    if (protocol === "mosh") {
      const mosh = await findProgram("mosh");
      if (!mosh) {
        throw new DesktopCapError(
          "unavailable",
          "mosh is not installed on PATH (install with `brew install mosh` or `apt install mosh`).",
        );
      }
      return {
        program: mosh,
        args: moshArgv(target, this.#conn),
        label: targetLabel(target),
        ...(host ? { host } : {}),
      };
    }

    if (protocol === "telnet") {
      const telnet = await findProgram("telnet");
      if (!telnet) {
        throw new DesktopCapError(
          "unavailable",
          "telnet is not installed on PATH.",
        );
      }
      const destHost = host?.hostName ??
        ("alias" in target ? target.alias : target.host);
      const destPort = host?.port ??
        ("alias" in target ? undefined : target.port);
      return {
        program: telnet,
        args: telnetArgv(destHost, destPort),
        label: targetLabel(target),
        ...(host ? { host } : {}),
      };
    }

    if (protocol === "serial") {
      const dev = host?.serialDevice;
      if (!dev || !isSafeSerialDevice(dev)) {
        throw new DesktopCapError(
          "validation",
          "Serial host is missing a valid device path (e.g. /dev/cu.usbserial or COM3).",
        );
      }
      const os: "darwin" | "linux" | "windows" = this.#windows
        ? "windows"
        : Deno.build.os === "darwin"
        ? "darwin"
        : "linux";
      const spec = serialCommand(
        { device: dev, baudRate: host?.serialBaud ?? 115200 },
        os,
      );
      const prog = await findProgram(spec.program);
      if (!prog) {
        throw new DesktopCapError(
          "unavailable",
          `${spec.program} is not installed on PATH for serial console connections.`,
        );
      }
      return {
        program: prog,
        args: spec.args,
        label: targetLabel(target),
        ...(host ? { host } : {}),
      };
    }

    // The ControlPath socket lives in ~/.ssh; ssh only warns and goes on without multiplexing
    // when the folder is missing, which would make every tile authenticate again.
    this.#ensureSshDir();
    const args = sshArgv(target, this.#conn, host ?? {});
    return {
      program: await this.#program("ssh"),
      args,
      label: targetLabel(target),
      ...(host ? { host } : {}),
    };
  }

  // --- transfers -----------------------------------------------------------------------------

  async upload(
    req: SshUploadArgs,
    owner = "main",
  ): Promise<SshTransferStarted> {
    let fileCount: number | undefined = 0;
    for (const p of req.localPaths) {
      const n = await countFiles(p, MAX_COUNTED_FILES - (fileCount ?? 0));
      if (n === undefined) throw notFound("local file");
      fileCount = fileCount === undefined || n === null
        ? undefined
        : fileCount + n;
    }
    const args = scpArgv(req.target, this.#conn, {
      kind: "upload",
      localPaths: req.localPaths,
      remoteDir: req.remoteDir,
    });
    const transferId = await this.#startTransfer(
      "upload",
      args,
      owner,
      fileCount,
    );
    return { transferId };
  }

  async download(
    req: SshDownloadArgs,
    owner = "main",
  ): Promise<SshTransferStarted> {
    if (/[\r\n\0]/.test(req.remotePath)) {
      throw new DesktopCapError(
        "validation",
        "remotePath must not contain newlines or NUL bytes",
      );
    }
    const dir = req.localDir ?? join(this.#home, "Downloads");
    try {
      if (!(await Deno.stat(dir)).isDirectory) throw new Error();
    } catch {
      throw notFound("download folder");
    }
    const realDir = resolve(await Deno.realPath(dir).catch(() => dir));
    const name = uniqueName(remoteBaseName(req.remotePath), (candidate) => {
      try {
        Deno.lstatSync(join(realDir, candidate));
        return true;
      } catch {
        return false;
      }
    });
    const localPath = resolve(join(realDir, name));
    const dirPrefix = realDir.endsWith("/") || realDir.endsWith("\\")
      ? realDir
      : `${realDir}${this.#windows ? "\\" : "/"}`;
    const cmpLocal = this.#windows ? localPath.toLowerCase() : localPath;
    const cmpDir = this.#windows ? realDir.toLowerCase() : realDir;
    const cmpPrefix = this.#windows ? dirPrefix.toLowerCase() : dirPrefix;
    if (cmpLocal === cmpDir || !cmpLocal.startsWith(cmpPrefix)) {
      throw new DesktopCapError(
        "validation",
        "download path escapes target directory",
      );
    }
    const args = scpArgv(req.target, this.#conn, {
      kind: "download",
      remotePath: req.remotePath,
      localPath,
    });
    const transferId = await this.#startTransfer("download", args, owner);
    return { transferId, localPath };
  }

  async #startTransfer(
    kind: Transfer["kind"],
    args: string[],
    owner: string,
    fileCount?: number,
  ): Promise<string> {
    const id = `transfer-${++this.#nextId}`;
    if (this.#windows) {
      return await this.#startPipedTransfer(id, kind, args, owner, fileCount);
    }
    let registered = false;
    const spawned = await this.#spawn("scp", args, owner, (ptyId) => {
      registered = true;
      const t: Transfer = {
        id,
        ptyId,
        kind,
        owner,
        seq: 0,
        tail: "",
        text: "",
        percent: 0,
        filesDone: 0,
        fileCount,
        cancelled: false,
      };
      this.#transfers.set(id, t);
      this.#byPty.set(ptyId, t);
    });
    if (!registered) {
      const t: Transfer = {
        id,
        ptyId: spawned.id,
        kind,
        owner,
        seq: 0,
        tail: "",
        text: "",
        percent: 0,
        filesDone: 0,
        fileCount,
        cancelled: false,
      };
      this.#transfers.set(id, t);
      this.#byPty.set(spawned.id, t);
    }
    return id;
  }

  /**
   * A transfer as a plain scp process (Windows): no tty, so no progress meter; one event when it
   * ends, with scp's last error line (and the ssh-agent hint) when it failed.
   */
  async #startPipedTransfer(
    id: string,
    kind: Transfer["kind"],
    args: string[],
    owner: string,
    fileCount?: number,
  ): Promise<string> {
    const h = this.#startPiped(await this.#program("scp"), args, owner);
    const t: Transfer = {
      id,
      ptyId: "",
      kill: () => h.kill(),
      kind,
      owner,
      seq: 0,
      tail: "",
      text: "",
      percent: 0,
      filesDone: 0,
      fileCount,
      cancelled: false,
    };
    this.#transfers.set(id, t);
    void h.done.then(async (r) => {
      this.#piped.delete(h);
      this.#transfers.delete(id);
      let error: string | undefined;
      if (t.cancelled) error = "cancelled";
      else if (r.code !== 0) {
        error = await this.#withAgentHint(
          lastErrorLine(r.stderr) || `scp exited with status ${r.code}`,
        );
      } else {
        t.percent = 100;
        t.filesDone = fileCount ?? 1;
      }
      this.#emitTransfer(t, true, error);
    });
    return id;
  }

  /** Start a plain process for `owner` (Windows), in the home folder. */
  #startPiped(
    program: string,
    args: string[],
    owner: string,
    o: { stdin?: string; timeoutMs?: number } = {},
  ): ProcessHandle {
    let h: ProcessHandle;
    try {
      h = startProcess(program, args, { cwd: this.#home, ...o });
    } catch {
      throw new DesktopCapError("spawn_failed", `could not start ${program}`);
    }
    this.#piped.set(h, owner);
    return h;
  }

  cancel(transferId: string): void {
    const t = this.#transfers.get(transferId);
    if (!t) return;
    t.cancelled = true;
    if (t.kill) t.kill();
    else this.#pty.kill(t.ptyId);
  }

  /** List a remote folder through `sftp -b -` on the shared connection. */
  async list(req: SshListArgs, owner = "main"): Promise<SshListing> {
    const args = sftpArgv(req.target, this.#conn);
    const r = await this.#capture("sftp", args, owner, {
      timeoutMs: LIST_TIMEOUT_MS,
      max: MAX_LISTING_TEXT,
      what: "the listing",
      stdin: sftpListBatch(req.path ?? "~"),
    });
    const listing = parseSftpListing(r.text);
    if (r.exitCode === 0 && listing) return listing;
    throw new DesktopCapError(
      "ssh_failed",
      await this.#withAgentHint(lastErrorLine(r.text) || "sftp failed"),
    );
  }

  /** Mutate a remote path (`mkdir`, `rename`, `remove`, `chmod`) over SFTP. */
  async fileOp(req: SshFileOpArgs, owner = "main"): Promise<void> {
    let batch: string;
    try {
      const op: SftpFileOp = req.op === "rename"
        ? { op: "rename", path: req.path, to: req.to ?? "" }
        : req.op === "chmod"
        ? { op: "chmod", path: req.path, mode: req.mode ?? "" }
        : req.op === "remove"
        ? {
          op: "remove",
          path: req.path,
          ...(req.isDir ? { isDir: true } : {}),
        }
        : { op: "mkdir", path: req.path };
      batch = sftpFileOpBatch(op);
    } catch (e) {
      throw new DesktopCapError(
        "ssh_failed",
        e instanceof Error ? e.message : String(e),
      );
    }
    const args = sftpArgv(req.target, this.#conn);
    const r = await this.#capture("sftp", args, owner, {
      timeoutMs: LIST_TIMEOUT_MS,
      max: MAX_LISTING_TEXT,
      what: `sftp ${req.op}`,
      stdin: batch,
    });
    if (r.exitCode === 0) return;
    throw new DesktopCapError(
      "ssh_failed",
      await this.#withAgentHint(
        lastErrorLine(r.text) || `sftp ${req.op} failed`,
      ),
    );
  }

  /**
   * Run `program` in a hidden PTY and answer its exit code and output (bounded to `max`, the
   * end kept). `stdin` is typed into it once it runs. Killed, and rejected, after `timeoutMs`.
   */
  async #capture(
    program: string,
    args: string[],
    owner: string,
    o: { timeoutMs: number; max: number; what: string; stdin?: string },
  ): Promise<{ exitCode: number | null; text: string }> {
    if (this.#windows) {
      // A plain process: stdout, then stderr (so the last line is the error).
      const h = this.#startPiped(
        await this.#program(program as "ssh" | "sftp"),
        args,
        owner,
        {
          timeoutMs: o.timeoutMs,
          ...(o.stdin === undefined ? {} : { stdin: o.stdin }),
        },
      );
      const r = await h.done.finally(() => this.#piped.delete(h));
      if (r.killed) {
        throw new DesktopCapError("timeout", `${o.what} took too long`);
      }
      const text = `${new TextDecoder().decode(r.stdout)}${r.stderr}`;
      return { exitCode: r.code, text: text.slice(-o.max) };
    }
    return await new Promise((resolve, reject) => {
      let cap: Capture | undefined;
      const register = (ptyId: string) => {
        if (cap) return;
        const timer = setTimeout(() => {
          this.#byPty.delete(ptyId);
          this.#pty.kill(ptyId);
          reject(new DesktopCapError("timeout", `${o.what} took too long`));
        }, o.timeoutMs);
        cap = {
          ptyId,
          text: "",
          max: o.max,
          resolve,
          timer,
        };
        this.#byPty.set(ptyId, cap);
        if (o.stdin !== undefined) {
          this.#pty.write(ptyId, o.stdin).catch(() => {});
        }
      };
      void this.#spawn(program, args, owner, register).then(
        (spawned) => register(spawned.id),
        (err) => {
          if (cap) {
            clearTimeout(cap.timer);
            this.#byPty.delete(cap.ptyId);
          }
          reject(err);
        },
      );
    });
  }

  // --- port forwards (ssh -O on the control socket) ------------------------------------------

  /** Send a control command to `target`'s master; its exit code and output. */
  #control(target: SshTarget, cmd: ControlOp, owner: string) {
    if (this.#conn.controlPath === undefined) {
      throw new DesktopCapError("unsupported", NO_MUX);
    }
    return this.#capture("ssh", controlArgv(target, this.#conn, cmd), owner, {
      timeoutMs: CONTROL_TIMEOUT_MS,
      max: MAX_CONTROL_TEXT,
      what: "ssh -O",
    });
  }

  /**
   * Whether `target`'s shared connection is up, and the forwards added on it from the panel.
   * When the master is gone, so are its forwards: the list is cleared.
   */
  async forwards(target: SshTarget, owner = "main"): Promise<SshForwardStatus> {
    // No shared connection (Windows): no master to ask, no forwards on it.
    if (this.#conn.controlPath === undefined) {
      return { master: false, active: [] };
    }
    const key = targetLabel(target);
    const r = await this.#control(target, { op: "check" }, owner);
    const master = masterRunning(r.exitCode, r.text);
    if (!master) this.#forwards.delete(key);
    else this.#ensureTerminfo(target, key, owner);
    return { master, active: [...(this.#forwards.get(key) ?? [])] };
  }

  /** Probe a remote SSH host for live tmux sessions and running coding agents (read-only, BatchMode). */
  async probe(
    target: SshTarget,
    owner = "main",
  ): Promise<RemoteMachineProbe> {
    const label = targetLabel(target);
    try {
      const r = await this.#capture(
        "ssh",
        remoteProbeArgv(target, this.#conn),
        owner,
        {
          timeoutMs: CONTROL_TIMEOUT_MS,
          max: MAX_CONTROL_TEXT,
          what: "ssh probe",
        },
      );
      if (r.exitCode !== 0) {
        return {
          target: label,
          reachable: false,
          sessions: [],
          agents: [],
          checkedAt: Date.now(),
          error: lastErrorLine(r.text) || `ssh exited with ${r.exitCode}`,
        };
      }
      return parseRemoteProbeOutput(label, r.text);
    } catch (e) {
      return {
        target: label,
        reachable: false,
        sessions: [],
        agents: [],
        checkedAt: Date.now(),
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** Best-effort install `xterm-qutty` terminfo once per live master host (falls back to xterm-256color). */
  #ensureTerminfo(target: SshTarget, key: string, owner: string): void {
    if (this.#terminfoDone.has(key) || this.#conn.controlPath === undefined) {
      return;
    }
    this.#terminfoDone.add(key);
    void this.#capture(
      "ssh",
      terminfoInstallArgv(target, this.#conn),
      owner,
      {
        timeoutMs: CONTROL_TIMEOUT_MS,
        max: MAX_CONTROL_TEXT,
        what: "ssh terminfo",
      },
    ).catch(() => {});
  }

  /** Add a forward to the running master (`ssh -O forward`); ssh's error when it refuses. */
  async addForward(
    req: SshForwardArgs,
    owner = "main",
  ): Promise<SshForwardStatus> {
    const key = targetLabel(req.target);
    const r = await this.#control(
      req.target,
      { op: "forward", forward: req.forward },
      owner,
    );
    if (r.exitCode !== 0) {
      throw new DesktopCapError(
        "ssh_failed",
        lastErrorLine(r.text) || `ssh exited with status ${r.exitCode}`,
      );
    }
    this.#forwards.set(
      key,
      addForward(this.#forwards.get(key) ?? [], req.forward),
    );
    return { master: true, active: [...this.#forwards.get(key)!] };
  }

  /** Stop a forward (`ssh -O cancel`). One ssh no longer knows is dropped from the list too. */
  async cancelForward(
    req: SshForwardArgs,
    owner = "main",
  ): Promise<SshForwardStatus> {
    const key = targetLabel(req.target);
    const r = await this.#control(
      req.target,
      { op: "cancel", forward: req.forward },
      owner,
    );
    const left = removeForward(this.#forwards.get(key) ?? [], req.forward);
    this.#forwards.set(key, left);
    if (r.exitCode !== 0) {
      const status = await this.forwards(req.target, owner);
      if (status.master) {
        throw new DesktopCapError(
          "ssh_failed",
          lastErrorLine(r.text) || `ssh exited with status ${r.exitCode}`,
        );
      }
      return status;
    }
    return { master: true, active: left };
  }

  /** Save a Qutty host's favourite forwards in its `# qutty:` metadata (qutty.conf only). */
  async saveForwards(req: SshSaveForwardsArgs): Promise<SshHost> {
    const path = quttyConfPath(this.#home);
    const text = await readTextOrUndefined(path);
    if (text === undefined) throw notFound("Qutty host");
    const next = setHostForwards(
      text,
      req.alias,
      req.forwards.map(favoriteText),
    );
    if (next === text && !(await this.#findHost(req.alias, true))) {
      throw notFound("Qutty host");
    }
    if (next !== text) write(path, encode(next), 0o600);
    const saved = await this.#findHost(req.alias, true);
    if (!saved) throw notFound("Qutty host");
    return saved;
  }

  /** List SSH public keys in `~/.ssh/` and cross-check which ones are loaded in `ssh-agent`. */
  async keys(): Promise<SshKeyEntry[]> {
    const sshDir = `${this.#home.replace(/[\\/]+$/, "")}/.ssh`;
    const loaded = await this.#listAgentKeys();
    const loadedComments = new Set(loaded.map((k) => k.comment.toLowerCase()));
    const entries: SshKeyEntry[] = [];
    try {
      for await (const e of Deno.readDir(sshDir)) {
        if (!e.isFile || !e.name.endsWith(".pub")) continue;
        const name = e.name.slice(0, -4);
        const publicPath = `${sshDir}/${e.name}`;
        const privatePath = `${sshDir}/${name}`;
        const raw = await readTextOrUndefined(publicPath);
        const parsed = raw ? parsePublicKeyLine(raw) : null;
        if (!parsed) continue;
        const matched = loaded.find((k) =>
          (parsed.comment && k.comment === parsed.comment) ||
          k.comment.endsWith(`/${name}`) ||
          k.comment.endsWith(`\\${name}`)
        );
        entries.push({
          name,
          privatePath,
          publicPath,
          keyType: matched?.keyType ?? parsed.keyType,
          ...(matched?.bits ? { bits: matched.bits } : {}),
          ...(matched?.fingerprint ? { fingerprint: matched.fingerprint } : {}),
          ...(parsed.comment ? { comment: parsed.comment } : {}),
          publicKey: parsed.publicKey,
          loadedInAgent: !!matched ||
            (!!parsed.comment &&
              loadedComments.has(parsed.comment.toLowerCase())),
        });
      }
    } catch { /* ~/.ssh may not exist yet */ }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return entries;
  }

  /** Generate a new SSH keypair in `~/.ssh/<name>` via `ssh-keygen` (never overwrites). */
  async keyGen(req: {
    name: string;
    type?: SshKeyType;
    comment?: string;
  }): Promise<SshKeyEntry> {
    const nameErr = validateKeyGenName(req.name);
    if (nameErr) throw new DesktopCapError("invalid_args", nameErr);
    const keyType: SshKeyType = req.type === "rsa" || req.type === "ecdsa" ||
        req.type === "ed25519-sk" || req.type === "ecdsa-sk"
      ? req.type
      : "ed25519";
    const sshDir = `${this.#home.replace(/[\\/]+$/, "")}/.ssh`;
    await Deno.mkdir(sshDir, { recursive: true }).catch(() => {});
    const privatePath = `${sshDir}/${req.name.trim()}`;
    const publicPath = `${privatePath}.pub`;
    const exists = await Deno.stat(privatePath).then(() => true, () => false);
    if (exists) {
      throw new DesktopCapError(
        "ssh_failed",
        `Key already exists at ${privatePath}`,
      );
    }
    const args = ["-t", keyType, "-N", "", "-f", privatePath];
    if (keyType === "rsa") args.push("-b", "4096");
    if (req.comment?.trim()) args.push("-C", req.comment.trim());
    const out = await new Deno.Command("ssh-keygen", {
      args,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(15_000),
    }).output();
    if (!out.success) {
      const msg = new TextDecoder().decode(out.stderr).trim();
      throw new DesktopCapError("ssh_failed", msg || "ssh-keygen failed");
    }
    const raw = await readTextOrUndefined(publicPath);
    const parsed = raw ? parsePublicKeyLine(raw) : null;
    return {
      name: req.name.trim(),
      privatePath,
      publicPath,
      keyType: parsed?.keyType ?? keyType.toUpperCase(),
      ...(parsed?.comment ? { comment: parsed.comment } : {}),
      ...(parsed?.publicKey ? { publicKey: parsed.publicKey } : {}),
      loadedInAgent: false,
    };
  }

  /** Parse `~/.ssh/known_hosts` for visual inspection & stale-key cleanup. */
  async knownHosts(): Promise<KnownHostEntry[]> {
    const path = `${this.#home.replace(/[\\/]+$/, "")}/.ssh/known_hosts`;
    const text = await readTextOrUndefined(path);
    return text ? parseKnownHosts(text) : [];
  }

  /** Remove one line from `~/.ssh/known_hosts` atomically. */
  async removeKnownHost(lineNumber: number): Promise<KnownHostEntry[]> {
    const path = `${this.#home.replace(/[\\/]+$/, "")}/.ssh/known_hosts`;
    const text = await readTextOrUndefined(path);
    if (text === undefined) return [];
    const next = removeKnownHostLine(text, lineNumber);
    if (next !== text) write(path, encode(next), 0o644);
    return parseKnownHosts(next);
  }

  /** Discover SSH hosts via local CLIs already installed & authenticated on this machine. */
  async discoverHosts(): Promise<
    { hosts: DiscoveredHost[]; providersChecked: string[] }
  > {
    const resolveCli = async (cmd: string): Promise<string | null> => {
      const bin = await findProgram(cmd);
      if (bin) return bin;
      // On macOS, the standalone / App Store Tailscale.app bundles the CLI outside $PATH.
      if (cmd === "tailscale" && Deno.build.os === "darwin") {
        const appCli = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
        try {
          const st = await Deno.stat(appCli);
          if (st.isFile) return appCli;
        } catch { /* not installed */ }
      }
      return null;
    };
    const runCli = async (
      cmd: string,
      args: string[],
    ): Promise<string | null> => {
      const bin = await resolveCli(cmd);
      if (!bin) return null;
      try {
        const out = await new Deno.Command(bin, {
          args,
          stdin: "null",
          stdout: "piped",
          stderr: "null",
          signal: AbortSignal.timeout(4_500),
        }).output();
        if (!out.success) return null;
        return new TextDecoder().decode(out.stdout);
      } catch {
        return null;
      }
    };
    const probes: {
      name: string;
      cmd: string;
      args: string[];
      parse: (s: string) => DiscoveredHost[];
    }[] = [
      {
        name: "tailscale",
        cmd: "tailscale",
        args: ["status", "--json"],
        parse: parseTailscaleStatusJson,
      },
      {
        name: "aws",
        cmd: "aws",
        args: ["ec2", "describe-instances", "--output", "json"],
        parse: parseAwsEc2Json,
      },
      {
        name: "gcp",
        cmd: "gcloud",
        args: ["compute", "instances", "list", "--format=json"],
        parse: parseGcloudInstancesJson,
      },
      {
        name: "azure",
        cmd: "az",
        args: ["vm", "list", "-d", "--output", "json"],
        parse: parseAzureVmsJson,
      },
      {
        name: "digitalocean",
        cmd: "doctl",
        args: ["compute", "droplet", "list", "--output", "json"],
        parse: parseDoctlDropletsJson,
      },
      {
        name: "multipass",
        cmd: "multipass",
        args: ["list", "--format", "json"],
        parse: parseMultipassJson,
      },
    ];
    const providersChecked: string[] = [];
    const results = await Promise.all(
      probes.map(async (p) => {
        const raw = await runCli(p.cmd, p.args);
        if (raw === null) return [];
        providersChecked.push(p.name);
        return p.parse(raw);
      }),
    );
    return { hosts: results.flat(), providersChecked };
  }

  /** Enumerate local serial devices (`/dev/cu.*`, `/dev/ttyUSB*`, `COM*`). */
  async serialPorts(): Promise<string[]> {
    const out: string[] = [];
    if (this.#windows) {
      try {
        const res = await new Deno.Command("powershell", {
          args: [
            "-NoProfile",
            "-Command",
            "[System.IO.Ports.SerialPort]::GetPortNames()",
          ],
          stdin: "null",
          stdout: "piped",
          stderr: "null",
          signal: AbortSignal.timeout(3_000),
        }).output();
        if (res.success) {
          for (
            const line of new TextDecoder().decode(res.stdout).split(/\r?\n/)
          ) {
            const dev = line.trim();
            if (isSafeSerialDevice(dev)) out.push(dev);
          }
        }
      } catch { /* ignore */ }
      return out.sort();
    }
    try {
      for await (const e of Deno.readDir("/dev")) {
        const full = `/dev/${e.name}`;
        if (
          Deno.build.os === "darwin"
            ? /^cu\./.test(e.name) && isSafeSerialDevice(full)
            : /^tty(?:USB|ACM|S|AMA)\d+$/.test(e.name) &&
              isSafeSerialDevice(full)
        ) {
          out.push(full);
        }
      }
    } catch { /* /dev unreadable */ }
    return out.sort();
  }

  /** List a local directory for Qutty's Dual-Pane Local ↔ Remote SFTP browser. */
  async localList(dirPath?: string): Promise<SshListing> {
    const target = !dirPath || dirPath === "~"
      ? this.#home
      : dirPath.startsWith("~/")
      ? join(this.#home, dirPath.slice(2))
      : dirPath;
    const entries: SshListing["entries"] = [];
    try {
      for await (const e of Deno.readDir(target)) {
        let size = 0;
        if (e.isFile) {
          try {
            size = (await Deno.stat(join(target, e.name))).size;
          } catch { /* ignore */ }
        }
        entries.push({
          name: e.name,
          kind: e.isDirectory
            ? "dir"
            : e.isFile
            ? "file"
            : e.isSymlink
            ? "link"
            : "other",
          size,
        });
      }
    } catch (err) {
      throw new DesktopCapError(
        "not_found",
        err instanceof Error ? err.message : "Could not read local folder",
      );
    }
    return { path: target, entries };
  }

  // --- Remote SSH Workspace Host RPCs (#267) -------------------------------------------------

  /** Establish ControlMaster + probe remote capabilities for `host`. */
  workspaceConnect(host: string): Promise<RemoteHostPhase> {
    if (!isValidRemoteHostAlias(host)) {
      throw new DesktopCapError(
        "validation",
        `Invalid SSH host alias: ${host}`,
      );
    }
    return this.#transports.connect(host);
  }

  /** Close ControlMaster socket and reset phase to `disconnected` for `host`. */
  workspaceDisconnect(host: string): Promise<RemoteHostPhase> {
    if (!isValidRemoteHostAlias(host)) {
      throw new DesktopCapError(
        "validation",
        `Invalid SSH host alias: ${host}`,
      );
    }
    return this.#transports.disconnect(host);
  }

  /** Probe `host` capabilities (`rg`, `git`, `python3`, `node`, `deno`, `lspServers`). */
  workspaceProbe(host: string): Promise<{
    phase: RemoteHostPhase;
    remoteHome: string;
    capabilities: RemoteHostCapabilities;
  }> {
    if (!isValidRemoteHostAlias(host)) {
      throw new DesktopCapError(
        "validation",
        `Invalid SSH host alias: ${host}`,
      );
    }
    return this.#transports.probe(host);
  }

  /** Current connection phase for every tracked remote workspace host. */
  workspaceHosts(): Record<string, RemoteHostPhase> {
    return this.#transports.listPhases();
  }

  async #listAgentKeys() {
    try {
      const out = await new Deno.Command("ssh-add", {
        args: ["-l"],
        stdin: "null",
        stdout: "piped",
        stderr: "null",
        signal: AbortSignal.timeout(3_000),
      }).output();
      if (!out.success) return [];
      return parseSshAddList(new TextDecoder().decode(out.stdout));
    } catch {
      return [];
    }
  }

  async #spawn(
    program: string,
    args: string[],
    owner: string,
    onCreated?: (id: string) => void,
  ) {
    try {
      return await this.#pty.spawn(
        { cols: 160, rows: 24, program, args, cwd: this.#home },
        { owner, ...(onCreated ? { onCreated } : {}) },
      );
    } catch (err) {
      if (err instanceof DesktopCapError) throw err;
      throw new DesktopCapError("spawn_failed", `could not start ${program}`);
    }
  }

  #onPty(event: "data" | "exit", data: PtyDataEvent | PtyExitEvent): void {
    const target = this.#byPty.get(data.id);
    if (!target) return;
    if ("resolve" in target) {
      if (event === "data") {
        target.text = (target.text + (data as PtyDataEvent).data).slice(
          -target.max,
        );
        return;
      }
      this.#byPty.delete(data.id);
      clearTimeout(target.timer);
      target.resolve({
        exitCode: (data as PtyExitEvent).exitCode,
        text: target.text,
      });
      return;
    }
    if (event === "data") {
      this.#onTransferData(target, (data as PtyDataEvent).data);
    } else this.#onTransferExit(target, data as PtyExitEvent);
  }

  #onTransferData(t: Transfer, chunk: string): void {
    t.text = (t.text + chunk).slice(-MAX_TRANSFER_TEXT);
    const text = t.tail + chunk;
    const cut = Math.max(text.lastIndexOf("\r"), text.lastIndexOf("\n"));
    t.tail = cut < 0 ? text : text.slice(cut + 1);
    let changed = false;
    for (const p of parseScpProgress(text.slice(0, cut < 0 ? 0 : cut + 1))) {
      if (p.percent === 100 && (t.file !== p.file || t.percent < 100)) {
        t.filesDone++;
      }
      if (p.file !== t.file || p.percent !== t.percent) changed = true;
      t.file = p.file;
      t.percent = p.percent;
    }
    if (changed) this.#emitTransfer(t, false);
  }

  #onTransferExit(t: Transfer, exit: PtyExitEvent): void {
    this.#byPty.delete(t.ptyId);
    this.#transfers.delete(t.id);
    let error: string | undefined;
    if (t.cancelled) error = "cancelled";
    else if (exit.exitCode !== 0) {
      error = lastErrorLine(t.text) ||
        `scp exited with status ${exit.exitCode}`;
    }
    this.#emitTransfer(t, true, error);
  }

  #emitTransfer(t: Transfer, done: boolean, error?: string): void {
    const event: SshTransferEvent = {
      transferId: t.id,
      seq: ++t.seq,
      kind: t.kind,
      ...(t.file !== undefined ? { file: t.file } : {}),
      percent: t.percent,
      filesDone: t.filesDone,
      ...(t.fileCount !== undefined ? { fileCount: t.fileCount } : {}),
      done,
      ...(error !== undefined ? { error } : {}),
    };
    try {
      this.#emit("transfer", event);
    } catch (err) {
      console.error("ssh: emit failed", err);
    }
  }

  /** Cancel the transfers a window owns (its page reloaded or navigated away). */
  killOwnedBy(owner: string): void {
    for (const t of this.#transfers.values()) {
      if (t.owner === owner) this.cancel(t.id);
    }
    for (const [h, o] of this.#piped) if (o === owner) h.kill();
    this.#pty.killOwnedBy(owner);
  }

  #clearPendingCaptures(): void {
    for (const [ptyId, target] of [...this.#byPty]) {
      if ("timer" in target) {
        clearTimeout(target.timer);
        this.#byPty.delete(ptyId);
        target.resolve({ exitCode: null, text: target.text });
      }
    }
  }

  /** Synchronous teardown for process exit. */
  killAllNow(): void {
    this.#clearPendingCaptures();
    for (const h of this.#piped.keys()) h.kill();
    this.#pty.killAllNow();
  }

  /** Graceful teardown (tests): cancel everything and wait for the exits. */
  async dispose(timeoutMs = 5000): Promise<void> {
    for (const t of this.#transfers.values()) t.cancelled = true;
    const piped = [...this.#piped.keys()];
    for (const h of piped) h.kill();
    await Promise.all(piped.map((h) => h.done.catch(() => {})));
    await this.#pty.dispose(timeoutMs);
    this.#clearPendingCaptures();
  }
}

const encode = (s: string) => new TextEncoder().encode(s);

/**
 * `writeFileAtomic` for the page's sake: a failure answers with a code and no path (an error
 * message crosses to the page, and the libc helper names the file it could not create).
 */
function write(path: string, bytes: Uint8Array, mode: number): void {
  try {
    writeFileAtomic(path, bytes, mode);
  } catch (err) {
    console.error("ssh: write failed", err);
    throw new DesktopCapError(
      "write_failed",
      `could not write ${
        path.endsWith(".json") ? "the recents" : "the ssh config"
      }`,
    );
  }
}

async function readTextOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return undefined;
  }
}

/**
 * How many regular files `path` holds (itself, or everything under a folder), at most `budget`
 * before it answers `null` (unknown); `undefined` when `path` does not exist.
 */
async function countFiles(
  path: string,
  budget: number,
): Promise<number | null | undefined> {
  let st: Deno.FileInfo;
  try {
    st = await Deno.stat(path);
  } catch {
    return undefined;
  }
  if (!st.isDirectory) return 1;
  let n = 0;
  const stack = [path];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    try {
      for await (const e of Deno.readDir(dir)) {
        if (e.isDirectory) stack.push(join(dir, e.name));
        else if (++n > budget) return null;
      }
    } catch { /* unreadable: scp will say so */ }
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// The extension
// ---------------------------------------------------------------------------------------------

let service: SshService | undefined;

function getService(ctx: { emit: SshEmit; appSupportDir: string }): SshService {
  if (!service) {
    service = new SshService({
      home: homeDir() ?? "/",
      appSupportDir: ctx.appSupportDir || undefined,
      emit: ctx.emit,
    });
    globalThis.addEventListener("unload", () => service?.killAllNow());
  } else {
    service.setEmit(ctx.emit);
  }
  return service;
}

const keyGenInput = objectSchema<{
  name: string;
  type?: SshKeyType;
  comment?: string;
}>((v, issues) => {
  const name = str(v, "name", issues, 64);
  const nameErr = name ? validateKeyGenName(name) : null;
  if (nameErr) issues.push({ message: nameErr, path: ["name"] });
  const rawType = v.type;
  let type: SshKeyType | undefined;
  if (rawType !== undefined) {
    if (
      rawType === "ed25519" || rawType === "ed25519-sk" ||
      rawType === "rsa" || rawType === "ecdsa" || rawType === "ecdsa-sk"
    ) {
      type = rawType;
    } else {
      issues.push({
        message: "type must be ed25519, ed25519-sk, rsa, ecdsa, or ecdsa-sk",
        path: ["type"],
      });
    }
  }
  const comment = typeof v.comment === "string" && v.comment.trim()
    ? v.comment.trim().slice(0, 128)
    : undefined;
  return {
    name,
    ...(type ? { type } : {}),
    ...(comment ? { comment } : {}),
  };
});

const removeKnownHostInput = objectSchema<{ lineNumber: number }>(
  (v, issues) => ({
    lineNumber: optInt(v, "lineNumber", issues, 1, 1_000_000) ?? 1,
  }),
);

const localListInput = objectSchema<{ path?: string }>((v, issues) => ({
  path: optStr(v, "path", issues, MAX_PATH),
}));

const workspaceHostInput = objectSchema<{ host: string }>((v, issues) => {
  const host = str(v, "host", issues, 320);
  if (host && !isValidRemoteHostAlias(host)) {
    issues.push({
      message: "host must be a valid SSH host alias or user@host[:port]",
      path: ["host"],
    });
  }
  return { host };
});

export default defineDesktopExtension({
  name: "ssh",
  events: ["transfer"],
  perWindow: true,
  onPageLoad: (windowId?: string) => {
    service?.killOwnedBy(windowId ?? "main");
  },
  methods: {
    sshHosts: {
      input: emptyInput,
      handler: (_args: unknown, ctx): Promise<SshHostsResult> =>
        getService(ctx).hosts(),
    },
    sshSaveHost: {
      input: hostInput,
      handler: (args: unknown, ctx): Promise<SshHost> =>
        getService(ctx).saveHost(args as SshHostInput),
    },
    sshDeleteHost: {
      input: aliasInput,
      handler: (args: unknown, ctx): Promise<void> =>
        getService(ctx).deleteHost((args as { alias: string }).alias),
    },
    sshCommand: {
      input: targetInput,
      handler: (args: unknown, ctx): Promise<SshCommand> =>
        getService(ctx).command((args as { target: SshTarget }).target),
    },
    sshUpload: {
      input: uploadInput,
      handler: (args: unknown, ctx): Promise<SshTransferStarted> =>
        getService(ctx).upload(args as SshUploadArgs, ctx.windowId ?? "main"),
    },
    sshDownload: {
      input: downloadInput,
      handler: (args: unknown, ctx): Promise<SshTransferStarted> =>
        getService(ctx).download(
          args as SshDownloadArgs,
          ctx.windowId ?? "main",
        ),
    },
    sshList: {
      input: listInput,
      timeoutMs: LIST_TIMEOUT_MS + 5_000,
      handler: (args: unknown, ctx): Promise<SshListing> =>
        getService(ctx).list(args as SshListArgs, ctx.windowId ?? "main"),
    },
    sshFileOp: {
      input: fileOpInput,
      timeoutMs: LIST_TIMEOUT_MS + 5_000,
      handler: (args: unknown, ctx): Promise<void> =>
        getService(ctx).fileOp(args as SshFileOpArgs, ctx.windowId ?? "main"),
    },
    sshCancel: {
      input: transferIdInput,
      handler: (args: unknown, ctx): void => {
        getService(ctx).cancel((args as { transferId: string }).transferId);
      },
    },
    sshForwards: {
      input: targetInput,
      timeoutMs: CONTROL_TIMEOUT_MS + 5_000,
      handler: (args: unknown, ctx): Promise<SshForwardStatus> =>
        getService(ctx).forwards(
          (args as { target: SshTarget }).target,
          ctx.windowId ?? "main",
        ),
    },
    sshForwardAdd: {
      input: forwardInput,
      timeoutMs: CONTROL_TIMEOUT_MS + 5_000,
      handler: (args: unknown, ctx): Promise<SshForwardStatus> =>
        getService(ctx).addForward(
          args as SshForwardArgs,
          ctx.windowId ?? "main",
        ),
    },
    sshForwardCancel: {
      input: forwardInput,
      timeoutMs: 2 * CONTROL_TIMEOUT_MS + 5_000,
      handler: (args: unknown, ctx): Promise<SshForwardStatus> =>
        getService(ctx).cancelForward(
          args as SshForwardArgs,
          ctx.windowId ?? "main",
        ),
    },
    sshSaveForwards: {
      input: saveForwardsInput,
      handler: (args: unknown, ctx): Promise<SshHost> =>
        getService(ctx).saveForwards(args as SshSaveForwardsArgs),
    },
    sshProbe: {
      input: targetInput,
      timeoutMs: CONTROL_TIMEOUT_MS + 5_000,
      handler: (args: unknown, ctx): Promise<RemoteMachineProbe> =>
        getService(ctx).probe(
          (args as { target: SshTarget }).target,
          ctx.windowId ?? "main",
        ),
    },
    sshKeys: {
      input: emptyInput,
      handler: (_args: unknown, ctx): Promise<SshKeyEntry[]> =>
        getService(ctx).keys(),
    },
    sshKeyGen: {
      input: keyGenInput,
      timeoutMs: 20_000,
      handler: (args: unknown, ctx): Promise<SshKeyEntry> =>
        getService(ctx).keyGen(
          args as { name: string; type?: SshKeyType; comment?: string },
        ),
    },
    sshKnownHosts: {
      input: emptyInput,
      handler: (_args: unknown, ctx): Promise<KnownHostEntry[]> =>
        getService(ctx).knownHosts(),
    },
    sshRemoveKnownHost: {
      input: removeKnownHostInput,
      handler: (args: unknown, ctx): Promise<KnownHostEntry[]> =>
        getService(ctx).removeKnownHost(
          (args as { lineNumber: number }).lineNumber,
        ),
    },
    sshDiscoverHosts: {
      input: emptyInput,
      timeoutMs: 12_000,
      handler: (
        _args: unknown,
        ctx,
      ): Promise<{ hosts: DiscoveredHost[]; providersChecked: string[] }> =>
        getService(ctx).discoverHosts(),
    },
    sshSerialPorts: {
      input: emptyInput,
      timeoutMs: 6_000,
      handler: (_args: unknown, ctx): Promise<string[]> =>
        getService(ctx).serialPorts(),
    },
    sshLocalList: {
      input: localListInput,
      handler: (args: unknown, ctx): Promise<SshListing> =>
        getService(ctx).localList((args as { path?: string }).path),
    },
    sshWorkspaceConnect: {
      input: workspaceHostInput,
      timeoutMs: CONTROL_TIMEOUT_MS + 5_000,
      handler: (args: unknown, ctx): Promise<RemoteHostPhase> =>
        getService(ctx).workspaceConnect((args as { host: string }).host),
    },
    sshWorkspaceDisconnect: {
      input: workspaceHostInput,
      timeoutMs: CONTROL_TIMEOUT_MS,
      handler: (args: unknown, ctx): Promise<RemoteHostPhase> =>
        getService(ctx).workspaceDisconnect((args as { host: string }).host),
    },
    sshWorkspaceProbe: {
      input: workspaceHostInput,
      timeoutMs: CONTROL_TIMEOUT_MS + 5_000,
      handler: (
        args: unknown,
        ctx,
      ): Promise<{
        phase: RemoteHostPhase;
        remoteHome: string;
        capabilities: RemoteHostCapabilities;
      }> => getService(ctx).workspaceProbe((args as { host: string }).host),
    },
    sshWorkspaceHosts: {
      input: emptyInput,
      handler: (
        _args: unknown,
        ctx,
      ): Promise<Record<string, RemoteHostPhase>> =>
        Promise.resolve(getService(ctx).workspaceHosts()),
    },
  },
});
