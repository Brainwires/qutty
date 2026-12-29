/**
 * Qutty's 25 human companion archetypes, parametric appearance traits, color palettes,
 * sanitization helpers, and pure SVG geometry/serializer.
 *
 * Pure and client-safe: used by `app/companion/human-face.tsx`,
 * `app/companion/human-appearance-editor.tsx`, and Companion Studio SVG export.
 *
 * @module
 */

import type { FaceMood } from "./face-machine.ts";
import { mouthShape } from "./lip-sync.ts";

// ---------------------------------------------------------------------------------------------
// Trait types & option arrays
// ---------------------------------------------------------------------------------------------

export const HUMAN_HEAD_SHAPES = [
  "oval",
  "round",
  "square",
  "heart",
  "diamond",
  "long",
] as const;
export type HumanHeadShape = (typeof HUMAN_HEAD_SHAPES)[number];

export const HUMAN_NOSE_SHAPES = [
  "straight",
  "button",
  "broad",
  "aquiline",
  "upturned",
  "small",
] as const;
export type HumanNoseShape = (typeof HUMAN_NOSE_SHAPES)[number];

export const HUMAN_EYE_SHAPES = [
  "almond",
  "round",
  "hooded",
  "upturned",
  "wide",
  "narrow",
] as const;
export type HumanEyeShape = (typeof HUMAN_EYE_SHAPES)[number];

export const HUMAN_HAIR_STYLES = [
  "short-crop",
  "side-part",
  "curly-short",
  "afro",
  "long-straight",
  "long-wavy",
  "bob",
  "pixie",
  "ponytail",
  "top-bun",
  "braids",
  "fade",
  "pompadour",
  "messy",
  "buzz",
  "bald",
] as const;
export type HumanHairStyle = (typeof HUMAN_HAIR_STYLES)[number];

export const HUMAN_GLASSES = [
  "none",
  "round",
  "rectangular",
  "cat-eye",
  "aviator",
  "thick-rim",
  "rimless",
  "sunglasses",
] as const;
export type HumanGlasses = (typeof HUMAN_GLASSES)[number];

export const HUMAN_HATS = [
  "none",
  "baseball-cap",
  "beanie",
  "fedora",
  "beret",
  "headband",
  "turban",
  "crown",
  "headset",
] as const;
export type HumanHat = (typeof HUMAN_HATS)[number];

export const HUMAN_FACIAL_HAIR = [
  "none",
  "stubble",
  "short-beard",
  "full-beard",
  "mustache",
  "goatee",
] as const;
export type HumanFacialHair = (typeof HUMAN_FACIAL_HAIR)[number];

export const HUMAN_EARRINGS = ["none", "studs", "hoops"] as const;
export type HumanEarrings = (typeof HUMAN_EARRINGS)[number];

// ---------------------------------------------------------------------------------------------
// Curated hex color palettes
// ---------------------------------------------------------------------------------------------

export interface ColorSwatch {
  readonly id: string;
  readonly label: string;
  readonly hex: string;
}

export const SKIN_COLORS: readonly ColorSwatch[] = [
  { id: "porcelain", label: "Porcelain", hex: "#fce5d4" },
  { id: "ivory", label: "Ivory", hex: "#f5d3ba" },
  { id: "peach", label: "Warm Peach", hex: "#edc09e" },
  { id: "sand", label: "Light Sand", hex: "#e2b28b" },
  { id: "olive", label: "Golden Olive", hex: "#d49f74" },
  { id: "honey", label: "Warm Honey", hex: "#c68b5e" },
  { id: "caramel", label: "Caramel", hex: "#b07449" },
  { id: "chestnut", label: "Chestnut", hex: "#915b38" },
  { id: "mahogany", label: "Mahogany", hex: "#714228" },
  { id: "espresso", label: "Deep Espresso", hex: "#502e1d" },
];

export const HAIR_COLORS: readonly ColorSwatch[] = [
  { id: "jet", label: "Jet Black", hex: "#1b1c22" },
  { id: "espresso", label: "Dark Espresso", hex: "#35241b" },
  { id: "chestnut", label: "Chestnut", hex: "#5e3a24" },
  { id: "auburn", label: "Warm Auburn", hex: "#8a3c23" },
  { id: "copper", label: "Copper Ginger", hex: "#c2602d" },
  { id: "honey", label: "Honey Blonde", hex: "#d5a757" },
  { id: "platinum", label: "Platinum", hex: "#e7dec9" },
  { id: "silver", label: "Silver Gray", hex: "#a8b0bc" },
  { id: "indigo", label: "Midnight Blue", hex: "#2a436e" },
  { id: "plum", label: "Berry Plum", hex: "#7e3766" },
];

export const EYE_COLORS: readonly ColorSwatch[] = [
  { id: "brown", label: "Warm Brown", hex: "#593822" },
  { id: "amber", label: "Golden Amber", hex: "#9b6424" },
  { id: "hazel", label: "Hazel", hex: "#6f7739" },
  { id: "emerald", label: "Emerald", hex: "#2b7e5c" },
  { id: "ocean", label: "Ocean Blue", hex: "#2d74b0" },
  { id: "steel", label: "Steel Gray", hex: "#5c758a" },
  { id: "violet", label: "Indigo Violet", hex: "#5d4fa8" },
  { id: "obsidian", label: "Deep Obsidian", hex: "#24242b" },
];

export const GLASSES_COLORS: readonly ColorSwatch[] = [
  { id: "matte-black", label: "Matte Black", hex: "#1f242c" },
  { id: "tortoise", label: "Tortoiseshell", hex: "#6e4226" },
  { id: "gold", label: "Brushed Gold", hex: "#cfa352" },
  { id: "silver", label: "Brushed Silver", hex: "#98a4b3" },
  { id: "navy", label: "Deep Navy", hex: "#263f6b" },
  { id: "crimson", label: "Crimson", hex: "#9e2e3c" },
  { id: "teal", label: "Sea Glass", hex: "#2b7c74" },
  { id: "pearl", label: "Warm Pearl", hex: "#dfd8cc" },
];

export const HAT_COLORS: readonly ColorSwatch[] = [
  { id: "charcoal", label: "Charcoal", hex: "#2b323d" },
  { id: "crimson", label: "Crimson", hex: "#a83340" },
  { id: "forest", label: "Forest", hex: "#2d644c" },
  { id: "navy", label: "Navy", hex: "#2b4776" },
  { id: "mustard", label: "Ochre Gold", hex: "#c79434" },
  { id: "terracotta", label: "Terracotta", hex: "#b85a3a" },
  { id: "plum", label: "Plum", hex: "#673a6e" },
  { id: "ivory", label: "Ivory", hex: "#ddd6c7" },
];

export const COLLAR_COLORS: readonly ColorSwatch[] = [
  { id: "slate", label: "Slate", hex: "#384659" },
  { id: "teal", label: "Teal", hex: "#2c7a74" },
  { id: "coral", label: "Coral", hex: "#c75d4f" },
  { id: "indigo", label: "Indigo", hex: "#434c8f" },
  { id: "sage", label: "Sage", hex: "#4e7558" },
  { id: "burgundy", label: "Burgundy", hex: "#7d3145" },
  { id: "ochre", label: "Warm Ochre", hex: "#b58336" },
  { id: "charcoal", label: "Charcoal", hex: "#272d36" },
];

// ---------------------------------------------------------------------------------------------
// Archetypes (25 genuinely varied human faces)
// ---------------------------------------------------------------------------------------------

export type HumanArchetypeId =
  | "human-01"
  | "human-02"
  | "human-03"
  | "human-04"
  | "human-05"
  | "human-06"
  | "human-07"
  | "human-08"
  | "human-09"
  | "human-10"
  | "human-11"
  | "human-12"
  | "human-13"
  | "human-14"
  | "human-15"
  | "human-16"
  | "human-17"
  | "human-18"
  | "human-19"
  | "human-20"
  | "human-21"
  | "human-22"
  | "human-23"
  | "human-24"
  | "human-25";

export interface HumanAppearance {
  readonly archetypeId?: HumanArchetypeId;
  readonly headShape: HumanHeadShape;
  readonly skinColor: string;
  readonly hairStyle: HumanHairStyle;
  readonly hairColor: string;
  readonly eyeShape: HumanEyeShape;
  readonly eyeColor: string;
  readonly noseShape: HumanNoseShape;
  readonly glasses: HumanGlasses;
  readonly glassesColor: string;
  readonly hat: HumanHat;
  readonly hatColor: string;
  readonly facialHair: HumanFacialHair;
  readonly freckles: boolean;
  readonly earrings: HumanEarrings;
  readonly collarColor: string;
}

export interface HumanArchetype {
  readonly id: HumanArchetypeId;
  readonly name: string;
  readonly tagline: string;
  readonly tint: string;
  readonly appearance: HumanAppearance;
}

