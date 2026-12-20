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

const HIGHLIGHTS: { title: string; body: string; href: string }[] = [
  {
    title: "Coding agents, two ways",
    body:
      "Run Claude Code, Codex, Antigravity, Gemini CLI, opencode or aider in a terminal — or open them in Qutty's native Coding tile with inline diffs, approvals, and a shared MCP hub.",
    href: "/features#agents",
  },
  {
    title: "Code Editor & Git Source Control",
    body:
      "Built-in VS Code-style code, Markdown WYSIWYG, and hex editors with LSP navigation alongside a full Git staging, diff, history, and PR review workbench.",
    href: "/features#editor-scm",
  },
  {
    title: "Native Jupyter Notebooks & Lab",
    body:
      "Open and run .ipynb notebooks natively with persistent Python, Node.js, Denext & Deno kernels, inline plots, LaTeX math, Variable Explorer — or launch full JupyterLab & SSH GPU tunnels.",
    href: "/features#jupyter",
  },
  {
    title: "Local Web Playground & LiveCodes",
    body:
      "Instant 100% offline HTML / CSS / JS · TS · JSX prototyping with live preview, captured console, 1-click Promote to Denext App, plus managed local MIT LiveCodes (90+ languages).",
    href: "/features#playground",
  },
  {
    title: "API Client, Databases & Containers",
    body:
      "Test REST, GraphQL and WebSockets, browse SQLite/PostgreSQL/MySQL schemas, and inspect Docker containers & local listening ports without leaving your workspace.",
    href: "/features#workbenches",
  },
  {
    title: "Web pages & AI Voice Companion",
    body:
      "⌘-click any URL to open a real browser tile with bookmarks, passkeys, and per-tab crash isolation — paired with an on-device voice companion that sees and drives your tiles.",
    href: "/features#web-tiles",
  },
  {
    title: "Seven layouts, persistent shells",
    body:
      "Cascade, spiral, master-stack, columns, rows, grid, monocle, or free-form windows. Shells survive quitting and rebooting, and tiles drag live between windows.",
    href: "/features#layouts",
  },
  {
    title: "SSH, VNC, RDP & RTCI Access",
    body:
      "Built-in SSH connection manager with broadcast input, SFTP and port forwards, plus native VNC, Windows Remote Desktop, and E2EE RTCI Access tiles.",
    href: "/features#ssh",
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
      <div class="wrap hero">
        <div class="cascade">
          <Tile title="zsh — ~/qutty" focused labelledBy="hero-title" bodyClass="pitch">
            <h1 id="hero-title">{TAGLINE}</h1>
            <p class="lead">
              Qutty is a tiling terminal for macOS and Linux, built for coding agents. Tiles shrink
              the longer they go unused, so your working set stays big and the rest step back.
            </p>
            <div class="cta">
              <DownloadButton targets={targets} />
              <span class="cta-note">
                Version {release.version}. Free and open source.{" "}
                <Link href="/download">All downloads</Link>
              </span>
            </div>
          </Tile>
          <Tile title="brew — ~" when="just now" dot="green" bodyClass="">
            <pre class="term">
              <span class="c"># macOS, with Homebrew</span>
              {"\n"}
              <span class="p">$</span> brew tap brainwires/tap{"\n"}
              <span class="p">$</span> brew install --cask brainwires/tap/qutty{"\n\n"}
              <span class="c"># Debian and Ubuntu</span>
              {"\n"}
              <span class="p">$</span> sudo apt install ./Qutty-{release.version}-x86_64.deb
            </pre>
          </Tile>
          <Tile title="layouts" bodyClass="">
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
          </Tile>
          <Tile title="claude — ~/app" dot="amber" bodyClass="mini">
            <strong>Agents need you</strong>
            An amber border when an agent waits for an answer.
          </Tile>
          <Tile title="codesign — Qutty.app" dot="green" bodyClass="mini">
            <strong>Signed and notarized</strong>
          </Tile>
        </div>
      </div>

      <section class="wrap section" aria-labelledby="see-title">
        <div class="section-head">
          <h2 id="see-title">One workspace for terminals, agents, code &amp; notebooks</h2>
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
          <h2 id="hl-title">Built for working with agents</h2>
          <p>
            Run several coding agents side by side, see at a glance which one needs you, and let
            them coordinate without copying text between windows.
          </p>
        </div>
        <ul class="highlights">
          {HIGHLIGHTS.map((h) => (
            <li key={h.href}>
              <h3>
                <Link href={h.href}>{h.title}</Link>
              </h3>
              <p>{h.body}</p>
            </li>
          ))}
        </ul>
        <p class="more">
          <Link class="button ghost" href="/features">See every feature</Link>
        </p>
      </section>
    </>
  );
}
