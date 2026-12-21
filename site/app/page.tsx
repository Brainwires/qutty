import { Link } from "denext";
import { DownloadButton } from "../components/download-button.tsx";
import { ShotGallery } from "../components/shot-gallery.tsx";
import { JsonLd, SHOTS, Tile } from "../components/ui.tsx";
import { findAsset, latestRelease } from "../lib/release.ts";
import { DESCRIPTION, softwareJsonLd, TAGLINE } from "../lib/site.ts";

export const metadata = {
  title: `Qutty — ${TAGLINE}`,
  description: DESCRIPTION,
};

/** The seven layout patterns as tiny diagrams (the focused tile filled). */
const PATTERNS: { name: string; rects: [number, number, number, number][] }[] = [
  { name: "cascade", rects: [[0, 0, 9, 10], [9, 0, 7, 6], [9, 6, 4, 4], [13, 6, 3, 4]] },
  { name: "spiral", rects: [[0, 0, 9, 10], [9, 0, 7, 6], [12, 6, 4, 4], [9, 6, 3, 4]] },
  {
    name: "master",
    rects: [[0, 0, 10, 10], [10, 0, 6, 3.4], [10, 3.4, 6, 3.3], [10, 6.7, 6, 3.3]],
  },
  { name: "columns", rects: [[0, 0, 4, 10], [4, 0, 4, 10], [8, 0, 4, 10], [12, 0, 4, 10]] },
  { name: "rows", rects: [[0, 0, 16, 2.5], [0, 2.5, 16, 2.5], [0, 5, 16, 2.5], [0, 7.5, 16, 2.5]] },
  { name: "grid", rects: [[0, 0, 8, 5], [8, 0, 8, 5], [0, 5, 8, 5], [8, 5, 8, 5]] },
  { name: "monocle", rects: [[0, 0, 16, 10]] },
];

const HARNESSES = [
  "Claude Code",
  "Codex",
  "Antigravity",
  "Gemini CLI",
  "OpenCode",
  "Goose",
  "Aider",
  "Ollama",
];

const REPLACES = [
  { tool: "Terminals & tmux", detail: "GPU shells, Kitty graphics, 7 layouts" },
  { tool: "Coding Agent GUIs", detail: "Native tiles over your own CLI subs" },
  { tool: "VS Code & MD / Hex", detail: "LSP navigation, diffs, LaTeX preview" },
  { tool: "Git & PR Review", detail: "Hunk staging, worktrees, multi-forge" },
  { tool: "Browser & DevTools", detail: "Isolated tabs, passkeys, qutty web" },
  { tool: "Jupyter & Playgrounds", detail: "Python/JS/Deno kernels + offline JSX" },
  { tool: "Postman & TablePlus", detail: "REST/GraphQL/WS + SQLite/PG/MySQL" },
  { tool: "SSH / VNC / RDP / RTCI", detail: "Remote hosts, SFTP, E2EE mobile PWA" },
];

const PILLARS: { num: string; title: string; body: string; href: string }[] = [
  {
    num: "01",
    title: "Every coding harness, on your existing subscriptions",
    body:
      "Drive Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Goose, Aider, or local Ollama natively — zero API-key markup, strict ToS compliance, Git-ref turn checkpoints with 1-click rewind, inline live artifacts, offline Private RAG, and a shared Hub MCP.",
    href: "/features#agents",
  },
  {
    num: "02",
    title: "A complete developer & STEM workbench in one window",
    body:
      "Stop juggling ten apps. Tile a VS Code-style code/Markdown/hex editor beside Git Source Control, native Jupyter notebooks with offline LaTeX math, an offline Web Playground, API Client, Database Explorer, Containers & Ports, and real browser tabs.",
    href: "/features#editor-scm",
  },
  {
    num: "03",
    title: "Focus-first tiling, Arc-style Spaces & E2EE Remote",
    body:
      "Your active tile automatically gets the room while idle work steps back. Partition projects into Spaces, triage agent escalations in one Needs You inbox, speak hands-free with the on-device Companion, or check in from your phone over E2EE Qutty Remote.",
    href: "/features#layouts",
  },
];

