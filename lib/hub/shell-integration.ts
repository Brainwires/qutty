/**
 * Settings → Agent integration, the shell rows: the one-line opt-in that loads the shell agent's
 * plugin (`~/.qutty/shell/qutty.zsh` / `qutty.bash`, installed by Qutty at every start) from the
 * user's `~/.zshrc` / `~/.bashrc`, between marker comments, only inside a Qutty tile.
 *
 * The same rules as the agent configs (lib/hub/integration.ts): everything else in the file is
 * kept byte for byte; Install is idempotent; Uninstall removes exactly the block (and the newline
 * or file Qutty added: recorded in `~/.qutty/shell-integration.json`), so install + uninstall
 * gives back the original bytes; the first change copies the file to `<file>.qutty-backup`; a
 * symlinked file (a dotfiles repo) is edited at its target.
 *
 * Bash: Qutty starts shells as login shells, and a login bash reads `~/.bash_profile` instead of
 * `~/.bashrc`, so the block also goes into `~/.bash_profile` when that file exists (the plugin
 * loads once even when both run).
 *
 * Windows: the bash row is Git Bash's (`%USERPROFILE%\.bashrc`, the plugin's path written with
 * forward slashes, which MSYS reads); the PowerShell row puts a dot-source of
 * `~\.qutty\shell\qutty.ps1` (resources/shell/qutty.ps1) into each PowerShell's `$PROFILE`
 * (Windows PowerShell 5.1's and PowerShell 7's, the files the caller names), never silently; zsh
 * and Command Prompt have rows that say why they cannot have it. A file that is not UTF-8 (a
 * UTF-16 profile, as Windows PowerShell's `Out-File` writes) is refused, not rewritten; a UTF-8
 * byte-order mark is kept when the caller's {@linkcode ConfigFs} hands it over.
 *
 * @module
 */

import type { ConfigFs } from "./integration.ts";
import { type HubPaths, isWindowsHub, shellQuote } from "./launch.ts";
import { isWindowsAbsolute, joinLike, toSlashes } from "../os-path.ts";
import type { IntegrationStatus, ShellTarget } from "./protocol.ts";

/** The shell agent's files under `~/.qutty`. */
export interface ShellAgentPaths {
  /** `~/.qutty/bin/qutty-agent` */
  agent: string;
  /** `~/.qutty/shell` */
  dir: string;
  zsh: string;
  bash: string;
  /** `~/.qutty/shell/qutty.ps1` */
  powershell: string;
  /** `~/.qutty/shell/qutty.cmd` */
  cmd: string;
  /** `~/.qutty/shell/cmd-autorun.cmd` (opt-in init loaded by Qutty's cmd.exe tiles). */
  cmdAutorun: string;
  /** What Install created (`~/.qutty/shell-integration.json`). */
  state: string;
}

export function shellAgentPaths(paths: HubPaths): ShellAgentPaths {
  const dir = joinLike(paths.dir, "shell");
  return {
    agent: joinLike(paths.bin, "qutty-agent"),
    dir,
    zsh: joinLike(dir, "qutty.zsh"),
    bash: joinLike(dir, "qutty.bash"),
    powershell: joinLike(dir, "qutty.ps1"),
    cmd: joinLike(dir, "qutty.cmd"),
    cmdAutorun: joinLike(dir, "cmd-autorun.cmd"),
    state: joinLike(paths.dir, "shell-integration.json"),
  };
}

export const isShellTarget = (t: string): t is ShellTarget =>
  t === "zsh" || t === "bash" || t === "powershell" || t === "cmd";

const BEGIN =
  "# >>> qutty shell agent (Settings → Agent integration; Uninstall removes this block) >>>";
/** The PowerShell profile's: ASCII (Windows PowerShell reads a profile without a BOM as ANSI). */
const BEGIN_PS =
  "# >>> qutty shell agent (Settings > Agent integration; Uninstall removes this block) >>>";
const END = "# <<< qutty shell agent <<<";
/** The Command Prompt init file's markers: ASCII batch comments. */
const BEGIN_CMD =
  "rem >>> qutty shell agent (Settings > Agent integration; Uninstall removes this block) >>>";
const END_CMD = "rem <<< qutty shell agent <<<";

