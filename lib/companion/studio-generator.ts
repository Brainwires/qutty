/**
 * Companion Studio rebrand generator: turns a structured {@linkcode CompanionStudioRecipe}
 * (silhouette, palette, accessory, bubble/glass tint, manifest metadata) into a complete set of
 * crisp, zero-script SVGs for every Qutty companion mood (`idle`, `happy`, `thinking`, …, `blush`,
 * `blink`, `listening`, `speaking`, plus `speak-0`..`speak-3` lip-sync mouth frames), `look.json`,
 * `look.css`, and `studio.json`.
 *
 * Pure and client-safe.
 *
 * @module
 */

import {
  builtinLook,
  isLookId,
  LOOK_DEFAULT_SIZE,
  LOOK_LIMITS,
} from "./looks.ts";
import { STUDIO_RECIPE_FILE } from "./studio-zip.ts";

export type StudioSilhouette =
  | "bead"
  | "bubbles"
  | "puppy"
  | "kitten"
  | "mooey"
  | "bot";

export type StudioAccessory =
  | "none"
  | "halo"
  | "crown"
  | "headphones"
  | "glasses"
  | "bowtie"
  | "antenna"
  | "sprout";

export interface CompanionStudioPalette {
  readonly primary: string;
  readonly highlight: string;
  readonly shadow: string;
  readonly accent: string;
  readonly muzzle: string;
  readonly eyeWhite: string;
  readonly pupil: string;
  readonly stroke: string;
  readonly cheek: string;
  readonly glassTint: string;
}

export interface CompanionStudioRecipe {
  readonly v: 1;
  readonly id: string;
  readonly name: string;
  readonly author: string;
  readonly version: string;
  readonly description: string;
  readonly silhouette: StudioSilhouette;
  readonly accessory: StudioAccessory;
  readonly size: { readonly w: number; readonly h: number };
  readonly palette: CompanionStudioPalette;
}

export interface StudioPreset {
  readonly id: string;
  readonly label: string;
  readonly recipe: CompanionStudioRecipe;
}

export const STUDIO_SILHOUETTES: readonly {
  readonly id: StudioSilhouette;
  readonly label: string;
}[] = [
  { id: "bead", label: "Cutie Orb" },
  { id: "bubbles", label: "Bubbles" },
  { id: "puppy", label: "Floppy Puppy" },
  { id: "kitten", label: "Pointed Kitten" },
  { id: "mooey", label: "Mooey Cow" },
  { id: "bot", label: "Cyber Bot" },
];

export const STUDIO_ACCESSORIES: readonly {
  readonly id: StudioAccessory;
  readonly label: string;
}[] = [
  { id: "none", label: "None" },
  { id: "headphones", label: "Headphones" },
  { id: "glasses", label: "Glasses" },
  { id: "crown", label: "Crown" },
  { id: "halo", label: "Halo" },
  { id: "bowtie", label: "Bowtie" },
  { id: "antenna", label: "Antenna" },
  { id: "sprout", label: "Sprout" },
];