export const HUMAN_ARCHETYPES: readonly HumanArchetype[] = [
  {
    id: "human-01",
    name: "Maya",
    tagline: "Warm creative lead with round glasses & wavy chestnut hair",
    tint: "#4fa89b",
    appearance: {
      archetypeId: "human-01",
      headShape: "oval",
      skinColor: "#e2b28b",
      hairStyle: "long-wavy",
      hairColor: "#5e3a24",
      eyeShape: "almond",
      eyeColor: "#593822",
      noseShape: "straight",
      glasses: "round",
      glassesColor: "#cfa352",
      hat: "none",
      hatColor: "#2b323d",
      facialHair: "none",
      freckles: true,
      earrings: "studs",
      collarColor: "#2c7a74",
    },
  },
  {
    id: "human-02",
    name: "Liam",
    tagline: "Calm systems architect with side-part auburn hair & stubble",
    tint: "#4c79a8",
    appearance: {
      archetypeId: "human-02",
      headShape: "square",
      skinColor: "#f5d3ba",
      hairStyle: "side-part",
      hairColor: "#8a3c23",
      eyeShape: "hooded",
      eyeColor: "#2d74b0",
      noseShape: "aquiline",
      glasses: "rectangular",
      glassesColor: "#1f242c",
      hat: "none",
      hatColor: "#2b4776",
      facialHair: "stubble",
      freckles: true,
      earrings: "none",
      collarColor: "#384659",
    },
  },
  {
    id: "human-03",
    name: "Amara",
    tagline: "Bold designer with full afro, golden hoops & bright smile",
    tint: "#d9924c",
    appearance: {
      archetypeId: "human-03",
      headShape: "heart",
      skinColor: "#714228",
      hairStyle: "afro",
      hairColor: "#1b1c22",
      eyeShape: "wide",
      eyeColor: "#593822",
      noseShape: "broad",
      glasses: "none",
      glassesColor: "#cfa352",
      hat: "none",
      hatColor: "#c79434",
      facialHair: "none",
      freckles: false,
      earrings: "hoops",
      collarColor: "#b58336",
    },
  },
  {
    id: "human-04",
    name: "Kenji",
    tagline: "Late-night hacker in a studio headset & messy jet hair",
    tint: "#5a72d4",
    appearance: {
      archetypeId: "human-04",
      headShape: "diamond",
      skinColor: "#edc09e",
      hairStyle: "messy",
      hairColor: "#1b1c22",
      eyeShape: "narrow",
      eyeColor: "#24242b",
      noseShape: "straight",
      glasses: "thick-rim",
      glassesColor: "#1f242c",
      hat: "headset",
      hatColor: "#2b323d",
      facialHair: "none",
      freckles: false,
      earrings: "none",
      collarColor: "#434c8f",
    },
  },
  {
    id: "human-05",
    name: "Sofia",
    tagline: "Sharp strategist with sleek bob & crimson cat-eye frames",
    tint: "#c7586c",
    appearance: {
      archetypeId: "human-05",
      headShape: "heart",
      skinColor: "#d49f74",
      hairStyle: "bob",
      hairColor: "#35241b",
      eyeShape: "upturned",
      eyeColor: "#6f7739",
      noseShape: "upturned",
      glasses: "cat-eye",
      glassesColor: "#9e2e3c",
      hat: "none",
      hatColor: "#a83340",
      facialHair: "none",
      freckles: false,
      earrings: "studs",
      collarColor: "#7d3145",
    },
  },
  {
    id: "human-06",
    name: "Mateo",
    tagline: "Friendly builder with short crop, short beard & baseball cap",
    tint: "#d96b4e",
    appearance: {
      archetypeId: "human-06",
      headShape: "round",
      skinColor: "#c68b5e",
      hairStyle: "short-crop",
      hairColor: "#35241b",
      eyeShape: "round",
      eyeColor: "#593822",
      noseShape: "broad",
      glasses: "none",
      glassesColor: "#1f242c",
      hat: "baseball-cap",
      hatColor: "#a83340",
      facialHair: "short-beard",
      freckles: false,
      earrings: "none",
      collarColor: "#272d36",
    },
  },
  {
    id: "human-07",
    name: "Priya",
    tagline: "Thoughtful researcher with braided locks & warm amber eyes",
    tint: "#8c57b8",
    appearance: {
      archetypeId: "human-07",
      headShape: "oval",
      skinColor: "#b07449",
      hairStyle: "braids",
      hairColor: "#1b1c22",
      eyeShape: "almond",
      eyeColor: "#9b6424",
      noseShape: "aquiline",
      glasses: "rimless",
      glassesColor: "#cfa352",
      hat: "none",
      hatColor: "#673a6e",
      facialHair: "none",
      freckles: false,
      earrings: "hoops",
      collarColor: "#434c8f",
    },
  },
  {
    id: "human-08",
    name: "Rowan",
    tagline: "Artistic storyteller with platinum pixie cut & knit beanie",
    tint: "#5ca67c",
    appearance: {
      archetypeId: "human-08",
      headShape: "diamond",
      skinColor: "#fce5d4",
      hairStyle: "pixie",
      hairColor: "#e7dec9",
      eyeShape: "wide",
      eyeColor: "#2b7e5c",
      noseShape: "button",
      glasses: "none",
      glassesColor: "#98a4b3",
      hat: "beanie",
      hatColor: "#2d644c",
      facialHair: "none",
      freckles: true,
      earrings: "studs",
      collarColor: "#4e7558",
    },
  },
  {
    id: "human-09",
    name: "Zara",
    tagline: "Executive visionary with high top-bun & gold aviators",
    tint: "#c79a44",
    appearance: {
      archetypeId: "human-09",
      headShape: "long",
      skinColor: "#915b38",
      hairStyle: "top-bun",
      hairColor: "#1b1c22",
      eyeShape: "upturned",
      eyeColor: "#593822",
      noseShape: "straight",
      glasses: "aviator",
      glassesColor: "#cfa352",
      hat: "none",
      hatColor: "#c79434",
      facialHair: "none",
      freckles: false,
      earrings: "hoops",
      collarColor: "#272d36",
    },
  },
  {
    id: "human-10",
    name: "Omar",
    tagline: "Sharp DevOps lead with clean fade, goatee & navy collar",
    tint: "#3e8aa8",
    appearance: {
      archetypeId: "human-10",
      headShape: "square",
      skinColor: "#c68b5e",
      hairStyle: "fade",
      hairColor: "#1b1c22",
      eyeShape: "hooded",
      eyeColor: "#593822",
      noseShape: "aquiline",
      glasses: "none",
      glassesColor: "#1f242c",
      hat: "none",
      hatColor: "#2b4776",
      facialHair: "goatee",
      freckles: false,
      earrings: "none",
      collarColor: "#384659",
    },
  },
  {
    id: "human-11",
    name: "Chloe",
    tagline: "Energetic sprinter with copper ponytail, freckles & headband",
    tint: "#e07b54",
    appearance: {
      archetypeId: "human-11",
      headShape: "round",
      skinColor: "#fce5d4",
      hairStyle: "ponytail",
      hairColor: "#c2602d",
      eyeShape: "round",
      eyeColor: "#2b7e5c",
      noseShape: "upturned",
      glasses: "none",
      glassesColor: "#6e4226",
      hat: "headband",
      hatColor: "#b85a3a",
      facialHair: "none",
      freckles: true,
      earrings: "studs",
      collarColor: "#c75d4f",
    },
  },
  {
    id: "human-12",
    name: "Devon",
    tagline: "Warm jazz curator with curly short hair, mustache & beret",
    tint: "#9c62b5",
    appearance: {
      archetypeId: "human-12",
      headShape: "oval",
      skinColor: "#502e1d",
      hairStyle: "curly-short",
      hairColor: "#1b1c22",
      eyeShape: "almond",
      eyeColor: "#24242b",
      noseShape: "broad",
      glasses: "round",
      glassesColor: "#6e4226",
      hat: "beret",
      hatColor: "#673a6e",
      facialHair: "mustache",
      freckles: false,
      earrings: "studs",
      collarColor: "#7d3145",
    },
  },
  {
    id: "human-13",
    name: "Hana",
    tagline: "Minimalist designer with sleek long straight midnight hair",
    tint: "#4a78c2",
    appearance: {
      archetypeId: "human-13",
      headShape: "heart",
      skinColor: "#f5d3ba",
      hairStyle: "long-straight",
      hairColor: "#2a436e",
      eyeShape: "narrow",
      eyeColor: "#5c758a",
      noseShape: "small",
      glasses: "none",
      glassesColor: "#98a4b3",
      hat: "none",
      hatColor: "#2b4776",
      facialHair: "none",
      freckles: false,
      earrings: "studs",
      collarColor: "#384659",
    },
  },
  {
    id: "human-14",
    name: "Ezra",
    tagline: "Retro craftsperson with tall pompadour, fedora & dapper flair",
    tint: "#b88a44",
    appearance: {
      archetypeId: "human-14",
      headShape: "long",
      skinColor: "#e2b28b",
      hairStyle: "pompadour",
      hairColor: "#5e3a24",
      eyeShape: "hooded",
      eyeColor: "#6f7739",
      noseShape: "straight",
      glasses: "rectangular",
      glassesColor: "#6e4226",
      hat: "fedora",
      hatColor: "#2b323d",
      facialHair: "mustache",
      freckles: false,
      earrings: "none",
      collarColor: "#b58336",
    },
  },
  {
    id: "human-15",
    name: "Nadia",
    tagline: "Fearless security lead with buzz cut & cool dark sunglasses",
    tint: "#3ba89e",
    appearance: {
      archetypeId: "human-15",
      headShape: "diamond",
      skinColor: "#d49f74",
      hairStyle: "buzz",
      hairColor: "#35241b",
      eyeShape: "upturned",
      eyeColor: "#593822",
      noseShape: "small",
      glasses: "sunglasses",
      glassesColor: "#1f242c",
      hat: "none",
      hatColor: "#2b323d",
      facialHair: "none",
      freckles: false,
      earrings: "hoops",
      collarColor: "#2c7a74",
    },
  },
  {
    id: "human-16",
    name: "Tariq",
    tagline: "Wise mentor with bald crown, full beard & warm presence",
    tint: "#c77d48",
    appearance: {
      archetypeId: "human-16",
      headShape: "square",
      skinColor: "#915b38",
      hairStyle: "bald",
      hairColor: "#35241b",
      eyeShape: "round",
      eyeColor: "#593822",
      noseShape: "broad",
      glasses: "thick-rim",
      glassesColor: "#6e4226",
      hat: "none",
      hatColor: "#2b323d",
      facialHair: "full-beard",
      freckles: false,
      earrings: "none",
      collarColor: "#4e7558",
    },
  },
  {
    id: "human-17",
    name: "Freya",
    tagline: "Nordic architect with honey-blonde wavy hair & ocean eyes",
    tint: "#589cd6",
    appearance: {
      archetypeId: "human-17",
      headShape: "oval",
      skinColor: "#fce5d4",
      hairStyle: "long-wavy",
      hairColor: "#d5a757",
      eyeShape: "wide",
      eyeColor: "#2d74b0",
      noseShape: "button",
      glasses: "rimless",
      glassesColor: "#98a4b3",
      hat: "none",
      hatColor: "#ddd6c7",
      facialHair: "none",
      freckles: true,
      earrings: "studs",
      collarColor: "#384659",
    },
  },
  {
    id: "human-18",
    name: "Arthur",
    tagline: "Distinguished elder engineer with silver hair & full beard",
    tint: "#8a99ad",
    appearance: {
      archetypeId: "human-18",
      headShape: "long",
      skinColor: "#edc09e",
      hairStyle: "side-part",
      hairColor: "#a8b0bc",
      eyeShape: "hooded",
      eyeColor: "#5c758a",
      noseShape: "aquiline",
      glasses: "round",
      glassesColor: "#98a4b3",
      hat: "none",
      hatColor: "#2b323d",
      facialHair: "full-beard",
      freckles: false,
      earrings: "none",
      collarColor: "#384659",
    },
  },
  {
    id: "human-19",
    name: "Mei",
    tagline: "Playful indie dev with plum bob, tiny specs & cozy vibe",
    tint: "#b55d96",
    appearance: {
      archetypeId: "human-19",
      headShape: "round",
      skinColor: "#f5d3ba",
      hairStyle: "bob",
      hairColor: "#7e3766",
      eyeShape: "narrow",
      eyeColor: "#5d4fa8",
      noseShape: "small",
      glasses: "round",
      glassesColor: "#2b7c74",
      hat: "none",
      hatColor: "#673a6e",
      facialHair: "none",
      freckles: false,
      earrings: "studs",
      collarColor: "#2c7a74",
    },
  },
  {
    id: "human-20",
    name: "Kofi",
    tagline: "Cheerful team captain with crisp fade, bright grin & headset",
    tint: "#44a86e",
    appearance: {
      archetypeId: "human-20",
      headShape: "square",
      skinColor: "#502e1d",
      hairStyle: "fade",
      hairColor: "#1b1c22",
      eyeShape: "wide",
      eyeColor: "#24242b",
      noseShape: "broad",
      glasses: "none",
      glassesColor: "#cfa352",
      hat: "headset",
      hatColor: "#2d644c",
      facialHair: "short-beard",
      freckles: false,
      earrings: "none",
      collarColor: "#4e7558",
    },
  },
  {
    id: "human-21",
    name: "Rishi",
    tagline: "Serene mathematician in a royal turban with neat short beard",
    tint: "#c78b38",
    appearance: {
      archetypeId: "human-21",
      headShape: "oval",
      skinColor: "#b07449",
      hairStyle: "short-crop",
      hairColor: "#1b1c22",
      eyeShape: "almond",
      eyeColor: "#593822",
      noseShape: "straight",
      glasses: "rectangular",
      glassesColor: "#cfa352",
      hat: "turban",
      hatColor: "#2b4776",
      facialHair: "short-beard",
      freckles: false,
      earrings: "none",
      collarColor: "#b58336",
    },
  },
  {
    id: "human-22",
    name: "Clara",
    tagline: "Regal product director with silver top-bun & golden crown",
    tint: "#d9a844",
    appearance: {
      archetypeId: "human-22",
      headShape: "heart",
      skinColor: "#e2b28b",
      hairStyle: "top-bun",
      hairColor: "#a8b0bc",
      eyeShape: "almond",
      eyeColor: "#5d4fa8",
      noseShape: "upturned",
      glasses: "cat-eye",
      glassesColor: "#dfd8cc",
      hat: "crown",
      hatColor: "#c79434",
      facialHair: "none",
      freckles: false,
      earrings: "studs",
      collarColor: "#7d3145",
    },
  },
  {
    id: "human-23",
    name: "Malik",
    tagline: "Cool AI engineer with curly short hair, sunglasses & goatee",
    tint: "#4490c7",
    appearance: {
      archetypeId: "human-23",
      headShape: "diamond",
      skinColor: "#714228",
      hairStyle: "curly-short",
      hairColor: "#1b1c22",
      eyeShape: "narrow",
      eyeColor: "#593822",
      noseShape: "broad",
      glasses: "sunglasses",
      glassesColor: "#cfa352",
      hat: "none",
      hatColor: "#2b323d",
      facialHair: "goatee",
      freckles: false,
      earrings: "studs",
      collarColor: "#434c8f",
    },
  },
  {
    id: "human-24",
    name: "Astrid",
    tagline: "Warm explorer with braided copper hair, freckles & beanie",
    tint: "#d46c44",
    appearance: {
      archetypeId: "human-24",
      headShape: "round",
      skinColor: "#f5d3ba",
      hairStyle: "braids",
      hairColor: "#c2602d",
      eyeShape: "round",
      eyeColor: "#2b7e5c",
      noseShape: "button",
      glasses: "none",
      glassesColor: "#6e4226",
      hat: "beanie",
      hatColor: "#b85a3a",
      facialHair: "none",
      freckles: true,
      earrings: "none",
      collarColor: "#4e7558",
    },
  },
  {
    id: "human-25",
    name: "Elena",
    tagline: "Poised creative director with long straight hair & hoops",
    tint: "#cc5e6e",
    appearance: {
      archetypeId: "human-25",
      headShape: "long",
      skinColor: "#d49f74",
      hairStyle: "long-straight",
      hairColor: "#35241b",
      eyeShape: "upturned",
      eyeColor: "#9b6424",
      noseShape: "aquiline",
      glasses: "aviator",
      glassesColor: "#263f6b",
      hat: "none",
      hatColor: "#a83340",
      facialHair: "none",
      freckles: false,
      earrings: "hoops",
      collarColor: "#c75d4f",
    },
  },
];

