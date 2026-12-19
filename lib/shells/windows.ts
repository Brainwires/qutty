/**
 * Terminals on Windows, the pure parts (desktop/pty.ts and desktop/win-shells.ts do the probing):
 * Windows paths, how a program name becomes an executable file (`PATHEXT`), the command line a
 * batch file gets, each shell's arguments, WSL's distros and folders, Windows Terminal's
 * `settings.json`, and what the self-tests type into each kind of shell.
 *
 * Every function takes what it needs (an env reader, a text), so each branch runs in the unit
 * tests of any OS (tests/win_shells_test.ts).
 *
 * @module
 */

import { parse as parseJsonc } from "@std/jsonc";
import type { ShellInfo } from "../launcher.ts";

/** Reads one environment variable (undefined when unset). */
export type WinEnvGet = (name: string) => string | undefined;

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

/** Whether `p` is an absolute Windows path: a drive path (`C:\x`, `C:/x`) or a UNC one (`\\s\x`). */
export function isWinAbsolute(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p);
}

/** `p`'s last segment (either separator). */
export function winBaseName(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, "");
  return trimmed.slice(
    Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/")) + 1,
  ) || p;
}

/** `p`'s folder (either separator; a drive root keeps its separator: `C:\`). */
export function winDirName(p: string): string {
  const at = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  if (at < 0) return "";
  const dir = p.slice(0, at);
  return /^[A-Za-z]:$/.test(dir) ? `${dir}\\` : dir;
}

/** `dir\name` (no doubled separator). */
export function winJoin(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, "")}\\${name}`;
}

/** `text` with each `%NAME%` replaced by its value (an unset one is left as written). */
export function expandWinEnv(text: string, get: WinEnvGet): string {
  return text.replace(/%([^%]+)%/g, (all, name: string) => get(name) ?? all);
}

// ---------------------------------------------------------------------------------------------
// Programs: PATHEXT
// ---------------------------------------------------------------------------------------------

/**
 * The extensions `CreateProcessW` can start (through cmd.exe for a batch file). `PATHEXT` also
 * lists scripts (`.JS`, `.VBS`, `.MSC`) that only the shell's file associations run.
 */
const SPAWNABLE_EXTS: readonly string[] = [".com", ".exe", ".bat", ".cmd"];

/**
 * The extensions a program name is tried with, in `PATHEXT`'s order, lower-cased, and only the
 * ones a process can be started from ({@linkcode SPAWNABLE_EXTS}). All four without a usable
 * `PATHEXT`.
 */
export function pathExts(pathext: string | undefined): string[] {
  const listed = (pathext ?? "").split(";").map((e) => e.trim().toLowerCase())
    .filter((e, i, all) => SPAWNABLE_EXTS.includes(e) && all.indexOf(e) === i);
  return listed.length > 0 ? listed : [...SPAWNABLE_EXTS];
}

/** Whether `path` ends in one of `exts` (ignoring case). */
export function hasPathExt(path: string, exts: readonly string[]): boolean {
  const lower = path.toLowerCase();
  return exts.some((e) => lower.endsWith(e) && lower.length > e.length);
}

/**
 * The files `program` may be, in the order to try them: an absolute path (drive or UNC) as given
 * when it has one of `exts`, else with each of them added; a bare name in each of `dirs` the same
 * way. Empty for anything else: a relative path, a drive-relative one (`C:tool`), a rooted one
 * without a drive (`\tool`) — what they are relative to is unclear.
 */
export function programCandidates(
  program: string,
  dirs: readonly string[],
  exts: readonly string[],
): string[] {
  const names = (p: string) =>
    hasPathExt(p, exts) ? [p] : exts.map((e) => `${p}${e}`);
  if (isWinAbsolute(program)) return names(program);
  if (program === "" || /[\\/:]/.test(program)) return [];
  return dirs.flatMap((d) => names(winJoin(d, program)));
}

/**
 * System folders searched after `PATH` (an app started from a shortcut can have a short one):
 * System32, the Windows folder, Windows PowerShell's and OpenSSH's.
 */
export function winSystemDirs(get: WinEnvGet): string[] {
  const root = get("SystemRoot") || get("windir") || "C:\\Windows";
  return [
    winJoin(root, "System32"),
    root,
    winJoin(root, "System32\\WindowsPowerShell\\v1.0"),
    winJoin(root, "System32\\OpenSSH"),
  ];
}

/**
 * Per-user folders where tools are installed on Windows, searched last: npm's globals
 * (`%APPDATA%\npm`, where `codex.cmd` and `gemini.cmd` land), the Claude Code installer's
 * `~\.local\bin`, bun, deno, cargo, volta, pnpm, WinGet's links and scoop's shims.
 */
export function winUserBinDirs(get: WinEnvGet): string[] {
  const home = get("USERPROFILE");
  const appData = get("APPDATA");
  const local = get("LOCALAPPDATA");
  return [
    ...(appData ? [winJoin(appData, "npm")] : []),
    ...(home
      ? [
        ".local\\bin",
        ".claude\\local",
        ".bun\\bin",
        ".denext\\bin",
        ".deno\\bin",
        ".cargo\\bin",
        ".volta\\bin",
        "scoop\\shims",
        "bin",
      ].map((d) => winJoin(home, d))
      : []),
    ...(local
      ? [winJoin(local, "pnpm"), winJoin(local, "Microsoft\\WinGet\\Links")]
      : []),
  ];
}

// ---------------------------------------------------------------------------------------------
// Batch files (`.cmd` / `.bat`: npm's shims)
// ---------------------------------------------------------------------------------------------

/** Whether `path` is a batch file, which only cmd.exe can run. */
export function isBatchFile(path: string): boolean {
  return /\.(cmd|bat)$/i.test(path);
}

/** One batch-file argument, escaped against cmd.exe's own parsing. */
function batchArg(arg: string): string {
  if (arg.includes("\0")) throw new TypeError("an argument contains NUL");
  // A line break would end the command line there.
  if (/[\r\n]/.test(arg)) {
    throw new TypeError("a batch file argument cannot contain a line break");
  }
  // Quoted: always (as the runtime does), so `&`, `|`, `<`, `>`, `^`, spaces and the rest are
  // text. Inside the quotes two things still act: `"` (doubled, with the backslashes before it
  // doubled for the program's own parser) and `%` (see below).
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      backslashes++;
    } else {
      if (ch === '"') {
        out += "\\".repeat(backslashes);
        out += '"';
      } else if (ch === "%") {
        // `%%cd:~,%` expands to nothing (a zero-length substring of %CD%) and leaves cmd.exe
        // past the `%`, so `%PATH%` in an argument is never expanded.
        out += "%%cd:~,";
      }
      backslashes = 0;
    }
    out += ch;
  }
  return `${out}${"\\".repeat(backslashes)}"`;
}