export const STUDIO_PRESETS: readonly StudioPreset[] = [
  {
    id: "neon-mint",
    label: "Neon Mint",
    recipe: {
      v: 1,
      id: "neon-mint",
      name: "Neon Mint",
      author: "",
      version: "1.0",
      description: "A glowing mint-teal rebrand of Qutty's companion.",
      silhouette: "bead",
      accessory: "headphones",
      size: { ...LOOK_DEFAULT_SIZE },
      palette: {
        primary: "#38d9c0",
        highlight: "#c6fff5",
        shadow: "#156e65",
        accent: "#2dd4bf",
        muzzle: "#d8fff8",
        eyeWhite: "#ffffff",
        pupil: "#0f2027",
        stroke: "#0f2027",
        cheek: "#fb7185",
        glassTint: "#2dd4bf",
      },
    },
  },
  {
    id: "cyber-fox",
    label: "Cyber Fox",
    recipe: {
      v: 1,
      id: "cyber-fox",
      name: "Cyber Fox",
      author: "",
      version: "1.0",
      description: "An amber fox-eared companion with sleek specs.",
      silhouette: "kitten",
      accessory: "glasses",
      size: { ...LOOK_DEFAULT_SIZE },
      palette: {
        primary: "#f97316",
        highlight: "#fed7aa",
        shadow: "#9a3412",
        accent: "#fb923c",
        muzzle: "#fff7ed",
        eyeWhite: "#ffffff",
        pupil: "#1e1b4b",
        stroke: "#29180d",
        cheek: "#fb7185",
        glassTint: "#f97316",
      },
    },
  },
  {
    id: "midnight-pup",
    label: "Midnight Pup",
    recipe: {
      v: 1,
      id: "midnight-pup",
      name: "Midnight Pup",
      author: "",
      version: "1.0",
      description: "A royal-indigo puppy with a golden crown.",
      silhouette: "puppy",
      accessory: "crown",
      size: { ...LOOK_DEFAULT_SIZE },
      palette: {
        primary: "#818cf8",
        highlight: "#e0e7ff",
        shadow: "#3730a3",
        accent: "#4f46e5",
        muzzle: "#eef2ff",
        eyeWhite: "#ffffff",
        pupil: "#1e1b4b",
        stroke: "#1e1b4b",
        cheek: "#f472b6",
        glassTint: "#818cf8",
      },
    },
  },
  {
    id: "sakura-bubbles",
    label: "Sakura Bubbles",
    recipe: {
      v: 1,
      id: "sakura-bubbles",
      name: "Sakura Bubbles",
      author: "",
      version: "1.0",
      description: "Soft pink blossom bubbles with a sprout.",
      silhouette: "bubbles",
      accessory: "sprout",
      size: { ...LOOK_DEFAULT_SIZE },
      palette: {
        primary: "#f472b6",
        highlight: "#fce7f3",
        shadow: "#be185d",
        accent: "#fb7185",
        muzzle: "#fff1f2",
        eyeWhite: "#ffffff",
        pupil: "#3b0724",
        stroke: "#4c0519",
        cheek: "#fb7185",
        glassTint: "#f472b6",
      },
    },
  },
  {
    id: "golden-bot",
    label: "Golden Bot",
    recipe: {
      v: 1,
      id: "golden-bot",
      name: "Golden Bot",
      author: "",
      version: "1.0",
      description: "A friendly studio bot with a signal antenna.",
      silhouette: "bot",
      accessory: "antenna",
      size: { ...LOOK_DEFAULT_SIZE },
      palette: {
        primary: "#fbbf24",
        highlight: "#fef3c7",
        shadow: "#b45309",
        accent: "#38bdf8",
        muzzle: "#1e293b",
        eyeWhite: "#f8fafc",
        pupil: "#0f172a",
        stroke: "#1e293b",
        cheek: "#fb7185",
        glassTint: "#fbbf24",
      },
    },
  },
  {
    id: "mint-mooey",
    label: "Mint Cow",
    recipe: {
      v: 1,
      id: "mint-mooey",
      name: "Mint Cow",
      author: "",
      version: "1.0",
      description: "A mint-cream cow with a dapper bowtie.",
      silhouette: "mooey",
      accessory: "bowtie",
      size: { ...LOOK_DEFAULT_SIZE },
      palette: {
        primary: "#ecfdf5",
        highlight: "#ffffff",
        shadow: "#a7f3d0",
        accent: "#10b981",
        muzzle: "#fbcfe8",
        eyeWhite: "#ffffff",
        pupil: "#064e3b",
        stroke: "#064e3b",
        cheek: "#f472b6",
        glassTint: "#10b981",
      },
    },
  },
];

