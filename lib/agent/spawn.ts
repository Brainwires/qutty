/**
 * How a Coding tile's CLI process is started, per OS (the process half is
 * desktop/agent-process.ts):
 *
 * - **macOS and Linux:** a hidden PTY of the PTY host running a bash wrapper: `env` sets the
 *   tile's hub variables, bash puts the terminal in raw mode, prints a ready line and `exec`s the
 *   CLI with its stdin a pipe from the terminal (lib/agent/claude-stream.ts `claudeAgentArgv`,
 *   lib/agent/codex-app-server.ts `codexAgentArgv`, lib/agent/acp.ts `acpAgentArgv`).
 * - **Windows:** no bash, and ConPTY rewrites what passes through it, so the CLI runs as a plain
 *   child process with piped stdio (`Deno.Command`, the companion brain's way,
 *   desktop/companion-brain.ts): stdout carries the JSON lines, stderr the diagnostics, the hub
 *   variables go in its environment. An `.exe` (`claude.exe`, `agy.exe`, `codex.exe`) is started
 *   directly. A batch file (npm's `claude.cmd`, `codex.cmd`) only cmd.exe can run: it is started
 *   as `cmd.exe` with the command line lib/shells/windows.ts `batchCommandLine` builds (every
 *   argument quoted, `%` defused, BatBadBut-safe) and passed raw (`windowsRawArguments`), so the
 *   runtime adds no quoting of its own. A batch argument cannot hold a line break (cmd.exe ends
 *   the command there): Claude Code's multi-line system prompt then goes in a file
 *   (`--append-system-prompt-file`, {@linkcode needsPromptFile}).
 *
 * Pure: the OS and the environment come in, so every branch runs in the unit tests of any OS.
 *
 * @module
 */

import {
  batchCommandLine,
  isBatchFile,
  isWinAbsolute,
  winBaseName,
  type WinEnvGet,
  winJoin,
  winProgramName,
} from "../shells/windows.ts";
import {
  claudeAgentArgv,
  type ClaudeAgentConfig,
  claudeAgentFlags,
  FORWARD_SUBAGENT_TEXT,
} from "./claude-stream.ts";
import { codexAgentArgv, type CodexAgentConfig } from "./codex-app-server.ts";
import { acpAgentArgv, type AcpAgentConfig } from "./acp.ts";

/** How one CLI process is started. */
export type AgentLaunch =
  /** A hidden PTY running `program` (the bash wrapper), which prints the ready line. */
  | { kind: "pty"; program: string; args: string[] }
  /**
   * A child process with piped stdio: `program` with `args`, `env` added to the app's
   * environment. `rawArguments`: `args` is one ready-made command line (cmd.exe's), passed to
   * `CreateProcessW` as written.
   */
  | {
    kind: "piped";
    /** The CLI's own file (its folder goes on `PATH`: an npm shim finds `node` next to it). */
    file: string;
    program: string;
    args: string[];
    env: Record<string, string>;
    rawArguments: boolean;
  };

/** cmd.exe's path: `%ComSpec%` when it is an absolute `cmd.exe`, else System32's. */
export function cmdExe(get: WinEnvGet): string {
  const comSpec = get("ComSpec");
  if (comSpec && isWinAbsolute(comSpec) && /[\\/]cmd\.exe$/i.test(comSpec)) {
    return comSpec;
  }
  const root = get("SystemRoot") || get("windir") || "C:\\Windows";
  return winJoin(root, "System32\\cmd.exe");
}

/**
 * The piped launch of `file` (an executable found through `PATHEXT`) with `args` on Windows: an
 * `.exe` / `.com` directly; a `.cmd` / `.bat` through cmd.exe with {@linkcode batchCommandLine}.
 *
 * @throws TypeError for a batch file argument that cannot be escaped (a line break, NUL).
 */
export function pipedLaunch(
  file: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  get: WinEnvGet,
): Extract<AgentLaunch, { kind: "piped" }> {
  if (isBatchFile(file)) {
    return {
      kind: "piped",
      file,
      program: cmdExe(get),
      args: [batchCommandLine(file, args)],
      env: { ...env },
      rawArguments: true,
    };
  }
  return {
    kind: "piped",
    file,
    program: file,
    args: [...args],
    env: { ...env },
    rawArguments: false,
  };
}

/**
 * The launch of a CLI on `os` (`Deno.build.os`): the PTY wrapper `pty()` builds off Windows; on
 * Windows the piped process of `file` with `args` and the tile's `env`.
 */
