/**
 * Ghostty-compatible live-reloading plain-text config (`~/.config/qutty/config`).
 *
 * Parses and serializes simple `key = value` lines (with `#` comments, repeated `keybind = ...`
 * rules, `theme = dark:<id>,light:<id>` auto-theme pairs, font, opacity, blur, background image,
 * OSC 52 clipboard policy, shell integration, progress bar, and GLSL shader preset).
 *
 * Pure and client-safe (file I/O and mtime watching live in `desktop/config-file.ts`).
 *
 * @module
 */

import type { LayoutPattern } from "./layout/mod.ts";
import type { BarPosition } from "./workspace/store.ts";
import type { FontSettings } from "./workspace/fonts.ts";
import { type ThemeId, THEMES } from "./workspace/themes.ts";
import {
  type BgImageFit,
  sanitizeBgImageUrl,
  type TerminalUxConfig,
} from "./terminal-ux.ts";
import {
  GLSL_SHADER_PRESETS,
  type GlslShaderPreset,
} from "./terminal-shaders.ts";
import {
  formatGhosttyKeybindLine,
  parseGhosttyKeybindLine,
  type UserKeybind,
} from "./user-keybinds.ts";
import type { Osc52Policy } from "./terminal-protocols.ts";

export interface ConfigFileSnapshot {
  readonly path: string;
  readonly exists: boolean;
  readonly content: string;
  readonly mtimeMs: number;
}

export interface ParsedQuttyConfig {
  readonly theme?: ThemeId;
  readonly themeAuto?: boolean;
  readonly darkTheme?: ThemeId;
  readonly lightTheme?: ThemeId;
  readonly font?: Partial<FontSettings>;
  readonly layoutPattern?: LayoutPattern;
  readonly barPosition?: BarPosition;
  readonly ux?: Partial<TerminalUxConfig>;
  readonly glslPreset?: GlslShaderPreset;
  readonly keybinds?: readonly UserKeybind[];
}

export interface ParseQuttyConfigResult {
  readonly config: ParsedQuttyConfig;
  readonly warnings: readonly string[];
  readonly entries: number;
}

const VALID_PATTERNS = new Set<string>([
  "auto",
  "monocle",
  "focus",
  "columns",
  "rows",
  "grid",
  "master-stack",
  "three-column",
  "focus-ring",
  "spiral",
]);

const VALID_BAR_POS = new Set<string>(["top", "bottom", "left", "right"]);
const VALID_GLSL = new Set<string>(GLSL_SHADER_PRESETS.map((p) => p.id));

/** Resolve a theme by exact id (`tokyo-night`) or display name (`Tokyo Night`, `Rosé Pine`, `Rose Pine`). */
export function resolveThemeName(raw: string): ThemeId | null {
  const strip = (s: string) =>
    s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase()
      .replace(/\s+/g, " ");
  const norm = strip(raw);
  if (!norm) return null;
  for (const t of THEMES) {
    const lbl = strip(t.label);
    if (
      t.id === norm ||
      lbl === norm ||
      lbl.replace(/[^a-z0-9]+/g, "-") === norm ||
      norm.replace(/[^a-z0-9]+/g, "-") === t.id
    ) {
      return t.id;
    }
  }
  return null;
}

function unquote(v: string): string {
  const s = v.trim();
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) ||
      (s.startsWith("'") && s.endsWith("'")))
  ) {
    return s.slice(1, -1);
  }
  return s;
}

function parseBool(raw: string): boolean | null {
  const s = raw.trim().toLowerCase();
  if (s === "true" || s === "yes" || s === "on" || s === "1") return true;
  if (s === "false" || s === "no" || s === "off" || s === "0") return false;
  return null;
}