/** Default starter recipe for Companion Studio. */
export function defaultStudioRecipe(): CompanionStudioRecipe {
  return structuredClone(STUDIO_PRESETS[0].recipe);
}

/** Convert an arbitrary display name into a valid, non-built-in look slug id. */
export function slugifyLookId(raw: string): string {
  let slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44);
  if (!slug || slug.length < 2) slug = "my-companion";
  if (builtinLook(slug)) slug = `${slug}-custom`;
  return isLookId(slug) ? slug : "my-companion";
}

function safeHex(color: string, fallback: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color.trim()) ? color.trim() : fallback;
}

/** Validate and normalize a studio recipe parsed from `studio.json` or form state. */
export function sanitizeStudioRecipe(
  raw: unknown,
): CompanionStudioRecipe | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const def = defaultStudioRecipe();
  const id = typeof r.id === "string" && isLookId(r.id) && !builtinLook(r.id)
    ? r.id
    : slugifyLookId(typeof r.name === "string" ? r.name : def.name);
  const name = typeof r.name === "string" && r.name.trim()
    ? r.name.trim().slice(0, 40)
    : def.name;
  const silhouette = STUDIO_SILHOUETTES.some((s) => s.id === r.silhouette)
    ? (r.silhouette as StudioSilhouette)
    : def.silhouette;
  const accessory = STUDIO_ACCESSORIES.some((a) => a.id === r.accessory)
    ? (r.accessory as StudioAccessory)
    : def.accessory;
  const sizeObj = (r.size && typeof r.size === "object")
    ? (r.size as Record<string, unknown>)
    : {};
  const clamp = (v: unknown, fb: number) =>
    typeof v === "number" && Number.isFinite(v)
      ? Math.max(
        LOOK_LIMITS.minSize,
        Math.min(LOOK_LIMITS.maxSize, Math.round(v)),
      )
      : fb;
  const p = (r.palette && typeof r.palette === "object")
    ? (r.palette as Record<string, unknown>)
    : {};
  return {
    v: 1,
    id,
    name,
    author: typeof r.author === "string" ? r.author.trim().slice(0, 60) : "",
    version: typeof r.version === "string" && r.version.trim()
      ? r.version.trim().slice(0, 20)
      : "1.0",
    description: typeof r.description === "string"
      ? r.description.trim().slice(0, 200)
      : "",
    silhouette,
    accessory,
    size: {
      w: clamp(sizeObj.w, LOOK_DEFAULT_SIZE.w),
      h: clamp(sizeObj.h, LOOK_DEFAULT_SIZE.h),
    },
    palette: {
      primary: safeHex(String(p.primary ?? ""), def.palette.primary),
      highlight: safeHex(String(p.highlight ?? ""), def.palette.highlight),
      shadow: safeHex(String(p.shadow ?? ""), def.palette.shadow),
      accent: safeHex(String(p.accent ?? ""), def.palette.accent),
      muzzle: safeHex(String(p.muzzle ?? ""), def.palette.muzzle),
      eyeWhite: safeHex(String(p.eyeWhite ?? ""), def.palette.eyeWhite),
      pupil: safeHex(String(p.pupil ?? ""), def.palette.pupil),
      stroke: safeHex(String(p.stroke ?? ""), def.palette.stroke),
      cheek: safeHex(String(p.cheek ?? ""), def.palette.cheek),
      glassTint: safeHex(String(p.glassTint ?? ""), def.palette.glassTint),
    },
  };
}

/** All moods + lip-sync mouth frames generated automatically by Companion Studio. */
export const STUDIO_GENERATED_MOODS = [
  "idle",
  "happy",
  "sad",
  "surprised",
  "thinking",
  "sleepy",
  "neutral",
  "attention",
  "success",
  "confused",
  "mad",
  "excited",
  "love",
  "shocked",
  "wow",
  "blush",
  "hot",
  "sleeping",
  "blink",
  "listening",
  "speaking",
  "speak-0",
  "speak-1",
  "speak-2",
  "speak-3",
] as const;

