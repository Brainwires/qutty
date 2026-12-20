import { Link } from "denext";
import { Shot, type ShotInfo, SHOTS } from "../../components/ui.tsx";

export const metadata = {
  title: "Features — Qutty",
  description:
    "Everything Qutty does: cascade tiling, coding agents & MCP hub, VS Code-style code/Markdown/hex editors, Git Source Control, native Jupyter notebooks, offline Web Playground, API Client, Database Explorer, Containers, web tiles, voice companion, SSH/VNC/RDP/RTCI, and 32 themes.",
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
    id: "layouts",
    title: "Tiling that follows your attention",
    lead:
      "In the cascade layout the focused terminal is largest, the previous one second largest, and so on: tiles shrink the longer they go unused.",
    shot: SHOTS.cascade,
    points: [
      "Seven layout patterns: cascade (dwindle), spiral, master-stack, columns, rows, grid and monocle, with animated transitions. Adjustable main share and gap.",
      "The switcher bar, on any edge of the window, holds the terminals that don't fit the cluster.",
      "Tiled or free-form, per workspace: let Qutty lay the tiles out, or move, resize, overlap, cascade and arrange them as windows inside the workspace.",
      "Minimize, Maximize and Restore on every tile. A minimized tile waits in the switcher bar with its shell running.",
      "Tiles can stay where they are: turn off “Focused tile moves to the main spot” and focusing only moves the focus. Drag a tile by its header onto another to swap them.",
      "Inactive tiles can be scaled down instead of resized, so full-screen programs like vim and htop never redraw at a new size.",
    ],
  },
  {
    id: "agents",
    title: "Coding agents, two ways",
    lead:
      "The + menu opens a coding agent either as its own terminal app in a plain terminal (Terminal) or in Qutty's chat view with the agent running headless (Coding).",
    points: [
      "Terminal → Claude Code, Codex, Gemini CLI, opencode, aider and other harnesses: the agent's own terminal UI in an ordinary terminal tile, nothing drawn around it.",
      "Coding → Claude Code, Codex, Ollama or the Anthropic API: Qutty's chat view, a transcript and a prompt box, with the agent running headless behind it.",
      "Either way Qutty knows the agent is there: its name and whether it is working, idle or waiting for you show on the tile's header, its activity dot and the app icon's badge.",
      "Agents in terminals are recognised from the agent hub, their process and what is on their screen. Restart Qutty and the agents that were running resume in their tiles.",
    ],
  },
  {
    id: "chat-tiles",
    title: "Coding agents as native chat tiles",
    lead:
      "Coding → Claude Code, Codex, Antigravity, Gemini or Ollama opens a rich transcript & diff review tile built right into the workspace.",
    shot: SHOTS.codingAgent,
    points: [
      "The transcript streams in the terminal's font and colours: your prompts, the answer's markdown with highlighted code, dimmed thinking, and each tool call as a compact row that opens to the diff, the command and its output.",
      "Approve or deny tool edits and shell commands right inside the transcript — Allow, Allow always, or Deny — with a live token gauge and Changes review tab.",
      "A prompt box that grows to about twenty lines, with history, saved prompts, attachments (images go to the model as images), hold-to-dictate and Stop.",
      "Pick the model from the header, rename the agent, fork timelines, or open the same session in the harness's own terminal UI.",
      "The bar's Agents button lists your agent tiles as Needs you, To review and Working.",
    ],
  },
  {
    id: "editor-scm",
    title: "Built-in Code Editor & Git Source Control",
    lead:
      "Edit code, preview or WYSIWYG-edit Markdown, inspect binary files in Hex mode, and stage/diff/commit Git changes without leaving Qutty.",
    shot: SHOTS.editorScm,
    points: [
      "Syntax-highlighted code editor with LSP go-to-definition, hover, Find All References, multi-file search, code folding, and split view.",
      "Visual Studio-parity Source Control tile: stage/unstage files and hunks, unified & inline diffs, branch switching, stash, commit history, blame, worktrees, and PR review.",
      "Clean semantic cell diffs for Jupyter `.ipynb` notebooks that filter out noisy execution counts and giant base64 plot churn.",
      "Register Qutty as your OS default document opener for `.txt`, `.md`, `.ipynb`, and source files.",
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
      "7 starter templates (HTML/CSS/JS, TypeScript Canvas Physics, Offline JSX, CS 101 Sorting Visualizer, WebGL Shader, CSS Grid/SVG, Blank).",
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
    id: "hub",
    title: "The agent hub",
    lead:
      "Every terminal gets its own MCP server, so coding agents in different tiles (Claude Code, Codex, any MCP client, any account) can work together.",
    points: [
      "Agents can list each other, read any tile's screen and scrollback, message one another or the whole window, and ask you a question with buttons.",
      "Messages reach Claude Code between tool calls or when it would stop, through its hooks; any agent can read them with read_messages or wait_for_message.",
      "Claude Code and Codex started from the + menu are connected automatically. For agents started by hand, Settings → Agents installs the registration and shows exactly what it changes.",
      "Agent tiles show the agent's name, busy, idle or waiting, and unread messages in their header.",
      "A shared Docker sandbox: one long-lived container per window that sandboxed tiles run in, so agents share a filesystem and tools without touching your Mac.",
      "An Ollama helper launches a harness on a local model you pulled.",
    ],
  },
  {
    id: "companion",
    title: "The companion",
    lead:
      "A small animated face in a corner of the window. Agents' questions appear in its speech bubble, and you can chat with it or talk to it.",
    shot: SHOTS.companion,
    points: [
      "Its brain is a Claude Code session on your own login (or an API key, or a local Ollama model) that sees every tile and can act on them: type into a tile, open, close or focus one, and nudge an idle agent.",
      "Hold the talk key and speak. Speech to text runs on your computer by default, with Whisper; nothing goes to a cloud service unless you pick one.",
      "Hold to dictate types what you said into the focused tile, with the companion off too.",
      "It browses: ask it to look something up and it opens a web tile, reads the page, follows links and fills forms, asking you before anything like a purchase or a sign-in.",
      "Answers and alerts can be read aloud, and scripts can make it talk with qutty-hook say.",
      "Every privileged action is logged and listed in Settings.",
      "Three looks built in: Cutie, a round steel bead; Bubbles, a ball of little bubbles; and Mooey, a cow. Or draw your own, one picture per mood.",
    ],
  },
  {
    id: "web-tiles",
    title: "Web tiles",
    lead:
      "⌘-click a link in a terminal, or type an address in a web tile, and the page opens in a tile beside the terminal, in the layout like any other tile.",
    shot: SHOTS.browser,
    points: [
      "Bookmarks with a bookmarks bar and a manager that imports from Chrome, Safari, Firefox and Edge; history with search.",
      "Browser keys while a web tile is focused: the address field, reload, back and forward, find in page, zoom, print.",
      "Sign-ins are kept across restarts (macOS 14 or later), in cookies separate from your browser's.",
      "A link a page opens in a new window opens in a new tile beside it.",
      "Any site opens in the app on macOS; elsewhere, local development pages, with the rest sent to the default browser.",
    ],
  },
  {
    id: "sessions",
    title: "Shells that last",
    lead:
      "Quitting asks whether to keep the shells running. Kept shells come back at the next launch in their tiles, with what they printed meanwhile.",
    points: [
      "After a restart of the computer, shell tiles come back in their last folder with their old text shown above the new prompt.",
      "Move a tile to another window: drag its header out and let go over another Qutty window. A terminal keeps running, with its scrollback, its folder and its agent name.",
      "Closing a window can keep its shells running; Reopen Closed Window, the Dock or the menu-bar icon brings them back.",
      "A menu-bar icon (a tray icon on Linux) lists the workspaces with running terminals.",
    ],
  },
  {
    id: "ssh",
    title: "SSH",
    lead:
      "A connection manager (⌘⇧O) over the hosts in your ~/.ssh/config and Qutty's own, grouped as Favorites, Qutty hosts, your config and Recent.",
    points: [
      "SSH tiles carry the host's name, an SSH badge and an optional tint, and a Disconnected card with Reconnect.",
      "Broadcast input: type in one checked tile and it goes to all of them, with a banner that says where.",
      "Port forwards (-L, -R, -D) on a live connection, without reconnecting.",
      "Drop files on an SSH tile to upload them to the remote shell's folder; Download… browses the remote side.",
    ],
  },
  {
    id: "activity",
    title: "Activity at a glance",
    lead:
      "An unfocused tile shows what happened in it while you looked elsewhere, on its header and border.",
    points: [
      "New output tints the header; a running command draws a slow shimmer; a bell or an agent waiting for you gives the tile an amber border; a failed command a red one; a finished one a brief green header.",
      "Tiles are titled by what the program calls itself: a remote shell's user@host, vim's file, an agent's task.",
      "The switcher bar's chips show the same colours.",
    ],
  },
  {
    id: "looks",
    title: "Themes, fonts, shaders and your keys",
    lead:
      "32 WCAG-verified built-in themes (dark and light), live-reloading `~/.config/qutty/config`, custom GLSL shaders, and native key bindings.",
    shot: SHOTS.light,
    points: [
      "32 built-in dark and light themes switched live across every tile, plus custom background opacity, native vibrancy, and WebGL Shadertoy post-processing shaders.",
      "Adjustable font typeface and size, with your installed monospace fonts listed and ligature/emoji support.",
      "Leader-key chords, keybind chains with a live Which-Key HUD, and your macOS key bindings (`~/Library/KeyBindings/DefaultKeyBinding.dict`).",
      "Zero-config shell integration (zsh, bash, fish), OSC 9;4 progress bars, Kitty Graphics Protocol, and real PTY shells rendered with WebGL xterm.js.",
    ],
  },
];

export default function Features() {
  return (
    <div class="wrap">
      <header class="page-head">
        <h1>Features</h1>
        <p>
          What Qutty does, from the layouts to the agents. For what changed in each release, see the
          {" "}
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
