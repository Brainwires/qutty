// Terminals on Windows, the parts every OS can check (lib/shells/windows.ts, desktop/win-shells.ts):
// `PATHEXT` resolution on drive and UNC paths, the batch-file command line (BatBadBut), each
// shell's arguments, WSL's folder conversion, Windows Terminal's settings.json (fixture files),
// shell detection over fake files and a fake registry, and the self-tests' lines. The real
// ConPTY, registry and pipe are in tests/pty_windows_test.ts and tests/ptyd_pipe_test.ts.
//
// Run: deno task test

import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  batchCommandLine,
  buildWindowsShells,
  computeLine,
  expandWinEnv,
  hasPathExt,
  isBatchFile,
  isWinAbsolute,
  joinLines,
  parseWslList,
  parseWtSettings,
  pathExts,
  printVarLine,
  programCandidates,
  setVarLine,
  shellFlavor,
  sleepLine,
  splitCommandLine,
  winBaseName,
  winDirName,
  winJoin,
  winProgramName,
  winShellArgs,
  winShellLabel,
  winSystemDirs,
  winUserBinDirs,
  wslArgs,
  wslCwd,
  wslDistroOf,
  wslDistros,
  wslShellPath,
  wtSettingsPaths,
} from "../lib/shells/windows.ts";
import { findWindowsShells, type WinShellDeps } from "../desktop/win-shells.ts";

/** An env reader over `vars`, names compared without case (as Windows does). */
function envOf(vars: Record<string, string>) {
  const upper = new Map(
    Object.entries(vars).map(([k, v]) => [k.toUpperCase(), v]),
  );
  return (name: string) => upper.get(name.toUpperCase());
}

const ENV = envOf({
  SystemRoot: "C:\\Windows",
  ProgramFiles: "C:\\Program Files",
  LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
  APPDATA: "C:\\Users\\me\\AppData\\Roaming",
  USERPROFILE: "C:\\Users\\me",
  ComSpec: "C:\\WINDOWS\\system32\\cmd.exe",
});

const fixture = (name: string) =>
  Deno.readTextFile(
    new URL(`./fixtures/windows-terminal/${name}`, import.meta.url),
  );

// ---------------------------------------------------------------------------------------------
// Paths and PATHEXT
// ---------------------------------------------------------------------------------------------

Deno.test("windows paths: drive and UNC paths are absolute; names and folders by either slash", () => {
  for (
    const p of ["C:\\x", "c:/x", "\\\\server\\share\\x", "//server/share/x"]
  ) {
    assert(isWinAbsolute(p), p);
  }
  for (const p of ["x", "bin\\x", "C:x", "\\x", "/usr/bin/x", "", "C:"]) {
    assert(!isWinAbsolute(p), p);
  }
  assertEquals(
    winBaseName("C:\\Program Files\\Git\\bin\\bash.exe"),
    "bash.exe",
  );
  assertEquals(winBaseName("C:/tools/nu.exe"), "nu.exe");
  assertEquals(winBaseName("C:\\tools\\"), "tools");
  assertEquals(winBaseName("pwsh"), "pwsh");
  assertEquals(winDirName("C:\\tools\\nu.exe"), "C:\\tools");
  assertEquals(winDirName("C:\\nu.exe"), "C:\\");
  assertEquals(
    winDirName("\\\\srv\\share\\bin/tool.cmd"),
    "\\\\srv\\share\\bin",
  );
  assertEquals(winDirName("nu.exe"), "");
  assertEquals(winJoin("C:\\tools\\", "nu.exe"), "C:\\tools\\nu.exe");
  assertEquals(winProgramName("C:\\Windows\\System32\\CMD.EXE"), "cmd");
  assertEquals(winProgramName("C:/x/codex.cmd"), "codex.cmd");
  assertEquals(
    expandWinEnv("%SystemRoot%\\System32\\cmd.exe /k %NOPE% 100%", ENV),
    "C:\\Windows\\System32\\cmd.exe /k %NOPE% 100%",
  );
});

