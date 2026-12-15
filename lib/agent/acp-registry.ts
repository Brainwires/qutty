/**
 * Universal Agent Client Protocol (ACP) provider registry: built-in ACP harness metadata,
 * user-configured custom ACP providers (`Settings → Agents → ACP Providers`), and a curated
 * one-click catalog of community ACP-compliant CLIs.
 *
 * Every provider drives the user's own officially installed CLI over ACP JSON-RPC 2.0 on stdio
 * (lib/agent/acp.ts, desktop/agent-acp.ts) using the user's existing subscription or API auth.
 *
 * Client-safe and pure.
 *
 * @module
 */

/** Maximum number of user-configured custom ACP providers kept in settings. */
export const MAX_ACP_PROVIDERS = 24;
/** Maximum length of a provider's display label. */
export const MAX_ACP_LABEL = 40;
/** Maximum length of a provider's program name or path. */
export const MAX_ACP_PROGRAM = 512;
/** Maximum number of arguments on a custom ACP provider. */
const MAX_ACP_ARGS = 32;
/** Maximum length of one argument. */
const MAX_ACP_ARG_LEN = 256;
/** Maximum number of extra environment variables on a custom ACP provider. */
const MAX_ACP_ENV = 24;
/** Maximum length of one environment variable value. */
const MAX_ACP_ENV_VAL = 1024;

/** Default accent colour for a custom ACP provider when none is picked. */
export const DEFAULT_ACP_COLOR = "#8b5cf6";
/** Default glyph for a custom ACP provider when none is picked. */
export const DEFAULT_ACP_GLYPH = "◈";

/** Valid slug id for a custom ACP provider (`kiro`, `my-agent`, …). */
const ACP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** A user-configured ACP provider stored in `settings.acpProviders`. */
export interface CustomAcpProvider {
  /** Stable slug id (`kiro`, `amp`, `acp-1`, …). */
  id: string;
  /** Display name in menus and tile headers ("Kiro CLI"). */
  label: string;
  /** Executable name on PATH or absolute path (`/usr/local/bin/my-agent`). */
  program: string;
  /** Arguments that start ACP over stdio (`["acp"]`, `["--acp"]`). */
  args: string[];
  /** Optional extra environment variables (`QUTTY_*` keys are never allowed). */
  env?: Record<string, string>;
  /** Optional hex accent colour (`#RRGGBB`) for the tile avatar. */
  color?: string;
  /** Optional 1-2 character glyph for the tile avatar. */
  glyph?: string;
  /** Optional documentation URL (`https://…`) shown in Settings. */
  docs?: string;
  /** Whether shown in the `+` → Coding submenu (default: true). */
  enabled?: boolean;
}

/**
 * The runtime launch descriptor carried on an `agent: "acp"` session spec or tile chat entry.
 * Contains everything `desktop/agent-acp.ts` needs to spawn the provider and label its tile.
 */
export interface AcpLaunchSpec {
  id: string;
  label: string;
  program: string;
  args: string[];
  env?: Record<string, string>;
  color?: string;
  glyph?: string;
}

/**
 * Curated one-click ACP provider templates offered in Settings → Agents → ACP Providers.
 * Each entry invokes the vendor or community CLI's own ACP mode over stdio.
 */
export const ACP_CATALOG_TEMPLATES: readonly CustomAcpProvider[] = Object
  .freeze([
    {
      id: "aider-acp",
      label: "Aider (ACP)",
      program: "aider-acp",
      args: [],
      color: "#14b8a6",
      glyph: "◇",
      docs: "https://github.com/wballard/aider-acp",
      enabled: true,
    },
    {
      id: "amp",
      label: "Amp",
      program: "amp",
      args: ["acp"],
      color: "#f59e0b",
      glyph: "⚡",
      docs: "https://ampcode.com/",
      enabled: true,
    },
    {
      id: "cline",
      label: "Cline",
      program: "cline",
      args: ["--acp"],
      color: "#8b5cf6",
      glyph: "◉",
      docs: "https://cline.bot/",
      enabled: true,
    },
    {
      id: "copilot",
      label: "Copilot CLI",
      program: "copilot",
      args: ["--acp"],
      color: "#6e40c9",
      glyph: "◈",
      docs: "https://docs.github.com/en/copilot",
      enabled: true,
    },
    {
      id: "kiro",
      label: "Kiro CLI",
      program: "kiro-cli",
      args: ["acp"],
      color: "#9046ff",
      glyph: "◆",
      docs: "https://kiro.dev/",
      enabled: true,
    },
    {
      id: "pi",
      label: "Pi",
      program: "pi",
      args: ["--acp"],
      color: "#ec4899",
      glyph: "π",
      docs: "https://shittycodingagent.ai/",
      enabled: true,
    },
    {
      id: "qwen",
      label: "Qwen Code",
      program: "qwen",
      args: ["--acp"],
      color: "#615ced",
      glyph: "◎",
      docs: "https://github.com/QwenLM/qwen-code",
      enabled: true,
    },
  ]);

/** Clean a program string: trimmed, single-line, no NUL bytes, non-empty. */
function cleanProgram(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  if (!s || s.length > MAX_ACP_PROGRAM || /[\0\r\n]/.test(s)) return undefined;
  return s;
}