const ARCHETYPE_BY_ID = new Map<string, HumanArchetype>(
  HUMAN_ARCHETYPES.map((a) => [a.id, a]),
);

// ---------------------------------------------------------------------------------------------
// Lookup, sanitization, merging & random generation
// ---------------------------------------------------------------------------------------------

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const SHORT_HEX_RE = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;

function normalizeHex(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim();
  if (HEX_COLOR_RE.test(s)) return s.toLowerCase();
  const short = SHORT_HEX_RE.exec(s);
  if (short) {
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`
      .toLowerCase();
  }
  return fallback;
}

function pickEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : fallback;
}

export function isHumanLookId(id: string): id is HumanArchetypeId {
  return ARCHETYPE_BY_ID.has(id);
}

export function getHumanArchetype(id: string): HumanArchetype | undefined {
  return ARCHETYPE_BY_ID.get(id);
}

export function defaultAppearanceForLook(lookId?: string): HumanAppearance {
  if (lookId) {
    const found = ARCHETYPE_BY_ID.get(lookId);
    if (found) return { ...found.appearance };
  }
  return { ...HUMAN_ARCHETYPES[0].appearance };
}

export function sanitizeHumanAppearance(
  raw: unknown,
  fallback?: HumanAppearance,
): HumanAppearance {
  const base = fallback ?? HUMAN_ARCHETYPES[0].appearance;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...base };
  }
  const r = raw as Record<string, unknown>;
  const archetypeId = typeof r.archetypeId === "string" &&
      isHumanLookId(r.archetypeId)
    ? r.archetypeId
    : base.archetypeId;

  return {
    ...(archetypeId ? { archetypeId } : {}),
    headShape: pickEnum(r.headShape, HUMAN_HEAD_SHAPES, base.headShape),
    skinColor: normalizeHex(r.skinColor, base.skinColor),
    hairStyle: pickEnum(r.hairStyle, HUMAN_HAIR_STYLES, base.hairStyle),
    hairColor: normalizeHex(r.hairColor, base.hairColor),
    eyeShape: pickEnum(r.eyeShape, HUMAN_EYE_SHAPES, base.eyeShape),
    eyeColor: normalizeHex(r.eyeColor, base.eyeColor),
    noseShape: pickEnum(r.noseShape, HUMAN_NOSE_SHAPES, base.noseShape),
    glasses: pickEnum(r.glasses, HUMAN_GLASSES, base.glasses),
    glassesColor: normalizeHex(r.glassesColor, base.glassesColor),
    hat: pickEnum(r.hat, HUMAN_HATS, base.hat),
    hatColor: normalizeHex(r.hatColor, base.hatColor),
    facialHair: pickEnum(r.facialHair, HUMAN_FACIAL_HAIR, base.facialHair),
    freckles: typeof r.freckles === "boolean" ? r.freckles : base.freckles,
    earrings: pickEnum(r.earrings, HUMAN_EARRINGS, base.earrings),
    collarColor: normalizeHex(r.collarColor, base.collarColor),
  };
}

export function mergeHumanAppearance(
  base: HumanAppearance,
  patch: Partial<HumanAppearance>,
): HumanAppearance {
  return sanitizeHumanAppearance({ ...base, ...patch }, base);
}

/** Deterministic PRNG (Mulberry32) for seeded random human generation. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomHumanAppearance(seed?: number): HumanAppearance {
  const rand = seed !== undefined ? mulberry32(Math.floor(seed)) : Math.random;
  const pick = <T>(arr: readonly T[]): T =>
    arr[Math.min(arr.length - 1, Math.floor(rand() * arr.length))];

  const glasses = rand() < 0.48 ? pick(HUMAN_GLASSES) : "none";
  const hat = rand() < 0.42 ? pick(HUMAN_HATS) : "none";
  const facialHair = rand() < 0.4 ? pick(HUMAN_FACIAL_HAIR) : "none";
  const earrings = rand() < 0.45 ? pick(HUMAN_EARRINGS) : "none";

  return sanitizeHumanAppearance({
    headShape: pick(HUMAN_HEAD_SHAPES),
    skinColor: pick(SKIN_COLORS).hex,
    hairStyle: pick(HUMAN_HAIR_STYLES),
    hairColor: pick(HAIR_COLORS).hex,
    eyeShape: pick(HUMAN_EYE_SHAPES),
    eyeColor: pick(EYE_COLORS).hex,
    noseShape: pick(HUMAN_NOSE_SHAPES),
    glasses,
    glassesColor: pick(GLASSES_COLORS).hex,
    hat,
    hatColor: pick(HAT_COLORS).hex,
    facialHair,
    freckles: rand() < 0.28,
    earrings,
    collarColor: pick(COLLAR_COLORS).hex,
  });
}

// ---------------------------------------------------------------------------------------------
// Pure color & SVG geometry builders (shared by HumanFace JSX and renderHumanSvgString)
// ---------------------------------------------------------------------------------------------

function parseRgb(hex: string): [number, number, number] {
  const clean = normalizeHex(hex, "#888888").slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** Shift a hex color toward white (`t` in [0, 1]). */
function lightenHex(hex: string, t: number): string {
  const [r, g, b] = parseRgb(hex);
  return toHex(r + (255 - r) * t, g + (255 - g) * t, b + (255 - b) * t);
}

/** Shift a hex color toward black (`t` in [0, 1]). */
function darkenHex(hex: string, t: number): string {
  const [r, g, b] = parseRgb(hex);
  return toHex(r * (1 - t), g * (1 - t), b * (1 - t));
}

/** Relative luminance (0..1) to keep eyebrows/accents legible on light hair. */
function hexLuminance(hex: string): number {
  const [r, g, b] = parseRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/** Short deterministic SVG id suffix for a human appearance (avoids multi-avatar `<defs>` clashes). */
function humanDefPrefix(a: HumanAppearance): string {
  const key = [
    a.headShape,
    a.skinColor,
    a.hairColor,
    a.eyeColor,
    a.collarColor,
    a.hatColor,
  ].join("|");
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `hf-${(h >>> 0).toString(36)}`;
}

export const HUMAN_VIEWBOX = "49 33 62 74";

/** Head silhouette SVG paths centered around (80, 72), crown y≈47, chin y≈96. */
export const HEAD_PATHS: Readonly<Record<HumanHeadShape, string>> = {
  oval:
    "M80 46.5 C93.5 46.5 102.5 55.5 102.5 69.5 C102.5 83.5 94 96 80 96 C66 96 57.5 83.5 57.5 69.5 C57.5 55.5 66.5 46.5 80 46.5 Z",
  round:
    "M80 47.5 C95.5 47.5 104.5 57 104.5 71 C104.5 85 95 94.8 80 94.8 C65 94.8 55.5 85 55.5 71 C55.5 57 64.5 47.5 80 47.5 Z",
  square:
    "M80 46.5 C93.5 46.5 103 53 103.2 66.5 L102.6 83 C102.2 91.5 95 95.5 80 95.5 C65 95.5 57.8 91.5 57.4 83 L56.8 66.5 C57 53 66.5 46.5 80 46.5 Z",
  heart:
    "M80 46.5 C94.5 46.5 104 54.5 103.5 68 C103 79.5 93 90.5 85 94.8 C82.4 96.2 77.6 96.2 75 94.8 C67 90.5 57 79.5 56.5 68 C56 54.5 65.5 46.5 80 46.5 Z",
  diamond:
    "M80 46 C91 46 99 54 103.8 69.5 C105 73.8 103.8 78.2 100.5 83 C95.5 90.2 88 96.2 80 96.2 C72 96.2 64.5 90.2 59.5 83 C56.2 78.2 55 73.8 56.2 69.5 C61 54 69 46 80 46 Z",
  long:
    "M80 45.2 C92 45.2 100.8 54.5 100.8 69.5 C100.8 84.5 93.2 97.5 80 97.5 C66.8 97.5 59.2 84.5 59.2 69.5 C59.2 54.5 68 45.2 80 45.2 Z",
};

/** Nose path specs (stroke + subtle shadow fill) around (80, 73..82). */
export const NOSE_SPECS: Readonly<
  Record<HumanNoseShape, { readonly stroke: string; readonly shadow?: string }>
> = {
  straight: {
    stroke: "M80 71.5 L79.4 79.4 Q80 81.2 82 80.2",
    shadow: "M77.8 80.2 Q80 81.8 82.2 80.2",
  },
  button: {
    stroke: "M78.2 79.2 Q80 81.4 81.8 79.2",
    shadow: "M79.2 78.2 Q80 77.5 80.8 78.2",
  },
  broad: {
    stroke: "M79.6 72 L79 78.8 M76.5 79.6 Q80 82.2 83.5 79.6",
    shadow: "M76.2 79.2 Q77.4 81 78.8 80.4 M83.8 79.2 Q82.6 81 81.2 80.4",
  },
  aquiline: {
    stroke: "M80 70.5 Q81.4 75 80.4 79.8 Q79.6 81.2 77.6 80.4",
    shadow: "M78.2 80.6 Q80 81.6 81.6 80.4",
  },
  upturned: {
    stroke: "M79.6 73.5 Q79.2 77.6 77.8 79 Q80 80.8 82.2 79",
  },
  small: {
    stroke: "M78.8 79.6 Q80 80.8 81.2 79.6",
  },
};

export interface EyeShapeSpec {
  readonly leftSclera: string;
  readonly rightSclera: string;
  readonly leftLid: string;
  readonly rightLid: string;
  readonly leftCrease?: string;
  readonly rightCrease?: string;
  readonly irisR: number;
}

/** 6 sculpted eye shapes centered around (70.5, 70.5) and (89.5, 70.5). */
export const EYE_SHAPES: Readonly<Record<HumanEyeShape, EyeShapeSpec>> = {
  almond: {
    leftSclera: "M64.8 70.6 Q70.5 66.2 76.2 70.6 Q70.5 74.8 64.8 70.6 Z",
    rightSclera: "M83.8 70.6 Q89.5 66.2 95.2 70.6 Q89.5 74.8 83.8 70.6 Z",
    leftLid: "M64.4 70.4 Q70.5 65.8 76.4 70.4",
    rightLid: "M83.6 70.4 Q89.5 65.8 95.6 70.4",
    irisR: 2.85,
  },
  round: {
    leftSclera: "M65.2 70.5 Q70.5 65 75.8 70.5 Q70.5 76 65.2 70.5 Z",
    rightSclera: "M84.2 70.5 Q89.5 65 94.8 70.5 Q89.5 76 84.2 70.5 Z",
    leftLid: "M64.8 70.2 Q70.5 64.5 76 70.2",
    rightLid: "M84 70.2 Q89.5 64.5 95.2 70.2",
    irisR: 3.1,
  },
  hooded: {
    leftSclera: "M65 71 Q70.5 67.6 76 71 Q70.5 74.5 65 71 Z",
    rightSclera: "M84 71 Q89.5 67.6 95 71 Q89.5 74.5 84 71 Z",
    leftLid: "M64.6 70.8 Q70.5 67.2 76.2 70.8",
    rightLid: "M83.8 70.8 Q89.5 67.2 95.4 70.8",
    leftCrease: "M65.2 67.8 Q70.5 65.6 75.6 68",
    rightCrease: "M84.4 68 Q89.5 65.6 94.8 67.8",
    irisR: 2.7,
  },
  upturned: {
    leftSclera: "M64.8 69.8 Q70.5 66.2 76 71.2 Q70.2 74.8 64.8 69.8 Z",
    rightSclera: "M84 71.2 Q89.5 66.2 95.2 69.8 Q89.8 74.8 84 71.2 Z",
    leftLid: "M64 69.2 Q70.5 65.6 76.2 71",
    rightLid: "M83.8 71 Q89.5 65.6 96 69.2",
    irisR: 2.8,
  },
  wide: {
    leftSclera: "M64.2 70.5 Q70.2 64.4 76.2 70.5 Q70.2 76.4 64.2 70.5 Z",
    rightSclera: "M83.8 70.5 Q89.8 64.4 95.8 70.5 Q89.8 76.4 83.8 70.5 Z",
    leftLid: "M63.8 70.2 Q70.2 64 76.4 70.2",
    rightLid: "M83.6 70.2 Q89.8 64 96.2 70.2",
    irisR: 3.25,
  },
  narrow: {
    leftSclera: "M64.6 70.6 Q70.5 67.6 76.2 70.6 Q70.5 73.4 64.6 70.6 Z",
    rightSclera: "M83.8 70.6 Q89.5 67.6 95.4 70.6 Q89.5 73.4 83.8 70.6 Z",
    leftLid: "M64.2 70.4 Q70.5 67.2 76.4 70.4",
    rightLid: "M83.6 70.4 Q89.5 67.2 95.8 70.4",
    irisR: 2.5,
  },
};

export interface HumanMoodFace {
  readonly brows: readonly [string, string];
  readonly pupilMode: "dots" | "hearts" | "stars" | "closed";
  readonly dx: readonly [number, number];
  readonly dy: number;
  readonly pupilScale?: number;
  readonly mouth: string;
  readonly mouthOpen?: boolean;
  readonly teeth?: string;
}

const HUMAN_SMILE = "M74.4 86.2 Q80 89.8 85.6 86.2";
const HUMAN_FROWN = "M74 88.8 Q80 84.6 86 88.8";

export const HUMAN_MOOD_FACES: Readonly<
  Record<FaceMood | "hot", HumanMoodFace>
> = {
  neutral: {
    brows: [
      "M64.5 63.4 Q70.2 60.8 75.8 62.6",
      "M84.2 62.6 Q89.8 60.8 95.5 63.4",
    ],
    pupilMode: "dots",
    dx: [0.4, -0.4],
    dy: 0.2,
    mouth: HUMAN_SMILE,
  },
  thinking: {
    brows: ["M64.5 63.2 Q70.2 60.2 75.8 62.2", "M84.2 63.4 Q89.8 62.4 95.5 64"],
    pupilMode: "dots",
    dx: [1.5, 1.5],
    dy: -1.1,
    mouth: "M75 87.2 Q80 87.8 85.2 86.4",
  },
  attention: {
    brows: [
      "M64.5 62.2 Q70.2 59.2 75.8 61.2",
      "M84.2 61.2 Q89.8 59.2 95.5 62.2",
    ],
    pupilMode: "dots",
    dx: [1.1, 1.1],
    dy: -0.3,
    mouth: "M77 87.2 a3 3.2 0 1 0 6 0 a3 3.2 0 1 0 -6 0",
    mouthOpen: true,
  },
  success: {
    brows: [
      "M64.5 62.4 Q70.2 59.4 75.8 61.6",
      "M84.2 61.6 Q89.8 59.4 95.5 62.4",
    ],
    pupilMode: "dots",
    dx: [0.2, -0.2],
    dy: 0,
    mouth: "M72.6 85.4 Q80 93.4 87.4 85.4 Z",
    mouthOpen: true,
    teeth: "M74.4 86.2 Q80 87.4 85.6 86.2",
  },
  confused: {
    brows: ["M64.5 62.6 Q70.2 59.6 75.8 61.8", "M84.2 64 Q89.8 63.4 95.5 64.6"],
    pupilMode: "dots",
    dx: [-1.2, 1.2],
    dy: 0.4,
    mouth: "M74 87.6 Q77 85.6 80 87.6 Q83 89.6 86 87",
  },
  mad: {
    brows: ["M65 61.6 L76 64.8", "M84 64.8 L95 61.6"],
    pupilMode: "dots",
    dx: [0.8, -0.8],
    dy: 0.6,
    mouth: HUMAN_FROWN,
  },
  sad: {
    brows: ["M64.5 64.6 Q70 63.2 75.8 61.4", "M84.2 61.4 Q90 63.2 95.5 64.6"],
    pupilMode: "dots",
    dx: [0.3, -0.3],
    dy: 1.1,
    mouth: HUMAN_FROWN,
  },
  excited: {
    brows: ["M64.5 61.8 Q70.2 58.6 75.8 61", "M84.2 61 Q89.8 58.6 95.5 61.8"],
    pupilMode: "dots",
    dx: [0, 0],
    dy: -0.2,
    pupilScale: 1.08,
    mouth: "M71.8 84.8 Q80 94.8 88.2 84.8 Z",
    mouthOpen: true,
    teeth: "M73.8 85.8 Q80 87.2 86.2 85.8",
  },
  sleepy: {
    brows: [
      "M64.8 64.2 Q70.2 62.8 75.6 64.2",
      "M84.4 64.2 Q89.8 62.8 95.2 64.2",
    ],
    pupilMode: "closed",
    dx: [0, 0],
    dy: 0,
    mouth: "M77.6 87.4 a2.4 2 0 1 0 4.8 0 a2.4 2 0 1 0 -4.8 0",
    mouthOpen: true,
  },
  love: {
    brows: [
      "M64.5 62.2 Q70.2 59.4 75.8 61.6",
      "M84.2 61.6 Q89.8 59.4 95.5 62.2",
    ],
    pupilMode: "hearts",
    dx: [0, 0],
    dy: 0,
    mouth: "M74 86 Q80 90.6 86 86",
  },
  surprised: {
    brows: ["M65 61.2 Q70.2 58.2 75.6 60.4", "M84.4 60.4 Q89.8 58.2 95 61.2"],
    pupilMode: "dots",
    dx: [0, 0],
    dy: 0,
    pupilScale: 0.85,
    mouth: "M77.2 87.6 a2.8 3.2 0 1 0 5.6 0 a2.8 3.2 0 1 0 -5.6 0",
    mouthOpen: true,
  },
  shocked: {
    brows: ["M65 60.8 Q70.2 57.8 75.6 60", "M84.4 60 Q89.8 57.8 95 60.8"],
    pupilMode: "dots",
    dx: [0, 0],
    dy: 0,
    pupilScale: 0.68,
    mouth: "M76.2 88 a3.8 4.8 0 1 0 7.6 0 a3.8 4.8 0 1 0 -7.6 0",
    mouthOpen: true,
  },
  wow: {
    brows: [
      "M64.8 61.4 Q70.2 58.4 75.6 60.6",
      "M84.4 60.6 Q89.8 58.4 95.2 61.4",
    ],
    pupilMode: "stars",
    dx: [0, 0],
    dy: 0,
    mouth: "M75.8 88 a4.2 4.8 0 1 0 8.4 0 a4.2 4.8 0 1 0 -8.4 0",
    mouthOpen: true,
  },
  blush: {
    brows: [
      "M64.8 63.4 Q70.2 61.4 75.6 62.2",
      "M84.4 62.2 Q89.8 61.4 95.2 63.4",
    ],
    pupilMode: "dots",
    dx: [-1.1, -1.1],
    dy: 0.9,
    mouth: "M76.4 87.2 Q80 89.2 83.6 87.2",
  },
  hot: {
    brows: ["M64.8 63.8 Q70.2 61.8 75.6 61", "M84.4 61 Q89.8 61.8 95.2 63.8"],
    pupilMode: "dots",
    dx: [0.3, -0.3],
    dy: 0.8,
    pupilScale: 0.92,
    mouth:
      "M74.4 86.2 Q80 84.4 85.6 86.2 Q85 92.2 80 92.2 Q75 92.2 74.4 86.2 Z",
    mouthOpen: true,
  },
};

export interface HairPaths {
  readonly back?: string;
  readonly backAccent?: string;
  readonly front?: string;
  readonly highlight?: string;
  readonly fade?: string;
}

/** 16 distinct hair styles with back layer (behind head/ears) and front/bangs layer. */
export const HAIR_PATHS: Readonly<Record<HumanHairStyle, HairPaths>> = {
  "short-crop": {
    front:
      "M56.5 67.5 C55.5 54 64 42.5 80 42.5 C96 42.5 104.5 54 103.5 67.5 C101.5 60 98.5 55.5 94 54 C88.5 52 84 52.8 80 52.8 C76 52.8 71.5 52 66 54 C61.5 55.5 58.5 60 56.5 67.5 Z",
    highlight: "M66 47.5 Q79 44.2 92 48",
  },
  "side-part": {
    front:
      "M56.2 68 C55 53 64 41.8 80.5 41.8 C96.5 41.8 104.8 53 103.6 67.8 C101.8 60 98.2 54.5 93 52.8 C85 50 75 55.5 67 55.2 C66 52.6 65.8 51.2 64.5 53 C60.8 56 58 61.5 56.2 68 Z",
    highlight: "M70 46.2 Q82 43.6 94 48.2",
  },
  "curly-short": {
    back:
      "M54.5 66 C52 55 56 44 66 41.5 C73 39 87 39 94 41.5 C104 44 108 55 105.5 66 Z",
    front:
      "M56 66 C54.5 60 56.5 54 60.5 51.5 C59.5 46.5 64 42.5 69.5 43 C73 39.2 80 39 84.5 42 C90 40.2 96.5 43.5 97.5 49 C102.5 51 105.5 58 104 66 C101.5 61 98.5 56 94 55.5 C90 52 84.5 54.5 80 53.5 C75.5 54.5 70 52 66 55.5 C61.5 56 58.5 61 56 66 Z",
    highlight: "M66 46 Q73 43 79 46 Q86 43 93 46.5",
  },
  afro: {
    back:
      "M80 36.5 C91 36.2 100 39.5 105.2 46.5 C110.2 53.5 111 63 108.4 72 C106.4 78.5 102.2 83 96 84.5 L64 84.5 C57.8 83 53.6 78.5 51.6 72 C49 63 49.8 53.5 54.8 46.5 C60 39.5 69 36.2 80 36.5 Z",
    front:
      "M57 65 C57.5 55.5 64.5 48.5 72.5 49.5 C76 47.5 84 47.5 87.5 49.5 C95.5 48.5 102.5 55.5 103 65 C101 58.5 96.5 54 90.5 53.8 C85.5 52 74.5 52 69.5 53.8 C63.5 54 59 58.5 57 65 Z",
    highlight: "M62 44.5 Q71 40.5 80 41.5 Q89 40.5 98 44.5",
  },
  "long-straight": {
    back:
      "M53.5 66 C53 50 63.5 41.5 80 41.5 C96.5 41.5 107 50 106.5 66 L107.8 104.5 C103 105.8 97.5 105.5 94 103.5 L66 103.5 C62.5 105.5 57 105.8 52.2 104.5 Z",
    front:
      "M54.5 78 C54 60 61 42.5 80 42.5 C99 42.5 106 60 105.5 78 C103 66 99 55 81 51.5 L80 48.5 L79 51.5 C61 55 57 66 54.5 78 Z",
    highlight: "M64 49 Q72 45 78 46.5 M82 46.5 Q88 45 96 49",
  },
  "long-wavy": {
    back:
      "M53 66 C52.5 50 63 41 80 41 C97 41 107.5 50 107 66 C109.5 77 106 86 108 96 C108.8 101 105 105.5 99.5 105.2 L60.5 105.2 C55 105.5 51.2 101 52 96 C54 86 50.5 77 53 66 Z",
    front:
      "M54.5 76 C53.8 58 62.5 42 80 42 C97.5 42 106.2 58 105.5 76 C103 65 98 56 89 54 C84 53 81.5 51 80 49.5 C78.5 51 75 54 69 55.2 C61 57 57 65 54.5 76 Z",
    highlight: "M63 49.5 Q71 45 78 46.8 M83 46.8 Q90 45 97 49.5",
  },
  bob: {
    back:
      "M53.5 68 C52.5 51 63 41.5 80 41.5 C97 41.5 107.5 51 106.5 68 C106.2 80 104 90.5 97.8 94.2 C93.5 96 90.5 93.5 91.5 89 L68.5 89 C69.5 93.5 66.5 96 62.2 94.2 C56 90.5 53.8 80 53.5 68 Z",
    front:
      "M54.8 74 C54 57 62.5 42 80 42 C97.5 42 106 57 105.2 74 C103 63 97.5 55.5 89 54.5 C80 53.5 72 56.5 64 58 C59.5 60.5 56.8 66.5 54.8 74 Z",
    highlight: "M64 48.2 Q80 43.8 96 48.2",
  },
  pixie: {
    front:
      "M56 68 C55 53.5 63.5 42 80 42 C96.5 42 105 53.5 104 67.5 C101.5 60.5 98 55 92.5 54 C85.5 52.8 79.5 56.5 72.5 57.5 C75 54.5 74.5 53.8 69.5 55.5 C64 57.2 59.5 61 56 68 Z",
    highlight: "M66 47.2 Q80 43.5 93 47.8",
  },
  ponytail: {
    back:
      "M98 50 C105.5 48 110.5 55 110 65.5 C109.6 74 106.5 81 102.5 85.5 C99.5 81 101.5 73 102 65.5 C102.2 59.5 100 54.5 96.5 52 Z",
    backAccent: "M96.5 49.5 Q99.5 51.5 98.5 54.5",
    front:
      "M56.8 67.5 C55.8 53 64.5 42.5 80 42.5 C95.5 42.5 104.2 53 103.2 67.5 C101 59.5 96 52.5 80 51.5 C64 52.5 59 59.5 56.8 67.5 Z",
    highlight: "M67 47 Q80 44 93 47",
  },
  "top-bun": {
    back:
      "M70.5 42.5 C70 36 74.5 33.5 80 33.5 C85.5 33.5 90 36 89.5 42.5 C87 44.5 73 44.5 70.5 42.5 Z",
    backAccent: "M72.5 42.2 Q80 40.5 87.5 42.2",
    front:
      "M56.8 67.5 C55.8 53 64.5 42.5 80 42.5 C95.5 42.5 104.2 53 103.2 67.5 C101 59.5 95.5 52 80 51.5 C64.5 52 59 59.5 56.8 67.5 Z",
    highlight: "M74.5 36.8 Q80 35 85.5 36.8",
  },
  braids: {
    back:
      "M54.5 66 C53.5 50.5 64 41.8 80 41.8 C96 41.8 106.5 50.5 105.5 66 L105.5 73 C107.2 76 107.2 80 105.2 83 C107.2 86 107.2 90 105.2 93 C106.8 96 106.5 100 104 103.5 C101.2 100.5 100.5 96.5 101.8 93 C100.2 90 100.2 86 101.8 83 C100.2 80 100.2 76 101.8 73 L58.2 73 C59.8 76 59.8 80 58.2 83 C59.8 86 59.8 90 58.2 93 C59.5 96.5 58.8 100.5 56 103.5 C53.5 100 53.2 96 54.8 93 C52.8 90 52.8 86 54.8 83 C52.8 80 52.8 76 54.5 73 Z",
    backAccent: "M54.2 98.5 L58 98.5 M102 98.5 L105.8 98.5",
    front:
      "M55.5 70 C55 54 63.5 42.2 80 42.2 C96.5 42.2 105 54 104.5 70 C102 60.5 97 53.5 81 51 L80 48.2 L79 51 C63 53.5 58 60.5 55.5 70 Z",
    highlight: "M65 48 Q73 45 78.5 46.8 M81.5 46.8 Q87 45 95 48",
  },
  fade: {
    fade:
      "M56.8 68 C56.5 60 58 55 61 52.5 L61 63.5 C59 64.5 57.6 66 56.8 68 Z M103.2 68 C103.5 60 102 55 99 52.5 L99 63.5 C101 64.5 102.4 66 103.2 68 Z",
    front:
      "M60 56 C59.5 46.5 66.5 41.2 80 41.2 C93.5 41.2 100.5 46.5 100 56 C96 52.2 89 51.8 80 51.8 C71 51.8 64 52.2 60 56 Z",
    highlight: "M68 45.2 Q80 43.2 92 45.2",
  },
  pompadour: {
    fade:
      "M56.8 67.5 C56.2 58.5 58.5 53 62 50.5 L62 62 C59.5 63.5 57.8 65.5 56.8 67.5 Z M103.2 67.5 C103.8 58.5 101.5 53 98 50.5 L98 62 C100.5 63.5 102.2 65.5 103.2 67.5 Z",
    front:
      "M60.5 55.5 C58.5 44 66.5 36.2 81.5 36.2 C94 36.2 102.5 42 100.5 54.5 C95.5 51 89 50.5 80 51.5 C71.5 52.5 65 53 60.5 55.5 Z",
    highlight: "M67 42.5 Q81 38 94 42.5",
  },
  messy: {
    front:
      "M56 68 C54.5 55 61 43.5 72 42.5 L75 39.8 L80 42 L85.5 39.5 L88.5 42.5 C99 43.5 105.5 55 104 68 C101.5 61 98.5 56 94 55 L92 58.5 L87 54 L82.5 58 L78 53.5 L73 58 L69 54.5 L64.5 58 C61 58.5 58 62.5 56 68 Z",
    highlight: "M67 46.8 Q80 43 93 47",
  },
  buzz: {
    fade:
      "M57.2 65.5 C56.8 52.5 65 44.5 80 44.5 C95 44.5 103.2 52.5 102.8 65.5 C100.8 58.5 96 53.5 80 53.2 C64 53.5 59.2 58.5 57.2 65.5 Z",
  },
  bald: {
    highlight: "M68.5 52.2 Q74.5 48.2 82 48.8",
  },
};

/** 5 non-none facial hair styles positioned cleanly around jaw/mouth. */
export const FACIAL_HAIR_PATHS: Readonly<
  Record<
    Exclude<HumanFacialHair, "none">,
    { readonly main: string; readonly opacity?: number }
  >
> = {
  stubble: {
    main:
      "M60.5 78.5 C61 89 69.5 96 80 96 C90.5 96 99 89 99.5 78.5 C96.5 82.5 91 84.5 86 83.2 C83.5 82.5 76.5 82.5 74 83.2 C69 84.5 63.5 82.5 60.5 78.5 Z",
    opacity: 0.28,
  },
  "short-beard": {
    main:
      "M59.5 77.5 C60 89.5 69 96.8 80 96.8 C91 96.8 100 89.5 100.5 77.5 C98 81 95.5 83.5 90.5 84.2 C87.5 82.4 83 82 80 82.8 C77 82 72.5 82.4 69.5 84.2 C64.5 83.5 62 81 59.5 77.5 Z M73.5 86 C75.5 84.6 84.5 84.6 86.5 86 C85.5 90.2 74.5 90.2 73.5 86 Z",
  },
  "full-beard": {
    main:
      "M58.5 75.5 C58 88 64.5 97.5 73 100.8 C77.5 102.5 82.5 102.5 87 100.8 C95.5 97.5 102 88 101.5 75.5 C98.5 79.5 95 83.2 89.5 83.8 C86 82 82.5 81.8 80 82.6 C77.5 81.8 74 82 70.5 83.8 C65 83.2 61.5 79.5 58.5 75.5 Z M73.5 86 C75.5 84.5 84.5 84.5 86.5 86 C85.5 90.5 74.5 90.5 73.5 86 Z",
  },
  mustache: {
    main:
      "M71.5 85 C73.5 82.4 77.5 81.8 80 83 C82.5 81.8 86.5 82.4 88.5 85 C86 85.4 82.5 84.4 80 84.6 C77.5 84.4 74 85.4 71.5 85 Z",
  },
  goatee: {
    main:
      "M72 84.8 C74 82.4 77.5 82 80 83 C82.5 82 86 82.4 88 84.8 C87 86.5 87.5 91.5 85 95 C83 96.8 77 96.8 75 95 C72.5 91.5 73 86.5 72 84.8 Z M74.2 86 C75.8 84.8 84.2 84.8 85.8 86 C85 90 75 90 74.2 86 Z",
  },
};

/** Computed derived colors for rendering a human appearance consistently. */
export interface HumanDerivedPalette {
  readonly pfx: string;
  readonly skinLight: string;
  readonly skinDark: string;
  readonly skinStroke: string;
  readonly hairLight: string;
  readonly hairDark: string;
  readonly irisMid: string;
  readonly irisDark: string;
  readonly collarDark: string;
  readonly collarLight: string;
  readonly browStroke: string;
  readonly lipStroke: string;
}

export function computeHumanPalette(a: HumanAppearance): HumanDerivedPalette {
  return {
    pfx: humanDefPrefix(a),
    skinLight: lightenHex(a.skinColor, 0.14),
    skinDark: darkenHex(a.skinColor, 0.18),
    skinStroke: darkenHex(a.skinColor, 0.28),
    hairLight: lightenHex(a.hairColor, 0.22),
    hairDark: darkenHex(a.hairColor, 0.22),
    irisMid: darkenHex(a.eyeColor, 0.25),
    irisDark: darkenHex(a.eyeColor, 0.45),
    collarDark: darkenHex(a.collarColor, 0.24),
    collarLight: lightenHex(a.collarColor, 0.18),
    browStroke: browColorFor(a.hairColor, a.skinColor),
    lipStroke: lipColorFor(a.skinColor),
  };
}

/** Data-driven SVG shape primitive shared between JSX (`HumanFace`) and string serializer. */
export type HumanSvgShape =
  | {
    readonly tag: "path";
    readonly d: string;
    readonly fill?: string;
    readonly fillOpacity?: string;
    readonly stroke?: string;
    readonly strokeWidth?: string;
    readonly strokeOpacity?: string;
  }
  | {
    readonly tag: "circle";
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly fill?: string;
    readonly stroke?: string;
    readonly strokeWidth?: string;
  }
  | {
    readonly tag: "rect";
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly rx: number;
    readonly fill?: string;
    readonly stroke?: string;
    readonly strokeWidth?: string;
    readonly strokeOpacity?: string;
  }
  | {
    readonly tag: "ellipse";
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly fill?: string;
    readonly stroke?: string;
    readonly strokeWidth?: string;
  };

/** Build SVG shape primitives for a glasses style. */
export function glassesShapes(
  glasses: HumanGlasses,
  color: string,
): readonly HumanSvgShape[] {
  const sheen = "rgba(255,255,255,0.28)";
  const lensTint = "rgba(255,255,255,0.12)";
  switch (glasses) {
    case "none":
      return [];
    case "round":
      return [
        {
          tag: "circle",
          cx: 70.2,
          cy: 70.6,
          r: 7.2,
          fill: lensTint,
          stroke: color,
          strokeWidth: "1.45",
        },
        {
          tag: "circle",
          cx: 89.8,
          cy: 70.6,
          r: 7.2,
          fill: lensTint,
          stroke: color,
          strokeWidth: "1.45",
        },
        {
          tag: "path",
          d: "M77.4 70.2 Q80 68.8 82.6 70.2 M63 69.8 L57.5 68.8 M97 69.8 L102.5 68.8",
          fill: "none",
          stroke: color,
          strokeWidth: "1.35",
        },
        {
          tag: "path",
          d: "M66.5 67.2 L69 65.8 M86.1 67.2 L88.6 65.8",
          fill: "none",
          stroke: sheen,
          strokeWidth: "1.1",
        },
      ];
    case "rectangular":
      return [
        {
          tag: "rect",
          x: 62.4,
          y: 65.6,
          width: 15,
          height: 9.8,
          rx: 2.2,
          fill: lensTint,
          stroke: color,
          strokeWidth: "1.45",
        },
        {
          tag: "rect",
          x: 82.6,
          y: 65.6,
          width: 15,
          height: 9.8,
          rx: 2.2,
          fill: lensTint,
          stroke: color,
          strokeWidth: "1.45",
        },
        {
          tag: "path",
          d: "M77.4 69.8 L82.6 69.8 M62.4 69 L57.5 68.4 M97.6 69 L102.5 68.4",
          fill: "none",
          stroke: color,
          strokeWidth: "1.35",
        },
      ];
    case "cat-eye":
      return [
        {
          tag: "path",
          d: "M61.4 66.2 Q69.5 65.2 77.2 68.4 Q76.4 75.6 69.5 75.6 Q63.2 75.6 61.4 66.2 Z",
          fill: lensTint,
          stroke: color,
          strokeWidth: "1.55",
        },
        {
          tag: "path",
          d: "M98.6 66.2 Q90.5 65.2 82.8 68.4 Q83.6 75.6 90.5 75.6 Q96.8 75.6 98.6 66.2 Z",
          fill: lensTint,
          stroke: color,
          strokeWidth: "1.55",
        },
        {
          tag: "path",
          d: "M77.2 69.2 Q80 68 82.8 69.2 M61.6 66.8 L57.5 67.6 M98.4 66.8 L102.5 67.6",
          fill: "none",
          stroke: color,
          strokeWidth: "1.35",
        },
      ];
    case "aviator":
      return [
        {
          tag: "path",
          d: "M62.4 66.4 Q70 65.2 77.5 67.6 Q77.4 76.2 70.6 77.2 Q63.2 77 62.4 66.4 Z",
          fill: "rgba(210,180,120,0.18)",
          stroke: color,
          strokeWidth: "1.25",
        },
        {
          tag: "path",
          d: "M97.6 66.4 Q90 65.2 82.5 67.6 Q82.6 76.2 89.4 77.2 Q96.8 77 97.6 66.4 Z",
          fill: "rgba(210,180,120,0.18)",
          stroke: color,
          strokeWidth: "1.25",
        },
        {
          tag: "path",
          d: "M75.5 66.6 L84.5 66.6 M77.5 68.8 L82.5 68.8 M62.4 67.6 L57.5 67.4 M97.6 67.6 L102.5 67.4",
          fill: "none",
          stroke: color,
          strokeWidth: "1.15",
        },
      ];
    case "thick-rim":
      return [
        {
          tag: "rect",
          x: 62,
          y: 65.2,
          width: 15.4,
          height: 10.6,
          rx: 3,
          fill: "rgba(255,255,255,0.1)",
          stroke: color,
          strokeWidth: "2.3",
        },
        {
          tag: "rect",
          x: 82.6,
          y: 65.2,
          width: 15.4,
          height: 10.6,
          rx: 3,
          fill: "rgba(255,255,255,0.1)",
          stroke: color,
          strokeWidth: "2.3",
        },
        {
          tag: "path",
          d: "M77.4 69.5 L82.6 69.5 M62 68.8 L57.4 68.4 M98 68.8 L102.6 68.4",
          fill: "none",
          stroke: color,
          strokeWidth: "2.2",
        },
      ];
    case "rimless":
      return [
        {
          tag: "rect",
          x: 63,
          y: 66.2,
          width: 14.2,
          height: 9,
          rx: 2.6,
          fill: "rgba(220,240,255,0.16)",
          stroke: color,
          strokeWidth: "0.55",
          strokeOpacity: "0.7",
        },
        {
          tag: "rect",
          x: 82.8,
          y: 66.2,
          width: 14.2,
          height: 9,
          rx: 2.6,
          fill: "rgba(220,240,255,0.16)",
          stroke: color,
          strokeWidth: "0.55",
          strokeOpacity: "0.7",
        },
        {
          tag: "path",
          d: "M77.2 69.8 Q80 68.8 82.8 69.8 M63 69.6 L57.6 68.8 M97 69.6 L102.4 68.8",
          fill: "none",
          stroke: color,
          strokeWidth: "1.05",
        },
      ];
    case "sunglasses":
      return [
        {
          tag: "path",
          d: "M61.6 66 Q70 64.8 77.6 66.8 Q77 75.6 70.2 76 Q62.8 75.8 61.6 66 Z",
          fill: "#141922",
          fillOpacity: "0.9",
          stroke: color,
          strokeWidth: "1.6",
        },
        {
          tag: "path",
          d: "M98.4 66 Q90 64.8 82.4 66.8 Q83 75.6 89.8 76 Q97.2 75.8 98.4 66 Z",
          fill: "#141922",
          fillOpacity: "0.9",
          stroke: color,
          strokeWidth: "1.6",
        },
        {
          tag: "path",
          d: "M77.4 67.6 L82.6 67.6 M61.6 67.2 L57.2 67.4 M98.4 67.2 L102.8 67.4",
          fill: "none",
          stroke: color,
          strokeWidth: "1.65",
        },
        {
          tag: "path",
          d: "M65.2 67.8 L68.8 73.2 M85.6 67.8 L89.2 73.2",
          fill: "none",
          stroke: sheen,
          strokeWidth: "1.35",
        },
      ];
  }
}

/** Build SVG shape primitives for a hat / headwear style. */
export function hatShapes(
  hat: HumanHat,
  color: string,
): readonly HumanSvgShape[] {
  const dark = darkenHex(color, 0.25);
  const light = lightenHex(color, 0.18);
  switch (hat) {
    case "none":
      return [];
    case "baseball-cap":
      return [
        {
          tag: "path",
          d: "M57.5 54.5 C57.5 42.5 67 37 80 37 C93 37 102.5 42.5 102.5 54.5 Z",
          fill: color,
          stroke: dark,
          strokeWidth: "1",
        },
        { tag: "circle", cx: 80, cy: 36.8, r: 1.5, fill: dark },
        {
          tag: "path",
          d: "M56 54.5 Q80 49.5 107.5 54.2 Q96 58.2 80 56.2 Q64 56.5 56 54.5 Z",
          fill: dark,
          stroke: dark,
          strokeWidth: "0.8",
        },
        {
          tag: "path",
          d: "M72 39.5 Q80 38.2 88 39.5",
          fill: "none",
          stroke: light,
          strokeWidth: "0.9",
        },
      ];
    case "beanie":
      return [
        {
          tag: "path",
          d: "M56.8 55.5 C56.5 42 66.5 35.8 80 35.8 C93.5 35.8 103.5 42 103.2 55.5 Z",
          fill: color,
          stroke: dark,
          strokeWidth: "1",
        },
        {
          tag: "rect",
          x: 55.6,
          y: 50.5,
          width: 48.8,
          height: 7.2,
          rx: 3.4,
          fill: dark,
          stroke: darkenHex(color, 0.35),
          strokeWidth: "0.8",
        },
        {
          tag: "path",
          d: "M64 51.5 L64 56.8 M72 51.2 L72 57 M80 51 L80 57.2 M88 51.2 L88 57 M96 51.5 L96 56.8",
          fill: "none",
          stroke: light,
          strokeOpacity: "0.4",
          strokeWidth: "0.9",
        },
      ];
    case "fedora":
      return [
        {
          tag: "path",
          d: "M61.5 51.5 L64.5 38.8 Q72 36.2 80 38.5 Q88 36.2 95.5 38.8 L98.5 51.5 Z",
          fill: color,
          stroke: dark,
          strokeWidth: "1",
        },
        {
          tag: "path",
          d: "M62 48.2 L98 48.2 L98.4 51.4 L61.6 51.4 Z",
          fill: darkenHex(color, 0.42),
          stroke: "none",
        },
        {
          tag: "path",
          d: "M51 52.8 Q80 48.2 109 52.8 Q95 56.5 80 54.6 Q65 56.5 51 52.8 Z",
          fill: color,
          stroke: dark,
          strokeWidth: "1",
        },
      ];
    case "beret":
      return [
        {
          tag: "path",
          d: "M54.5 54.5 C53 44 63 36.5 79.5 36.5 C95 36.5 107.5 41.5 106.5 50.2 C105.5 55.2 94.5 55.8 80 53.5 C66 51.8 57 55.5 54.5 54.5 Z",
          fill: color,
          stroke: dark,
          strokeWidth: "1",
        },
        {
          tag: "path",
          d: "M78 36.6 Q79.5 33.8 82.5 34.4",
          fill: "none",
          stroke: dark,
          strokeWidth: "1.5",
        },
        {
          tag: "path",
          d: "M65 42.5 Q80 38.5 96 42.5",
          fill: "none",
          stroke: light,
          strokeOpacity: "0.45",
          strokeWidth: "1.2",
        },
      ];
    case "headband":
      return [
        {
          tag: "path",
          d: "M56.8 61 C57.8 50.5 67.5 45.5 80 45.5 C92.5 45.5 102.2 50.5 103.2 61 L101.6 62 C100.2 53.5 91.5 49.4 80 49.4 C68.5 49.4 59.8 53.5 58.4 62 Z",
          fill: color,
          stroke: dark,
          strokeWidth: "0.9",
        },
        {
          tag: "path",
          d: "M68 48.2 Q80 46 92 48.2",
          fill: "none",
          stroke: light,
          strokeOpacity: "0.5",
          strokeWidth: "1",
        },
      ];
    case "turban":
      return [
        {
          tag: "path",
          d: "M55.8 57.5 C54.5 44 65 35.5 80 35.5 C95 35.5 105.5 44 104.2 57.5 C97 53 88.5 51.5 80 54.5 C71.5 51.5 63 53 55.8 57.5 Z",
          fill: color,
          stroke: dark,
          strokeWidth: "1",
        },
        {
          tag: "path",
          d: "M59 47 Q72 41 80 52.5 M101 47 Q88 41 80 52.5 M64 40.5 Q80 38 96 40.5",
          fill: "none",
          stroke: light,
          strokeOpacity: "0.45",
          strokeWidth: "1.2",
        },
        {
          tag: "circle",
          cx: 80,
          cy: 49.2,
          r: 2.2,
          fill: light,
          stroke: dark,
          strokeWidth: "0.7",
        },
      ];
    case "crown":
      return [
        {
          tag: "path",
          d: "M65.5 48.5 L63.5 36.8 L72.5 42.2 L80 34.2 L87.5 42.2 L96.5 36.8 L94.5 48.5 Q80 46 65.5 48.5 Z",
          fill: color,
          stroke: dark,
          strokeWidth: "1",
        },
        { tag: "circle", cx: 80, cy: 43.2, r: 1.4, fill: "#e85a6f" },
        { tag: "circle", cx: 71.5, cy: 44.8, r: 1.1, fill: "#59b8e6" },
        { tag: "circle", cx: 88.5, cy: 44.8, r: 1.1, fill: "#59b8e6" },
      ];
    case "headset":
      return [
        {
          tag: "path",
          d: "M53.8 70.5 C53 49 64.5 38.5 80 38.5 C95.5 38.5 107 49 106.2 70.5",
          fill: "none",
          stroke: color,
          strokeWidth: "3.2",
        },
        {
          tag: "path",
          d: "M66 41.2 Q80 38 94 41.2",
          fill: "none",
          stroke: light,
          strokeWidth: "1.2",
        },
        {
          tag: "rect",
          x: 50.4,
          y: 65.5,
          width: 5.6,
          height: 14.5,
          rx: 2.8,
          fill: color,
          stroke: dark,
          strokeWidth: "0.9",
        },
        {
          tag: "rect",
          x: 104,
          y: 65.5,
          width: 5.6,
          height: 14.5,
          rx: 2.8,
          fill: color,
          stroke: dark,
          strokeWidth: "0.9",
        },
        {
          tag: "path",
          d: "M53.2 79.5 Q56 88 70.5 88.2",
          fill: "none",
          stroke: dark,
          strokeWidth: "1.4",
        },
        {
          tag: "ellipse",
          cx: 71.8,
          cy: 88.2,
          rx: 2.4,
          ry: 1.5,
          fill: color,
          stroke: dark,
          strokeWidth: "0.7",
        },
      ];
  }
}

/** Build a small 5-point star SVG path centered at (cx, cy). */
export function humanStarPath(cx: number, cy: number, outerR: number): string {
  const innerR = outerR * 0.45;
  const coords = Array.from({ length: 10 }, (_, idx) => {
    const radius = idx % 2 === 0 ? outerR : innerR;
    const theta = (idx * Math.PI) / 5 - Math.PI / 2;
    return `${(cx + Math.cos(theta) * radius).toFixed(1)} ${
      (cy + Math.sin(theta) * radius).toFixed(1)
    }`;
  });
  return `M${coords.join(" L")} Z`;
}

/** Build a small heart SVG path centered at (cx, cy). */
export function humanHeartPath(cx: number, cy: number, scale: number): string {
  const topY = cy - scale * 0.4;
  const lobeY = cy - scale * 1.3;
  const sideY = cy - scale * 0.2;
  const tipY = cy + scale * 0.9;
  return `M${cx} ${tipY} C${cx - scale * 1.6} ${sideY} ${
    cx - scale * 0.7
  } ${lobeY} ${cx} ${topY} C${cx + scale * 0.7} ${lobeY} ${
    cx + scale * 1.6
  } ${sideY} ${cx} ${tipY} Z`;
}

/** Catch-light circle path for a pupil centered at (cx, cy) with radius `rad`. */
export function humanGlintPath(cx: number, cy: number, rad: number): string {
  const dot = Number((rad * 0.34).toFixed(2));
  const left = Number((cx - rad * 0.34 - dot).toFixed(2));
  const top = Number((cy - rad * 0.34).toFixed(2));
  return `M${left} ${top} a${dot} ${dot} 0 1 0 ${
    dot * 2
  } 0 a${dot} ${dot} 0 1 0 ${-dot * 2} 0`;
}

/** Computed eyebrow color: keeps very light hair legible against light skin. */
function browColorFor(hairColor: string, skinColor: string): string {
  if (hexLuminance(hairColor) > 0.72) {
    return darkenHex(hairColor, 0.38);
  }
  if (hexLuminance(hairColor) < 0.14 && hexLuminance(skinColor) < 0.28) {
    return darkenHex(hairColor, 0.2);
  }
  return darkenHex(hairColor, 0.16);
}

/** Computed lip/mouth color harmonious with skin tone. */
function lipColorFor(skinColor: string): string {
  return darkenHex(skinColor, 0.46);
}

/** Resolve mouth path & open state (supports lip-sync when speaking). */
export function resolveHumanMouth(
  moodFace: HumanMoodFace,
  speaking: boolean,
  talkLevel: number,
): { readonly d: string; readonly open: boolean; readonly teeth?: string } {
  if (speaking) {
    const lip = mouthShape(talkLevel);
    // Shift Cutie's y≈90 mouth slightly up to y≈87 for human face proportions
    const d = lip.d.replace(
      /(\b\d+(?:\.\d+)?)\s+(8[7-9]|9[0-4])(\.\d+)?/g,
      (_all, x: string, y: string, dec: string | undefined) =>
        `${x} ${(Number(y + (dec ?? "")) - 2.6).toFixed(1)}`,
    );
    return { d, open: lip.open };
  }
  return {
    d: moodFace.mouth,
    open: moodFace.mouthOpen === true,
    teeth: moodFace.teeth,
  };
}

// ---------------------------------------------------------------------------------------------
// Pure SVG string serializer (for Companion Studio export & tests)
// ---------------------------------------------------------------------------------------------

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function serializeShapes(shapes: readonly HumanSvgShape[]): string {
  return shapes.map((s) => {
    const common = [
      s.fill ? `fill="${s.fill}"` : "",
      "fillOpacity" in s && s.fillOpacity
        ? `fill-opacity="${s.fillOpacity}"`
        : "",
      s.stroke ? `stroke="${s.stroke}"` : "",
      s.strokeWidth ? `stroke-width="${s.strokeWidth}"` : "",
      "strokeOpacity" in s && s.strokeOpacity
        ? `stroke-opacity="${s.strokeOpacity}"`
        : "",
    ].filter(Boolean).join(" ");
    switch (s.tag) {
      case "path":
        return `<path d="${s.d}" ${common} stroke-linecap="round" stroke-linejoin="round"/>`;
      case "circle":
        return `<circle cx="${s.cx}" cy="${s.cy}" r="${s.r}" ${common}/>`;
      case "rect":
        return `<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" rx="${s.rx}" ${common}/>`;
      case "ellipse":
        return `<ellipse cx="${s.cx}" cy="${s.cy}" rx="${s.rx}" ry="${s.ry}" ${common}/>`;
    }
  }).join("");
}