/** The block's body: source the plugin, only inside a Qutty tile. */
export function shellRcLine(plugin: string): string {
  const p = shellQuote(plugin);
  return `if [ -n "\${QUTTY_SOCK-}\${QUTTY_HUB-}" ] && [ -r ${p} ]; then . ${p}; fi`;
}

/**
 * The PowerShell profile's line: dot-source qutty.ps1, only inside a Qutty tile. Under the home
 * folder the path is spelled from `$env:USERPROFILE`, so the profile stays ASCII whatever the
 * user's name is; elsewhere it is a literal string.
 */
export function powershellProfileLine(plugin: string, home: string): string {
  const path = plugin.startsWith(`${home}\\`)
    ? `"$env:USERPROFILE${plugin.slice(home.length).replace(/[`$"]/g, "`$&")}"`
    : `'${plugin.replace(/'/g, "''")}'`;
  return `if (($env:QUTTY_SOCK -or $env:QUTTY_HUB) -and (Test-Path -LiteralPath ${path})) { . ${path} }`;
}

/**
 * The Command Prompt init line: register the doskey `,` macro inside a Qutty tile only.
 * Spelled with `%USERPROFILE%` when under the home folder so the batch file stays ASCII.
 */
export function cmdAutorunLine(plugin: string, home: string): string {
  const path = plugin.startsWith(`${home}\\`)
    ? `%USERPROFILE%${plugin.slice(home.length)}`
    : plugin;
  return `@if defined QUTTY_HUB if exist "${path}" call "${path}" --init`;
}

/** The markers and the line of `target`'s block. */
function blockParts(
  target: ShellTarget,
  sp: ShellAgentPaths,
  home: string,
): { begin: string; end: string; line: string } {
  if (target === "powershell") {
    return {
      begin: BEGIN_PS,
      end: END,
      line: powershellProfileLine(sp.powershell, home),
    };
  }
  if (target === "cmd") {
    return {
      begin: BEGIN_CMD,
      end: END_CMD,
      line: cmdAutorunLine(sp.cmd, home),
    };
  }
  const plugin = target === "zsh" ? sp.zsh : sp.bash;
  // Git Bash reads `C:/Users/...`; a backslash path would need MSYS's conversion.
  return {
    begin: BEGIN,
    end: END,
    line: shellRcLine(isWindowsAbsolute(plugin) ? toSlashes(plugin) : plugin),
  };
}

const blockText = (b: { begin: string; end: string; line: string }) =>
  `${b.begin}\n${b.line}\n${b.end}\n`;

/**
 * Where the block is: from its BEGIN line (any spelling) to after END's line break. Its lines
 * may end in CRLF: a profile an editor or git (`core.autocrlf`) turned to Windows line ends still
 * shows as installed, and Install and Uninstall still find the block (before, they added a second
 * one and could remove neither).
 */
function findBlock(text: string): { start: number; end: number } | undefined {
  for (
    const [begin, endMarker] of [
      [BEGIN, END],
      [BEGIN_PS, END],
      [BEGIN_CMD, END_CMD],
    ] as const
  ) {
    let start = -1;
    for (const nl of ["\n", "\r\n"]) {
      if (text.startsWith(`${begin}${nl}`)) start = 0;
      else if (text.startsWith(`\uFEFF${begin}${nl}`)) start = 1;
      else {
        const i = text.indexOf(`\n${begin}${nl}`);
        if (i >= 0) start = i + 1;
      }
      if (start >= 0) break;
    }
    if (start < 0) continue;
    const e = text.indexOf(`\n${endMarker}`, start);
    if (e < 0) return undefined;
    const after = e + 1 + endMarker.length;
    const nl = text.startsWith("\r\n", after)
      ? 2
      : text[after] === "\n"
      ? 1
      : 0;
    return { start, end: after + nl };
  }
  return undefined;
}

/** What Install did to one rc file. */
interface RcState {
  /** The file did not exist. */
  created?: boolean;
  /** A newline was added before the block (the file did not end with one). */
  newline?: boolean;
  /** A blank line was added before the block. */
  blank?: boolean;
}

type ShellState = Record<string, RcState>;

/** `text` with the block added (or refreshed in place). */
function withBlock(
  text: string | undefined,
  block: string,
  st: RcState,
): string {
  if (text === undefined) {
    st.created = true;
    return block;
  }
  const found = findBlock(text);
  if (found) return text.slice(0, found.start) + block + text.slice(found.end);
  st.newline = text.length > 0 && !text.endsWith("\n");
  st.blank = text.length > 0;
  return text + (st.newline ? "\n" : "") + (st.blank ? "\n" : "") + block;
}

