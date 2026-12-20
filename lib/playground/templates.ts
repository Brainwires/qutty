/**
 * Pure, zero-dependency Local Web Playground engine (`lib/playground/templates.ts`):
 * - Starter templates (HTML/CSS/JS, TypeScript Canvas, Offline JSX, Denext Island, SVG/CSS Art,
 *   WebGL Shader, CS 101 Sorting Visualizer, Blank).
 * - Lightweight offline TypeScript + JSX transpiler (`transpileLightTsJsx`).
 * - Sandboxed preview `srcdoc` builder with `console.*` + runtime error postMessage bridge.
 * - Standalone single-file `.html` exporter and tile state sanitizer.
 *
 * Pure and client-safe (no Deno APIs).
 *
 * @module
 */

export type PlaygroundTab = "editor" | "livecodes";
export type PlaygroundScriptMode = "js" | "ts" | "jsx";
export type PlaygroundViewport = "full" | "desktop" | "tablet" | "mobile";
export type PlaygroundLayout = "split" | "stack" | "preview";

export interface PlaygroundConsoleEntry {
  readonly id: number;
  readonly level: "log" | "info" | "warn" | "error";
  readonly text: string;
  readonly time: string;
}

export interface PlaygroundTemplate {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly description: string;
  readonly scriptMode: PlaygroundScriptMode;
  readonly html: string;
  readonly css: string;
  readonly script: string;
}

export interface PlaygroundTile {
  tab?: PlaygroundTab;
  templateId?: string;
  title?: string;
  scriptMode?: PlaygroundScriptMode;
  html?: string;
  css?: string;
  script?: string;
  viewport?: PlaygroundViewport;
  layout?: PlaygroundLayout;
  cwd?: string;
  externalUrl?: string;
}

export interface PlaygroundEnvInfo {
  readonly denextBin?: string;
  readonly denoBin?: string;
  readonly nodeBin?: string;
  readonly npxBin?: string;
  readonly livecodesBin?: string;
  readonly servers: readonly PlaygroundRunningServer[];
  readonly checkedAt: number;
}

export interface PlaygroundRunningServer {
  readonly id: string;
  readonly url: string;
  readonly port: number;
  readonly pid?: number;
}

