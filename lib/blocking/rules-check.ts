/**
 * The checks Denext makes before it compiles a rule list (`compileContentRules`): every engine
 * checks a list the same way, and a rule it cannot take is refused with its index, never
 * ignored. scripts/build-blocklists.ts refuses to write a list that fails them, and the tests'
 * fake runtime (tests/blocking_engine_test.ts) uses them to answer as Denext does.
 *
 * Refused: `load-context`, `if-frame-url`, `unless-frame-url`, `request-method`, the actions
 * `notify`, `redirect` and `modify-headers`, an unknown field or action, an unknown resource
 * type or load type, `if-domain` / `unless-domain` entries that are not lower-case ASCII domains
 * (a leading `*` takes subdomains), two scope fields in one trigger, a `selector` on any action
 * but `css-display-none`, and the size limits below. The `url-filter` syntax itself is the
 * engine's to check (a subset of regex, lib/blocking/abp.ts makes only that).
 *
 * Pure: no I/O.
 *
 * @module
 */

import { hasControl } from "./abp.ts";
import { MAX_RULES_PER_LIST as MAX_RULES } from "./lists.ts";

/** The largest list Denext compiles, in bytes of JSON. */
const MAX_LIST_BYTES = 32 * 1024 * 1024;
/** The most entries a trigger's array may have. */
const MAX_TRIGGER_ENTRIES = 50_000;
/** The longest `url-filter`, in bytes. */
const MAX_URL_FILTER = 4096;
/** The longest `selector`, in bytes. */
const MAX_SELECTOR = 8192;

/** The trigger fields Denext refuses by name (rather than as unknown). */
const REFUSED_TRIGGER = new Set([
  "load-context",
  "if-frame-url",
  "unless-frame-url",
  "request-method",
]);
/** The actions Denext refuses by name. */
const REFUSED_ACTIONS = new Set(["notify", "redirect", "modify-headers"]);
/** The actions Denext takes. */
const ACTIONS = new Set([
  "block",
  "block-cookies",
  "css-display-none",
  "ignore-previous-rules",
  "make-https",
]);
const RESOURCE_TYPES = new Set([
  "document",
  "image",
  "style-sheet",
  "script",
  "font",
  "raw",
  "svg-document",
  "media",
  "popup",
  "ping",
  "fetch",
  "websocket",
  "other",
]);
const SCOPES = ["if-domain", "unless-domain", "if-top-url", "unless-top-url"];

/** Why a list was refused: the rule at fault (`ruleIndex`, absent for the whole list's fault). */
export interface RulesProblem {
  ruleIndex?: number;
  message: string;
}

const encoder = new TextEncoder();

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** `value` as a non-empty array of strings (named `name`), or why it is not one. */
function strings(value: unknown, name: string): string[] | string {
  if (
    !Array.isArray(value) || !value.length ||
    !value.every((v) => typeof v === "string")
  ) {
    return `"${name}" must be a non-empty array of strings`;
  }
  if (value.length > MAX_TRIGGER_ENTRIES) {
    return `"${name}" has more than ${MAX_TRIGGER_ENTRIES} entries`;
  }
  return value as string[];
}

/** Why `trigger` is refused, or `undefined`. */
function triggerProblem(trigger: unknown): string | undefined {
  if (!isObject(trigger)) return '"trigger" must be an object';
  let scope: string | undefined;
  for (const [key, value] of Object.entries(trigger)) {
    if (key === "url-filter") {
      if (typeof value !== "string") return '"url-filter" must be a string';
      if (encoder.encode(value).length > MAX_URL_FILTER) {
        return `"url-filter" is longer than ${MAX_URL_FILTER} bytes`;
      }
    } else if (key === "url-filter-is-case-sensitive") {
      if (typeof value !== "boolean") {
        return '"url-filter-is-case-sensitive" must be a boolean';
      }
    } else if (SCOPES.includes(key)) {
      if (scope) return `"${scope}" and "${key}" can't be in the same trigger`;
      scope = key;
      const entries = strings(value, key);
      if (typeof entries === "string") return entries;
      if (key === "if-domain" || key === "unless-domain") {
        const bad = entries.find((e) => !/^\*?[a-z0-9.-]{1,253}$/.test(e));
        if (bad !== undefined) {
          return `"${key}" has "${bad}", not a lower-case ASCII domain`;
        }
      }
    } else if (key === "resource-type") {
      const names = strings(value, key);
      if (typeof names === "string") return names;
      const bad = names.find((n) => !RESOURCE_TYPES.has(n));
      if (bad !== undefined) {
        return `"resource-type" has an unknown type "${bad}"`;
      }
    } else if (key === "load-type") {
      const names = strings(value, key);
      if (typeof names === "string") return names;
      const bad = names.find((n) => n !== "first-party" && n !== "third-party");
      if (bad !== undefined) {
        return `"load-type" has an unknown value "${bad}"`;
      }
    } else if (REFUSED_TRIGGER.has(key)) {
      return `"${key}" is not supported`;
    } else {
      return `"trigger" has an unknown field "${key}"`;
    }
  }
  if (typeof trigger["url-filter"] !== "string") {
    return '"url-filter" must be a string';
  }
  return undefined;
}

/** Why `action` is refused, or `undefined`. */
function actionProblem(action: unknown): string | undefined {
  if (!isObject(action)) return '"action" must be an object';
  for (const key of Object.keys(action)) {
    if (key !== "type" && key !== "selector") {
      return `"action" has an unknown field "${key}"`;
    }
  }
  const type = action.type;
  if (typeof type !== "string") return '"action" needs a "type" string';
  if (REFUSED_ACTIONS.has(type)) return `the action "${type}" is not supported`;
  if (!ACTIONS.has(type)) return `the action type "${type}" is unknown`;
  const selector = action.selector;
  if (type !== "css-display-none") {
    return selector === undefined
      ? undefined
      : '"selector" is only for css-display-none';
  }
  if (typeof selector !== "string" || !selector) {
    return 'css-display-none needs a non-empty "selector" string';
  }
  if (encoder.encode(selector).length > MAX_SELECTOR) {
    return `"selector" is longer than ${MAX_SELECTOR} bytes`;
  }
  if (/[{}]/.test(selector) || hasControl(selector)) {
    return "\"selector\" has '{', '}' or a control character";
  }
  if (selector.includes("/*")) return '"selector" has a comment';
  return undefined;
}

/** Why rule list `json` (Safari content-blocker JSON) would be refused, or `undefined`. */
export function checkContentRules(json: string): RulesProblem | undefined {
  if (encoder.encode(json).length > MAX_LIST_BYTES) {
    return { message: `the list is larger than ${MAX_LIST_BYTES} bytes` };
  }
  let rules: unknown;
  try {
    rules = JSON.parse(json);
  } catch {
    return { message: "the list is not JSON" };
  }
  if (!Array.isArray(rules)) return { message: "the list is not an array" };
  if (rules.length > MAX_RULES) {
    return { message: `the list has more than ${MAX_RULES} rules` };
  }
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    const keys = isObject(rule) ? Object.keys(rule) : [];
    const problem = !isObject(rule) || keys.length !== 2 ||
        !("trigger" in rule) || !("action" in rule)
      ? 'must be an object with "trigger" and "action"'
      : triggerProblem(rule.trigger) ?? actionProblem(rule.action);
    if (problem) return { ruleIndex: i, message: `rule ${i}: ${problem}` };
  }
  return undefined;
}