export type StudioMoodName = typeof STUDIO_GENERATED_MOODS[number];

function renderSilhouetteSvg(
  silhouette: StudioSilhouette,
  p: CompanionStudioPalette,
): string {
  switch (silhouette) {
    case "bubbles": {
      const bubbles: readonly [number, number, number][] = [
        [64, 58, 12],
        [80, 52, 13],
        [96, 58, 12],
        [56, 74, 12],
        [104, 74, 12],
        [63, 92, 12],
        [80, 96, 13],
        [97, 92, 12],
        [80, 75, 22],
      ];
      const circles = bubbles.map(([cx, cy, r]) =>
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#st-head)" stroke="${p.shadow}" stroke-width="1.2"/>`
      ).join("");
      return `<circle cx="80" cy="76" r="27" fill="${p.shadow}" opacity="0.45"/>${circles}`;
    }
    case "puppy":
      return `
        <path d="M55 57 C46 59 41 68 40 79 C39.5 87 43 92 48 91.5 C53 91 55.5 84 56 74 Z" fill="${p.accent}" stroke="${p.stroke}" stroke-width="1.5"/>
        <path d="M105 57 C114 59 119 68 120 79 C120.5 87 117 92 112 91.5 C107 91 104.5 84 104 74 Z" fill="${p.accent}" stroke="${p.stroke}" stroke-width="1.5"/>
        <path d="M80 47 C94 47 104 54 106.5 66 C108.4 75 107.6 86 103.5 94.5 C98.5 102 90 104.5 80 104.5 C70 104.5 61.5 102 56.5 94.5 C52.4 86 51.6 75 53.5 66 C56 54 66 47 80 47 Z" fill="url(#st-head)" stroke="${p.stroke}" stroke-width="1.5"/>
        <ellipse cx="67" cy="71" rx="11" ry="10" fill="${p.accent}" opacity="0.45"/>
        <ellipse cx="80" cy="90" rx="16" ry="10" fill="${p.muzzle}"/>
        <ellipse cx="80" cy="82" rx="5.2" ry="3.2" fill="${p.stroke}"/>`;
    case "kitten":
      return `
        <path d="M54 61 L55 36 L70 50 Z" fill="url(#st-head)" stroke="${p.stroke}" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M57 56 L58 41 L67 49 Z" fill="${p.cheek}" opacity="0.7"/>
        <path d="M106 61 L105 36 L90 50 Z" fill="url(#st-head)" stroke="${p.stroke}" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M103 56 L102 41 L93 49 Z" fill="${p.cheek}" opacity="0.7"/>
        <path d="M80 48 C95 48 106 56 108 69 C109.5 79 107 90 101.5 96.5 C95.8 102.5 88.5 104 80 104 C71.5 104 64.2 102.5 58.5 96.5 C53 90 50.5 79 52 69 C54 56 65 48 80 48 Z" fill="url(#st-head)" stroke="${p.stroke}" stroke-width="1.5"/>
        <path d="M74 50 L76 56 M80 49 L80 57 M86 50 L84 56" stroke="${p.accent}" stroke-width="2" stroke-linecap="round"/>
        <ellipse cx="80" cy="89" rx="14" ry="9" fill="${p.muzzle}"/>
        <path d="M77 82 L83 82 L80 85.5 Z" fill="${p.cheek}"/>
        <path d="M55 81 L42 80 M54 86 L41 87 M105 81 L118 80 M106 86 L119 87" stroke="${p.stroke}" stroke-width="1.3" stroke-linecap="round" opacity="0.65"/>`;
    case "mooey":
      return `
        <ellipse cx="50" cy="64" rx="9" ry="5" transform="rotate(-20 50 64)" fill="${p.primary}" stroke="${p.stroke}" stroke-width="1.4"/>
        <ellipse cx="110" cy="64" rx="9" ry="5" transform="rotate(20 110 64)" fill="${p.primary}" stroke="${p.stroke}" stroke-width="1.4"/>
        <path d="M63 51 C60.5 46.5 60 41.5 61.5 38 C65 41 68 45 70 49 Z" fill="#fef3c7" stroke="${p.stroke}" stroke-width="1.3"/>
        <path d="M97 51 C99.5 46.5 100 41.5 98.5 38 C95 41 92 45 90 49 Z" fill="#fef3c7" stroke="${p.stroke}" stroke-width="1.3"/>
        <path d="M80 45 C91 45 100 49 102.5 58 C105 66 106 76 105.5 86 C105 97 95 104.5 80 104.5 C65 104.5 55 97 54.5 86 C54 76 55 66 57.5 58 C60 49 69 45 80 45 Z" fill="url(#st-head)" stroke="${p.stroke}" stroke-width="1.5"/>
        <ellipse cx="64" cy="61" rx="9" ry="7" fill="${p.accent}" opacity="0.65"/>
        <ellipse cx="97" cy="57" rx="7" ry="6" fill="${p.accent}" opacity="0.65"/>
        <ellipse cx="80" cy="92" rx="22" ry="12.5" fill="${p.muzzle}" stroke="${p.stroke}" stroke-width="1.2"/>
        <ellipse cx="68" cy="93" rx="2" ry="1.3" fill="${p.stroke}" opacity="0.5"/>
        <ellipse cx="92" cy="93" rx="2" ry="1.3" fill="${p.stroke}" opacity="0.5"/>`;
    case "bot":
      return `
        <rect x="47" y="66" width="6" height="16" rx="3" fill="${p.accent}" stroke="${p.stroke}" stroke-width="1.3"/>
        <rect x="107" y="66" width="6" height="16" rx="3" fill="${p.accent}" stroke="${p.stroke}" stroke-width="1.3"/>
        <rect x="52" y="48" width="56" height="54" rx="18" fill="url(#st-head)" stroke="${p.stroke}" stroke-width="1.8"/>
        <rect x="58" y="58" width="44" height="30" rx="11" fill="${p.muzzle}" opacity="0.92"/>`;
    default:
      return `<circle cx="80" cy="76" r="29" fill="url(#st-head)" stroke="${p.stroke}" stroke-width="1.4" stroke-opacity="0.35"/>`;
  }
}