/** `text` without the block (`undefined`: remove the file Qutty created). */
function withoutBlock(text: string, st: RcState): string | undefined {
  const found = findBlock(text);
  if (!found) return text;
  let start = found.start;
  if (found.end === text.length) {
    if (st.blank && text.slice(start - 1, start) === "\n") start--;
    if (st.newline && text.slice(start - 1, start) === "\n") start--;
  }
  const out = text.slice(0, start) + text.slice(found.end);
  return out === "" && st.created ? undefined : out;
}

/** What the rows need beyond the home folder. */
export interface ShellRcOptions {
  /**
   * Windows: the `$PROFILE` files (CurrentUserCurrentHost) of the PowerShells on this PC,
   * Windows PowerShell 5.1's first (`Documents\WindowsPowerShell\...`), then PowerShell 7's.
   */
  powershellProfiles?: readonly string[];
}

/**
 * The `$PROFILE` files of Windows PowerShell 5.1 and (when it is installed) PowerShell 7 under
 * the Documents folder `documents` (the user's, which OneDrive may have moved).
 */
export function powershellProfilePaths(
  documents: string,
  pwsh: boolean,
): string[] {
  const file = "Microsoft.PowerShell_profile.ps1";
  return [
    joinLike(documents, "WindowsPowerShell", file),
    ...(pwsh ? [joinLike(documents, "PowerShell", file)] : []),
  ];
}

/**
 * The rc files of a target: `~/.zshrc`; `~/.bashrc` (+ `~/.bash_profile` when it exists); the
 * PowerShell profiles; `~/.qutty/shell/cmd-autorun.cmd` for Command Prompt.
 */
async function rcFiles(
  fs: ConfigFs,
  home: string,
  sp: ShellAgentPaths,
  target: ShellTarget,
  opts: ShellRcOptions,
): Promise<string[]> {
  if (target === "powershell") return [...(opts.powershellProfiles ?? [])];
  if (target === "cmd") return [sp.cmdAutorun];
  if (target === "zsh") return [joinLike(home, ".zshrc")];
  const profile = joinLike(home, ".bash_profile");
  const hasProfile = await fs.read(await fs.realPath(profile)) !== undefined;
  return [joinLike(home, ".bashrc"), ...(hasProfile ? [profile] : [])];
}

