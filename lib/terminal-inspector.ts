/**
 * Terminal I/O Inspector (live VT/escape sequence decoder + ring buffer) and GPU-accelerated
 * terminal shader / post-process visual effect presets.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { syncedStore } from "./web/synced.ts";

// ---------------------------------------------------------------------------------------------
// VT / Escape Sequence Decoder & I/O Inspector Ring
// ---------------------------------------------------------------------------------------------

export type VtTokenKind = "CSI" | "OSC" | "APC" | "DCS" | "ESC" | "C0" | "TEXT";

export interface VtToken {
  readonly kind: VtTokenKind;
  readonly raw: string;
  readonly display: string;
}

const C0_NAMES: Readonly<Record<number, string>> = {
  0x00: "NUL",
  0x07: "BEL",
  0x08: "BS",
  0x09: "TAB",
  0x0a: "LF",
  0x0b: "VT",
  0x0c: "FF",
  0x0d: "CR",
  0x1b: "ESC",
  0x7f: "DEL",
};

/** Decode a raw terminal I/O string into annotated VT tokens (`CSI`, `OSC`, `APC`, `DCS`, `C0`, `TEXT`). */
export function decodeVtStream(chunk: string): VtToken[] {
  const tokens: VtToken[] = [];
  let i = 0;
  let textStart = -1;
  const flushText = (end: number) => {
    if (textStart >= 0 && end > textStart) {
      const raw = chunk.slice(textStart, end);
      tokens.push({ kind: "TEXT", raw, display: raw });
    }
    textStart = -1;
  };

  while (i < chunk.length) {
    const code = chunk.charCodeAt(i);
    if (code === 0x1b && i + 1 < chunk.length) {
      flushText(i);
      const next = chunk[i + 1];
      if (next === "[") {
        let j = i + 2;
        while (j < chunk.length) {
          const c = chunk.charCodeAt(j);
          if (c >= 0x40 && c <= 0x7e) {
            j++;
            break;
          }
          j++;
        }
        const raw = chunk.slice(i, j);
        tokens.push({
          kind: "CSI",
          raw,
          display: `CSI ${raw.slice(2)}`,
        });
        i = j;
        continue;
      }
      if (next === "]" || next === "_" || next === "P") {
        const kind: VtTokenKind = next === "]"
          ? "OSC"
          : next === "_"
          ? "APC"
          : "DCS";
        let j = i + 2;
        while (j < chunk.length) {
          if (chunk.charCodeAt(j) === 0x07) {
            j++;
            break;
          }
          if (chunk[j] === "\x1b" && chunk[j + 1] === "\\") {
            j += 2;
            break;
          }
          j++;
        }
        const raw = chunk.slice(i, j);
        const inner = raw.slice(2);
        const body = inner.endsWith("\x07")
          ? inner.slice(0, -1)
          : inner.endsWith("\x1b\\")
          ? inner.slice(0, -2)
          : inner;
        tokens.push({
          kind,
          raw,
          display: `${kind} ${body.slice(0, 120)}${
            body.length > 120 ? "…" : ""
          }`,
        });
        i = j;
        continue;
      }
      const raw = chunk.slice(i, i + 2);
      tokens.push({ kind: "ESC", raw, display: `ESC ${next}` });
      i += 2;
      continue;
    }

    if (code < 0x20 || code === 0x7f) {
      flushText(i);
      const name = C0_NAMES[code] ??
        `0x${code.toString(16).toUpperCase().padStart(2, "0")}`;
      tokens.push({ kind: "C0", raw: chunk[i], display: `<${name}>` });
      i++;
      continue;
    }

    if (textStart < 0) textStart = i;
    i++;
  }
  flushText(chunk.length);
  return tokens;
}

export interface IoEntry {
  readonly seq: number;
  readonly at: number;
  readonly tileId: string;
  readonly dir: "in" | "out";
  readonly bytes: number;
  readonly summary: string;
  readonly tokens: readonly VtToken[];
}

const MAX_IO_ENTRIES = 250;

/** Bounded ring buffer for live terminal I/O inspection. */
export class IoInspectorLog {
  #seq = 0;
  #entries: IoEntry[] = [];
  #paused = false;
  #listeners = new Set<() => void>();

  get paused(): boolean {
    return this.#paused;
  }

  setPaused(v: boolean): void {
    this.#paused = v;
    this.#notify();
  }

  entries(tileId?: string): readonly IoEntry[] {
    return tileId
      ? this.#entries.filter((e) => e.tileId === tileId)
      : this.#entries;
  }

