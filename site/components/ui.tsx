// Server-only building blocks (no "use client": they ship no JavaScript).

import type { ReactNode } from "denext";

/** A tile as the app draws it: a header strip over a body; `focused` wears the accent ring. */
export function Tile(
  { title, when, dot, focused, class: cls, bodyClass, children, id, labelledBy }: {
    title: string;
    when?: string;
    dot?: "accent" | "amber" | "green";
    focused?: boolean;
    class?: string;
    bodyClass?: string;
    children?: ReactNode;
    id?: string;
    labelledBy?: string;
  },
) {
  return (
    <section
      class={["tile", focused && "is-focused", cls].filter(Boolean).join(" ")}
      id={id}
      aria-labelledby={labelledBy}
    >
      <div class="tile-head" aria-hidden="true">
        {dot && <span class={`dot ${dot}`} />}
        <span>{title}</span>
        {when && <span class="when">{when}</span>}
      </div>
      <div class={bodyClass ?? "tile-body"}>{children}</div>
    </section>
  );
}

export interface ShotInfo {
  src: string;
  alt: string;
  caption: string;
}

/** The screenshots (site/scripts/screenshots.ts takes them, 2000x1250 WebP), prioritized by workflow impact. */
export const SHOTS = {
  cascade: {
    src: "/screenshots/cascade.webp",
    alt:
      "Qutty with five terminals in the cascade layout: the focused one on the left is largest, the others step down in size",
    caption: "Cascade tiling: the focused tile gets the most space while the rest step back.",
  },
  codingAgent: {
    src: "/screenshots/coding-agent.webp",
    alt:
      "Claude Code running inside Qutty's native Coding tile with streaming markdown, tool-call diff review, and inline approval buttons",
    caption:
      "Native Coding Agent tile: streaming answers, inline diffs, and Allow / Deny controls.",
  },
  editorScm: {
    src: "/screenshots/editor-scm.webp",
    alt:
      "Built-in VS Code-style Code Editor with syntax highlighting tiled beside Git Source Control staging and unified diffs",
    caption: "Built-in Code / Markdown / Hex Editor side-by-side with Git Source Control.",
  },
  jupyter: {
    src: "/screenshots/jupyter.webp",
    alt:
      "Native Jupyter Notebook tile with syntax-highlighted code cells, live outputs, Markdown Outline, and Variable Explorer",
    caption:
      "Native Jupyter Notebooks (.ipynb): persistent Python, Node, Denext & Deno kernels, Outline, and Variable Explorer.",
  },
  playground: {
    src: "/screenshots/playground.webp",
    alt:
      "Built-in offline Local Web Playground with HTML/CSS/JS/TS/JSX editors, live sandboxed preview, and captured console",
    caption: "Offline Local Web Playground (HTML / CSS / JS · TS · JSX) + 1-click MIT LiveCodes.",
  },
  browser: {
    src: "/screenshots/browser.webp",
    alt: "A web tile showing a local development server's dashboard beside a terminal",
    caption: "Built-in Web Browser tile beside the terminal that printed its URL.",
  },
  apiDb: {
    src: "/screenshots/api-db.webp",
    alt:
      "Built-in API Client for REST, GraphQL and WebSockets tiled beside Database Explorer for SQLite, PostgreSQL and MySQL",
    caption:
      "API Client (REST / GraphQL / WebSocket) & Database Explorer (SQLite / Postgres / MySQL).",
  },
  companion: {
    src: "/screenshots/companion.webp",
    alt:
      "The AI voice companion in the corner answering a question about the open tiles in its speech bubble",
    caption:
      "AI Voice Companion: hold a key to speak, ask about any tile, or let it drive the workspace.",
  },
  startHub: {
    src: "/screenshots/start-hub.webp",
    alt:
      "Qutty Start Hub with 1-click Workspace, SSH/VNC/RDP/RTCI Connection Managers, Dev Workbenches, and Course Starter Packs",
    caption:
      "Start Hub: 1-click launch for every tile, remote connection manager, and Course Starter Pack.",
  },
  containers: {
    src: "/screenshots/containers.webp",
    alt:
      "Built-in Containers and Listening Ports workbench showing Docker containers and active local ports",
    caption:
      "Containers & Local Listening Ports: inspect Docker/Podman containers and kill stuck ports.",
  },
  denextTests: {
    src: "/screenshots/denext-tests.webp",
    alt:
      "Built-in Denext IDE route and task explorer tiled beside Qutty's integrated visual Test Runner",
    caption: "Denext IDE workbench & integrated Test Runner with visual pass/fail and coverage.",
  },
  light: {
    src: "/screenshots/theme-light.webp",
    alt: "Qutty in the light Cloud theme with four terminals",
    caption: "Cloud — one of 32 WCAG-verified built-in themes.",
  },
  dark: {
    src: "/screenshots/theme-dark.webp",
    alt: "Qutty in the dark Plum theme with four terminals",
    caption: "Plum — live-reloading themes, custom fonts, and GLSL terminal shaders.",
  },
} satisfies Record<string, ShotInfo>;

/** A screenshot in a window frame. `eager` for the one above the fold. */
export function Shot({ shot, eager }: { shot: ShotInfo; eager?: boolean }) {
  return (
    <figure class="window">
      <img
        src={shot.src}
        alt={shot.alt}
        width={2000}
        height={1250}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        fetchpriority={eager ? "high" : undefined}
      />
      <figcaption>{shot.caption}</figcaption>
    </figure>
  );
}

/** Structured data, inlined. `json` is already escaped for a script element. */
export function JsonLd({ json }: { json: string }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
