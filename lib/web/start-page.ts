/**
 * What a new web tile opens (the `+` menu's Web Browser → Open, Shell → New Web Page, a layout's
 * web tile with no page): the home page (Settings → Links → Home page), else, with none set, a
 * blank page the tile draws itself (lib/web/url.ts `BLANK_PAGE`).
 *
 * One function on purpose: the browser roadmap's start page plugs in here.
 *
 * @module
 */

import type { LinkSettings } from "../links.ts";
import { BLANK_PAGE, parseWebUrl } from "./url.ts";

/** The page a new web tile opens. */
export function newWebTileUrl(links: Pick<LinkSettings, "home">): string {
  return parseWebUrl(links.home) ? links.home : BLANK_PAGE;
}