function parseNum(raw: string, min: number, max: number): number | null {
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

/**
 * Parse `~/.config/qutty/config` text into a typed workspace/UX/shader/keybinds patch.
 * Unknown or malformed lines are reported in `warnings` without failing the whole file.
 */
export function parseQuttyConfig(text: string): ParseQuttyConfigResult {
  const warnings: string[] = [];
  let entries = 0;

  let theme: ThemeId | undefined;
  let themeAuto: boolean | undefined;
  let darkTheme: ThemeId | undefined;
  let lightTheme: ThemeId | undefined;
  let layoutPattern: LayoutPattern | undefined;
  let barPosition: BarPosition | undefined;
  let glslPreset: GlslShaderPreset | undefined;
  const font: Partial<FontSettings> = {};
  const ux: { -readonly [K in keyof TerminalUxConfig]?: TerminalUxConfig[K] } =
    {};
  const keybinds: UserKeybind[] = [];
  let clipRead: "allow" | "deny" | null = null;
  let clipWrite: "allow" | "deny" | null = null;

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine || rawLine.startsWith("#")) continue;
    const eq = rawLine.indexOf("=");
    if (eq <= 0) {
      warnings.push(`Line ${i + 1}: expected "key = value"`);
      continue;
    }
    const key = rawLine.slice(0, eq).trim().toLowerCase();
    const val = unquote(rawLine.slice(eq + 1));
    entries++;

    switch (key) {
      case "theme": {
        if (val.includes("dark:") || val.includes("light:")) {
          for (const part of val.split(",")) {
            const p = part.trim();
            if (p.toLowerCase().startsWith("dark:")) {
              const id = resolveThemeName(p.slice(5));
              if (id) darkTheme = id;
              else warnings.push(`Line ${i + 1}: unknown dark theme "${p}"`);
            } else if (p.toLowerCase().startsWith("light:")) {
              const id = resolveThemeName(p.slice(6));
              if (id) lightTheme = id;
              else warnings.push(`Line ${i + 1}: unknown light theme "${p}"`);
            }
          }
          if (darkTheme || lightTheme) themeAuto = true;
        } else {
          const id = resolveThemeName(val);
          if (id) {
            theme = id;
            themeAuto = false;
          } else {
            warnings.push(`Line ${i + 1}: unknown theme "${val}"`);
          }
        }
        break;
      }
      case "font-family": {
        if (val) {
          font.fontFamily = "custom";
          font.fontFamilyCustom = val.slice(0, 120);
        }
        break;
      }
      case "font-size": {
        const n = parseNum(val, 9, 32);
        if (n !== null) font.fontSize = Math.round(n);
        else warnings.push(`Line ${i + 1}: invalid font-size "${val}"`);
        break;
      }
      case "line-height":
      case "adjust-cell-height": {
        const n = parseNum(val, 1.0, 2.0);
        if (n !== null) font.lineHeight = Math.round(n * 100) / 100;
        else warnings.push(`Line ${i + 1}: invalid line-height "${val}"`);
        break;
      }
      case "font-ligatures": {
        const b = parseBool(val);
        if (b !== null) font.fontLigatures = b;
        break;
      }
      case "font-feature":
      case "font-features": {
        font.fontFeatures = val.slice(0, 160);
        break;
      }
      case "background-opacity": {
        const n = parseNum(val, 0.45, 1);
        if (n !== null) ux.bgOpacity = n;
        else warnings.push(`Line ${i + 1}: invalid background-opacity`);
        break;
      }
      case "background-blur":
      case "background-blur-radius":
      case "native-vibrancy": {
        const b = parseBool(val);
        if (b !== null) ux.nativeVibrancy = b;
        else {
          const n = parseNum(val, 0, 100);
          if (n !== null) ux.nativeVibrancy = n > 0;
        }
        break;
      }
      case "background-image": {
        ux.bgImageUrl = sanitizeBgImageUrl(val);
        break;
      }
      case "background-image-opacity": {
        const n = parseNum(val, 0.04, 0.6);
        if (n !== null) ux.bgImageOpacity = n;
        break;
      }
      case "background-image-fit": {
        const low = val.toLowerCase();
        if (low === "cover" || low === "contain" || low === "fill") {
          ux.bgImageFit = low as BgImageFit;
        } else if (low === "stretch") {
          ux.bgImageFit = "fill";
        }
        break;
      }
      case "unfocused-split-opacity":
      case "unfocused-tile-opacity": {
        const n = parseNum(val, 0.5, 1);
        if (n !== null) ux.unfocusedDimOpacity = n;
        break;
      }
      case "copy-on-select": {
        const b = parseBool(val);
        if (b !== null) ux.copyOnSelect = b;
        else if (val.toLowerCase() === "clipboard") ux.copyOnSelect = true;
        break;
      }
      case "mouse-hide-while-typing": {
        const b = parseBool(val);
        if (b !== null) ux.mouseHideWhileTyping = b;
        break;
      }
      case "clipboard-read": {
        const low = val.toLowerCase();
        if (low === "allow" || low === "ask") clipRead = "allow";
        else if (low === "deny") clipRead = "deny";
        break;
      }
      case "clipboard-write": {
        const low = val.toLowerCase();
        if (low === "allow") clipWrite = "allow";
        else if (low === "deny") clipWrite = "deny";
        break;
      }
      case "osc52-policy": {
        const low = val.toLowerCase();
        if (low === "allow" || low === "deny" || low === "write-only") {
          ux.osc52Policy = low as Osc52Policy;
        }
        break;
      }
      case "progress-bar": {
        const b = parseBool(val);
        if (b !== null) ux.progressBarEnabled = b;
        break;
      }
      case "command-notify-seconds": {
        const n = parseNum(val, 0, 600);
        if (n !== null) ux.commandNotifySec = Math.round(n);
        break;
      }
      case "shell-integration": {
        const low = val.toLowerCase();
        if (low === "none" || low === "false" || low === "off") {
          ux.shellAutoInject = false;
        } else {
          ux.shellAutoInject = true;
        }
        break;
      }
      case "shader-preset":
      case "custom-shader": {
        const low = val.toLowerCase();
        if (VALID_GLSL.has(low)) {
          glslPreset = low as GlslShaderPreset;
        } else {
          warnings.push(`Line ${i + 1}: unknown shader-preset "${val}"`);
        }
        break;
      }
      case "layout":
      case "layout-pattern": {
        const low = val.toLowerCase();
        if (VALID_PATTERNS.has(low)) {
          layoutPattern = low as LayoutPattern;
        } else {
          warnings.push(`Line ${i + 1}: unknown layout "${val}"`);
        }
        break;
      }
      case "bar-position": {
        const low = val.toLowerCase();
        if (VALID_BAR_POS.has(low)) {
          barPosition = low as BarPosition;
        }
        break;
      }
      case "keybind": {
        const kb = parseGhosttyKeybindLine(val, `cfg-${i + 1}`);
        if (kb) keybinds.push(kb);
        else warnings.push(`Line ${i + 1}: invalid keybind "${val}"`);
        break;
      }
      default:
        warnings.push(`Line ${i + 1}: unrecognized option "${key}"`);
        break;
    }
  }

  if (ux.osc52Policy === undefined && (clipRead || clipWrite)) {
    if (clipWrite === "deny" && clipRead !== "allow") ux.osc52Policy = "deny";
    else if (clipRead === "allow") ux.osc52Policy = "allow";
    else ux.osc52Policy = "write-only";
  }

  const config: ParsedQuttyConfig = {
    ...(theme !== undefined ? { theme } : {}),
    ...(themeAuto !== undefined ? { themeAuto } : {}),
    ...(darkTheme !== undefined ? { darkTheme } : {}),
    ...(lightTheme !== undefined ? { lightTheme } : {}),
    ...(Object.keys(font).length > 0 ? { font } : {}),
    ...(layoutPattern !== undefined ? { layoutPattern } : {}),
    ...(barPosition !== undefined ? { barPosition } : {}),
    ...(Object.keys(ux).length > 0 ? { ux } : {}),
    ...(glslPreset !== undefined ? { glslPreset } : {}),
    ...(keybinds.length > 0 ? { keybinds } : {}),
  };

  return { config, warnings, entries };
}