export const PLAYGROUND_TEMPLATES: readonly PlaygroundTemplate[] = [
  {
    id: "vanilla-counter",
    name: "HTML / CSS / JS Starter",
    category: "Web",
    description:
      "Instant interactive card with CSS variables & live console logging.",
    scriptMode: "js",
    html: `<main class="card">
  <span class="badge">Qutty Local Playground</span>
  <h1>Instant Web Prototyping</h1>
  <p>Edit HTML, CSS, or JS on the left — preview updates live 100% offline.</p>
  <div class="row">
    <button id="dec" type="button">−</button>
    <output id="count">0</output>
    <button id="inc" type="button">+</button>
  </div>
</main>`,
    css: `:root {
  color-scheme: dark;
  font-family: system-ui, -apple-system, sans-serif;
}
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: radial-gradient(circle at top, #172033, #0b101b 70%);
  color: #e6edf7;
}
.card {
  width: min(420px, 90vw);
  padding: 28px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
  text-align: center;
}
.badge {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: rgba(56, 189, 248, 0.16);
  color: #7dd3fc;
}
.row {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 16px;
  margin-top: 20px;
}
button {
  width: 44px;
  height: 44px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.4);
  background: rgba(56, 189, 248, 0.14);
  color: #e0f2fe;
  font-size: 20px;
  cursor: pointer;
}
button:hover { background: rgba(56, 189, 248, 0.28); }
output {
  min-width: 48px;
  font-size: 28px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}`,
    script: `let count = 0;
const out = document.getElementById("count");
const update = (delta) => {
  count += delta;
  out.textContent = String(count);
  console.log("Counter updated:", count);
};
document.getElementById("inc").addEventListener("click", () => update(1));
document.getElementById("dec").addEventListener("click", () => update(-1));
console.info("Playground ready — click + or −!");`,
  },
  {
    id: "ts-canvas",
    name: "TypeScript + Canvas Physics",
    category: "TypeScript",
    description:
      "60fps typed particle field with mouse gravity — zero external packages.",
    scriptMode: "ts",
    html: `<canvas id="stage"></canvas>
<div class="hud">Move pointer to attract particles</div>`,
    css: `body { margin: 0; overflow: hidden; background: #070b14; }
canvas { display: block; width: 100vw; height: 100vh; }
.hud {
  position: fixed; bottom: 14px; left: 50%; transform: translateX(-50%);
  padding: 6px 14px; border-radius: 999px; font: 12px system-ui, sans-serif;
  background: rgba(15, 23, 42, 0.78); color: #94a3b8;
  border: 1px solid rgba(148, 163, 184, 0.2);
}`,
    script: `interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  hue: number;
}

const canvas = document.getElementById("stage") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;
const pointer = { x: -999, y: -999 };
let w = 0;
let h = 0;

const resize = (): void => {
  w = canvas.width = window.innerWidth;
  h = canvas.height = window.innerHeight;
};
resize();
window.addEventListener("resize", resize);
window.addEventListener("pointermove", (e) => {
  pointer.x = e.clientX;
  pointer.y = e.clientY;
});

const particles: Particle[] = Array.from({ length: 72 }, (_, i) => ({
  x: Math.random() * w,
  y: Math.random() * h,
  vx: (Math.random() - 0.5) * 1.4,
  vy: (Math.random() - 0.5) * 1.4,
  hue: 185 + (i % 60),
}));

const tick = (): void => {
  ctx.fillStyle = "rgba(7, 11, 20, 0.22)";
  ctx.fillRect(0, 0, w, h);
  for (const p of particles) {
    const dx = pointer.x - p.x;
    const dy = pointer.y - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 180 && dist > 1) {
      p.vx += (dx / dist) * 0.14;
      p.vy += (dy / dist) * 0.14;
    }
    p.vx *= 0.985;
    p.vy *= 0.985;
    p.x = (p.x + p.vx + w) % w;
    p.y = (p.y + p.vy + h) % h;
    ctx.fillStyle = \`hsl(\${p.hue} 90% 65%)\`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  requestAnimationFrame(tick);
};
tick();
console.log("Spawned", particles.length, "typed particles");`,
  },
  {
    id: "jsx-component",
    name: "Offline JSX Component",
    category: "JSX / UI",
    description:
      "Zero-CDN declarative JSX todo & filter app using Qutty's offline JSX runtime.",
    scriptMode: "jsx",
    html: `<div id="app"></div>`,
    css: `body {
  margin: 0; padding: 24px; min-height: 100vh; box-sizing: border-box;
  background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif;
}
.panel {
  max-width: 460px; margin: 0 auto; padding: 20px; border-radius: 14px;
  background: #161b22; border: 1px solid #30363d;
}
h2 { margin: 0 0 12px; font-size: 18px; }
.add { display: flex; gap: 8px; margin-bottom: 14px; }
input {
  flex: 1; padding: 8px 10px; border-radius: 8px; border: 1px solid #30363d;
  background: #0d1117; color: #e6edf3;
}
button {
  padding: 8px 12px; border-radius: 8px; border: 1px solid #388bfd;
  background: rgba(56, 139, 253, 0.18); color: #79c0ff; cursor: pointer;
}
ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; }
li {
  display: flex; align-items: center; justify-content: space-between;
  padding: 8px 10px; border-radius: 8px; background: #0d1117;
}
li.done span { text-decoration: line-through; opacity: 0.55; }`,
    script: `const state = {
  items: [
    { id: 1, text: "Build offline JSX playground", done: true },
    { id: 2, text: "Promote prototype to Denext app", done: false },
  ],
  draft: "",
};

function render() {
  const root = document.getElementById("app");
  const add = () => {
    const t = state.draft.trim();
    if (!t) return;
    state.items.push({ id: Date.now(), text: t, done: false });
    state.draft = "";
    console.log("Added item:", t);
    render();
  };
  const toggle = (id) => {
    state.items = state.items.map((x) => x.id === id ? { ...x, done: !x.done } : x);
    render();
  };
  const tree = (
    <section class="panel">
      <h2>Offline JSX Tasks ({state.items.filter((i) => !i.done).length} left)</h2>
      <div class="add">
        <input
          placeholder="Add a task…"
          value={state.draft}
          onInput={(e) => { state.draft = e.target.value; }}
          onKeyDown={(e) => { if (e.key === "Enter") add(); }}
        />
        <button type="button" onClick={add}>Add</button>
      </div>
      <ul>
        {state.items.map((item) => (
          <li class={item.done ? "done" : ""}>
            <span onClick={() => toggle(item.id)}>{item.text}</span>
            <button type="button" onClick={() => toggle(item.id)}>
              {item.done ? "Undo" : "Done"}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
  root.replaceChildren(tree);
}

render();`,
  },
  {
    id: "cs101-dom-lab",
    name: "CS 101 Sorting Visualizer",
    category: "Education",
    description:
      "Interactive Bubble & Insertion Sort bar visualizer for algorithms labs.",
    scriptMode: "js",
    html: `<div class="wrap">
  <header>
    <h2>Sorting Visualizer</h2>
    <div class="btns">
      <button id="shuffle" type="button">Shuffle</button>
      <button id="bubble" type="button">Bubble Sort</button>
      <button id="insertion" type="button">Insertion Sort</button>
    </div>
  </header>
  <div id="bars" class="bars"></div>
  <p id="stats" class="stats">Comparisons: 0 · Swaps: 0</p>
</div>`,
    css: `body {
  margin: 0; padding: 20px; background: #0b1220; color: #e2e8f0;
  font-family: system-ui, sans-serif;
}
.wrap { max-width: 680px; margin: 0 auto; }
header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
h2 { margin: 0; font-size: 18px; }
.btns { display: flex; gap: 8px; }
button {
  padding: 6px 12px; border-radius: 8px; border: 1px solid #334155;
  background: #1e293b; color: #f8fafc; cursor: pointer;
}
button:hover { border-color: #38bdf8; }
.bars {
  height: 240px; display: flex; align-items: flex-end; gap: 4px;
  margin: 18px 0 10px; padding: 12px; border-radius: 12px;
  background: #111827; border: 1px solid #1f2937;
}
.bar {
  flex: 1; border-radius: 4px 4px 0 0; background: #38bdf8;
  transition: height 80ms ease, background-color 80ms ease;
}
.bar.active { background: #f59e0b; }
.bar.sorted { background: #22c55e; }
.stats { margin: 0; font-size: 13px; color: #94a3b8; }`,
    script: `const barsEl = document.getElementById("bars");
const statsEl = document.getElementById("stats");
let arr = [];
let runId = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function draw(active = [], sortedFrom = arr.length) {
  barsEl.innerHTML = arr.map((v, i) => {
    const cls = active.includes(i) ? "bar active" : i >= sortedFrom ? "bar sorted" : "bar";
    return \`<div class="\${cls}" style="height:\${v}%"></div>\`;
  }).join("");
}

function shuffle() {
  runId++;
  arr = Array.from({ length: 24 }, () => 12 + Math.floor(Math.random() * 86));
  statsEl.textContent = "Comparisons: 0 · Swaps: 0";
  draw();
}

async function bubbleSort() {
  const id = ++runId;
  let cmp = 0, swp = 0;
  for (let i = 0; i < arr.length; i++) {
    for (let j = 0; j < arr.length - i - 1; j++) {
      if (id !== runId) return;
      cmp++;
      if (arr[j] > arr[j + 1]) {
        [arr[j], arr[j + 1]] = [arr[j + 1], arr[j]];
        swp++;
      }
      statsEl.textContent = \`Comparisons: \${cmp} · Swaps: \${swp}\`;
      draw([j, j + 1], arr.length - i);
      await sleep(24);
    }
  }
  draw([], 0);
  console.log("Bubble sort finished:", { comparisons: cmp, swaps: swp });
}

async function insertionSort() {
  const id = ++runId;
  let cmp = 0, swp = 0;
  for (let i = 1; i < arr.length; i++) {
    let j = i;
    while (j > 0 && arr[j - 1] > arr[j]) {
      if (id !== runId) return;
      cmp++;
      [arr[j - 1], arr[j]] = [arr[j], arr[j - 1]];
      swp++;
      statsEl.textContent = \`Comparisons: \${cmp} · Swaps: \${swp}\`;
      draw([j - 1, j], arr.length);
      await sleep(24);
      j--;
    }
    cmp++;
  }
  draw([], 0);
  console.log("Insertion sort finished:", { comparisons: cmp, swaps: swp });
}

document.getElementById("shuffle").onclick = shuffle;
document.getElementById("bubble").onclick = bubbleSort;
document.getElementById("insertion").onclick = insertionSort;
shuffle();`,
  },
  {
    id: "webgl-shader",
    name: "WebGL Fragment Shader",
    category: "Graphics",
    description:
      "Real-time GPU fragment shader sandbox (Shadertoy-style uniforms).",
    scriptMode: "js",
    html: `<canvas id="gl"></canvas>`,
    css: `body { margin: 0; overflow: hidden; background: #000; }
canvas { display: block; width: 100vw; height: 100vh; }`,
    script: `const canvas = document.getElementById("gl");
const gl = canvas.getContext("webgl");
const vs = "attribute vec2 p; void main(){ gl_Position = vec4(p,0.0,1.0); }";
const fs = \`precision highp float;
uniform vec2 u_res;
uniform float u_time;
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float d = length(uv);
  float w = sin(d * 14.0 - u_time * 3.0) * 0.5 + 0.5;
  vec3 col = 0.5 + 0.5 * cos(u_time + uv.xyx * 3.0 + vec3(0.0, 2.0, 4.0));
  gl_FragColor = vec4(col * (0.35 + 0.65 * w), 1.0);
}\`;
const compile = (type, src) => {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
};
const prog = gl.createProgram();
gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
gl.linkProgram(prog);
gl.useProgram(prog);
const buf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
const loc = gl.getAttribLocation(prog, "p");
gl.enableVertexAttribArray(loc);
gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
const uRes = gl.getUniformLocation(prog, "u_res");
const uTime = gl.getUniformLocation(prog, "u_time");
const draw = (t) => {
  canvas.width = innerWidth; canvas.height = innerHeight;
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.uniform2f(uRes, canvas.width, canvas.height);
  gl.uniform1f(uTime, t * 0.001);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  requestAnimationFrame(draw);
};
requestAnimationFrame(draw);`,
  },
  {
    id: "svg-css-art",
    name: "CSS Grid & Animated SVG",
    category: "CSS / Design",
    description:
      "Responsive glassmorphism dashboard cards & animated SVG sparkline.",
    scriptMode: "js",
    html: `<section class="grid">
  <article class="metric">
    <span>Latency</span><strong>14 ms</strong>
    <svg viewBox="0 0 120 36"><polyline fill="none" stroke="#38bdf8" stroke-width="2.5" points="2,28 24,20 46,24 68,12 90,15 118,6"/></svg>
  </article>
  <article class="metric">
    <span>Throughput</span><strong>4.8k/s</strong>
    <svg viewBox="0 0 120 36"><polyline fill="none" stroke="#4ade80" stroke-width="2.5" points="2,30 24,26 46,18 68,20 90,10 118,4"/></svg>
  </article>
  <article class="metric">
    <span>Error Rate</span><strong>0.02%</strong>
    <svg viewBox="0 0 120 36"><polyline fill="none" stroke="#c084fc" stroke-width="2.5" points="2,12 24,18 46,16 68,24 90,26 118,30"/></svg>
  </article>
</section>`,
    css: `body {
  margin: 0; padding: 28px; min-height: 100vh; box-sizing: border-box;
  background: #090d16; color: #f1f5f9; font-family: system-ui, sans-serif;
  display: grid; place-items: center;
}
.grid {
  width: min(720px, 100%); display: grid; gap: 14px;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
}
.metric {
  padding: 18px; border-radius: 14px; display: grid; gap: 8px;
  background: linear-gradient(145deg, rgba(255,255,255,0.06), rgba(255,255,255,0.02));
  border: 1px solid rgba(255,255,255,0.1);
}
.metric span { font-size: 12px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.06em; }
.metric strong { font-size: 28px; }
svg { width: 100%; height: 36px; overflow: visible; }
polyline { stroke-dasharray: 200; stroke-dashoffset: 200; animation: draw 1.1s ease forwards; }
@keyframes draw { to { stroke-dashoffset: 0; } }`,
    script:
      `console.log("Rendered", document.querySelectorAll(".metric").length, "metric cards");`,
  },
  {
    id: "blank",
    name: "Blank Playground",
    category: "Minimal",
    description: "Clean empty HTML, CSS, and JavaScript canvas.",
    scriptMode: "js",
    html: `<h1>Hello Qutty</h1>`,
    css:
      `body { font-family: system-ui, sans-serif; padding: 24px; background: #0f172a; color: #e2e8f0; }`,
    script: `console.log("Hello from Blank Playground");`,
  },
];

