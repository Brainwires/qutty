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
- **Phase C, shell integration (planned).** Open, reveal in Explorer, the
  Recycle Bin, links, skins, source control.
- **Phase D, desktop polish (planned).** Tray, jump lists, menus.
- **Phase E, build from source (planned).** The steps, the `.msi` packager, a
  smoke test.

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