/** Generate a clean, commented `~/.config/qutty/config` reflecting current settings. */
export function serializeQuttyConfig(opts: {
  theme: ThemeId;
  themeAuto: boolean;
  darkTheme: ThemeId;
  lightTheme: ThemeId;
  fontSize: number;
  lineHeight: number;
  fontLigatures: boolean;
  ux: TerminalUxConfig;
  glslPreset: GlslShaderPreset;
  keybinds: readonly UserKeybind[];
}): string {
  const lines = [
    "# Qutty configuration (Ghostty-compatible key = value format)",
    "# Save this file to live-reload settings across all open Qutty windows.",
    "",
    opts.themeAuto
      ? `theme = dark:${opts.darkTheme},light:${opts.lightTheme}`
      : `theme = ${opts.theme}`,
    `font-size = ${opts.fontSize}`,
    `line-height = ${opts.lineHeight}`,
    `font-ligatures = ${opts.fontLigatures}`,
    "",
    "# Appearance & Shaders",
    `background-opacity = ${opts.ux.bgOpacity}`,
    `background-blur = ${opts.ux.nativeVibrancy}`,
    `unfocused-split-opacity = ${opts.ux.unfocusedDimOpacity}`,
    `shader-preset = ${opts.glslPreset}`,
    ...(opts.ux.bgImageUrl
      ? [
        `background-image = ${opts.ux.bgImageUrl}`,
        `background-image-opacity = ${opts.ux.bgImageOpacity}`,
        `background-image-fit = ${opts.ux.bgImageFit}`,
      ]
      : ["# background-image = https://example.com/wallpaper.png"]),
    "",
    "# Terminal Behavior & Protocols",
    `copy-on-select = ${opts.ux.copyOnSelect}`,
    `mouse-hide-while-typing = ${opts.ux.mouseHideWhileTyping}`,
    `osc52-policy = ${opts.ux.osc52Policy}`,
    `progress-bar = ${opts.ux.progressBarEnabled}`,
    `command-notify-seconds = ${opts.ux.commandNotifySec}`,
    `shell-integration = ${opts.ux.shellAutoInject ? "detect" : "none"}`,
    "",
    "# Leader-Key Chords & Chained Keybindings (examples commented out)",
    "# keybind = Ctrl+B > c=new_terminal",
    "# keybind = Ctrl+B > u=reopen_closed_tile",
    "# keybind = Ctrl+B > x=chain:copy_last_output,new_terminal",
    ...opts.keybinds.map((kb) => formatGhosttyKeybindLine(kb)),
    "",
  ];
  return lines.join("\n");
}
