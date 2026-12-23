/**
 * Native Jupyter Notebook (`nbformat` v4) parser, serializer, output stripper,
 * Jupyter server/kernelspec discovery parsers, SSH GPU tunnel builder, and
 * semantic `.ipynb` cell-diff utilities.
 *
 * Pure and client-safe (no Deno APIs).
 *
 * @module
 */

import type { DiffFile } from "../scm/types.ts";

export type JupyterTab = "notebook" | "servers" | "ssh";
export type NotebookCellType = "code" | "markdown" | "raw";

export interface NotebookOutput {
  readonly output_type: "stream" | "execute_result" | "display_data" | "error";
  readonly name?: string;
  readonly text?: string;
  readonly execution_count?: number | null;
  readonly data?: Readonly<Record<string, string>>;
  readonly ename?: string;
  readonly evalue?: string;
  readonly traceback?: readonly string[];
}

export interface NotebookCell {
  readonly id: string;
  readonly cell_type: NotebookCellType;
  readonly source: string;
  readonly execution_count: number | null;
  readonly outputs: readonly NotebookOutput[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface NotebookDoc {
  readonly nbformat: number;
  readonly nbformat_minor: number;
  readonly kernelName: string;
  readonly kernelDisplayName: string;
  readonly language: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly cells: readonly NotebookCell[];
}

export interface JupyterKernelSpec {
  readonly name: string;
  readonly displayName: string;
  readonly language: string;
  readonly resourceDir?: string;
}

export interface JupyterRunningServer {
  readonly id?: string;
  readonly url: string;
  readonly port: number;
  readonly rootDir: string;
  readonly pid?: number;
  readonly managed?: boolean;
}

export interface JupyterDiscovery {
  readonly jupyterBin?: string;
  readonly pythonBin?: string;
  readonly nodeBin?: string;
  readonly denextBin?: string;
  readonly denoBin?: string;
  readonly uvBin?: string;
  readonly kernels: readonly JupyterKernelSpec[];
  readonly servers: readonly JupyterRunningServer[];
  readonly notebooks: readonly string[];
  readonly cwd: string;
  readonly checkedAt: number;
}

export interface JupyterVariable {
  readonly name: string;
  readonly type: string;
  readonly value: string;
  readonly shape?: string;
}

export interface JupyterCompletionResult {
  readonly matches: readonly string[];
  readonly replaceStart: number;
}

export interface NotebookTocItem {
  readonly cellId: string;
  readonly cellIndex: number;
  readonly level: number;
  readonly text: string;
}

export interface JupyterExecuteResult {
  readonly ok: boolean;
  readonly executionCount: number;
  readonly durationMs: number;
  readonly outputs: readonly NotebookOutput[];
  readonly variables?: readonly JupyterVariable[];
  readonly error?: string;
}

export interface JupyterTile {
  tab?: JupyterTab;
  notebookPath?: string;
  cwd?: string;
  hubUrl?: string;
  sshHost?: string;
  remotePort?: number;
  localPort?: number;
}

export function sanitizeJupyterTile(raw: unknown): JupyterTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const tab: JupyterTab | undefined =
    r.tab === "notebook" || r.tab === "servers" || r.tab === "ssh"
      ? r.tab
      : undefined;
  const cleanStr = (v: unknown, max = 512): string | undefined => {
    if (typeof v !== "string") return undefined;
    const s = v.replace(/\0/g, "").trim();
    return s ? s.slice(0, max) : undefined;
  };
  const notebookPath = cleanStr(r.notebookPath);
  const cwd = cleanStr(r.cwd);
  const rawHub = cleanStr(r.hubUrl, 1024);
  const hubUrl = rawHub && /^https?:\/\//i.test(rawHub) ? rawHub : undefined;
  const sshHost = cleanStr(r.sshHost, 200);
  const remotePort = typeof r.remotePort === "number" &&
      Number.isInteger(r.remotePort) && r.remotePort >= 1024 &&
      r.remotePort <= 65535
    ? r.remotePort
    : undefined;
  const localPort = typeof r.localPort === "number" &&
      Number.isInteger(r.localPort) && r.localPort >= 1024 &&
      r.localPort <= 65535
    ? r.localPort
    : undefined;
  return {
    ...(tab ? { tab } : {}),
    ...(notebookPath ? { notebookPath } : {}),
    ...(cwd ? { cwd } : {}),
    ...(hubUrl ? { hubUrl } : {}),
    ...(sshHost ? { sshHost } : {}),
    ...(remotePort ? { remotePort } : {}),
    ...(localPort ? { localPort } : {}),
  };
}

export function jupyterTitle(tile: JupyterTile): string {
  if (tile.notebookPath) {
    const base = tile.notebookPath.replace(/\\/g, "/").split("/").pop();
    if (base) return `Jupyter — ${base}`;
  }
  if (tile.tab === "ssh" && tile.sshHost) {
    return `Jupyter SSH — ${tile.sshHost}`;
  }
  if (tile.tab === "servers") return "JupyterLab & Hub";
  return "Jupyter";
}

function joinSource(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw.filter((x): x is string => typeof x === "string").join("");
  }
  return "";
}