/**
 * The command line a batch file is started with, safe against "BatBadBut" (CVE-2024-24576: the C
 * runtime's quoting alone lets an argument such as `a&calc` or `"&calc` run a second command,
 * because cmd.exe parses the line by its own rules):
 *
 *     cmd.exe /e:ON /v:OFF /d /c ""<script>" "<arg>" …"
 *
 * `/d` skips AutoRun, `/v:OFF` keeps `!VAR!` literal, `/e:ON` is what the `%` escape needs; every
 * argument is quoted, `"` doubled, `%` defused; a line break or NUL in an argument, and a script
 * path with a `"` or a trailing `\`, are refused (they cannot be escaped).
 *
 * This is the line denext's Deno runtime builds itself when `Deno.openPty` is handed a `.cmd` /
 * `.bat` file (`batch_file_command_line`, Rust std's fixed algorithm): it has to, because only
 * the raw command line of `CreateProcessW` can carry it, and the runtime quotes every argument
 * it is given for the C runtime. So Qutty hands the runtime the batch file and its arguments as
 * they are, and uses this function to refuse beforehand what cannot be escaped, with a clear
 * error (desktop/pty.ts). The tests pin the escaping.
 *
 * @returns The arguments after `cmd.exe`, as one string.
 * @throws TypeError for a script path or an argument that cannot be escaped.
 */
export function batchCommandLine(
  script: string,
  args: readonly string[],
): string {
  if (
    script.includes('"') || script.endsWith("\\") || /[\r\n\0]/.test(script)
  ) {
    throw new TypeError(
      'a batch file path cannot contain `"` or a line break, or end with `\\`',
    );
  }
  const parts = [`"${script}"`, ...args.map(batchArg)];
  return `/e:ON /v:OFF /d /c "${parts.join(" ")}"`;
}

