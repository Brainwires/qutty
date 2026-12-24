# Changelog

## 1.0.0-beta.12 — 2026-12-24

- **Signed In-App Auto-Updater & Desktop UI OTA (`updates.qutty.org`) (#255):**
  - Enabled Denext's signed desktop updater (`desktop.capabilities.updates`) and
    Desktop UI OTA overlays backed by Qutty's ECDSA P-256 signing key and
    `https://updates.qutty.org` (`app-update.json` for full-app signed binary
    updates with GitHub Release archives, plus `/ui/_denext/ota.json` for fast
    UI-only OTA overlays without rebuilding DMGs/AppImages).
  - Added background update checks, live download progress, release notes,
    one-click **Update & Relaunch** / **Install UI Update** / **Quit to Apply
    Update** controls in **Settings → General → Updates** and the top-bar update
    pill, plus prerelease detection in the fallback GitHub check.
  - Added automated release manifest signing & publishing in `release.yml`, a
    fast ~30-second Desktop UI OTA workflow (`ota-ui.yml`) with weekly manifest
    re-signing, and aligned Mobile OTA's default feed to
    `https://updates.qutty.org/mobile`.
- **Keep Tile Titles Visible When Maximized (#254):**
  - Removed the legacy rule hiding `.tile-title` on maximized tiles so Free-form
    maximized tiles (and monocle tiles) keep their full page/program title
    visible in the tile header.

## 1.0.0-beta.11 — 2026-12-24

- **Bundled JetBrains Mono + Inter Defaults & Clean Floating Menus (#251):**
  - Bundled variable WOFF2 **JetBrains Mono** (normal + italic) and **Inter**
    (SIL OFL 1.1) in `public/fonts/`; defaulted terminal/code fonts to JetBrains
    Mono (`13px`, `1.25` line-height) and switched UI chrome (tile headers, tab
    chips, context menus, layout picker, toolbar pills, URL bar) from monospace
    to Inter sans-serif.
  - Fixed macOS WindowServer tracing a dark 1px rounded halo around floating
    `/popup-menu` OS child windows by removing redundant CSS `box-shadow` and
    entrance animations on floating popups.
- **Stable Tab Bar Order by Default (#252):**
  - Defaulted `barOrder` to `"created"` (stable opened order) so switching
    active tiles no longer reorders tabs in Free-form or Tiled layouts, with a
    one-time upgrade migration from pre-`beta.11` saved `"mru"` defaults (while
    keeping `"recently used"` as an opt-in in **Settings → General → Bar
    order**).
  - Fixed switcher-bar auto-reveal in creation order so sibling chips widening
    when titles arrive no longer push the active rightmost chip out of view
    unless you manually scrolled the strip.
- **Top Workspace Bookmarks Toolbar (#253):**
  - Moved `<BookmarksBar>` out of individual web tiles into a full-width
    `.workspace-bookmarks-bar` strip directly beneath the top URL bar whenever
    **Show bookmarks bar** is enabled and a web tile is open, keeping vertical
    workspace height stable across focus changes.
- **Persistent Layout Strategy Across Restarts (#250):**
  - Selecting `Free-form` / `Tiled` view or a tiling pattern now updates
    `defaultView` and flushes workspace layout & session state immediately so
    your chosen layout strategy survives restarts reliably.

## 1.0.0-beta.10 — 2026-12-24

- **Unified Contextual Workspace Toolbars (#247):**
  - Moved web browser navigation (`Back`, `Forward`, `Reload`, `Home`, URL bar,
    site settings, star, reader mode, tools) and every workbench / remote tile's
    primary top bar into a single fixed-height contextual strip
    (`.workspace-toolbar`) right below the tab bar that automatically follows
    the currently focused tile across all 17 tile kinds (`web`, `terminal`,
    `ssh`, `agent`, `editor`, `scm`, `containers`, `db`, `api`, `tests`,
    `jupyter`, `playground`, `denext`, `fleet`, `rmd`, `vnc`, `rdp`).
  - Dynamic page titles remain in tile headers without shifting navigation
    buttons or resizing the workspace stage; also fixed global `Escape`
    dismissal for `SiteSettingsPopover` and `BookmarkPopover`.
- **Page-First Right-Click & Chrome-Style YouTube Context Menus (#245):**
  - On macOS `WKWebView`, web pages (YouTube, Google Docs, Figma, Notion) now
    receive the first right-click before Qutty's context menu; right-clicking a
    second time while YouTube's custom menu is open closes YouTube's menu and
    shows Qutty's browser context menu, matching Chrome.
- **Free-Form Per-Tile Maximize State (#248):**
  - Free-form mode now tracks each tile's maximized state independently
    (`FreeformState.maximized: string[]`, backward-compatible with existing
    saved snapshots), so maximizing a second tile no longer un-maximizes the
    first when switching between tiles.
- **Optional macOS-Style Tile Window Headers (#249):**
  - Added an optional **macOS-style window headers** toggle in **Settings →
    Appearance → Skin** and the Command Palette (`data-frame-style="macos"`),
    placing Close / Minimize / Maximize on the left as scaled red, yellow, and
    green traffic-light circles (dimmed on unfocused tiles, lighting up with
    glyphs on hover) with centered tile titles by default.

## 1.0.0-beta.9 — 2026-12-24

- **Live Video Playback Under Web Context Menus (#244):**
  - Web tile `PopupMenu`s (right-clicking a YouTube video, browser toolbar
    menus, navigation history dropdowns, and bookmark context menus) now render
    in a reusable transparent, frameless native OS child window (`/popup-menu`,
    managed by `desktop/popup-menu.ts`) floating directly above live native
    WebViews without calling `useHtmlOverlay()` or `setOccluded(true)`.
  - Videos, WebGL canvases, and live web pages keep playing smoothly underneath
    open context menus instead of freezing on a static snapshot.
  - Preserves active theme, skin tokens, `--ui-scale`, keyboard navigation,
    submenus, and automatic HTML portal fallback for browser/demo mode and
    bookmark drag menus.

## 1.0.0-beta.8 — 2026-12-24

- **Full Multi-Machine Remote Tile Control & E2EE/HTTP Hardening (#239):**
  - Added full remote tile control across paired Qutty machines: remote tile
    spawning (`terminal`, `coding`, `web`, `editor`), live tile snapshots &
    Server-Sent Events (`GET /api/hub/tiles/:id/stream`), real remote actions
    (`focus`, `close`, `minimize`, `maximize`, `interrupt`, `write`, `approve`,
    `deny`), remote `TileApiServer` bridge (`POST /api/hub/tiles/api`),
    end-to-end encrypted (`AES-256-GCM`) RPC tunneling over `qutty-remote-relay`
    via `RelayRpcClient`, and an upgraded Remote Fleet UI
    (`app/remote-modal.tsx`) with SAS confirmation, status badges, live output
    inspector, and one-click approvals.
  - Replaced public-key relay secret derivation with a random 256-bit
    `relaySecret` and HMAC-derived `roomId`; enforced strict `Host`/`Origin`
    DNS-rebinding & CSRF checks, constant-time token checks, brute-force ticket
    lockout, Ed25519 challenge signing & desktop SAS confirmation, 1 MiB body
    caps, strict `SyncedWorkspaceBundle` validation, strict IPv4 parsing, and
    room/connection/idle/byte-length limits in `qutty-remote-relay`.
- **Comprehensive Security Audit — Critical & High Fixes (#236, #237, #238,
  #240):**
  - **Sandbox & Hub Isolation (#236):** Blocked `ctl`/`prompt` and web tools
    from Docker-sandboxed/TCP tiles, moved `companion-mcp.json` into the `0o300`
    `companion/` directory under a random UUID name, and enforced canonical
    `cwd` containment, 2 MiB read caps, and `permissionMode` write approvals on
    ACP `fs/*` requests.
  - **XSS & Injection Elimination (#236, #240):** Replaced
    `dangerouslySetInnerHTML` in `McpResultCard` SVG
    (`<img src="data:image/svg+xml,...">`) and Jupyter `text/html` outputs
    (sandboxed `<iframe sandbox="" srcDoc>`); switched API Client text multipart
    fields to `--form-string` and required verified OS file-picker handles;
    blocked newline injection in `sftpQuote` & RMD `curlQuote`; fixed Windows
    SSH download path traversal; hardened Database Explorer (MySQL escaping,
    engine-level read-only, single-statement `EXPLAIN`, CLI flags), Test Runner
    CLI args, Software Updater URLs & macOS `codesign` verification, Editor
    `replaceApply`/formatter pipe deadlock,
    `file://`/symlink/UNC/RDP/WYSIWYG/IframeEngine guards, RAG credential
    filtering, Password Generator ReDoS guard, RMD pre-auth control frame drop,
    MCP policy `requiresConfirmation`/glob normalization, Agent
    `Move`/subcommand permission rules, and packaged bundled voice library
    trust.
  - **Packaged-Build Permissions, Atomic IO, Scheduler, Tile API & Wake Daemon
    (#237):** Migrated all production `desktop/` writes/removals to FFI helpers
    with `netListen: ["0.0.0.0"]` and a static regression guard test; hardened
    POSIX `writeFileAtomic` (`open(O_EXCL | O_NOFOLLOW)` + `fchmod` + random
    suffix) and shell auto-inject dir; fixed OS Scheduler
    `--qutty-scheduler-tick` relaunch loop & boot auto-start; upgraded
    `TileApiServer` to `FdUnixListener` + `peerUid` + line caps; fixed Wake
    Daemon `org.qutty.Qutty` path lookup & signal-0 liveness; fixed SCM diff
    syntax highlighting (#240).
  - **CI/CD Supply Chain, Mobile Biometrics & Denext OTA (#238):** Isolated
    release signing secrets from `pull_request` jobs, pinned all GitHub Actions
    to 40-char commit SHAs, locked `DENEXT_CLI`, verified Android SDK & Gradle
    SHA-256s, refreshed `mobile/package-lock.json` (`tar@8.2.0`, clearing all 18
    Dependabot alerts), enforced fail-closed Mobile Biometric Lock with Denext
    native secure storage & per-platform OTA manifests, and hardened Android
    manifest/FileProvider, macOS installer, Windows zip, and `qutty.org` nginx
    headers.

## 1.0.0-beta.7 — 2026-12-23

- **Mouse-Up Focus Transfer & Cross-Tile Drag Stability (#235):**
  - Deferred focus transfer for inactive HTML tiles and native WebView tiles
    until mouse-up inside the same tile, so dragging text, links, images, or
    elements from an inactive tile into the active tile no longer flips the
    tiled layout mid-drag.
  - Preserved free-form MDI header drag-to-raise/focus and tiled header swap
    gestures without interference.
- **Context-Aware `+` Button & `⌘T` / `Ctrl+T` (#234):**
  - Clicking `+` in the tab bar (or pressing `⌘T` / `Ctrl+T`) now opens a new
    tile matching the active tile's kind (e.g., Web browser, Coding agent,
    Editor, Database, API Client, Containers, Jupyter, Playground, Denext IDE,
    Test Runner, Source Control, Fleet, Remote Desktop, or Terminal) with a
    matching dynamic tooltip, while still honoring an explicit **Settings → +
    opens** pin.
- **Context Menu Contrast & Viewport Positioning (#233):**
  - Raised resting `.menu-item` foreground contrast to `var(--text)` across dark
    and light themes.
  - Portaled `PopupMenu`, `LinkMenu`, `BookmarkPopover`, and
    `SiteSettingsPopover` to `document.body` and added viewport flip/clamping
    (`lib/web/menu-position.ts`) so menus opened near window edges are never
    clipped by tile boundaries or the viewport.

## 1.0.0-beta.6 — 2026-12-23

- **Built-in Editor — Full Native VS Code Parity (#230, #231):**
  - Expanded zero-bloat native syntax highlighting to **32+ language families /
    95+ extensions**, filename & shebang detection (`Dockerfile`, `Makefile`,
    `Cargo.toml`, `#!/usr/bin/env ...`), embedded HTML `<script>`/`<style>` and
    Markdown fenced code blocks, rainbow bracket pair colorization
    (`.tok-br-0/1/2`, `.tok-br-err`), and LSP semantic token overlay.
  - Added full `.editorconfig` support (glob matcher, `root = true` directory
    traversal, indent/EOL/trailing-whitespace enforcement) with live status-bar
    Spaces/Tabs · LF/CRLF indicators, Language Mode Picker, `[()]` Rainbow
    toggle, and **`Fmt Sel`** selection formatting.
  - Upgraded formatting with an **18+ CLI formatter fallback chain**
    (project-aware `biome`, `prettier`, `deno fmt`, `rustfmt`, `gofmt`,
    `ruff`/`black`, `clang-format`, `shfmt`, `taplo`, `zig`, `swift-format`,
    `ktfmt`, `terraform`, `nixfmt`, `rubocop`, `stylua`, `dart`, `mix`,
    `sql-formatter`, `xmllint`) plus LSP document & range formatting and 8
    additional LSP server candidates.
- **Native `File` Menu & OS Markdown / Document File-Open Fix (#232):**
  - Added a top-level native **`File`** menu (**New File**, **Open File…** `⌘O`
    on macOS, **Open Folder…**, **Save** `⌘S` on macOS, **Save As…**, and
    **Print…**), editable `Untitled` Editor buffers, native OS Open/Save panels,
    and matching Command Palette commands.
  - Fixed cold-start workspace restore racing with OS-opened documents (waiting
    for `session.booted` before draining `onOpenFile` / `dockCommands`).
  - Added direct `Deno.desktop` `openfile` / `openurl` and cold-start
    `launchUrls` / `launchFiles` listeners plus macOS local-hostname `file://`
    URL support (`*.local`, `*.lan`, single-label hosts, `#L10-L20` line
    fragments) so Cmd-clicking `file://` links from iTerm2 and other apps opens
    reliably alongside `open <path>` and Finder.
- **README Overhaul (#229):**
  - Refreshed `README.md` with hero showcase, 8-card visual tour, comparison
    table, `qutty` CLI guide, and updated GitHub repository metadata/topics.

## 1.0.0-beta.5 — 2026-12-22

- **Remote `ptyd` Live Process Takeover, Watch Mode & `tmux`/`screen` Fallback
  (#221, #226):**
  - Added single-roundtrip SSH host probing and live process takeover over
    OpenSSH `-W` Unix-socket stdio tunneling — attach to, take over, or co-view
    (`Watch`) live terminal sessions running on another computer without opening
    TCP ports or killing remote processes on detach.
  - Added seamless fallback discovery and attach for `tmux` and `screen`
    sessions on hosts without Qutty installed, plus spawning new remote
    persistent shells directly inside the remote host's `ptyd`.
- **Tailscale Peer Auto-Discovery in Takeover, Fleet & Connections (#224,
  #227):**
  - Added automatic macOS `/Applications/Tailscale.app/Contents/MacOS/Tailscale`
    fallback when `tailscale` is not on `$PATH`, online-first MagicDNS peer
    sorting, and deduplicated host merging that enriches matching SSH aliases
    with live online status dots and a `Tailscale` provider badge.
  - Added automatic Tailscale discovery in **Remote Process Takeover** and
    **Qutty Remote → Leader Hub & Fleet** (with 1-click `+ Add to Fleet`), plus
    1-click **`Live Sessions…`** buttons from SSH Connections and Local-CLI Host
    Discovery.
- **Unified Introspectable Tile API & `qutty` CLI (#222, #228):**
  - Added a typed introspection schema registry across all 16 Qutty tile kinds
    and a local per-user Unix socket IPC server (`/tmp/qutty-<uid>/api-1.sock`)
    with live workspace snapshot publishing and method dispatch.
  - Added the `qutty` CLI (`deno task cli`) supporting `qutty tile list`,
    `qutty tile inspect <id|kind>`, `qutty tile call <id> <method> [json]`,
    `qutty config check`, `qutty config migrate`, `qutty keymap`, and
    `qutty skill setup`.
- **Built-in `QUTTY_SKILL.md` & 1-Click Agent Skill Setup (#223, #228):**
  - Added a built-in `SKILL.md` teaching coding agents how to inspect and drive
    Qutty tiles, validate configs, inspect keymaps, and work with remote `ptyd`
    sessions, with 1-click install/uninstall for Claude Code, Gemini CLI /
    Antigravity, Codex, OpenCode, Cursor, Goose, and Aider in the First-Run
    Wizard, Settings → Agents, and CLI.
- **First-Run Terminal Config Migration (#225, #228):**
  - Added automatic detection and translation of settings and keybindings from
    `tmux`, Ghostty, iTerm2 (including binary macOS plists), Kitty, Alacritty,
    and WezTerm into validated Ghostty-compatible `~/.config/qutty/config` lines
    with `.bak` backups and an optional **"Migrate with Coding Agent"**
    launcher.
- **Companion Look Settings Layout Fix (#220):**
  - Stacked the **"Your looks & Companion Studio"** label cleanly above its
    action button row so enlarged interface sizes never collide or overlap.

## 1.0.0-beta.4 — 2026-12-21

- **Companion Studio — Local Companion Rebrander & `.quttylook` Zip Packs (#215,
  #216):**
  - Added an interactive **Companion Studio** modal (accessible from Settings →
    Companion → Look and `Cmd+K`) to rebrand Qutty's companion locally on your
    machine across 6 silhouettes, 8 accessories, 6 presets, 10 color channels,
    and per-mood SVG overrides (25 moods + 4 lip-sync frames, zero scripts).
  - Added zero-dependency PKZIP `.quttylook` archive export/import with zip-slip
    validation so custom companion looks can be shared effortlessly.
- **OS Window Edge-Snap, Half/Quarter Tiling & Paired Split Divider "Nub" (#217,
  #218):**
  - Added cross-platform titlebar edge-drag window snapping (Left Half, Right
    Half, Fill Screen, and tight-corner Quarters respecting display `workArea`
    and multi-monitor setups) with a live translucent release preview HUD.
  - Added the vertical split divider ("nub") between side-by-side tiled Qutty
    windows that resizes both windows in lockstep with a live `% / %` ratio
    readout and double-click 50/50 equalize.
  - Added `Window` menu tiling items, `Ctrl+Alt+←/→/↑/↓/⌫` (plus `⌃⌥C` on macOS)
    shortcuts, and matching `Cmd+K` Command Palette commands.
- **Full Interface Size (`--ui-scale`) Scaling & Start Hub on All Minimized
  (#219):**
  - Scaled 520 previously hardcoded font rules and proportional sidebars across
    **Denext IDE**, **Test Runner**, **Database Explorer**, **Containers &
    Ports**, **API Client**, **Jupyter**, **Playground**, **Editor**, **Source
    Control**, **Fleet**, **Remote Desktop**, **CDP Inspector**, **Companion
    Studio**, **First-Run Wizard**, **Wake Word Setup**, and the **Fleet /
    Updates** top bar pills with `var(--ui-scale)`.
  - Minimizing all open tiles now displays the **Start Hub** launcher (while
    keeping minimized chips in the switcher bar to restore them on click).

## 1.0.0-beta.3 — 2026-12-21

- **Termius-Parity SSH & Remote Suite (#198–#206, #207):**
  - Added full Termius-parity features across SSH & Remote Connections: reusable
    command **Snippets** with `{{var}}` templating and multi-host cluster run,
    **Mosh**, **Serial**, and **Telnet** transports, **Dual-Pane SFTP** with
    interactive `chmod` permissions and transfer queue, hierarchical **Host
    Groups / Folders**, **FIDO2 / Hardware Security Key** (`ed25519-sk` /
    `ecdsa-sk`) & SSH identity management, automatic **CLI / Cloud Host
    Discovery**, and interactive **`known_hosts` Manager**.
- **Print & Share Across Documents, Reader View, Notebooks & Web Pages (#208):**
  - Added clean printable HTML generation (`lib/document/print-share.ts`,
    `app/share-menu.tsx`), native print (`Cmd+P` / `Shell → Print…`), standalone
    HTML export, Markdown link copy, mailto share, and Web Share API across
    Editor tiles, Reader View, Jupyter Notebooks, and Web Pages.
- **Urgent Companion & macOS Wake-Daemon Fixes (#208):**
  - Fixed Companion mini-avatars rendering as black silhouettes with hollow eye
    sockets and stray thought dots in First-Run Wizard Step 4 and the minimized
    tab-bar restore button.
  - Fixed macOS `launchd` wake-word LaunchAgent relaunch loop: guarded
    `installWakeDaemon()` against `.app/Contents/MacOS/` GUI bundles, switched
    `KeepAlive` to crash-only (`SuccessfulExit: false`) with `ThrottleInterval`,
    added automatic startup cleanup of legacy `beta.2` plists, and added an
    in-process singleton wake listener across all open windows.
- **Qutty Mobile (iOS & Android Capacitor 8 + Denext OTA + Fastlane CI)
  (#209–#211, #213):**
  - Added isolated Capacitor 8 mobile shell in `mobile/` (`org.qutty.Qutty`, iOS
    SPM + Android Gradle, 12 native plugins, dark icons & splash from
    `icons/source.png`, valid `PrivacyInfo.xcprivacy`), `DenextOta` live UI
    updates with native SHA-256 fingerprint gate, touch-first **Qutty Mobile**
    remote UI, and Fastlane CI pipelines in `release.yml` & `mobile-release.yml`
    routed via Fleet runners.

## 1.0.0-beta.2 — 2026-12-21

- **Step-by-Step First-Run Config Wizard (#196, #197):**
  - Added a 6-step interactive onboarding wizard (`app/first-run-wizard.tsx`,
    `lib/workspace/first-run.ts`) auto-opening once on first launch (and
    re-openable anytime from **Settings → General → Setup & Tour**, Command
    Palette, or Start Hub):
    1. **Startup & Tabs** (Start Hub vs Restore last session vs Terminal vs
       Custom Layout, Save open tabs on exit, New tab placement, Tab bar edge).
    2. **Theme, Sizing & Layout** (live color-theme swatches, OS light/dark
       auto-follow, interface scale, terminal font size, default tiling layout).
    3. **Default Apps & File Types** (associate Qutty as default opener for
       Markdown, code/config files, and Default Web Browser).
    4. **Coding Agents & Companion** (auto-detects installed official CLI
       harnesses, initial harness preference, Companion placement/harness/live
       avatar picker).
    5. **Voice & Wake Word** (macOS-safe dictation shortcuts, 1-click offline
       Whisper speech model download, and interactive Siri-style wake setup).
    6. **Ready Summary** (with 1-click **Take 1-Minute Tour** or **Start Using
       Qutty**).
- **Always-Running Singleton OS Wake-Word Listener Daemon (#197):**
  - Added headless singleton daemon mode (`qutty --qutty-wake-daemon`,
    `desktop/wake-daemon.ts`, `lib/voice/wake.ts`) protected by an exclusive PID
    lock (`~/.config/qutty/wake-daemon.pid`) so ONE shared background listener
    serves all Qutty windows and can launch/activate Qutty even when closed.
  - Supports **any user-chosen activation word or phrase** — defaults to
    **`"Hey, Qutty"`** (pronounced `"cuttie"`, with built-in phonetic variants
    plus custom aliases and `Strict` / `Balanced` / `Relaxed` sensitivity).
  - Generates & installs native OS background services (macOS `LaunchAgent` with
    `RunAtLoad` + `KeepAlive`, Linux `systemd --user` with `Restart=always`, and
    Windows Startup launcher).
  - Added a shared iOS **"Set Up Siri"-style `<WakeWordSetupCard>`**
    (`app/wake-word-setup.tsx`) embedded in both First-Run Wizard Step 5 and
    **Settings → Voice**, featuring a live mic-reactive orb, 3 interactive
    voice-check prompts, phrase tester, and 1-click background service
    install/uninstall.
  - Synced `.deno-desktop/config.json` desktop extension manifest with
    `desktop/jupyter.ts`, `desktop/playground.ts`, and
    `application/x-ipynb+json`.

## 1.0.0-beta.1 — 2026-12-21

- **Live Runtime Wiring for Beta.1 (#195):**
  - **Persistent Private RAG Disk Store & Hub MCP Bridge (`desktop/rag.ts`,
    `desktop/hub.ts`, `lib/hub/tools.ts`, `app/agent-env-panel.tsx`):** Persists
    indexed Private RAG documents to `~/.config/qutty/rag-index.json`, adds
    native local file import (`Browse…`), and exposes live indexed docs to every
    Coding harness via Hub MCP (`rag_search`, `rag_list_docs`, `rag_add_doc`).
  - **External MCP Harness Auto-Sync & Live Policy Gate (`desktop/mcp-sync.ts`,
    `desktop/hub.ts`, `lib/hub/tools.ts`, `app/agent-env-panel.tsx`):** Syncs
    Qutty-managed MCP servers to Claude Code (`~/.claude.json`), Gemini CLI
    (`~/.gemini/settings.json`), OpenCode (`~/.config/opencode/opencode.json`),
    and Codex (`~/.codex/config.toml`) while preserving user-managed entries;
    enforces live per-server read-only, path-glob, and sliding 60s rate limits
    with persisted tool audit logging.
  - **Qutty Remote E2EE Relay & Leader Hub Sync (`desktop/remote-client.ts`,
    `desktop/qutty-remote.ts`, `tools/qutty-remote-relay/server.ts`,
    `app/remote-modal.tsx`):** Live outbound AES-256-GCM/HKDF-SHA256 encrypted
    WebSocket relay client plus paired Bearer-token Leader Hub HTTP sync
    (`/api/hub/sync`, `/api/hub/tiles`, `/api/hub/tiles/prompt`).
  - **Headless Background Cron Scheduler & OS Daemon Generator
    (`desktop/scheduler.ts`, `desktop/agent-tools.ts`,
    `app/workflows-modal.tsx`):** Runs recurring tasks using official
    non-interactive CLI modes, persists `~/.config/qutty/schedules.json`, and
    generates/installs macOS `launchd` agents and Linux `systemd --user` timers.
- **Docker / Podman Desktop Workbench Overhaul (#195):**
  - Upgraded **Containers & Ports** into a full Docker Desktop-class workbench
    supporting **Docker Desktop**, standalone **Docker Engine** (Linux/systemd,
    Colima, OrbStack, Lima, Rancher Desktop), and **Podman** with sidebar
    navigation (**Containers**, **Images**, **Volumes**, **Networks**,
    **Compose**, **Builds & Disk**, **Registry / Hub**, **Listening Ports**),
    live CPU/RAM/disk telemetry, Docker Context switching, container detail
    inspector (Logs, Inspect, Stats, Diff, Image Layers), Run New Container
    modal, and 1-click shell/Web Tile launchers.
- **Database Explorer — DBeaver Productivity Suite (#195):**
  - Added schema-aware **SQL Autocomplete** (`Ctrl+Space` & `table.`/`alias.`
    dot-completion), **Statement-at-Cursor (`⌘Enter`)** vs **Run Script
    (`⌘⇧Enter`)**, interactive **SVG ER Diagram + Mermaid ERD export (`ERD`
    tab)**, **Vertical Record View (`Grid / Record`) + Foreign-Key Jump**,
    **Column Statistics (`Col Stats`) + Copy `IN (...)`**, **CSV/JSON Data
    Import Wizard**, **Multi-AND filter stacking**, and **DuckDB** engine
    support.
- **Companion, Voice, Coding & Workspace UX Polish (#195):**
  - **Companion Quick Minimize to Tab Bar:** Drag Companion onto the tab bar
    (live drop-target highlight) or click the new top-right `–` minimize button
    on the roomier glass card; adds a right-justified square tab-bar restore
    button displaying a live mini avatar of the current Companion.
  - **Last Instantiated Coding Tile Default:** New generic Coding tiles now
    default to the last instantiated Coding harness (including custom ACP
    providers) rather than hardcoding Claude Code.
  - **Voice Dictation UX & macOS Hotkey Fix:** Replaced macOS-colliding `⌘⇧M`
    with `⌘⇧K` (Hold-to-Talk) and active `⌘⇧D` (Hold-to-Dictate) with a
    first-use confirmation prompt and interactive 1-click **Download model** /
    **Voice Settings…** error card.
  - **Tab Placement, Prompt Library Modal, Start Hub & Folder Pickers:** Added
    **Settings → Tiles → Tab Bar → New tabs open at** (`Left`,
    `Next to
    current`, `Right`), replaced cramped saved/history popovers
    with a spacious searchable modal, aligned/widened Start Hub cards & pills,
    and added immediate startup folder-picker modals + native **Browse…**
    buttons to **Denext IDE** and **Test Runner**.

## 1.0.0-alpha.3 — 2026-12-20

- **Coding Tile Startup Dialog Harness Selector & Folder Picker (#193):**
  - Added a **Harness** dropdown (`Claude Code`, `Codex`, `Antigravity`,
    `Gemini CLI`, `OpenCode`, `Goose`, `Aider`, `Ollama`, `Anthropic API` when
    configured, and enabled custom ACP providers) directly inside
    `AgentLaunchDialog` (`app/agent-tile.tsx`, `app/use-agent-tiles.tsx`,
    `lib/agent/tile.ts`).
  - Switching harnesses updates the dialog title live, filters **Presets** to
    that harness, refreshes **Resume a past session**, and remembers the last
    selected harness for generic Start Hub → **Coding Agent** launches.
  - Added a native **Browse…** folder picker button beside the **Working
    folder** field on desktop.

## 1.0.0-alpha.2 — 2026-12-20

- **Coding Tile Studio-Salvage Wave (#192):**
  - **Inline Live Artifacts → Playground Preview (`lib/agent/artifacts.ts`,
    `app/mcp-result-card.tsx`, `app/agent-tile.tsx`, `app/workspace.tsx`):**
    Detects XML `<artifact>` tags, fenced artifact blocks, and standalone
    HTML/SVG/Mermaid snippets from any Coding harness, showing inline sandboxed
    preview cards + 1-click **Open in Playground ↗**.
  - **100% Local Private RAG Knowledge Base + Hub MCP (`lib/rag/private-rag.ts`,
    `lib/hub/tools.ts`, `app/agent-env-panel.tsx`):** Offline chunking, text
    extraction, and hybrid BM25 + exact-phrase search exposed to every Coding
    harness via `rag_search`, `rag_list_docs`, and `rag_add_doc` Hub MCP tools
    plus an interactive Private RAG tab.
  - **Rich Typed MCP Tool Result Cards & MCP-UI (`ui://`)
    (`lib/agent/mcp-result-view.ts`, `app/mcp-result-card.tsx`,
    `app/agent-tile.tsx`):** Renders structured MCP tool outputs as inline SVG
    plots, sandboxed MCP-UI previews, sortable tables with 1-click CSV copy,
    Private RAG citation cards, Compute Engine results, and GitHub PR/Issue
    cards.
  - **Per-Server MCP Security Policies & Tool Audit Log
    (`lib/mcp/security-policy.ts`, `lib/agent/env-mcp.ts`,
    `app/agent-env-panel.tsx`):** Per-server read-only mode, allowed/blocked
    path globs, file-size limits, per-minute rate limits, confirmation gates,
    and bounded audit trail.
  - **Unified Offline LaTeX Math Rendering (`lib/jupyter/math.ts`,
    `lib/editor/markdown-wysiwyg.ts`, `app/markdown.tsx`,
    `app/jupyter-outputs.tsx`):** Zero-CDN offline `$...$` and `$$...$$` math
    rendering shared across Coding tile transcripts, Built-in Editor MD Preview,
    and Jupyter Markdown cells.
  - **1-Click MCP Catalog + Bundled Offline STEM Hub Tools
    (`lib/mcp/catalog.ts`, `lib/mcp/compute-tools.ts`, `lib/hub/tools.ts`):**
    Searchable/tag-filterable 1-click MCP Catalog tab + offline `compute_eval`
    (safe recursive-descent evaluator, `diff`, `integrate`, `stats`, `det`) and
    `plot_svg` (2D SVG line/scatter/bar/function charts).
- **Built-in Editor & macOS File Association Fixes (#191):**
  - **Fix blank Editor / MD Preview on direct file open (`app/editor-tile.tsx`,
    `lib/editor/types.ts`):** Opening a file directly into a new Editor tile
    (e.g. Finder double-click, `open README.md`, SCM Edit) now always loads the
    file into `tabs` on mount instead of short-circuiting with an empty `0 B`
    buffer and locked view-mode buttons.
  - **Fix macOS LaunchServices default-handler status
    (`desktop/file-associations.ts`):** Queries `kLSRolesViewerAndEditor` first
    (matching `setDefaultHandler` and Finder/`NSWorkspace`) and ignores
    unregistered macOS alias UTIs (such as `public.markdown`) so Markdown
    default-opener status reports accurately.

## 1.0.0-alpha.1 — 2026-12-20

- **Track A · Wave 1 — Multi-Repo Workspaces, Composer Safety & Git-Ref Turn
  Rewind (#190):**
  - **Multi-Repo Workspaces, `.worktreeinclude` & Project Scripts
    (`lib/scm/worktree-include.ts`, `desktop/scm.ts`,
    `lib/agent/multi-repo.ts`):** Automatic gitignore-style `.worktreeinclude`
    file copy (e.g. `.env.local`) when creating worktrees, `.qutty.json`
    `worktreeSetup` hooks, per-tile secondary repository attachments (`+ Repo`),
    and 1-click project script launchers (`▶ script`).
  - **Composer Safety & Flow (`lib/privacy/redact.ts`, `app/prompt-box.tsx`,
    `app/switcher-bar.tsx`):** Pasted secret/API-key detection & 1-click
    env-placeholder redaction chips, **Broadcast / Privacy Mode** toggle
    blurring sensitive paths/hosts/tokens, **Quote → Agent** from Built-in
    Editor and Source Control diff hunks, `/fork` local slash command, queued
    prompt reordering (`↑`/`↓`), and automatic **Keep Awake While Agents Run**
    (`caffeinate` / `systemd-inhibit`).
  - **Real Git-Ref Turn Checkpointing & 1-Click Multi-File Agent Rewind
    (`lib/agent/checkpoints.ts`, `desktop/agent-tools.ts`,
    `app/agent-timeline.tsx`):** Isolated `GIT_INDEX_FILE` + `git write-tree`
    snapshots captured automatically before every Coding tile turn without
    touching `.git/index` or `git stash`, with 1-click **Rewind** in Timeline &
    Turn Footers plus automatic pre-rewind safety backup & **Undo last rewind**.
- **Track A · Wave 2 — Arc-Style Spaces, Agent Browser MCP & Escalation Inbox
  (#190):**
  - **Arc-Style Workspace Spaces (`lib/workspace/spaces.ts`,
    `app/spaces-bar.tsx`):** Named spaces with icons & accent colors to
    partition tiles by project/workflow without closing running sessions.
  - **Agent Browser Control MCP (`qutty web`) & Shared Environment MCP/Skills
    (`lib/agent/env-mcp.ts`, `app/agent-env-panel.tsx`, `lib/hub/protocol.ts`,
    `lib/hub/tools.ts`):** Opt-in browser control letting any Coding tile drive
    Qutty Web Tiles directly via the Hub MCP with zero Chrome extensions, plus a
    shared environment-level MCP server & global skills/rules registry.
  - **Escalation Inbox (`Needs You`), `ping_human` MCP Tool, Subagent Lineage,
    Snooze & Mute (`lib/agent/triage.ts`, `app/agent-inbox.tsx`):** Focused
    human escalation inbox separating high-urgency decisions from noisy chatter,
    parent→child Subagent Lineage tree viewer, tile snooze presets
    (`30m`/`2h`/`4h`/`Tomorrow`), per-tile mute, and opt-in auto-archive.
- **Track A · Wave 3 — Scheduled Workflows, Hands-Free Voice & Multi-Forge
  Launcher (#190):**
  - **Scheduled / Recurring Agent Tasks & Declarative Workflows
    (`lib/agent/schedules.ts`, `app/workflows-modal.tsx`):** 5-field cron
    scheduler with explicit harness/model/effort, run history log, and
    multi-step declarative workflows (`prompt` → optional verification gate →
    next step).
  - **Universal Hands-Free Voice Mode & Custom STT Endpoint
    (`lib/voice/conversation.ts`, `app/voice-mode-modal.tsx`):**
    Harness-ToS-compliant hands-free listen→send→speak loop across every Coding
    harness plus optional OpenAI-compatible `/v1/audio/transcriptions` endpoint
    (local Whisper.cpp, Groq, OpenAI).
  - **Multi-Forge PR & Issue Launcher + 1-Click Harness Updater + 1Password
    `op://` (`lib/scm/forges.ts`, `app/issue-launcher-modal.tsx`):** Launch
    Coding tiles from GitHub, GitLab, Bitbucket, Forgejo/Gitea, Linear, and Jira
    URLs/keys with per-org `gh auth switch` hints, 1-click CLI updaters
    (`claude`, `codex`, `agy`, `gemini`, `opencode`, `aider`), and `op://`
    secret reference verification.
- **Track B · Qutty Remote Phases 1–3 — Self-Hostable E2EE Mobile PWA, Relay &
  Personal Leader Hub (#190):**
  - **Phase 1 (`lib/remote/protocol.ts`, `desktop/qutty-remote.ts`):** Strictly
    opt-in (off by default) LAN/Tailscale HTTP+WS host serving an installable
    zero-App-Store Mobile PWA (`/remote`), Ed25519 QR/URI + 6-digit SAS
    verification pairing, least-privilege scopes (`view`/`triage`/`full`),
    immutable audit log, and `ntfy` away-from-desk webhook alerts.
  - **Phase 2 (`lib/remote/webrtc-signaling.ts`, `tools/qutty-remote-relay/`):**
    AES-256-GCM E2EE WebRTC/`rtci` signaling envelopes and a 1-container
    self-hostable Deno/Docker relay that only ever forwards opaque ciphertext.
  - **Phase 3 (`lib/remote/hub-sync.ts`, `app/remote-modal.tsx`):** Personal
    Leader Hub role with revision-based Spaces/MCP/Snooze/Schedules sync, leader
    failover, and multiplexed desktop-to-desktop machine fleet (SSH & RTCI
    Access).
- **Docs Site (`qutty.org`) Social Cards (#190):** Deduplicated Open
  Graph/Twitter meta tags, added `og:image:secure_url`, `og:image:type`, and
  unconditional `theme-color`, and tuned `Cache-Control` headers so Messenger,
  Discord, and Slack render rich preview cards.

## 0.17.0 — 2026-12-20

- **Built-in Hybrid Local Web Playground & MIT LiveCodes Tile (#188):**
  - **Native 100% Offline Web Playground (`app/playground-tile.tsx`,
    `lib/playground/templates.ts`):** CodePen-style split/stack/preview HTML,
    CSS, and JS/TS/JSX prototyping workbench with syntax highlighting, line
    numbers, auto-indent, zero-CDN offline TypeScript + JSX transpiler & offline
    JSX runtime (`__h`, `__Frag`), 7 starter templates (**HTML/CSS/JS Starter**,
    **TypeScript + Canvas Physics**, **Offline JSX Component**, **CS 101 Sorting
    Visualizer**, **WebGL Fragment Shader**, **CSS Grid & Animated SVG**,
    **Blank**), responsive viewport presets (`Full` / `1280` / `768` / `390`),
    captured live **Console** + live **Preview JS REPL** + 1-click **"Fix with
    AI"** into a Qutty Coding tile, standalone `.html` export, and 1-click
    **Promote to Folder / Denext App** (`deno.json` + `app/page.tsx` +
    `public/styles.css`).
  - **MIT LiveCodes & External Playgrounds (`desktop/playground.ts`):** 1-click
    managed local **LiveCodes** server (`livecodes` or `npx -y livecodes`)
    opening directly in a Qutty Web Tile, plus quick-launch buttons for
    **LiveCodes.io (MIT · 90+ languages)**, **CodePen**, **StackBlitz**, and
    custom self-hosted URLs.
  - **Full Workspace Integration:** Wired into Start Hub, `+` Launch Menu,
    Command Palette, the **Databases & Web Dev** Course Starter Pack,
    `.qutty.json` project templates, session save/restore, and Undo Close Tile.

## 0.16.0 — 2026-12-20

- **Full Native Jupyter Notebook Parity (#187):**
  - **Persistent Stateful Kernels (`desktop/jupyter-kernels.ts`,
    `desktop/jupyter.ts`):** Long-lived kernel workers per notebook session for
    **Python 3**, **Node.js**, **Denext (`3.0.0-denext.*`)**, and **Stock Deno**
    so variables, imports, DataFrames, and functions persist across cells — with
    auto last-expression `execute_result` (`_repr_html_`, `_repr_svg_`,
    `_repr_png_`, `_repr_latex_`, `_repr_markdown_`), automatic headless
    `matplotlib` inline PNG figure capture, IPython magics (`!cmd`,
    `%matplotlib`, `%time`, `%timeit`, `%pwd`, `%cd`, `%who`, `%whos`,
    `%reset`), **Interrupt (`■ Stop` / `II`)**, **Restart (`↻ Restart` /
    `00`)**, **Run All / Run Above / Run Below**, live **Idle / Busy** status
    pill, and kernel-backed **Tab completion**.
  - **Rich Outputs & Offline LaTeX Math (`lib/jupyter/math.ts`,
    `app/jupyter-outputs.tsx`):** Pure-JSX offline LaTeX math renderer (`$...$`
    inline & `$$...$$` display math with stacked fractions, radicals, scripts,
    and Greek/calculus/linear-algebra symbols), full GFM Markdown (tables,
    syntax-highlighted fenced code blocks, lists, links), sanitized `text/html`
    Pandas DataFrame tables, click-to-zoom PNG/JPEG/SVG plots, collapsible long
    streams, execution timing badges, and 1-click **"Fix with AI"** on
    tracebacks opening a Qutty Coding tile pre-seeded with cell + error.
  - **Syntax-Highlighted Code Cells, Command/Edit Mode UX & Sidebars
    (`app/jupyter-code-cell.tsx`, `app/jupyter-panels.tsx`,
    `app/jupyter-tile.tsx`):** Theme-native syntax highlighting, toggleable line
    numbers, auto-indent, Tab completion popover, full Jupyter Command/Edit
    shortcuts (`Shift+↵`, `⌘/Ctrl+↵`, `Alt+↵`, `Ctrl+Shift+-` split, `Esc`,
    `A`/`B`, `DD`, `Z` undo delete, `M`/`Y`, `Shift+M` merge, `C`/`X`/`V`, `O`,
    `L`, `II`, `00`, `⌘F` find), drag-and-drop cell reordering, **Outline
    (TOC)** sidebar, and live **Variable Explorer** drawer.

## 0.15.1 — 2026-12-19

- **Jupyter Notebook Polish, Node.js & Separate Denext / Deno Kernels (#186):**
  - **Fixed unintended background re-scans & layout shift:** Stabilized
    `JupyterTileBody` discovery/load callbacks with refs so parent workspace
    ticks never re-trigger kernel discovery or overwrite unsaved `.ipynb` edits,
    and replaced the width-changing `"Refresh"` / `"Scanning…"` text button with
    a fixed-width (`30px`) spinning `↻` icon button so the kernel dropdown never
    shifts.
  - **First-class Node.js (`node`) kernel support:** Auto-discovers `node`,
    executes JavaScript cells directly via `node -e`, adds `.js` script export,
    and adds a 1-click **+ Install Node.js Kernel (`tslab`)** helper in the
    **JupyterLab & Hub** tab.
  - **Separate Denext & stock Deno detection and execution:** Adds
    `~/.denext/bin` to Finder-launched search paths, detects `denext` and stock
    `deno` independently (never misreporting Denext's `3.0.0-denext.*` runtime
    as stock Deno), executes Denext cells via `denext deno eval --no-lock`, and
    provides separate 1-click JupyterLab kernel install buttons for Denext and
    stock Deno.

## 0.15.0 — 2026-12-19

- **Real Jupyter Ecosystem Integration (`desktop/jupyter.ts`,
  `app/jupyter-tile.tsx`, `lib/jupyter/`):**
  - **Native `.ipynb` Notebook Tile:** Full `nbformat` v4 editor & runner with
    Markdown/Code cells, `Shift+Enter` cell execution against real local
    runtimes (`python3`, `deno`, `Rscript`, `bash`), `jupyter kernelspec list`
    discovery, rich outputs (streams, tracebacks, PNG/SVG plots), **Strip
    Outputs** for clean Git commits, **Export `.py`/`.ts`**, native file
    browser, and OS `.ipynb` (`application/x-ipynb+json`) file association.
  - **Managed JupyterLab & University JupyterHub:** Auto-discovers running local
    Jupyter servers (`jupyter server list`), launches managed
    `jupyter lab --no-browser` (or `uv tool run jupyterlab`) directly in a Qutty
    Web Tile beside your terminal, and connects straight to department
    JupyterHub instances.
  - **One-Click Remote GPU Cluster (SSH Tunnel):** Builds and launches safe
    `ssh -t -L` port-forwarded remote `jupyter lab` sessions for university
    Slurm/GPU nodes.
  - **Clean `.ipynb` Cell Diffs in Source Control (`app/scm-diff.tsx`):**
    Automatic **Notebook Cells / Raw JSON** toggle filtering noisy
    `execution_count` and base64 image churn during Git and PR review.
- **University & CS Education Course Starter Packs
  (`lib/workspace/course-packs.ts`, `app/start-hub.tsx`, `docs/education.md`):**
  - Added 4 zero-account, 100% local-first multi-tile Course Starter Packs in
    Start Hub and Command Palette (**CS 101 / Systems & OS**, **Databases & Web
    Dev**, **Data Science & ML (Jupyter)**, **Distributed / Remote GPU Lab**)
    with 1-click **Copy `.qutty.json`** for syllabi and GitHub Classroom repos.

## 0.14.0 — 2026-12-18

- **Ghostty Parity — Complete Waves 1 & 2:**
  - **Zero-Config Shell Integration & Command Alerts:** Automatic non-invasive
    `OSC 133` + `OSC 7` hook auto-injection for `zsh` (self-restoring
    `ZDOTDIR`), `fish` (`XDG_DATA_DIRS` `vendor_conf.d`), and `bash`
    (`PROMPT_COMMAND`), plus desktop & in-app notifications when unfocused
    long-running commands finish.
  - **Terminal Progress Bars & Notifications:** Live state-colored `OSC 9;4`
    progress bars (`normal`, `error`, `indeterminate`, `paused`, `clear`) on
    tile headers and switcher-bar chips, plus `OSC 9` and `OSC 777` desktop
    notifications.
  - **Dynamic Color Queries & Theme Detection:** Full `OSC 4` (256-color
    palette), `OSC 10/11/12` (fg/bg/cursor `rgb:RRRR/GGGG/BBBB`), and
    `CSI ? 996 n` / `DEC 2031` live light/dark theme reporting for Neovim, Fish,
    and Helix.
  - **Gated `OSC 52` Clipboard Controls:** Configurable `write-only` (safe
    default), `allow`, or `deny` clipboard access for SSH and tmux sessions.
  - **Terminal UX Polish & Undo Close Tile:** Copy-on-select, hide mouse while
    typing, unfocused tile dimming, and 15-item **Undo Close Tab/Tile** (`⌘⇧T` /
    `Ctrl+Shift+T` / Command Palette).
  - **WebGL GLSL Shadertoy Overlay & Animated Cursor Trail:** GPU-rendered
    post-processing presets (`cursor-smear`, `crt-bloom`, `retro-amber`,
    `matrix-glow`, and custom Shadertoy `mainImage`) with `iCurrentCursor`,
    `iPreviousCursor`, `iTimeCursorChange`, and `iAccentColor` uniforms.
  - **Background Opacity, Native Vibrancy & Custom Background Images:**
    Translucent terminal backgrounds, macOS `setWindowBackdrop("vibrancy")`
    toggle, and URL/upload background artwork with opacity & fit controls.
  - **Leader-Key Chords, Keybind Chains & Leader HUD:** Multi-action `chain:`
    keybinds, Ghostty `keybind = ...` parser/formatter, 10 new actions, optional
    one-click Tmux `Ctrl+B` pack, and a live Which-Key **Leader HUD** pill.
  - **Live-Reloading `~/.config/qutty/config` & 32 Built-In Themes:**
    Ghostty-compatible plain-text config with automatic live reload across
    windows, plus 16 new WCAG-verified themes (Rosé Pine/Moon/Dawn, Kanagawa
    Wave/Dragon, One Dark, Everforest Dark/Light, Ayu Dark/Mirage/Light, Monokai
    Pro, GitHub Dark/Light, Nightfox, Vesper).
  - **Full Kitty Graphics Lifecycle:** Multi-frame animations
    (`a=f`/`a=a`/`a=c`), negative & positive z-index layering, placement
    tracking, full `a=d` delete modes, and `<KittyGraphicsOverlay>`.
- **Workbench Pro Upgrades & Fixes:**
  - **API Client Pro:** Auto-detect cURL / Postman v2.1 / OpenAPI 3.x / `.http`
    importer, JSON/Raw/Form/Multipart bodies, folders/search/history,
    declarative assertions + JSONPath variable chaining, JSON Tree Explorer,
    Cookies, HTML Preview, Diff vs previous run, timing waterfall, and
    5-language codegen.
  - **Database Explorer Pro:** Connection URL parser, native SQLite file picker,
    Test Connection, Environment tags, Read-Only Safe Mode, Multi-Tab SQL
    Worksheets, Format SQL, EXPLAIN, Saved Queries, Schema search,
    Data/Structure/DDL tabs, WHERE filter, Pagination, Cell Inspector drawer,
    TablePlus-style staged inline edit/insert/delete with SQL preview, and
    CSV/JSON/SQL/Markdown exports.
  - **Containers & Ports macOS `PATH` Fix:** Resolves Docker Desktop, Podman,
    OrbStack, Rancher Desktop, and Homebrew DB clients automatically when
    launched from Finder/Dock.
  - **Source Control Native Folder Picker:** Native **Browse…** folder dialog
    and persistent Recent Repositories list.

## 0.13.2 — 2026-12-18

- **Companion Glass Card Parity Over Web Tiles:**
  - Trimmed unused left overlay space (`dx`) and matched outward vertical card
    bleed (`bleed`) in the web-tile companion dock (`lib/companion/dock.ts`,
    `app/companion/use-dock-glass.ts`, `public/styles.css`) so the frosted glass
    card over Web Browser tiles has the exact same width, height, symmetric
    padding, and screen position as on Start Hub and Terminal tiles.
  - Stopped `dockRect` from double-insetting outer edges of web tiles that are
    already inset from the viewport by the layout gap, eliminating the
    horizontal and vertical jump when switching between web and non-web tabs.

## 0.13.1 — 2026-12-18

- **Companion Glass Card Stability:**
  - Fixed brief width flicker on the companion's glass card during lively head
    tilts (`data-expr="tilt"`) and Puppy/Kitten ear animations by computing
    resting SVG bounds from leaf `getBBox()` mapped through `viewBox`
    (`app/companion/use-dock-glass.ts`) and ignoring `animationend` /
    `transitionend` events originating inside `.companion-avatar` or
    `.companion-status` (`app/companion/use-floating-window.ts`).

## 0.13.0 — 2026-12-18

- **Multi-Harness Companion Brain (Antigravity / Gemini Neon, Gemini CLI, Codex,
  OpenCode & Goose):**
  - Expanded **Settings → Companion → Brain runs on** to support all built-in
    CLI harnesses alongside Claude Code, Ollama, and Anthropic API key:
    **Antigravity** (`agy acp`, e.g. Gemini Neon), **Gemini CLI**
    (`gemini --acp`), **Codex** (`codex app-server`), **OpenCode**
    (`opencode acp`), and **Goose** (`goose acp`), each running with your own
    installed CLI login/subscription and Qutty's privileged Hub MCP tools.
  - Added `AgentBrainAdapter` (`lib/companion/agent-brain.ts`) to bridge any ACP
    or Codex `AgentAdapter` to the Companion brain with automatic
    companion-persona system prompt injection, streaming replies, and strict
    sandbox enforcement (auto-allowing audited `qutty` Hub MCP tools while
    denying direct local filesystem/shell tools).
  - Added an optional **Model** override field (`harnessModel`) for CLI harness
    companion brains (leave blank to use the harness's configured default model
    such as Gemini Neon).
  - Improved companion bubble error messages (`friendlyBrainError` in
    `lib/companion/runtime.ts`) when the selected harness has disabled org /
    subscription access, isn't signed in, isn't installed, hits a usage limit,
    or can't reach Ollama — pointing users directly to **Settings → Companion →
    Brain** to switch harnesses.
  - Fixed the companion glass card (`app/companion/use-dock-glass.ts`) to
    measure wide SVG body bounds (`.companion-bead`, e.g. Puppy/Mooey floppy
    ears and Kitten whiskers) and the `.companion-status` dot so nothing
    overflows past the edges of the card when collapsed.

## 0.12.1 — 2026-12-17

- **No Close Prompt When No Shells Are Running:**
  - Closing a window on the **Start Hub** (0 tabs open), with only exited
    shells, or with only non-shell tiles (Web Browser, Document, Source Control,
    VNC/RDP/RTCI Access, or DevOps workbenches) now closes immediately without
    showing the `"Close this window?"` Keep Running / End Shells confirmation
    prompt (`lib/workspace/store.ts`, `lib/workspace/windows.ts`,
    `app/use-window-close.ts`, `app/workspace.tsx`).
  - Fixed `<CloseWindowDialog />`'s open terminal count to count only currently
    running PTY shells.
- **Test Stability:**
  - Fixed `tests/interoperable_context_test.ts` to pass a positive base
    timestamp to `createDemoSharedContextEntries()`, eliminating a rare Windows
    clock-tick sort tie.

## 0.12.0 — 2026-12-17

- **New Start Hub Launcher & Default Empty Startup:**
  - Replaced the single-button empty workspace view with a grouped **Start Hub**
    launcher (`app/start-hub.tsx`) offering one-click launch for every tile and
    connection manager:
    - **Workspace:** Terminal (`⌘T` / `Ctrl+Shift+T`), Coding Agent, Web
      Browser, Document (Code / Markdown / WYSIWYG / Hex), and Source Control.
    - **Connection Managers:** SSH (`⌘⇧O` / `Ctrl+Shift+O`), VNC, Remote Desktop
      (Windows RDP), and **RTCI Access**.
    - **Workbenches & DevOps:** Fleet CI, Denext IDE, Test Runner, API Client,
      Database Explorer, and Containers & Ports.
    - Footer shortcuts for saved layouts, Named Sessions (`⌘⇧S`), and Startup
      preferences.
  - Added **Start Hub (no tabs open)** (`mode: "hub"`) as the default startup
    behavior in **Settings → General → Startup**, alongside **Restore all tabs &
    windows from last exit** (reopening every tab kind — Terminals, Web
    Browsers, Documents, Source Control, Coding tiles, SSH, VNC/RDP, RTCI
    Access, Fleet, and DevOps workbenches), **Open custom startup layout**, and
    **One window with a new terminal**.
- **Renamed ReachMyDevice → RTCI Access:**
  - Updated user-facing labels, menus, dialogs, Command Palette actions, tours,
    Task Manager, and documentation from **ReachMyDevice** to **RTCI Access**
    while preserving full backwards compatibility for saved settings, search
    keywords, `rmdd`, and `reachmy.dev`.

## 0.11.0 — 2026-12-17

- **Coding Tiles — Interoperable Context (`interoperable-context.org` + Hub
  MCP):**
  - Added workspace-level **Shared Context Bridge**
    (`lib/agent/interoperable-context.ts`, `desktop/hub.ts`, `lib/hub/tools.ts`,
    `app/agent-context-panel.tsx`) exposing `context_list`, `context_read`,
    `context_write`, `context_delete`, and `context_export` through Qutty's
    built-in Hub MCP server so every official CLI harness in a workspace (Claude
    Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Aider) shares live
    notes, specs, ADRs, artifacts, and snippets without vendor lock-in.
  - Added a **Context** tab inside every Coding tile with live updates,
    pin/search/filter, one-click _Insert into Prompt_, _Copy AGENTS.md_, and
    portable `.interoperable-context.json` v1 bundle export/import (bundling
    `AGENTS.md`, rules, Agent Skills, commands, and shared entries while
    explicitly excluding proprietary chat histories and credentials), plus
    automatic Encrypted Workspace Backup support.
- **Denext 4.32.1 (`deno 3.0.0-denext.49`, Laufey v0.19.0 / API 72):**
  - **Strict Per-Tab Process Isolation:** passes `isolatedProcess: true` when
    supported so unrelated web tabs never coalesce onto a shared OS renderer
    process.
  - **Native WebView Tab Suspension:** Browser Memory Saver now uses native OS
    tab suspension (`setSuspended` / `isSuspended`) where supported, reclaiming
    RAM while preserving scroll position and form state for instant wake.
  - **Per-Tab CPU% Telemetry:** displays live per-tab and total Web CPU%
    alongside PID and resident RAM in the Task Manager modal.
  - **Full-Page & Clipped Screenshot Capture:** Screenshot Annotator now offers
    a one-click _Full Page / Viewport_ toggle backed by native
    `capture({ fullPage: true })`.
  - **Per-Cookie Inspection & Deletion:** Storage → Cookies in the Inspector
    Drawer now reads and deletes partition cookies natively (including
    `HttpOnly` cookies) via `listWebViewCookies` / `deleteWebViewCookie`.
  - **Native OS Now Playing & Hardware Media Keys:** syncs active tab playback
    metadata with macOS Control Center / Windows SMTC / Linux MPRIS
    (`setNowPlaying`) and handles `"media-command"` hardware media keys.

## 0.10.0 — 2026-12-16

Upgraded to **Denext 4.31.0** (`deno 3.0.0-denext.48`, Laufey API v71), lighting
up every native desktop browser and OS speech recognition capability end-to-end:

- **Browser Wave 2 — Picture-in-Picture, Now Playing & Mute Controls:**
  - Native `setMuted`, `isMuted`, `togglePictureInPicture`, `mediaState`, and
    live `"media-state"` events wired directly to `denext/desktop/window` on
    embedded web tiles.
- **Browser Wave 3 — Full Chrome DevTools & Loopback CDP Inspector:**
  - Enabled `desktop.webViews.allowCdp: true` in `denext.config.ts` and
    `.deno-desktop/config.json`, activating token-gated loopback CDP sessions
    (`enableCdp` / `disableCdp`) and the dockable Network / Console / Storage
    CDP Inspector Drawer across macOS, Windows, and Linux.
- **Browser Wave 4 — Per-Partition Browser Extensions:**
  - Direct typed wiring to Denext 4.31's `loadWebViewExtension`,
    `listWebViewExtensions`, `setWebViewExtensionEnabled`,
    `removeWebViewExtension`, `openWebViewExtensionPopup`,
    `respondWebViewExtensionPermission`, and `"extension-event"` prompts.
- **Native OS Speech Recognition Dictation:**
  - Enabled `desktop.capabilities.speechRecognition`
    (`NSSpeechRecognitionUsageDescription` on macOS `SFSpeechRecognizer` and
    Windows WinRT `SpeechRecognizer`) and wired `lib/voice/native-speech.ts`
    directly to Denext 4.31's `denext/desktop/window` speech recognition exports
    with automatic Web Speech / Demo fallback on Linux and browser demo mode.

## 0.9.0 — 2026-12-16

Major workbench milestone completing all 20 features of the Next-20 Roadmap
across IDE, Coding Tiles, Browser, Voice, DevOps, and Workspace Persistence:

- **IDE & Editor Workbench:**
  - Real Language Server Protocol (LSP) stdio client (`desktop/lsp.ts`,
    `lib/editor/lsp-protocol.ts`) with live diagnostics gutter, Problems panel,
    hover tooltips, completions, and LSP-first F12 go-to-definition.
  - Project-wide Search & Replace (`lib/editor/replace.ts`) with glob filters,
    regex capture groups (`$1`/`$&`), inline diff preview, and bulk apply.
  - Split buffers (`Cmd+\`), lossless code folding, code minimap, format /
    format-on-save, and symbol breadcrumbs.
  - Native **Denext IDE Workbench** tile (`app/denext-tile.tsx`,
    `desktop/denext.ts`) for live route exploration, desktop extensions &
    capability inspection, and safe task runs.
  - Native **Test Runner & Visual Coverage** tile (`app/test-runner-tile.tsx`,
    `desktop/test-runner.ts`) supporting Deno, Node, Rust, and Python suites
    with pass/fail trees, coverage summary, and Editor jump-to-line.
- **Coding Tiles & Multi-Agent Workflows:**
  - Automated Post-Turn Verification Gates (fmt, lint, typecheck, test) with
    one-click _Send Failures to Agent_ (`desktop/agent-tools.ts`,
    `app/agent-skills-drawer.tsx`).
  - Project Slash Commands, Skills & Rules Browser (`AGENTS.md`, `CLAUDE.md`,
    `.claude/skills`, `.agents/skills`, `.claude/commands`) usable across any
    official CLI harness.
  - Token Usage, Context Window Fill Gauge, 7-day per-harness telemetry &
    one-click structured **Session Handoff** (`lib/agent/usage.ts`,
    `app/agent-usage-bar.tsx`).
  - **Multi-Agent Side-by-Side Arena** & Best-of-N comparator in isolated git
    worktrees across official CLI harnesses (`lib/agent/arena.ts`,
    `app/agent-arena-dialog.tsx`).
  - **Automated PR Review Mode** with inline diff audit drawer and GitHub review
    publishing in Source Control (`lib/agent/pr-review.ts`, `app/scm-tile.tsx`).
- **Browser, Voice & Session Multiplexer:**
  - Browser Tab Groups badges, automatic Memory Saver sleeping tabs
    (`SleepingTabCard`), and live audio/RAM badges (`lib/web/tab-sleep.ts`).
  - Native OS Speech Recognition dictation bridge (Denext 4.31 ready with
    seamless Web Speech / Demo fallback), locale picker, on-device-only toggle,
    floating dictation HUD, and multi-surface routing
    (`lib/voice/native-speech.ts`, `app/dictation.tsx`).
  - Browser Screenshot Capture, Visual Annotator (crop, arrow, rect, text,
    pixelate-redact), and 1-click **Send to Coding Tile**
    (`lib/web/annotate.ts`, `app/screenshot-annotator.tsx`).
  - Built-in dockable **CDP Network, Console & Storage Inspector Drawer** with
    Copy as cURL, HAR 1.2 export, live JS Console Eval, and
    LocalStorage/SessionStorage/Cookies editor (`lib/web/cdp-client.ts`,
    `app/cdp-inspector-drawer.tsx`).
  - **Browser Waves 2–4** core support (Picture-in-Picture / Now Playing / Mute,
    Chrome DevTools CDP bridge, and Extensions manager; lights up natively on
    Denext 4.31).
  - **Persistent Named Sessions** & instant fuzzy Session Switcher
    (`Cmd+Shift+S` / `Ctrl+Shift+S`) with auto-checkpointing,
    pin/fork/rename/export/import, and Denext 4.31 `keepAcrossUpdates` readiness
    (`lib/workspace/named-sessions.ts`, `app/session-switcher-dialog.tsx`).
- **Built-in DevTools Tiles, SSH Ops & Encrypted Sync:**
  - Native **API Client** tile (REST, GraphQL, WebSocket, `.http` import/export,
    environments, `curl`/`fetch` export, zero-CORS runner).
  - Native **Database Explorer** tile (SQLite, PostgreSQL, MySQL schema tree,
    SQL editor, query history, mutating-SQL guard, sortable grid, CSV/JSON
    export, env-only credentials).
  - Native **Containers & Local Listening Ports** tile (Docker/Podman/OrbStack
    containers + listening TCP ports with start/stop/restart/logs, shell attach,
    localhost web-tile open, and PID terminate).
  - **SSH Ops Suite**: SSH Key Manager, Bastion/ProxyJump chain builder & visual
    hop map, Port-Forward Topology Map, and Multi-Host Cluster Broadcast groups.
  - **Encrypted Workspace Backup/Sync** (WebCrypto AES-256-GCM + PBKDF2) and
    floating **Live Resource Telemetry HUD**.

## 0.8.49 — 2026-12-14

- Consistent glass card and easier dragging for the companion:
  - You can now drag the companion's blurred glass card background (not just the
    companion face itself) to move it to another corner on both web pages and
    CLI tiles.
  - Brought the companion's rounded frosted glass card (`backdrop-filter` blur +
    theme-matched tint, sheen, hairline edge, and soft shadow) to CLI / terminal
    tiles as well, matching web tiles consistently and controlled by **Settings
    → Companion → Glass card behind the companion**.
  - Raised the in-window companion's corner insets from `6px` bottom/top (`14px`
    sides) to `22px` bottom/top (`16px` sides) so the glass card sits `12px` off
    the edge (matching web tiles) and no longer feels smashed against the bottom
    of the window or tile.

## 0.8.48 — 2026-12-14

- Automatically hide "Open in default browser" buttons and menu items whenever
  Qutty is already the OS's default browser:
  - Added a shared `useIsDefaultBrowser()` hook (`app/use-default-browser.ts`)
    backed by `defaultBrowserStatus()`, refreshed on mount, on window focus, and
    immediately after clicking **Make Qutty the default browser** in **Settings
    → Links & web**.
  - Hides the web toolbar's **Open in default browser** button, the page context
    menu's **Open link in default browser**, the bookmarks bar's **Open in
    default browser**, the terminal link menu's **Open in default browser**, and
    the non-embeddable notice button whenever Qutty is the default browser.

## 0.8.47 — 2026-12-14

- Fixed clicking the companion on a web tab hiding it instead of opening the ask
  / chat box:
  - Added a focus-transfer hold (`companionDockFocus` / `CompanionDocks.focus()`
    and `returnFocus()`) so focusing the companion's non-activating dock window
    over a native web view never treats the parent window's transient `blur` as
    switching away from Qutty (which previously shrank the dock window to `1×1`
    and hid it).
  - Hardened `useDockGlass` to always re-fit the dock window on each `shown`
    transition and whenever the window is shrunk (`<= 2px`), and ensured the
    companion chat input focuses once the dock window becomes key.
- Hid redundant tile titles when tiles are shown alone as tabs (Monocle /
  maximized mode):
  - Web tiles drop `.tile-title` (`display: none`) in Monocle / maximized mode
    so the browser toolbar and address bar span the full header width while the
    tab chip shows the page title.
  - Terminal and other tiles visually hide `.tile-title` text in Monocle /
    maximized mode while keeping the header spacer and double-click-to-restore
    target intact.

## 0.8.46 — 2026-12-14

- Taller, easier-to-read tile headers and improved Interface size scaling:
  - Raised the base tile header height (`--tile-head-h` / `BASE_METRICS.headH`)
    from `26px` to `32px` and tile header typography from `11.5px` to `13px`
    medium (`line-height: 1.2`), with matching bumps to header badges, recency
    pills, zoom pills, window controls (`22px`), web tile omnibox (`25px`,
    `12.5px` URL text), web toolbar buttons (`25×24px`), switcher chips (`28px`,
    `12.5px` text), and the Classic skin title bar.
  - Widened **Settings → Appearance → Interface size** presets from
    `0.9 / 1.0 / 1.15 / 1.3` to `0.9 / 1.0 / 1.2 / 1.4` (`UI_SCALE_RANGE.max`
    `2.2`), giving `29px` (Compact), `32px` (Default), `38px` (Large, `15.6px`
    header text), and `45px` (Larger, `18.2px` header text) tile headers.
  - Fixed `WebIcon` (`svg.web-icon`) toolbar and omnibox icons not scaling with
    `--ui-scale` because the SVG zoom selector previously excluded classed SVGs.

## 0.8.45 — 2026-12-13

- Save tabs on exit & restore at startup for **all** tab types:
  - Added full session save/restore and Saved Layouts support for **Built-in
    Editor** (`path`, `root`, `mode`), **ReachMyDevice**, **VNC / Remote
    Desktop**, and **Fleet CI Dashboard** tiles alongside terminals (reopened in
    their folders), web browser tabs (including local HTML `file://` URLs),
    Coding/Agent tiles, and Source Control tiles, preserving tile groups,
    layouts, window profiles, and maximized state across a full exit and cold
    startup.
  - Added an explicit **Save open tabs & windows on exit** toggle in **Settings
    → General → Startup** (enabled by default; turning it off clears the saved
    session on exit).
  - Fixed closing the last window when it holds only non-shell tabs (web,
    editor, Fleet, Source Control, VNC, ReachMyDevice) so its tabs are preserved
    into `session.json` on auto-quit rather than wiped, and ensured startup
    restore reopens saved open workspace windows even when the runtime's window
    session list is empty.
  - Hardened private windows so they are never written to `session.json` and
    flushed workspace snapshots on `beforeunload` / `visibilitychange`.

## 0.8.44 — 2026-12-13

- Upgraded Denext to `4.29.0` (pinned desktop runtime `3.0.0-denext.46`),
  unlocking six major native browser capabilities across macOS WKWebView,
  Windows WebView2, and Linux WebKitGTK:
- Native local `file://` HTML loading: opening `.html`/`.htm`/`.xhtml`/`.svg`
  files from Finder/Explorer/CLI or typing a local HTML `file://` URL in the
  address bar now opens directly in a native web tile with scoped sibling
  directory read access (`desktop.webViews.allowFileUrls`, never widening to `/`
  or home directories, and strictly refusing non-HTML system files like
  `/etc/passwd`), plus a one-click **Edit in Qutty Editor** action in the
  Browser menu and Site Settings popover.
- TLS security indicator, Certificate Viewer & Certificate Error Interstitial:
  the address bar security badge now reflects live TLS state (`secure`, `mixed`,
  `insecure`, or local `File`), Site Settings shows negotiated TLS
  protocol/cipher with an interactive **Certificate Viewer** (Subject, Issuer,
  validity dates/status, full chain switcher, SHA-256 fingerprint & PEM copy),
  and TLS failures present an interceptable **Certificate Error Interstitial**
  with error diagnostics, **Back to safety**, and an **Advanced → Proceed
  (unsafe)** bypass (`desktop.webViews.allowCertBypass`).
- Third-party cookie blocking & Global Privacy Control (GPC): per-partition
  privacy controls enabled by default in **Settings → Links & web → Browser**
  (`setWebViewPrivacyPolicy`, blocking cross-site tracking cookies and sending
  `Sec-GPC: 1` + `navigator.globalPrivacyControl = true`).
- Per-tile process isolation & crash/hang recovery: each web tile runs in its
  own isolated renderer process (shown with PID & memory in Site Settings); if a
  page hangs, an **Unresponsive** banner offers **Wait** or **Reload Process**,
  and if a process crashes, an **Aw, Snap!** recovery card lets you cleanly
  recreate that tile's process without affecting any other tile.
- Inspect Element in release builds: runtime per-view Web Inspector / DevTools
  is now enabled in packaged release builds
  (`desktop.webViews.allowInspectable`) via page context menu (**Inspect
  Element**), Browser menu, and OS DevTools shortcuts (`⌘⌥I` / `Ctrl+Shift+I` /
  `F12`).
- Save Page as PDF: added **Save Page as PDF…** to the Browser menu and page
  context menu using native `printToPdf` + OS save panel.

## 0.8.43 — 2026-12-12

- Default document opener & OS file associations: register Qutty as the OS
  default opener for supported document formats (`.txt`/logs, `.md`/Markdown,
  source code & config, `.html`/`.htm`/`.svg`, and CSV/data/binary hex) right
  beside **Default browser** in **Settings → Links & web → Document
  associations** (macOS CoreServices UTI registration + `CFBundleDocumentTypes`
  in `Info.plist`, Linux `xdg-mime` + `.desktop` `MimeType`, Windows per-user
  `Qutty.Document` ProgID + `RegisteredApplications` + Default Apps). Files
  opened from the OS or CLI route directly into a Qutty Built-in Editor tile in
  the active workspace window (`docs/editor.md`).
- Companion built-in looks: added **Puppy** (warm golden pup with floppy drop
  ears, caramel eye patch, cream muzzle, button nose, and Lively ear wiggle) and
  **Kitten** (ginger tabby with pointed pink-lined ears, forehead & cheek
  stripes, pink triangle nose, six curved whiskers, and Lively ear twitch)
  alongside Cutie, Bubbles, and Mooey in Settings → Companion → Look.
- Terminal renderer performance: added `AdaptiveWriteBatcher` (0 ms interactive
  echo passthrough + 16 ms / 64 KB burst coalescing for smooth WebGL throughput
  under heavy output) and architectural evaluation of `libghostty-vt` vs
  xterm.js + WebGL (`docs/terminal-performance.md`).
- Move focused tile by keyboard: added `moveFocusedSlot` (`next`/`prev`,
  skipping minimized tiles) wired to Command Palette and User Keybinds
  (`move_tile_next`, `move_tile_prev`) without inventing non-OS default
  shortcuts.
- Housekeeping: drafted Apple Keychain / browser review follow-up note for case
  `HPNSZQ83U8` (`docs/apple-keychain-followup.md`).
- Built-in Brainwires Install & Upgrade Manager (`desktop/updates.ts`, Settings
  → General → **Updates & Brainwires tools**, Command Palette, and subtle
  switcher-bar update indicator): checks latest versions and provides one-click
  install/upgrade in transparent terminal tiles for **Qutty** itself, **Denext**
  (tracking both the Denext CLI release AND independent signed-channel **Denext
  Runtime** upgrades via `denext runtime upgrade` + revocation alerts without
  needing a full Denext release), and **Fleet** (with SHA-256 checksum
  verification and direct install from the Fleet tile empty state).
- Fleet awareness & built-in Fleet CI Dashboard tile: Qutty discovers
  [Fleet](https://github.com/Brainwires/fleet)'s local OS data directory
  read-only, renders a live `Fleet running/queued` health pill in the switcher
  bar when Fleet is running, and opens an interactive Fleet tile
  (`+ ▾ → Fleet
  CI Dashboard` or Command Palette) with runner pools, live
  jobs, recent runs (guarded Re-run Failed, Cancel, Open in Web Tile), machine
  telemetry, and event journal (`docs/fleet.md`).
- Built-in VS Code-style Editors: new Editor tile (`+ ▾ → Editor`, Command
  Palette, or `✎` from Source Control) featuring a collapsible File Explorer
  sidebar and four modes — **Code / Text Editor** (line-number gutter, Tab
  indent, Find & Replace, `Cmd/Ctrl+S` atomic save), split live **Markdown
  Preview**, **Markdown WYSIWYG** rich-text editor (bidirectional GFM Markdown),
  and **Hex View / Editor** (16-byte offset/hex/ASCII view with inline byte
  editing & hex/ASCII search) (`docs/editor.md`).
- Source Control (Visual Studio parity): inline 3-way merge conflict resolution
  (**Ours / Theirs / Both**, standard & `diff3` markers), live **Commit History
  search**, per-commit **Cherry-pick / Revert / Reset (Soft & Mixed)**, inline
  branch **Merge** and **Rebase**, collapsible **Tags** management (list,
  create, delete), and one-click **Edit in Qutty** from every file row and diff
  toolbar (`docs/source-control.md`).
- ReachMyDevice: built-in, zero-install ReachMyDevice remote desktop client with
  sign-on at `reachmy.dev` (or any self-hosted rendezvous server), internal
  `reachmy.dev` web console access inside a Qutty web tile, and direct WebRTC
  remote desktop viewer tiles with Ed25519 v3 host verification, TOFU pinning,
  SAS codes, multi-monitor switching, view-only mode, and clipboard push. Added
  `docs/reachmydevice.md` pointing to `github.com/Brainwires/reachmydevice` for
  installing `rmdd` hosts and self-hosting a rendezvous/TURN server.
- VNC & Windows Remote Desktop (RDP): built-in RFB 3.3/3.7/3.8 VNC viewer tiles
  (Raw, CopyRect, DesktopSize, RFC 6143 VNC Auth, X11 keysyms, Ctrl+Alt+Del,
  clipboard, TCP & WebSocket transports) plus tabbed VNC and Windows RDP
  connection managers with OS Keychain passwords, `.rdp` import/export, and
  native launch via `mstsc.exe`, Windows App, FreeRDP, or Remmina
  (`docs/remote-desktop.md`).
- Plugins: declarative manifest plugin system
  (`~/.qutty/plugins/<id>/manifest.json`) with Settings → General management,
  safe enable/disable toggles, and automatic Command Palette `"Plugins"`
  category registration.
- Agent mode & User mode windows: `?mode=agent` opens a dedicated Agent mode
  window with an unmistakable top banner (Pause / Resume / Stop / Take Over +
  live activity log), enforcing the shared Docker sandbox and an isolated
  ephemeral browser partition until you take over.
- Quick Terminal: `?quick=1` compact drop-down style Quick Terminal window
  accessible from the Command Palette and user keybinds.
- Terminal: I/O inspector drawer (decodes CSI, OSC, APC, C0, and printable text
  with live pause, JSONL export, and automatic password-input redaction),
  terminal visual effect / shader presets & allowlisted CSS filters in Settings
  → Appearance, and local secret-scrubbed crash diagnostics in Settings →
  General.
- Terminal (macOS niceties): interactive password/passphrase prompt detection
  with a `SECURE` tile header indicator and automatic I/O inspector redaction,
  macOS Quick Look (`qlmanage -p`) in local file link menus, and a clickable
  active-folder proxy pill in terminal headers to reveal the directory in
  Finder.
- Terminal automation: `~/.qutty/bin/qutty-ctl` CLI and authenticated hub
  control endpoint (`list-tiles`, `new-tile`, `focus-tile`, `close-tile`,
  `input`, `send-key`, `open-url`, `applescript`) with ready-to-copy AppleScript
  & macOS Shortcuts snippets in Settings → General.
- Remote machines: read-only SSH probing (`BatchMode=yes` over ControlMaster)
  for remote `tmux` sessions and running coding agents (`claude`, `codex`,
  `opencode`, `hermes`) surfaced in a "Remote machines" section inside the
  Agents menu with one-click Connect and tmux Attach.

## 0.8.42 — 2026-12-12

- Windows: shell agent in Command Prompt (`cmd.exe`) — bundled `qutty.cmd`
  plugin with `doskey ,=` macro, opt-in `cmd-autorun.cmd` loaded only inside
  Qutty tiles (never modifying global Windows AutoRun), `cmd`/`bat` fence
  parsing, `del /s /q` / `rd /s /q` / `format` danger warnings, and `REM`
  commenting for blocked commands.
- Agents: scripting primitives — atomic `prompt_agent(..., wait: true)` (and
  `qutty-hook prompt --wait`), `wait_for_output` (plain text or regex against a
  tile's screen mirror), and a sequenced hub event stream (`wait_for_events` +
  `qutty-hook events` NDJSON covering `tile-open`, `tile-close`, `status`,
  `output`, and `message`).
- Terminal: Kitty keyboard protocol (`CSI > / < / = / ? u` progressive
  enhancement stack & key encoder) and synchronized output (DEC mode 2026
  `CSI ? 2026 h/l` atomic frame buffering + `DECRQM`) for flicker-free redraws
  and unambiguous keys in Neovim, Helix, Claude Code, and TUI apps.
- Terminal: Kitty graphics protocol (`ESC _ G ... ESC \`) with capability
  queries (`a=q`), chunked PNG (`f=100`) and raw RGB/RGBA (`f=24`/`f=32`)
  transfers, image cache/put/delete (`a=t`/`T`/`p`/`d`), completing inline
  images alongside Sixel and iTerm2.
- Terminal: user-defined keybinds and multi-key leader sequences (e.g.
  `Ctrl+B > c`, `send_text` escape sequences) in Settings → General with zero
  invented default bindings (honoring OS defaults and macOS
  `DefaultKeyBinding.dict`).
- Web tiles: Site Settings popover now includes per-site Pop-ups & redirects
  control, per-site Content Blocking toggle, and one-click "Clear site data"
  (origin storage, accessible cookies, zoom, and site permissions).
- Web tiles: local phishing & malware protection (Safe Browsing v4 URL
  canonicalization and local SHA-256 hash-prefix matching — never sending URLs
  or history), warning interstitial with per-session host bypass, and toggle in
  Settings → Links & web → Browser.
- Browser CI: expanded the 3-OS native webview smoke suite (`WKWebView`,
  `WebView2`, `WebKitGTK`) with deterministic checks for address autofill
  (skipping sensitive fields), multipart file upload, download events, media &
  WebSocket APIs, and per-site data clearing.

## 0.8.41 — 2026-12-12

- Terminal: Unicode 15 grapheme clustering (`@xterm/addon-unicode-graphemes`) so
  regional flags, skin-tone modifiers, and ZWJ emoji render as single cells with
  accurate cursor movement.
- Terminal: 10 new WCAG-verified themes (Tokyo Night, Catppuccin Mocha/Latte,
  Gruvbox Dark/Light, Dracula, Nord, Solarized Dark/Light, Tokyo Day — 16 total)
  plus automatic system light/dark theme switching in Settings → Appearance.
- Terminal: OSC 133 prompt navigation and output selection — jump between
  previous/next prompts, select or copy the last command's output, Option+click
  to move the cursor on the active prompt, and Option+triple-click to select an
  entire command's output.
- Workspace: searchable Command Palette in the switcher bar for quick access to
  workspace actions, terminals, web tiles, prompt navigation, settings, and
  themes.
- Terminal: inline images via Sixel and iTerm2 image protocol
  (`@xterm/addon-image`).
- Terminal: SSH helper forwards `COLORTERM` / `TERM_PROGRAM` and includes a
  best-effort once-per-host remote terminfo installer over live ControlMaster
  connections so remote shells render colors and keys cleanly.
- Terminal: font ligatures toggle and custom OpenType `font-feature-settings`
  control (with live preview and automatic DOM-renderer fallback when enabled)
  in Settings → Appearance.
- Web tiles: View Page Source overlay in the `⋯` menu with line numbers, word
  wrap toggle, and one-click Copy.
- Agents: per-agent notification sound picker (`none`, `chime`, `ping`, `soft`,
  `bell`) and delivery mode (`system`, `toast`, `both`, `off`) for finished and
  needs-input alerts in Settings → Agents.

## 0.8.40 — 2026-12-12

- Runtime 3.0.0-denext.44 (was .43), pinned in `deno.json`, on Denext 4.28.0
  (was 4.27.0): content-blocking rule lists, isolated-world autofill, and FedCM.
- Content blocking for web tiles (`docs/browser.md` → Content blocking):
  Settings → Links & web → Browser offers Off (the default), Block trackers, or
  Block ads & trackers using bundled EasyList and EasyPrivacy lists (pinned by
  revision and SHA-256, never fetched at runtime; CC BY-SA 3.0, see `NOTICE`).
  Each window's profile or private window compiles the lists natively, and the
  address bar shield and `⋯` menu let you allow or block ads per site.
- Saved passwords and autofill (`docs/browser.md`): Settings → Passwords &
  passkeys lists saved logins with search, Show/Copy (behind native OS
  confirmation), Edit, Delete, reuse warnings, "Offer to save passwords", "Never
  save" sites, and CSV import/export (Chrome, Edge, Safari, Firefox, 1Password,
  Bitwarden). Password values live only in the OS secure store, scoped per
  browser profile, and autofill in web tiles via Denext's isolated autofill hook
  on macOS and Linux.
- FedCM ("Continue with Google" account chooser): Qutty now handles web tiles'
  `navigator.credentials.get({ identity })` requests through OS-native account
  chooser and sign-in-needed dialogs (`desktop/fedcm.ts`), opening provider
  sign-in pages in the same window/partition and retrying cleanly.
- Address autofill: Settings → Passwords & passkeys → Addresses stores
  per-profile postal and contact addresses (no payment cards), fillable on
  demand from any web tile's `⋯` menu → Fill Address while strictly skipping
  password, OTP, and payment fields.

## 0.8.39 — 2026-12-11

- Default browser: links opened from other apps skip private windows and open in
  the most recently used normal window (or a new window if only private windows
  are open).
- Web tiles: popup windows opened by a page (`allowPopups: "window"`) now close
  automatically when their opener tile closes.
- Web tiles: clicking the padlock / "Not secure" button in the address bar opens
  Site Settings with connection security status, per-site permission controls
  (Camera, Microphone, Location, Notifications, and any remembered permissions),
  page zoom controls, and a shortcut to Clear Browsing Data.
- Web tiles: the address bar now offers Safari/Chrome-style inline URL
  completion from bookmarks and history (host-first before `/`, full path after
  `/`; `Enter` navigates, `→` accepts, `Backspace` / `Escape` clears).
- Web tiles: Reader mode — click the Reader icon in the address bar for a
  distraction-free article view (powered by `lib/web/extract.ts`) with reading
  time, adjustable text size (`A−`/`A+`), and Sans/Serif typography toggle.
- Web tiles: HTTPS-Only Mode (Settings → Links & web → Browser) upgrades
  non-loopback `http://` navigations to `https://` and shows a warning
  interstitial before falling back to an unencrypted HTTP site.
- CI & native tests: expanded `QUTTY_PTY_SELFTEST=webview` with a deterministic
  local fixture server verifying DOM evaluation, dictation, Readability
  extraction, navigation/back/forward, zoom, find-in-page, ephemeral private
  partition isolation, and failed-load events, and wired it into CI across
  WKWebView (macOS), WebView2 (Windows), and WebKitGTK (Linux).

## 0.8.38 — 2026-12-10

- Qutty can be your default web browser (docs/browser.md): Settings → Links &
  web → Browser shows whether it is and has "Make Qutty the default browser"
  (macOS asks you to confirm; on Windows it opens Settings → Default apps). A
  link another app opens goes to a new web tile in the window you used last, or
  a new window when none is open, a link that starts Qutty included. HTML files
  opened with Qutty do not open yet.
- Web tiles: a page's popups (a site's "Sign in with …") open in a window of
  their own, as in a browser, keeping the page's login and handing their result
  back. ⌘-click (Ctrl-click) or a middle click on a link opens it in a new tile
  in the background; with Shift too, in a new tile that takes the focus.
- History → Clear browsing data… also clears cookies and site data, the cache
  and the web view's own history, for the chosen time range, in the window's
  profile. Deleting a profile clears its cookies, site data and cache.
- macOS: the window's close / minimize / zoom buttons are centred on the
  switcher bar again.
- Runtime 3.0.0-denext.43 (was .42), pinned in deno.json, on Denext 4.27.0 (was
  4.26.0): popup windows, new-tab dispositions, clearBrowsingData, the default
  browser, and the traffic-light placement fix.

## 0.8.37 — 2026-12-09

- Release signing reads the provisioning profile without plutil, whose output
  differs between macOS versions (0.8.36's release build failed on GitHub's
  macOS 15 image and was never published). Same content as 0.8.36: passkey keys
  in the Secure Enclave.

## 0.8.36 — 2026-12-08

- Passkey keys live in the Secure Enclave on macOS (signed with a keychain
  access group).

## 0.8.35 — 2026-12-08

- Passkeys in web tiles (docs/browser.md): Qutty is the passkey provider of its
  web tiles, on macOS, Windows and Linux. A site's "Create a passkey" or "Sign
  in with a passkey" shows Qutty's own dialog naming the site and the account,
  then the OS verifies you (Touch ID or your password, Windows Hello). The
  private key is made by the OS: in the Secure Enclave or the TPM where there is
  one, where it never leaves this device, else as a software key the OS keeps.
  Settings → Passwords & passkeys lists the window's profile's passkeys with
  their protection (Secure Enclave, TPM or Software), deletes one after a
  confirmation, and has "Offer Qutty passkeys in web tiles" (on by default).
  Each browser profile has its own passkeys; deleting a profile deletes them.
  Passkeys are not synced, and Qutty stores no passwords. Not yet: passkeys in a
  site's autofill, and iCloud Keychain passkeys (they need Apple's entitlement);
  passkeys Qutty made work without it.
- Runtime 3.0.0-denext.42 (was .41), pinned in deno.json, on Denext 4.26.0 (was
  4.25.3): the WebAuthn provider hook and the platform authenticator.

## 0.8.34 — 2026-12-08

- macOS: the window buttons are back at macOS's own spot. 0.8.33's centring on
  the bar moved them up instead of down (the runtime's placement is being
  fixed); it comes back once that lands.

## 0.8.33 — 2026-12-07

- Interface size: Default is back to the original size (it had grown to 1.125×),
  with Compact 0.9×, Large 1.15× and Larger 1.3×. "Follow system text size" now
  counts the system's text size by half (macOS's largest text adds 12%, not
  24%), so a big system setting no longer stacks into an oversized interface.
  Like it bigger? Pick Large or Larger.
- macOS: the window's close / minimize / zoom buttons sit centred on the
  switcher bar when it is on top, at every interface size (they stayed at
  macOS's fixed spot near the top edge while the bar grew).
- Browser profiles (docs/browser.md): separate web identities, like Chrome's and
  Edge's profiles. Each has its own cookies and logins, History, bookmarks,
  favicons, site permissions and site zoom. Add, rename, colour and delete them
  in Settings → Links & web → Profiles; open a window with one there or with
  Window → New Window: <profile>. A window's web tiles use its profile, its bar
  shows the profile's colour and name, and the profile comes back with the
  window and with saved layouts. A web tile moved to a window with another
  profile reloads in that one. Your existing data is the "Default" profile:
  nothing changes until you add another.

## 0.8.32 — 2026-12-07

- Browser basics (docs/browser.md). Settings → Links & web has a Browser
  section: the home page (the new Qutty start page, a web page, or Blank; a home
  page set before is kept) and the default search engine (Google, DuckDuckGo,
  Bing, Brave, Kagi, or a custom https template with `%s`). The bookmarks bar
  and download notification switches moved there.
- Words typed in a web tile's address field that are not an address search the
  default engine, and "Search <engine> for …" is the first suggestion.
- The Qutty start page: a search box, your bookmarks, the sites you visit most
  (with their icons; × takes one off) and recent pages, drawn by the tile in
  Qutty's theme. New web tiles and Home show it.
- History is grouped by day, with × on each page and "Clear browsing data…" (the
  last hour, today or all time). Cookies, site data and the cache are shown but
  off until the runtime can clear them. Open it from a web tile's new ⋯ menu or
  Window → History….
- Private windows: Shell → New Private Window (⌘⇧N). Its web tiles browse in an
  in-memory partition and record no history, favicons or session; the window is
  marked "Private" and is not restored. Terminals and Coding tiles in it work as
  usual.

## 0.8.31 — 2026-12-07

- Tile groups, like a browser's tab groups, for every kind of tile. Right-click
  a chip or a tile's header → Add to New Group… (a name and a colour from the
  theme), Add to Group, Remove from Group; or drag a chip onto a group, or out
  of it. A group's chips sit together behind its label. Click the label to
  collapse the group (its tiles minimized, the label showing how many) and again
  to bring them back where they were. The label's menu renames it, changes its
  colour, moves it to another window or a new one (it arrives as the same
  group), saves it as a layout, ungroups it, or closes it (asking first when a
  shell or an agent runs in it). Window → Groups lists the groups. Groups come
  back with the session and are kept in saved layouts. Skins can style them as
  `[data-part="chip-group"]` and `chip-group-label`. See docs/tile-groups.md.
- A web tile's chip shows its site's icon (read from the page once per site; a
  globe until then) next to the page's title.
- A link a web tile opens in a new tile (a `target="_blank"` link or a popup,
  the bookmarks bar's ⌘-click or middle click) now opens right after it, in its
  tile group.
- Settings → Links → Home page can be left empty: a new web tile then opens a
  blank page instead of Google.

## 0.8.30 — 2026-12-07

- Runtime 3.0.0-denext.41 on Denext 4.25.3.
- Windows: waiting agents show as a count badge on the taskbar button (the
  runtime's overlay icon); helpers Qutty starts (git, the agent CLIs, taskkill,
  cmd.exe for .cmd shims) no longer flash a console window.

## 0.8.29 — 2026-12-07

## 0.8.28 — 2026-12-07

- A tour of the app for new users. It walks through tiles, the + menu (opened so
  you can see what's in it), the switcher bar, layouts, a tile's header, Coding
  tiles, agents talking through the hub, the companion, Source Control and
  Settings. It starts once by itself on the first launch of a new install, never
  for someone upgrading. Start it again any time from Help → Take the Tour or
  Settings → General → Take the tour. → or Enter moves on, ← goes back, Esc ends
  it. Shortcuts in it use your OS's keys. Skins can style it as
  `[data-part="tour"]`, `tour-spotlight` and `tour-tooltip`.
- Startup (Settings → General → Startup): choose what Qutty opens when it
  starts: Restore last session (the default), Open a saved layout, or One empty
  window.
- Restore last session now brings everything back after a quit, like a browser:
  web tiles at their pages, terminals as new shells in the folder they were in
  (kept shells still reattach), Coding tiles resumed per "Resume agents after
  restart", Source Control tiles, the layout, and whether the window was
  maximized. A terminal that ran a program from the + menu comes back as a shell
  in its folder, or runs it again with the new "Restart programs from the +
  menu"; other commands are never run again, and SSH tiles wait for Reconnect.
- Saved layouts: Window → Save Layout… keeps the window's arrangement (maximized
  or its size, where each tile is, and what each starts: a URL, a terminal's
  shell, folder and + program, a Coding tile's backend, folder and preset, a
  Source Control repository; never terminal contents or sign-ins). Window → Open
  Layout opens one in a new window; Settings → Startup renames, deletes, or uses
  one at startup. A layout opens in the free-form view with its proportions kept
  as the window changes size.
- Built-in layout "Code + browse + terminal": a maximized window with a web tile
  top-left, a terminal top-right and a Claude Code Coding tile across the bottom
  30%.
- Windows can be maximized (not full screen) by a layout or a restored session:
  macOS zooms to the screen's visible frame, Windows and Linux maximize.

## 0.8.27 — 2026-12-05

- Fix (macOS): closing a Qutty window no longer drops you into another app
  (Chrome) while Qutty still has windows open. The workspace window you used
  most recently now gets the keyboard, and when Qutty does the closing it
  happens before the window goes: a tile moved out of its window (the window the
  tile went to takes over), Keep Running or End Shells in the close dialog, the
  close button, End workspace, and Close Window and End Its Shells. The
  companion's windows are never picked and never move the keyboard. A window
  closed in the background while another app is in front leaves that app in
  front.
- macOS web tiles identify as a standard WebKit browser. WKWebView's own user
  agent has no `Version/… Safari/…` tokens, which Safari and other WebKit
  browsers (Orion) add; a web tile on macOS now appends them, with the version
  of the Safari installed on the Mac (`Version/26.1 Safari/605.1.15`). Nothing
  else about the page's view of the browser changes. Windows (WebView2's Edge
  identity) and Linux (WebKitGTK, which already sends the tokens) are unchanged,
  as are Qutty's own windows.

## 0.8.26 — 2026-12-05

- Coding tiles: Retry and Log in on the login card no longer miss when the tile
  isn't focused (the press used to focus the tile and move it, so the click
  landed elsewhere).
- Denext 4.25.1 (runtime 3.0.0-denext.39): fixes a local IPC lock race with
  forked children.

## 0.8.25 — 2026-12-05

- Runtime 3.0.0-denext.39 (was .36), pinned in deno.json, on Denext 4.25.0. It
  brings V8 15.8, and the runtime calls below.
- Downloads: the app icon shows a progress bar while web tiles download: the
  Dock tile on macOS, the taskbar button on Windows, the launcher on Linux where
  the dock shows one. It sums the bytes of every running download over their
  sizes, moves without a value while any size is unknown, turns yellow when all
  are paused and red for a moment when one fails, and goes when nothing runs.
  The backend sets it (no window needed), at most about 4 times a second,
  through the runtime's `Deno.dock.setProgress` (3.0.0-denext.37 and later); an
  older runtime shows nothing, as before.
- Windows: the taskbar button's jump list offers the Dock menu's New Window, New
  Terminal and, for the installed agents, Terminal: Claude Code / Codex and
  Coding: Claude Code / Codex. A task chosen while Qutty runs goes to the
  running app; one that starts it runs once it is up. It needs the runtime's
  `menuCapabilities().jumpList` (3.0.0-denext.37 and later). The macOS Dock menu
  is unchanged.
- macOS: the companion's glass card over web pages now has native glass under
  it: the system's vibrancy blurs the page behind the card, kept active though
  the dock's window never has the focus, and rounded like the card (24 px), in
  place of the flat dark square the runtime drew before. It needs the runtime to
  report `vibrancy`, `vibrancyState` and `vibrancyCornerRadius` and Denext 4.25
  or later; wherever any of them is missing, or the runtime refuses the
  backdrop, the companion keeps its CSS glass card, as before. Windows and Linux
  keep the CSS card.

## 0.8.24 — 2026-12-05

- Coding tiles: logging in no longer means copying a code. **Log in** on the
  login card now opens the sign-in page in a web tile beside the login terminal
  (Claude Code; Codex on Linux), and the CLI's own localhost callback finishes
  the login there. The CLI gets Qutty's opener as `$BROWSER`
  (`qutty-hook open
  <url>`, new). On macOS and Windows Codex ignores
  `$BROWSER` and opens the system browser itself; Qutty leaves it there (no
  second tab), and its localhost callback still finishes the login with no code.
  The code prompt came from Claude Code's printed link, which is its manual,
  paste-the-code one: Qutty never opens that kind of link for you.
- For a Google sign-in (Google refuses embedded browsers), the card has **Log in
  with system browser**, and while a login runs both the card and the web tile
  offer **Open in system browser instead**. Antigravity's Google-only login
  opens its link in the system browser; its code is still pasted into the login
  tile.
- Fix: the login card no longer stays until the next message after you log in.
  When the login tile exits logged in, its web tile closes and Qutty asks the
  CLI at once (`claude auth status`, `codex login status`); the card goes if you
  are logged in and stays if not. It also asks again when the tile or the app
  comes back into focus.

## 0.8.23 — 2026-12-05

- Denext 4.25.0 (still on runtime 3.0.0-denext.36). It retries a failed keychain
  write on Windows, and lets a window's own page lower it from a higher
  always-on-top level.
- Fix (macOS): the floating companion and its docks over web tiles no longer
  cover other apps' full-screen windows when "Show on every Space" is on. They
  float at the normal always-on-top level again, and rise one level only while a
  Qutty window is set Always on Top, so Cutie still stays above the pinned
  window. Unpin it, and the companion comes back down. A dock opened while a
  window is pinned starts above it. Where the runtime can't change a window's
  level once it is open (Windows, Linux, older runtimes), nothing changes.
- The native glass under the companion's card over web pages now also needs
  Denext 4.25 or later, the first that passes the rounded corners and the
  always-active blur to the runtime. On the current runtime the companion keeps
  its CSS glass card, as before.

## 0.8.22 — 2026-12-05

- The companion's buttons are readable on every theme: the mic, Summarize, voice
  mode and Stop beside its head, the bubble's and the transcript review's
  buttons now draw in the bubble's own ink on its paper (4.5:1 or more in all
  six themes, with every look, in the window, the floating window and on the
  glass card over a web page), with slightly bolder icons. Before, dark themes
  drew them dark grey on dark grey. The listening mic keeps its red fill, its
  icon in the disc's colour. Skins can set `--companion-button-bg`,
  `--companion-button-fg`, `--companion-button-edge` and
  `--companion-button-live-fg` (docs/skins.md).
- Terminal menu: Gemini CLI is now "Gemini CLI (API key)". Free and Google One
  users moved to the Antigravity CLI on 2026-06-18; API-key users still use
  Gemini CLI. Detection and install are unchanged.
- Fix: over a web tile, the companion can be dragged to another corner again.
  Its window follows the pointer, and on release it snaps to the nearest corner
  of the tile area, the same way as elsewhere in the window, and saves Settings
  → Companion → Corner. Over another web tile it stays above the page, with its
  glass card, bubble and buttons laid out for the new corner. Anywhere else it
  goes back into the window. A click still opens the chat. A corner picked in
  Settings while the companion is over a web tile moves it straight to the new
  corner.

## 0.8.21 — 2026-12-05

- Coding tiles move between windows like terminals: the header's right-click
  menu ("Move to Workspace N", "Move to New Window"), dragging the header out
  (onto another window, or torn off into a new one), or Window → Move Tile to ….
  The agent keeps running through the move: a turn under way finishes in the new
  window, an open permission, question or plan card can be answered there, and
  the to-do list, the queue and the model, mode and effort pickers come along.
  Agents' `list_peers`, messages, the badge and a notification's click follow
  the tile, and closing the window it left no longer ends its session. A window
  holding only Coding tiles is now kept (detached) when it closes, like one with
  terminals.
- Coding tiles on macOS and Linux: "Allow always" saves a rule again for a
  command with `^`, `%VAR%` or parentheses (`git log HEAD^`). Since 0.8.20 it
  refused them on every OS; only Windows, where a command may reach cmd.exe or
  PowerShell, refuses them now. Commands that chain, substitute or redirect
  (`;`, `&`, `|`, backticks, `$(`, `${`, `<`, `>`) are still never remembered.

## 0.8.20 — 2026-12-04

- Windows (build from source): Coding tiles run Claude Code, Codex and
  Antigravity there (`.exe` or npm `.cmd`, started with pipes; stopping ends the
  whole process tree), with Windows paths in permission rules (no escape by
  `..`, mixed separators, case or `\\?\` prefixes), Claude's session folders
  found for past sessions, and resume lines in PowerShell or cmd form.
- Windows: kept shells. The shell keeper listens on loopback TCP; the app and it
  prove the token to each other (HMAC over both nonces) before anything else is
  sent, and the port file sits in a folder only you can read. The packaged
  `Qutty-x64.exe` carries `qutty-relay.exe`, so its agents reach the hub without
  a source checkout.
- Windows: the shell agent in PowerShell (5.1 and 7), Git Bash and WSL tiles,
  installed from Settings → Agent integration only when you click Install.
  Agents inside WSL tiles reach the hub through the Windows relay (interop), or
  over the shared loopback on WSL 1 and mirrored networking. Hermes works with
  its native Windows install and inside WSL.
- Windows: the Docker sandbox with Docker Desktop (Linux containers). Each
  project mounts at its own path (`/mnt/c/…`), projects inside WSL included; the
  container reaches the hub at `host.docker.internal` while the hub keeps
  listening on 127.0.0.1 only, token required.
- Windows: the waiting-agents badge shows on the taskbar button once the Denext
  runtime draws overlay icons there; "Flash the taskbar button" in Settings →
  Agents (Linux: "Mark the window as urgent").
- Coding tiles, every OS: "Allow always" no longer saves a rule for a command
  with `^`, `%VAR%` or parentheses (it asks each time instead).

## 0.8.19 — 2026-12-04

- Always on Top for a workspace window: Window → Always on Top in the menu bar
  (a checkmark for the window in front) or at the end of the layout menu, on
  macOS, Windows and Linux. While it is on, a pin sits in the switcher bar
  (`[data-part="pin"]` for skins) and a click on it turns it off. Each workspace
  remembers it across reloads, reopened windows and launches. No keyboard
  shortcut. macOS: the floating window level (it stays on its own Space, so
  another app's full-screen window is not covered). Windows: topmost. Linux: X11
  keeps the window above; on Wayland the compositor decides (GNOME ignores it,
  KDE Plasma needs a window rule), and the tooltip says so. Greyed out, with
  why, where the runtime cannot do it (docs/always-on-top.md).
- The floating companion and its docks over web tiles float one level higher
  (`"status"` on macOS), so a pinned window never covers them. On macOS, with
  the floating companion on every Space, it now also shows over other apps'
  full-screen windows.

## 0.8.18 — 2026-12-04

- Windows: Qutty builds and runs from source on Windows x64 (README → "Windows
  (build from source)", docs/windows.md). There is no Windows download until the
  app can be code-signed. Terminal tiles run on ConPTY with PowerShell, cmd, Git
  Bash and WSL found automatically; the agent hub reaches tiles over a loopback
  TCP port with a per-tile token, through a small `qutty-relay.exe` (built with
  `deno task relay:build`) in place of the bash shims; Claude Code, Codex and
  the other agents in terminal tiles get Qutty's MCP tools and hooks. Keys
  follow Windows Terminal (Ctrl+Shift+T / W / C / V, Ctrl+Alt+1–9), each window
  has a menu bar with Exit and About, and the words follow Windows (Show in
  Explorer, Recycle Bin). CI builds Qutty from the README's recipe on a clean
  Windows runner and runs its self-tests there. Not on Windows yet: Coding
  tiles, kept shells (waits for a Denext pipe grant), the taskbar badge, the
  shell agent, the Docker sandbox.
- Linux: Ctrl+Shift+C / Ctrl+Shift+V copy and paste in the terminal (as in GNOME
  Terminal and Konsole); the exit banner names Ctrl+W and the download
  notification the file manager instead of ⌘W and Finder; no empty gap for
  macOS's window buttons above the bar.

## 0.8.17 — 2026-12-04

- Coding tiles: a `/` menu in the prompt box. Typing `/` lists the agent's slash
  commands (Claude Code's commands, skills and subagents; an ACP agent's
  commands) after Qutty's own `/clear` (a new session, asked first on a long
  conversation), `/model` (opens the model picker) and `/compact` (passed on;
  Codex's is its `thread/compact/start`). Type to filter, ↑ / ↓, Enter or Tab to
  insert, Escape to close. Anything else typed after `/` goes to the agent.
- Coding tiles: `@` in the prompt box picks a file of the tile's folder (git's
  tracked and untracked-not-ignored files, else a walk of the folder), ranked as
  you type, and inserts `@path`. Claude Code reads it as is; Codex gets the
  plain path, as its own composer does; an ACP agent also gets a link to the
  file.
- Coding tiles: Resume a past session from the launch dialog: the folder's
  recent Claude Code sessions (read from its transcript files, read only), Codex
  threads (`thread/list`) or Antigravity sessions (`session/list`, when the
  agent lists them), each with its title or first prompt, when it was used and
  how many messages. The tile opens resumed, with the session's history above
  the transcript (Codex's turns, an ACP agent's `session/load` replay).
- Coding tiles: Create a new worktree in the launch dialog runs the tile in a
  new branch's worktree, made the way Source Control makes them.
- Coding tiles: Copy on each message (on hover), Copy conversation as Markdown
  and Export conversation… (a `.md` file through the OS save panel) in the
  tile's menu, and a Find bar (⌘F / Ctrl+F while the tile has the keyboard, or
  the menu's Find…): matches highlighted, Enter / Shift+Enter to step, collapsed
  rows holding a match opened.
- Coding tiles: long transcripts draw only the rows near the view, so 3000 rows
  scroll smoothly; a streamed delta finds its row by id instead of a scan.
- Coding tiles: the tile's menu lists the agent's MCP servers and their status
  (Claude Code, Codex). Claude Code's hook output and system messages show as
  notices. Two Coding tiles in one folder that edit the same file within a turn
  are both told.

## 0.8.16 — 2026-12-04

- Companion: Cutie thinks along while your Coding agents work. While any Coding
  tile's agent is running a turn, the companion wears its thinking face (head
  back, eyes up, the dots), and goes back to normal a moment after the last one
  finishes or stops to wait for you. Its tooltip says how many are working ("2
  Coding agents working"). Questions, messages, its own thinking, the voice
  turn, reactions and the hot face still come first; it wakes the companion from
  sleep, and the idle expressions pause meanwhile. It works in the window, over
  web tiles and in the floating window. Agents in terminal tiles don't count.
  Turn it off in Settings → Companion → Reactions → "Think while Coding agents
  work" (on by default).

- Coding tiles: the agent's questions are a card now. Claude Code's
  AskUserQuestion shows each question with its options (one, or several where it
  allows), their descriptions and an Other field; Answer sends what you picked
  back to Claude as its answers (it used to get nothing). The same card answers
  Codex's questions (`requestUserInput`) and the forms MCP servers ask for
  through Codex, and an ACP agent's forms (`elicitation/create`).
- Coding tiles: a plan card for Claude Code's plan mode: the plan as markdown,
  Approve, Approve + accept edits (Claude goes on without asking for edits), and
  Keep planning with a note. The header's mode follows Claude out of plan mode.
  Codex's written plans and an ACP agent's markdown plans show as plan cards to
  read.
- Coding tiles: a to-do checklist at the top of the transcript that stays put
  while you scroll (click to collapse it), from Claude Code's TodoWrite and Task
  tools, Codex's plan updates and an ACP agent's plan. Each TodoWrite row is a
  one-line summary ("1/3 done · Running the tests") instead of raw JSON.
- Coding tiles: a subagent's work (Claude Code's Task, Codex's sub-agent
  threads, an ACP agent's sub-agent sessions) is nested under the call that
  started it, collapsed to "3 tools…" and opened with a click (or by itself
  while it waits for you), with the subagent's answer at the end. Claude Code
  now forwards its subagents' text and thinking to the tile.
- Coding tiles: queued messages can be edited or removed before they go; Send
  now stops the turn and sends them, Clear drops them. Stopping a turn (Esc)
  keeps the queue, paused, instead of throwing it away.
- Coding ▸ Codex: Revert in the Changes tab works for Codex's changes (their
  diffs applied in reverse; a file Codex created is removed), and a command's
  output streams into its row as it runs.

## 0.8.15 — 2026-12-04

- Coding ▸ Antigravity: Qutty's chat view on Google's Antigravity CLI (`agy`),
  which runs headless as an Agent Client Protocol (ACP) server (`agy acp`). The
  row shows when `agy` is installed. The transcript, permission cards (an edit's
  card shows its diff), the Changes tab, the context meter and the login card
  work as in the other Coding tiles. "Allow always" keeps Qutty's scoped rule
  (the command, the file or the folder), not the agent's own. Not logged in: Log
  in runs `agy acp --login` in a terminal tile; Qutty never sees the
  credentials. Its plan shows as one line that follows its progress.
- Coding ▸ Antigravity: the header's mode pill lists the agent's own modes
  (default, accept edits, plan, auto) and switches them while it runs, with no
  restart; so do the model picker and the effort pill, from the models and
  thinking levels the session lists. Sandbox in the tile's menu runs it with
  `--sandbox`.
- The ACP client is generic (`lib/agent/acp.ts`, protocol version 1): another
  ACP agent needs only its command line. See docs/coding-tiles.md.
-
  - ▾ → Terminal lists Antigravity (`agy`'s own terminal UI) when it is
    installed.

## 0.8.14 — 2026-12-04

- Web tiles: the companion over a web page now sits on a rounded glass card
  instead of a flat, square, dark rectangle. The card has thick rounded corners,
  a soft shadow, a fine edge and a gentle sheen, in the companion's colours:
  light on a light theme, dark on a dark one, so it looks right on a pure white
  page and on a dark one. It wraps the companion and its buttons, and grows to
  take in the speech bubble or chat box when one opens. It keeps at least 12px
  from the web tile's edges, so it no longer sits on the tile's bottom border.
  Clicks outside the card still reach the page. The macOS blur behind it is off
  for now (it showed as a flat grey block, because the companion's window is
  never the active one); it comes back once the runtime can keep it active and
  round its corners. The setting is now called Settings → Companion → "Glass
  card behind the companion over web pages" (still on by default, and your
  choice is kept). Skins can restyle the card's fill, edge, sheen, shadow and
  corner radius (`[data-part="companion-glass"]`, docs/skins.md).
- Coding tiles: "Not logged in" is a card now, not a dead-end error. When Claude
  Code or Codex says it is not logged in (or its login expired), the tile shows
  "Not logged in to Claude Code" (or Codex) with Log in, which runs the CLI's
  own login in a terminal tile in the same folder (`claude auth login`,
  `codex login`; Qutty never sees or stores the credentials), and Retry, which
  sends your last message again once you are logged in. Codex's login is checked
  when the tile starts.
- Coding tiles: a banner over the transcript when a usage limit gets close or is
  hit ("You've used 90% of your weekly limit · resets Dec 3 8am"), and while a
  request is retried ("Rate limited, retrying in 4s"), from Claude Code's
  rate-limit events and Codex's rate-limit updates. Retries also leave a
  "Retrying (2/10)…" line in the transcript.
- Coding tiles: a context meter in the header ("Context 62%"), and a "Context
  compacted" line when Claude Code or Codex compacts the conversation.
- Coding tiles: "Allow always" remembers less. It used to allow the whole tool
  for the rest of the session, so one "Allow always" on a shell command let
  every later command through. It now remembers the command (`npm test` and its
  arguments, as Claude Code's `Bash(npm test:*)`), the file, or the folder of
  edits, and the button says which: "Always allow `npm test`", "Always allow
  edits in src/". A command that chains or substitutes (`;`, `&&`, `|`, `$(`,
  backticks, redirects, newlines) is never allowed always. Codex keeps its own
  "Allow for session".
- Coding tiles: an effort pill in the header (Claude Code's `--effort`, Codex's
  reasoning effort, with the levels each model offers).
- Coding tiles: warnings and errors Codex reports, and the last error-like
  output line of a CLI, now show in the transcript instead of only in the log.
- Coding tiles: a note when the installed Claude Code or Codex is newer than the
  version Qutty was tested with, and Debug info in the tile's menu (the CLI
  version, how permission questions arrive, any events Qutty did not recognise).
  If a Claude Code release drops `--permission-prompt-tool`, the tile restarts
  it without the flag and answers its permission questions over its own control
  protocol.
- Larger interface by default. The switcher bar, its tile chips and buttons,
  tile headers (title, buttons, a web tile's address field), the bookmarks bar,
  menus, the Settings dialog, the Agents panel and the Source Control tile are
  now about 12% bigger, close to a native macOS window: 13px text instead of
  11.5px, a 29px tile header instead of 26px, a 43px bar instead of 38px.
  **Existing installs get the new size too.** For the old look, pick Settings →
  Appearance → Interface size → Compact.
- Settings → Appearance → Interface size: Compact (the old size), Default, Large
  or Larger. The terminal's font (Settings → Font) and the agent chat's text
  (Chat text) keep their own sizes.
- "Follow system text size" (Settings → Appearance, on by default): the system's
  text size scales the interface too. On macOS that is System Settings →
  Accessibility → Display → Text size, including the size set for Qutty alone;
  on Linux GNOME's Large Text / text scaling factor, or KDE's forced font DPI.
  Qutty reads it again whenever a window gains focus.
- Accessibility: with Increase contrast on (or high contrast), the interface's
  lines and secondary text are stronger and the focused tile and chip get a
  solid ring; with Reduce transparency on, menus, dialogs, the prompt box and
  the companion's glass card are opaque; Reduce motion is followed also where
  the web view does not report it; Windows' forced colours keep real borders on
  the bar's chips and buttons.
- Skins: new document properties `--ui-scale`, `--tile-head-h`, `--bar-h` and
  `--bar-w`, and the attributes `data-ui-size`, `data-contrast` and
  `data-transparency` (docs/skins.md). A tile's header is now `--tile-head-h`
  tall instead of a fixed 26px; Classic follows the interface size.
- Companion: Mooey's head is no longer a ball. It is a little taller than wide,
  narrower at the forehead and fuller at the cheeks, with a wide pink muzzle for
  a chin, ears a little lower and the horns on top. The face, the spots, the hot
  flush and the picker's thumbnail follow the new outline.
-
  - → Terminal → Antigravity: Google's agent CLI (`agy`) in a plain terminal
    tile, with a detection manifest so its tile shows working and waiting (low
    confidence: from the CLI's own strings, not a watched screen).
- Install on demand: every tool in + → Terminal and + → Coding stays listed when
  it is not installed, dimmed with an "Install…" hint whose tooltip names the
  installer. Picking one asks first ("Claude Code isn't installed. Install it
  now?") and shows the exact official command and where it installs; Install
  runs it in a terminal tile you can watch, finds the tool again and opens what
  you picked (a Coding tile still asks for its folder). A failed install keeps
  its tile and links the vendor's install docs. Tools with nothing to run here
  (Ollama for macOS is an app download; Gemini CLI without npm or Homebrew) open
  their install page instead. The commands are fixed, from each vendor's docs;
  each install is logged with its time, tool, command and result in
  `install-log.jsonl` in Qutty's app-support folder. Shell → New Tile With does
  the same; the Dock menu still lists installed tools only.
- Source Control: Discard on untracked files works again. Qutty passed git's
  `-c` options to the `trash` command too, so it failed instead of moving the
  files to the Trash.

## 0.8.13 — 2026-12-02

- Runtime 3.0.0-denext.36 (the fork's security release), pinned in deno.json
  with its integrity hash; Denext stays at 4.24.0.

## 0.8.12 — 2026-12-02

- Web tiles: a Download Manager. + → Web Browser → Downloads (also Shell → New
  Tile With → Web Browser → Downloads in the menu bar), "Show all" on a web
  tile's download bar, or the Downloads button that appears in a web tile's
  toolbar once something was downloaded, opens a list of every download from
  every web tile and window, running and past, newest first, with a search. Each
  row shows the file's name, the site it came from, its size, and while it runs
  a progress bar with the speed and the time left; it says whether it is
  running, paused, done, failed, cancelled or removed from disk, and offers
  Open, Show in Finder, Pause / Resume, Cancel, Retry (downloads the address
  again in a new web tile) and Remove from list. "Clear finished" empties the
  list of everything that is not running. The last 200 downloads are kept across
  restarts; a file you deleted since shows "Removed". A download still runs in
  its web tile, so closing the tile or its window stops it (the list shows it
  cancelled).
- Notifications when a download finishes or fails while Qutty is in the
  background: "Download finished: report.pdf" (click to show it in Finder) or
  "Download failed: big.zip — network error" (click to open the Download
  Manager). Settings → Links → "Notify when a download finishes" (on by default)
  turns them off.

## 0.8.11 — 2026-12-02

- The companion can now work with Coding tiles directly. It reads a Coding
  tile's conversation as messages (prompts, replies, tool calls and results,
  permission questions, each turn's cost) with `read_chat`, sends it a message
  with `prompt_agent`, stops it with `interrupt_agent`, answers its permission
  questions with `answer_permission`, and changes its model or permission mode
  with `set_agent`. `spawn_tile` can also open a Coding tile (agent, folder,
  preset, model) or a web tile.
- New background web tools for the companion: `web_fetch` reads a page as
  markdown or text without opening a tile, and `web_crawl` follows a site's
  links (up to 200 pages, robots.txt honoured, one request a second by default,
  and it can be cancelled). They send no cookies and identify themselves as
  Qutty.
- Settings → Companion → Tools: a switch for every tool the companion can use,
  grouped as Terminals, Web, Coding tiles, and Hub and messaging, with "Turn all
  on" and "Defaults". A tool that is off is not offered to the companion, and a
  call to it is refused and logged under Activity. `answer_permission` has a
  mode: "Ask me first" (the default: the companion asks you in its bubble, and
  your click decides) or "Decide on its own". `web_crawl` has a "Respect
  robots.txt" switch. Switching off a tile tool such as `send_message` only
  stops the companion using it: agents in tiles keep their tools.
- New installs start with the most invasive tools off: `answer_permission`,
  `web_eval`, `web_crawl`, `close_tile`, `set_agent`, `interrupt_agent` and
  `web_type`. `write_tile` stays on, because "restart the dev server" and voice
  commands to the companion type into terminals with it. If you are upgrading,
  every tool you had stays on; only the new ones start at their defaults. See
  docs/companion-tools.md.

## 0.8.10 — 2026-12-02

- Denext 4.24.0 (runtime 3.0.0-denext.30).
- Notifications when an agent needs you. While Qutty is in the background, an
  agent that starts waiting on you now posts a system notification, titled with
  the agent and its tile ("Claude Code — api-server") and saying why: "needs
  permission: Bash `npm test`", "asks: …", or "finished: …" with the first line
  of its reply. Commands and replies are cut short, and anything that looks like
  a token is hidden. There is one notification per wait; it goes away once the
  agent moves on, the tile closes, or you look at the tile. Clicking it brings
  Qutty forward on that tile. It covers Coding tiles (a Coding tile runs Claude
  Code or Codex headless behind Qutty's own chat view) and agents in terminals,
  the same ones the app icon's badge counts, in every window and with every
  window closed. macOS asks for permission the first time; if you say no,
  Settings → Agents shows how to turn them on. Settings → Agents → "Notify when
  an agent needs you" (on by default) turns them off, and "Bounce the Dock icon
  for permission prompts" (off by default) also bounces the Dock icon.
- The app icon's badge now stays up to date with every window closed (the app in
  the menu bar).

## 0.8.9 — 2026-12-02

- The companion is called Cutie by default. A name still set to the old default,
  "Companion", becomes "Cutie"; a name you chose is kept.

- The companion's built-in look is now called Cutie (it was Loopy, a name left
  over from when it was a paper clip). A saved choice of Loopy is read as Cutie,
  so nothing changes on screen.
- Two new looks for the companion, beside Cutie in Settings → Companion → Look:
  Bubbles, Cutie's ball made of little bubbles packed together, which wobble
  gently with Lively on; and Mooey, a cow with caramel spots, floppy ears, small
  horns and a big pink muzzle. Both wear Cutie's face, so every mood, the hot
  face, sleeping, talking, the little idle expressions and the eyes that follow
  the pointer work on them too. Each look has its own colours, on light and dark
  themes, and over a web page the frosted glass behind the companion takes the
  look's colour. The picker's thumbnails are now drawn by the looks themselves.
  A look of your own can no longer use the id `cutie`, `bubbles` or `mooey`.

## 0.8.8 — 2026-12-01

- Terminal tiles are just terminals again. Claude Code, Codex, Gemini CLI,
  opencode, aider and other agents opened from + → Terminal (or started by hand
  in any terminal) now run in a plain terminal tile, with no header card, "Ask
  Claude…" prompt box or side rail drawn around them. For a GUI, use + → Coding:
  Qutty's chat view, with the agent running headless behind it. Settings → Tiles
  → "Show a GUI around agent harnesses" and the "GUI overlay" item in a tile's
  header menu are gone; a saved choice for either is simply ignored, and saved
  workspaces open as before. Qutty still recognises the agents in your
  terminals: their name and status on the tile's header, the activity dots, the
  app icon's badge for agents waiting on you, the companion, and resuming them
  after a restart all work as before. The Terminal menu's tooltips now say "in a
  plain terminal".

## 0.8.7 — 2026-12-01

- Web tiles: the companion now sits on frosted glass in its own colours when it
  is over a web page. The page behind the companion, its buttons, and its speech
  bubble or chat box is heavily blurred and tinted from the theme (or the skin's
  colours), light or dark. The glass covers only what the companion shows, and
  grows when a bubble or the chat box opens. It is on by default: Settings →
  Companion → "Blur behind the companion over web pages". macOS uses the
  system's vibrancy; on KDE Plasma, KWin's blur when its Blur effect is on.
  Elsewhere the companion stays on the plain page as before. Terminal and agent
  tiles, and Floating, are unchanged. Skins can restyle the glass
  (`[data-part="companion-glass"]`, docs/skins.md).

## 0.8.6 — 2026-11-30

- Web tiles: the companion now sits on top of the web page instead of in a dark
  band across the bottom of the tile. The page keeps the whole tile. When the
  companion's corner is over a web tile, Qutty draws the companion, its speech
  bubble, chat box and buttons in a small transparent window above the page.
  That window follows the Qutty window when it moves, resizes or goes full
  screen. Clicks next to the companion go through to the page, and clicking the
  companion never takes the keyboard from the page. The companion hides while
  another app or Qutty window is in use, and while the window is minimized, and
  comes back when you return. Terminal and agent tiles are unchanged. Dragging
  the companion to another corner doesn't work while it is over a web tile; pick
  the corner in Settings → Companion, or drag it while it's over a terminal.

## 0.8.5 — 2026-11-28

- The companion has a natural voice of its own: Kokoro, a neural voice that runs
  on this computer. Nothing is sent anywhere. Settings → Voice → Voice engine
  lists it first, and it is the default: until its model is downloaded (337 MB,
  once, from Hugging Face and GitHub, with each file's SHA-256 checked) this
  computer's voice keeps speaking, as it does where the audio library has no
  speech. Pick from 28 American and British English voices ("American English —
  Heart"); the rate, the volume and Test voice work as before, and talking still
  cuts the companion off at once. Speech starts about half a second after a
  reply's first sentence. The model is loaded on the first thing said and
  unloaded after five quiet minutes. English only for now. See
  docs/voice-kokoro.md for the sources and licenses.
- Settings → Voice shows one voice list, the one that speaks: Kokoro's voices
  once its model is downloaded, this computer's voices until then and when "This
  computer's voice" is the engine. The ▶ button previews the picked voice with
  the engine in use. Changing between Kokoro and this computer's voice keeps the
  voice you had picked for each.

## 0.8.4 — 2026-11-28

- Settings → Voice: the list of this computer's voices is easier to use. It used
  to be one long list of every voice the OS has, many of them for other
  languages. Now it shows the voices for your language: your region first, then
  the language's other regions, each with Premium voices first, then Enhanced,
  then Standard. Each entry says what it is, like "Zoe — Premium · US English".
  "Show all languages" adds the other languages, one heading each. The novelty
  voices (Bells, Zarvox, Bad News…) and macOS's Eloquence voices (Eddy, Flo,
  Grandma…, listed once per language) go in a "Character voices" group, hidden
  until "Show character voices" is on. The voice you picked always stays in the
  list. A ▶ button next to the list says a short line in the picked voice,
  cutting off anything being said. On macOS, when no Premium or Enhanced voice
  is installed for your language, a hint says where to get one (System Settings
  → Accessibility → Spoken Content → System Voice → Manage Voices). A voice is
  now saved by its id, so two voices with the same name (Eddy in English and in
  German) are told apart; a voice saved by name before is moved over the next
  time Settings → Voice opens and sounds the same.
- Skins: the voice row, its preview button and the hint are new parts:
  `[data-part="voice-picker"]`, `[data-part="voice-preview"]` and
  `[data-part="voice-hint"]` (docs/skins.md).

## 0.8.3 — 2026-11-28

- The bundled voice library (on-device push-to-talk) is built for every Mac or
  PC of its kind, not tuned to the release machine's CPU. Before, whisper.cpp
  optimized itself for the build runner's chip, so a library built on a newer
  Apple chip could use instructions (such as Arm's i8mm) an M1 does not have,
  and an Intel build could do the same for older Intel Macs. The 0.8.2 Apple
  Silicon build failed on this; 0.8.0 and 0.8.1 may crash on older Macs when
  voice input starts. Release builds now set `SOURCE_DATE_EPOCH`, whisper.cpp's
  reproducible-build switch, and start from a fresh build cache.

## 0.8.2 — 2026-11-28

- Agent tiles read like other chat apps. The transcript's text is 15px with a
  1.6 line height, and tool cards, thinking, footers, notices, buttons and code
  are 13px. Before, the body was 14px and the rest 12px or less. The prompt box
  uses the same sizes, in agent tiles and in the harness overlay. Settings →
  Appearance → Chat text size picks Small (13px), Medium (15px, the default) or
  Large (17px). The terminals keep their own font size.
- A wide agent tile gives the transcript more room. The column is 62% of the
  tile's width, at least 720px and at most 1120px, so a ~1900px tile gets a
  1120px column where it used to get 760px. It goes by the tile's own width, so
  split tiles size their columns separately. Paragraphs stop at about 90
  characters to stay readable, while code blocks, tool cards and permission
  questions use the whole column. The prompt box is the width of the column and
  lines up under it.
- "Jump to latest" now sits centred at the bottom of the transcript, just above
  the prompt box. It used to sit in the bottom-right corner, where the companion
  covered it. On a narrow tile, where the two can still meet, the companion
  moves off the pill as it does for the prompt box.
- Skins: the chat's sizes are CSS properties (`--chat-size`, `--chat-text-sm`,
  `--chat-text-xs`, `--chat-code-size`), and the pill is a new part,
  `[data-part="agent-jump"]` (docs/skins.md). Classic's prompt box follows the
  chat text size.
- The `+ ▾` menu is now a short list of submenus instead of one long scrolling
  list: Web Browser (Open, History, Bookmark Manager), Shell (your default shell
  first, then the others installed), SSH (Connections Manager, then your saved
  hosts), Terminal (Claude Code, Codex, opencode and the other agent tools in a
  terminal with Qutty's overlay, and your recent Ollama pairs) and Coding
  (Qutty's chat view on Claude Code, Codex, Ollama and the Anthropic API, with
  your presets, then Ollama models…). The "(chat)" suffixes are gone: the
  submenu says it. Source Control and Worktrees… stay below. The submenus follow
  the usual menu keys (↑/↓, → or Enter opens, ← or Escape closes), open when the
  pointer rests on their row and stay open while it moves into them, and stay
  inside the window near its edges. Every row's tooltip says what it opens.
- Shell → New Tile With in the menu bar has the same submenus (History and
  Bookmark Manager moved there from the Shell menu), and the Dock menu's agent
  items are now Terminal ▸ and Coding ▸ submenus, with Claude Code and Codex in
  a terminal as new choices.

## 0.8.1 — 2026-11-28

- Switcher bar: after a focus change the focused chip always scrolls fully into
  view. The bar could take its own re-aimed scroll for yours and stop 2 px
  short, and each stall started another watcher that restarted the scroll.
- Tests: a failed end-to-end step no longer makes every later step wait out a
  6-minute browser launch; each test file runs on its own with a time limit, and
  failures print as they happen.

## 0.8.0 — 2026-11-24

- The app icon shows how many terminals have an agent waiting for you, as iTerm2
  does: a badge on the Dock icon on macOS. On Linux it is a count on the
  launcher where the dock reads launcher badges, else a "(N) " in front of the
  window titles. An agent counts while it waits on a permission prompt, a
  question (including an agent's `ask_user`) or anything else it needs you for
  (Claude Code's notifications, Codex's approval prompts, an approval prompt
  read off the screen). An agent that finished its turn, or that Claude Code
  reports idle at its prompt, counts until you look at its tile (it has the
  focus in the front window); one that finishes in the tile you are looking at
  never counts. Terminals in every window count, and the badge goes when none is
  waiting. Settings → Agents → Waiting agents turns it off.
- Downloads in web tiles. A download still opens the save panel, and then a
  small bar in the tile shows its name and progress, with Pause and Resume where
  the system supports them, Cancel, and Show in Finder once it is done.
- Site permission prompts in web tiles. When a site asks for the camera, the
  microphone, your location, notifications or another permission, a bar in the
  tile names the site and what it wants, with Allow and Deny. Tick Remember and
  the answer sticks for that site and that permission. Settings → Links → Site
  permissions lists what you remembered, with Forget per entry and Clear all.
  Before, every such request was refused.
- The macOS apps and the Linux packages now ship the voice audio library
  (on-device push-to-talk and playback), built for each architecture and signed
  with the app on macOS, so voice works without installing it by hand.
- Built on Denext 4.22 (runtime 3.0.0-denext.28):
  - The Dock menu uses Denext's own backend Dock menu. Items and behaviour are
    the same. New Terminal and the chats go to the window Denext names as
    frontmost, and Reopen Closed Window lists windows in the order you closed
    them.
  - A tile's title takes the foreground program, its folder and its arguments
    from the runtime's own terminal query (`Deno.Pty.foreground()`) on every
    system. The macOS and Linux readers stay as the fallback.
  - Dragging a tile out of its window drops it on the window really in front
    where windows overlap (the system's stacking order), not the one focused
    last.
  - The voice audio library can be bundled into the app per architecture
    (`deno task audio:lib --native`), and the app finds the bundled copy first.
  - The agent hub's and the shell daemon's socket paths come from Denext's local
    IPC paths (a named pipe on Windows, for the Windows port). On macOS and
    Linux the paths are unchanged, so `QUTTY_SOCK` and the shims work as before.
  - The menus self-test reads the menu bar and the Dock menu back from the
    system where the runtime can.

## 0.7.3 — 2026-11-21

- Source Control, a tile like VS Code's Source Control view for one git
  repository (or worktree). Open it from `+` → Source Control, View → Source
  Control, or a terminal header's right-click menu → "Source Control for This
  Folder". It shows the branch picker (switch, with a warning when the tree is
  dirty; create), ahead / behind, and Fetch / Pull / Push / Sync with progress
  and Cancel. It has a commit box (⌘↩ in the box commits; Commit Staged, Commit
  All, Amend; with nothing staged it offers to stage everything), and the Merge
  / Staged / Changes / Untracked groups with stage, unstage and discard per file
  and per group. Discards ask first, and untracked files go to the Trash where
  there is one. A diff view (unified or side by side) stages, unstages and
  discards single hunks. Below that are the history with a graph lane and each
  commit's files and diffs, stashes (push with a message, apply, pop, drop), and
  worktrees. The tile refreshes on file changes, focus, its own actions and
  agents' finished turns. Files an agent tile changed carry an "agent" badge.
  "Follow focused terminal" re-targets it. Git runs in hidden PTYs (no new
  permissions). Credentials are git's own helpers and ssh-agent; Qutty never
  handles a password. docs/source-control.md has the details.
- Worktrees as workspaces: New Worktree (an existing or new branch) checks out
  to `<repo-parent>/.qutty-worktrees/<repo>/<branch>` (or under Settings →
  Source Control → Worktree folder) and opens it as a workspace of its own, a
  window with a terminal in the worktree. Open as Workspace does the same for
  any listed worktree. Remove runs `git worktree remove`: it asks before
  `--force` on a dirty checkout and never deletes the branch. Worktree
  workspaces wear a "⑂ branch" badge with their repository's name in the bar,
  and are grouped by repository in the Workspaces menu (which gains
  "Worktrees…"). New agent tiles there start in the worktree. The agent hub's
  `list_peers` / `whoami` give each tile's worktree folder and branch.
- Agents resume after a restart. Kept shells survive quitting Qutty but not a
  reboot or the loss of the PTY daemon. Now each tile's agent session is
  recorded at the quit: the Claude Code or Codex session id that the hub's hooks
  report. When the shells did not survive, the restored tile's fresh shell `cd`s
  to the agent's folder and runs `claude --resume <id>` or `codex resume <id>`,
  with the flags Qutty normally adds (MCP server, hooks). An agent tile from the
  `+` picker comes back for this too. The resumes are staggered. With more than
  eight, Qutty asks first: Resume 8, Resume All, or Don't Resume. A tile whose
  kept shell survived is never resumed into, because its agent is still running.
  Neither is an agent that had already quit to its shell. A resumed tile shows
  "resumed" in its header until the agent's first turn. Settings → Tiles →
  "Resume agents after restart" (on by default) turns this off, and a tile's
  header menu (right click) has "Don't resume this agent". Other agents give
  Qutty no session id, so they are not resumed.
- Agents also come back after a crash, a kernel panic or a power loss.
  - **The live record:** Qutty keeps a record of the session as it changes, in
    `live-session.json` in the app folder. It holds each workspace's tiles and
    layout, and each terminal's folder and agent session. It is written
    atomically, with changes gathered for a second before each write. An agent
    that quits back to its shell drops out of the record. A clean quit removes
    the file.
  - **After an unclean exit:** the next launch finds the file. It brings back
    the workspaces' tiles and layout (shells in their folders) and resumes the
    agents, the same way as after a quit that kept the shells. Before this, such
    a launch got the layout settings back, but only one fresh shell.
  - **When the shell keeper dies mid-session:** if the PTY daemon dies while
    Qutty runs, the window offers "Restart shells and resume N agents" in a
    strip at the bottom. It does not block anything: Dismiss leaves the tiles
    ended.
- Screen-based agent state. Qutty now tells working / waiting for you / idle for
  agents without hooks, by reading the bottom of the tile's screen against
  per-agent detection manifests. Manifests are bundled for Claude Code, Codex,
  Gemini CLI, opencode, aider, GitHub Copilot CLI, Cursor Agent, Amp, Qwen Code,
  Kimi Code CLI and Droid. The state feeds the same status as the badges, the
  overlay and the companion.
  - Hooks stay authoritative. For a hooked agent, the screen only adds an
    approval prompt the hooks did not report.
  - "Waiting" needs a matched approval UI. Qutty never guesses it.
  - The foreground process's name and arguments now also identify the agent, so
    the harness overlay turns on for these agents, including Node and Python
    CLIs such as `node …/gemini`.
  - Your own manifests, JSON or TOML, go in `agent-detection/` in Qutty's app
    folder and always win.
  - In the devtools, `qutty.agentDetection()` shows what was detected for the
    focused tile, which matcher fired, and the state.
  - docs/agent-detection.md has the format.

## 0.7.2 — 2026-11-21

- Skins. A theme sets the colours; a skin changes how the chrome is drawn:
  fonts, borders and bevels, tile title bars and window buttons, button and
  scrollbar shapes, menus, dialogs, the switcher bar. Settings → Appearance →
  Skin has two built in. "Qutty" is the app's own look. "Classic" is a late-90s
  desktop: grey bevelled frames, every tile a child window with a gradient title
  bar and square Minimize, Maximize and Close buttons, a toolbar for the bar,
  flat menus and wide scrollbars, drawn entirely in CSS with a light grey colour
  set of its own ("Use the skin's colours" turns that off, so it takes your
  theme).
- Your own skins: a folder with a `skin.json` and a `skin.css` in the skins
  folder (Settings has Open skins folder and Reload skins; on macOS it is
  `~/Library/Application Support/org.qutty.Qutty/skins/`). "Start from Classic"
  copies the Classic skin there as a template. A skin can bring colours, a
  terminal font, fonts and images of its own. Skins never run code and never
  reach the network: `@import`, remote `url()`s and anything else that could
  load something are refused, and a skin's images and fonts are read from its
  own folder only. A skin that fails a check shows the reason in Settings and
  Qutty's own look is used. docs/skins.md has the format and the list of parts a
  skin can style.
- Tile frame options, under any skin: Settings → Appearance → Skin → "Frame
  buttons" puts each tile's Minimize, Maximize and Close buttons on the left or
  the right of its header, and "Title" aligns the title left, center or right.
  Each can follow the skin's default. (The window's own buttons on macOS are the
  system's and stay where they are.)
- Companion looks: Settings → Companion → Look picks what the companion looks
  like. Loopy is the built-in look; a look of your own is a folder of pictures
  (SVG, PNG, WebP or GIF), one per mood, of which only `idle` is required: a
  missing mood uses a related one, then `idle`. Optional mouth frames make it
  talk, and an optional `look.css` restyles its bubble. Open looks folder,
  Reload looks and Create a look… (a starter look with a README listing every
  mood) are beside the picker, and the floating companion wears the same look.
  Pictures reach the page as data: URLs; looks run no scripts. The procedure is
  in docs/companion-looks.md.
- A quote of the day. At startup the companion shows a short quote with its
  author in its bubble, with an Another button. If Qutty stays open past
  midnight, the next day's quote comes with your first click, key press or
  window focus after midnight. It shows once a day in one place, the floating
  companion when it floats, and every window gets the same quote for the same
  date. The 217 quotes are public domain: Marcus Aurelius, Seneca, Thoreau,
  Dickinson, Shakespeare, Franklin and other writers who died long ago, with
  disputed attributions left out. On by default; Settings → Companion →
  Messages.
- Encouragement, off by default: now and then the companion says a short kind or
  inspiring line (90 of them, none repeated until all have been said). You
  choose how often: rarely, sometimes or often (about every 2–4 hours, 45–90
  minutes or 20–40 minutes of use). It never shows over a question or another
  message, while you type, while the companion sleeps, or while the companion is
  off.
- Voice mode: Settings → Voice (or Settings → Companion, or the new speaker
  button beside the mic) reads everything in the companion's bubble aloud.
  Answers are read sentence by sentence as they stream in. Messages, agents'
  questions with their buttons, the quote of the day with its author, and
  encouragement are read too. Agents' notes and errors get a short summary.
  Code, markdown and links are left out ("code omitted"). It uses the system
  voice unless you picked a cloud voice, with your voice, speed and volume. A
  new bubble cuts off the old one, closing a bubble stops its speech, and
  talking stops it. With several windows open only one speaks: the floating
  companion, or else the window you used last. That also applies to "Read aloud"
  answers, which before could be read once per window.

## 0.7.1 — Denext 4.20.1, a Dock menu, a floating companion

- Denext 4.20.1 (runtime 3.0.0-denext.27): fixes and security updates, among
  them a child web view no longer fights the window over the cursor and CEF
  security fixes.
- A Dock menu on macOS, like iTerm2's: right-click Qutty's Dock icon for the
  open workspace windows (the frontmost one checked; choose one to bring it
  forward), New Window, New Terminal (in the frontmost window, or a new window
  when none is open), "Claude Code (chat)" when Claude Code is installed, "Codex
  (chat)" when Codex is, and Reopen Closed Window with the workspaces whose
  terminals still run. It follows the windows as they open, close and take the
  focus, and works with no window open.
- The companion can float. Settings → Companion → Floating puts it in a
  transparent window of its own, above the other windows: the face, the speech
  bubble, the chat box, the questions' buttons and the mic, Summarize and Stop
  buttons, with clicks passing through everywhere around them. Drag the
  companion to move it; it opens there next time. One floating companion serves
  every workspace window: agents' questions and `qutty-hook say` from any of
  them show in its bubble, and the windows draw no companion of their own. It
  never takes the keyboard from a terminal, except while its chat box is open;
  closing the chat gives the keyboard back. "On every Space" (on by default)
  keeps it on every virtual desktop. With every window closed it stays while
  Qutty lives in the menu bar or tray, so questions still reach you. Switching
  between In window, Floating and Off takes effect at once. Where the system
  can't float a window (no transparency or click-through, Wayland without
  layer-shell) Floating is grayed out with the reason and the companion stays in
  the window.

## 0.7.0 — Codex and API agent tiles, a Changes tab and presets, per-tile zoom, qutty.org

- Agent tiles run Codex, a local Ollama model, or Anthropic's API, not only
  Claude Code. The `+` menu has "Codex (chat)" beside an installed Codex,
  "Ollama (chat)" in the Ollama section, and "Anthropic API (chat)" once an API
  key is saved (Settings → Companion).
  - Codex runs as `codex app-server` (its JSON-RPC, with the user's own login):
    its messages, reasoning, commands with their output (a plain read, listing
    or search shows as Read, LS or Grep), file changes with their diff and MCP
    calls are the same rows Claude Code's are. Codex's approvals are asked in
    the tile (Allow / Allow always / Deny); the permission mode picks Codex's
    approval policy and sandbox. The model picker lists Codex's own models, a
    reopened tile resumes its thread, and Open in terminal runs
    `codex resume <thread>`.
  - Ollama and the API run Qutty's own agent loop (the companion's) with Read,
    Write, Edit and Bash tools in the tile's folder. Reads go ahead; edits and
    commands ask first, as the permission mode says (plan mode only reads). Stop
    or Escape stops the model and a running command. The picker lists Ollama's
    models, or the API's (opus, sonnet, haiku).
- Zoom per tile. View → Zoom In, Zoom Out and Actual Size (⌘= or ⌘+, ⌘-, ⌘0,
  numpad keys too; Ctrl elsewhere) zoom the focused tile only: a terminal's font
  grows or shrinks over Settings' font size and its grid refits, an agent tile's
  transcript and prompt and a harness overlay's prompt scale, and a web page
  zooms as before, remembered per site. A tile that is not at 100% shows its
  zoom in its header; a click there puts it back. Each tile keeps its zoom when
  the workspace is shown again and when it moves to another window. The terminal
  font's own size stays in Settings → Appearance, which ⌘= / ⌘- / ⌘0 no longer
  change.
- View → "Zoom All Tiles Together" (also Settings → Appearance → Zoom, off by
  default): zooming changes one level that every tile in every window shows. Web
  pages follow it, except a site zoomed on its own, which keeps its zoom until
  Actual Size hands it back to the shared level. Turning it off gives each tile
  its own zoom back.
- View → "Zoom Tile" is now "Maximize Tile" (⌘↩), a checkbox that is checked
  while the focused tile is maximized. It was the same toggle as Maximize /
  Restore under a second name, and with one tile in the window it changed
  nothing on screen.
- Agent tiles review what the agent changed, and start in a role.
  - A Changes tab (beside the transcript, once the session edits a file): the
    session's Edit, MultiEdit and Write calls as one diff per file, with Open in
    the editor (Settings → Links' editor, at the first changed line), Accept
    (the file leaves the list until the agent changes it again) and Revert, per
    file or all, asked first in the tab. Revert only takes back this session's
    changes, inside its folder: the file as it was before them when it is still
    as the agent left it, else each edit undone where its text still is; a file
    that changed in a way it cannot undo is left alone and says why.
  - Presets (roles) in Settings → Agents: a name, a model, a permission mode,
    tools allowed without asking and a system prompt added to Claude Code's own.
    Each is a "(chat)" item in the `+` menu and a choice in the new-agent
    dialog; a tile keeps what it started with.
  - The permission mode in the header (ask / accept edits / plan / bypass,
    bypass confirmed first); switching restarts the session, resumed.
  - A permission question shows under the tool call it is about, not after it.
  - A tile that resumes a Claude Code session shows its history from Claude
    Code's own transcript file (`~/.claude/projects/…/<session>.jsonl`, only
    read), falling back to the saved copy.
  - Avatars: a small pattern from each agent's name in its backend's colour
    (Claude Code, Codex, Ollama, the API), in the tile header and the Agents
    panel.
  - On Codex, Ollama and the API too: a preset names its backend (Settings →
    Agents → Agent) and shows under that backend's "(chat)" item; Ollama and the
    API take its system prompt and allowed tools (plain tool names), Codex its
    model and permission mode. The mode menu says what each mode does on Codex
    (its approval policy and sandbox). Codex's file changes show in the Changes
    tab file by file, without Revert (Codex reports diffs, not edits Qutty can
    undo); Ollama's and the API's edits and writes can be reverted.
  - On a Codex tile, "Allow always" is Codex's own allow-for-the-session of that
    one request: a later, different command is asked again, instead of every
    command going ahead once one was allowed always.
- The app icon wears the companion's everyday face: the neutral face it has at
  rest in the app (arched brows, teal eyes, a small closed smile) instead of the
  excited one with the open mouth. The Dock, taskbar, tray and favicon icons
  follow.
- A website, qutty.org, in `site/`: a Denext app, static-exported, with the
  features, downloads for every platform (the hero's button picks the file for
  your Mac or Linux machine), the changelog, and screenshots taken from the
  app's demo build in headless Chromium. CI builds it; `deno task deploy` in
  `site/` publishes it.
- Web tiles: Find in Page… in a page's right-click menu, and Find in Page… and
  Developer Tools in the View menu (for the focused web tile; their keys stay ⌘F
  and ⌥⌘I). An agent's `read_screen` of a page the window cannot look inside
  (the browser demo's iframe engine) answers with the page's title and address
  and why there is no text, instead of an error.
- The harness frame goes as soon as the harness quits back to its shell, also in
  a tile that is not focused and in a shell without Qutty's prompt marks: the
  app notices the terminal's foreground program change with the shell's prompt.
- Fixed: after a focus change the switcher bar sometimes left the focused chip
  scrolled out of view on the left; it now scrolls back to it whenever the strip
  settles until the chip shows (a scroll of yours stops that).
- Fixed: quitting with "Keep Shells Running" right after moving a tile to
  another window lost that tile at the next launch (its shell kept running with
  no tile).
- Fixed: the Codex hooks' trust check could run twice after an Install, when the
  hub's own check at its start was still reading the config files.

## 0.6.1 — Denext 4.20, a GUI around agent harnesses, a roomier agent tile

- Denext 4.20 (runtime 3.0.0-denext.25). In a web tile, holding the talk or
  dictate key now holds it, as in a terminal: the page reports the key's
  release, where before a press latched until the next one. A web tile that
  loses the focus hands the keyboard back without bringing Qutty's window to the
  front, and a page moving with a sliding tile is followed frame by frame. The
  companion's web tools run on pages whose Content-Security-Policy refuses
  `eval`.

- A GUI around agent harnesses. A terminal that runs Claude Code, Codex, Gemini
  CLI, opencode, aider or another coding-agent harness gets a frame around the
  harness's own terminal UI, which stays real and interactive in the middle.
  - Qutty knows the harness from the agent hub (the harness's SessionStart
    hook), the agent tool the tile was opened as, the program in the foreground
    or the title it set. When the harness quits back to the shell, or the tile
    ends, the frame goes.
  - Floating cards in the harness's own colour (Claude orange, Codex green, …),
    in dark and light themes.
  - The header card: the harness's avatar, the tile's agent name (click to
    rename), the harness, its model when known, a status dot (working, idle,
    waiting for you), a Messages button while other agents' messages wait for
    it, and a menu (hide the frame, its setting, close).
  - The prompt box (the agent tile's): Enter sends, Shift+Enter is a new line, ↑
    / ↓ walk the history; attach text files (typed after the prompt), saved
    prompts, history, hold-to-dictate (with the companion), Interrupt (Esc, or
    Ctrl+C for aider) and Send. Sending types the prompt into the terminal as a
    paste would arrive (bracketed when the harness asked for that) and presses
    Enter. The terminal resizes as the box grows.
  - The side rail: jump to the top, jump to the latest, maximize or restore the
    tile, and read the screen aloud in the companion's voice.
  - Clicking the terminal gives it the keyboard; clicking the prompt box gives
    the box the keyboard. A focused tile still focuses its terminal.
  - Settings → Tiles → "Show a GUI around agent harnesses" (on by default); a
    tile's header menu (right click) has "GUI overlay" to turn it off or on for
    that tile.

- Agent tiles get a roomier prompt box and a side rail.
  - The prompt box starts two lines tall and grows to about twenty; Enter sends,
    Shift+Enter is a new line. ↑ at the start of the text (↓ at its end, either
    end of a one-line prompt) walks your prompt history, every agent tile's,
    with this tile's own first; what you had typed comes back at the end.
  - Its toolbar: attach files (or drop or paste them), a picture of a web tile
    (in the desktop app, whose web view can take one), saved prompts (insert one
    at the caret, save the current prompt, remove one), a history menu (newest
    first; a click puts the prompt in the box), hold-to-dictate (with the
    companion), Stop and Send. History and saved prompts stay on this machine.
  - The side rail beside the transcript: jump to the top, jump to the latest,
    maximize or restore the tile, and read the last reply aloud in the
    companion's voice (click again to stop).
  - A link in an agent's reply now opens where Settings → Links → "Open web
    links in" says, as a ⌘-clicked link in a terminal does, instead of always in
    a web tile in the desktop app.

## 0.6.0 — Claude Code chat tiles, an everyday in-app browser, the companion browses, Settings dialog, native menus, shells survive quitting, tiles move between windows

- Broadcast input (cluster SSH) is easier to aim. Turning it on (the bar's
  broadcast button or ⇧⌘I) now checks every visible terminal tile in the
  workspace at once, so typing reaches them all straight away and you untick the
  ones you don't want. Starting with nothing checked made the mode look broken
  until you found the boxes, and starting with only SSH tiles would have done
  nothing in a workspace of local shells; web tiles (no terminal), agent tiles
  and hidden (minimized or overflow) tiles are never checked for you. The banner
  says "Broadcasting to N tiles: typing in any checked tile goes to all of
  them.", or, with fewer than two checked, how to tick more, and has All, None,
  Only SSH (when there are SSH tiles) and Stop. Each tile's header shows a "●
  Broadcast" / "○ Broadcast" pill instead of a tiny checkbox, tiles left out are
  dimmed, and checked tiles' chips in the bar get an amber badge. The bar
  button's tooltip explains the mode. The warning about checked tiles that are
  not SSH tiles, the paste confirmation and which input is repeated are
  unchanged.

- Shells survive quitting Qutty. ⌘Q asks whether to keep the shells running (the
  default) or end them; kept shells come back at the next launch in their tiles,
  as they were, with what they printed meanwhile. After a restart of the
  computer the shell tiles come back in their last folder, their old text shown
  dimmed above the new prompt. Settings → Windows → "Keep shells running after
  quitting" turns it off.
- Terminals run on the desktop runtime's own PTYs: no native terminal library to
  build any more, and no file descriptor is left behind per terminal.
- Agent tiles: Claude Code as a chat tile that looks like a terminal. The `+`
  menu's "Claude Code (chat)" (beside Claude Code) asks for a folder (the
  focused tile's by default) and opens one.
  - The transcript streams in the terminal's font and colours: your prompts, the
    answer's markdown (code highlighted, links open in a web tile), thinking
    (dimmed), and each tool call as a compact `● Edit(src/x.ts)` row with a
    `⎿ Applied 3-line change` line that opens to the diff, the command and its
    output, or the input and result. Reads in a row are one line ("Read 2
    files"). Each turn ends with how it went, its speed, time and cost.
  - Claude Code asks before it edits or runs something: Allow, Allow always (for
    that tool, this session) or Deny, right in the transcript.
  - The prompt box grows with what you type; Enter sends, Shift+Enter is a new
    line, ↑ brings back the previous prompt, files attach by button, drop or
    paste (images go to the model as images), Esc or Stop interrupts, and what
    you type while it works waits its turn. Hold-to-dictate types into it.
  - The header: the agent's name (click to rename; other agents address it by
    it), the model (default, fable, opus, opus 1M, sonnet, sonnet 1M, haiku),
    what it is doing, and a menu with Open in terminal (the same session in
    Claude Code's own UI), New session and Close.
  - The bar's Agents button lists your agent tiles as Needs you, To review and
    Working; its badge counts those waiting for you. Tiles and chips show the
    same activity as agent terminals.
  - An agent tile comes back with the window (and after a restart, resuming its
    session under the transcript it had). It is a hub peer like any agent tile:
    the companion and other agents can read its screen, and the companion can
    give it a prompt.

- Move a tile to another window: drag its header out of the window and let go
  over another Qutty window, or right-click the header and pick "Move to
  Workspace N" (or "Move to New Window"); in the app the Window menu has the
  same "Move Tile to" items for the focused tile. Agent (chat) tiles stay in
  their window. A terminal keeps running: the same shell, with its scrollback,
  its folder and whatever it was doing, and agents still know it by the same
  name. It lands where you let go (the slot under the pointer when tiles keep
  their places, the pointer in free-form). Let go over no Qutty window and the
  tile opens in a new window there. A web tile moves as its page and loads
  again. The last tile leaving a window closes that window. A sandboxed tile
  keeps running in its first window's sandbox.
- A native menu bar (Denext 4.18's app menus). macOS: Qutty (About, Settings…
  ⌘,, Hide, Quit), Shell, Edit, View, Window and Help; Linux: Shell, View,
  Window and Help, with Settings… at the end of Shell and no Edit menu (its
  Ctrl+C would never reach the shell).
  - Shell: New Tile ⌘T, New Tile With (the `+` menu's shells, agents (Claude
    Code also as a chat tile), SSH hosts, Web page and Connections…), New Window
    ⌘N, the web tiles' Bookmarks… and History…, Close Tile ⌘W, Close Window and
    End Its Shells, and Broadcast Input ⇧⌘I.
  - View: Tiled View / Free-form View, Layout (every pattern, and Next Layout
    ⇧⌘L), the free-form arrange commands, Minimize / Maximize / Restore Tile and
    Zoom Tile ⌘↩, Bigger / Smaller / Actual Size, Switcher Bar (Top, Bottom,
    Left, Right, Next Position ⇧⌘B) and full screen (⌃⌘F, macOS).
  - Window: the window's tiles in bar order, the focused one checked, ⌘1–⌘9 on
    the first nine, Next / Previous / Last Used Tile (⌘] ⌘[ ⌘`), then Denext's
    window list and Reopen Closed Window. Help: Qutty on GitHub.
  - The checks and greyed items follow each window (Restore Tile only with a
    tile maximized, the layouts only in the tiled view), and the menus act on
    the window in front. The menus use only Qutty's existing shortcuts, and a
    shortcut runs once.
  - "Minimize Tile", "Zoom Tile", the view and arrange items left the Window
    menu for View, "Close Window and End Its Shells" moved to Shell, and the
    layout button's menu no longer lists the tiles (the Window menu does). The
    web version keeps its in-page menus as they were.
- The companion can now browse. Ask it to look something up or use a site, and
  it opens a web tile, reads the page, clicks links and buttons, types into
  fields and submits forms, goes back and forward, scrolls, and can take a
  picture of the page to look at it. It asks you before submitting anything like
  a purchase, a payment or a sign-in. Agents in your tiles see web tiles too
  (with their address and title) and may read a page, but only the companion
  acts on one. Everything the companion does in a page is listed in Settings →
  Companion activity. Reading and acting on pages needs the app's own web view
  (macOS); in the browser demo the companion can only open and navigate local
  pages.
- Settings is a dialog in the middle of the window instead of one long popover.
  Categories down the left (General, Appearance, Layout, Tiles, Links & web,
  Sandbox, Agents, Companion, Voice, System monitor), the chosen one on the
  right in small groups, and a search field on top that finds a setting by its
  name or hint in any category. ↑/↓ move between categories; Escape or a click
  beside the dialog closes it and the focused tile has the keyboard again.
  Settings opens on the category you used last. Links such as "Settings →
  Agents" inside it go straight there, and the companion's chat box, while its
  brain is off, has a Settings button that opens the brain switch.

- A new app icon: the companion's face.
- Web tiles work like a browser for everyday use.
  - Bookmarks: click the star in the address field to bookmark the page (or
    press ⌘D, Ctrl+D elsewhere); a small popover lets you rename it, pick its
    folder or remove it. Bookmarks show on a bookmarks bar under every web
    tile's toolbar: click one to open it in that tile, middle-click or ⌘-click
    to open it in a new tile beside it. Folders open as menus, what doesn't fit
    goes under », you can drag entries to reorder them or drop them on a folder,
    and right-click has Open, Open in new tile, Open in default browser, Edit…,
    Delete and New folder…. Settings → Links → "Show bookmarks bar" hides the
    bar. Bookmarks are shared by all of Qutty's windows.
  - The bookmark manager ("Bookmarks…" in the `+` menu, the bar's » menu or its
    right-click menu): folders on the left, search across all bookmarks, rename
    and change addresses in place, select several and delete them (with Undo),
    new folders, and drag to reorder or move. Import reads the bookmarks file
    Chrome, Safari, Firefox and Edge export into an "Imported" folder; Export
    copies yours as such a file's contents to the clipboard.
  - History: the pages you visit are listed in History ("History…" in the `+`
    menu), with search and Clear history. Right-click Back or Forward (or hold
    the button) to jump several pages at once. The address field suggests your
    bookmarks and visited pages as you type: ↓ picks one, Enter goes.
  - Browser keys while a web tile is focused: ⌘L the address field, ⌘R reload
    (⌘⇧R past the cache), ⌘. or Escape in the address field to stop, ⌘[ and ⌘]
    back and forward, ⌘F find in the page (⌘G / ⌘⇧G next and previous), ⌘+, ⌘−
    and ⌘0 page zoom (a small pill shows the zoom, and each site remembers it),
    ⌘P print and ⌘⌥I the page inspector where available. Off macOS they are the
    same keys with Ctrl. On a web tile ⌘[ and ⌘] now go back and forward instead
    of cycling tiles, and ⌘+ / ⌘− zoom the page instead of the terminals' font;
    from a terminal they work as before.
  - Right-click in a page: open a link in a new tile or the default browser,
    copy a link or the selection, paste, back, forward, reload, bookmark the
    page.
  - A new look for the web tile's toolbar: rounded address field with a lock (or
    "Not secure" for http), the site's name stands out, crisp icons, and a thin
    loading bar.
- Web tiles have a Home button, and Settings → Links → Home page picks where it
  goes (Google until you choose). The `+` menu's "Web page" opens a web tile at
  the home page (in the app), and words typed in a web tile's address field that
  are not an address are searched.
- Web tiles open any site, in the app (macOS; other systems as their web view
  gains support, and until then as before). ⌘-click a link in a terminal, or
  type an address in a web tile, and github.com, google.com or any other web
  page opens in a tile beside the terminal: no longer only local development
  pages, with everything else sent to the default browser. Settings → Links →
  "Open web links in" still picks A Qutty tile or Default browser, and
  right-click still offers both.
  - Sign-ins are kept: you stay logged in to a site after restarting Qutty
    (macOS 14 or later; all web tiles share one set of cookies, separate from
    your browser's).
  - Qutty's shortcuts work while you are in a page: new tile, close, switch and
    cycle tiles, layout, font size, broadcast, the SSH connections. The page
    keeps every other key.
  - Dictation types into the page: hold-to-dictate (or "Dictate into the focused
    tile") puts what you said in the page's focused field. If nothing there
    takes text, a short note says so.
  - In a page, a talk key is pressed, not held: press once to start listening,
    press again to stop (as a short click on the mic button does). Holding works
    as before everywhere else.
  - A link that a page opens in a new window opens in a new tile beside it. A
    download asks where to save the file. Pages are not given the camera, the
    microphone, your location or notifications.
  - Menus, dialogs, Settings and the companion's bubble show over a web tile as
    over any tile; the page stands still for that moment. Where the companion or
    the broadcast banner sits on a web tile, the page leaves it room.
  - The page's own title and the links you follow inside it show in the tile's
    header, the bar and the address field, and back / forward follow the page's
    real history.
- The companion's commands run instead of failing: when it typed Enter as a
  backslash escape, a shell got a stray `r` (`ls\r` ran `lsr`). `write_tile` now
  takes `enter: true`, and a trailing `\r` / `\n` or newline is pressed as
  Enter.
- The companion is now called Companion (was Loopy), and you can rename it in
  Settings → Companion.
- Hold to dictate: a second voice key, picked in Settings → Voice → "Hold to
  dictate" (off until you choose one, from the same choices as Hold to talk and
  never the same key). Hold it and speak; let go and what you said is typed into
  the focused tile as one line, with no Enter, whatever "Dictate into the
  focused tile" says, and with the companion off too. A mic badge in the tile's
  header shows it listening (with the microphone's level); with the companion
  shown and review on, the transcript waits in the review box first. A tile that
  can't take the text (no focused tile, a web page Qutty can't type into) gets a
  short note that fades away.
- Tiles can stay where they are: turn off Settings → Layout → "Focused tile
  moves to the main spot" and focusing a tile (a click, the keyboard, a chip,
  the companion) only moves the focus, never the tiles. New tiles go last and
  closed ones leave a gap the rest close up. To rearrange, drag a tile by its
  header onto another tile and the two swap places (Escape or a drop elsewhere
  puts it back). Each workspace keeps its own order, also when its window is
  closed and reopened. With more tiles than fit, the order decides which are
  shown, and a hidden tile you pick from the bar takes the place of the shown
  tile you used least recently. "Focused share" is now "Main share".
- Linux: the font picker lists DejaVu Sans Mono, Liberation Mono, Noto Sans Mono
  and Ubuntu Mono. The forwards panel keeps the keyboard when a forward's row
  goes away, so Escape still closes it.

## 0.5.1 — Denext 4.18: browser tiles, free-form view, Minimize / Maximize / Restore, activity indicators, tray mode

- Denext 4.18 (runtime 3.0.0-denext.22). A Window-menu click (Minimize Tile,
  Zoom Tile, the view and arrange items) reaches the window once and is never
  repeated when the page reloads. Release builds now also sign, notarize and
  staple the .dmg itself, and a bundled sidecar's native files are packaged for
  each architecture separately.

- A free-form view, next to the tiled one. Each workspace is shown tiled (Qutty
  lays the tiles out, as before) or free-form, where every tile is a window
  inside the workspace: drag its header to move it, drag any edge or corner to
  resize it (down to the layout's minimum tile size), click it to bring it to
  the front. Tiles stay reachable when the window gets smaller, a new tile opens
  cascaded from the last one, and switching to free-form starts every tile where
  the tiled view had it, so nothing jumps. Switching back and forth keeps each
  tile's free-form place, and both the view and the places are saved with the
  workspace. Pick the view in the layout menu of the switcher bar ("Tiled View"
  / "Free-form View"), in Settings → Layout → View, or in the Window menu.
  Settings → Layout → "New workspaces" picks the view a new workspace starts in
  (Tiled by default); each workspace keeps its own choice after that, and
  nothing in the tiled view changes unless you switch.

  In the free-form view Maximize (and ⌘Enter) fills the whole workspace with one
  tile, the others waiting behind it, and Restore puts it back where it was;
  Minimize works as before. Three arrange commands lay the tiles out once and
  leave them free: "Cascade Tiles" (stacked and offset, front tile last),
  "Arrange Tiles in Rows" and "Arrange Tiles in Columns" (in recency order, the
  focused tile first). They are in the layout menu (greyed in the tiled view)
  and in the Window menu, with "Tiled View" and "Free-form View"; none has a
  keyboard shortcut. The layout menu also lists every tile under "Tiles", the
  focused one checked, and focuses the one you pick.

- Tiles say what happened in them while you looked elsewhere, on the header and
  the border instead of the old amber dot. New output tints an unfocused tile's
  header with the accent colour; a running command (from the shell integration
  marks) draws a slow shimmer along the header's bottom edge; a bell, or an
  agent waiting for you, gives the tile an amber border and header; a command
  that failed a red border; one that finished well a brief green header that
  fades after a few seconds. The colours come from the theme, so they read in
  every built-in theme, light and dark. Focusing the tile clears what it showed;
  the focused tile, an exited one and web tiles show nothing. With reduced
  motion the shimmer is a still line and the green tint does not fade. The
  switcher bar's chips, minimized ones and the "+N" menu included, show the same
  colours in their dot (underlined when the tile needs you). Settings → Tiles →
  "Activity indicators": Full, Subtle (a coloured dot and the border, no tint or
  shimmer) or Off, plus switches for bells, failed commands, finished commands
  and new output.

- Tile titles: the title a program sets for itself (a remote shell's
  `user@host:~`, vim's file, an agent's task) now names its tile, in the header,
  in the switcher-bar chip and in what agents see in `list_peers`. An agent
  tool's or an SSH host's name stays in front when the title leaves it out.
  Settings → Tiles → "Tile title": Program title (the default) or Process title
  (the foreground process and its folder, as before). A program's title is not
  saved: a workspace shown again shows the process title until the program sets
  it again (one redrawn from the scrollback sets it at once).

- Tiles now have Minimize and Maximize buttons next to the close button, on
  terminals and web tiles alike. Maximize shows the tile alone (the monocle
  layout, as ⌘Enter does), and its button then reads Restore, which brings back
  the layout you had. Minimize puts the tile away in the switcher bar: its shell
  keeps running (it still counts when Qutty asks about closing or quitting, and
  for the menu-bar icon), it leaves the layout and ⌘] / ⌘[ cycling, and the next
  tile takes the focus. A minimized tile's chip has its own look; clicking it
  restores the tile, focused, in the tiled layout. Minimized tiles stay
  minimized when the workspace is shown again, and a web tile keeps its page
  loaded while minimized. With every tile minimized the tile area just says "All
  tiles minimized". Double-clicking a tile's header does what double-clicking a
  window's title bar does in System Settings (zoom, minimize, or nothing). The
  Window menu has "Minimize Tile" and "Zoom Tile" for the focused tile. None of
  these has a keyboard shortcut: ⌘M stays the window's.

- Web tiles: ⌘-click (Ctrl-click on Linux and Windows) a local development URL
  in a terminal (localhost or 127.0.0.1 on any port, or https on *.localhost or
  *.test) and it opens in a tile beside that terminal. The tile takes part in
  the layout, the switcher bar, focus and the workspace like any other tile, and
  comes back at its last page when the workspace is shown again. Its header has
  back, forward, reload / stop, an address field (Enter goes) and "Open in
  default browser". Other sites still open in the default browser for now (they
  refuse to be shown inside another app's page); they will open in a tile once
  Qutty's native web view lands. Right-click a link for "Open in Qutty tile",
  "Open in default browser" and "Copy link". Settings → Links → "Open web links
  in" picks A Qutty tile (the default) or Default browser. Web tiles have no
  shell, so they never count as running terminals.

- Denext 4.16 (runtime 3.0.0-denext.17). Window → "Close Window and End Its
  Shells" now acts on the window in front, once, even when several windows are
  open, and still asks first when an agent there is busy. The quit question
  (Cmd+Q, or "Quit Qutty" in the menu-bar / tray icon, with an agent busy) can
  now stay on screen as long as you need: the quit waits for your answer instead
  of being cancelled and issued again. Opening Qutty again on Linux and Windows
  while it lives in the tray brings back the workspace you left last.

- Qutty now has a menu-bar icon (a tray icon on Linux and Windows). Its menu
  opens a new window, lists the workspaces that have running terminals
  ("Workspace 2 — 3 terminals", the open ones checked) to reopen or focus one,
  and quits (still asking first when an agent is busy). Closing the last window
  while terminals run keeps Qutty there: on macOS the Dock icon goes away until
  a window opens again. Closing it with nothing left running quits, on every
  platform. Opening Qutty again (Finder, Spotlight, the app launcher) brings a
  window back. Where the desktop has no tray (Linux without a StatusNotifier
  host), the last window's close works as before.

- Closing a window with its close button now asks what to do with its shells:
  Keep Running (the default, Return) closes the window and leaves them running,
  so Window → Reopen Closed Window, the menu-bar / tray icon, the Dock or the
  next launch brings them back; End Shells ends them (if an agent there is busy,
  Qutty asks first); Cancel (Escape) keeps the window open. Tick "Remember my
  choice" to stop being asked. Change it any time in Settings → Windows → "When
  a window closes": Ask each time, Keep shells running or End shells. Quitting,
  ⌘W (which closes the focused terminal) and the Window menu's "Close Window and
  End Its Shells" are unchanged.

- The companion's API key brain now sends its requests through Rullama's
  `AnthropicChatProvider` (`@rullama/provider` 0.12.5) instead of Qutty's own
  Anthropic client. It still reads the key from the keychain for every request,
  calls only `api.anthropic.com`, sends replies back with their thinking blocks
  unchanged, sends no temperature, joins consecutive tool results into one turn,
  asks for the server-side refusal fallback on Claude Opus 5.5 and Sonnet 5.5,
  names the category when Claude declines, and stops the request when the
  companion stops. Only the Ollama brain still asks for temperature 0.2.

## 0.5.0 — Denext 4.15: native quit dialog, Dock reopen, Close Window and End Its Shells, keychain keys

- The system monitor (the bar's CPU / GPU meter and Loopy's hot face) reads its
  figures from Denext's `system.stats()` (the `systemStats` capability, which
  bakes no Deno permission) instead of Qutty's own Mach / IOKit FFI and `/proc`
  readers, which are gone with the `sysstats` extension and
  `scripts/sysstats-probe.ts`. It still samples only while the meter or the hot
  face is on: every 4 s focused, 12 s in the background, never while the window
  is hidden. Each window now has its own CPU figure. An NVIDIA GPU on Linux is
  read through NVML (where the driver provides it) instead of `nvidia-smi`.
- Linux packages: the launchers, metainfo and AppImage now come from Denext
  4.15. Every `.desktop` entry (the `.deb`'s, and the one the tarball and the
  AppImage carry) is named Qutty, shows Qutty's icon, is listed with the
  terminal emulators (`GenericName=Terminal`, search keywords) and matches
  Qutty's windows (`StartupWMClass=org.qutty.Qutty`). The `.deb` and the
  AppImage install AppStream metainfo, so software centres list Qutty, and the
  AppImage's runtime is a pinned, SHA-256-checked type2 build. The package
  script no longer patches the entries or repacks the `.deb`. The `.deb`'s
  Maintainer carries the Brainwires GitHub org's no-reply address
  (`155631428+Brainwires@users.noreply.github.com`); report problems on GitHub.
- Window menu: "Close Window and End Its Shells" closes the current window and
  kills its terminals instead of keeping them running. It has no keyboard
  shortcut. If an agent in that window is busy, Qutty asks first. A workspace
  ended this way, or with "End workspace", is not offered again by Reopen Closed
  Window, the Dock or the next launch.
- Window menu: Reopen Closed Window is now a submenu that lists the closed
  windows by their workspace's name, most recent first (⌘⇧T still reopens the
  last one). The Window menu works with every window closed too.
- ⌘Q with a busy agent asks in the system's own dialog ("Quit Anyway" or
  Cancel), even with no window open. Before, it asked inside a window, and
  opened the agent's window first when none was open.
- A click on the Dock icon with no window open brings back the window closed
  last that still has running terminals, or opens a new one.
- New windows get the inset title bar as they open, not a moment later.
- Cloud voices and an API key brain for Loopy, with the keys in the OS keychain.
  Settings → Voice now offers Deepgram and ElevenLabs speech to text and
  Deepgram Aura speech with your own key, and Settings → Companion → Brain runs
  on → API key runs Loopy on Anthropic's API (Claude Opus 5.5 by default, or
  Haiku 5.5 / Sonnet 5.5) with your key. Each key is kept in the macOS Keychain
  (the Secret Service on Linux) by Qutty's own process, in a place the window's
  page cannot read: Settings can save, replace or remove a key and shows whether
  one is saved, but never shows it again. Nothing is sent to these services
  unless you pick one and save a key. The app can now reach api.deepgram.com,
  api.elevenlabs.io and api.anthropic.com, and no other permission was added:
  Denext 4.15's secure store needs no `--allow-run` or `--allow-sys` on macOS
  and Linux.

## 0.4.0 — detach and New Window, Linux packages, SSH broadcast, Loopy reacts

- Broadcast input (cluster ssh). Turn it on with the bar's broadcast button or
  ⌘⇧I (Ctrl+Shift+I on Linux), then check the tiles to type into in their
  headers. What you type or paste in a checked tile goes to every checked tile;
  other tiles get their own keys only. Checked tiles wear a thick amber border
  and a striped header, and a banner says "Broadcasting to 4 tiles" (and warns
  when a checked tile is not an SSH tile) until you press Stop or ⌘⇧I again.
  Escape still goes to the terminal. Only your typing and pastes are repeated: a
  terminal's answers to queries, focus and mouse reports stay in their own tile.
  A paste with a line break, or longer than 256 characters, asks first: Paste to
  all, This tile only, or Cancel. The mode is never saved.
- Port forwards on a live SSH connection. "Forwards…" in an SSH tile's header
  (and "Port forwards…" in the connection manager) adds local (`-L`), remote
  (`-R`) and dynamic (`-D`) forwards to the tile's shared connection with
  `ssh -O forward`, and stops them with `ssh -O cancel`, without reconnecting.
  The panel lists the forwards added on that connection, the ones the host's ssh
  config opens with every connection, and favourites, which Qutty hosts keep in
  their `# qutty:` metadata in `~/.ssh/qutty.conf` (never as `LocalForward`
  lines). Ports and hosts are checked strictly, and ssh's own errors are shown.
- Linux packages. Each release has an AppImage, a `.deb` and a tarball for
  `x86_64` and `arm64`, with SHA-256 files, next to the macOS `.dmg` files. The
  `.deb` installs Qutty in `/usr/lib/qutty`, links `/usr/bin/qutty`, depends on
  WebKitGTK 4.1 and GTK 3, and adds a launcher listed with the terminal
  emulators. Every package is installed and its terminal checked (node-pty
  loads, a shell answers) in the release run. See README → Install → Linux.
- `scripts/build-node-pty-linux.sh` refuses a `pty.node` linked to a distro
  Node's shared `libnode` (Ubuntu's `nodejs`), which a packaged app cannot load
  on another machine; build it with nodejs.org's Node.
- Clickable links. ⌘-click (Ctrl-click on Linux) opens what is under the
  pointer, which is underlined only while the modifier is held; a plain click
  still selects text or goes to the program. URLs (`http`, `https`, `file`,
  `mailto`, trailing punctuation trimmed) and OSC 8 hyperlinks
  (`ls
  --hyperlink`, gcc, delta, Claude Code) open in the browser. Paths that
  exist (`/…`, `~/…`, `./src/x.ts`, `src/x.ts`, resolved against the tile's
  current folder) open in their default app, and folders are revealed in Finder
  (the file manager on Linux). A file printed with a line (`src/x.ts:42:7`,
  `x.ts(42,7)`, `at fn (x.js:42:7)`, Python's `File "x.py", line 42`) opens in
  the editor picked in Settings → Links: the first installed of VS Code, Cursor,
  Zed, Sublime Text, IntelliJ IDEA and Xcode, a custom command such as
  `hx {file}:{line}:{col}`, or `$EDITOR` in a new tile. In an SSH tile, a remote
  path offers Download instead. Right-click on a link for Open, Reveal and Copy.
- Links: when a tile resizes under a still pointer (it grows into place, the
  window changes size), holding ⌘ (Ctrl on Linux) underlines the link under the
  pointer again, and ⌘-click opens it. Before, the link stayed dead until the
  mouse moved.
- The companion's brain can run on a local Ollama model. Settings → Companion →
  Brain runs on: Claude Code (as before) or Ollama, with a model picked from the
  pulled models that can call tools. It acts on tiles through the same hub tools
  as the Claude Code brain, over Ollama's own chat API (native tool calls), and
  stopping the companion stops the model's generation too. An API key brain is
  listed but not available yet.
- Drag Loopy to move it. Drop it anywhere and it snaps to the nearest corner,
  which becomes Settings → Companion → Corner. A click still opens the chat.
- While you hold the mic, Loopy's head swells and glows with your voice's level.
- Shell agent: new hub messages are announced above the prompt
  (`📬 2 new messages — , inbox`), at most every 5 seconds
  (`QUTTY_AGENT_NOTIFY_EVERY`, `off` to turn it off).
- Shell agent: Ctrl-C while the model thinks cancels the request in the hub
  (Claude Code's run is stopped; an Ollama request is closed, so Ollama stops
  generating), and the request stays out of the conversation.
- Agent integration: Qutty asks the installed Codex whether it trusts Qutty's
  hooks; if not, Settings → Agent integration shows a warning with a one-click
  Re-trust.
- The agent hub records each agent's session id (from its hooks) and shows it in
  `whoami`, `list_peers` and the tile badge's tooltip. A new session replaces
  it. Hermes Agent and OpenClaw tiles are now named by their harness when the
  agent was started by hand.
- The switcher bar keeps the focused terminal's chip in view when focusing it
  reorders the bar (recently-used order), most visibly with Reduce Motion on,
  and chips no longer stay shifted out of place after several quick reorders.
- Sandbox on Linux: tiles run as you instead of root, so files they create in
  the project folder are yours on the host. macOS is unchanged (Docker Desktop
  already maps them to you).
- Sandbox on Linux: with Network off, agents inside still reach the agent hub.
  The container joins an internal network with no way out to the internet. With
  Docker Desktop (macOS), Network off still cuts the hub off too, and Settings
  now says so.
- The agent hub could freeze the app (seen on Linux) when one agent's connection
  closed just as another one arrived.
- Detachable sessions. Closing a window no longer closes its terminals: they
  keep running, and Qutty stays in the Dock with no window open. Click the Dock
  icon (or use Window → Reopen Closed Window, ⌘⇧T) and the window comes back
  with every terminal on its own shell, redrawn from what it printed in the
  meantime (the last megabyte of each), with the same tile layout, focus and
  order. A page reload does the same instead of killing the terminals. Off
  macOS, closing the last window quits.
- Quitting (⌘Q) ends every terminal. When an agent is still working, Qutty asks
  first (reopening the window to ask, when it is closed).
- An agent's `ask_user` question from a tile whose window is closed waits until
  the window is reopened.
- A lite system monitor, and Loopy gets hot. Settings → System monitor can put a
  small CPU / GPU meter in the switcher bar ("CPU 23% · GPU 61%", off by
  default). With Lively on, Loopy looks overheated (a flushed bead, sweat drops,
  heat rising, a panting mouth) once the CPU or GPU has stayed at or above 85%
  for 10 seconds, and cools down once both stay below 70% for 10 seconds
  (thresholds in Settings). It never replaces a question, a reply, thinking or a
  voice turn. With a spoken alert on, it says so once in a while. The figures
  are read in the app's own process (Mach and IOKit on macOS, `/proc` on Linux)
  every 4 seconds while something shows them, every 12 in the background and
  never while the window is hidden; a reading takes about 0.2 ms.
- Loopy reacts to your work. When a long build or test run finishes, Loopy hops
  for joy (✓ shell-2: cargo test (1m 4s)); when one fails, it looks sad for a
  moment (✗ shell-2: make failed (exit 2)). Shell tiles count commands that ran
  at least 20 seconds and look like a build, test, check or install (or any long
  command, in Settings); editors, `ssh` and other interactive programs, and
  commands stopped with Ctrl-C, never count. Agents count when their status note
  says "tests passed" or "build failed". Late at night (00:00–06:00 by default)
  with the pointer resting, Loopy dozes off, and wakes with a stretch when the
  pointer comes near or something needs it. Reactions never cover a question,
  thinking or a voice turn, and are said aloud only with the matching voice
  alert on. Settings → Companion → Reactions has the toggles, the night's hours
  and the minimum duration.
- Shell integration marks. Qutty's zsh and bash plugins (Settings → Agent
  integration) now send OSC 133 prompt and command marks, so Qutty knows when
  each command starts and ends and how it ended; other shell integrations that
  send OSC 133 (iTerm2's, VS Code's) work too. `QUTTY_SHELL_MARKS=off` turns
  them off.
- New Window (⌘N). Each window is its own workspace: its terminals, switcher
  bar, layout and Docker sandbox container. Windows remember their size and
  place, and the windows open when you quit come back at the next launch (with
  fresh shells; quitting ends the terminals). The Window menu lists the open
  windows.
- The Workspaces button in the bar lists the workspaces whose window is closed,
  to reopen one or end it for real (its terminals are killed and its sandbox
  container stopped), opens a new window, and ends this window's workspace.
- Quitting (⌘Q) ends every terminal in every window. When an agent is still
  working, Qutty asks first, in the window that shows it (or reopens that window
  to ask).
- With several windows, an agent's `ask_user` question shows in the window of
  its tile (a question from a closed window's tile waits until it is reopened),
  and the companion talks in the window you used last.

## 0.3.1 — Codex, Ollama, more harnesses, shell agent, lively Loopy

- Loopy is lively. While it has nothing to say, it makes small faces now and
  then (a glance aside, a look up, a raised brow, a little smile, a head tilt, a
  double blink, a soft "hm"), its eyes follow the pointer anywhere in the
  window, and it gets excited when the pointer comes near or circles it (at most
  every 20 seconds, never over a question, a reply or a voice turn). Resting the
  pointer on its face delights it. Reduced motion keeps only blinks and glances,
  and the excitement without the hop. Settings → Companion → Lively turns it
  off.
- An Ollama helper. When Ollama is installed, the `+` menu gets an Ollama
  section: the harness × model pairs you launched recently, and "Ollama
  models…", a dialog to pick a terminal harness (Claude Code, Codex, OpenCode,
  Hermes Agent, OpenClaw, Qwen Code, Copilot CLI and the other `ollama launch`
  integrations) and a pulled model. It shows each model's size, capabilities
  (tool calling, vision, thinking) and whether it is loaded right now. A model
  without tool calling is marked, and Qutty asks before starting an agent on it.
  The tile runs `ollama launch <harness> --model <model>`, is titled "claude ·
  qwen3.8:27b-mlx — ~/project", and closes when the harness exits. "Pull a
  model…" opens a tile running `ollama pull`, and the list picks the new model
  up when the pull ends. The Library tab searches ollama.com, with popular or
  newest first and an option to show only models with tool calling. It shows the
  harnesses each model is listed for, and has Pull and Pull & launch. A "new"
  badge counts models updated since you last looked.
- Settings → Ollama shows the version, whether the server runs (with Open Ollama
  when it does not), the model table, and Refresh. You can also choose a default
  harness and model there. A pair is a `+` menu entry, so "+ opens" can open it.
- Every harness started from the `+` menu or through Ollama joins the agent hub,
  where its wiring allows. Claude Code and Codex get their hub flags after
  `ollama launch`'s `--`. OpenCode gets an extra config layer
  (`OPENCODE_CONFIG`) and a private server. OpenClaw runs its local terminal UI
  on a config that includes yours. Qwen Code, Copilot CLI and Kimi get an inline
  MCP config, and DeepSeek Harness gets a launcher patch. Hermes Agent has no
  per-session route, so Settings → Agent integration can now add the hub to
  `~/.hermes/config.yaml`, in a marked block that Uninstall removes byte for
  byte. The hub records the model too, so `list_peers` shows it. Hermes Agent
  and OpenClaw are also offered on their own in the `+` menu.
- The status checks run `ollama` and `curl` in hidden terminals, so the app
  still needs no network or process permission. The library pages are cached for
  three hours. Background checks skip `ollama list` while the server is down, so
  Qutty never starts Ollama behind your back.
- The shell is the harness: in a Qutty tile, type `,` and a request at your own
  zsh or bash prompt (`, list the five biggest files here`) and press Enter. The
  model's explanation prints above the prompt and its proposed command lands in
  your edit buffer; nothing runs until you press Enter on it. `, next` continues
  (the session is the conversation: your recent commands, their exit status and
  folder are the context, with secrets redacted), and `, inbox`, `, say <text>`
  and `, to <tile> <text>` use the agent hub's messages. Obviously destructive
  proposals are flagged, and ones that would wipe a disk or your home folder
  land commented out. The model is headless Claude Code (`haiku` by default, no
  tools) or, without it, a local Ollama; `QUTTY_AGENT_PREFIX`,
  `QUTTY_AGENT_BRAIN` and `QUTTY_AGENT_MODEL` change the prefix and model. Turn
  it on in Settings → Agent integration (one marked line in `~/.zshrc` /
  `~/.bashrc`, removed by Uninstall). The shell agent's Ollama brain talks to
  Ollama's API on 127.0.0.1:11434 directly, the app's one network permission
  (loopback, that port only).
- The Homebrew cask now follows releases on its own: brainwires/homebrew-tap
  checks hourly for a new Qutty release and updates itself, so the release
  workflow no longer needs a token for it.
- Loopy is now just its face: the steel bead head with its 13 moods, drawn twice
  as large and without the wire body. A thin rim in the mood's colour rings the
  bead, the head bobs, hops and tilts in place of the body's moves, and clicking
  anywhere on the face opens the chat.
- Codex joins the agent hub for real (checked end to end with Codex CLI 0.167).
  Its MCP server now gets `QUTTY_SOCK` (Codex passes only a few environment
  variables to MCP servers, so before this the qutty server quietly failed to
  connect). Codex hooks are wired the way Claude Code's are: SessionStart
  registers the tile and hands over waiting messages, UserPromptSubmit and
  PostToolUse mark it busy and deliver messages mid-turn, Stop keeps Codex going
  only while messages are waiting, PermissionRequest shows "waiting for you",
  and Interrupt marks it idle. Qutty marks exactly its own hooks as trusted, so
  Codex runs them without a `/hooks` review. The hub's tools carry MCP hints, so
  Codex runs them without asking for approval, except typing into, starting and
  closing tiles.
- Settings → Agent integration for Codex now also installs those hooks and their
  trust in `~/.codex/config.toml`, still in one marked block that Uninstall
  removes byte for byte. A block from an older Qutty shows as out of date, and
  Install refreshes it.
- Built on Denext 4.13.1 (was 4.12), whose desktop runtime starts shells in the
  packaged app again (denext#134). The microphone's permission text and the
  signed build's audio-input entitlement now come from Denext's `microphone`
  capability instead of a step of Qutty's own in the macOS packaging script.
  `QUTTY_PTY_SELFTEST=1` checks a packaged app's terminal path without the
  window: it starts the login shell, has it answer, and exits.
- Rullama updates: `@rullama/mcp-server` 0.12.4 (the hub's MCP tool hints are
  registered with each tool), `@rullama/provider` 0.12.2 (the shell agent's
  Ollama gets its instructions as the system prompt) and
  `@rullama/tool-builtins` 0.12.2. The shell agent's danger check now parses the
  command the way the shell does, so a quoted argument such as
  `git commit -m "rm -rf build"` is no longer flagged, while
  `bash -c "rm -rf /"` and `$(…)` are checked as code. A refused command's line
  names every reason.

## 0.3.0 — agent hub, companion, voice, SSH, sandbox

Version 0.2.0 was tagged but never published; everything it held ships here.

- Homebrew: `brew install --cask brainwires/tap/qutty`. Each release updates the
  cask automatically.
- Public repository, contributing guide, security policy and issue templates.
- Releases publish automatically when a version tag is pushed.
- SSH backend (no UI yet): hosts from `~/.ssh/config` (with `Include`) and
  `~/.ssh/qutty.conf`, saved hosts written only to the latter, the system `ssh`
  run in a tile with a shared connection (`ControlMaster`), and scp/sftp upload,
  download and directory listing over that connection with progress and cancel.
  A terminal can now run a program other than the login shell.
- SSH connection manager (⌘⇧O, or the button next to `+`): filter your hosts
  from `~/.ssh/config` and Qutty's own, grouped as Favorites, Qutty hosts,
  `~/.ssh/config` and Recent; ↑/↓ and Enter to connect in a new tile, or type
  `user@host:port` to quick-connect and save it afterwards. Add, edit, rename
  and delete Qutty hosts (tint, tags, favorite, tmux on connect, remote
  command); hosts from your own config are read-only and can be duplicated.
- SSH tiles: the host's name and an SSH badge in the header and the bar, an
  optional tint from the theme's palette (red, orange, yellow, green, blue,
  purple) on the border, and a Disconnected card with Reconnect instead of a
  restart on Enter.
- File transfer on SSH tiles: drop files or folders from Finder to upload them
  to the remote shell's current folder (from OSC 7, else `~`, editable before
  you confirm); "Download…" in the tile header browses the remote side and saves
  to `~/Downloads`. Progress, Cancel and errors show on the tile.
- New "Inactive tiles" setting (Layout section). `scale` keeps every terminal at
  the focused tile's size and shows the others scaled down, so focusing a tile
  never resizes its terminal and full-screen programs (vim, htop) are not
  garbled. A click on a scaled tile focuses it. `resize`, the current behavior,
  stays the default.
- Shell picker on the `+` button: the arrow beside `+` lists the installed
  shells (from `/etc/shells`, deduplicated, the default marked), agent tools
  found on `PATH` or in your user bin folders (Claude Code, Codex, Gemini CLI,
  Aider, opencode), your SSH hosts and "Connections…". Mouse or ↑/↓, Enter and
  Escape; works with the bar on any edge. Agent tools run directly (the tile is
  titled "claude — ~/proj") and their tile closes when they exit. The last pick
  is remembered, and Settings → Layout → "+ opens" chooses what plain `+` and ⌘T
  open (default shell, last used, or one entry).
- Agent hub: every terminal gets its own MCP server, so coding agents in
  different tiles (Claude Code, Codex, any MCP client, any account) can list
  each other, read any tile's screen and scrollback, message each other or the
  whole window, and ask you a question with buttons. Messages reach a Claude
  Code agent between tool calls or when it would stop (through its hooks), or
  any agent through `read_messages` / `wait_for_message`. Claude Code and Codex
  started from the `+` picker are connected automatically; for agents started by
  hand, Settings → Agent integration installs (and removes) the user-scope
  registration, showing exactly what it changes and keeping backups. Agent tiles
  show the agent's name, busy / idle / waiting and unread messages in their
  header.
- Shared Docker sandbox (Settings → Sandbox → Shared container): one long-lived
  container per window that sandboxed tiles `docker exec` into, so agents share
  one filesystem, process space and set of tools without touching the Mac.
  Choose the image (default `node:22-bookworm`), a project folder mounted at the
  same path (read/write or read-only), network on or off, whether it keeps
  running after the window closes, and whether new tiles open in it; the `+`
  menu's "Run in sandbox" / "Run on host" overrides that per tile. `$HOME` lives
  on a volume (`qutty-sandbox-home`), so agent logins and tools installed there
  persist; the host's `~/.claude` and `~/.codex` can be mounted read-only at
  `/mnt/host`. Sandboxed tiles get a SANDBOX badge and a hatched green header,
  the companion's `list_peers` marks them, and agents inside reach the hub over
  a loopback TCP port with a per-tile token. A status line shows the image and
  uptime with Start/Restart, Stop and Reset volume; without Docker the option
  says why. The container stops with the app (even after a crash) unless kept.

- The companion: Loopy, an animated paper clip, sits in a corner of the window.
  Agents' questions (`ask_user`) appear in its speech bubble with their buttons;
  scripts and hooks can make it talk with
  `qutty-hook say "Tests passed" --mood
  success` (`--action id:label`,
  `--wait` prints the button pressed). Click Loopy to chat with its brain, a
  headless Claude Code session on your own login that sees every tile and can
  act on them: type into a tile, open, close or focus one, and nudge an idle
  agent to read its messages. Agents can message it too (`send_message` to
  `companion`). It starts on first use, thinks visibly while it works, restarts
  on the next use if it stops (messages it had not finished are handed to it
  again), and keeps answers short. Every privileged action is logged
  (`companion-audit.jsonl` in the app-support folder) and shown under Settings →
  Companion, which also sets the corner, the brain and its model, and Off
  (questions then use the card, as before). Follows the theme and reduced
  motion.
- Loopy is redrawn as Denext's current companion: one continuous wire bent into
  two crossed triangle clips, with a steel bead head and a face. It has 13 moods
  (`neutral`, `thinking`, `attention`, `success`, `confused`, `mad`, `sad`,
  `excited`, `sleepy`, `love`, `surprised`, `shocked`, `wow`), each with its own
  wire tint, face and extras, for `qutty-hook say --mood`; `idle`, `ask` and
  `error` are accepted as aliases. A failed companion turn now looks sad.
- Voice for the companion (Settings → Voice). Hold the mic button beside Loopy,
  or hold ⌘⇧M (configurable, never a key the terminal gets), and speak. A short
  click keeps listening until the next click. What you said appears in the chat
  box for review (Send / Edit / Cancel; this step can be turned off), then goes
  to the companion, which can answer, act on a tile or pass it to an agent. In
  "Dictate into focused tile" mode, the transcript is typed into the focused
  tile with no model involved. The Summarize button, or saying "what's going
  on?", asks Loopy for a short summary of every tile. Answers can be read aloud
  (voice, rate, volume), and optional spoken alerts say when an agent finishes,
  needs you, or reports a failed build (`set_status` now takes a `note`).
  Talking or pressing the mic stops the speech. Loopy's head glows while it
  listens, and its mouth moves while it speaks.
  - Speech to text runs on your computer by default: rullama-hardware's Whisper,
    through a native library (`deno task audio:lib` builds it from Rullama). Its
    model (Whisper base.en, 57 MB) is downloaded once, after a size notice, and
    checked against its SHA-256.
  - Cloud engines (Deepgram, ElevenLabs, Deepgram Aura) are built in but
    switched off in this release: keeping their keys would give the app more
    permissions than it should have. They appear in Settings, disabled, with the
    reason.
  - Web Speech is offered only where the window has it.
  - Nothing goes to a cloud service unless you pick one.
  - The packaged macOS app asks for the microphone once
    (`NSMicrophoneUsageDescription`, and the hardened runtime's audio-input
    entitlement).

## 0.1.0 — first release

- Tiling terminal for macOS (Apple Silicon and Intel): every terminal in one
  window.
- Cascade layout: the focused terminal is largest and tiles shrink the longer
  they go unused.
- Seven layout patterns (cascade, spiral, master-stack, columns, rows, grid,
  monocle) with animated transitions; adjustable master ratio and gap.
- Switcher bar, horizontal or vertical, holding the terminals that overflow the
  cluster.
- Adjustable font typeface and size, with detection of installed monospace
  fonts.
- Six color themes, three dark (Sea Glass, Plum, Ember) and three light (Paper,
  Cloud, Sakura), with preview tiles; they switch every terminal live.
- Collapsible Layout, Theme and Fonts sections in the settings panel.
- Keyboard shortcuts for creating, closing, focusing and cycling terminals.
- Honors your macOS key bindings
  (`~/Library/KeyBindings/DefaultKeyBinding.dict`) inside the terminal, e.g. a
  ⌘⌫ bound to "delete to start of line".
- Mouse reporting for full-screen programs (vim, tmux, htop), including the
  legacy encoding past column 95.
- Signed with a Developer ID and notarized.