export function playgroundTemplateById(
  id: string | undefined,
): PlaygroundTemplate {
  return PLAYGROUND_TEMPLATES.find((t) => t.id === id) ??
    PLAYGROUND_TEMPLATES[0];
}

export function sanitizePlaygroundTile(
  raw: unknown,
): PlaygroundTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const tab: PlaygroundTab | undefined =
    r.tab === "editor" || r.tab === "livecodes" ? r.tab : undefined;
  const scriptMode: PlaygroundScriptMode | undefined =
    r.scriptMode === "js" || r.scriptMode === "ts" || r.scriptMode === "jsx"
      ? r.scriptMode
      : undefined;
  const viewport: PlaygroundViewport | undefined = r.viewport === "full" ||
      r.viewport === "desktop" || r.viewport === "tablet" ||
      r.viewport === "mobile"
    ? r.viewport
    : undefined;
  const layout: PlaygroundLayout | undefined =
    r.layout === "split" || r.layout === "stack" || r.layout === "preview"
      ? r.layout
      : undefined;
  const str = (v: unknown, max = 200_000): string | undefined =>
    typeof v === "string" ? v.replace(/\0/g, "").slice(0, max) : undefined;
  const rawUrl = str(r.externalUrl, 1024)?.trim();
  const externalUrl = rawUrl && /^https?:\/\//i.test(rawUrl)
    ? rawUrl
    : undefined;
  return {
    ...(tab ? { tab } : {}),
    ...(str(r.templateId, 64) ? { templateId: str(r.templateId, 64) } : {}),
    ...(str(r.title, 120) ? { title: str(r.title, 120) } : {}),
    ...(scriptMode ? { scriptMode } : {}),
    ...(r.html !== undefined ? { html: str(r.html) ?? "" } : {}),
    ...(r.css !== undefined ? { css: str(r.css) ?? "" } : {}),
    ...(r.script !== undefined ? { script: str(r.script) ?? "" } : {}),
    ...(viewport ? { viewport } : {}),
    ...(layout ? { layout } : {}),
    ...(str(r.cwd, 1024) ? { cwd: str(r.cwd, 1024) } : {}),
    ...(externalUrl ? { externalUrl } : {}),
  };
}