// ---------------------------------------------------------------------------------------------
// Shells: what each one is started with
// ---------------------------------------------------------------------------------------------

/** How a shell reads a typed line (the self-tests type different things into each). */
export type ShellFlavor = "posix" | "powershell" | "cmd";

/** A program's name without its folder and `.exe` / `.com`, lower-cased (`pwsh`). */
export function winProgramName(path: string): string {
  return winBaseName(path).toLowerCase().replace(/\.(exe|com)$/, "");
}

/** `wsl:<distro>`: how a WSL distro is named where a shell's path goes (the picker, a spawn). */
const WSL_PREFIX = "wsl:";
/** A WSL distro name Qutty passes on (what `wsl --import` accepts: letters, digits, `.`, `_`, `-`). */
const WSL_DISTRO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The shell "path" of WSL distro `distro` (`wsl:Ubuntu`), or `undefined` for a name not passed on. */
export function wslShellPath(distro: string): string | undefined {
  return WSL_DISTRO.test(distro) ? `${WSL_PREFIX}${distro}` : undefined;
}

/** The distro a shell "path" names (`wsl:Ubuntu` → `Ubuntu`), or `undefined` for a real path. */
export function wslDistroOf(shell: string): string | undefined {
  if (!shell.startsWith(WSL_PREFIX)) return undefined;
  const distro = shell.slice(WSL_PREFIX.length);
  return WSL_DISTRO.test(distro) ? distro : undefined;
}

/** How a shell reads a typed line, from its path (or `wsl:<distro>`). */
export function shellFlavor(shell: string): ShellFlavor {
  if (wslDistroOf(shell) !== undefined) return "posix";
  const name = winProgramName(shell);
  if (name === "pwsh" || name === "powershell") return "powershell";
  if (name === "cmd") return "cmd";
  return "posix";
}

/** The POSIX shells that take `--login -i` (Git Bash's `bin\bash.exe`, MSYS2, Cygwin). */
const LOGIN_SHELLS: readonly string[] = ["bash", "sh", "zsh", "fish", "dash"];

/**
 * The arguments shell `path` is started with on Windows (no blanket `-l`): `-NoLogo` for
 * PowerShell (both), none for cmd.exe, `--login -i` for Git Bash and the other POSIX shells
 * (their profile sets `PATH` up), and none for anything else, System32's `bash.exe` included
 * (WSL's old launcher, which takes Linux arguments for the distro, not its own).
 */
export function winShellArgs(
  path: string,
  opts?: { cmdInit?: string },
): string[] {
  const name = winProgramName(path);
  if (name === "pwsh" || name === "powershell") return ["-NoLogo"];
  if (name === "cmd") {
    return opts?.cmdInit ? ["/K", "call", opts.cmdInit] : [];
  }
  if (
    LOGIN_SHELLS.includes(name) &&
    !/[\\/]system32[\\/][^\\/]+$/i.test(path)
  ) return ["--login", "-i"];
  return [];
}

/**
 * The folder WSL distro `distro` starts in for the Windows folder `cwd`, as `wsl.exe --cd` takes
 * it (`~`: the Linux home; a path starting with `/`: a Linux path; else an absolute Windows path):
 *
 * - the distro's own files (`\\wsl.localhost\<distro>\home\me`, `\\wsl$\<distro>\…`) become the
 *   Linux path (`/home/me`);
 * - a drive path is cleaned up (`C:/Users/me` → `C:\Users\me`) and left for wsl.exe to translate,
 *   since where drives are mounted is the distro's setting (`/mnt/c` by default, `automount.root`
 *   in its `wsl.conf`);
 * - anything else (another distro's files, a network share, a relative path) is `~`: WSL cannot
 *   start there.
 */