function splitSourceLines(src: string): string[] {
  if (!src) return [];
  const parts = src.split("\n");
  return parts.map((line, i) => (i < parts.length - 1 ? `${line}\n` : line));
}

function sanitizeOutputData(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [mime, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof val === "string") out[mime] = val;
    else if (Array.isArray(val)) out[mime] = joinSource(val);
    else if (val && typeof val === "object") {
      try {
        out[mime] = JSON.stringify(val, null, 2);
      } catch { /* skip circular */ }
    }
  }
  return out;
}

function sanitizeOutput(raw: unknown): NotebookOutput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const t = o.output_type;
  if (t === "stream") {
    return {
      output_type: "stream",
      name: o.name === "stderr" ? "stderr" : "stdout",
      text: joinSource(o.text),
    };
  }
  if (t === "execute_result" || t === "display_data") {
    return {
      output_type: t,
      ...(typeof o.execution_count === "number"
        ? { execution_count: o.execution_count }
        : {}),
      data: sanitizeOutputData(o.data),
    };
  }
  if (t === "error") {
    const tb = Array.isArray(o.traceback)
      ? o.traceback.filter((x): x is string => typeof x === "string")
      : [];
    return {
      output_type: "error",
      ename: typeof o.ename === "string" ? o.ename : "Error",
      evalue: typeof o.evalue === "string" ? o.evalue : "",
      traceback: tb,
    };
  }
  return null;
}

/** Parse raw `.ipynb` JSON into a normalized {@linkcode NotebookDoc}. */
export function parseNotebook(
  raw: string,
): { ok: true; doc: NotebookDoc } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return {
      ok: false,
      error: `Invalid .ipynb JSON: ${
        e instanceof Error ? e.message : String(e)
      }`,
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Notebook root must be a JSON object." };
  }
  const obj = parsed as Record<string, unknown>;
  const meta = (obj.metadata && typeof obj.metadata === "object" &&
      !Array.isArray(obj.metadata))
    ? (obj.metadata as Record<string, unknown>)
    : {};
  const ks = (meta.kernelspec && typeof meta.kernelspec === "object")
    ? (meta.kernelspec as Record<string, unknown>)
    : {};
  const li = (meta.language_info && typeof meta.language_info === "object")
    ? (meta.language_info as Record<string, unknown>)
    : {};

  const kernelName = typeof ks.name === "string" && ks.name.trim()
    ? ks.name.trim()
    : "python3";
  const kernelDisplayName =
    typeof ks.display_name === "string" && ks.display_name.trim()
      ? ks.display_name.trim()
      : kernelName === "python3"
      ? "Python 3"
      : kernelName;
  const language = typeof ks.language === "string" && ks.language.trim()
    ? ks.language.trim().toLowerCase()
    : typeof li.name === "string" && li.name.trim()
    ? li.name.trim().toLowerCase()
    : "python";

  const rawCells = Array.isArray(obj.cells) ? obj.cells : [];
  const cells: NotebookCell[] = [];
  for (let i = 0; i < rawCells.length; i++) {
    const c = rawCells[i];
    if (!c || typeof c !== "object" || Array.isArray(c)) continue;
    const co = c as Record<string, unknown>;
    const cellType: NotebookCellType =
      co.cell_type === "markdown" || co.cell_type === "raw"
        ? co.cell_type
        : "code";
    const id = typeof co.id === "string" && co.id.trim()
      ? co.id.trim()
      : `cell-${i + 1}`;
    const outputs = cellType === "code" && Array.isArray(co.outputs)
      ? co.outputs.map(sanitizeOutput).filter((x): x is NotebookOutput =>
        x !== null
      )
      : [];
    const execution_count = cellType === "code" &&
        typeof co.execution_count === "number"
      ? co.execution_count
      : null;
    const cellMeta = (co.metadata && typeof co.metadata === "object" &&
        !Array.isArray(co.metadata))
      ? (co.metadata as Record<string, unknown>)
      : {};
    cells.push({
      id,
      cell_type: cellType,
      source: joinSource(co.source),
      execution_count,
      outputs,
      metadata: cellMeta,
    });
  }

  return {
    ok: true,
    doc: {
      nbformat: typeof obj.nbformat === "number" ? obj.nbformat : 4,
      nbformat_minor: typeof obj.nbformat_minor === "number"
        ? obj.nbformat_minor
        : 5,
      kernelName,
      kernelDisplayName,
      language,
      metadata: meta,
      cells,
    },
  };
}