Deno.test("PATHEXT: the extensions a process can start from, in PATHEXT's order", () => {
  assertEquals(
    pathExts(".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC"),
    [".com", ".exe", ".bat", ".cmd"],
  );
  // The user's order is kept; scripts only the shell runs are never tried.
  assertEquals(pathExts(".CMD; .exe ;.PS1;.cmd"), [".cmd", ".exe"]);
  for (const none of [undefined, "", ".JS;.PY"]) {
    assertEquals(pathExts(none), [".com", ".exe", ".bat", ".cmd"]);
  }
  const exts = pathExts(undefined);
  assert(hasPathExt("C:\\x\\Tool.EXE", exts));
  assert(hasPathExt("codex.cmd", exts));
  assert(!hasPathExt("codex", exts));
  assert(!hasPathExt("codex.ps1", exts));
  assert(!hasPathExt(".exe", exts));
  assert(isBatchFile("C:\\npm\\codex.CMD") && isBatchFile("run.bat"));
  assert(!isBatchFile("C:\\x\\cmd.exe") && !isBatchFile("codex.cmd.txt"));
});

Deno.test("PATHEXT resolution: a bare name in each folder with each extension; paths as given", () => {
  const exts = [".exe", ".cmd"];
  const dirs = [
    "C:\\Windows\\System32",
    "C:\\Users\\me\\AppData\\Roaming\\npm",
  ];
  assertEquals(programCandidates("codex", dirs, exts), [
    "C:\\Windows\\System32\\codex.exe",
    "C:\\Windows\\System32\\codex.cmd",
    "C:\\Users\\me\\AppData\\Roaming\\npm\\codex.exe",
    "C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd",
  ]);
  // A name that has an extension already is tried as it is.
  assertEquals(programCandidates("cmd.EXE", dirs.slice(0, 1), exts), [
    "C:\\Windows\\System32\\cmd.EXE",
  ]);
  // A name with another extension is still a name (`node.js` → `node.js.exe`).
  assertEquals(programCandidates("tool.v2", ["D:\\t"], exts), [
    "D:\\t\\tool.v2.exe",
    "D:\\t\\tool.v2.cmd",
  ]);
  // Absolute paths: a drive path, either slash, and a UNC path; never looked up in the folders.
  assertEquals(programCandidates("C:\\tools\\nu.exe", dirs, exts), [
    "C:\\tools\\nu.exe",
  ]);
  assertEquals(programCandidates("c:/tools/claude", dirs, exts), [
    "c:/tools/claude.exe",
    "c:/tools/claude.cmd",
  ]);
  assertEquals(programCandidates("\\\\srv\\share\\bin\\tool", dirs, exts), [
    "\\\\srv\\share\\bin\\tool.exe",
    "\\\\srv\\share\\bin\\tool.cmd",
  ]);
  // Relative, drive-relative and rooted-without-drive paths are refused.
  for (
    const p of ["bin\\tool", "bin/tool", "C:tool", "\\tool", "/bin/sh", ""]
  ) {
    assertEquals(programCandidates(p, dirs, exts), [], p);
  }
});

Deno.test("search folders: the system's after PATH, then the per-user tool folders", () => {
  assertEquals(winSystemDirs(ENV), [
    "C:\\Windows\\System32",
    "C:\\Windows",
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
    "C:\\Windows\\System32\\OpenSSH",
  ]);
  assertEquals(winSystemDirs(() => undefined)[0], "C:\\Windows\\System32");
  const user = winUserBinDirs(ENV);
  assertEquals(user[0], "C:\\Users\\me\\AppData\\Roaming\\npm");
  assert(user.includes("C:\\Users\\me\\.local\\bin"));
  assert(
    user.includes("C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links"),
  );
  assertEquals(winUserBinDirs(() => undefined), []);
});

// ---------------------------------------------------------------------------------------------
// Batch files: the cmd.exe command line (BatBadBut, CVE-2024-24576)
// ---------------------------------------------------------------------------------------------

Deno.test("batch command line: cmd.exe /d /c with the whole command in one more pair of quotes", () => {
  assertEquals(
    batchCommandLine("C:\\npm\\codex.cmd", []),
    '/e:ON /v:OFF /d /c ""C:\\npm\\codex.cmd""',
  );
  assertEquals(
    batchCommandLine("C:\\Program Files\\x\\t.bat", ["--model", "o3", ""]),
    '/e:ON /v:OFF /d /c ""C:\\Program Files\\x\\t.bat" "--model" "o3" """',
  );
});