function renderAccessorySvg(
  accessory: StudioAccessory,
  p: CompanionStudioPalette,
): string {
  switch (accessory) {
    case "halo":
      return `<ellipse cx="80" cy="39" rx="18" ry="4.2" fill="none" stroke="#fde047" stroke-width="2.8" opacity="0.95"/>`;
    case "crown":
      return `<path d="M64 49 L67 36 L74 43 L80 34 L86 43 L93 36 L96 49 Z" fill="#fbbf24" stroke="#92400e" stroke-width="1.4" stroke-linejoin="round"/>`;
    case "headphones":
      return `
        <path d="M51 70 A29 29 0 0 1 109 70" fill="none" stroke="${p.stroke}" stroke-width="4" stroke-linecap="round"/>
        <rect x="45" y="64" width="8" height="19" rx="4" fill="${p.accent}" stroke="${p.stroke}" stroke-width="1.5"/>
        <rect x="107" y="64" width="8" height="19" rx="4" fill="${p.accent}" stroke="${p.stroke}" stroke-width="1.5"/>`;
    case "glasses":
      return `
        <rect x="59" y="63" width="18" height="15" rx="5" fill="none" stroke="${p.stroke}" stroke-width="2"/>
        <rect x="83" y="63" width="18" height="15" rx="5" fill="none" stroke="${p.stroke}" stroke-width="2"/>
        <line x1="77" y1="70" x2="83" y2="70" stroke="${p.stroke}" stroke-width="2"/>`;
    case "bowtie":
      return `
        <path d="M68 103 L78 107 L68 111 Z M92 103 L82 107 L92 111 Z" fill="${p.accent}" stroke="${p.stroke}" stroke-width="1.2" stroke-linejoin="round"/>
        <circle cx="80" cy="107" r="3" fill="${p.highlight}" stroke="${p.stroke}" stroke-width="1.2"/>`;
    case "antenna":
      return `
        <line x1="80" y1="47" x2="80" y2="37" stroke="${p.stroke}" stroke-width="2.2" stroke-linecap="round"/>
        <circle cx="80" cy="36" r="4" fill="${p.accent}" stroke="${p.stroke}" stroke-width="1.3"/>`;
    case "sprout":
      return `
        <path d="M80 48 Q80 40 78 36" fill="none" stroke="#15803d" stroke-width="2" stroke-linecap="round"/>
        <path d="M79 41 C72 36 69 40 73 43 C76 44 78 43 79 41 Z" fill="#4ade80" stroke="#15803d" stroke-width="1.1"/>
        <path d="M80 40 C87 34 91 39 86 42 C83 43 81 42 80 40 Z" fill="#22c55e" stroke="#15803d" stroke-width="1.1"/>`;
    default:
      return "";
  }
}

