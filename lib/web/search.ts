/**
 * Settings → Browser → Default search engine: the engines Qutty knows, a custom one as a URL
 * template with `%s`, and what the address field (and the start page's search box) turns words
 * into. Pure and client-safe (tests/web_search_test.ts).
 *
 * A custom template is checked like any URL a web tile opens, and more: `https:` only, a host,
 * no user name or password, no whitespace or control characters, `%s` at least once, at most
 * {@linkcode MAX_TEMPLATE} characters. Anything else is refused (the setting keeps what it had).
 *
 * @module
 */

import { fillSearchTemplate, parseWebUrl } from "./url.ts";

/** A built-in engine, or `custom` (Settings → Browser's template). */
export type SearchEngineId =
  | "google"
  | "duckduckgo"
  | "bing"
  | "brave"
  | "kagi"
  | "custom";

/** A built-in engine: its name and its URL template (`%s` is the query). */
export interface SearchEngine {
  id: Exclude<SearchEngineId, "custom">;
  label: string;
  template: string;
}

/** The built-in engines, in the order Settings lists them. */
export const SEARCH_ENGINES: readonly SearchEngine[] = [
  {
    id: "google",
    label: "Google",
    template: "https://www.google.com/search?q=%s",
  },
  {
    id: "duckduckgo",
    label: "DuckDuckGo",
    template: "https://duckduckgo.com/?q=%s",
  },
  { id: "bing", label: "Bing", template: "https://www.bing.com/search?q=%s" },
  {
    id: "brave",
    label: "Brave",
    template: "https://search.brave.com/search?q=%s",
  },
  { id: "kagi", label: "Kagi", template: "https://kagi.com/search?q=%s" },
];

/** The engine until the user picks one. */
export const DEFAULT_SEARCH_ENGINE: SearchEngineId = "google";

/** The longest custom template kept. */
const MAX_TEMPLATE = 2048;

/** The search settings (part of Settings → Links' store, lib/links.ts). */
export interface SearchSettings {
  search: SearchEngineId;
  /** The custom template (`search: "custom"`), checked; empty: none yet. */
  searchCustom: string;
}

/** Whether `v` is an engine id. */
export function isSearchEngineId(v: unknown): v is SearchEngineId {
  return v === "custom" || SEARCH_ENGINES.some((e) => e.id === v);
}

/**
 * A custom template, checked: trimmed, `https:` with a host, no credentials, no whitespace or
 * control characters, `%s` at least once; else `null`.
 */
export function sanitizeSearchTemplate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text === "" || text.length > MAX_TEMPLATE) return null;
  // deno-lint-ignore no-control-regex -- control characters are what it refuses
  if (/[\s\x00-\x1f\x7f]/.test(text)) return null;
  if (!text.includes("%s")) return null;
  // Checked with a sample query in place of `%s` (a bare `%s` is not valid percent-encoding).
  const url = parseWebUrl(fillSearchTemplate(text, "test"));
  if (!url || url.protocol !== "https:" || !url.hostname) return null;
  if (url.username || url.password) return null;
  return text;
}

/** The template the settings search with (a custom one not set yet: the default engine's). */
export function searchTemplate(s: SearchSettings): string {
  if (s.search === "custom") {
    return sanitizeSearchTemplate(s.searchCustom) ?? defaultTemplate();
  }
  return SEARCH_ENGINES.find((e) => e.id === s.search)?.template ??
    defaultTemplate();
}

function defaultTemplate(): string {
  return SEARCH_ENGINES.find((e) => e.id === DEFAULT_SEARCH_ENGINE)!.template;
}

/** The engine's name, as "Search <name> for …" says it (a custom one: its host). */
export function searchEngineLabel(s: SearchSettings): string {
  if (s.search !== "custom") {
    return SEARCH_ENGINES.find((e) => e.id === s.search)?.label ?? "Google";
  }
  const template = sanitizeSearchTemplate(s.searchCustom);
  if (!template) return searchEngineLabel({ ...s, search: "google" });
  const host = parseWebUrl(fillSearchTemplate(template, "x"))?.hostname ?? "";
  return host.replace(/^www\./, "") || "the web";
}

/** The URL that searches `query` with `template`. */
export function searchUrl(template: string, query: string): string {
  return fillSearchTemplate(template, query.trim());
}
