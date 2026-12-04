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
- **Phase A, terminals (planned).** ConPTY through Denext's `openPty`, Windows
  shells, process queries and tree kill.
- **Phase B, the hub and agents (planned).** Named-pipe local IPC instead of
  unix sockets, the hook and MCP shims.
- **Phase C, shell integration (done).** Open, reveal in Explorer, the Recycle
  Bin, links, skins, source control, SSH, Ollama. See
  [Phase C: what works](#phase-c-what-works).
- **Phase D, desktop polish (planned).** Tray, jump lists, menus.
- **Phase E, build from source (planned).** The steps, the `.msi` packager, a
  smoke test.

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

## Building from source

Phase E fills this in. Until then Qutty does not run on Windows;
`deno task test` passes there, with the POSIX-only suites ignored.

## For contributors

- Line endings: `.gitattributes` keeps every text file LF in the working tree,
  whatever `core.autocrlf` says, so `deno fmt --check` and the byte-exact test
  fixtures behave the same on Windows.
- OS differences go through `desktop/os/`: `env.ts` (home folder, `PATH`
  delimiter, case-insensitive env merging, app-data and temp folders),
  `fs-posix.ts` / `fs-win32.ts` behind `desktop/libc.ts`, and `win32.ts` (shell
  calls).
- A test that needs `/bin/sh`, unix sockets, libc, `/proc`, `nc`, file modes,
  POSIX signals or a PTY takes `{ ignore: posixOnly }` from
  `tests/os_helpers.ts`; a Windows-only one takes `windowsOnly`.