export function playgroundTitle(tile: PlaygroundTile): string {
  if (tile.title?.trim()) return `Playground — ${tile.title.trim()}`;
  if (tile.tab === "livecodes") return "Playground — LiveCodes";
  if (tile.templateId) {
    const tpl = PLAYGROUND_TEMPLATES.find((t) => t.id === tile.templateId);
    if (tpl) return `Playground — ${tpl.name}`;
  }
  return "Playground";
}

// ---------------------------------------------------------------------------------------------
// Lightweight Offline TypeScript + JSX Transpiler (zero external CDN or npm deps)
// ---------------------------------------------------------------------------------------------

function stripSimpleTsTypes(src: string): string {
  // Remove standalone `interface Foo { ... }` blocks (single- or multi-line) and `type Foo = ...;` aliases.
  let out = src
    .replace(
      /^(?:\s*export\s+)?interface\s+[A-Za-z_$][\w$]*(?:\s+extends\s+[^{]+)?\s*\{[^}]*\}\s*$/gm,
      "",
    )
    .replace(
      /^(?:\s*export\s+)?type\s+[A-Za-z_$][\w$]*\s*=\s*[^;]+;\s*$/gm,
      "",
    );
  // Strip `as Type` assertions (e.g. `as HTMLCanvasElement`, `as const`, `as unknown as Foo`).
  out = out.replace(/\s+as\s+[A-Za-z_$][\w$<>[\]|&\s.]*(?=[;,\)\]\n}])/g, "");
  // Strip non-null assertions right after `)` or identifier (`getContext("2d")!`).
  out = out.replace(/([)\]\w$])!(?=\s*[.;,)\]\n])/g, "$1");
  // Strip variable type annotations (`const particles: Particle[] =`).
  out = out.replace(
    /\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*[A-Za-z_$][\w$<>[\]|&.,\s]*?(?=\s*=)/g,
    "$1 $2",
  );
  // Strip arrow / function return types (`): void =>`, `): number {`).
  out = out.replace(
    /\)\s*:\s*[A-Za-z_$][\w$<>[\]|&.,\s]*?(?=\s*(?:=>|\{))/g,
    ")",
  );
  // Strip typed parameters inside simple parens (`(x: number, y: string)`).
  out = out.replace(
    /([(,]\s*[A-Za-z_$][\w$]*)\??\s*:\s*[A-Za-z_$][\w$<>[\]|&.,\s]*?(?=\s*[,)=])/g,
    "$1",
  );
  return out;
}