const HIGHLIGHTS: { tag: string; title: string; body: string; href: string }[] = [
  {
    tag: "Agents",
    title: "Multi-harness Coding tiles & 1-click Turn Rewind",
    body:
      "Pick any harness right from the startup dialog. Review inline diffs, approve tool calls, snapshot every turn to isolated Git refs for instant multi-file rewind, and pop live HTML/SVG/React artifacts straight into Qutty's Playground.",
    href: "/features#chat-tiles",
  },
  {
    tag: "MCP & RAG",
    title: "Shared Hub MCP, Offline Private RAG & STEM tools",
    body:
      "Every agent tile shares one local MCP hub with 1-click catalog installs, per-server security policies & audit logs, offline Private RAG document search, agent browser control (qutty web), and built-in math & 2D SVG plotting.",
    href: "/features#hub",
  },
  {
    tag: "Code & Git",
    title: "Built-in Code, Markdown & Hex Editor + Git Source Control",
    body:
      "LSP go-to-definition, hover, Find All References, offline LaTeX math preview, and WYSIWYG Markdown — paired with hunk staging, worktrees with .worktreeinclude support, multi-forge PR/issue launching, and Quote → Agent.",
    href: "/features#editor-scm",
  },
  {
    tag: "Notebooks",
    title: "Native Jupyter Notebooks, Playgrounds & Lab",
    body:
      "Run .ipynb notebooks natively with persistent Python, Node.js, Denext & Deno kernels, inline plots, LaTeX math, and Variable Explorer — plus an instant offline HTML/CSS/TS/JSX Playground and managed MIT LiveCodes.",
    href: "/features#jupyter",
  },
  {
    tag: "Workbenches",
    title: "API Client, Database Explorer & Containers",
    body:
      "Test REST, GraphQL and WebSockets with environments and cURL import, browse SQLite/PostgreSQL/MySQL schemas with inline editing, and inspect Docker/Podman containers & listening ports without leaving your workspace.",
    href: "/features#workbenches",
  },
  {
    tag: "Browser & Voice",
    title: "Native Browser tiles & On-Device Voice Companion",
    body:
      "⌘-click any URL to open a real browser tile with ad/tracker blocking, passkeys, and per-tab crash isolation — paired with an on-device Whisper voice companion and universal hands-free voice mode across every harness.",
    href: "/features#web-tiles",
  },
  {
    tag: "Orchestration",
    title: "Arc-style Spaces, Needs You Inbox & Cron Workflows",
    body:
      "Organize tiles into named Spaces, snooze or mute noisy threads, focus only on high-urgency ping_human escalations, run scheduled cron agent tasks, and toggle Broadcast / Privacy Mode to blur secrets while screen-sharing.",
    href: "/features#orchestration",
  },
  {
    tag: "Remote",
    title: "SSH, VNC, RDP, RTCI Access & E2EE Qutty Remote",
    body:
      "Built-in SSH manager with SFTP, port forwards and broadcast input; native VNC, Windows RDP, and WebRTC RTCI Access; plus opt-in Qutty Remote with Ed25519 QR pairing and a zero-App-Store Mobile PWA.",
    href: "/features#remote",
  },
];

