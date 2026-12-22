<div align="center">

<img src="site/public/icons/icon-192.png" alt="Qutty icon" width="88" height="88" />

# Qutty

**The open-source developer workspace built for coding agents, tiling terminals,
and remote machines.**

[![CI](https://github.com/Brainwires/qutty/actions/workflows/ci.yml/badge.svg)](https://github.com/Brainwires/qutty/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Brainwires/qutty?include_prereleases&label=release)](https://github.com/Brainwires/qutty/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-qutty.org-2dd4bf.svg)](https://qutty.org)

**[Website & Docs](https://qutty.org)** ·
**[Download Latest Release](https://github.com/Brainwires/qutty/releases)** ·
**[Changelog](CHANGELOG.md)** ·
**[Discussions](https://github.com/Brainwires/qutty/discussions)**

<br />

<img src="site/public/screenshots/coding-agent.webp" alt="Qutty Coding Agent tile running Claude Code with streaming markdown, tool diffs, and inline approvals" width="900" />

</div>

---

Qutty brings your **coding agents**, **persistent terminals**, **SSH/Tailscale
remote machines**, **native web browser**, **Git client**, **API client**,
**database explorer**, **Docker manager**, **test runner**, and **Jupyter
notebooks** into a single fast, tiling desktop app for **macOS** and **Linux**
(with Windows & mobile support in active development).

- **100% open source (MIT), local-first, zero telemetry, zero cloud accounts.**
- **Use your existing CLI subscriptions** — Claude Code, Codex, Gemini CLI /
  Antigravity, OpenCode, Goose, Aider, or local Ollama — with zero API markup
  and strict harness ToS compliance.
- **Keep your shells alive** across restarts and take over live processes
  running on your other machines over SSH + Tailscale.

---

## Visual Tour

<table>
  <tr>
    <td align="center" width="50%">
      <img src="site/public/screenshots/start-hub.webp" alt="Qutty Start Hub" />
      <br /><sub><b>Start Hub</b> — 1-click launch for Coding Agents, Terminals, Connections &amp; Workbenches</sub>
    </td>
    <td align="center" width="50%">
      <img src="site/public/screenshots/cascade.webp" alt="Cascade tiling terminal layout" />
      <br /><sub><b>Cascade Tiling</b> — focused tile stays big while older tiles gracefully step back</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="site/public/screenshots/api-db.webp" alt="API Client and Database Explorer" />
      <br /><sub><b>API Client &amp; Database Explorer</b> — REST/GraphQL/WS + Postgres/MySQL/SQLite/Mongo/Redis</sub>
    </td>
    <td align="center" width="50%">
      <img src="site/public/screenshots/containers.webp" alt="Containers and Ports" />
      <br /><sub><b>Containers &amp; Ports</b> — Docker / Podman containers, images, volumes, Compose &amp; live ports</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="site/public/screenshots/editor-scm.webp" alt="Code Editor and Git Source Control" />
      <br /><sub><b>Code Editor &amp; Git SCM</b> — Markdown preview, diff review, staging, worktrees &amp; PRs</sub>
    </td>
    <td align="center" width="50%">
      <img src="site/public/screenshots/browser.webp" alt="Built-in Web Browser" />
      <br /><sub><b>Native Browser &amp; CDP Inspector</b> — live localhost previews, bookmarks &amp; DevTools</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="site/public/screenshots/jupyter.webp" alt="Jupyter Notebooks" />
      <br /><sub><b>Jupyter Notebooks &amp; Playground</b> — Python + Deno/Node kernels and instant HTML/JS/React sandboxes</sub>
    </td>
    <td align="center" width="50%">
      <img src="site/public/screenshots/companion.webp" alt="AI Companion and Companion Studio" />
      <br /><sub><b>Voice &amp; AI Companion</b> — 100% offline dictation, custom wake word &amp; Companion Studio</sub>
    </td>
  </tr>
</table>

---

## Highlights

### Coding Agents, Built Native

- **Multi-harness Coding tiles**: Claude Code, Codex, Gemini CLI, Antigravity,
  OpenCode, Goose, Aider, Ollama (local), and custom ACP providers.
- **Git-ref turn checkpoints**: snapshot & roll back any agent turn without
  touching your Git index or `git stash`.
- **Agent Hub & MCP**: agents in different tiles can coordinate safely, share
  context, run project verification gates, and request approval via a unified
  Needs-You inbox.
- **Built-in `QUTTY_SKILL.md`**: 1-click skill installer (First-Run Wizard,
  Settings, or `qutty skill setup`) so your agents know how to drive Qutty
  cleanly.

### Remote Process Takeover & Termius-Parity SSH

- **Live `ptyd` process takeover**: probe another computer over SSH and **Take
  Over** or **Watch** (co-view) running Qutty `ptyd` sessions over OpenSSH `-W`
  Unix-socket tunneling — zero open TCP ports, and closing the tile detaches
  without killing the process. Automatic `tmux` and `screen` fallback included.
- **Tailscale peer auto-discovery**: automatically detects Tailscale peers
  (including macOS `Tailscale.app`), sorts online-first, enriches SSH aliases
  with live online indicators, and offers 1-click **Live Sessions** and **+ Add
  to Fleet**.
- **Full SSH workbench**: parameterized Snippets + `#cluster` broadcast,
  Dual-Pane SFTP with `chmod` & transfer queue, Mosh / Serial / Telnet, FIDO2
  hardware keys, port-forward topology map, and visual `known_hosts` manager.
- **Self-hostable Qutty Remote**: strictly opt-in LAN/Tailscale mobile PWA
  pairing (Ed25519 + 6-digit SAS), self-hostable E2EE WebRTC/rtci relay, and
  Personal Leader Hub sync.

### Unified Introspectable Tile API & `qutty` CLI

Every tile kind in Qutty exposes a typed schema of methods and events over a
per-user local Unix socket (`/tmp/qutty-<uid>/api-1.sock`) — no accessibility
tree hacks required:

```sh
deno task cli tile list
deno task cli tile inspect terminal
deno task cli tile call t1 send_input '{"text":"deno test","enter":true}'
deno task cli config check
deno task cli config migrate --apply
deno task cli keymap
deno task cli skill setup
```

### Tiling Terminal & Ghostty Config Compatibility

- **10 layout patterns** (`cascade`, `spiral`, `master-stack`, `columns`,
  `rows`, `grid`, `monocle`, `focus`, `three-column`, `focus-ring`) plus
  free-form MDI mode and **OS window edge-snapping** with paired split divider.
- **Live-reloading `~/.config/qutty/config`** (Ghostty-compatible `key = value`,
  auto dark/light themes, custom leader-key chains, WebGL GLSL shaders, OSC 52 &
  Kitty graphics).
- **1-click Terminal Config Migration**: auto-imports fonts, themes, opacity,
  and keybindings from `tmux`, Ghostty, iTerm2, Kitty, Alacritty, and WezTerm
  (or hands the migration off to your Coding Agent).
- **100% offline voice dictation & custom wake word** (`"Hey, Qutty"` by
  default) running on-device with zero cloud account.

---

## How Qutty Compares

| Capability                                       | Qutty | Ghostty |    Warp     | Termius  | t3code  |
| ------------------------------------------------ | :---: | :-----: | :---------: | :------: | :-----: |
| Open source (MIT)                                |  ✅   |   ✅    |     ❌      |    ❌    |   ✅    |
| Zero account / zero telemetry                    |  ✅   |   ✅    |     ❌      |    ❌    | Partial |
| Multi-harness Coding Agent GUI (no API markup)   |  ✅   |   ❌    | Proprietary |    ❌    |   ✅    |
| Tiling terminal + Ghostty config compat          |  ✅   |   ✅    |   Partial   |    ❌    |   ❌    |
| Remote `ptyd` live process takeover + Tailscale  |  ✅   |   ❌    |     ❌      | SSH only |   ❌    |
| Introspectable Tile API & CLI                    |  ✅   |   ❌    |     ❌      |    ❌    |   ❌    |
| Built-in Browser, Git, DB, API, Docker & Jupyter |  ✅   |   ❌    |     ❌      |    ❌    |   ❌    |
| Offline on-device voice dictation & wake word    |  ✅   |   ❌    |     ❌      |    ❌    |   ❌    |

---

## Install

### macOS (Apple Silicon & Intel)

With [Homebrew](https://brew.sh):

```sh
brew tap brainwires/tap
brew trust --cask brainwires/tap/qutty   # Homebrew 7+ asks you to trust casks from other taps
brew install --cask brainwires/tap/qutty
```

Or download the signed & Apple-notarized `.dmg` from
[GitHub Releases](https://github.com/Brainwires/qutty/releases) (`arm64` for
Apple Silicon, `x86_64` for Intel), open it, and drag **Qutty** to
`Applications`.

### Linux (`x86_64` & `arm64`)

Every [release](https://github.com/Brainwires/qutty/releases) ships a `.deb`, an
`AppImage`, and a `.tar.gz` with matching `.sha256` checksums.

Debian / Ubuntu:

```sh
sudo apt install ./Qutty-<version>-x86_64.deb   # or -arm64.deb
qutty
```

Any distribution (AppImage):

```sh
chmod +x Qutty-<version>-x86_64.AppImage
./Qutty-<version>-x86_64.AppImage
```

> **Note:** On Linux, the window uses WebKitGTK (`libwebkit2gtk-4.1-0` and
> `libgtk-3-0`, installed automatically by the `.deb`). Without FUSE, pass
> `--appimage-extract-and-run`.

### Windows & Android

- **Android**: unsigned beta `.apk` available on
  [GitHub Releases](https://github.com/Brainwires/qutty/releases) (signed Play
  Store / iOS TestFlight pipelines in progress).
- **Windows**: builds and runs from source today on Windows 10/11 (x64); signed
  installer releases are waiting on a code-signing certificate. See
  [docs/windows.md](docs/windows.md) for full details.

<details>
<summary><strong>Windows (build from source) — step-by-step recipe</strong></summary>

CI runs this exact recipe on a clean Windows machine on every push
(`Build from
source (Windows)`), self-tests included.

**1. Prerequisites (once, in PowerShell):**

```powershell
winget install -e --id Git.Git            # Git for Windows: Git Bash runs Claude Code's hooks
winget install -e --id DenoLand.Deno
winget install -e --id Rustlang.Rustup    # Rust, for the agent hub's relay (and the voice library)
winget install -e --id Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Open a **new** terminal and pin Deno to the desktop runtime version:

```powershell
deno upgrade --version 2.9.8
rustup default stable-x86_64-pc-windows-msvc
deno --version    # deno 2.9.8 (… x86_64-pc-windows-msvc)
```

**2. Clone, build the relay, and run:**

```powershell
git clone https://github.com/Brainwires/qutty.git
cd qutty
deno task relay:build
deno task desktop
```

Optional smoke test & local unsigned package:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows-selftests.ps1
deno task desktop:package:windows --no-sign --format zip
dist\Qutty-x64\Qutty-x64.exe     # also zipped: dist\Qutty-x64-windows.zip
```

**Optional on-device voice library:**

```powershell
winget install -e --id Kitware.CMake
winget install -e --id LLVM.LLVM
# in a new terminal, back in the qutty folder:
git clone https://github.com/Brainwires/rullama-framework.git ..\rullama-framework
git -C ..\rullama-framework checkout 30458c1cd77e7252407f8aba03e7b0c8094d843d
deno task audio:lib
```

See [docs/windows.md](docs/windows.md) for Windows data paths, Windows Terminal
keybindings, and troubleshooting.

</details>

---

## Documentation

- [Coding Tiles & Multi-Harness Agents](docs/coding-tiles.md)
- [Tile Groups](docs/tile-groups.md)
- [Startup & Saved Layouts](docs/startup-layouts.md)
- [Always on Top](docs/always-on-top.md)
- [Custom CSS Skins](docs/skins.md)
- [Windows Guide](docs/windows.md)
- [Full Changelog](CHANGELOG.md)

---

## Development

Qutty is built with [Denext](https://jsr.io/@denext/denext) on Deno **2.9.8**
(`deno upgrade --version 2.9.8`).

| Command                     | What it does                                            |
| --------------------------- | ------------------------------------------------------- |
| `deno task desktop`         | Export and launch Qutty in a native desktop window      |
| `deno task dev`             | Browser dev server (demo backend, no real PTYs)         |
| `deno task cli`             | Run the Qutty CLI (`tile`, `config`, `keymap`, `skill`) |
| `deno task test`            | Run unit tests                                          |
| `deno task test:e2e`        | Run end-to-end tests in headless Chromium               |
| `deno task check`           | Type-check the entire workspace                         |
| `deno task fallow`          | Dead code, duplication, and health gates ([fallow])     |
| `deno task desktop:package` | Build macOS `.app` and `.dmg` into `dist/`              |
| `deno task install`         | Build, sign, notarize, and install to `/Applications`   |

[fallow]: https://docs.fallow.tools

### Architecture

- `app/`: Denext UI (`workspace.tsx` is the root workspace shell; modular tile
  workbenches for Coding Agents, Web, Editor, SCM, API Client, DB Explorer,
  Containers, Tests, Jupyter, Playground, Denext, Fleet, VNC/RDP/RTCI).
- `lib/`: Pure, unit-tested logic (layout engine, workspace store, Ghostty
  config & migration parsers, Tile API schemas, `ptyd` protocol, SSH/Termius
  helpers, Companion & Voice state).
- `desktop/`: Denext desktop extensions (PTY/ptyd host, SSH/SFTP, Git SCM, Agent
  Hub & MCP, Tile API IPC server, offline voice & wake daemon).
- `tools/`: Standalone `qutty-cli.ts`, `qutty-relay`, and `qutty-remote-relay`.
- `tests/`: Comprehensive unit test suite and `tests/e2e/` Chromium suite.

### Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). All changes go through pull requests to
`main` with full CI verification.

If you find Qutty useful, consider **starring the repository** — it helps other
developers discover it!

## License

[MIT](LICENSE)