export function wslCwd(cwd: string, distro: string): string {
  const unc = /^[\\/]{2}(wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i.exec(cwd);
  if (unc) {
    if (unc[2].toLowerCase() !== distro.toLowerCase()) return "~";
    const rest = unc[3].replace(/[\\/]+/g, "/").replace(/\/$/, "");
    return rest === "" ? "/" : rest;
  }
  if (/^[A-Za-z]:[\\/]/.test(cwd)) {
    const path = cwd.replace(/[\\/]+/g, "\\");
    // `C:\` keeps its separator; a longer path loses a trailing one.
    return path.length > 3 ? path.replace(/\\$/, "") : path;
  }
  return "~";
}

/** `wsl.exe`'s arguments for a login shell of `distro` in the Windows folder `cwd`. */
export function wslArgs(distro: string, cwd: string): string[] {
  return ["-d", distro, "--cd", wslCwd(cwd, distro)];
}

/**
 * The hub's variables a WSL tile passes into its distro (and back out to the Windows relay that
 * an agent there runs through interop): lib/hub/wsl.ts.
 */
export const WSL_HUB_ENV = [
  "QUTTY_HUB",
  "QUTTY_TILE_TOKEN",
  "QUTTY_TILE_ID",
] as const;

/**
 * `WSLENV` with `names` added (once each, kept in the order given, after what was there). WSL
 * copies a listed variable from Windows into the distro, and from a Linux process back into a
 * Windows program it starts. No flag: both ways (`/u` alone would keep them from reaching
 * `qutty-mcp.exe` started from inside the distro); none is a path, so none needs `/p`.
 */
export function wslEnvValue(
  existing: string | undefined,
  names: readonly string[],
): string {
  const parts = (existing ?? "").split(":").filter((p) => p !== "");
  const has = (name: string) =>
    parts.some((p) => p.split("/")[0].toLowerCase() === name.toLowerCase());
  for (const name of names) if (!has(name)) parts.push(name);
  return parts.join(":");
}

/** Distros that are an app's machinery, not somewhere to work (Windows Terminal hides them too). */
const WSL_HIDDEN = /^(docker-desktop|rancher-desktop)/i;

/** The distros to offer from a list of names: valid, visible, without repeats. */
export function wslDistros(names: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (
      WSL_DISTRO.test(name) && !WSL_HIDDEN.test(name) &&
      !out.some((o) => o.toLowerCase() === name.toLowerCase())
    ) out.push(name);
  }
  return out;
}

/**
 * The distro names in `wsl.exe -l -q`'s output (one per line). The text may be UTF-16 read as
 * bytes (without `WSL_UTF8=1`): NULs and a byte-order mark are dropped.
 */
export function parseWslList(text: string): string[] {
  // deno-lint-ignore no-control-regex
  return text.replace(/[\x00\ufeff]/g, "").split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l !== "");
}

// ---------------------------------------------------------------------------------------------
// Windows Terminal's settings.json
// ---------------------------------------------------------------------------------------------

/**
 * Where Windows Terminal keeps `settings.json` under `%LOCALAPPDATA%`, in the order tried: the
 * Store package, the unpackaged install (scoop, a portable zip), the Preview package.
 */
export function wtSettingsPaths(localAppData: string): string[] {
  return [
    "Packages\\Microsoft.WindowsTerminal_8wekyb3d8bbwe\\LocalState\\settings.json",
    "Microsoft\\Windows Terminal\\settings.json",
    "Packages\\Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe\\LocalState\\settings.json",
  ].map((p) => winJoin(localAppData, p));
}

/** What a Windows Terminal profile starts, as far as Qutty can start it too. */
export type WtTarget =
  /** A program: an absolute path, or a name to look up (`cmd.exe`, `pwsh`). */
  | { kind: "program"; program: string }
  /** A WSL distro. */
  | { kind: "wsl"; distro: string }
  /** Git for Windows' Git Bash (its profile comes from Git's own fragment file). */
  | { kind: "gitBash" };

/** One usable profile of Windows Terminal's settings. */
export interface WtShell {
  /** The profile's name, as the user sees it in Windows Terminal. */
  name: string;
  target: WtTarget;
  /** Whether it is `defaultProfile`. */
  isDefault: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The program a profile's `commandline` starts (its first word) and the words after it. A quoted
 * program is taken as quoted; an unquoted one runs to the first `.exe` / `.com` / `.cmd` / `.bat`
 * that ends a word (so `C:\Program Files\PowerShell\7\pwsh.exe -NoLogo` works unquoted, as it
 * does in Windows Terminal), else to the first blank.
 */
export function splitCommandLine(
  commandline: string,
): { program: string; rest: string } {
  const line = commandline.trim();
  const quoted = /^"([^"]*)"(.*)$/s.exec(line);
  if (quoted) return { program: quoted[1], rest: quoted[2].trim() };
  const withExt = /^(.*?\.(?:exe|com|cmd|bat))(?:\s+(.*))?$/is.exec(line);
  if (withExt) return { program: withExt[1], rest: (withExt[2] ?? "").trim() };
  const blank = line.search(/\s/);
  return blank < 0
    ? { program: line, rest: "" }
    : { program: line.slice(0, blank), rest: line.slice(blank).trim() };
}