Deno.test("batch command line: an argument cannot start a second command", () => {
  const line = (...args: string[]) =>
    batchCommandLine("C:\\x\\t.cmd", args).slice(
      '/e:ON /v:OFF /d /c ""C:\\x\\t.cmd" '.length,
      -1,
    );
  // The CVE's shapes: cmd.exe's operators are text only inside quotes, so every argument is
  // quoted, and a quote in one cannot close them (it is doubled).
  assertEquals(line("a&calc"), '"a&calc"');
  assertEquals(line("a|b<c>d^e(f)"), '"a|b<c>d^e(f)"');
  assertEquals(line('"&calc'), '"""&calc"');
  assertEquals(line('x" & calc & "y'), '"x"" & calc & ""y"');
  // Backslashes before a quote, and at the end (before the closing quote), are doubled: the
  // program's own parser would otherwise read `\"` as a quote.
  assertEquals(line('a\\"b'), '"a\\\\""b"');
  assertEquals(line("C:\\dir\\"), '"C:\\dir\\\\"');
  assertEquals(line("C:\\dir\\file"), '"C:\\dir\\file"');
  // `%VAR%` is expanded even inside quotes: each `%` is defused.
  assertEquals(line("%PATH%"), '"%%cd:~,%PATH%%cd:~,%"');
  assertEquals(line("100%"), '"100%%cd:~,%"');
  // `!VAR!` needs nothing: /v:OFF keeps delayed expansion off.
  assertEquals(line("!PATH!"), '"!PATH!"');
  // Every quote of the whole line is paired, so cmd.exe never sees an operator outside quotes.
  for (
    const arg of ["a&calc", '"&calc', 'x" & calc', "a\\", '\\"', '" "', "^&"]
  ) {
    const whole = batchCommandLine("C:\\x\\t.cmd", [arg, "next"]);
    assertEquals((whole.match(/"/g) ?? []).length % 2, 0, arg);
    // (cmd.exe drops the outer pair of quotes, then reads the rest.)
    let quoted = false;
    for (const ch of whole.slice('/e:ON /v:OFF /d /c "'.length, -1)) {
      if (ch === '"') quoted = !quoted;
      else assert(quoted || ch === " ", `${ch} outside quotes for ${arg}`);
    }
  }
});

Deno.test("batch command line: what cannot be escaped is refused", () => {
  const script = "C:\\x\\t.cmd";
  // A line break ends the command line there (the rest would be a command of its own).
  assertThrows(() => batchCommandLine(script, ["a\ncalc"]), TypeError);
  assertThrows(() => batchCommandLine(script, ["a\r\ncalc"]), TypeError);
  assertThrows(() => batchCommandLine(script, ["a\0b"]), TypeError);
  assertThrows(() => batchCommandLine('C:\\x\\t".cmd', []), TypeError);
  assertThrows(() => batchCommandLine("C:\\x\\", []), TypeError);
  assertThrows(() => batchCommandLine("C:\\x\\t.cmd\n", []), TypeError);
});

// ---------------------------------------------------------------------------------------------
// Shells: arguments, WSL
// ---------------------------------------------------------------------------------------------

Deno.test("shell arguments: each Windows shell its own, never a blanket -l", () => {
  assertEquals(winShellArgs("C:\\Program Files\\PowerShell\\7\\pwsh.exe"), [
    "-NoLogo",
  ]);
  assertEquals(
    winShellArgs(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ),
    ["-NoLogo"],
  );
  assertEquals(winShellArgs("C:\\WINDOWS\\system32\\cmd.exe"), []);
  assertEquals(winShellArgs("C:\\Program Files\\Git\\bin\\bash.exe"), [
    "--login",
    "-i",
  ]);
  assertEquals(winShellArgs("C:/msys64/usr/bin/zsh.exe"), ["--login", "-i"]);
  // WSL's old launcher takes the distro's arguments, not bash's.
  assertEquals(winShellArgs("C:\\Windows\\System32\\bash.exe"), []);
  assertEquals(winShellArgs("C:\\tools\\nu.exe"), []);
  assertEquals(shellFlavor("C:\\x\\pwsh.exe"), "powershell");
  assertEquals(shellFlavor("C:\\x\\PowerShell.EXE"), "powershell");
  assertEquals(shellFlavor("C:\\x\\cmd.exe"), "cmd");
  assertEquals(shellFlavor("C:\\Program Files\\Git\\bin\\bash.exe"), "posix");
  assertEquals(shellFlavor("wsl:Ubuntu"), "posix");
  assertEquals(shellFlavor("/bin/zsh"), "posix");
});

Deno.test("WSL: a distro is named wsl:<distro>; odd names are not passed on", () => {
  assertEquals(wslShellPath("Ubuntu-24.04"), "wsl:Ubuntu-24.04");
  assertEquals(wslDistroOf("wsl:Ubuntu-24.04"), "Ubuntu-24.04");
  assertEquals(wslDistroOf("C:\\Windows\\System32\\wsl.exe"), undefined);
  for (const bad of ["", "a b", "x;calc", "-d", 'a"b', "../x"]) {
    assertEquals(wslShellPath(bad), undefined, bad);
    assertEquals(wslDistroOf(`wsl:${bad}`), undefined, bad);
  }
  assertEquals(
    wslDistros([
      "Ubuntu",
      " Debian ",
      "docker-desktop",
      "docker-desktop-data",
      "rancher-desktop",
      "ubuntu",
      "bad name",
      "",
    ]),
    ["Ubuntu", "Debian"],
  );
  // `wsl.exe -l -q`: UTF-8 with WSL_UTF8=1, UTF-16 read as bytes without it.
  assertEquals(parseWslList("Ubuntu\r\nDebian\r\n\r\n"), ["Ubuntu", "Debian"]);
  assertEquals(
    parseWslList("\ufeffU\0b\0u\0n\0t\0u\0\r\0\n\0"),
    ["Ubuntu"],
  );
});

Deno.test("WSL cwd conversion: the distro's own files become Linux paths; drives are left to wsl.exe", () => {
  // The distro's files, by either UNC name, either slash, any case of the distro.
  assertEquals(
    wslCwd("\\\\wsl.localhost\\Ubuntu\\home\\me\\src", "Ubuntu"),
    "/home/me/src",
  );
  assertEquals(wslCwd("\\\\wsl$\\ubuntu\\home\\me\\", "Ubuntu"), "/home/me");
  assertEquals(wslCwd("//wsl.localhost/Ubuntu/etc", "Ubuntu"), "/etc");
  assertEquals(wslCwd("\\\\wsl.localhost\\Ubuntu", "Ubuntu"), "/");
  assertEquals(wslCwd("\\\\wsl.localhost\\Ubuntu\\", "Ubuntu"), "/");
  // Another distro's files, and a network share: nowhere WSL can start.
  assertEquals(wslCwd("\\\\wsl.localhost\\Debian\\home\\me", "Ubuntu"), "~");
  assertEquals(wslCwd("\\\\nas\\share\\work", "Ubuntu"), "~");
  // A drive path stays a Windows path (wsl.exe knows where the distro mounts drives).
  assertEquals(wslCwd("C:\\Users\\me\\src", "Ubuntu"), "C:\\Users\\me\\src");
  assertEquals(wslCwd("c:/Users/me/src/", "Ubuntu"), "c:\\Users\\me\\src");
  assertEquals(wslCwd("D:\\", "Ubuntu"), "D:\\");
  assertEquals(wslCwd("relative\\dir", "Ubuntu"), "~");
  assertEquals(wslCwd("", "Ubuntu"), "~");
  assertEquals(wslArgs("Ubuntu", "C:\\Users\\me"), [
    "-d",
    "Ubuntu",
    "--cd",
    "C:\\Users\\me",
  ]);
  assertEquals(wslArgs("Ubuntu", "\\\\wsl$\\Ubuntu\\srv\\app"), [
    "-d",
    "Ubuntu",
    "--cd",
    "/srv/app",
  ]);
});

// ---------------------------------------------------------------------------------------------
// Windows Terminal's settings.json
// ---------------------------------------------------------------------------------------------

Deno.test("Windows Terminal: settings.json is looked for in the Store, unpackaged and Preview places", () => {
  assertEquals(wtSettingsPaths("C:\\Users\\me\\AppData\\Local"), [
    "C:\\Users\\me\\AppData\\Local\\Packages\\Microsoft.WindowsTerminal_8wekyb3d8bbwe\\LocalState\\settings.json",
    "C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows Terminal\\settings.json",
    "C:\\Users\\me\\AppData\\Local\\Packages\\Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe\\LocalState\\settings.json",
  ]);
});

Deno.test("Windows Terminal: a command line's program, quoted or not", () => {
  assertEquals(
    splitCommandLine('"C:\\Program Files\\Git\\bin\\bash.exe" -i -l'),
    {
      program: "C:\\Program Files\\Git\\bin\\bash.exe",
      rest: "-i -l",
    },
  );
  assertEquals(
    splitCommandLine("C:\\Program Files\\PowerShell\\7\\pwsh.exe -NoLogo"),
    { program: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", rest: "-NoLogo" },
  );
  assertEquals(splitCommandLine("cmd.exe /k C:\\x\\vcvars.bat"), {
    program: "cmd.exe",
    rest: "/k C:\\x\\vcvars.bat",
  });
  assertEquals(splitCommandLine("  powershell.exe  "), {
    program: "powershell.exe",
    rest: "",
  });
  assertEquals(splitCommandLine("pwsh -NoProfile"), {
    program: "pwsh",
    rest: "-NoProfile",
  });
});

Deno.test("Windows Terminal: the Store build's settings (fixture) give its profiles and default", async () => {
  assertEquals(parseWtSettings(await fixture("store.json"), ENV), [
    {
      name: "Windows PowerShell",
      target: {
        kind: "program",
        program:
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      },
      isDefault: false,
    },
    {
      name: "Command Prompt",
      target: { kind: "program", program: "C:\\Windows\\System32\\cmd.exe" },
      isDefault: false,
    },
    // The default (its guid, whatever the case); a generated profile has no command line.
    {
      name: "PowerShell",
      target: { kind: "program", program: "pwsh" },
      isDefault: true,
    },
    // (Azure Cloud Shell: not a local shell. docker-desktop: hidden.)
    {
      name: "Ubuntu",
      target: { kind: "wsl", distro: "Ubuntu" },
      isDefault: false,
    },
    {
      name: "Git Bash",
      target: {
        kind: "program",
        program: "C:\\Program Files\\Git\\bin\\bash.exe",
      },
      isDefault: false,
    },
    // (The Visual Studio prompt: generated, no command line to start.)
    {
      name: "Debian (home)",
      target: { kind: "wsl", distro: "Debian" },
      isDefault: false,
    },
    {
      name: "Nushell",
      target: {
        kind: "program",
        program: "C:\\Program Files\\nu\\bin\\nu.exe",
      },
      isDefault: false,
    },
    // (`wsl.exe` alone, the default distro: the distros are listed by name instead.)
  ]);
});

Deno.test("Windows Terminal: an older file (fixture), a default by name, and files that are not settings", async () => {
  assertEquals(parseWtSettings(await fixture("legacy.json"), ENV), [
    {
      name: "PowerShell",
      target: { kind: "program", program: "powershell.exe" },
      isDefault: false,
    },
    // No command line and no source: Windows Terminal's own default, cmd.exe.
    {
      name: "cmd",
      target: { kind: "program", program: "cmd.exe" },
      isDefault: true,
    },
  ]);
  for (const text of ["", "not json {", "[]", '"x"', "{}", '{"profiles":3}']) {
    assertEquals(parseWtSettings(text, ENV), [], text);
  }
  // An unknown default marks nothing.
  assertEquals(
    parseWtSettings(
      '{"defaultProfile":"{nope}","profiles":{"list":[{"name":"x","commandline":"x.exe"},7,null]}}',
      ENV,
    ),
    [{
      name: "x",
      target: { kind: "program", program: "x.exe" },
      isDefault: false,
    }],
  );
});

// ---------------------------------------------------------------------------------------------
// The picker's list, and detection over fakes
// ---------------------------------------------------------------------------------------------

Deno.test("windows shells: Windows Terminal's first, one per file, the default in front", () => {
  const cmd = {
    path: "C:\\Windows\\System32\\cmd.exe",
    label: "Command Prompt",
  };
  const ps = { path: "C:\\ps\\powershell.exe", label: "Windows PowerShell" };
  const bash = { path: "C:\\Git\\bin\\bash.exe", label: "Git Bash" };
  // Windows Terminal's default wins; a probed duplicate (other case, other slash) is one entry.
  assertEquals(
    buildWindowsShells(
      [cmd, { ...bash, label: "My Bash", isDefault: true }],
      [ps, { ...cmd, path: "c:/windows/system32/CMD.EXE" }, bash],
    ),
    [
      { path: bash.path, label: "My Bash", isDefault: true },
      { ...cmd, isDefault: false },
      { ...ps, isDefault: false },
    ],
  );
  // No default from Windows Terminal: the first probed shell (PowerShell before cmd.exe).
  assertEquals(buildWindowsShells([cmd], [ps, cmd]), [
    { ...ps, isDefault: true },
    { ...cmd, isDefault: false },
  ]);
  // Nothing probed (odd, but): the first listed.
  assertEquals(buildWindowsShells([cmd, bash], []), [
    { ...cmd, isDefault: true },
    { ...bash, isDefault: false },
  ]);
  assertEquals(buildWindowsShells([], []), []);
  assertEquals(winShellLabel("C:\\x\\pwsh.exe"), "PowerShell");
  assertEquals(winShellLabel("C:\\x\\powershell.exe"), "Windows PowerShell");
  assertEquals(
    winShellLabel("C:\\WINDOWS\\system32\\cmd.exe"),
    "Command Prompt",
  );
  assertEquals(
    winShellLabel("C:\\Program Files\\Git\\bin\\bash.exe"),
    "Git Bash",
  );
  assertEquals(winShellLabel("C:\\msys64\\usr\\bin\\bash.exe"), "bash");
  assertEquals(winShellLabel("wsl:Ubuntu"), "Ubuntu (WSL)");
});

const PWSH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const POWERSHELL =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const CMD = "C:\\Windows\\System32\\cmd.exe";
/** The same file as `%ComSpec%` spells it on a real Windows (`ENV`). */
const COMSPEC = "C:\\WINDOWS\\system32\\cmd.exe";
const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const WSL_EXE = "C:\\Windows\\System32\\wsl.exe";
const LXSS = "Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";

/** A fake machine: its files, what bare names resolve to, its registry. */
function machine(o: {
  files?: Record<string, string>;
  programs?: Record<string, string>;
  exists?: string[];
  reg?: Record<string, string>;
  subkeys?: Record<string, string[]> | "throws";
  wslList?: string;
}): WinShellDeps & { ranWslList: number } {
  const exists = new Set(
    [...(o.exists ?? []), ...Object.values(o.programs ?? {})].map((p) =>
      p.toLowerCase()
    ),
  );
  const d = {
    ranWslList: 0,
    env: ENV,
    readText: (path: string) => Promise.resolve(o.files?.[path]),
    resolve: (program: string) => {
      const named = o.programs?.[program.toLowerCase()];
      if (named) return Promise.resolve(named);
      return Promise.resolve(
        exists.has(program.toLowerCase()) ? program : undefined,
      );
    },
    regString: (root: string, key: string, value: string) =>
      o.reg?.[`${root}\\${key}\\${value}`],
    regSubkeys: (root: string, key: string) => {
      if (o.subkeys === "throws") throw new Error("no registry");
      return o.subkeys?.[`${root}\\${key}`] ?? [];
    },
    wslList: (_exe: string) => {
      d.ranWslList++;
      return Promise.resolve(o.wslList);
    },
  };
  return d;
}

Deno.test("shell detection: Windows Terminal's profiles and default, then what probing adds", async () => {
  const settings = wtSettingsPaths("C:\\Users\\me\\AppData\\Local");
  const d = machine({
    // The Store build's file is read; the unpackaged one after it is not.
    files: {
      [settings[0]]: await fixture("store.json"),
      [settings[1]]: await fixture("legacy.json"),
    },
    programs: {
      pwsh: PWSH,
      powershell: POWERSHELL,
      cmd: CMD,
      wsl: WSL_EXE,
    },
    exists: [GIT_BASH],
    reg: {
      "HKLM\\SOFTWARE\\GitForWindows\\InstallPath": "C:\\Program Files\\Git",
      [`HKCU\\${LXSS}\\{a}\\DistributionName`]: "Ubuntu",
      [`HKCU\\${LXSS}\\{b}\\DistributionName`]: "docker-desktop",
      [`HKCU\\${LXSS}\\{c}\\DistributionName`]: "Fedora",
    },
    subkeys: { [`HKCU\\${LXSS}`]: ["{a}", "{b}", "{c}", "{no-name}"] },
  });
  assertEquals(await findWindowsShells(d), [
    // Windows Terminal's default profile, under its name there.
    { path: PWSH, label: "PowerShell", isDefault: true },
    { path: POWERSHELL, label: "Windows PowerShell", isDefault: false },
    // (%ComSpec% is the same file in another case: one entry.)
    { path: CMD, label: "Command Prompt", isDefault: false },
    { path: "wsl:Ubuntu", label: "Ubuntu", isDefault: false },
    { path: GIT_BASH, label: "Git Bash", isDefault: false },
    { path: "wsl:Debian", label: "Debian (home)", isDefault: false },
    // (Nushell's file is not there: dropped.) A distro Windows Terminal does not list:
    { path: "wsl:Fedora", label: "Fedora (WSL)", isDefault: false },
  ]);
  assertEquals(d.ranWslList, 0);
});

Deno.test("shell detection: without Windows Terminal, PowerShell 7 in Program Files, Git Bash, WSL", async () => {
  // pwsh is not on PATH but installed; Git records its folder under HKCU (a per-user install).
  const userGit = "C:\\Users\\me\\AppData\\Local\\Programs\\Git";
  const d = machine({
    programs: { powershell: POWERSHELL, wsl: WSL_EXE },
    exists: [PWSH, COMSPEC, `${userGit}\\bin\\bash.exe`],
    reg: {
      "HKCU\\SOFTWARE\\GitForWindows\\InstallPath": userGit,
      [`HKCU\\${LXSS}\\{a}\\DistributionName`]: "Ubuntu-24.04",
    },
    subkeys: { [`HKCU\\${LXSS}`]: ["{a}"] },
  });
  assertEquals(await findWindowsShells(d), [
    { path: PWSH, label: "PowerShell", isDefault: true },
    { path: POWERSHELL, label: "Windows PowerShell", isDefault: false },
    { path: COMSPEC, label: "Command Prompt", isDefault: false },
    { path: `${userGit}\\bin\\bash.exe`, label: "Git Bash", isDefault: false },
    { path: "wsl:Ubuntu-24.04", label: "Ubuntu-24.04 (WSL)", isDefault: false },
  ]);
});

Deno.test("shell detection: a bare machine has Windows PowerShell and cmd.exe; no wsl.exe, no distros", async () => {
  const d = machine({
    programs: { powershell: POWERSHELL, cmd: CMD },
    // A distro in the registry without wsl.exe to start it: not offered.
    reg: { [`HKCU\\${LXSS}\\{a}\\DistributionName`]: "Ubuntu" },
    subkeys: { [`HKCU\\${LXSS}`]: ["{a}"] },
  });
  assertEquals(await findWindowsShells(d), [
    { path: POWERSHELL, label: "Windows PowerShell", isDefault: true },
    // cmd.exe as %ComSpec% spells it.
    { path: COMSPEC, label: "Command Prompt", isDefault: false },
  ]);
  assertEquals(await findWindowsShells(machine({})), []);
});

Deno.test("shell detection: the registry unreadable, WSL's distros come from wsl.exe -l -q", async () => {
  const d = machine({
    programs: { cmd: CMD, wsl: WSL_EXE },
    subkeys: "throws",
    wslList: "Ubuntu\r\ndocker-desktop\r\nAlpine\r\n",
  });
  assertEquals(await findWindowsShells(d), [
    { path: COMSPEC, label: "Command Prompt", isDefault: true },
    { path: "wsl:Ubuntu", label: "Ubuntu (WSL)", isDefault: false },
    { path: "wsl:Alpine", label: "Alpine (WSL)", isDefault: false },
  ]);
  assertEquals(d.ranWslList, 1);
  // wsl.exe did not answer either: no distros, the rest stays.
  const silent = machine({
    programs: { cmd: CMD, wsl: WSL_EXE },
    subkeys: "throws",
  });
  assertEquals((await findWindowsShells(silent)).map((s) => s.path), [
    COMSPEC,
  ]);
});

// ---------------------------------------------------------------------------------------------
// What the self-tests type
// ---------------------------------------------------------------------------------------------

Deno.test("self-test lines: each shell's own syntax, and never the answer itself", () => {
  assertEquals(
    computeLine("posix", "QUTTY_PTY_", 6, 7),
    "echo QUTTY_PTY_$((6*7))",
  );
  assertEquals(
    computeLine("powershell", "QUTTY_PTY_", 6, 7),
    'echo "QUTTY_PTY_$(6*7)"',
  );
  assertEquals(
    computeLine("cmd", "QUTTY_PTY_", 6, 7),
    "set /a QX=6*7 >nul&call echo QUTTY_PTY_%QX%",
  );
  for (const flavor of ["posix", "powershell", "cmd"] as const) {
    assert(!computeLine(flavor, "QUTTY_PTY_", 6, 7).includes("42"));
  }
  assertEquals(sleepLine("posix", 2), "sleep 2");
  assertEquals(sleepLine("powershell", 2), "Start-Sleep 2");
  assertEquals(sleepLine("cmd", 2), "ping -n 3 127.0.0.1>nul");
  assertEquals(joinLines("posix", "a", "b"), "a; b");
  assertEquals(joinLines("powershell", "a", "b"), "a; b");
  assertEquals(joinLines("cmd", "a", "b"), "a&b");
  assertEquals(setVarLine("posix", "X", "v1"), "export X=v1");
  assertEquals(setVarLine("powershell", "X", "v1"), "$env:X='v1'");
  assertEquals(setVarLine("cmd", "X", "v1"), "set X=v1");
  assertEquals(printVarLine("posix", "QP", "X"), "printf 'QP<%s>\\n' \"$X\"");
  assertEquals(printVarLine("powershell", "QP", "X"), 'echo "QP<$env:X>"');
  assertEquals(printVarLine("cmd", "QP", "X"), "echo QP^<%X%^>");
});

// Git for Windows (2.38+) and WSL 2.x add their profiles through fragment files: settings.json
// holds only a stub (guid, name, source) with no command line. Before, such a default profile was
// dropped and Qutty's default fell back to PowerShell.
Deno.test("shell detection: fragment profiles (Git, Microsoft.WSL) resolve, and one can be the default", async () => {
  const settings = wtSettingsPaths("C:\\Users\\me\\AppData\\Local");
  const text = JSON.stringify({
    defaultProfile: "{2ece5bfe-50ed-5f3a-ab87-5cd4baafed2b}",
    profiles: {
      list: [
        {
          guid: "{61c54bbd-c2c6-5271-96e7-009a87ff44bf}",
          name: "Windows PowerShell",
          commandline:
            "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        },
        {
          guid: "{2ece5bfe-50ed-5f3a-ab87-5cd4baafed2b}",
          name: "Git Bash",
          source: "Git",
          hidden: false,
        },
        {
          guid: "{51855cb2-8cce-5362-8f54-464b92b32386}",
          name: "Ubuntu-24.04",
          source: "Microsoft.WSL",
          hidden: false,
        },
      ],
    },
  });
  assertEquals(parseWtSettings(text, ENV).map((p) => [p.target, p.isDefault]), [
    [{
      kind: "program",
      program: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    }, false],
    [{ kind: "gitBash" }, true],
    [{ kind: "wsl", distro: "Ubuntu-24.04" }, false],
  ]);
  const d = machine({
    files: { [settings[0]]: text },
    programs: { powershell: POWERSHELL, cmd: CMD, wsl: WSL_EXE },
    exists: [GIT_BASH, POWERSHELL],
    reg: {
      "HKLM\\SOFTWARE\\GitForWindows\\InstallPath": "C:\\Program Files\\Git",
    },
  });
  const shells = await findWindowsShells(d);
  assertEquals(shells[0], {
    path: GIT_BASH,
    label: "Git Bash",
    isDefault: true,
  });
  assert(
    shells.some((s) =>
      s.path === "wsl:Ubuntu-24.04" && s.label === "Ubuntu-24.04"
    ),
    JSON.stringify(shells),
  );
});
