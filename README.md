# Qutty

[![CI](https://github.com/Brainwires/qutty/actions/workflows/ci.yml/badge.svg)](https://github.com/Brainwires/qutty/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Brainwires/qutty)](https://github.com/Brainwires/qutty/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A tiling terminal for macOS and Linux. Every terminal lives in one window, and
the one you are using gets the most space: in the cascade layout, tiles shrink
the longer they go unused, so your working set stays big and the rest step back.
Terminals that don't fit move to the switcher bar.

Website: <https://qutty.org>

![Qutty cascade tiling workspace with three live terminals and the desktop companion](docs/screenshots/cascade-workspace.png)

_Cascade layout with three live terminal tiles and the interactive companion
celebrating a completed build._

## Screenshots

### Coding Agents & Built-in Web Browser

![Qutty running a Claude Code agent tile alongside a terminal and the built-in web browser](docs/screenshots/coding-and-browser.png)

_Headless Claude Code chat tile with inline diff approval alongside a terminal
and Qutty's built-in web browser._

### Built-in Editor & Source Control

![Qutty Columns layout with the built-in Markdown preview editor and Source Control diff view](docs/screenshots/editor-and-source-control.png)

_Columns layout pairing the built-in Code / Markdown Preview / WYSIWYG / Hex
editor with the Source Control tile._

### Skins & Companion Looks

![Qutty using the Classic 90s skin in Cascade layout with the Puppy companion](docs/screenshots/classic-skin.png)

_The built-in Classic skin (late-90s beveled window chrome) with the Puppy
companion look._

## Features

- **A one-minute tour** for new users, on the first launch. Take it again from
  Help → Take the Tour or Settings → General.
- **Cascade layout.** The focused terminal is largest, the previous one second
  largest, and so on.
- **Seven layout patterns**: cascade (dwindle), spiral, master-stack, columns,
  rows, grid and monocle, with animated transitions.
- **Switcher bar**, horizontal or vertical, holding the terminals that overflow
  the cluster.
- **Tile groups**, like a browser's tab groups: name and colour a set of tiles,
  collapse it to its label in one click, move it to another window, save it as a
  layout ([docs/tile-groups.md](docs/tile-groups.md)).
- **Tiled or free-form, per workspace**: let Qutty lay the tiles out, or switch
  to the free-form view and move, resize, overlap, cascade and arrange them as
  windows inside the workspace.
- **Startup and saved layouts**: Qutty brings back the last session like a
  browser (web tiles at their pages, terminals in their folders, Coding tiles,
  the maximized window), or opens a saved layout, or one empty window. Window →
  Save Layout… keeps a window's arrangement; the built-in "Code + browse +
  terminal" opens a maximized window with a web tile and a terminal on top and
  Claude Code across the bottom
  ([docs/startup-layouts.md](docs/startup-layouts.md)).
- **Minimize, Maximize and Restore** on every tile: a minimized tile waits in
  the switcher bar with its shell running.
- **Always on Top** per window (Window menu, or the layout menu), remembered by
  its workspace across launches
  ([docs/always-on-top.md](docs/always-on-top.md)).
- **Activity at a glance**: an unfocused tile shows new output, a running
  command, a bell, a failed or a finished command on its header and border,
  titled by what the program calls itself.
- **Six themes**, three dark and three light, switched live.
- **Skins** that change how the chrome is drawn, not just its colours: the
  built-in Classic turns every tile into a late-90s child window, and you can
  write your own in CSS ([docs/skins.md](docs/skins.md)). Tile window buttons go
  left or right, titles left, center or right.
- **Coding agents, two ways**: + → Terminal runs Claude Code, Codex, Gemini CLI,
  Antigravity, opencode, aider and others in a plain terminal tile; + → Coding
  opens Qutty's chat view with the agent running headless (Claude Code, Codex,
  Antigravity over ACP, a local Ollama model, the Anthropic API:
  [docs/coding-tiles.md](docs/coding-tiles.md)). Either way the tile shows the
  agent's name and whether it is working or waiting for you, and agents in
  different tiles can message each other over a per-terminal MCP server. A tool
  that is not installed yet is still listed: pick it and Qutty offers to install
  it the vendor's official way, in a terminal tile you watch, then opens it.
- **Source Control** in a tile with Visual Studio / VS Code parity: unified &
  side-by-side diffs, hunk staging, inline 3-way merge conflict resolution (Ours
  / Theirs / Both), commit history search, cherry-pick, revert, soft/mixed
  reset, branch merge & rebase, tag management, stashes, git worktrees, and
  one-click open in Qutty's built-in Editor
  ([docs/source-control.md](docs/source-control.md)).
- **Fleet awareness & built-in Fleet CI Dashboard tile**: live switcher-bar pool
  health indicator when [Fleet](https://github.com/Brainwires/fleet) is running,
  plus an interactive Fleet tile showing runner pools, live jobs, recent runs
  (with guarded Re-run Failed / Cancel / Open in Web Tile), machine telemetry,
  and event journal ([docs/fleet.md](docs/fleet.md)).
- **Built-in Install & Upgrade Manager**: check for updates and install or
  upgrade **Qutty**, **Denext** (both the Denext CLI and independent
  signed-channel **Denext Runtime** upgrades via `denext runtime upgrade`
  without a full Denext release), and **Fleet** directly from Settings → General
  or the Command Palette.
- **Built-in VS Code-style Editors**: Code / Text editor (line-number gutter,
  Find & Replace, file explorer sidebar), split live **Markdown Preview**,
  **Markdown WYSIWYG** visual rich-text editor, and **Hex View / Editor** with
  inline byte editing and hex/ASCII search ([docs/editor.md](docs/editor.md)).
- **Built-in RTCI Access (formerly ReachMyDevice) remote desktop client** (no
  install needed): sign in at `reachmy.dev` or open the `reachmy.dev` console
  internally in a Qutty web tile, and connect directly to end-to-end-encrypted
  remote desktops inside your tiling workspace
  ([docs/reachmydevice.md](docs/reachmydevice.md)). Install `rmdd` on machines
  you want to reach — and optionally self-host your own rendezvous + TURN server
  — from
  [github.com/Brainwires/reachmydevice](https://github.com/Brainwires/reachmydevice).
- **VNC & Windows Remote Desktop (RDP) connection managers**: built-in RFB 3.8
  VNC viewer tiles (TigerVNC, TightVNC, RealVNC, Apple Screen Sharing, `x11vnc`,
  WayVNC, QEMU/KVM, and `websockify`), plus saved Windows RDP connections with
  `.rdp` import/export, OS Keychain password storage, and native launch via
  `mstsc.exe`, Windows App, FreeRDP, or Remmina
  ([docs/remote-desktop.md](docs/remote-desktop.md)).
- **Adjustable font** typeface and size.
- **Your macOS key bindings** (`DefaultKeyBinding.dict`) work inside the
  terminal.
- Real shells through a PTY, rendered with xterm.js (WebGL when available).

## Install

### macOS

With [Homebrew](https://brew.sh):

```sh
brew tap brainwires/tap
brew trust --cask brainwires/tap/qutty   # Homebrew 7+ asks you to trust casks from other taps
brew install --cask brainwires/tap/qutty
```

Or download the `.dmg` for your Mac from the
[latest release](https://github.com/Brainwires/qutty/releases/latest): `arm64`
for Apple Silicon, `x86_64` for Intel. Open it and drag Qutty to Applications.
Builds are signed with a Developer ID and notarized by Apple.

### Linux

Each [release](https://github.com/Brainwires/qutty/releases/latest) has an
AppImage, a `.deb` and a tarball for `x86_64` and `arm64`. The window is
WebKitGTK, so the machine needs `libwebkit2gtk-4.1-0` and `libgtk-3-0` (Ubuntu
22.04+, Debian 12+, Fedora's `webkit2gtk4.1`). The `.deb` installs them for you.

Debian and Ubuntu:

```sh
sudo apt install ./Qutty-<version>-x86_64.deb   # or -arm64.deb
qutty
```

The package puts Qutty in `/usr/lib/qutty`, links `/usr/bin/qutty` and adds a
launcher and icon (listed with the terminal emulators).

Any distribution, with the AppImage:

```sh
chmod +x Qutty-<version>-x86_64.AppImage
./Qutty-<version>-x86_64.AppImage
```

It mounts itself with FUSE (`fusermount`, from the `fuse3` package, which most
desktops have); without it, run it with `--appimage-extract-and-run`. The
tarball holds the same app as a folder: unpack it and run `Qutty-x64/Qutty-x64`
(or `Qutty-arm64/Qutty-arm64`). Each file has a `.sha256` beside it
(`sha256sum -c Qutty-….sha256`).

Qutty also runs on Linux from source (see Development).

### Windows (build from source)

There is no Windows download yet: a release waits for a code-signing
certificate. Qutty builds and runs from source on Windows 10 and 11 (x64). CI
runs this recipe on a clean Windows machine for every change (the "Build from
source (Windows)" job), self-tests included. What works, what does not yet, and
how each part is built: [docs/windows.md](docs/windows.md).

**1. Prerequisites, once.** In PowerShell (any shell works for winget):

```powershell
winget install -e --id Git.Git            # Git for Windows: Git Bash runs Claude Code's hooks
winget install -e --id DenoLand.Deno
winget install -e --id Rustlang.Rustup    # Rust, for the agent hub's relay (and the voice library)
winget install -e --id Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

The last line is the Visual Studio Build Tools with the C++ workload: Rust's
MSVC toolchain links with it. Then open a **new** terminal (so `PATH` has the
new tools) and pin Deno to the version the desktop runtime is built for:

```powershell
deno upgrade --version 2.9.8
rustup default stable-x86_64-pc-windows-msvc
deno --version    # deno 2.9.8 (… x86_64-pc-windows-msvc)
```

The Denext CLI needs no install: the `deno task …` commands fetch it (and the
pinned desktop runtime, once) from JSR. The window is Microsoft Edge WebView2,
which Windows 10 and 11 already have (if not:
`winget install -e --id Microsoft.EdgeWebView2Runtime`).

**2. Get the source and build the relay.**

```powershell
git clone https://github.com/Brainwires/qutty.git
cd qutty
deno task relay:build     # tools\qutty-relay: the agent hub's shims (cargo, about a minute)
```

**3. Run it.**

```powershell
deno task desktop
```

The first start downloads the dependencies and the runtime, then exports the app
(a few minutes); later starts are quicker. Optional: the same smoke test CI
runs, headless, under a throwaway profile (your own settings are untouched), and
a local unsigned build you can start without the source:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows-selftests.ps1
deno task desktop:package:windows --no-sign --format zip
dist\Qutty-x64\Qutty-x64.exe     # also zipped: dist\Qutty-x64-windows.zip
```

The package is **unsigned**. Started from the folder you built it in, it runs;
copied to another PC (or unzipped from a download), SmartScreen says "Windows
protected your PC": choose **More info → Run anyway**, or unblock the files
first (`Get-ChildItem -Recurse Qutty-x64 | Unblock-File`). Only do that for a
build you made yourself. Antivirus may also scan the new `.exe` on its first
start, which makes it slow once. The package carries the agent hub's relay
(`qutty-relay.exe` beside the `.exe`; build it first with
`deno task relay:build`), so its agents reach the hub from any folder.
`deno task desktop` is the way to run Qutty for now
([docs/windows.md](docs/windows.md)).

**Voice (optional).** Push-to-talk and the companion's on-device voice (Whisper,
Kokoro) need the voice library. Without it Qutty runs as usual, and Settings →
Voice says "Audio library not installed". To build it (about ten minutes; it
needs CMake and LLVM, and fetches ONNX Runtime once), from the `qutty` folder:

```powershell
winget install -e --id Kitware.CMake
winget install -e --id LLVM.LLVM
# a new terminal, back in the qutty folder:
git clone https://github.com/Brainwires/rullama-framework.git ..\rullama-framework
git -C ..\rullama-framework checkout 30458c1cd77e7252407f8aba03e7b0c8094d843d
deno task audio:lib
```

It installs `rullama_audio_ffi.dll` into `%APPDATA%\org.qutty.Qutty\audio`,
where Qutty finds it at its next start. The models are downloaded from Settings
→ Voice on first use.

**Where Qutty keeps its data on Windows:**

| What                                                         | Where                                                                       |
| ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| Settings, sessions, skins, companion looks, downloads, voice | `%APPDATA%\org.qutty.Qutty`                                                 |
| The agent hub's shims and per-session files                  | `%USERPROFILE%\.qutty` (`bin\qutty-mcp.exe`, `bin\qutty-hook.exe`)          |
| The companion's per-process files                            | `%TEMP%\qutty\<pid>`                                                        |
| API keys                                                     | Windows Credential Manager                                                  |
| The private keys of Qutty's passkeys                         | The TPM, else the Software Key Storage Provider                             |
| Agent integration (only when you install it from Settings)   | `%USERPROFILE%\.claude.json`, `.claude\settings.json`, `.codex\config.toml` |
| The shell daemon's port file (kept shells)                   | `%LOCALAPPDATA%\org.qutty.Qutty\ptyd` (only you can open it)                |
| Deno's cache, the Denext runtime                             | `%LOCALAPPDATA%\deno`                                                       |

Closing a window keeps its terminals running while Qutty runs (in the tray);
quitting ends them, or keeps them in the shell daemon for the next start when
you choose "Keep Shells Running" (they end when you sign out).

**Keys.** Windows Terminal's: the app's commands are Ctrl+Shift, so plain
Ctrl+<key> always reaches the terminal (Ctrl+C is ^C).

| What                                | Keys                        |
| ----------------------------------- | --------------------------- |
| New terminal / new window           | Ctrl+Shift+T / Ctrl+Shift+N |
| Close the focused tile              | Ctrl+Shift+W                |
| Focus tile 1..9                     | Ctrl+Alt+1..9               |
| Next / previous tile (recency)      | Ctrl+Tab / Ctrl+Shift+Tab   |
| Maximize / restore the focused tile | Ctrl+Shift+Enter            |
| Cycle the pattern / move the bar    | Ctrl+Shift+L / Ctrl+Shift+B |
| SSH connections / broadcast input   | Ctrl+Shift+O / Ctrl+Shift+I |
| Zoom the tile in / out / reset      | Ctrl+= / Ctrl+- / Ctrl+0    |
| Copy / paste in the terminal        | Ctrl+Shift+C / Ctrl+Shift+V |
| Settings                            | Ctrl+,                      |

**Not on Windows yet:**

- the taskbar badge for waiting agents, download progress on the taskbar icon,
  and a jump list (they light up with the next Denext runtime; the taskbar flash
  for permission prompts works);
- the shell agent in Command Prompt (PowerShell, Git Bash and WSL have it).

Coding tiles, the shell agent, the agent hub inside WSL tiles and Hermes work:
see [docs/windows.md](docs/windows.md). The Docker sandbox needs Docker Desktop
in Linux containers mode
([docs/windows.md](docs/windows.md#the-docker-sandbox)).

**Troubleshooting.**

- _`deno task desktop` says the runtime needs another Deno:_ run
  `deno upgrade --version 2.9.8`.
- _`deno task relay:build` fails with `link.exe` not found:_ the Build Tools'
  C++ workload is missing; run its winget line again, then open a new terminal.
  `rustup show` must say `x86_64-pc-windows-msvc`, not `-gnu`.
- _`cargo` or `deno` is not found right after installing:_ open a new terminal;
  winget's `PATH` changes reach only new ones.
- _Agents in a tile do not see each other (no `qutty` MCP tools):_ the relay was
  not built when Qutty started. Run `deno task relay:build` and restart Qutty;
  the log says `hub: no qutty-relay found` until then. A relay built elsewhere:
  set `QUTTY_RELAY` to its path.
- _Claude Code's hooks do nothing:_ they run in Git Bash; install Git for
  Windows (above).
- _A blank window:_ install or repair the WebView2 runtime (above).
- _The smoke test script is blocked:_ run it as shown, with
  `-ExecutionPolicy Bypass`; it changes nothing outside a temporary folder.
- _A notification does not show:_ Windows shows toasts only for an app with an
  installer's Start-menu entry; a source build may have none. Nothing else is
  affected.

## Development

Qutty is built with [Denext](https://jsr.io/@denext/denext) on Deno **2.9.8**
(the desktop runtime needs that exact version: `deno upgrade --version 2.9.8`).

| Command                     | What it does                                                   |
| --------------------------- | -------------------------------------------------------------- |
| `deno task desktop`         | Export the app and run it in a desktop window                  |
| `deno task dev`             | Browser dev server (demo backend, no real shells)              |
| `deno task test`            | Unit tests                                                     |
| `deno task test:e2e`        | End-to-end tests in headless Chromium                          |
| `deno task check`           | Type-check                                                     |
| `deno task fallow`          | Dead code, duplication and health gates ([fallow])             |
| `deno task desktop:package` | Build the `.app` and `.dmg` into `dist/`                       |
| `deno task install`         | Build, sign, notarize and install into `/Applications` (macOS) |

[fallow]: https://docs.fallow.tools

### Layout

- `app/`: the UI (Denext App Router; `workspace.tsx` is the root client
  component).
- `lib/layout/`: the layout engine (pure functions, property-tested).
- `lib/workspace/`: state, shortcuts, fonts and the switcher bar logic.
- `desktop/pty.ts`: the desktop extension that runs shells through the runtime's
  `Deno.openPty`.
- `desktop/ptyd.ts`, `desktop/kept-shells.ts`: the per-user PTY daemon that
  keeps shells running after the app quits, and the app's side of it.
- `tests/`: unit tests; `tests/e2e/`: browser tests.

### Contributing and releasing

See [CONTRIBUTING.md](CONTRIBUTING.md): changes go through pull requests to
`main`, which must pass CI, and releases are cut by pushing a version tag.

## License

[MIT](LICENSE)