interface JsxParseResult {
  code: string;
  next: number;
}

function readBalancedBraces(
  src: string,
  openIdx: number,
): { inner: string; next: number } {
  let depth = 1;
  let i = openIdx + 1;
  let quote: string | null = null;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\" && i + 1 < src.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
    } else {
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    i++;
  }
  return {
    inner: src.slice(openIdx + 1, Math.max(openIdx + 1, i - 1)),
    next: i,
  };
}

function parseJsxElement(src: string, start: number): JsxParseResult | null {
  if (src[start] !== "<") return null;
  let i = start + 1;
  // Fragment `<>...</>`
  let tag = "";
  const isFragment = src[i] === ">";
  if (!isFragment) {
    if (!/[A-Za-z_$]/.test(src[i] ?? "")) return null;
    const tagStart = i;
    while (i < src.length && /[A-Za-z0-9_$.-]/.test(src[i])) i++;
    tag = src.slice(tagStart, i);
  }

  // Parse attributes
  const attrs: string[] = [];
  if (!isFragment) {
    while (i < src.length) {
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src[i] === ">" || (src[i] === "/" && src[i + 1] === ">")) break;
      const nameStart = i;
      while (i < src.length && /[A-Za-z0-9_$-]/.test(src[i])) i++;
      const attrName = src.slice(nameStart, i);
      if (!attrName) return null;
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src[i] === "=") {
        i++;
        while (i < src.length && /\s/.test(src[i])) i++;
        if (src[i] === '"' || src[i] === "'") {
          const q = src[i++];
          const vStart = i;
          while (i < src.length && src[i] !== q) i++;
          const val = src.slice(vStart, i);
          i++;
          attrs.push(`${JSON.stringify(attrName)}: ${JSON.stringify(val)}`);
        } else if (src[i] === "{") {
          const b = readBalancedBraces(src, i);
          i = b.next;
          attrs.push(`${JSON.stringify(attrName)}: (${transformJsx(b.inner)})`);
        } else {
          return null;
        }
      } else {
        attrs.push(`${JSON.stringify(attrName)}: true`);
      }
    }
  }

  const tagExpr = isFragment
    ? "__Frag"
    : /^[A-Z]/.test(tag)
    ? tag
    : JSON.stringify(tag);
  const propsExpr = attrs.length > 0 ? `{ ${attrs.join(", ")} }` : "null";

  // Self-closing `<Tag ... />`
  if (src[i] === "/" && src[i + 1] === ">") {
    return { code: `__h(${tagExpr}, ${propsExpr})`, next: i + 2 };
  }
  if (src[i] !== ">") return null;
  i++;

  // Parse children until `</tag>` or `</>`
  const closeToken = isFragment ? "</>" : `</${tag}>`;
  const children: string[] = [];
  let textBuf = "";
  const flushText = () => {
    const cleaned = textBuf.replace(/\s*\n\s*/g, " ");
    if (cleaned.trim()) children.push(JSON.stringify(cleaned));
    textBuf = "";
  };

  while (i < src.length) {
    if (src.startsWith(closeToken, i)) {
      flushText();
      i += closeToken.length;
      const args = [tagExpr, propsExpr, ...children].join(", ");
      return { code: `__h(${args})`, next: i };
    }
    if (src[i] === "{") {
      flushText();
      const b = readBalancedBraces(src, i);
      i = b.next;
      if (b.inner.trim()) children.push(`(${transformJsx(b.inner)})`);
      continue;
    }
    if (src[i] === "<" && src[i + 1] !== "/") {
      flushText();
      const nested = parseJsxElement(src, i);
      if (nested) {
        children.push(nested.code);
        i = nested.next;
        continue;
      }
    }
    textBuf += src[i];
    i++;
  }
  return null;
}