export default async function Home() {
  const release = await latestRelease();
  const url = (p: "mac" | "linux", a: "arm64" | "x86_64", f: "dmg" | "AppImage") =>
    findAsset(release, p, a, f)?.url ?? "/download";
  const targets = {
    version: release.version,
    macArm64: url("mac", "arm64", "dmg"),
    macX64: url("mac", "x86_64", "dmg"),
    linuxArm64: url("linux", "arm64", "AppImage"),
    linuxX64: url("linux", "x86_64", "AppImage"),
  };
  return (
    <>
      <JsonLd json={softwareJsonLd(release, "https://qutty.org/download")} />
      <div class="hero-stage">
        <div class="wrap hero">
          <div class="cascade">
            <Tile
              title="qutty — ~/workspace"
              when="focused"
              dot="accent"
              focused
              labelledBy="hero-title"
              bodyClass="pitch"
            >
              <div class="eyebrow">
                <span class="dot accent" aria-hidden="true" />
                Open-Source Developer OS · macOS &amp; Linux · MIT
              </div>
              <h1 id="hero-title">
                One workspace for every <span class="hl-accent">agent, shell, and tool.</span>
              </h1>
              <p class="lead">
                Run Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, and Ollama side by side —
                tiled with a GPU terminal, code editor, Git review, browser, Jupyter notebooks, and
                API &amp; database workbenches. Bring your own subscriptions, with zero cloud
                lock-in.
              </p>
              <ul class="harness-pills" aria-label="Supported coding harnesses">
                {HARNESSES.map((name) => <li key={name}>{name}</li>)}
              </ul>
              <div class="cta">
                <DownloadButton targets={targets} />
                <Link class="button ghost" href="/features">Explore features</Link>
              </div>
              <span class="cta-note">
                Latest stable v{release.version} · Free &amp; MIT open source ·{" "}
                <Link href="/download">All downloads &amp; alphas</Link>
              </span>
            </Tile>

            <Tile title="install — brew / apt" when="100% local" dot="green" bodyClass="">
              <pre class="term">
                <span class="c"># macOS, via Homebrew</span>
                {"\n"}
                <span class="p">$</span> brew tap brainwires/tap{"\n"}
                <span class="p">$</span> brew install --cask brainwires/tap/qutty{"\n\n"}
                <span class="c"># Debian &amp; Ubuntu</span>
                {"\n"}
                <span class="p">$</span> sudo apt install ./Qutty-{release.version}-x86_64.deb
              </pre>
            </Tile>

            <Tile title="replaces your dock" dot="accent" bodyClass="dock-body">
              <ul class="dock-replaces" aria-label="Tools built into Qutty">
                {REPLACES.map((item) => (
                  <li key={item.tool}>
                    <strong>{item.tool}</strong>
                    <span>{item.detail}</span>
                  </li>
                ))}
              </ul>
            </Tile>

            <Tile title="needs you · rewind" dot="amber" bodyClass="mini">
              <strong>Git-ref Turn Rewind</strong>
              Snapshot every agent turn and rewind multi-file edits in one click.
            </Tile>

            <Tile title="qutty remote · E2EE" dot="green" bodyClass="mini">
              <strong>Signed, Notarized &amp; Remote-Ready</strong>
              Opt-in mobile PWA &amp; E2EE WebRTC control — zero App Store friction.
            </Tile>
          </div>
        </div>
      </div>

      <section class="wrap section pillars-wrap" aria-labelledby="pillars-title">
        <div class="section-head">
          <div class="section-kicker">Why Qutty</div>
          <h2 id="pillars-title">Built for real developer workflows, not isolated tabs</h2>
          <p>
            Every tile shares context, layouts adapt to your attention, and your coding harnesses
            run locally under the subscriptions you already pay for.
          </p>
        </div>
        <div class="pillars">
          {PILLARS.map((p) => (
            <article class="pillar" key={p.num}>
              <span class="pillar-num">{p.num}</span>
              <h3>
                <Link href={p.href}>{p.title}</Link>
              </h3>
              <p>{p.body}</p>
            </article>
          ))}
        </div>
        <div class="layouts-strip" aria-label="Seven adaptive tiling layouts">
          <div class="layouts-strip-copy">
            <strong>Seven layouts that follow your focus</strong>
            <span>
              In cascade mode, your active tile takes center stage while idle work steps back — or
              switch to spiral, master-stack, columns, rows, grid, monocle, or free-form windows.
            </span>
          </div>
          <ul class="patterns" aria-label="The seven layout patterns">
            {PATTERNS.map((p) => (
              <li key={p.name}>
                <svg viewBox="-0.5 -0.5 17 11" role="img" aria-label={p.name}>
                  {p.rects.map(([x, y, w, h], i) => (
                    <rect
                      key={i}
                      x={x}
                      y={y}
                      width={w}
                      height={h}
                      rx="0.6"
                      class={i === 0 ? "f" : undefined}
                    />
                  ))}
                </svg>
                {p.name}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section class="wrap section" aria-labelledby="see-title">
        <div class="section-head">
          <div class="section-kicker">Inside Qutty</div>
          <h2 id="see-title">Terminals, agents, code, notebooks &amp; browser — side by side</h2>
          <p>
            Tile live shells beside coding agents, a VS Code-style editor, Git Source Control,
            native Jupyter notebooks, an offline web playground, and real browser tabs. Click any
            screenshot to inspect it full-size.
          </p>
        </div>
        <ShotGallery
          featured={SHOTS.cascade}
          initial={[
            SHOTS.codingAgent,
            SHOTS.editorScm,
            SHOTS.jupyter,
            SHOTS.playground,
          ]}
          more={[
            SHOTS.browser,
            SHOTS.apiDb,
            SHOTS.companion,
            SHOTS.startHub,
            SHOTS.containers,
            SHOTS.denextTests,
            SHOTS.light,
            SHOTS.dark,
          ]}
        />
      </section>

      <section class="wrap section" aria-labelledby="hl-title">
        <div class="section-head">
          <div class="section-kicker">Capabilities</div>
          <h2 id="hl-title">Everything you need to build, review, and ship</h2>
          <p>
            Run multiple agents in parallel, verify every diff, query local knowledge offline, and
            keep your whole engineering environment under one roof.
          </p>
        </div>
        <ul class="highlights">
          {HIGHLIGHTS.map((h) => (
            <li key={h.href}>
              <span class="hl-tag">{h.tag}</span>
              <h3>
                <Link href={h.href}>{h.title}</Link>
              </h3>
              <p>{h.body}</p>
            </li>
          ))}
        </ul>
        <p class="more">
          <Link class="button" href="/download">Download Qutty</Link>{" "}
          <Link class="button ghost" href="/features">Read the full feature tour</Link>
        </p>
      </section>
    </>
  );
}