/** Serialize a {@linkcode NotebookDoc} back into canonical `nbformat` v4 JSON. */
export function serializeNotebook(doc: NotebookDoc): string {
  const payload = {
    cells: doc.cells.map((c) => {
      const base = {
        cell_type: c.cell_type,
        id: c.id,
        metadata: c.metadata,
        source: splitSourceLines(c.source),
      };
      if (c.cell_type !== "code") return base;
      return {
        ...base,
        execution_count: c.execution_count,
        outputs: c.outputs.map((o) => {
          if (o.output_type === "stream") {
            return {
              output_type: "stream",
              name: o.name ?? "stdout",
              text: splitSourceLines(o.text ?? ""),
            };
          }
          if (o.output_type === "error") {
            return {
              output_type: "error",
              ename: o.ename ?? "Error",
              evalue: o.evalue ?? "",
              traceback: [...(o.traceback ?? [])],
            };
          }
          const data: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(o.data ?? {})) {
            data[k] = k.startsWith("image/") ? v : splitSourceLines(v);
          }
          return {
            output_type: o.output_type,
            ...(o.output_type === "execute_result"
              ? { execution_count: o.execution_count ?? c.execution_count }
              : {}),
            data,
            metadata: {},
          };
        }),
      };
    }),
    metadata: {
      ...doc.metadata,
      kernelspec: {
        display_name: doc.kernelDisplayName,
        language: doc.language,
        name: doc.kernelName,
      },
      language_info: {
        name: doc.language,
      },
    },
    nbformat: doc.nbformat || 4,
    nbformat_minor: doc.nbformat_minor || 5,
  };
  return `${JSON.stringify(payload, null, 1)}\n`;
}

/** Create a clean empty notebook ready for interactive coding. */
export function createEmptyNotebook(
  kernelName = "python3",
  kernelDisplayName = "Python 3",
  language = "python",
): NotebookDoc {
  return {
    nbformat: 4,
    nbformat_minor: 5,
    kernelName,
    kernelDisplayName,
    language,
    metadata: {},
    cells: [
      {
        id: "cell-intro",
        cell_type: "markdown",
        source:
          "# New Notebook\n\nEdit Markdown or press **Shift+Enter** on a code cell to run.",
        execution_count: null,
        outputs: [],
        metadata: {},
      },
      {
        id: "cell-1",
        cell_type: "code",
        source: language === "python"
          ? 'print("Hello from Qutty + Jupyter!")'
          : 'console.log("Hello from Qutty + Jupyter!");',
        execution_count: null,
        outputs: [],
        metadata: {},
      },
    ],
  };
}

/** Strip all outputs and execution counts from code cells for clean Git commits. */
export function stripNotebookOutputs(doc: NotebookDoc): NotebookDoc {
  return {
    ...doc,
    cells: doc.cells.map((c) =>
      c.cell_type === "code" ? { ...c, execution_count: null, outputs: [] } : c
    ),
  };
}

