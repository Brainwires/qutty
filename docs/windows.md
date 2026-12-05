# Qutty on Windows

**Status: builds from source (Phases 0 to E done).** Qutty builds and runs from
source on Windows 10 and 11 (x64): `git clone`, build, run. The steps are in the
README ([Windows (build from source)](../README.md#windows-build-from-source)),
and CI runs them on a clean Windows machine for every change. What is left is
under [Follow-ups](#follow-ups); what a person should check on a real PC is
under [Test it on a real PC](#test-it-on-a-real-pc).

**There is no Windows release**, and none is planned until Qutty has a
code-signing certificate for Windows. CI builds and tests Windows; the release
workflow builds only macOS and Linux, and neither the website nor Homebrew
offers Windows.

## Phases

- **Phase 0, foundation (done).** An OS layer in `desktop/os/` (file writes over
  kernel32, env helpers, shell32 wrappers); `desktop/libc.ts` as a facade that
  never loads libc on Windows; LF checkouts under `core.autocrlf`; the
  POSIX-only test suites marked `posixOnly`; a Windows unit-test job in CI.
- **Phase A, terminals (done, see below).** ConPTY through the runtime's
  `Deno.openPty`, Windows shells, programs through `PATHEXT`, the foreground
  process, kills, and the shell daemon, which keeps shells across a quit (on
  127.0.0.1 with a port file and a token, an interim until named pipes can be
  granted).
- **Phase B, the agent hub (done, see below).** Every tile and the companion
  reach the hub over TCP on 127.0.0.1 with a token each (an interim until named
  pipes can be granted), through the qutty-relay shims. See
  [Phase B: the agent hub](#phase-b-the-agent-hub).
- **Phase C, shell integration (done).** Open, reveal in Explorer, the Recycle
  Bin, links, skins, source control, SSH, Ollama. See
  [Phase C: what works](#phase-c-what-works).
- **Phase D, desktop chrome (done, see below).** Windows Terminal's keys, the
  menus in each window's menu bar with Windows' names, the tray, the OS's words
  in the UI; what Denext cannot do yet is off, cleanly. See
  [Phase D: the desktop chrome](#phase-d-the-desktop-chrome).
- **Phase E, build from source (done).** The README's recipe, a CI job that
  follows it on a clean runner with the app's own self-tests, a local unsigned
  package, and the voice library. See
  [Phase E: building from source](#phase-e-building-from-source).

## Follow-ups

- **Coding tiles (+ → Coding) on Windows.** The Coding tile's Claude Code and
  Codex sessions still start through `/bin/bash`, and its folder check wants a
  `/` path (the agent files, being rewritten). Until then agents run in terminal
  tiles, where the hub works.
- **The hub and the shell daemon on named pipes**, once Denext can grant the
  app's own per-user pipes in a build (ask D1). Until then both listen on
  127.0.0.1 behind a token; the daemon's pipe code is kept behind a switch
  (`WINDOWS_PTYD_TRANSPORT` in `lib/ptyd/tcp.ts`).
- **Signing and a release:** a code-signing certificate, then Windows in
  release.yml, the website's download buttons and an installer (`.msi`, which
  the packager can already build with WiX 5). The package carries the relay
  already; it would also bundle the voice library.
- **Denext asks for the taskbar:** an overlay icon for the waiting-agents badge,
  taskbar progress for downloads, a jump list, and an AppUserModelID for toasts
  from an unpacked build (see [Gaps](#gaps-asks-for-denext)).
- Smaller: the WSL routes and the Docker sandbox have not been run on a real PC
  yet: no CI host has WSL with a distro or Docker with Linux containers (see
  [What CI covers](#what-ci-covers-of-the-real-pc-list)).

## Test it on a real PC

Most of what a person used to check by hand on a Windows PC now runs in CI on
every change. [What CI covers](#what-ci-covers-of-the-real-pc-list) lists all 19
items with where each is checked. What is left needs a person, because it needs
a screen, a real keyboard layout, a second PC, a sign-out, or WSL and Docker
Desktop, which no CI host has. Follow the README's recipe first, then:

1. **The recipe's winget lines.** Each installs and `deno task desktop` opens a
   window. CI uses setup-deno and rustup instead of winget. Note anything you
   had to do that the README does not say.
2. **What you see.** The menu bar draws `Ctrl+Shift+T`-style accelerators; the
   tray icon's menu reopens the window and Exit quits (close the last window
   with a terminal running first); the companion floats with a see-through
   background (not a black box) and clicks pass through it; Show in Explorer
   selects the file; a toast shows when an agent finishes a turn with Qutty in
   the background (CI checks only that the post is accepted).
3. **WebView2's own keys.** Copy and paste and the keys are checked in Chromium
   (CI), not in WebView2. In the app: Ctrl+Shift+C / V copy and paste once,
   plain Ctrl+C interrupts, and Ctrl+Shift+T / W / N, Ctrl+Tab and Ctrl+Alt+1..9
   are not taken by the web view first. On a German or French layout, AltGr+7
   still types `{`, and Ctrl+Alt+1 focuses the first tile.
4. **Voice:** Settings → Voice shows the library's version; download the Whisper
   model; hold the push-to-talk key and speak (a microphone and speakers).
5. **Another PC:** copy the unsigned zip there (no checkout) and note what
   SmartScreen says; an agent in a terminal tile still lists `qutty` in `/mcp`.
6. **A real agent:** + → Terminal → Claude Code (or Codex): `/mcp` lists
   `qutty`, the tile shows the agent's state, two agents in two tiles can
   message each other, and Ctrl+C in a `,` request of the PowerShell shell agent
   cancels it. Check that your own prompt still draws as before, and that
   Uninstall leaves your `$PROFILE` as it was.
7. **Kept shells across a sign-out:** with "Keep shells running after quitting"
   on, sign out and back in: the tiles start fresh shells with their history
   dimmed.
8. **The Docker sandbox** (Docker Desktop, WSL 2 backend). See
   [The Docker sandbox](#the-docker-sandbox) for what each step relies on.
   1. With Docker Desktop quit, Settings → Sandbox says "Docker Desktop is not
      running"; switched to Windows containers, it says to switch to Linux
      containers. In Linux containers mode the status turns ready.
   2. Set the project to a folder with a space in its path
      (`C:\Users\<you>\src\my app`), mode Shared container, open a sandboxed
      terminal: it starts in `/mnt/c/Users/<you>/src/my app`, `ls` lists the
      project, and a file made inside (`touch x`) shows in Explorer as yours. A
      second project gets its own folder inside.
   3. In that tile `ls -l /usr/local/bin/qutty-*` shows the two wrappers, and
      `qutty-hook say hi` makes the companion speak. Run
      `netstat -ano | findstr <port>` (the port in `echo $QUTTY_HUB`) in
      PowerShell on the host: the hub listens on `127.0.0.1` only.
   4. A sandboxed Claude Code from the + menu: `/mcp` lists `qutty`, and
      `list_peers` shows the host tiles too.
   5. A project in WSL (`\\wsl$\Ubuntu\home\<you>\proj`, with Docker Desktop's
      WSL integration on for that distro): the sandbox starts, `id` shows your
      WSL user's ids, it starts in `/home/<you>/proj`. With the integration off,
      Settings says how to turn it on.
   6. A network share (`\\server\share\proj`) is refused with why.
   7. Quit Qutty: the container stops; with "Keep running" on, it stays.
9. **WSL** (needs a distro). Settings → Agent integration lists "Claude Code
   (WSL: Ubuntu)" (and Codex, Hermes, the shell agent's zsh and bash rows);
   Install, open a new Ubuntu tile: `claude` lists `qutty` in `/mcp` and can
   message an agent in a PowerShell tile; `, list the five biggest files here`
   prints the explanation and puts the command in the prompt. Then with
   `[interop] enabled=false` in `/etc/wsl.conf` and `wsl --shutdown`: under NAT
   the rows say "Not available in this WSL setup"; with
   `networkingMode=mirrored` and the Linux relay built
   (`deno task relay:build:linux`), Install again and both work.

Report what you saw, with the log from the terminal you started Qutty in, in a
GitHub issue.

### What CI covers of the real-PC list

The checklist had 19 items. "Windows unit" is the `Unit tests (windows-x64)` job
(`deno task test`). "Build from source" is the `Build from source (Windows)` job
with `scripts/windows-selftests.ps1` on the source build and the package. "e2e
Windows" is `End-to-end (Chromium, Windows)`. All three run on GitHub's
`windows-2025` for every change.

| #  | Item                          | Checked in CI                                                                                                                                                                                                                                                                          | Still a person's (list above)                  |
| -- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 1  | The recipe                    | Build from source: the README's steps on a clean runner (setup-deno and rustup for winget), `deno task relay:build`, the app started                                                                                                                                                   | 1: the winget lines                            |
| 2  | The smoke test                | Build from source runs `windows-selftests.ps1` (menus, hub, pty, persist, notify) twice                                                                                                                                                                                                | none                                           |
| 3  | Terminals and the `+` shells  | Windows unit: cmd.exe and both PowerShells in real ConPTYs (`pty_windows_test.ts`), Windows Terminal's profiles incl. Git's and WSL's fragment profiles and the probes (`win_shells_test.ts`); the `pty` self-test; the exit banner and restart in e2e Windows (`basics_test.ts`)      | WSL tiles (9)                                  |
| 4  | Keys                          | e2e Windows and the macOS e2e job (the page as Windows): `windows_keys_test.ts` (Ctrl+Shift+T / W, Ctrl+Alt+N, Ctrl+Tab, AltGr typing, plain Ctrl+T / W / C to the shell); the menu accelerators in Windows unit (`windows_desktop_test.ts`)                                           | 3: WebView2 and a real layout                  |
| 5  | Copy and paste                | e2e Windows: a selection copied with Ctrl+Shift+C, pasted once with Ctrl+Shift+V through Chromium's own paste                                                                                                                                                                          | 3: WebView2's paste                            |
| 6  | Menus                         | Build from source: the `menus` self-test (the bar as the runtime gets it: Shell, View, Window, Help and the Ctrl accelerators)                                                                                                                                                         | 2: how it draws                                |
| 7  | Tray                          | Windows unit: the tray's menu and its Exit through the runtime's quit (`tray_test.ts`)                                                                                                                                                                                                 | 2: the icon on a taskbar                       |
| 8  | Agents in a terminal tile     | Build from source: the `hub` self-test (the relay as `qutty-mcp.exe` / `qutty-hook.exe`, a SessionStart hook, an MCP session over TCP + token; on the package, with the relay it carries); Windows unit: the relay (`relay_test.ts`), resume lines (`resume_windows_test.ts`)          | 6: a real Claude Code                          |
| 9  | The companion's transparency  | none (needs a screen)                                                                                                                                                                                                                                                                  | 2                                              |
| 10 | Links and Explorer            | Windows unit and every OS: links with drive, UNC and MSBuild paths (`links_windows_test.ts`), what Open reveals instead of running (`links_service_test.ts`)                                                                                                                           | 2: Explorer selecting the file                 |
| 11 | A notification                | Build from source: the `notify` self-test posts a toast through the runtime's `notify` on the source build and the package; it must be accepted                                                                                                                                        | 2: that it shows                               |
| 12 | Voice                         | `Voice library (Windows)`: the library built and loaded (ABI, speech)                                                                                                                                                                                                                  | 4                                              |
| 13 | The unsigned package          | Build from source: the zip built, `qutty-relay.exe` in it, the self-tests on the packaged `.exe` started outside the checkout                                                                                                                                                          | 5: SmartScreen, another PC                     |
| 14 | Kept shells                   | Build from source: `persist` (a shell kept across two launches over 127.0.0.1, the port file, the token), and between the launches the ptyd folder's ACL (`icacls`: protected, the current user alone); Windows unit: the daemon over TCP and a pipe, the relay replaced while it runs | 7: a sign-out                                  |
| 15 | The Docker sandbox            | Windows unit: the docker argv for spaces, drive roots, `\\wsl$`, shares; the hub files (`sandbox_windows_test.ts`)                                                                                                                                                                     | 8: no CI host has Docker with Linux containers |
| 16 | Agents in a WSL tile          | Windows unit and every OS: the configs, WSLENV, the probe and file scripts under a real `sh` (`hub_wsl_test.ts`); no WSL resume gets Windows hub paths (`agent_windows_test.ts`)                                                                                                       | 9: no CI host has a WSL distro                 |
| 17 | The shell agent in PowerShell | Windows unit: both PowerShells in a ConPTY with `qutty.ps1` (`shell_powershell_test.ts`): the OSC 133 / OSC 7 marks, `cmd /c exit 3` as `133;D;3`, the unread notice, a `,` request landing in the line, Ctrl+C (ETX) cancelling a request at the hub; Install with CRLF profiles      | 6: your own prompt and profile                 |
| 18 | The shell agent in Git Bash   | Windows unit: Git Bash in a ConPTY with `qutty.bash` and `qutty-agent` over `/dev/tcp`: a `,` request lands in the line and runs                                                                                                                                                       | none                                           |
| 19 | The shell agent in a WSL tile | every OS: the distro's install, its routes and the probe (`hub_wsl_test.ts`)                                                                                                                                                                                                           | 9: no CI host has a WSL distro                 |

The e2e Windows job runs every e2e file except seven whose cases press keys
Windows Terminal's set does not have, so there is nothing to check there:
`keyboard`, `motion`, `scaled_tiles` and `tile_order` use Mod+\` (no key on
Windows) or a held Ctrl+]; `launcher` checks the "Ctrl+T" label; `scm` presses
Ctrl+Enter in the commit box, which the harness spells as Ctrl+Shift+Enter
(maximize) on Windows; `web_browser` presses Ctrl+[ for Back. `windows_e2e: all`
(a dispatch input) runs them too.

**The self-hosted Windows hosts.** `windows_probe: true` (a dispatch input) runs
a short, read-only job on each and reports what it has. `win-arm64` (a Windows
11 Pro ARM64 VM, an interactive session): no WSL, no Docker, PowerShell 7.6,
Windows PowerShell 5.1, Git for Windows, Windows Terminal, Edge.
`denext-windows-x64` and `denext-windows-x64-fast` both ran on `brain` (a
Windows 11 Pro x64 PC shared with Denext's CI, an interactive session): the
same, with `wsl.exe` but WSL not installed, no Docker, PowerShell 7.6 and
Windows PowerShell 5.1, Git for Windows, Windows Terminal 1.25 and Edge (43 GB
free on C: then). With no WSL distro or Docker with Linux containers on any
host, items 15, 16 and 19 stay a person's, and no deep job (WSL or sandbox for
real) is added; one would need WSL with a distro and Docker Desktop installed on
a host, which is the host owner's call.

## Phase E: building from source

The recipe is the README's
([Windows (build from source)](../README.md#windows-build-from-source)): Git for
Windows, Deno 2.9.8, rustup with the MSVC toolchain and the Visual Studio Build
Tools' C++ workload; `deno task relay:build`; `deno task desktop`. The Denext
CLI needs no install (the tasks run it from JSR), and WebView2 ships with
Windows.

**What `deno task desktop` is.** `denext desktop run` exports the app, compiles
it with the pinned desktop runtime into a temporary bundle and starts that, in
the project folder. The bundle has the same least-privilege grants a package has
(`desktop.extraPermissions` plus Denext's baseline), not `deno run -A`. So:

- the agent hub's TCP endpoint works: Denext's baseline lets the app listen on
  loopback;
- the relay is found in the checkout through the working directory
  (`desktop/hub-relay.ts`: the module's own URL is inside the bundle); a package
  carries its own beside its `.exe`;
- the PTY daemon listens on 127.0.0.1 (Denext's baseline grants loopback both
  ways), so kept shells work in a source build and in a package.

**The CI job** ("Build from source (Windows)", ci.yml) runs on a clean runner:
setup-deno and rustup stand in for the winget lines (it checks the versions,
`deno upgrade --version 2.9.8` and `rustup default` run as written), then
`deno task relay:build`, the self-tests on the source build
(`scripts/windows-selftests.ps1`: `menus`, `hub`, `pty`, `persist` with the ptyd
folder's ACL, `notify`), the unsigned package
(`deno task desktop:package:windows --no-sign --format zip`, checked to carry
`qutty-relay.exe`) and the same four self-tests on the packaged `Qutty-x64.exe`,
started outside the checkout so its `hub` test can only use the relay the
package carries. Every step is required. It picks the self-hosted `windows-x64`
pool like the unit job; the `windows_runner` dispatch input runs both on
GitHub's `windows-2025` instead.

**The self-tests** (`QUTTY_PTY_SELFTEST`, headless, under a throwaway
`USERPROFILE` / `APPDATA` / `LOCALAPPDATA` / `TEMP`, ended by path afterwards):

| Test      | What it checks                                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `menus`   | the menu bar as Windows has it: Shell, View, Window, Help, the Ctrl accelerators (`desktop/menus-selftest.ts`)                                   |
| `hub`     | the relay installed as `qutty-mcp.exe` / `qutty-hook.exe`, a SessionStart hook and an MCP session over TCP + a token (`desktop/hub-selftest.ts`) |
| `pty`     | a ConPTY shell (the default one) starts and computes 6*7 (`desktop/pty.ts`)                                                                      |
| `persist` | the PTY daemon's round trip: a shell kept in the daemon across a quit (two launches), over 127.0.0.1, the port file and the token                |
| `notify`  | a system notification (a toast) posted through the runtime's `notify` is accepted (`desktop/notify-selftest.ts`)                                 |

### Voice

The voice library (`rullama-audio-ffi`: microphone capture, Whisper, playback,
Kokoro speech) builds on Windows x64: the README's optional step clones Rullama
next to Qutty at release.yml's `RULLAMA_REF` and runs `deno task audio:lib`,
which installs `rullama_audio_ffi.dll` into `%APPDATA%\org.qutty.Qutty\audio`.
It needs CMake (whisper.cpp), LLVM's libclang (whisper-rs' bindings) and the
network once (a static ONNX Runtime). CI's "Voice library (Windows)" job builds
it that way (about seven minutes from a cold cache) and loads it with
`scripts/check-audio-lib.ts` (ABI 2, speech). Whether a microphone records and
the speakers play is for a real PC. Without the library Qutty runs as usual and
Settings → Voice says it is not installed.

## Phase D: the desktop chrome

### Keys

Qutty honors each OS's conventions and invents no mappings. On Windows that is
Windows Terminal's set: the app's commands are Ctrl+Shift, the tiles are
Ctrl+Tab and Ctrl+Alt+1..9, and plain Ctrl+<key> always reaches the terminal
(Ctrl+C is ^C, Ctrl+V is ^V, Ctrl+W deletes a word). The table is `WINDOWS_KEYS`
in `lib/workspace/keys.ts` (the `win` key scheme, picked by
`detectKeyPlatform`); Settings → Keys, the menus, the empty window's hint and
the exit banner all show it.

| What                                | macOS | Linux        | Windows           |
| ----------------------------------- | ----- | ------------ | ----------------- |
| New terminal                        | ⌘T    | Ctrl+T       | Ctrl+Shift+T      |
| New window                          | ⌘N    | Ctrl+N       | Ctrl+Shift+N      |
| Close the focused tile              | ⌘W    | Ctrl+W       | Ctrl+Shift+W      |
| Focus tile 1..9 (bar order)         | ⌘1..9 | Ctrl+1..9    | Ctrl+Alt+1..9     |
| Next / previous in recency order    | ⌘] ⌘[ | Ctrl+] / [   | Ctrl+Tab / +Shift |
| Jump to the last used tile          | ⌘\`   | Ctrl+\`      | (none)            |
| Maximize / restore the focused tile | ⌘↩    | Ctrl+Enter   | Ctrl+Shift+Enter  |
| Cycle the pattern                   | ⌘⇧L   | Ctrl+Shift+L | Ctrl+Shift+L      |
| Move the bar                        | ⌘⇧B   | Ctrl+Shift+B | Ctrl+Shift+B      |
| SSH connections                     | ⌘⇧O   | Ctrl+Shift+O | Ctrl+Shift+O      |
| Broadcast input on / off            | ⌘⇧I   | Ctrl+Shift+I | Ctrl+Shift+I      |
| Zoom the tile in / out / reset      | ⌘= ⌘- | Ctrl+= - 0   | Ctrl+= / - / 0    |
| Copy the terminal's selection       | ⌘C    | Ctrl+Shift+C | Ctrl+Shift+C      |
| Paste into the terminal             | ⌘V    | Ctrl+Shift+V | Ctrl+Shift+V      |
| Settings                            | ⌘,    | (menu only)  | Ctrl+,            |

Where they come from: new tab, close pane, new window, next / previous tab, tab
N, copy, paste, settings and the font size keys are Windows Terminal's defaults.
Qutty's own Ctrl+Shift keys (L, B, O, I) are the same as on Linux; Ctrl+Enter
gets the Shift the rest of the set has. Windows Terminal has no "last used tab"
key, and Ctrl+Tab's first step already goes to the last used tile, so there is
none. Ctrl+Alt is AltGr on Windows: Ctrl+Alt+<digit> is taken only when the key
types no other character (AltGr+7 types `{` on a German keyboard, and that goes
to the terminal). Ctrl+Shift+C copies with the web view's clipboard;
Ctrl+Shift+V is the web view's own paste (as plain text), which xterm takes like
any paste (bracketed, and held for confirmation when it is big and broadcast).
Linux has the same two keys since Phase E (GNOME Terminal's and Konsole's);
WebKitGTK has no Ctrl+Shift+V paste of its own, so there the clipboard is read
and handed to xterm's paste, with the same bracketing.

The web tiles keep the browser's keys with Ctrl (Ctrl+L, Ctrl+R, Ctrl+F, …), as
on Linux; ⌘. (stop) is macOS only. The push-to-talk keys are Ctrl+Shift+M or
Ctrl+Shift+K, as on Linux (Ctrl+Shift+Space would reach the terminal as NUL).

macOS's `DefaultKeyBinding.dict` is read on macOS only (`desktop/pty.ts` answers
`null` elsewhere), so on Windows the terminal has no extra bindings.

### Menus

Windows has no global menu bar: Denext gives each window its own (the Linux
path, `appCapabilities().customMenus`), and every window's page keeps its own
state and tiles there. The bar:

- **Shell:** New Tile (Ctrl+Shift+T), New Tile With ▸ (the `+` menu), New Window
  (Ctrl+Shift+N), Close Tile (Ctrl+Shift+W), Close Window and End Its Shells,
  Broadcast Input (Ctrl+Shift+I), Settings… (Ctrl+,), Exit. Exit quits the app
  through its guards (the keep-shells and busy-agent questions say "Exit
  Qutty?"); Alt+F4 is the window's own close, which keeps its terminals.
- **View:** as on Linux, with the Windows accelerators (Maximize Tile
  Ctrl+Shift+Enter, Zoom In / Out / Actual Size Ctrl+= / - / 0, Next Layout
  Ctrl+Shift+L, Next Position Ctrl+Shift+B). No full-screen item.
- **Window:** Denext's (Reopen Closed Window, the open windows), then the
  window's tiles, Next / Previous Tile (Ctrl+Tab / Ctrl+Shift+Tab), Last Used
  Tile (no key), Move Tile to …. The tiles' Ctrl+Alt+1..9 is not a menu
  accelerator: Ctrl+Alt is AltGr, and the runtime matches an accelerator by the
  modifiers held, before the page sees the key, so AltGr+7 (`{` on a German
  keyboard) would focus tile 7. The page takes Ctrl+Alt+N itself, only when the
  key types nothing else, and a web view does not forward it either.
- **Help:** Qutty on GitHub, About Qutty (the OS's message box: the version, and
  a button to the project page).

The accelerators are spelled with Ctrl, so the menu shows `Ctrl+Shift+T`.

### Tray, badge, progress, jump list

- **Tray:** the same tray as Linux (`desktop/tray.ts`; the full-colour icon with
  a dark-taskbar variant). Its last item is **Exit**.
- **Waiting-agents badge:** off on Windows. Denext's `setBadge` there is a
  `"(N) "` prefix on the window titles (`badgeShows: "title"`), not a taskbar
  overlay icon, so the page and the backend set none (Settings → Agents says
  so). The taskbar flash for permission prompts (Denext's `bounce`) works.
- **App-icon progress for downloads:** off: Denext has no progress call yet;
  `progressSetter` finds none and does nothing.
- **Jump list:** none: Denext has no jump list (its Dock menu is macOS only), so
  the Dock menu has no Windows counterpart.

### Windows, companion, notifications

- **Frame:** the native title bar. Denext's hidden title bar is macOS only, so
  on Windows (and Linux, since Phase E) the page makes no room for traffic
  lights and has no drag strip. Frames (position, size, display) are Denext's
  window store, per window key, across monitors; sizes are in device-independent
  pixels where the runtime says so (`dipGeometry`).
- **The floating companion and its docks:** transparent, frameless, always on
  top, not in the taskbar, not focusable. Click-through follows
  `windowCapabilities()` (`hitRegion`, else `clickThrough` with
  `clickThroughForward`, else none); the glass card's native backdrop needs
  macOS vibrancy, so Windows gets the CSS card (Mica and Acrylic are not used).
  Transparency on Windows is the runtime's ("on a runtime that can").
- **Notifications:** agents' and downloads' go through Denext's backend `notify`
  (the `notifications` capability), as on macOS and Linux. Windows shows a toast
  only for an app with an AppUserModelID, which normally comes from an
  installer's Start-menu shortcut. A source build has no installer, so whether
  its toasts show (and under which name) is the runtime's; when the post is
  refused, the notifier logs it once and nothing else changes. A click on a
  toast brings its tile up, as elsewhere.

### The OS's words

`lib/os-labels.ts` holds them (macOS and Linux keep theirs): Show in Explorer
(links, downloads), File Explorer, the Recycle Bin (Source Control's discard of
untracked files), Exit (Shell, tray, the quit questions), Windows Credential
Manager (API keys), the taskbar, Ctrl-click.

### Gaps (asks for Denext)

- A taskbar overlay icon for the waiting-agents badge
  (`ITaskbarList3::
  SetOverlayIcon`), and taskbar progress
  (`SetProgressValue`) for downloads.
- A jump list (the Dock menu's Windows counterpart: New Window, New Terminal,
  the workspaces).
- An AppUserModelID for toasts from an unpacked (source) build, or a statement
  of what the runtime registers.
- `windowsHide` for `Deno.Command`: only Node's `child_process` passes it
  (Deno's `ext/process` drops it), so every helper the app starts (git, claude,
  taskkill, cmd.exe for a `.cmd`) is started without `CREATE_NO_WINDOW`. Whether
  that flashes a console window depends on whether the runtime's executable has
  a console; it needs a look on a real PC, and an option in the runtime.
- The menus as the runtime gets them are checked in CI (the `menus` self-test).
  Not verified on a Windows machine yet: whether the menu bar draws the
  accelerators as given, WebView2's Ctrl+Shift+V paste (Chromium's is checked by
  the Windows e2e job), and the companion's transparency
  ([Test it on a real PC](#test-it-on-a-real-pc)).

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
has. `Deno.listen` on 127.0.0.1 is in Denext's baseline grant (it lets an app
listen on loopback), so this works in `deno task desktop` and in a package; CI's
`hub` self-test runs it end to end.

**The shims: qutty-relay.** The bash + `nc -U` shims cannot run on Windows. A
small Rust program, `tools/qutty-relay` (no dependencies, about 0.3 MB), takes
their place: Qutty copies it at every start to `%USERPROFILE%\.qutty\bin` as
`qutty-mcp.exe` and `qutty-hook.exe`, and it picks its mode from its own name.
It does what the bash shims do: relays MCP's lines both ways, sends a hook's
JSON and prints the hub's reply, `qutty-hook say …` for the companion, and exits
quietly (0, nothing printed) outside Qutty or when the hub is gone. A copy in
use (an agent from an earlier run still runs `qutty-mcp.exe`) cannot be
overwritten, but Windows lets a running program be renamed: it is moved aside
(`qutty-mcp.exe.old-<pid>-<time>`, where it keeps running) and the new copy
takes its name; the copies moved aside are removed at a later start once nothing
runs them. Where the hub looks for the built relay: the package's own
`qutty-relay.exe` beside its `.exe` (the package script copies it into the
bundle, before the tree manifest and the signing, so both cover it: Denext's
`desktop.bundle.libraries` puts native libraries there the same way but takes
only libraries), then `QUTTY_RELAY`, then the checkout's
`tools\qutty-relay\target\release\qutty-relay.exe`, found from the module's URL
or, in the bundle `deno task desktop` compiles, from the working directory when
that is a Qutty checkout. Without it the hub still runs, but no agent can reach
it, and the log says how to build it. Packaging stops when the relay is not
built (`deno task relay:build` first).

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

**Not on Windows yet:** the shell agent in Command Prompt (it has no hooks for
it; Settings says so). The hub inside WSL tiles, the shell agent in PowerShell,
Git Bash and WSL, and Hermes are below in
[WSL, the shell agent and Hermes](#wsl-the-shell-agent-and-hermes). The Docker
sandbox's tiles reach the hub too, over the same TCP endpoint: see
[The Docker sandbox](#the-docker-sandbox).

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

### WSL, the shell agent and Hermes

**The hub inside WSL tiles** (lib/hub/wsl.ts). An agent started inside a WSL
tile (`claude` in Ubuntu) reaches the hub through interop: WSL can start Windows
programs, and a Windows program's 127.0.0.1 is the Windows loopback the hub
listens on. So the agent's config in the distro points at the Windows relay by
its Linux path, from `wslpath -u`:

| Where (inside the distro)   | Command                                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------------- |
| Claude Code and Codex hooks | `'/mnt/c/Users/Jane Doe/.qutty/bin/qutty-hook.exe' claude` (`… codex`): sh, as on Linux       |
| MCP `command` (all three)   | `/mnt/c/Users/Jane Doe/.qutty/bin/qutty-mcp.exe`                                              |
| Codex `env_vars`            | `QUTTY_SOCK`, `QUTTY_TILE_ID`, `QUTTY_HUB`, `QUTTY_TILE_TOKEN`, `WSLENV`                      |
| Hermes `env`                | the same five, each `${NAME}`                                                                 |
| The tile's environment      | `WSLENV=QUTTY_HUB:QUTTY_TILE_TOKEN:QUTTY_TILE_ID` (after any `WSLENV` of yours), set at spawn |

`WSLENV` lists the variables WSL copies between Windows and Linux. A WSL tile
gets the hub's three with no flag, which means both ways: into the distro when
`wsl.exe` starts, and from the agent back out to `qutty-mcp.exe` when it starts
the relay (with `/u` alone they would never reach the relay). Codex and Hermes
start an MCP server with only the variables they are told to pass on, so
`WSLENV` is one of them; Claude Code passes its whole environment. None of these
is a path, so none needs `/p`.

The files are the distro's own: `~/.claude.json`, `~/.claude/settings.json`,
`~/.codex/config.toml`, `~/.hermes/config.yaml` in the Linux home, written by
the same installer as on Linux, through Settings → Agent integration's Install
button and only then. Each file operation runs inside the distro
(`wsl.exe -d <distro> --exec /bin/sh -c …`: `cat`, an atomic `mv`, `chmod`,
`readlink -f`), so a symlinked dotfile is edited at its target, as on Linux;
what Install created is recorded in the distro's `~/.qutty/integration.json`.
The rows ("Claude Code (WSL: Ubuntu)", …; Hermes's when `~/.hermes` or `hermes`
is there) appear when the panel opens, which starts the distros once to probe
them (`wsl.exe -d <distro> --exec /bin/sh -c <probe>`: the home folder,
`/proc/sys/fs/binfmt_misc/WSLInterop`, `uname -r`, `wslinfo --networking-mode`,
`wslpath -u`); Qutty's start does not.

**When interop is off** (`[interop] enabled=false` in `/etc/wsl.conf`, so no
`WSLInterop` entry), the Windows relay cannot run in the distro. The config then
points at qutty-relay built for Linux (`deno task relay:build:linux`:
`x86_64-unknown-linux-musl`, static, linked by `rust-lld`; it needs
`rustup target add x86_64-unknown-linux-musl`), which Qutty copies, when it was
built, to `%USERPROFILE%\.qutty\bin\linux\qutty-mcp` and `qutty-hook`
(`/mnt/c/…/bin/linux/qutty-mcp` in the distro). It gets `QUTTY_HUB` straight
from the tile and connects to 127.0.0.1, which reaches Windows only where the
distro shares Windows' network:

| WSL setup                                   | With interop  | Interop off                                    |
| ------------------------------------------- | ------------- | ---------------------------------------------- |
| WSL 1                                       | the exe       | the Linux relay                                |
| WSL 2, `networkingMode=mirrored`            | the exe       | the Linux relay                                |
| WSL 2, NAT (the default)                    | the exe       | not available: the row says why and what to do |
| Windows' drives not mounted (automount off) | not available | not available                                  |

Mirrored networking: Microsoft documents that in mirrored mode (Windows 11 22H2
and later, `networkingMode=mirrored` under `[wsl2]` in `.wslconfig`) "the
Windows host and WSL2 VM can connect to each other using `localhost`
(127.0.0.1)", IPv4 only, which is what the hub uses. So the Linux relay works
there, and Qutty offers it (the mode comes from `wslinfo`, or `.wslconfig` on an
older WSL). Under NAT the distro has its own loopback; the hub listens on
Windows' 127.0.0.1 only and does not open itself to the WSL network, so that
case stays unavailable. CI's runners have no WSL: the pure parts are unit-tested
(tests/hub_wsl_test.ts, including the probe and file scripts under a real `sh`
on Linux), and a test that probes the machine's distros runs where there are
any.

**The shell agent on Windows.** The shell agent's plugins tell the terminal four
things through OSC sequences (lib/shell-marks.ts, lib/osc7.ts), and talk to the
hub for `,` requests and the unread notice:

| Signal                | Sequence                                               | zsh     | bash           | PowerShell                      |
| --------------------- | ------------------------------------------------------ | ------- | -------------- | ------------------------------- |
| prompt starts         | `OSC 133;A`                                            | precmd  | PROMPT_COMMAND | the `prompt` function           |
| input starts          | `OSC 133;B`                                            | (none)  | (none)         | the end of the prompt           |
| command starts (busy) | `OSC 133;C;cmdline_url=<line>`                         | preexec | (none)         | `PSConsoleHostReadLine` returns |
| command ends (idle)   | `OSC 133;D;<exit>[;cmdline_url=<line>][;duration=<s>]` | precmd  | PROMPT_COMMAND | the next `prompt`               |
| the folder            | `OSC 7;file://<host>/C:/Users/me`                      | (none)  | (none)         | each `prompt`                   |

`resources/shell/qutty.ps1` (Windows PowerShell 5.1 and PowerShell 7, ASCII so
5.1 reads it right) wraps `prompt` and `PSConsoleHostReadLine`, and binds
PSReadLine's Enter: a line starting with `,` goes to the hub over TCP + token
(the same lines `qutty-agent` sends, `"shell":"powershell","os":"Windows"`), the
explanation prints under it and the proposal replaces the buffer; any other line
is accepted with the function Enter had. The exit status is 0 when `$?` says it
succeeded, else the program's code when the command changed `$LASTEXITCODE`,
else 1; `$?` and `$LASTEXITCODE` are put back before your own prompt runs.
Settings → Agent integration's PowerShell row adds one line, between marker
comments, to Windows PowerShell's and (when installed) PowerShell 7's `$PROFILE`
(`Documents\WindowsPowerShell\…` and
`Documents\PowerShell\Microsoft.PowerShell_profile.ps1`, under the Documents
folder Windows records, which OneDrive may have moved):

```powershell
if (($env:QUTTY_SOCK -or $env:QUTTY_HUB) -and (Test-Path -LiteralPath "$env:USERPROFILE\.qutty\shell\qutty.ps1")) { . "$env:USERPROFILE\.qutty\shell\qutty.ps1" }
```

Only on Install; Uninstall removes exactly it. A profile runs only under an
execution policy that allows local scripts (Windows PowerShell on Windows 10 and
11 defaults to Restricted; the row says how to change it, Qutty does not). A
UTF-8 byte-order mark is kept; a UTF-16 profile is refused, not rewritten. The
Git Bash row is the bash one: the block goes into `%USERPROFILE%\.bashrc` (and
`.bash_profile` when it exists) with the plugin as
`'C:/Users/Jane Doe/.qutty/shell/qutty.bash'`, and `qutty-agent` reaches the hub
with bash's `/dev/tcp`. Command Prompt has no prompt or line-editing hooks: its
row says it is not supported. CI starts PowerShell 7 and Windows PowerShell in a
ConPTY with the module loaded and checks the marks, the unread notice and a
request against a fake hub (tests/shell_powershell_test.ts).

**Hermes.** Its Windows installer (`iex (irm …/install.ps1)`, the `+` menu's
install on demand) is native, not WSL: it installs into `%LOCALAPPDATA%\hermes`
and keeps `config.yaml` there (or under `HERMES_HOME`). So the Hermes row on
Windows writes `%LOCALAPPDATA%\hermes\config.yaml` with `qutty-mcp.exe`'s
Windows path. A Hermes installed inside a WSL distro gets its own row there,
like Claude Code and Codex. Its messages ("is not valid YAML", "already
configures an MCP server named qutty") name the file they are about: the full
Windows path, or `Ubuntu: ~/.hermes/config.yaml` for a distro's.

**The shell agent inside WSL tiles.** Each distro gets "Shell agent (zsh, WSL:
Ubuntu)" and "(bash, …)" rows. Install, and only Install, copies the plugins and
`qutty-agent` into the distro's own `~/.qutty` (`shell/qutty.zsh`,
`shell/qutty.bash`, `bin/qutty-agent`) and adds the Linux rc line to its
`~/.zshrc` or `~/.bashrc` (and `~/.bash_profile` when it exists), all through
`wsl.exe -d <distro> --exec /bin/sh`. The tile's `WSLENV` already brings
`QUTTY_HUB` and `QUTTY_TILE_TOKEN` in. How `qutty-agent` reaches the hub:

| WSL setup                            | Route                                                               |
| ------------------------------------ | ------------------------------------------------------------------- |
| interop on (drives mounted)          | `printf '%s\n' "$line" \| '/mnt/c/…/qutty-hook.exe' send <seconds>` |
| interop off, WSL 1 or mirrored WSL 2 | bash's `/dev/tcp/127.0.0.1/<port>` (no Linux relay needed)          |
| interop off, WSL 2 NAT               | not available: the row says why and what to change                  |

With interop, Install writes the relay's path to the distro's
`~/.qutty/hub-relay`; `qutty-agent` reads it from beside its own folder and
sends each line through `qutty-hook.exe send <seconds>` (the relay's mode that
sends one line and prints every line back until the hub closes). On the TCP
route the file is removed. When the copies in the distro are older than this
Qutty's, or the route changed, the row says "Out of date" and Install refreshes
them.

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
- **Docker sandbox.** Works with Docker Desktop in Linux containers mode; see
  [The Docker sandbox](#the-docker-sandbox).

The shell calls run without COM initialization. Plain files, folders and URLs
work. A shell extension that needs an apartment may fail, and its error says so.

## The Docker sandbox

Settings → Sandbox → Shared container runs sandboxed tiles in one Docker
container per workspace, as on macOS (`lib/sandbox/windows.ts` holds the Windows
rules, `desktop/sandbox.ts` runs them). It needs **Docker Desktop with Linux
containers**.

- **Finding Docker.** `docker.exe` on `PATH`, else
  `%ProgramFiles%\Docker\Docker\resources\bin` or the per-user
  `%LOCALAPPDATA%\Programs\Docker\Docker\resources\bin`. `docker info` tells the
  states apart, and Settings says which: not installed, not running ("Start
  Docker Desktop…"), or Windows containers mode ("…Switch to Linux containers").
  Every docker command runs in a hidden ConPTY, like the rest of the app's
  programs; a sandboxed tile is `docker exec -it …` through the same PTY path as
  any program (no change to `desktop/pty.ts`).
- **Mounts.** `-v <Windows path>:<target>`, which Docker Desktop's CLI takes as
  is. No shell sits in between, so a space needs no quoting. For
  `C:\Users\Jane Doe\src\my app` the container is created with:

  ```
  docker run -d --init --name qutty-sandbox-main --hostname qutty-sandbox
    --label org.qutty.sandbox=1 --label org.qutty.config=<hash> --user 0:0
    -e HOME=/root -e IS_SANDBOX=1
    --mount type=volume,source=qutty-sandbox-home,target=/root
    -v "C:\Users\Jane Doe\.qutty\sandbox:/opt/qutty:ro"
    -v "C:\Users\Jane Doe\src\my app:/mnt/c/Users/Jane Doe/src/my app"
    -w "/mnt/c/Users/Jane Doe/src/my app"
    node:22-bookworm sh -c <entry script> qutty-sandbox /opt/qutty/bin
  ```

  (the quotes show where each argument starts and ends; none are passed). Each
  project is mounted at its own path, as macOS mounts a project at its host
  path: a drive folder in WSL's form (`C:\…` → `/mnt/c/…`, what a WSL user sees
  too), a WSL folder at its Linux path. The home volume is shared by every
  project, so this keeps the agents' per-folder state apart (Claude Code's
  `~/.claude/projects/<folder>`, Codex's threads by folder): resuming in one
  project never offers another's sessions. A tile opened in a subfolder starts
  in the same subfolder inside. A WSL folder the sandbox needs for itself (`/`,
  `/root`, `/home/qutty`, `/opt`, `/mnt`, `/usr`, …) is refused. A project
  inside WSL (`\\wsl$\<distro>\…` or `\\wsl.localhost\<distro>\…`) cannot be
  mounted by `docker.exe`: its container is created by the docker CLI inside
  that distro (`wsl.exe -d <distro> --exec docker run …`, the same engine
  through Docker Desktop's WSL integration), with the distro's own path and the
  other mounts as `/mnt/c/…`. If that distro has no docker, Settings says to
  turn on Docker Desktop → Settings → Resources → WSL integration for it. A
  network share (`\\server\share\…`) is refused, with that reason.
- **User.** Windows has no uid or gid (`getuid`/`getgid` are POSIX only and are
  not called). On a drive folder the tiles run as root, as on macOS: Docker
  Desktop's file sharing gives the files they make to your Windows user,
  whatever their uid inside. On a folder inside WSL the Linux file system keeps
  the uid, so the tiles run as the distro's default user (`id -u` / `id -g`
  asked once through `wsl.exe`; 1000:1000 when that cannot be asked), set up
  inside as on native Linux, with their home at `/home/qutty`.
- **The hub.** A sandboxed tile gets `QUTTY_HUB=host.docker.internal:<port>` and
  its own `QUTTY_TILE_TOKEN`, passed to `docker exec` by name (never on a
  command line). Docker Desktop forwards `host.docker.internal` to the host's
  loopback: its backend opens the connection on the host, as any program would,
  so the hub's TCP endpoint stays on `127.0.0.1` only. It is never bound to
  `0.0.0.0` or to a LAN address, and every connection still has to send a live
  tile's token first. This is the same path the macOS sandbox has always used.
  Turning the sandbox's network off (`--network none`) cuts the hub off too, as
  on macOS.
- **The shims inside.** The hub's own `~/.qutty` holds Windows files
  (qutty-relay `.exe`s, configs with backslash paths). For the container the hub
  also writes `~/.qutty\sandbox`: the bash shims `qutty-mcp` and `qutty-hook`
  (they reach the hub over bash's `/dev/tcp`, else `nc`), and the Claude Code,
  Codex, OpenCode and dsh configs that name them, all with LF line ends and
  Linux paths. It is mounted read-only at `/opt/qutty`. The container's entry
  script makes `/usr/local/bin/qutty-mcp` and `qutty-hook` wrappers that run
  those scripts with `bash`, so a mount that loses the execute bit does not
  matter. No Linux build of qutty-relay is needed. The image needs `bash`, as on
  macOS.
- **Shells and agents.** A picked Git Bash (or another POSIX shell) runs as its
  name inside. PowerShell, cmd and WSL picks get the container's default shell
  (bash, else sh). An agent runs by its bare name (`claude.cmd` → `claude`).
- **Stopping with the app.** The keepalive (`docker exec -i … sh`) ends when the
  app's hidden ConPTY closes. "Keep running" types `keep` and Enter into it, and
  the script accepts the line with its carriage return.

**What CI checks:** the pure parts only (`tests/sandbox_windows_test.ts`): the
docker argv for paths with spaces, `\\wsl$`, `\\wsl.localhost` and shares; the
Docker-state messages; the user choice; where a tile starts; the hub's container
paths and Linux files (and, on the Windows runner, the files the hub writes and
the wiring a sandboxed agent gets). GitHub's Windows runner has Docker in
Windows containers mode only, so no Linux container runs there; item 8 of
[Test it on a real PC](#test-it-on-a-real-pc) is the real check.

## Phase A: terminals

A terminal is a ConPTY opened by the runtime (3.0.0-denext.36), the same
`Deno.openPty` call as on macOS and Linux. What is Windows' own is in
`lib/shells/windows.ts` (pure), `desktop/win-shells.ts` (detection) and the
Windows branches of `desktop/pty.ts`.

What Windows CI checks: the unit job runs real ConPTY terminals with cmd.exe and
PowerShell, a batch file with hostile arguments, the registry reads, and the
shell daemon over a real named pipe (`tests/pty_windows_test.ts`,
`tests/ptyd_pipe_test.ts`), next to the parsers and the detection over fixture
files, which run on every OS (`tests/win_shells_test.ts`). The whole app's
terminal path runs in Phase E's CI job (the `pty` self-test, on the source build
and on the package).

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
Windows (a shell kept over loopback TCP and over a named pipe, found again with
its output and its variables); the path through the whole app is the `persist`
self-test below, which CI requires on the source build and on the package.

- **For now it listens on 127.0.0.1**, on a port Windows picks, as the agent hub
  does (`lib/ptyd/tcp.ts`, `desktop/ptyd-tcp.ts`). The app finds it through the
  port file `ptyd-<v>.port` (`<v>` the protocol version:
  `{ v, port, token,
  pid }`) in the per-user state folder
  `%LOCALAPPDATA%\org.qutty.Qutty\ptyd` (local, not roaming). The token (32
  random bytes, new at each daemon start) never crosses the connection: both
  sides prove they know it, as Denext's detached sidecars do. The app sends
  `hello <nonce>`; the daemon answers `challenge <its nonce> <proof>`; the app
  checks that proof before it sends anything else, then sends `auth <proof>`;
  the daemon checks it and answers `ok`. A proof is HMAC-SHA256 with the token
  over `qutty-ptyd-v1|<server or client>|<app nonce>|<daemon nonce>` (WebCrypto,
  checked with `crypto.subtle.verify`), so a proof from another connection or
  for the other side does not pass. A failed proof, a malformed or overlong line
  (over 256 bytes), or no handshake within 5 seconds closes the connection
  before a request is read. Then the protocol is the same as on macOS and Linux
  (protocol 1, `features`). A process that took the port (between the app's lock
  check and its connect) gets a nonce and nothing secret: no token, no
  terminal's environment.
- **The folder admits only you.** It is made with a protected ACL that has one
  entry, full control for the current user's SID, inherited by the files in it
  (not the Administrators or SYSTEM that a profile folder also admits). Where
  that cannot be set, the folder keeps the ACL it inherits, the log says so, and
  the token is as private as your profile. Any program of any user can reach the
  port, but nothing gets past it without the token.
- **One daemon per version, and stale files.** The daemon holds an exclusive
  lock on `ptyd-<v>.lock` beside the port file for its whole life (the OS
  releases it when the daemon exits, crashed or killed), and only the lock's
  holder writes the port file. A second daemon (two launches at once) finds the
  lock taken and exits; the app connects only when the lock is held, so a port
  file left by a daemon that died (whose port may belong to another program by
  now) is never connected to, and the next daemon replaces it. At its exit the
  daemon removes the port file, then lets go of the lock.
- **The named pipe stays behind a switch** for when Denext can grant the app's
  own pipes (ask D1): `\\.\pipe\org.qutty.Qutty.<user>.ptyd-<v>` (`<user>` is a
  hash of the profile folder), served through Denext's local IPC with an ACL
  that admits this user only. `QUTTY_PTYD_TRANSPORT=pipe` tries it for one run;
  `WINDOWS_PTYD_TRANSPORT` in `lib/ptyd/tcp.ts` makes it the default.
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
- **Why not the pipe today.** No build can open it: the runtime checks a pipe
  path like a unix socket path (read and write access to it and the network
  grant `unix:<path>`), the pipe's name has the per-user hash in it, and
  `desktop.extraPermissions` can neither name a per-user path nor differ by OS.
  `deno task desktop` does not help: `denext desktop run` compiles the app with
  the same grants as a package. Loopback TCP needs none of that: Denext's
  baseline grants 127.0.0.1 both ways, and the files go through kernel32 like
  every file the app writes. If the daemon still cannot start, the shells run in
  the app (they end at quit), the app's ordinary fallback; the log says
  `pty: no PTY daemon`.

### Limits of Phase A

- Resuming an agent after a restart types a line for the tile's shell
  (lib/agent/resume.ts): PowerShell's `Set-Location -LiteralPath …; if ($?)`,
  cmd.exe's `cd /d` (`pushd` for a UNC folder), POSIX `cd --`; after the shell
  daemon died the line is written for the fresh shell too. The Windows hub's
  Codex overrides are TOML literal strings, so the typed line has no `"` (which
  cmd.exe and Windows PowerShell 5.1 pass on badly). A WSL tile's resume gets no
  hub arguments (they are Windows paths). CI types these lines into real cmd.exe
  and PowerShell shells (`tests/resume_windows_test.ts`).
- The sandbox (Docker), ssh tiles, links, skins and source control are Phase C.
- `LANG` is not set, as above: a Git Bash or WSL shell takes its locale from its
  own configuration.
- A Windows Terminal profile's own arguments and starting folder are not used,
  only its program.

### Self-tests

The app's own checks (`QUTTY_PTY_SELFTEST=1`, `persist`, `detach`, `menus`,
`hub`) are ported: what they type is each shell's own syntax (PowerShell,
cmd.exe or a POSIX shell, `lib/shells/windows.ts`), and nothing in them needs
libc. `scripts/windows-selftests.ps1` runs them headless under a throwaway
profile, so your own app data and kept shells are untouched (the daemon's port
file and lock are in the throwaway `LOCALAPPDATA`, so it is a different daemon;
`DENO_DIR` keeps Deno's cache where it is), and CI runs that script
([Phase E](#phase-e-building-from-source)):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows-selftests.ps1                 # menus, hub, pty, persist
powershell -ExecutionPolicy Bypass -File scripts\windows-selftests.ps1 -Tests persist  # the daemon's round trip alone
powershell -ExecutionPolicy Bypass -File scripts\windows-selftests.ps1 -Exe dist\Qutty-x64\Qutty-x64.exe  # the package
```

Each test logs `… self-test: OK` and exits 0, or `FAILED` and exits 1. `detach`
(a window closes and reopens on its shell) has not been tried headless and is
not in the script.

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

## Coding tiles

Coding tiles (Claude Code, Codex, Antigravity, Ollama, Anthropic API) work on a
source build. Each CLI runs as a piped child process instead of in a hidden PTY:
an `.exe` directly, npm's `.cmd` shims through cmd.exe with Qutty's escaped
command line. Windows paths, Claude Code's `%USERPROFILE%\.claude\projects`
slugs and the resume line per shell (PowerShell, cmd.exe) are handled. Details
and limits: [Coding tiles → Windows](coding-tiles.md#windows).