function agentLaunch(
  os: string,
  pty: () => { program: string; args: string[] },
  file: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  get: WinEnvGet,
): AgentLaunch {
  if (os !== "windows") return { kind: "pty", ...pty() };
  return pipedLaunch(file, args, env, get);
}

/**
 * How an agent tile's Claude Code starts on `os`: the PTY wrapper (`claudeAgentArgv`) off
 * Windows; on Windows Claude Code itself with piped stdio, the tile's hub variables and
 * `CLAUDE_CODE_FORWARD_SUBAGENT_TEXT` in its environment.
 */
export function claudeAgentLaunch(
  cfg: ClaudeAgentConfig,
  os: string,
  get: WinEnvGet,
): AgentLaunch {
  return agentLaunch(
    os,
    () => claudeAgentArgv(cfg),
    cfg.claude,
    claudeAgentFlags(cfg),
    { ...cfg.env, [FORWARD_SUBAGENT_TEXT]: "1" },
    get,
  );
}

/**
 * How `codex app-server` starts on `os`: the PTY wrapper (`codexAgentArgv`) off Windows; on
 * Windows `codex.exe`, or npm's `codex.cmd` through cmd.exe, with piped stdio.
 */
export function codexAgentLaunch(
  cfg: CodexAgentConfig,
  os: string,
  get: WinEnvGet,
): AgentLaunch {
  return agentLaunch(
    os,
    () => codexAgentArgv(cfg),
    cfg.codex,
    ["app-server", ...(cfg.extraArgs ?? [])],
    cfg.env,
    get,
  );
}

/**
 * How an ACP agent starts on `os`: the PTY wrapper (`acpAgentArgv`) off Windows; on Windows the
 * agent itself (`agy.exe`) with piped stdio.
 */
export function acpAgentLaunch(
  cfg: AcpAgentConfig,
  os: string,
  get: WinEnvGet,
): AgentLaunch {
  return agentLaunch(
    os,
    () => acpAgentArgv(cfg),
    cfg.program,
    cfg.args,
    cfg.env,
    get,
  );
}

/**
 * How the in-process agents' Bash tool (lib/agent/inference-agent.ts) runs `command` on Windows in
 * `shell`: Git Bash's `bash.exe` as a login shell (`-lc`), else PowerShell (`pwsh.exe`,
 * `powershell.exe`) without its profile, non-interactive.
 */
export function windowsCommandArgv(
  command: string,
  shell: string,
): { program: string; args: string[] } {
  const name = winProgramName(shell);
  if (name === "pwsh" || name === "powershell") {
    return {
      program: shell,
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    };
  }
  return { program: shell, args: ["-lc", command] };
}

/**
 * Whether Claude Code's system prompt must go in a file (`--append-system-prompt-file`) rather
 * than on the command line: on Windows, when `claude` is a batch file (npm's `claude.cmd`) and
 * the prompt has a line break, which cmd.exe cannot carry in an argument.
 */
export function needsPromptFile(
  os: string,
  claude: string,
  prompt: string | undefined,
): boolean {
  return os === "windows" && isBatchFile(claude) && !!prompt?.trim() &&
    (/[\r\n]/.test(prompt) || prompt.length > PROMPT_ARG_MAX);
}

/**
 * The longest system prompt given to a batch-file `claude` as an argument: cmd.exe stops at 8191
 * characters for its whole command line ("The command line is too long."), which also holds the
 * script's path and every other argument, so a long one-line prompt goes in the file too.
 */
const PROMPT_ARG_MAX = 2000;

/**
 * Why a batch file (npm's `claude.cmd`) cannot start in `cwd`, or `undefined`: cmd.exe cannot
 * stand in a UNC folder (`\\server\share`, `\\wsl.localhost\<distro>\…`). It says "UNC paths are
 * not supported. Defaulting to Windows directory." and the agent would work in `C:\Windows`.
 */
export function batchCwdProblem(
  file: string,
  cwd: string,
): string | undefined {
  if (!isBatchFile(file) || !/^[\\/]{2}[^\\/]/.test(cwd)) return undefined;
  return `${
    winBaseName(file)
  } cannot start in the network or WSL folder ${cwd}: ` +
    "cmd.exe cannot use it as its folder. Open the tile in a folder on a drive, or install " +
    "the agent's standalone .exe.";
}