/** Export a notebook's cells as a clean runnable script (`.py` / `.ts` / `.r`). */
export function notebookToScript(doc: NotebookDoc): string {
  const comment = doc.language === "javascript" || doc.language === "typescript"
    ? "//"
    : "#";
  const blocks: string[] = [];
  for (const c of doc.cells) {
    if (c.cell_type === "markdown") {
      blocks.push(
        `${comment} %% [markdown]\n${
          c.source.split("\n").map((l) => `${comment} ${l}`).join("\n")
        }`,
      );
    } else if (c.cell_type === "code") {
      blocks.push(`${comment} %%\n${c.source}`);
    }
  }
  return `${blocks.join("\n\n")}\n`;
}

// ---- Jupyter CLI discovery parsers -----------------------------------------------------------

/** Parse `jupyter kernelspec list --json` output into {@linkcode JupyterKernelSpec} entries. */
export function parseKernelspecList(jsonText: string): JupyterKernelSpec[] {
  try {
    const parsed = JSON.parse(jsonText) as {
      kernelspecs?: Record<
        string,
        {
          resource_dir?: string;
          spec?: { display_name?: string; language?: string };
        }
      >;
    };
    const map = parsed?.kernelspecs;
    if (!map || typeof map !== "object") return [];
    const out: JupyterKernelSpec[] = [];
    for (const [name, entry] of Object.entries(map)) {
      if (!entry || typeof entry !== "object") continue;
      out.push({
        name,
        displayName: entry.spec?.display_name?.trim() || name,
        language: entry.spec?.language?.trim().toLowerCase() || "python",
        ...(entry.resource_dir ? { resourceDir: entry.resource_dir } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Parse `jupyter server list --jsonlist` (NDJSON or text fallback) into running server records. */
export function parseJupyterServerList(output: string): JupyterRunningServer[] {
  const out: JupyterRunningServer[] = [];
  const seen = new Set<string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("{")) {
      try {
        const o = JSON.parse(line) as Record<string, unknown>;
        const baseUrl = typeof o.url === "string" ? o.url : "";
        const token = typeof o.token === "string" ? o.token : "";
        const port = typeof o.port === "number" ? o.port : 8888;
        const rootDir = typeof o.root_dir === "string"
          ? o.root_dir
          : typeof o.notebook_dir === "string"
          ? o.notebook_dir
          : "";
        if (baseUrl) {
          const fullUrl = token && !baseUrl.includes("token=")
            ? `${baseUrl.replace(/\/+$/, "")}/lab?token=${
              encodeURIComponent(token)
            }`
            : baseUrl;
          if (!seen.has(fullUrl)) {
            seen.add(fullUrl);
            out.push({
              url: fullUrl,
              port,
              rootDir,
              ...(typeof o.pid === "number" ? { pid: o.pid } : {}),
            });
          }
        }
        continue;
      } catch { /* fall through to text regex */ }
    }
    const m = /^(https?:\/\/[^\s]+)\s*::\s*(.+)$/.exec(line);
    if (m) {
      const url = m[1];
      const rootDir = m[2].trim();
      const portMatch = /:(\d+)/.exec(url);
      const port = portMatch ? Number(portMatch[1]) : 8888;
      if (!seen.has(url)) {
        seen.add(url);
        out.push({ url, port, rootDir });
      }
    }
  }
  return out;
}

/** Extract the first tokenized JupyterLab URL printed to stdout/stderr on launch. */
export function extractJupyterLaunchUrl(output: string): string | null {
  const m =
    /https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/(?:lab|tree)?\?token=[A-Za-z0-9._-]+/
      .exec(output);
  if (m) return m[0];
  const fallback = /https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/[^\s"']*/.exec(
    output,
  );
  return fallback ? fallback[0] : null;
}

/**
 * Build a safe SSH port-forwarding + remote `jupyter lab` command for connecting to university
 * GPU clusters or remote servers without manual `ssh -L` boilerplate.
 */
export function buildSshJupyterTunnelCommand(opts: {
  host: string;
  localPort?: number;
  remotePort?: number;
  remoteDir?: string;
}): string | null {
  const host = opts.host.trim();
  if (!host || /[\s;&|`$<>\\'"\r\n]/.test(host) || host.startsWith("-")) {
    return null;
  }
  const localPort = Math.max(
    1024,
    Math.min(65535, Math.round(opts.localPort ?? 8888)),
  );
  const remotePort = Math.max(
    1024,
    Math.min(65535, Math.round(opts.remotePort ?? 8888)),
  );
  const remoteDir = (opts.remoteDir ?? "").trim().replace(
    /['"`$\\;\r\n]/g,
    "",
  );
  const cdPart = remoteDir ? `cd '${remoteDir}' && ` : "";
  return `ssh -t -L ${localPort}:127.0.0.1:${remotePort} ${host} "${cdPart}jupyter lab --no-browser --ip=127.0.0.1 --port=${remotePort}"`;
}

// ---- Clean `.ipynb` Semantic Diffing (for Source Control tile) -------------------------------

export interface NotebookCellDiffLine {
  readonly kind: "add" | "del" | "ctx";
  readonly text: string;
}

export interface NotebookCellDiffSummary {
  readonly index: number;
  readonly cellType: NotebookCellType | "metadata";
  readonly lines: readonly NotebookCellDiffLine[];
  readonly skippedNoiseLines: number;
}

const NOISE_LINE_RE =
  /^\s*"(?:execution_count|image\/png|image\/jpeg|id|collapsed|scrolled|trusted)"\s*:/;

/**
 * Turn a raw git `.ipynb` unified diff (`DiffFile`) into readable cell-source diff blocks,
 * filtering out noisy JSON framing, execution counts, and giant base64 image blobs so students
 * and faculty can review notebook PRs cleanly in Qutty's Source Control tile.
 */
export function summarizeNotebookDiff(
  file: DiffFile,
): { blocks: readonly NotebookCellDiffSummary[]; skippedNoise: number } {
  const blocks: NotebookCellDiffSummary[] = [];
  let skippedNoise = 0;

  for (let hIdx = 0; hIdx < file.hunks.length; hIdx++) {
    const hunk = file.hunks[hIdx];
    const lines: NotebookCellDiffLine[] = [];
    let hunkNoise = 0;
    let detectedType: NotebookCellType | "metadata" = "code";

    for (const raw of hunk.lines) {
      const sign = raw[0];
      const kind: "add" | "del" | "ctx" | null = sign === "+"
        ? "add"
        : sign === "-"
        ? "del"
        : sign === " "
        ? "ctx"
        : null;
      if (!kind) continue;
      const body = raw.slice(1);
      if (/"cell_type"\s*:\s*"markdown"/.test(body)) detectedType = "markdown";
      else if (/"cell_type"\s*:\s*"raw"/.test(body)) detectedType = "raw";

      // Skip noisy metadata, execution counts, and giant base64 blobs.
      if (NOISE_LINE_RE.test(body) || body.length > 400) {
        hunkNoise++;
        skippedNoise++;
        continue;
      }
      // Unwrap JSON source line strings `"print(\"hi\")\n",` → `print("hi")`.
      const strMatch = /^\s*"((?:[^"\\]|\\.)*)"\s*,?\s*$/.exec(body);
      if (strMatch) {
        try {
          const decoded = JSON.parse(`"${strMatch[1]}"`) as string;
          lines.push({ kind, text: decoded.replace(/\r?\n$/, "") });
          continue;
        } catch { /* fall through */ }
      }
      // Keep meaningful structural keys (`cell_type`, `ename`, `evalue`), skip bare braces/brackets.
      const trimmed = body.trim();
      if (
        trimmed === "{" || trimmed === "}" || trimmed === "}," ||
        trimmed === "[" || trimmed === "]" || trimmed === "]," ||
        trimmed === '"source": [' || trimmed === '"outputs": [' ||
        trimmed === '"outputs": [],' || trimmed === '"metadata": {},'
      ) {
        continue;
      }
      lines.push({ kind, text: trimmed });
    }

    const hasChange = lines.some((l) => l.kind === "add" || l.kind === "del");
    if (hasChange || hunkNoise > 0) {
      blocks.push({
        index: hIdx + 1,
        cellType: detectedType,
        lines,
        skippedNoiseLines: hunkNoise,
      });
    }
  }

  return { blocks, skippedNoise };
}

/**
 * Extract Markdown heading items (`#` through `####`) from a notebook's cells to power the
 * interactive Table of Contents sidebar.
 */
export function extractNotebookToc(
  cells: readonly NotebookCell[],
): NotebookTocItem[] {
  const items: NotebookTocItem[] = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell.cell_type !== "markdown") continue;
    let inFence = false;
    for (const raw of cell.source.split("\n")) {
      if (/^\s*```/.test(raw)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = /^(#{1,4})\s+(.+?)\s*#*$/.exec(raw.trim());
      if (m) {
        items.push({
          cellId: cell.id,
          cellIndex: i,
          level: m[1].length,
          text: m[2].replace(/[*_`~]/g, "").trim(),
        });
      }
    }
  }
  return items;
}

