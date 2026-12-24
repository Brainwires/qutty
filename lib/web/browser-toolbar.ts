/**
 * Pure selection logic for the workspace-level browser toolbar (`workspace-web-bar`).
 *
 * The workspace shows a single fixed-position browser navigation toolbar (Back / Forward /
 * Reload / Home / URL bar / Bookmarks bar) right above the tile stage whenever at least one
 * non-minimized web tile is visible in the current view. Moving the toolbar out of individual
 * tile headers prevents dynamic page titles from shifting the navigation buttons and URL bar,
 * and avoids duplicating the bookmarks bar across side-by-side web tiles.
 *
 * Client-safe, no DOM.
 *
 * @module
 */

/** Minimal tile shape inspected by {@linkcode selectActiveBrowserTileId}. */
export interface BrowserTileCandidate {
  readonly id: string;
  readonly web?: unknown;
  readonly minimized?: boolean;
  readonly lastUsedAt: number;
}

/**
 * Choose which visible web tile the workspace-level browser toolbar controls:
 * 1. `focusedId`, if it is a currently visible (non-minimized) web tile.
 * 2. Otherwise `lastActiveWebId`, if it is still a currently visible web tile (so focusing a
 *    terminal beside a web tile keeps the toolbar stable with zero layout shift).
 * 3. Otherwise the most recently used visible web tile (`lastUsedAt` descending).
 * 4. Otherwise `null` (no visible web tile — toolbar hides and reclaims full workspace height).
 */
export function selectActiveBrowserTileId(
  terminals: readonly BrowserTileCandidate[],
  focusedId: string | null,
  visibleIds: ReadonlySet<string>,
  lastActiveWebId: string | null,
): string | null {
  let focusedMatch: string | null = null;
  let lastMatch: string | null = null;
  let freshest: BrowserTileCandidate | null = null;

  for (const t of terminals) {
    if (t.web === undefined || t.minimized || !visibleIds.has(t.id)) continue;
    if (t.id === focusedId) focusedMatch = t.id;
    if (t.id === lastActiveWebId) lastMatch = t.id;
    if (!freshest || t.lastUsedAt > freshest.lastUsedAt) freshest = t;
  }

  return focusedMatch ?? lastMatch ?? freshest?.id ?? null;
}
