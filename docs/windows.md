# Qutty on Windows

**Status: in progress.** The goal is that Qutty builds from source and works on
Windows: `git clone`, build, run. The work happens on the `train/windows-port`
branch, one phase at a time.

**There is no Windows release**, and none is planned until Qutty has a
code-signing certificate for Windows. CI tests Windows; the release workflow
builds only macOS and Linux.

## Phases

- **Phase 0, foundation (done).** An OS layer in `desktop/os/` (file writes over
  kernel32, env helpers, shell32 wrappers); `desktop/libc.ts` as a facade that
  never loads libc on Windows; LF checkouts under `core.autocrlf`; the
  POSIX-only test suites marked `posixOnly`; a Windows unit-test job in CI.
- **Phase A, terminals (done, see below).** ConPTY through the runtime's
  `Deno.openPty`, Windows shells, programs through `PATHEXT`, the foreground
  process, kills, and the shell daemon over a named pipe.
- **Phase B, the agent hub (done for source builds, see below).** Every tile and
  the companion reach the hub over TCP on 127.0.0.1 with a token each (an
  interim until named pipes can be granted), through the qutty-relay shims. See
  [Phase B: the agent hub](#phase-b-the-agent-hub).
- **Phase C, shell integration (done).** Open, reveal in Explorer, the Recycle
  Bin, links, skins, source control, SSH, Ollama. See
  [Phase C: what works](#phase-c-what-works).
- **Phase D, desktop polish (planned).** Tray, jump lists, menus.
- **Phase E, build from source (planned).** The steps, the `.msi` packager, a
  smoke test.

## Phase B: the agent hub

The hub gives every tile an MCP server and hooks: messages between agents,
`read_screen`, the companion, the badges and the notifications. On Windows it
runs in source builds (`deno task desktop`), with these differences.

**The transport, for now: TCP + a token per tile.** macOS and Linux give each
tile a unix socket. Windows has none for Qutty, so every tile (and the
companion) gets the Docker sandbox's scheme instead:
`QUTTY_HUB=127.0.0.1:<port>` and its own `QUTTY_TILE_TOKEN` (32 random bytes),
the first line of every connection. The hub listens on 127.0.0.1 only, with
`Deno.listen` (`desktop/hub-tcp.ts`), and admits a connection only with a live
token, which also says which tile is talking; a tile's token dies with it. Any
program of any user on the PC can reach the port, but nothing gets past it
without a token, and the tokens are only in the tiles' environments. This is an
interim: once Denext can grant the hub's own named pipes (per-user names) in a
packaged build (ask D1), the tiles move to pipes, as the shell daemon already
has. `Deno.listen` needs a `net` grant, which the source builds have (`-A`); a
packaged Windows build would need one for 127.0.0.1.

**The shims: qutty-relay.** The bash + `nc -U` shims cannot run on Windows. A
small Rust program, `tools/qutty-relay` (no dependencies, about 0.3 MB), takes
their place: Qutty copies it at every start to `%USERPROFILE%\.qutty\bin` as
`qutty-mcp.exe` and `qutty-hook.exe`, and it picks its mode from its own name.
It does what the bash shims do: relays MCP's lines both ways, sends a hook's
JSON and prints the hub's reply, `qutty-hook say …` for the companion, and exits
quietly (0, nothing printed) outside Qutty or when the hub is gone. A copy in
use (an agent from an earlier run still holds `qutty-mcp.exe`) is kept and
replaced at a later start. Where the hub looks for the built relay:
`QUTTY_RELAY`, then the checkout's
`tools\qutty-relay\target\release\qutty-relay.exe`. Without it the hub still
runs, but no agent can reach it, and the log says how to build it.

**The commands the agents run.** Each harness runs hook commands through its own
shell on Windows, so each gets its own spelling (Jane Doe's profile as the
example):

| Where                                | Command                                                        |
| ------------------------------------ | -------------------------------------------------------------- |
| Claude Code hooks (Git Bash)         | `'C:/Users/Jane Doe/.qutty/bin/qutty-hook.exe' claude`         |
| Codex hooks (PowerShell)             | `& 'C:\Users\Jane Doe\.qutty\bin\qutty-hook.exe' codex`        |
| MCP `command` (Claude, Codex, other) | `C:\Users\Jane Doe\.qutty\bin\qutty-mcp.exe` (the path, as is) |

Claude Code on Windows runs hooks with Git Bash: a POSIX word with forward
slashes. Codex runs them with the session's shell, which on Windows is
PowerShell (`powershell -NoProfile -Command`; openai/codex
`codex-rs/hooks/src/engine/command_runner.rs` and `shell_detect.rs`): the call
operator and a literal string, `'` doubled. Codex falls back to `cmd.exe /C`
only when it finds no PowerShell, which every Windows has; that fallback would
not run this command. Codex keys the trust of hooks given with `-c` under
`C:\<session-flags>\config.toml` on Windows (its synthetic layer path resolved
against `C:\`), and the trust hash follows the command, so a Windows home's
differs from a Mac's. Settings → Agent integration writes the same entries into
`%USERPROFILE%\.claude.json`, `.claude\settings.json` and `.codex\config.toml`.

**What else works:** the companion (its own token; the Claude Code brain runs as
a piped child process, as the helpers do, since Windows has no bash for its PTY
line), Codex's trust check (`codex app-server` with pipes), `list_peers` with
each tile's git checkout from a Windows folder, and "$EDITOR in a new tile"
(Windows PowerShell runs `%VISUAL%` / `%EDITOR%`, else Microsoft Edit, else
Notepad). The per-process folder (the companion's MCP config) is
`%TEMP%\qutty\<pid>`; folders of processes that ended are removed at start.

**Not on Windows yet** (Settings says so, with no Install button):

- the shell agent (`qutty-agent` and the zsh / bash plugins);
- Hermes (it runs in WSL);
- the hub inside WSL tiles (Linux tools there cannot run the Windows relay);
- the Docker sandbox (Phase C: off).

What Windows CI checks: the relay is built (`deno task relay:build`) and run
against a test hub (`tests/relay_test.ts`: its two names, an MCP session, hook
round trips, `say`, the quiet exits, a refused token, its size), and the hub's
suites over TCP + token (`hub_socket`, `sandbox_hub`, `companion_socket`,
`agent_hub`), the integration installer on a Windows home, and the command
strings (`hub_launch`, `hub_wiring`). The same TCP suites run on macOS and Linux
with the bash shims.

Not done in the off-limits agent files (they are being rewritten; a follow-up
lands after): the Coding tile's own Claude Code and Codex sessions still start
through `/bin/bash`, and its folder check wants a `/` path. Until then an agent
tile (the Coding tile) does not start on Windows; agents in terminal tiles do.

## Phase C: what works

On Windows the helper programs (git, curl, ollama, scp, sftp, the editors) run
as plain child processes with pipes (`desktop/run-command.ts`), not in a hidden
PTY: Windows has no `/bin/sh`, and ConPTY rewrites what passes through it.
Programs are found on `PATH` with `PATHEXT` (`git` finds `git.exe`, `code` finds
`code.cmd`), plus each helper's usual install folder.

- **Links.** Open goes to `ShellExecuteW`, reveal to `explorer /select,`.
  Terminal output links drive paths (`C:\src\a.ts:12:3`, `C:/src/a.ts`), UNC
  paths (`\\server\share\a.txt`), `~\…`, `.\…`, `..\…`, MSBuild's
  `src\a.cs(10,2)` and `file:///C:/…`. A path is linked only when it exists.
  Limits: a path with no drive (`\x`, or Git Bash's `/c/Users/…`) is not
  resolved. "$EDITOR in a new tile" still starts `/bin/sh`. Editors that are
  `.cmd` files (VS Code's `code`) run through `cmd.exe`.
- **Source Control.** git runs with byte-exact pipes: no shell and no ConPTY. It
  gets the same no-prompt environment as on macOS, plus
  `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` (unless you set `GIT_SSH_COMMAND` or
  `GIT_SSH` yourself). An ssh remote that needs a passphrase fails with the
  credentials hint instead of hanging. Untracked files go to the Recycle Bin.
  git comes from `PATH` or Git for Windows' folder. Roots are what git prints
  (`C:/src/repo`). Limits: `core.sshCommand` is overridden by the batch-mode
  `GIT_SSH_COMMAND`. Cancel ends git but not a child it started (tree kill is
  Phase A's).
- **SSH.** Qutty uses Windows' own OpenSSH
  (`%SystemRoot%\System32\OpenSSH\ssh.exe`, `scp.exe`, `sftp.exe`), and `PATH`
  only when that is missing. Win32-OpenSSH has no ControlMaster, so nothing is
  multiplexed. Each tile connects on its own. Transfers and the remote browser
  sign in by themselves, without a prompt, so they need a key without a
  passphrase or the ssh-agent service. When one fails to sign in while the
  service is off, the error says how to turn it on. Git for Windows' ssh could
  multiplex, but its MSYS sockets are unreliable, so Qutty does not use it. The
  `Include ~/.ssh/qutty.conf` handling understands Windows paths. As on macOS,
  Qutty writes only `qutty.conf` and that one `Include` line. Limits: no
  progress bar for transfers (scp draws it only on a terminal), and no port
  forwards added to a live connection (they need the control socket).
- **Ollama.** It is found on `PATH` or in `%LOCALAPPDATA%\Programs\Ollama`.
  `curl.exe` ships with Windows. "Open Ollama" starts `ollama app.exe`. Limit:
  "pull, then launch" needs `/bin/sh`, so on Windows it runs `ollama launch`
  directly, which offers the pull itself.
- **Skins, companion looks, downloads, voice.** Their folders are under
  `%APPDATA%\org.qutty.Qutty`, built with Windows separators. "Open folder" and
  a download's Open / Show in Explorer go through the shell.
- **Docker sandbox.** Off on Windows for now. Settings → Sandbox says "not
  available on Windows yet", and tiles run on the PC.

The shell calls run without COM initialization. Plain files, folders and URLs
work. A shell extension that needs an apartment may fail, and its error says so.

## Phase A: terminals

A terminal is a ConPTY opened by the runtime (3.0.0-denext.36), the same
`Deno.openPty` call as on macOS and Linux. What is Windows' own is in
`lib/shells/windows.ts` (pure), `desktop/win-shells.ts` (detection) and the
Windows branches of `desktop/pty.ts`.

What Windows CI checks: the unit job runs real ConPTY terminals with cmd.exe and
PowerShell, a batch file with hostile arguments, the registry reads, and the
shell daemon over a real named pipe (`tests/pty_windows_test.ts`,
`tests/ptyd_pipe_test.ts`), next to the parsers and the detection over fixture
files, which run on every OS (`tests/win_shells_test.ts`). The whole app has not
been run on Windows in CI yet: that is Phase E's smoke test.

### Shells

There is no `/etc/shells` on Windows. The `+` picker's shells come from:

1. **Windows Terminal's `settings.json`**, when it is installed: its profiles,
   in its order and under its names, and its `defaultProfile` as Qutty's default
   shell. That file is where a Windows user says which shell is theirs. It is
   looked for under `%LOCALAPPDATA%` in the Store package
   (`Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState`), an
   unpackaged install (`Microsoft\Windows Terminal`) and the Preview package, in
   that order. Hidden profiles are left out, and so are the ones that are not a
   local shell (Azure Cloud Shell, the Visual Studio prompts, SSH hosts). A
   profile's own arguments are not kept: Qutty starts the profile's program with
   the arguments below.
2. **Probes**, for what Windows Terminal does not list (or when it is not
   installed), in this order, which is also the order the default is picked in:
   PowerShell 7 (`pwsh` on `PATH`, then `%ProgramFiles%\PowerShell\7`), Windows
   PowerShell, `%ComSpec%` (cmd.exe), Git Bash (the folder Git for Windows
   records in `HKLM` / `HKCU\SOFTWARE\GitForWindows`, `InstallPath`), and the
   WSL distros (`HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss`, or
   `wsl.exe -l -q` when the registry cannot be read). Docker Desktop's and
   Rancher Desktop's own distros are not offered.

| Shell                            | Started as                                   |
| -------------------------------- | -------------------------------------------- |
| PowerShell 7, Windows PowerShell | `pwsh.exe -NoLogo`, `powershell.exe -NoLogo` |
| Command Prompt                   | `cmd.exe`                                    |
| Git Bash, MSYS2, Cygwin shells   | `bin\bash.exe --login -i`                    |
| A WSL distro                     | `wsl.exe -d <distro> --cd <folder>`          |
| Anything else (Nushell, …)       | the program alone                            |

A WSL distro is named `wsl:<distro>` where a shell's path goes. The folder it
starts in: the distro's own files (`\\wsl.localhost\<distro>\home\me`,
`\\wsl$\…`) become the Linux path (`/home/me`); a drive path is handed to
`wsl.exe` as a Windows path, which it translates itself (where drives are
mounted is the distro's setting, `/mnt/c` by default); anything WSL cannot start
in (another distro's files, a network share) is the Linux home.

The environment: `TERM=xterm-256color`, `COLORTERM=truecolor` and
`TERM_PROGRAM=qutty` as everywhere; no `LANG`, `SHELL` or `PWD` is made up on
Windows.

### Programs (agent tools, ssh)

A program name is looked up on `PATH`, then the system folders, then the
per-user tool folders (`%APPDATA%\npm`, `%USERPROFILE%\.local\bin`, bun, deno,
cargo, volta, pnpm, WinGet's links, scoop's shims), with each `PATHEXT`
extension a process can start from (`.com`, `.exe`, `.bat`, `.cmd`): `claude`
finds `claude.exe`, `codex` finds npm's `codex.cmd`. An absolute path is a drive
or UNC path.

A batch file (`.cmd`, `.bat`) only runs through cmd.exe, which parses its
command line by its own rules; quoting the arguments for the C runtime alone
lets one such as `a&calc` run a second command ("BatBadBut", CVE-2024-24576).
The runtime starts a batch file as `cmd.exe /e:ON /v:OFF /d /c "…"` with every
argument quoted, `"` doubled and `%` defused (Rust std's fixed algorithm); it
has to be the runtime, because only the raw command line can carry that.
`batchCommandLine` in `lib/shells/windows.ts` is the same algorithm: Qutty uses
it to refuse beforehand an argument that cannot be escaped (a line break), and
its tests pin the escaping. Windows CI also starts a real batch file with
`a&echo PWNED` and `%OS%` and checks both arrive as text.

### The foreground process, and kills

- No libc and no `/proc`: the foreground process (a tile's title, the agent
  detection) comes from the runtime's `Deno.Pty.foreground()`. For a shell that
  runs in the daemon, the daemon answers (its `info` request).
- Windows has no foreground process group, so the backend does not tell the page
  the moment a program starts or quits back to its shell (the `fg` mark on
  output, macOS and Linux only): a tile's title can lag behind.
- Windows has no signals. Every kill ends the terminal's whole process tree at
  once; there is no hang-up a program could catch, nothing to escalate to, and
  an exit never reports a signal.

### Shells that survive a quit (the daemon)

Keeping shells across a quit is built the same way as on macOS and Linux: the
shells run in `qutty-ptyd`, a second headless process of the app's own
executable, and the next launch finds them. CI checks the daemon itself on
Windows (a shell kept over a named pipe, found again with its output and its
variables); the path through the whole app is the `persist` self-test below,
which has not run in CI yet.

- It is served on a named pipe, `\\.\pipe\org.qutty.Qutty.<user>.ptyd-<v>`
  (`<user>` is a hash of the profile folder, `<v>` the protocol version),
  through Denext's local IPC. The pipe is created with an ACL that admits this
  user only, a second server can never share or replace it, and the app's side
  refuses a pipe that another user serves.
- It is started detached, which on Windows means outside the app's job object
  (`CREATE_BREAKAWAY_FROM_JOB`) and in a process group of its own, so the app's
  exit does not take it.
- **Kept shells end at logoff.** A ConPTY lives in the user's session; signing
  out or restarting Windows ends the daemon and its shells (the tiles then start
  fresh shells in their folders, with their history shown dimmed, as after a
  restart on macOS).
- **An MSI upgrade ends them too.** Windows Installer closes every process that
  runs from the install folder before it replaces the files, and the daemon is
  the app's executable. Quit Qutty before you upgrade and expect new shells
  afterwards. (On macOS and Linux the daemon survives an update.)
- **Source builds only, for now.** `deno task desktop:dev` and
  `deno task desktop` run with broad permissions, so the pipe works. A packaged
  build cannot open it: the runtime checks a pipe path like a unix socket path
  (read and write access to it and the network grant `unix:<path>`), the pipe's
  name has the per-user hash in it, and `desktop.extraPermissions` can neither
  name a per-user path nor differ by OS. Qutty therefore bakes no grant for it;
  in a packaged Windows build the daemon does not start and the shells run in
  the app (they end at quit), which is the app's ordinary fallback. This waits
  on Denext (ask D1): a network grant that expands a per-user token, or one for
  the app's own `localIpcPath` names.

### Limits of Phase A

- Resuming an agent after a restart types a POSIX shell line
  (`cd -- <folder> && claude --resume …`); it is not adapted to PowerShell or
  cmd.exe yet (lib/agent/resume.ts, a follow-up to Phase B).
- The sandbox (Docker), ssh tiles, links, skins and source control are Phase C.
- `LANG` is not set, as above: a Git Bash or WSL shell takes its locale from its
  own configuration.
- A Windows Terminal profile's own arguments and starting folder are not used,
  only its program.
- A packaged build keeps no shells across a quit (see above).

### Self-tests

The app's own checks (`QUTTY_PTY_SELFTEST=1`, `persist`, `detach`) are ported:
what they type is each shell's own syntax (PowerShell, cmd.exe or a POSIX shell,
`lib/shells/windows.ts`), and nothing in them needs libc. They are not part of
CI yet, and have not been run on a Windows machine; Phase E's smoke test is
where they get wired in. To run one by hand, headless, under a temporary profile
so your own app data and kept shells are untouched (the daemon's pipe is named
after the profile folder, so it is a different pipe; `DENO_DIR` keeps Deno's
cache where it is):

```powershell
$env:DENO_DIR = (deno info --json | ConvertFrom-Json).denoDir
$h = (New-Item -ItemType Directory (Join-Path $env:TEMP "qutty-selftest")).FullName
$env:USERPROFILE = $h
$env:APPDATA = "$h\AppData\Roaming"; $env:LOCALAPPDATA = "$h\AppData\Local"
$env:DENEXT_DESKTOP_HEADLESS = "1"
$env:QUTTY_PTY_SELFTEST = "1"        # a shell starts and computes 6*7
deno task desktop
$env:QUTTY_PTY_SELFTEST = "persist"  # run twice: a kept shell keeps its variable
deno task desktop; deno task desktop
$env:QUTTY_PTY_SELFTEST = "detach"   # a window closes and reopens on its shell
deno task desktop
```

Each logs `… self-test: OK` and exits 0, or `FAILED` and exits 1.

## Building from source

Phase E fills this in. `deno task test` passes on Windows, with the suites that
are still POSIX-only ignored.

The agent hub's shims need Rust ([rustup](https://rustup.rs), the MSVC
toolchain), which the voice library needs already:

```powershell
deno task relay:build   # cargo build --release of tools/qutty-relay
```

Qutty installs the result into `%USERPROFILE%\.qutty\bin` at its next start. Set
`QUTTY_RELAY` to use a relay built elsewhere.

## For contributors

- Line endings: `.gitattributes` keeps every text file LF in the working tree,
  whatever `core.autocrlf` says, so `deno fmt --check` and the byte-exact test
  fixtures behave the same on Windows.
- OS differences go through `desktop/os/`: `env.ts` (home folder, `PATH`
  delimiter, case-insensitive env merging, app-data and temp folders),
  `fs-posix.ts` / `fs-win32.ts` behind `desktop/libc.ts`, `win32.ts` (shell
  calls), `registry-win32.ts` (registry reads) and `remove.ts` (removing a
  file).
- A test that needs `/bin/sh`, unix sockets, libc, `/proc`, `nc`, file modes or
  POSIX signals takes `{ ignore: posixOnly }` from `tests/os_helpers.ts`; a
  Windows-only one takes `windowsOnly`. A terminal no longer needs either: a
  test that starts a shell names one the OS has (`%ComSpec%` on Windows).