async function readState(fs: ConfigFs, path: string): Promise<ShellState> {
  try {
    const v = JSON.parse(await fs.read(path) ?? "{}");
    return typeof v === "object" && v !== null && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Change one file: backup first, keep its mode, follow a symlink, remove on `undefined`. */
async function change(
  fs: ConfigFs,
  path: string,
  fn: (text: string | undefined) => string | undefined,
): Promise<void> {
  const real = await fs.realPath(path);
  const text = await fs.read(real);
  if (text?.includes("\0")) {
    throw new Error(
      `${path} is not UTF-8 text (UTF-16?); add the line Install shows by hand`,
    );
  }
  const next = fn(text);
  if (next === text) return;
  const mode = await fs.mode(real) ?? 0o644;
  const backup = `${real}.qutty-backup`;
  if (text !== undefined && await fs.read(backup) === undefined) {
    await fs.write(backup, text, mode);
  }
  if (next === undefined) await fs.remove(real);
  else await fs.write(real, next, mode);
}

/** Apply `edit` to each of the target's rc files, keeping what it records in the state file. */
async function editRcFiles(
  fs: ConfigFs,
  home: string,
  paths: HubPaths,
  target: ShellTarget,
  edit: (
    text: string | undefined,
    block: string,
    st: RcState,
  ) => string | undefined,
  keep: boolean,
  opts: ShellRcOptions,
): Promise<void> {
  const sp = shellAgentPaths(paths);
  const state = await readState(fs, sp.state);
  const block = blockText(blockParts(target, sp, home));
  for (const file of await rcFiles(fs, home, sp, target, opts)) {
    const st: RcState = state[file] ?? {};
    await change(fs, file, (t) => edit(t, block, st));
    if (keep) state[file] = st;
    else delete state[file];
  }
  await fs.write(sp.state, JSON.stringify(state, null, 2) + "\n", 0o644);
}

/** Add the opt-in to the target's rc file(s) (idempotent). */
export function installShellRc(
  fs: ConfigFs,
  home: string,
  paths: HubPaths,
  target: ShellTarget,
  opts: ShellRcOptions = {},
): Promise<void> {
  return editRcFiles(fs, home, paths, target, withBlock, true, opts);
}

/** Remove exactly the opt-in from the target's rc file(s). */
export function uninstallShellRc(
  fs: ConfigFs,
  home: string,
  paths: HubPaths,
  target: ShellTarget,
  opts: ShellRcOptions = {},
): Promise<void> {
  return editRcFiles(
    fs,
    home,
    paths,
    target,
    (t, _block, st) => t === undefined ? t : withoutBlock(t, st),
    false,
    opts,
  );
}

/** Why `target` has no shell agent with `paths` (`undefined`: it can be installed). */
export function shellUnavailable(
  paths: HubPaths,
  target: ShellTarget,
): string | undefined {
  if (!isWindowsHub(paths)) {
    return target === "powershell" || target === "cmd"
      ? "The PowerShell and Command Prompt rows are for Windows."
      : undefined;
  }
  if (target === "zsh") {
    return "zsh is not a Windows shell. In Git Bash use the bash row, and in PowerShell the " +
      "PowerShell row.";
  }
  return undefined;
}

const ROW_LABELS: Record<ShellTarget, string> = {
  zsh: "Shell agent (zsh)",
  bash: "Shell agent (bash)",
  powershell: "Shell agent (PowerShell)",
  cmd: "Shell agent (Command Prompt)",
};

const NOTE =
  "In a Qutty tile, a line starting with “, ” goes to the model; the proposed command lands " +
  "in your prompt, never run for you. Open a new tile after installing.";

/** Command Prompt's note: loaded only inside Qutty's cmd.exe tiles (never alters global AutoRun). */
const NOTE_CMD =
  `${NOTE} Qutty loads this init script only in Command Prompt tiles opened by Qutty ` +
  "(leaving Windows' global cmd.exe AutoRun untouched).";
const NOTE_PS =
  `${NOTE} A profile runs only under an execution policy that allows local ` +
  "scripts; Windows PowerShell's default on Windows 10 and 11 is Restricted " +
  "(Set-ExecutionPolicy -Scope CurrentUser RemoteSigned changes it). Windows PowerShell 5.1 " +
  "and PowerShell 7 each have a profile: Install writes both.";

/**
 * The panel's rows: zsh and bash; on Windows zsh (unavailable), Git Bash, PowerShell and Command
 * Prompt (unavailable). Installed or not, and exactly what Install adds.
 */
export async function shellRcStatus(
  fs: ConfigFs,
  home: string,
  paths: HubPaths,
  opts: ShellRcOptions = {},
): Promise<IntegrationStatus[]> {
  const sp = shellAgentPaths(paths);
  const windows = isWindowsHub(paths);
  const tilde = (p: string) =>
    p.startsWith(`${home}/`) || p.startsWith(`${home}\\`)
      ? `~${toSlashes(p.slice(home.length))}`
      : p;
  const rows: IntegrationStatus[] = [];
  const targets: readonly ShellTarget[] = windows
    ? ["zsh", "bash", "powershell", "cmd"]
    : ["zsh", "bash"];
  for (const target of targets) {
    const unavailable = shellUnavailable(paths, target);
    const label = windows && target === "bash"
      ? "Shell agent (Git Bash)"
      : ROW_LABELS[target];
    if (unavailable) {
      rows.push({ target, label, installed: false, unavailable, changes: [] });
      continue;
    }
    const files = await rcFiles(fs, home, sp, target, opts);
    const present = await Promise.all(
      files.map(async (f) => {
        const text = await fs.read(await fs.realPath(f));
        return text !== undefined && findBlock(text) !== undefined;
      }),
    );
    const installed = files.length > 0 && present.every(Boolean);
    const block = blockText(blockParts(target, sp, home));
    rows.push({
      target,
      label,
      installed,
      note: !installed && present.some(Boolean)
        ? "Partly installed: Install completes it."
        : target === "powershell"
        ? NOTE_PS
        : target === "cmd"
        ? NOTE_CMD
        : NOTE,
      changes: files.map((f) => ({ path: tilde(f), adds: block })),
    });
  }
  return rows;
}