/** Clean an argument list: strings without NUL bytes, bounded in count and length. */
function cleanArgs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= MAX_ACP_ARGS) break;
    if (typeof item !== "string") continue;
    if (item.includes("\0") || item.length > MAX_ACP_ARG_LEN) continue;
    out.push(item);
  }
  return out;
}

/**
 * Clean an env map: valid identifier keys (never `QUTTY_*` so a provider cannot shadow hub
 * variables), bounded count and string values without NUL bytes.
 */
function cleanEnv(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_ACP_ENV) break;
    if (!ENV_KEY_RE.test(k) || k.toUpperCase().startsWith("QUTTY_")) continue;
    if (
      typeof v !== "string" || v.includes("\0") || v.length > MAX_ACP_ENV_VAL
    ) {
      continue;
    }
    out[k] = v;
    count++;
  }
  return count > 0 ? out : undefined;
}

function cleanColor(raw: unknown): string | undefined {
  return typeof raw === "string" && HEX_COLOR_RE.test(raw.trim())
    ? raw.trim().toLowerCase()
    : undefined;
}

function cleanGlyph(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return undefined;
  return [...trimmed].slice(0, 2).join("");
}

function cleanDocs(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  if (!s || s.length > 512) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return u.href;
  } catch { /* invalid URL */ }
  return undefined;
}

/** Sanitize a single untrusted custom ACP provider; `undefined` when invalid. */
export function sanitizeAcpProvider(
  raw: unknown,
): CustomAcpProvider | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim().toLowerCase() : "";
  if (!ACP_ID_RE.test(id)) return undefined;
  const label = typeof r.label === "string"
    ? r.label.trim().slice(0, MAX_ACP_LABEL)
    : "";
  const program = cleanProgram(r.program);
  if (!label || !program) return undefined;
  const args = cleanArgs(r.args);
  const env = cleanEnv(r.env);
  const color = cleanColor(r.color);
  const glyph = cleanGlyph(r.glyph);
  const docs = cleanDocs(r.docs);
  const enabled = r.enabled === false ? false : true;
  return {
    id,
    label,
    program,
    args,
    ...(env ? { env } : {}),
    ...(color ? { color } : {}),
    ...(glyph ? { glyph } : {}),
    ...(docs ? { docs } : {}),
    ...(!enabled ? { enabled: false } : {}),
  };
}

/** Sanitize a list of custom ACP providers (deduplicated by `id`, bounded). */
export function sanitizeAcpProviders(raw: unknown): CustomAcpProvider[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomAcpProvider[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_ACP_PROVIDERS) break;
    const clean = sanitizeAcpProvider(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
  }
  return out;
}

/** Sanitize an untrusted runtime {@linkcode AcpLaunchSpec}. */
export function sanitizeAcpLaunch(raw: unknown): AcpLaunchSpec | undefined {
  const p = sanitizeAcpProvider(raw);
  if (!p) return undefined;
  return toAcpLaunchSpec(p);
}

/** Convert a {@linkcode CustomAcpProvider} into the runtime {@linkcode AcpLaunchSpec}. */
export function toAcpLaunchSpec(p: CustomAcpProvider): AcpLaunchSpec {
  return {
    id: p.id,
    label: p.label,
    program: p.program,
    args: [...p.args],
    ...(p.env && Object.keys(p.env).length > 0 ? { env: { ...p.env } } : {}),
    ...(p.color ? { color: p.color } : {}),
    ...(p.glyph ? { glyph: p.glyph } : {}),
  };
}

/** Generate a unique slug id for a new custom ACP provider. */
export function nextAcpProviderId(
  existing: readonly Pick<CustomAcpProvider, "id">[],
  preferred?: string,
): string {
  const taken = new Set(existing.map((p) => p.id));
  const base = (preferred ?? "acp")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|[-_]+$/g, "")
    .slice(0, 24) || "acp";
  if (!taken.has(base)) return base;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${base.slice(0, 26)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `acp-${Date.now().toString(36).slice(-8)}`;
}

/**
 * Split a space-separated argument string into argv tokens, respecting single and double quotes
 * and backslash escapes.
 */
export function parseAcpArgs(text: string): string[] {
  const args: string[] = [];
  let cur = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < text.length) {
        cur += text[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
    } else if (ch === "\\" && i + 1 < text.length) {
      cur += text[++i];
      inToken = true;
    } else if (/\s/.test(ch)) {
      if (inToken) {
        args.push(cur);
        cur = "";
        inToken = false;
      }
    } else {
      cur += ch;
      inToken = true;
    }
  }
  if (inToken) args.push(cur);
  return cleanArgs(args);
}

/** Format an argument array back into an editable single-line string. */
export function formatAcpArgs(args: readonly string[]): string {
  return args.map((a) =>
    /[\s"'\\]/.test(a) || a === ""
      ? `"${a.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
      : a
  ).join(" ");
}

/** Parse multiline `KEY=VALUE` environment variable text (ignoring blank lines and `#` comments). */
export function parseAcpEnv(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1);
    out[key] = val;
  }
  return cleanEnv(out);
}

/** Format an environment variable map as multiline `KEY=VALUE` text. */
export function formatAcpEnv(
  env: Readonly<Record<string, string>> | undefined,
): string {
  if (!env) return "";
  return Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n");
}
