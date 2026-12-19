/**
 * Ghostty-style WebGL GLSL Shadertoy post-processing presets & custom shader wrapper.
 *
 * Supplies Shadertoy-compatible uniforms (`iResolution`, `iTime`, `iCurrentCursor`,
 * `iPreviousCursor`, `iTimeCursorChange`) for real GPU-rendered effects over terminal tiles:
 * - `cursor-smear`: smooth animated cursor trail (Neovide / Ghostty smear effect)
 * - `crt-bloom`: CRT scanlines + curvature vignette + subtle phosphor bloom
 * - `retro-amber`: warm amber CRT scanline sweep & edge glow
 * - `matrix-glow`: cool green phosphor glow & scanlines
 * - `custom-glsl`: user-supplied Shadertoy `mainImage(out vec4 fragColor, in vec2 fragCoord)`
 *
 * Client-safe and pure (WebGL context & animation loop live in `app/terminal-shader-canvas.tsx`).
 *
 * @module
 */

import { syncedStore } from "./web/synced.ts";

export const GLSL_SHADER_PRESETS = [
  { id: "off", label: "Off (No WebGL overlay)" },
  { id: "cursor-smear", label: "Animated Cursor Trail (Smear)" },
  { id: "crt-bloom", label: "CRT Scanlines & Vignette (GLSL)" },
  { id: "retro-amber", label: "Retro Amber Phosphor (GLSL)" },
  { id: "matrix-glow", label: "Emerald Phosphor Glow (GLSL)" },
  { id: "custom", label: "Custom GLSL (Shadertoy)" },
] as const;

export type GlslShaderPreset = (typeof GLSL_SHADER_PRESETS)[number]["id"];

export interface GlslShaderConfig {
  readonly preset: GlslShaderPreset;
  /** Shadertoy-style `void mainImage(out vec4 fragColor, in vec2 fragCoord)` body. */
  readonly customGlsl: string;
}

const VALID_GLSL_PRESETS = new Set<string>(
  GLSL_SHADER_PRESETS.map((p) => p.id),
);

export const DEFAULT_GLSL_SHADER: GlslShaderConfig = {
  preset: "off",
  customGlsl: "",
};

export function sanitizeGlslShader(raw: unknown): GlslShaderConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_GLSL_SHADER;
  const o = raw as Record<string, unknown>;
  const preset =
    typeof o.preset === "string" && VALID_GLSL_PRESETS.has(o.preset)
      ? (o.preset as GlslShaderPreset)
      : "off";
  const customGlsl = typeof o.customGlsl === "string"
    ? o.customGlsl.slice(0, 16_000)
    : "";
  return { preset, customGlsl };
}

const GLSL_SHADER_STORAGE_KEY = "qutty.terminal-glsl.v1";

export const glslShaderStore = syncedStore<GlslShaderConfig>(
  GLSL_SHADER_STORAGE_KEY,
  sanitizeGlslShader,
);

export const VERTEX_SHADER_SRC = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_HEADER = `
precision mediump float;
uniform vec3 iResolution;
uniform float iTime;
uniform vec4 iCurrentCursor;
uniform vec4 iPreviousCursor;
uniform float iTimeCursorChange;
uniform vec3 iAccentColor;
`;

const PRESET_BODIES: Record<
  Exclude<GlslShaderPreset, "off" | "custom">,
  string
> = {
  "cursor-smear": `
float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0.0, 1.0);
  return length(pa - ba * h);
}
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  float age = max(0.0, iTime - iTimeCursorChange);
  float fade = exp(-age * 9.5);
  if (fade < 0.01) { fragColor = vec4(0.0); return; }
  vec2 curC = iCurrentCursor.xy + iCurrentCursor.zw * 0.5;
  vec2 prevC = iPreviousCursor.xy + iPreviousCursor.zw * 0.5;
  float travel = length(curC - prevC);
  if (travel < 1.5) { fragColor = vec4(0.0); return; }
  float d = segDist(fragCoord, prevC, curC);
  float radius = max(iCurrentCursor.z, iCurrentCursor.w) * 0.45;
  float beam = smoothstep(radius * 1.4, 0.0, d) * fade * 0.55;
  fragColor = vec4(iAccentColor * beam, beam);
}
`,
  "crt-bloom": `
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / max(iResolution.xy, vec2(1.0));
  float scan = 0.055 * (0.5 + 0.5 * sin(fragCoord.y * 3.14159));
  vec2 centered = uv * 2.0 - 1.0;
  float vig = smoothstep(0.55, 1.48, dot(centered, centered)) * 0.26;
  float sweep = exp(-abs(fract(iTime * 0.09) - (1.0 - uv.y)) * 28.0) * 0.04;
  float dark = clamp(scan + vig, 0.0, 0.45);
  vec3 tint = iAccentColor * sweep;
  fragColor = vec4(tint, dark + sweep);
}
`,
  "retro-amber": `
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / max(iResolution.xy, vec2(1.0));
  float scan = 0.045 * (0.5 + 0.5 * sin(fragCoord.y * 2.8));
  vec2 c = uv * 2.0 - 1.0;
  float vig = smoothstep(0.5, 1.5, dot(c, c)) * 0.22;
  vec3 amber = vec3(1.0, 0.68, 0.18);
  float glow = 0.06 + 0.02 * sin(iTime * 2.0 + uv.y * 6.0);
  fragColor = vec4(amber * glow, clamp(scan + vig + glow * 0.5, 0.0, 0.38));
}
`,
  "matrix-glow": `
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / max(iResolution.xy, vec2(1.0));
  float scan = 0.04 * (0.5 + 0.5 * sin(fragCoord.y * 3.14159));
  vec2 c = uv * 2.0 - 1.0;
  float vig = smoothstep(0.6, 1.5, dot(c, c)) * 0.2;
  vec3 green = vec3(0.18, 0.95, 0.48);
  float pulse = 0.05 + 0.015 * sin(iTime * 1.5);
  fragColor = vec4(green * pulse, clamp(scan + vig + pulse * 0.4, 0.0, 0.34));
}
`,
};

/** Build a complete WebGL fragment shader program for `cfg`, or `null` when turned off. */
export function buildFragmentShaderSource(
  cfg: GlslShaderConfig,
): string | null {
  if (cfg.preset === "off") return null;
  const body = cfg.preset === "custom"
    ? cfg.customGlsl.trim()
    : PRESET_BODIES[cfg.preset];
  if (!body) return null;
  const hasMain = /\bvoid\s+main\s*\(/.test(body);
  const footer = hasMain
    ? ""
    : `\nvoid main() {\n  vec4 col = vec4(0.0);\n  mainImage(col, gl_FragCoord.xy);\n  gl_FragColor = col;\n}\n`;
  return `${FRAGMENT_HEADER}\n${body}\n${footer}`;
}

/** Parse a CSS hex color (`#7fd8c2`) into normalized `[r, g, b]` in `0..1` for GLSL uniforms. */
export function hexToRgbVec3(hex: string): [number, number, number] {
  const c = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(c)) return [0.5, 0.85, 0.76];
  return [
    parseInt(c.slice(0, 2), 16) / 255,
    parseInt(c.slice(2, 4), 16) / 255,
    parseInt(c.slice(4, 6), 16) / 255,
  ];
}
