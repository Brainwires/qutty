import { Link } from "denext";
import { Shot, type ShotInfo, SHOTS } from "../../components/ui.tsx";

export const metadata = {
  title: "Features — Qutty",
  description:
    "Everything Qutty does: multi-harness coding tiles with Git-ref turn rewind, inline live artifacts, offline Private RAG & STEM Hub MCP, VS Code-style code/Markdown/hex editors, Git Source Control, native Jupyter notebooks, offline Web Playground, API Client, Database Explorer, Containers, browser tiles, voice companion, Qutty Remote, SSH/VNC/RDP/RTCI, and 32 themes.",
};

interface Feature {
  id: string;
  title: string;
  lead: string;
  points: string[];
  shot?: ShotInfo;
}

const FEATURES: Feature[] = [
  {
    id: "agents",
    title: "Every coding harness, two ways — on your own subscriptions",
    lead:
      "Run Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Aider, Ollama, or custom ACP providers either as their native TUI in a shell tile or inside Qutty's rich Coding tile — strictly ToS-compliant, zero API-key markup.",
    points: [
      "Pick your harness right from the Coding Tile startup dialog (with native folder browsing, per-harness presets, past-session resume, and 1-click new Git worktree creation).",
      "Terminal mode runs the harness's own CLI untouched in a full GPU terminal; Coding mode gives you a streaming transcript, inline diff approvals, token gauge, and structured tool-call cards.",
      "Multi-repo attachments, `.worktreeinclude` automatic ignored-file copy (e.g. `.env.local`), `.qutty.json` setup hooks, and 1-click project script launchers right inside each Coding tile.",
      "Automatic Keep Awake while agents run (`caffeinate` / `systemd-inhibit`), secret/API-key paste detection with 1-click redaction, Broadcast / Privacy Mode for screen-sharing, and 1-click harness updater.",
    ],
  },
  {
    id: "chat-tiles",
    title: "Native Coding tiles, Git-ref Turn Rewind & Live Artifacts",
    lead:
      "A rich interactive GUI over every CLI harness with automatic Git-ref turn checkpoints, inline live HTML/SVG/React artifacts, rich MCP tool result cards, and offline LaTeX math.",
    shot: SHOTS.codingAgent,
    points: [
      "Git-ref Turn Checkpointing snapshots your working tree into isolated Git objects before every turn (never touching `.git/index` or `git stash`), with 1-click multi-file Rewind and automatic Undo Rewind safety backups.",
      "Inline Live Artifacts detect `<artifact>` tags and fenced HTML/SVG/React/Mermaid outputs from any harness, offering inline sandboxed preview plus 1-click Open in Playground.",
      "Rich typed MCP tool result cards render SQL/JSON as sortable tables with CSV export, inline SVG plots, sandboxed MCP-UI (`ui://`) widgets, Private RAG citations, Compute results, and GitHub PR/Issue cards.",
      "Approve or deny tool edits inline (Allow, Allow always, Deny), `/fork` sessions into sibling tiles, reorder queued prompts, Quote → Agent from the editor or Git diff, and read LaTeX math (`$...$` / `$$...$$`) offline.",
    ],
  },
  {
    id: "hub",
    title: "Shared Hub MCP, Offline Private RAG & STEM Compute",
    lead:
      "Every terminal and Coding tile connects to Qutty's built-in Hub MCP — sharing workspace context, local Private RAG knowledge, browser control, offline math/plotting, and security policies across every harness.",
    points: [
      "100% Local Private RAG (`rag_search`, `rag_list_docs`, `rag_add_doc`): index specs, PDFs, notes, and docs locally with paragraph/sentence chunking and hybrid BM25 search — zero cloud uploads.",
      "Bundled offline STEM Hub tools: `compute_eval` (safe scientific evaluator, numerical derivatives, Simpson integration, statistics, matrix determinants) and `plot_svg` (2D SVG line, scatter, bar, and function charts rendered live inline).",
      "1-Click MCP Catalog & Shared Environment Registry: toggle verified MCP servers and global skills/rules once across all harnesses, with per-server security policies (read-only, path globs, rate limits, confirmation gates) and audit logs.",
      "Opt-in Agent Browser Control (`qutty web`): lets any Coding tile open, navigate, read, click, type, scroll, and screenshot Qutty Web Tiles directly with no Chrome extension required.",
      "Interoperable Shared Workspace Context (`context_list/read/write/export`), inter-agent messaging (`send_message`, `list_peers`), and shared Docker sandbox support.",
    ],
  },
  {
    id: "orchestration",
    title: "Arc-style Spaces, Needs You Inbox & Scheduled Workflows",
    lead:
      "Stay calm while running a fleet of agents: partition tiles into Spaces, triage only real escalations, and automate recurring work on cron schedules.",
    points: [
      "Arc-style Workspace Spaces group tiles by project or workflow with custom icons and accent colors without closing running sessions.",
      "Focused Needs You Escalation Inbox powered by the `ping_human` MCP tool, paired with a parent→child Subagent Lineage tree viewer, thread Snooze (`30m`/`2h`/`4h`/`Tomorrow`), per-tile Mute, and Auto-Archive.",
      "5-field cron Scheduled Agent Tasks (with explicit harness, model, and effort + run history) and Declarative Multi-Step Workflows.",
      "Multi-Forge PR & Issue Launcher for GitHub, GitLab, Bitbucket, Forgejo/Gitea, Linear, and Jira — with per-org `gh auth switch` and 1Password `op://` reference checks.",
    ],
  },
  {
    id: "editor-scm",
    title: "Built-in Code Editor & Git Source Control",
    lead:
      "Edit code, preview or WYSIWYG-edit Markdown with offline LaTeX math, inspect binaries in Hex mode, and stage/diff/commit Git changes without leaving Qutty.",
    shot: SHOTS.editorScm,
    points: [
      "Syntax-highlighted code editor with LSP go-to-definition, hover, Find All References, multi-file search, code folding, split view, and Quote → Agent.",
      "Visual Studio-parity Source Control tile: stage/unstage files and hunks, unified & inline diffs, branch switching, stash, commit history, blame, worktrees, and PR review.",
      "Clean semantic cell diffs for Jupyter `.ipynb` notebooks that filter out noisy execution counts and giant base64 plot churn.",
      "Register Qutty as your OS default document opener for `.txt`, `.md`, `.ipynb`, and source files right from Settings → Links & web.",
    ],
  },
  {
    id: "jupyter",
    title: "Native Jupyter Notebooks, JupyterLab & Remote GPU",
    lead:
      "Open and run `.ipynb` notebooks natively with persistent stateful kernels — or launch full managed JupyterLab and university SSH GPU tunnels in one click.",
    shot: SHOTS.jupyter,
    points: [
      "Persistent stateful kernels for Python 3, Node.js, Denext, and stock Deno — variables, imports, and DataFrames stay alive across cells, with auto last-expression results and inline matplotlib plots.",
      "Syntax-highlighted cells, line numbers, live kernel Tab completion, offline LaTeX math (`$...$` / `$$...$$`), GFM tables, Markdown Outline, Variable Explorer, and full Jupyter Command/Edit mode shortcuts.",
      "1-click Fix with AI sends any cell traceback straight to a Qutty Coding tile, and Strip Outputs keeps Git commits spotless.",
      "Launch local `jupyter lab` (or `uv tool run jupyterlab`), connect to department JupyterHub, or open a 1-click SSH port-forwarded GPU cluster session.",
    ],
  },
  {
    id: "playground",
    title: "Local Web Playground & MIT LiveCodes",
    lead:
      "Prototype HTML, CSS, JavaScript, TypeScript, and JSX 100% offline with zero-latency live preview — or spin up full MIT LiveCodes (90+ languages) on demand.",
    shot: SHOTS.playground,
    points: [
      "Zero-CDN offline TypeScript & JSX transpiler + offline JSX runtime in a sandboxed live preview with responsive viewport presets (Full, 1280, 768, 390).",
      "Live captured Console (`log`, `warn`, `error`), interactive preview JS REPL, and 1-click Fix with AI for runtime errors.",
      "7 starter templates (HTML/CSS/JS, TypeScript Canvas Physics, Offline JSX, CS 101 Sorting Visualizer, WebGL Shader, CSS Grid/SVG, Blank) plus 1-click artifact handoff from any Coding tile.",
      "1-click Export standalone `.html`, Save Static Files, or Promote to Denext App (`deno.json` + `app/page.tsx`).",
    ],
  },
  {
    id: "workbenches",
    title: "API Client, Database Explorer, Containers & Denext IDE",
    lead:
      "Replace Postman, TablePlus, Docker UIs, and standalone test runners with native tiles that live right beside your shells.",
    shot: SHOTS.apiDb,
    points: [
      "API Client Pro: REST, GraphQL & WebSockets with environments, bearer/OAuth auth, cURL import/export, response diffing, and collections.",
      "Database Explorer Pro: browse schemas, run SQL queries with autocomplete, edit rows inline, and export CSV/JSON for SQLite, PostgreSQL, and MySQL.",
      "Containers & Local Ports: monitor Docker/Podman containers, tail logs, and find or kill processes holding local dev ports.",
      "Denext IDE & Visual Test Runner: inspect routes, extensions, and tasks, and run tests with live pass/fail tree and coverage bars.",
    ],
  },
  {
    id: "web-tiles",
    title: "Built-in Web Browser & On-Device Voice Companion",
    lead:
      "⌘-click any link to open a real, isolated browser tile right beside your work — paired with an animated on-device AI voice companion and universal hands-free voice mode.",
    shot: SHOTS.browser,
    points: [
      "Per-tab process isolation with crash-loop guard, EasyList ad & tracker blocking, passkeys, bookmarks manager (Chrome/Safari/Firefox/Edge import), downloads, and DevTools/CDP inspector.",
      "On-device Whisper speech-to-text and Kokoro/system TTS powering both the living Companion (configurable to Claude, Antigravity, Codex, Gemini, Ollama, or API) and Universal Hands-Free Voice Mode across every harness.",
      "Optional custom OpenAI-compatible `/v1/audio/transcriptions` endpoint support for self-hosted GPU STT servers.",
      "Every privileged Companion action is controlled by per-tool switches and recorded in Settings.",
    ],
  },
  {
    id: "layouts",
    title: "Tiling that follows your attention + persistent shells",
    lead:
      "In cascade mode your focused tile is largest and unused tiles gracefully step back — with seven layouts, free-form windows, and shells that survive quitting and rebooting.",
    shot: SHOTS.cascade,
    points: [
      "Seven layout patterns: cascade (dwindle), spiral, master-stack, columns, rows, grid and monocle, with animated transitions and adjustable main share and gap.",
      "Tiled or free-form per workspace, live tile drag between windows, minimize/maximize, and optional scale-down mode so vim and htop never reflow.",
      "Quitting can keep shells running in the background and restore all tabs, browser pages, and agent sessions on relaunch.",
      "Activity glow on unfocused headers: shimmer while running, amber when an agent needs you, red on failure, green on finish.",
    ],
  },
  {
    id: "remote",
    title: "Qutty Remote (Mobile PWA & E2EE WebRTC) + SSH / VNC / RDP / RTCI",
    lead:
      "Connect out to every remote machine — and optionally connect back into your own Qutty workspace from your phone or another laptop, end-to-end encrypted.",
    points: [
      "Qutty Remote (strictly opt-in, off by default): LAN/Tailscale host serving a zero-App-Store Mobile PWA with Ed25519 QR pairing, 6-digit SAS verification, least-privilege scopes (`view`/`triage`/`full`), immutable audit log, and `ntfy` alerts.",
      "AES-256-GCM + HKDF-SHA256 E2EE WebRTC/`rtci` signaling envelopes, self-hostable 1-container Deno/Docker relay, and Personal Leader Hub for syncing Spaces, MCP, Snooze, and Schedules across machines.",
      "SSH connection manager (`⌘⇧O`) over `~/.ssh/config` with broadcast input, live `-L/-R/-D` port forwards, and drag-and-drop SFTP.",
      "Native VNC, Windows Remote Desktop (RDP), and built-in WebRTC RTCI Access tiles right inside the same workspace.",
    ],
  },
  {
    id: "looks",
    title: "32 themes, fonts, GLSL shaders & Ghostty-class terminal protocols",
    lead:
      "32 WCAG-verified dark and light themes, live-reloading `~/.config/qutty/config`, custom Shadertoy GLSL shaders, and modern terminal protocols out of the box.",
    shot: SHOTS.light,
    points: [
      "32 built-in dark and light themes switched live across every tile, plus custom background opacity, native vibrancy, and WebGL post-processing shaders.",
      "Adjustable font typeface and size, ligatures, emoji, leader-key chords, keybind chains with a live Which-Key HUD, and macOS `DefaultKeyBinding.dict` support.",
      "Zero-config shell integration (zsh, bash, fish), OSC 9;4 progress bars, Kitty Graphics Protocol, semantic prompt jumping, and WebGL xterm.js rendering.",
    ],
  },
];

export default function Features() {
  return (
    <div class="wrap">
      <header class="page-head">
        <div class="section-kicker">Feature Tour</div>
        <h1>Everything built into Qutty</h1>
        <p>
          From multi-harness Coding tiles and offline Private RAG to native Jupyter notebooks,
          browser tiles, and E2EE remote access. For release-by-release notes, see the{" "}
          <Link href="/changelog">changelog</Link>.
        </p>
      </header>
      <div class="with-toc">
        <nav class="toc" aria-label="On this page">
          <ul>
            {FEATURES.map((f) => (
              <li key={f.id}>
                <a href={`#${f.id}`}>{f.title}</a>
              </li>
            ))}
          </ul>
        </nav>
        <div>
          {FEATURES.map((f) => (
            <section class="feature" id={f.id} key={f.id} aria-labelledby={`${f.id}-t`}>
              <div class="feature-body prose">
                <h2 id={`${f.id}-t`}>{f.title}</h2>
                <p>{f.lead}</p>
              </div>
              {f.shot && <Shot shot={f.shot} />}
              <ul class="feature-body prose">
                {f.points.map((p, i) => <li key={i}>{p}</li>)}
              </ul>
            </section>
          ))}
          <p>
            <Link class="button" href="/download">Download Qutty</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