/**
 * Pure standalone SVG string serializer for a human companion appearance.
 * Safe, `<script>`-free, and uses the exact `49 33 62 74` viewBox so Companion Studio
 * can export human looks as `.svg` / `.quttylook` packs.
 */
export function renderHumanSvgString(
  appearance: HumanAppearance,
  mood: string = "neutral",
): string {
  const a = sanitizeHumanAppearance(appearance);
  const moodKey: FaceMood | "hot" = Object.hasOwn(HUMAN_MOOD_FACES, mood)
    ? (mood as FaceMood | "hot")
    : "neutral";
  const mf = HUMAN_MOOD_FACES[moodKey];
  const pal = computeHumanPalette(a);
  const eyeSpec = EYE_SHAPES[a.eyeShape];
  const noseSpec = NOSE_SPECS[a.noseShape];
  const hair = HAIR_PATHS[a.hairStyle];
  const r = eyeSpec.irisR * (mf.pupilScale ?? 1);
  const lx = +(70.5 + mf.dx[0]).toFixed(2);
  const ly = +(70.5 + mf.dy).toFixed(2);
  const rx = +(89.5 + mf.dx[1]).toFixed(2);
  const ry = +(70.5 + mf.dy).toFixed(2);

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${HUMAN_VIEWBOX}" width="93" height="111" role="img" aria-label="${
      escapeAttr(
        getHumanArchetype(a.archetypeId ?? "")?.name ?? "Human Companion",
      )
    }">`,
    `<defs>`,
    `<radialGradient id="${pal.pfx}-skin" cx="0.38" cy="0.32" r="0.72">`,
    `<stop offset="0" stop-color="${pal.skinLight}"/>`,
    `<stop offset="0.62" stop-color="${a.skinColor}"/>`,
    `<stop offset="1" stop-color="${pal.skinDark}"/>`,
    `</radialGradient>`,
    `<radialGradient id="${pal.pfx}-iris" cx="0.5" cy="0.5" r="0.5">`,
    `<stop offset="0" stop-color="#111419"/>`,
    `<stop offset="0.43" stop-color="#151b22"/>`,
    `<stop offset="0.52" stop-color="${a.eyeColor}"/>`,
    `<stop offset="0.88" stop-color="${pal.irisMid}"/>`,
    `<stop offset="1" stop-color="${pal.irisDark}"/>`,
    `</radialGradient>`,
    `<radialGradient id="${pal.pfx}-cheek" cx="0.5" cy="0.5" r="0.5">`,
    `<stop offset="0" stop-color="#ff6b8b" stop-opacity="0.45"/>`,
    `<stop offset="1" stop-color="#ff6b8b" stop-opacity="0"/>`,
    `</radialGradient>`,
    `</defs>`,
  ];

  if (hair.back) {
    parts.push(
      `<path d="${hair.back}" fill="${a.hairColor}" stroke="${pal.hairDark}" stroke-width="0.9" stroke-linejoin="round"/>`,
    );
  }
  if (hair.backAccent) {
    parts.push(
      `<path d="${hair.backAccent}" fill="none" stroke="${a.collarColor}" stroke-width="1.8" stroke-linecap="round"/>`,
    );
  }

  parts.push(
    `<g class="hf-bust">` +
      `<path d="M56.5 107.5 C57.5 100.2 66.5 97.6 73.8 97.6 L86.2 97.6 C93.5 97.6 102.5 100.2 103.5 107.5 Z" fill="${a.collarColor}" stroke="${pal.collarDark}" stroke-width="0.9"/>` +
      `<path d="M74.4 91.5 L85.6 91.5 L86.2 99.6 Q80 102.6 73.8 99.6 Z" fill="${a.skinColor}"/>` +
      `<path d="M74.4 93.2 Q80 98.2 85.6 93.2 L85.6 96.4 Q80 99.6 74.4 96.4 Z" fill="${pal.skinDark}" fill-opacity="0.65"/>` +
      `<path d="M72.8 97.8 Q80 103.2 87.2 97.8" fill="none" stroke="${pal.collarLight}" stroke-width="1.35" stroke-linecap="round"/>` +
      `</g>`,
  );

  parts.push(
    `<g class="hf-ears">` +
      `<ellipse cx="56.5" cy="73.5" rx="3.5" ry="5.2" fill="${a.skinColor}" stroke="${pal.skinStroke}" stroke-width="0.85"/>` +
      `<ellipse cx="103.5" cy="73.5" rx="3.5" ry="5.2" fill="${a.skinColor}" stroke="${pal.skinStroke}" stroke-width="0.85"/>` +
      `<path d="M56.2 71.5 Q54.8 73.5 56.2 75.8 M103.8 71.5 Q105.2 73.5 103.8 75.8" fill="none" stroke="${pal.skinStroke}" stroke-width="0.7" stroke-linecap="round"/>` +
      `</g>`,
  );
  if (a.earrings === "studs") {
    parts.push(
      `<g class="hf-earrings" data-earrings="studs">` +
        `<circle cx="55.6" cy="78.2" r="1.35" fill="#f0ca6e" stroke="#9e7a2b" stroke-width="0.4"/>` +
        `<circle cx="104.4" cy="78.2" r="1.35" fill="#f0ca6e" stroke="#9e7a2b" stroke-width="0.4"/>` +
        `</g>`,
    );
  } else if (a.earrings === "hoops") {
    parts.push(
      `<g class="hf-earrings" data-earrings="hoops">` +
        `<circle cx="54.8" cy="80.6" r="3.1" fill="none" stroke="#e6bc55" stroke-width="1.15"/>` +
        `<circle cx="105.2" cy="80.6" r="3.1" fill="none" stroke="#e6bc55" stroke-width="1.15"/>` +
        `</g>`,
    );
  }

  parts.push(
    `<path class="companion-bead hf-head" d="${
      HEAD_PATHS[a.headShape]
    }" fill="url(#${pal.pfx}-skin)" stroke="${pal.skinStroke}" stroke-width="0.95"/>`,
  );

  const cheekOpacity = moodKey === "blush" || moodKey === "love"
    ? "0.95"
    : moodKey === "success" || moodKey === "excited"
    ? "0.7"
    : "0.35";
  parts.push(
    `<g class="hf-cheeks" opacity="${cheekOpacity}">` +
      `<ellipse cx="64.5" cy="79" rx="5.2" ry="3.1" fill="url(#${pal.pfx}-cheek)"/>` +
      `<ellipse cx="95.5" cy="79" rx="5.2" ry="3.1" fill="url(#${pal.pfx}-cheek)"/>` +
      `</g>`,
  );

  if (a.freckles) {
    parts.push(
      `<g class="hf-freckles" fill="${pal.skinStroke}" fill-opacity="0.52">` +
        `<circle cx="66.2" cy="77.2" r="0.6"/><circle cx="69" cy="78.2" r="0.55"/><circle cx="64.5" cy="78.8" r="0.55"/>` +
        `<circle cx="71.4" cy="77.4" r="0.5"/><circle cx="88.6" cy="77.4" r="0.5"/><circle cx="91" cy="78.2" r="0.55"/>` +
        `<circle cx="93.8" cy="77.2" r="0.6"/><circle cx="95.5" cy="78.8" r="0.55"/>` +
        `</g>`,
    );
  }

  parts.push(
    `<g class="hf-nose">` +
      `<path d="${noseSpec.stroke}" fill="none" stroke="${pal.skinStroke}" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/>` +
      (noseSpec.shadow
        ? `<path d="${noseSpec.shadow}" fill="none" stroke="${pal.skinDark}" stroke-width="0.85" stroke-linecap="round"/>`
        : "") +
      `</g>`,
  );

  parts.push(
    `<g class="companion-brows">` +
      `<path d="${
        mf.brows[0]
      }" fill="none" stroke="${pal.browStroke}" stroke-width="2.1" stroke-linecap="round"/>` +
      `<path d="${
        mf.brows[1]
      }" fill="none" stroke="${pal.browStroke}" stroke-width="2.1" stroke-linecap="round"/>` +
      `</g>`,
  );

  if (mf.pupilMode === "closed") {
    parts.push(
      `<g class="companion-eyes">` +
        `<path d="M65.2 71 Q70.5 74.2 75.8 71" fill="none" stroke="#221c1a" stroke-width="1.5" stroke-linecap="round"/>` +
        `<path d="M84.2 71 Q89.5 74.2 94.8 71" fill="none" stroke="#221c1a" stroke-width="1.5" stroke-linecap="round"/>` +
        `</g>`,
    );
  } else {
    parts.push(`<g class="companion-eyes">`);
    parts.push(
      `<path class="companion-eye-white" d="${eyeSpec.leftSclera}" fill="#ffffff" stroke="#2a2320" stroke-width="0.7"/>` +
        `<path class="companion-eye-white" d="${eyeSpec.rightSclera}" fill="#ffffff" stroke="#2a2320" stroke-width="0.7"/>`,
    );
    if (mf.pupilMode === "hearts") {
      parts.push(
        `<path d="${humanHeartPath(70.5, 70.6, 3.1)}" fill="#e2306c"/>` +
          `<path d="${humanHeartPath(89.5, 70.6, 3.1)}" fill="#e2306c"/>`,
      );
    } else if (mf.pupilMode === "stars") {
      parts.push(
        `<path d="${
          humanStarPath(70.5, 70.6, 3.6)
        }" fill="#f2b824" stroke="#8a5a00" stroke-width="0.5"/>` +
          `<path d="${
            humanStarPath(89.5, 70.6, 3.6)
          }" fill="#f2b824" stroke="#8a5a00" stroke-width="0.5"/>`,
      );
    } else {
      parts.push(
        `<circle cx="${lx}" cy="${ly}" r="${
          r.toFixed(2)
        }" fill="url(#${pal.pfx}-iris)"/>` +
          `<circle cx="${rx}" cy="${ry}" r="${
            r.toFixed(2)
          }" fill="url(#${pal.pfx}-iris)"/>` +
          `<path class="companion-glint" d="${
            humanGlintPath(lx, ly, r)
          }" fill="#ffffff"/>` +
          `<path class="companion-glint" d="${
            humanGlintPath(rx, ry, r)
          }" fill="#ffffff"/>`,
      );
    }
    parts.push(
      `<path d="${eyeSpec.leftLid}" fill="none" stroke="#221c1a" stroke-width="1.35" stroke-linecap="round"/>` +
        `<path d="${eyeSpec.rightLid}" fill="none" stroke="#221c1a" stroke-width="1.35" stroke-linecap="round"/>`,
    );
    if (eyeSpec.leftCrease && eyeSpec.rightCrease) {
      parts.push(
        `<path d="${eyeSpec.leftCrease}" fill="none" stroke="${pal.skinStroke}" stroke-width="0.7" stroke-linecap="round"/>` +
          `<path d="${eyeSpec.rightCrease}" fill="none" stroke="${pal.skinStroke}" stroke-width="0.7" stroke-linecap="round"/>`,
      );
    }
    parts.push(`</g>`);
  }

  if (a.facialHair !== "none") {
    const fh = FACIAL_HAIR_PATHS[a.facialHair];
    parts.push(
      `<path class="hf-facial-hair" data-facial-hair="${a.facialHair}" d="${fh.main}" fill="${a.hairColor}" fill-rule="evenodd"${
        fh.opacity ? ` fill-opacity="${fh.opacity}"` : ""
      }/>`,
    );
  }

  parts.push(
    `<path class="companion-mouth${
      mf.mouthOpen ? " is-open" : ""
    }" d="${mf.mouth}" fill="${
      mf.mouthOpen ? "#6d2330" : "none"
    }" stroke="${pal.lipStroke}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
  if (mf.teeth) {
    parts.push(
      `<path d="${mf.teeth}" fill="none" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>`,
    );
  }

  if (hair.fade) {
    parts.push(
      `<path d="${hair.fade}" fill="${a.hairColor}" fill-opacity="0.48"/>`,
    );
  }
  if (hair.front) {
    parts.push(
      `<path d="${hair.front}" fill="${a.hairColor}" stroke="${pal.hairDark}" stroke-width="0.85" stroke-linejoin="round"/>`,
    );
  }
  if (hair.highlight) {
    parts.push(
      `<path d="${hair.highlight}" fill="none" stroke="${
        a.hairStyle === "bald" ? "#ffffff" : pal.hairLight
      }" stroke-opacity="${
        a.hairStyle === "bald" ? "0.42" : "0.38"
      }" stroke-width="1.4" stroke-linecap="round"/>`,
    );
  }

  const gShapes = glassesShapes(a.glasses, a.glassesColor);
  if (gShapes.length > 0) {
    parts.push(
      `<g class="hf-glasses" data-glasses="${a.glasses}">${
        serializeShapes(gShapes)
      }</g>`,
    );
  }
  const hShapes = hatShapes(a.hat, a.hatColor);
  if (hShapes.length > 0) {
    parts.push(
      `<g class="hf-hat" data-hat="${a.hat}">${serializeShapes(hShapes)}</g>`,
    );
  }

  parts.push(`</svg>`);
  return parts.join("");
}