function transformJsx(src: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const ch = src[i];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += src[++i];
      } else if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      const end = nl < 0 ? src.length : nl;
      out += src.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === "<") {
      // Heuristic: JSX starts after `(`, `=`, `,`, `:`, `[`, `?`, `return`, `=>`, or start of line.
      const prev = out.trimEnd();
      const prevChar = prev[prev.length - 1] ?? "";
      const looksJsxPos = !prev || "(=,:?[>&|!;{".includes(prevChar) ||
        /\breturn$/.test(prev);
      if (looksJsxPos) {
        const parsed = parseJsxElement(src, i);
        if (parsed) {
          out += parsed.code;
          i = parsed.next;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Lightweight offline transpiler for JS / TS / JSX playground scripts.
 * Keeps zero runtime dependencies so previews stay instant & 100% offline.
 */
export function transpileLightTsJsx(
  code: string,
  mode: PlaygroundScriptMode,
): string {
  if (mode === "js") return code;
  const stripped = stripSimpleTsTypes(code);
  return mode === "jsx" ? transformJsx(stripped) : stripped;
}

const OFFLINE_JSX_RUNTIME = `
function __Frag(props, ...children) {
  const f = document.createDocumentFragment();
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    f.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return f;
}
function __h(tag, props, ...children) {
  if (typeof tag === "function") return tag(Object.assign({}, props, { children }), ...children);
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "className") el.setAttribute("class", String(v));
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "value" && "value" in el) el.value = String(v);
      else if (k === "checked" && "checked" in el) el.checked = Boolean(v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
`;

function escapeScriptTag(js: string): string {
  return js.replace(/<\/script/gi, "<\\/script");
}

/** Build the sandboxed live preview HTML `srcdoc` with console + error + REPL postMessage bridge. */
export function buildPreviewSrcdoc(opts: {
  channelId: string;
  html: string;
  css: string;
  compiledJs: string;
  includeJsxRuntime?: boolean;
}): string {
  const ch = JSON.stringify(opts.channelId);
  const bridge = `
(function() {
  const CH = ${ch};
  const fmt = (a) => a.map((x) => {
    if (typeof x === "string") return x;
    if (x instanceof Error) return x.stack || x.message;
    try { return JSON.stringify(x, null, 2); } catch { return String(x); }
  }).join(" ");
  const send = (type, level, text) => {
    try { parent.postMessage({ __quttyPlayground: CH, type, level, text }, "*"); } catch {}
  };
  for (const lvl of ["log", "info", "warn", "error"]) {
    const orig = console[lvl].bind(console);
    console[lvl] = (...args) => { orig(...args); send("console", lvl, fmt(args)); };
  }
  window.addEventListener("error", (e) => {
    send("console", "error", (e.error && e.error.stack) || e.message || "Runtime error");
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    send("console", "error", "Unhandled rejection: " + ((r && r.stack) || String(r)));
  });
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || d.__quttyPlaygroundEval !== CH || typeof d.code !== "string") return;
    try {
      const res = (0, eval)(d.code);
      send("console", "info", "← " + fmt([res]));
    } catch (err) {
      send("console", "error", (err && err.stack) || String(err));
    }
  });
})();
`;
  const userCode = escapeScriptTag(
    `${opts.includeJsxRuntime ? OFFLINE_JSX_RUNTIME : ""}\n${opts.compiledJs}`,
  );
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>${opts.css.replace(/<\/style/gi, "<\\/style")}</style>
<script>${escapeScriptTag(bridge)}</script>
</head>
<body>
${opts.html}
<script>
try {
${userCode}
} catch (err) {
  console.error(err);
}
</script>
</body>
</html>`;
}

/** Export a clean, standalone single-file `.html` artifact (without preview bridge code). */
export function exportStandaloneHtml(opts: {
  title: string;
  html: string;
  css: string;
  compiledJs: string;
  includeJsxRuntime?: boolean;
}): string {
  const safeTitle = opts.title
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const js = escapeScriptTag(
    `${opts.includeJsxRuntime ? OFFLINE_JSX_RUNTIME : ""}\n${opts.compiledJs}`,
  );
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
${opts.css.replace(/<\/style/gi, "<\\/style")}
  </style>
</head>
<body>
${opts.html}
  <script>
${js}
  </script>
</body>
</html>
`;
}