/** What one profile starts, or `undefined` for one Qutty does not offer. */
function wtTarget(
  profile: Record<string, unknown>,
  get: WinEnvGet,
): WtTarget | undefined {
  const source = typeof profile.source === "string" ? profile.source : "";
  const name = typeof profile.name === "string" ? profile.name : "";
  const commandline = typeof profile.commandline === "string"
    ? expandWinEnv(profile.commandline, get).trim()
    : "";
  // Generated profiles carry no command line: Windows Terminal makes it up from the source, or
  // takes it from a fragment file the program installed (only a stub is in settings.json). WSL's
  // own fragments (WSL 2.x) say `Microsoft.WSL`, the older generator `Windows.Terminal.Wsl`; Git
  // for Windows' says `Git`.
  if (
    (source === "Windows.Terminal.Wsl" || source === "Microsoft.WSL") &&
    commandline === ""
  ) {
    return WSL_DISTRO.test(name) ? { kind: "wsl", distro: name } : undefined;
  }
  if (source === "Git" && commandline === "") return { kind: "gitBash" };
  if (source === "Windows.Terminal.PowershellCore" && commandline === "") {
    return { kind: "program", program: "pwsh" };
  }
  if (commandline === "") {
    // No source either: Windows Terminal's own default, cmd.exe. Any other generated profile
    // (Azure Cloud Shell, a Visual Studio prompt, an SSH host) is not a local shell to offer.
    return source === "" ? { kind: "program", program: "cmd.exe" } : undefined;
  }
  const { program, rest } = splitCommandLine(commandline);
  if (program === "") return undefined;
  if (winProgramName(program) === "wsl") {
    const distro = /(?:^|\s)(?:-d|--distribution)\s+("?)([^\s"]+)\1/.exec(rest)
      ?.[2];
    return distro !== undefined && WSL_DISTRO.test(distro)
      ? { kind: "wsl", distro }
      : undefined;
  }
  return { kind: "program", program };
}

/**
 * The profiles of a Windows Terminal `settings.json` (JSON with comments) that Qutty can start,
 * in the file's order, hidden ones left out, `defaultProfile` (a profile's `guid`, or its name)
 * marked. `get` expands `%VARS%` in command lines. Empty for a file that is not settings.
 */
