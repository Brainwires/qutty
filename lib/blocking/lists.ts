/**
 * The bundled block lists: what each is (scripts/build-blocklists.ts writes them, and their
 * description, lib/blocking/bundled.ts), Safari's per-list rule limit, and which lists each
 * Settings → Browser → Content blocking choice turns on.
 *
 * Pure and client-safe.
 *
 * @module
 */

import type { ContentRule, ConvertStats } from "./abp.ts";

/** The URL prefix the lists are served under on the app's origin (lib/blocking/plugin.ts). */
export const BLOCKLISTS_PATH = "/blocklists/";

/** Safari's limit: the most rules one compiled content-blocker list may have. */
export const MAX_RULES_PER_LIST = 150_000;

/** Settings → Browser → Content blocking: off, trackers only, or ads and trackers. */
export type BlockingMode = "off" | "trackers" | "ads";

export const BLOCKING_MODES: readonly {
  id: BlockingMode;
  label: string;
}[] = [
  { id: "off", label: "Off" },
  { id: "trackers", label: "Block trackers" },
  { id: "ads", label: "Block ads & trackers" },
];

const ALLOW_HINT =
  '"Allow ads on this site" (the ⋯ menu or the shield) lets a site through.';

/** How Settings → Browser → Content blocking shows. */
export interface BlockingSetting {
  /** The runtime cannot block: the choice is shown, disabled. */
  disabled: boolean;
  /** What it says under the choice. */
  hint: string;
}

/**
 * Settings → Browser → Content blocking, from whether the runtime can block (`available`) and
 * reports counts, and the chosen `mode`.
 */
export function blockingSetting(
  support: { available: boolean; counts: boolean },
  mode: BlockingMode,
): BlockingSetting {
  if (!support.available) {
    return {
      disabled: true,
      hint:
        "Needs a runtime update: this version of Qutty's runtime cannot block content in web tiles yet.",
    };
  }
  const shield = support.counts
    ? "The shield in the address bar shows how many were blocked on the page."
    : "The shield in the address bar shows that blocking is on.";
  return {
    disabled: false,
    hint: mode === "off"
      ? "Web tiles load everything a page asks for."
      : mode === "ads"
      ? `Ads and trackers are blocked with the bundled EasyList and EasyPrivacy lists. ${shield} ${ALLOW_HINT}`
      : `Trackers are blocked with the bundled EasyPrivacy list. ${shield} ${ALLOW_HINT}`,
  };
}

/**
 * What Settings says of a list the runtime refused (lib/blocking/blocker.ts): its name and the
 * rule at fault. `lists` names the list (else its id).
 */
export function blockingProblemText(
  problem: { listId: string; ruleIndex?: number },
  lists: readonly BundledList[],
): string {
  const list = lists.find((l) => l.parts.some((p) => p.id === problem.listId));
  const name = list
    ? list.parts.length > 1 ? `${list.name} (${problem.listId})` : list.name
    : problem.listId;
  const where = problem.ruleIndex === undefined
    ? ""
    : ` at rule ${problem.ruleIndex}`;
  return `The runtime refused ${name}${where}, so it is not used.`;
}

/** Whether `v` is a {@linkcode BlockingMode}. */
export function isBlockingMode(v: unknown): v is BlockingMode {
  return v === "off" || v === "trackers" || v === "ads";
}

/** One compiled part of a list: its rule list id (what the engine compiles it as) and file. */
export interface ListPart {
  /** The rule list id (`"easylist"`, or `"easylist-2"` for a list split in parts). */
  id: string;
  /** Its file in resources/blocklists/ (served at `/blocklists/<file>`). */
  file: string;
  rules: number;
}

/** A bundled list: where it came from, its license, its parts and how it converted. */
export interface BundledList {
  id: string;
  /** What it blocks: `"ads"` (EasyList) or `"trackers"` (EasyPrivacy). */
  kind: "ads" | "trackers";
  name: string;
  /** The pinned source (a fixed revision) and its sha256. */
  url: string;
  sha256: string;
  license: string;
  parts: ListPart[];
  stats: ConvertStats;
}

/**
 * Split `rules` into lists of at most `max` rules. The exceptions (`ignore-previous-rules`) only
 * undo rules of their own list, so every part ends with all of them; the other rules are shared
 * out in order. No rules: no lists.
 */
export function splitRules(
  rules: readonly ContentRule[],
  max: number = MAX_RULES_PER_LIST,
): ContentRule[][] {
  if (!rules.length) return [];
  const exceptions = rules.filter((r) =>
    r.action.type === "ignore-previous-rules"
  );
  const others = rules.filter((r) => r.action.type !== "ignore-previous-rules");
  const room = max - exceptions.length;
  if (room < 1) {
    throw new Error(
      `${exceptions.length} exceptions leave no room under ${max} rules a list`,
    );
  }
  if (!others.length) return [exceptions];
  const parts: ContentRule[][] = [];
  for (let i = 0; i < others.length; i += room) {
    parts.push([...others.slice(i, i + room), ...exceptions]);
  }
  return parts;
}

/**
 * The rule list ids `mode` applies to a page, from the bundled `lists`: none when off, the
 * tracker lists for `"trackers"`, the ad lists and the tracker lists for `"ads"`.
 */
export function ruleListIds(
  mode: BlockingMode,
  lists: readonly BundledList[],
): string[] {
  if (mode === "off") return [];
  return lists
    .filter((l) => mode === "ads" || l.kind === "trackers")
    .flatMap((l) => l.parts.map((p) => p.id));
}