function renderFaceForMood(
  mood: StudioMoodName,
  p: CompanionStudioPalette,
): string {
  const closedEyes = mood === "blink" || mood === "sleepy" ||
    mood === "sleeping";
  const hearts = mood === "love";
  const wideEyes = mood === "surprised" || mood === "shocked" ||
    mood === "wow" || mood === "excited";
  const eyeRy = wideEyes ? 9.6 : mood === "mad" ? 7.2 : 8.5;

  let brows =
    `<path d="M61 60 Q68 55 76 59" /><path d="M84 59 Q92 55 99 60" />`;
  if (mood === "mad") {
    brows = `<path d="M62 58 L77 63" /><path d="M83 63 L98 58" />`;
  } else if (mood === "sad") {
    brows = `<path d="M61 63 L76 57.5" /><path d="M84 57.5 L99 63" />`;
  } else if (mood === "confused" || mood === "thinking") {
    brows = `<path d="M61 60 Q68 55 76 59" /><path d="M84 61 Q92 61 99 63" />`;
  } else if (closedEyes) {
    brows = `<path d="M61 62 Q68 60 76 62" /><path d="M84 62 Q92 60 99 62" />`;
  }

  let eyes: string;
  if (closedEyes) {
    eyes =
      `<path d="M63 73 Q70 76 77 73" fill="none" stroke="${p.stroke}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<path d="M83 73 Q90 76 97 73" fill="none" stroke="${p.stroke}" stroke-width="2.4" stroke-linecap="round"/>`;
  } else if (hearts) {
    eyes =
      `<ellipse cx="70" cy="72" rx="7.2" ry="8.5" fill="${p.eyeWhite}" stroke="${p.stroke}" stroke-width="1.3"/>` +
      `<ellipse cx="90" cy="72" rx="7.2" ry="8.5" fill="${p.eyeWhite}" stroke="${p.stroke}" stroke-width="1.3"/>` +
      `<path d="M70 76 C64 72 67 66 70 70 C73 66 76 72 70 76 Z" fill="#f43f5e"/>` +
      `<path d="M90 76 C84 72 87 66 90 70 C93 66 96 72 90 76 Z" fill="#f43f5e"/>`;
  } else {
    const dxL = mood === "thinking" ? 2.2 : mood === "blush" ? -2 : 1.4;
    const dxR = mood === "thinking" ? 2.2 : mood === "blush" ? -2 : -1.4;
    const dy = mood === "thinking"
      ? -2.2
      : mood === "sad" || mood === "blush"
      ? 2.2
      : 1.2;
    const pr = mood === "shocked" ? 2.2 : 3.4;
    eyes =
      `<ellipse cx="70" cy="72" rx="7.2" ry="${eyeRy}" fill="${p.eyeWhite}" stroke="${p.stroke}" stroke-width="1.3"/>` +
      `<ellipse cx="90" cy="72" rx="7.2" ry="${eyeRy}" fill="${p.eyeWhite}" stroke="${p.stroke}" stroke-width="1.3"/>` +
      `<circle cx="${70 + dxL}" cy="${72 + dy}" r="${pr}" fill="${p.pupil}"/>` +
      `<circle cx="${90 + dxR}" cy="${72 + dy}" r="${pr}" fill="${p.pupil}"/>` +
      `<circle cx="${68.6 + dxL}" cy="${70.6 + dy}" r="1.15" fill="#ffffff"/>` +
      `<circle cx="${88.6 + dxR}" cy="${70.6 + dy}" r="1.15" fill="#ffffff"/>`;
  }

  let mouth =
    `<path d="M74 89 Q80 93 86 89" fill="none" stroke="${p.stroke}" stroke-width="2.2" stroke-linecap="round"/>`;
  if (mood === "happy" || mood === "success" || mood === "excited") {
    mouth =
      `<path d="M69 86 Q80 100 91 86 Z" fill="${p.stroke}" stroke="${p.stroke}" stroke-width="1.5" stroke-linejoin="round"/>`;
  } else if (mood === "sad" || mood === "mad") {
    mouth =
      `<path d="M72 93 Q80 86 88 93" fill="none" stroke="${p.stroke}" stroke-width="2.2" stroke-linecap="round"/>`;
  } else if (mood === "confused") {
    mouth =
      `<path d="M71 90 Q76 86 80 90 Q84 94 89 89" fill="none" stroke="${p.stroke}" stroke-width="2.1" stroke-linecap="round"/>`;
  } else if (mood === "surprised" || mood === "attention" || mood === "wow") {
    mouth = `<ellipse cx="80" cy="91" rx="4.2" ry="5" fill="${p.stroke}"/>`;
  } else if (mood === "shocked") {
    mouth = `<ellipse cx="80" cy="91" rx="5.2" ry="6.6" fill="${p.stroke}"/>`;
  } else if (mood === "speaking" || mood === "speak-2") {
    mouth = `<ellipse cx="80" cy="91" rx="5.5" ry="4.2" fill="${p.stroke}"/>`;
  } else if (mood === "speak-0") {
    mouth =
      `<path d="M74 90 Q80 91.5 86 90" fill="none" stroke="${p.stroke}" stroke-width="2.2" stroke-linecap="round"/>`;
  } else if (mood === "speak-1") {
    mouth = `<ellipse cx="80" cy="90.5" rx="4.2" ry="2.4" fill="${p.stroke}"/>`;
  } else if (mood === "speak-3") {
    mouth = `<ellipse cx="80" cy="91" rx="6.5" ry="5.8" fill="${p.stroke}"/>`;
  } else if (mood === "sleepy" || mood === "sleeping") {
    mouth = `<ellipse cx="80" cy="90.5" rx="3" ry="2.2" fill="${p.stroke}"/>`;
  }

  const showCheeks = mood === "happy" || mood === "blush" || mood === "love" ||
    mood === "excited" || mood === "success" || mood === "hot";
  const cheeks = showCheeks
    ? `<ellipse cx="61" cy="84" rx="6.2" ry="3.5" fill="${p.cheek}" opacity="${
      mood === "blush" || mood === "hot" ? "0.65" : "0.4"
    }"/><ellipse cx="99" cy="84" rx="6.2" ry="3.5" fill="${p.cheek}" opacity="${
      mood === "blush" || mood === "hot" ? "0.65" : "0.4"
    }"/>`
    : "";

  let extra = "";
  if (mood === "sleepy" || mood === "sleeping") {
    extra =
      `<text x="101" y="47" font-family="sans-serif" font-weight="700" font-size="11" fill="${p.highlight}">z</text>` +
      `<text x="108" y="39" font-family="sans-serif" font-weight="700" font-size="8.5" fill="${p.highlight}" opacity="0.8">z</text>`;
  } else if (mood === "listening") {
    extra =
      `<circle cx="80" cy="76" r="33" fill="none" stroke="${p.accent}" stroke-width="2" stroke-dasharray="4 4" opacity="0.75"/>`;
  } else if (mood === "thinking") {
    extra =
      `<circle cx="105" cy="46" r="2.2" fill="${p.highlight}"/><circle cx="110" cy="40" r="3.2" fill="${p.highlight}"/>`;
  } else if (mood === "attention") {
    extra =
      `<text x="106" y="48" font-family="sans-serif" font-weight="800" font-size="14" fill="#fbbf24">!</text>`;
  }

  return `
    ${cheeks}
    <g fill="none" stroke="${p.stroke}" stroke-width="2.4" stroke-linecap="round">${brows}</g>
    ${eyes}
    ${mouth}
    ${extra}`;
}