export function parseWtSettings(text: string, get: WinEnvGet): WtShell[] {
  let root: unknown;
  try {
    root = parseJsonc(text);
  } catch {
    return [];
  }
  if (!isRecord(root)) return [];
  // `profiles` is `{ defaults, list }`, or (older files) the list itself.
  const list = Array.isArray(root.profiles)
    ? root.profiles
    : isRecord(root.profiles) && Array.isArray(root.profiles.list)
    ? root.profiles.list
    : [];
  const wanted = typeof root.defaultProfile === "string"
    ? root.defaultProfile.toLowerCase()
    : undefined;
  const out: WtShell[] = [];
  for (const p of list) {
    if (!isRecord(p) || p.hidden === true) continue;
    const target = wtTarget(p, get);
    if (!target) continue;
    const name = typeof p.name === "string" && p.name.trim() !== ""
      ? p.name.trim()
      : target.kind === "wsl"
      ? target.distro
      : target.kind === "gitBash"
      ? "Git Bash"
      : winProgramName(target.program);
    const guid = typeof p.guid === "string" ? p.guid.toLowerCase() : undefined;
    out.push({
      name,
      target,
      isDefault: wanted !== undefined &&
        (guid === wanted || name.toLowerCase() === wanted) &&
        !out.some((o) => o.isDefault),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The picker's list
// ---------------------------------------------------------------------------------------------

/** A shell found on this machine: where it is (or `wsl:<distro>`) and what to call it. */
export interface FoundShell {
  path: string;
  label: string;
  /** Windows Terminal's `defaultProfile`. */
  isDefault?: boolean;
}

/**
 * The picker's shells from what was found: Windows Terminal's profiles first (the user's own
 * list and order), then the probed ones it lacks; one entry per file (paths compare without
 * case). The default is Windows Terminal's `defaultProfile`, else the first probed shell
 * (PowerShell 7, then Windows PowerShell, then cmd.exe), else the first of all; it comes first,
 * the rest keep their order.
 */
export function buildWindowsShells(
  fromTerminal: readonly FoundShell[],
  probed: readonly FoundShell[],
): ShellInfo[] {
  const key = (s: FoundShell) => s.path.replaceAll("/", "\\").toLowerCase();
  const all: FoundShell[] = [];
  for (const s of [...fromTerminal, ...probed]) {
    if (!all.some((a) => key(a) === key(s))) all.push(s);
  }
  const firstProbed = probed[0];
  const chosen = all.find((s) => s.isDefault) ??
    (firstProbed ? all.find((a) => key(a) === key(firstProbed)) : undefined) ??
    all[0];
  return [
    ...(chosen ? [chosen] : []),
    ...all.filter((s) => s !== chosen),
  ].map((s) => ({
    path: s.path,
    label: s.label,
    isDefault: s === chosen,
  }));
}

/** What the picker calls a probed shell (Windows Terminal's profiles keep their own names). */
export function winShellLabel(path: string): string {
  const distro = wslDistroOf(path);
  if (distro !== undefined) return `${distro} (WSL)`;
  const name = winProgramName(path);
  if (name === "pwsh") return "PowerShell";
  if (name === "powershell") return "Windows PowerShell";
  if (name === "cmd") return "Command Prompt";
  if (name === "bash" && /[\\/]git[\\/]/i.test(path)) return "Git Bash";
  return name;
}

// ---------------------------------------------------------------------------------------------
// What the self-tests type
// ---------------------------------------------------------------------------------------------

/**
 * A line that makes a shell of `flavor` print `<prefix><a*b>` (`QUTTY_PTY_42`). The line itself
 * never contains the answer, so finding it in the output proves the shell computed it.
 */
export function computeLine(
  flavor: ShellFlavor,
  prefix: string,
  a: number,
  b: number,
): string {
  if (flavor === "powershell") return `echo "${prefix}$(${a}*${b})"`;
  // At the prompt cmd.exe expands `%QX%` when it reads the line, before `set` runs; `call` reads
  // it a second time, after.
  if (flavor === "cmd") {
    return `set /a QX=${a}*${b} >nul&call echo ${prefix}%QX%`;
  }
  return `echo ${prefix}$((${a}*${b}))`;
}

/** A line that waits `seconds` in a shell of `flavor`, to put before another with {@linkcode joinLines}. */
export function sleepLine(flavor: ShellFlavor, seconds: number): string {
  if (flavor === "powershell") return `Start-Sleep ${seconds}`;
  // cmd.exe has no sleep that works without a console's input; a ping per second does.
  if (flavor === "cmd") return `ping -n ${seconds + 1} 127.0.0.1>nul`;
  return `sleep ${seconds}`;
}

/** Two commands on one line, the second after the first. */
export function joinLines(
  flavor: ShellFlavor,
  first: string,
  second: string,
): string {
  return `${first}${flavor === "cmd" ? "&" : "; "}${second}`;
}

/** A line that sets environment variable `name` to `value` (letters and digits) in the shell. */
export function setVarLine(
  flavor: ShellFlavor,
  name: string,
  value: string,
): string {
  if (flavor === "powershell") return `$env:${name}='${value}'`;
  if (flavor === "cmd") return `set ${name}=${value}`;
  return `export ${name}=${value}`;
}

/**
 * A line that prints `prefix`, then the value of variable `name` in angle brackets (`QP<…>`). The
 * line itself holds the variable's name, never its value.
 */
export function printVarLine(
  flavor: ShellFlavor,
  prefix: string,
  name: string,
): string {
  if (flavor === "powershell") return `echo "${prefix}<$env:${name}>"`;
  if (flavor === "cmd") return `echo ${prefix}^<%${name}%^>`;
  return `printf '${prefix}<%s>\\n' "$${name}"`;
}