/** Decode common HTML character references for URL-scheme inspection. */
function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    })
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

function isDangerousHtmlUrl(rawValue: string): boolean {
  // Strip ASCII control characters and whitespace after entity decoding so obfuscations
  // like `&#x6a;avascript:` or `java\nscript:` are caught reliably.
  const normalized = decodeHtmlEntities(rawValue).replace(
    // deno-lint-ignore no-control-regex
    /[\x00-\x20\x7f]+/g,
    "",
  ).toLowerCase();
  return /^(?:javascript:|vbscript:|data:(?:text\/html|image\/svg\+xml|application\/xhtml))/
    .test(normalized);
}

const CONTAINER_TAG_RE =
  /<\s*(script|style|iframe|object|embed|applet|svg|math|foreignobject|form|noscript|template)\b[^>]*>[\s\S]*?<\s*\/\s*\1(?:\s+[^>]*)?>/gi;
const SINGLE_TAG_RE =
  /<\s*\/?\s*(script|style|iframe|object|embed|applet|svg|math|foreignobject|form|meta|base|link|noscript|template|input|button|textarea|select)\b[^>]*\/?>/gi;

/**
 * Sanitize untrusted `text/html` notebook outputs (such as Pandas DataFrames, SymPy tables, or
 * styled HTML) as defense-in-depth alongside strictly sandboxed `<iframe sandbox="">` rendering.
 */