  record(
    tileId: string,
    dir: "in" | "out",
    chunk: string,
    opts?: { suppressed?: boolean; at?: number },
  ): void {
    if (this.#paused || !chunk) return;
    const tokens = opts?.suppressed
      ? [{
        kind: "TEXT" as const,
        raw: "",
        display: "[redacted: password prompt]",
      }]
      : decodeVtStream(chunk.slice(0, 2048));
    const summary = tokens.map((t) => t.display).join(" ").slice(0, 200);
    this.#entries.push({
      seq: ++this.#seq,
      at: opts?.at ?? Date.now(),
      tileId,
      dir,
      bytes: chunk.length,
      summary,
      tokens,
    });
    if (this.#entries.length > MAX_IO_ENTRIES) this.#entries.shift();
    this.#notify();
  }

  clear(): void {
    this.#entries = [];
    this.#notify();
  }

  exportJsonl(tileId?: string): string {
    return this.entries(tileId)
      .map((e) =>
        JSON.stringify({
          seq: e.seq,
          at: e.at,
          tileId: e.tileId,
          dir: e.dir,
          bytes: e.bytes,
          tokens: e.tokens.map((t) => ({ kind: t.kind, display: t.display })),
        })
      )
      .join("\n");
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  }

  #notify(): void {
    for (const fn of [...this.#listeners]) {
      try {
        fn();
      } catch { /* ignore */ }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Terminal Visual Effects / Custom Shaders
// ---------------------------------------------------------------------------------------------

export const TERMINAL_SHADER_PRESETS = [
  { id: "none", label: "None (Off)", filter: "" },
  {
    id: "crt-scanlines",
    label: "CRT Scanlines",
    filter: "contrast(1.06) saturate(1.08)",
  },
  {
    id: "phosphor-glow",
    label: "Phosphor Glow",
    filter: "brightness(1.05) contrast(1.08) drop-shadow(0 0 2px currentColor)",
  },
  {
    id: "amber-crt",
    label: "Amber CRT",
    filter: "sepia(0.55) hue-rotate(-15deg) saturate(1.6) contrast(1.08)",
  },
  {
    id: "vignette",
    label: "Soft Vignette",
    filter: "contrast(1.04)",
  },
  {
    id: "high-contrast",
    label: "High Contrast",
    filter: "contrast(1.2) brightness(1.03)",
  },
] as const;

export type TerminalShaderPreset =
  (typeof TERMINAL_SHADER_PRESETS)[number]["id"];

export interface TerminalShaderConfig {
  readonly preset: TerminalShaderPreset;
  /** Optional sanitized CSS filter string (allowlisted functions only, no url()). */
  readonly customFilter: string;
}

const VALID_PRESETS = new Set<string>(
  TERMINAL_SHADER_PRESETS.map((p) => p.id),
);
const SAFE_FILTER_FN =
  /^(?:(?:contrast|brightness|saturate|sepia|grayscale|invert|hue-rotate|blur)\([^;{}()]{1,32}\)\s*){1,6}$/i;

const DEFAULT_SHADER_CONFIG: TerminalShaderConfig = {
  preset: "none",
  customFilter: "",
};

/** Sanitize a custom CSS filter string (strictly allowlisted functions; never allows `url()`). */
export function sanitizeCustomFilter(raw: string): string {
  const s = raw.trim().slice(0, 160);
  if (!s) return "";
  return SAFE_FILTER_FN.test(s) ? s : "";
}

export function sanitizeShaderConfig(raw: unknown): TerminalShaderConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_SHADER_CONFIG;
  const o = raw as Record<string, unknown>;
  const preset = typeof o.preset === "string" && VALID_PRESETS.has(o.preset)
    ? (o.preset as TerminalShaderPreset)
    : "none";
  const customFilter = typeof o.customFilter === "string"
    ? sanitizeCustomFilter(o.customFilter)
    : "";
  return { preset, customFilter };
}

/** Resolve the effective CSS `filter` property for a {@linkcode TerminalShaderConfig}. */
export function resolveTerminalFilter(cfg: TerminalShaderConfig): string {
  const presetFilter =
    TERMINAL_SHADER_PRESETS.find((p) => p.id === cfg.preset)?.filter ?? "";
  return [presetFilter, cfg.customFilter].filter(Boolean).join(" ");
}

const SHADER_STORAGE_KEY = "qutty.terminal-shader.v1";

export const terminalShaderStore = syncedStore<TerminalShaderConfig>(
  SHADER_STORAGE_KEY,
  sanitizeShaderConfig,
);
