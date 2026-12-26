/**
 * Pure classification and selection helpers for the unified contextual workspace toolbar
 * (`.workspace-toolbar`), which sits right beneath the tab bar and adapts automatically to the
 * currently focused tile type.
 *
 * Client-safe, no DOM.
 *
 * @module
 */

/** Every tile kind supported by the unified contextual workspace toolbar. */
export type WorkspaceTileKind =
  | "web"
  | "terminal"
  | "ssh"
  | "agent"
  | "editor"
  | "scm"
  | "containers"
  | "db"
  | "api"
  | "tests"
  | "jupyter"
  | "playground"
  | "debug"
  | "denext"
  | "fleet"
  | "rmd"
  | "vnc"
  | "rdp";

/** Minimal tile descriptor needed to classify a tile's toolbar kind. */
export interface ToolbarTileProbe {
  readonly id: string;
  readonly minimized?: boolean;
  readonly web?: unknown;
  readonly ssh?: unknown;
  readonly chat?: unknown;
  readonly editor?: unknown;
  readonly scm?: unknown;
  readonly containers?: unknown;
  readonly db?: unknown;
  readonly api?: unknown;
  readonly tests?: unknown;
  readonly jupyter?: unknown;
  readonly playground?: unknown;
  readonly debug?: unknown;
  readonly denext?: unknown;
  readonly fleet?: unknown;
  readonly rmd?: unknown;
  readonly vnc?: unknown;
  readonly rdp?: unknown;
}

/** Classify `entry` into its {@linkcode WorkspaceTileKind}. */
export function workspaceTileKindOf(
  entry: ToolbarTileProbe,
): WorkspaceTileKind {
  if (entry.web !== undefined) return "web";
  if (entry.chat !== undefined) return "agent";
  if (entry.editor !== undefined) return "editor";
  if (entry.scm !== undefined) return "scm";
  if (entry.containers !== undefined) return "containers";
  if (entry.db !== undefined) return "db";
  if (entry.api !== undefined) return "api";
  if (entry.tests !== undefined) return "tests";
  if (entry.jupyter !== undefined) return "jupyter";
  if (entry.playground !== undefined) return "playground";
  if (entry.debug !== undefined) return "debug";
  if (entry.denext !== undefined) return "denext";
  if (entry.fleet !== undefined) return "fleet";
  if (entry.rmd !== undefined) return "rmd";
  if (entry.vnc !== undefined) return "vnc";
  if (entry.rdp !== undefined) return "rdp";
  if (entry.ssh !== undefined) return "ssh";
  return "terminal";
}

/** Selected active tile driving the workspace-level contextual toolbar. */
export interface ActiveToolbarTile {
  readonly id: string;
  readonly kind: WorkspaceTileKind;
}

/**
 * Select the currently focused visible tile to drive the contextual workspace toolbar.
 * Returns `null` when no visible tile is focused (empty workspace, Start Hub, or all minimized).
 */
export function selectFocusedToolbarTile(
  terminals: readonly ToolbarTileProbe[],
  focusedId: string | null,
  visibleIds: ReadonlySet<string>,
): ActiveToolbarTile | null {
  if (!focusedId || !visibleIds.has(focusedId)) return null;
  const entry = terminals.find((t) => t.id === focusedId);
  if (!entry || entry.minimized) return null;
  return { id: entry.id, kind: workspaceTileKindOf(entry) };
}

/** Minimal DOM-like element surface for checking tile/toolbar focus containment. */
export interface FocusElementLike {
  closest?(selector: string): { dataset?: { tileId?: string } } | null;
}

/** Minimal DOM-like container surface for checking descendant focus containment. */
export interface FocusContainerLike {
  contains(node: unknown): boolean;
}

/**
 * Whether `activeEl` is inside the workspace-level contextual toolbar
 * (`[data-testid=workspace-toolbar]`) currently serving tile `id` (e.g. a web tile's URL bar).
 */
export function isFocusInTileToolbar(
  id: string,
  activeEl: FocusElementLike | null | undefined,
): boolean {
  if (!activeEl || typeof activeEl.closest !== "function") return false;
  const bar = activeEl.closest("[data-testid=workspace-toolbar]");
  return bar?.dataset?.tileId === id;
}

/**
 * Whether `activeEl` is already inside tile `id` itself (`root`) or its active contextual
 * workspace toolbar strip, so focus-restoration effects never steal focus from the URL bar or
 * toolbar controls.
 */
export function isFocusInTileOrToolbar(
  id: string,
  activeEl: FocusElementLike | null | undefined,
  root?: FocusContainerLike | null,
): boolean {
  if (!activeEl) return false;
  if (root?.contains(activeEl)) return true;
  return isFocusInTileToolbar(id, activeEl);
}