export function sanitizeHtmlOutput(raw: string): string {
  let s = raw;
  // Loop tag and event-handler stripping to a fixed point so nested tags like
  // `<scr<script>ipt>` or adjacent handlers cannot re-assemble dangerous markup.
  for (let i = 0; i < 10; i++) {
    const next = s
      .replace(CONTAINER_TAG_RE, "")
      .replace(SINGLE_TAG_RE, "")
      // Strip inline event handlers even after `/`, `"`, or `'` delimiters.
      .replace(
        /(["'])on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
        "$1",
      )
      .replace(
        /[\s/]+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
        " ",
      )
      // Strip `srcdoc` attributes as defense-in-depth.
      .replace(
        /(["'])srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
        "$1",
      )
      .replace(
        /[\s/]+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
        " ",
      );
    if (next === s) break;
    s = next;
  }

  // Neutralize quoted, unquoted, and entity-encoded javascript:/vbscript:/data: HTML/SVG URLs.
  s = s.replace(
    /\b(href|src|xlink:href|action|formaction|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (match, attr: string, dq?: string, sq?: string, uq?: string) => {
      const val = dq ?? sq ?? uq ?? "";
      return isDangerousHtmlUrl(val) ? `${attr}="#"` : match;
    },
  );

  // Remove residual CSS injection primitives if any inline style attribute contains them.
  return s
    .replace(/@import\b[^;]+;?/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "");
}

/**
 * Wrap sanitized notebook `text/html` output in a standalone HTML document for rendering inside
 * a strictly sandboxed `<iframe sandbox="">` (no scripts, no same-origin access).
 */
export function buildJupyterHtmlSrcDoc(rawHtml: string): string {
  const safe = sanitizeHtmlOutput(rawHtml);
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<style>
  :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; font-size: 12px; }
  body { margin: 0; padding: 6px 8px; background: transparent; color: CanvasText; overflow: auto; }
  table { border-collapse: collapse; width: auto; max-width: 100%; font-size: 12px; }
  th, td { border: 1px solid rgba(128, 128, 128, 0.35); padding: 4px 8px; text-align: left; }
  thead th { background: rgba(128, 128, 128, 0.12); font-weight: 600; }
  a { color: LinkText; }
  img { max-width: 100%; height: auto; }
</style>
</head>
<body>${safe}</body>
</html>`;
}
