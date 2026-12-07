/**
 * What names a tile group (lib/workspace/groups.ts has the groups themselves and their reducer):
 * its id, name and colour, their limits and how each is checked. Apart so that saved layouts
 * (lib/workspace/arrangement.ts) can keep groups without the workspace's reducer.
 *
 * Pure and DOM-free (tests/tile_groups_test.ts).
 *
 * @module
 */

import { isTintId, TINT_IDS, type TintId } from "./themes.ts";

/** A group's colour: one of the theme's tints (lib/workspace/themes.ts), so it follows the theme. */
export type GroupColor = TintId;

/** The colours a group can take, in the order new groups get them. */
export const GROUP_COLORS: readonly GroupColor[] = TINT_IDS;

/** The menus' names for the colours. */
export const GROUP_COLOR_LABELS: Record<GroupColor, string> = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
};

/** What names a group: its id, name and colour (what a moved tile and a layout carry). */
export interface GroupDef {
  id: string;
  name: string;
  color: GroupColor;
}

/** The longest group name. */
export const MAX_GROUP_NAME = 40;
/** The most groups a workspace (or a layout) keeps. */
export const MAX_GROUPS = 32;
const GROUP_ID = /^g-[a-z0-9]{1,32}$/;

/** A fresh group id. */
export function newGroupId(
  random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(6)),
): string {
  return `g-${
    [...random()].map((b) => b.toString(16).padStart(2, "0")).join("")
  }`;
}

/** Whether `v` is a group id. */
export function isGroupId(v: unknown): v is string {
  return typeof v === "string" && GROUP_ID.test(v);
}

/** A group name from the user or storage (one line, trimmed), or `undefined` when empty. */
export function cleanGroupName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  // deno-lint-ignore no-control-regex
  const name = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(
    0,
    MAX_GROUP_NAME,
  ).trim();
  return name || undefined;
}

/** The first free "Group N" name. */
export function defaultGroupName(groups: readonly GroupDef[]): string {
  const taken = new Set(groups.map((g) => g.name.toLowerCase()));
  for (let i = 1;; i++) {
    const name = `Group ${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** The colour a new group gets: the first one no group has, else the next in turn. */
export function nextGroupColor(groups: readonly GroupDef[]): GroupColor {
  const used = new Set(groups.map((g) => g.color));
  return GROUP_COLORS.find((c) => !used.has(c)) ??
    GROUP_COLORS[groups.length % GROUP_COLORS.length];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A group's name, id and colour from storage or another window (untrusted), or `undefined`. */
export function sanitizeGroupDef(v: unknown): GroupDef | undefined {
  if (!isObject(v) || !isGroupId(v.id)) return undefined;
  const name = cleanGroupName(v.name);
  if (!name) return undefined;
  return { id: v.id, name, color: isTintId(v.color) ? v.color : "blue" };
}