/** Render a standalone, zero-script SVG string for one mood of a Companion Studio recipe. */
export function renderStudioMoodSvg(
  recipe: CompanionStudioRecipe,
  mood: StudioMoodName,
): string {
  const p = recipe.palette;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="42 28 76 86" width="${recipe.size.w}" height="${recipe.size.h}">
  <defs>
    <radialGradient id="st-head" cx="0.36" cy="0.30" r="0.76">
      <stop offset="0" stop-color="${p.highlight}"/>
      <stop offset="0.45" stop-color="${p.primary}"/>
      <stop offset="1" stop-color="${p.shadow}"/>
    </radialGradient>
  </defs>
  ${renderSilhouetteSvg(recipe.silhouette, p)}
  ${renderFaceForMood(mood, p)}
  ${renderAccessorySvg(recipe.accessory, p)}
</svg>
`;
}

/** Build scoped `look.css` giving the companion's glass card & bubble the recipe's accent tint. */
function renderStudioLookCss(recipe: CompanionStudioRecipe): string {
  return `/* Generated by Qutty Companion Studio */
.companion-bubble {
  border-color: ${recipe.palette.glassTint};
}
`;
}

export interface StudioAssetOverride {
  /** Extension without dot: svg | png | webp | gif. */
  readonly ext: "svg" | "png" | "webp" | "gif";
  readonly bytes: Uint8Array;
}

/**
 * Produce the complete validated file map (`look.json`, `studio.json`, `look.css`, and every mood
 * + lip-sync frame, respecting any user-uploaded per-mood image overrides).
 */
export function buildStudioLookFiles(
  recipe: CompanionStudioRecipe,
  overrides: Readonly<Record<string, StudioAssetOverride>> = {},
): Map<string, Uint8Array> {
  const enc = new TextEncoder();
  const files = new Map<string, Uint8Array>();

  const manifest = {
    id: recipe.id,
    name: recipe.name,
    author: recipe.author,
    version: recipe.version || "1.0",
    description: recipe.description,
    size: recipe.size,
  };
  files.set("look.json", enc.encode(`${JSON.stringify(manifest, null, 2)}\n`));
  files.set(
    STUDIO_RECIPE_FILE,
    enc.encode(`${JSON.stringify(recipe, null, 2)}\n`),
  );
  files.set("look.css", enc.encode(renderStudioLookCss(recipe)));

  for (const mood of STUDIO_GENERATED_MOODS) {
    const custom = overrides[mood];
    if (custom) {
      files.set(`${mood}.${custom.ext}`, custom.bytes);
    } else {
      files.set(`${mood}.svg`, enc.encode(renderStudioMoodSvg(recipe, mood)));
    }
  }
  return files;
}
