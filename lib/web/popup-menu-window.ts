/**
 * Floating native popup-menu window protocol and pure helpers.
 *
 * Web tiles backed by native WebViews (`WKWebView`, `WebView2`, `WebKitGTK`) draw above the
 * workspace page's HTML. Previously, opening any `PopupMenu` (such as right-clicking a YouTube
 * video) registered an HTML overlay (`useHtmlOverlay()`), which called `setOccluded(true)` on
 * every native WebView and froze video playback on a static PNG snapshot while the menu was open.
 *
 * Instead, when a live native WebView is mounted, Qutty renders the `PopupMenu` in a reusable
 * transparent, frameless OS child window (`/popup-menu`, managed by `desktop/popup-menu.ts`)
 * positioned directly over the workspace window's viewport — above every live native WebView —
 * without ever occluding or snapshotting the WebView.
 *
 * Client-safe, no runtime APIs.
 *
 * @module
 */

import type { MenuAnchor } from "./menu-position.ts";

/** The route of the floating popup-menu window. */
export const POPUP_MENU_URL = "/popup-menu";

/** Maximum serialized entries per menu request (defense against oversized IPC payloads). */
const MAX_MENU_ENTRIES = 500;

/** Maximum submenu nesting depth. */
export const MAX_MENU_DEPTH = 8;

/** A point in the workspace viewport (CSS pixels). */
export interface PopupMenuPoint {
  x: number;
  y: number;
}

/** Where a popup menu anchors: a pointer coordinate or an element rectangle. */
export type PopupMenuAt = PopupMenuPoint | MenuAnchor;

/** Viewport dimensions of the workspace window (CSS pixels). */
export interface PopupMenuViewport {
  width: number;
  height: number;
}

/** Serializable icon descriptor for menu entries rendered in the floating window. */
export interface SerializedMenuIcon {
  kind: "web-icon";
  name: string;
  size?: number;
  filled?: boolean;
}

/** JSON-serializable menu entry sent from the workspace window to `/popup-menu`. */
export type SerializedMenuEntry =
  | {
    kind: "item";
    id: string;
    /** Unique key into the parent window's action callback map. */
    actionKey: string;
    label: string;
    icon?: SerializedMenuIcon;
    hint?: string;
    checked?: boolean;
    disabled?: boolean;
    danger?: boolean;
    title?: string;
  }
  | {
    kind: "submenu";
    id: string;
    label: string;
    icon?: SerializedMenuIcon;
    entries: SerializedMenuEntry[];
  }
  | { kind: "sep" }
  | { kind: "heading"; label: string };

/** Snapshot of active CSS custom properties and root attributes for theme/scale parity. */
export interface PopupMenuThemeSnapshot {
  vars: Record<string, string>;
  scheme?: string;
  attrs?: Record<string, string>;
}

/** Request from a workspace window to display a popup menu in its floating child window. */
export interface PopupMenuOpenRequest {
  openId: number;
  at: PopupMenuAt;
  entries: SerializedMenuEntry[];
  label: string;
  testid?: string;
  viewport: PopupMenuViewport;
  child?: boolean;
  hasItemContext?: boolean;
  theme?: PopupMenuThemeSnapshot;
}

/** Acknowledgement returned by `popupMenuOpen`. */
export interface PopupMenuOpenAck {
  supported: boolean;
  openId: number;
}

/** State pushed from the hub to the `/popup-menu` window. */
export type PopupMenuWindowState =
  | {
    open: false;
    openId: number;
  }
  | {
    open: true;
    openId: number;
    at: PopupMenuAt;
    entries: SerializedMenuEntry[];
    label: string;
    testid?: string;
    hasItemContext?: boolean;
    theme?: PopupMenuThemeSnapshot;
  };

/** Interaction result sent from the hub back to the parent workspace window. */
export type PopupMenuResult =
  | {
    openId: number;
    kind: "pick";
    actionKey: string;
    id: string;
    newTile: boolean;
  }
  | {
    openId: number;
    kind: "close";
  }
  | {
    openId: number;
    kind: "item-context";
    id: string;
    at: PopupMenuPoint;
  };

/** Minimal input shape accepted by {@linkcode serializeMenuEntries}. */
export type SerializableMenuEntry<THow = { newTile: boolean }> =
  | {
    kind: "item";
    id: string;
    label: string;
    icon?: unknown;
    hint?: string;
    checked?: boolean;
    disabled?: boolean;
    danger?: boolean;
    title?: string;
    run(how: THow): void;
  }
  | {
    kind: "submenu";
    id: string;
    label: string;
    icon?: unknown;
    entries(): SerializableMenuEntry<THow>[];
  }
  | { kind: "sep" }
  | { kind: "heading"; label: string };

/** Result of serializing a menu tree for IPC. */
export interface SerializedMenuBundle<THow = { newTile: boolean }> {
  entries: SerializedMenuEntry[];
  actions: Map<string, (how: THow) => void>;
}

/**
 * Recursively serialize `entries` into JSON-safe {@linkcode SerializedMenuEntry} nodes while
 * storing each item's `run` callback in `actions`, keyed by a unique `actionKey`.
 */
export function serializeMenuEntries<THow = { newTile: boolean }>(
  entries: readonly SerializableMenuEntry<THow>[],
  extractIcon?: (icon: unknown) => SerializedMenuIcon | undefined,
): SerializedMenuBundle<THow> {
  const actions = new Map<string, (how: THow) => void>();
  let seq = 0;
  let total = 0;

  const walk = (
    list: readonly SerializableMenuEntry<THow>[],
    depth: number,
  ): SerializedMenuEntry[] => {
    if (depth > MAX_MENU_DEPTH || total >= MAX_MENU_ENTRIES) return [];
    const out: SerializedMenuEntry[] = [];
    for (const entry of list) {
      if (total >= MAX_MENU_ENTRIES) break;
      total++;
      if (entry.kind === "sep") {
        out.push({ kind: "sep" });
      } else if (entry.kind === "heading") {
        out.push({ kind: "heading", label: entry.label });
      } else if (entry.kind === "submenu") {
        const icon = extractIcon?.(entry.icon);
        let children: SerializableMenuEntry<THow>[] = [];
        if (depth < MAX_MENU_DEPTH) {
          try {
            children = entry.entries();
          } catch {
            children = [];
          }
        }
        out.push({
          kind: "submenu",
          id: entry.id,
          label: entry.label,
          ...(icon ? { icon } : {}),
          entries: walk(children, depth + 1),
        });
      } else {
        const actionKey = `a${++seq}`;
        actions.set(actionKey, entry.run);
        const icon = extractIcon?.(entry.icon);
        out.push({
          kind: "item",
          id: entry.id,
          actionKey,
          label: entry.label,
          ...(icon ? { icon } : {}),
          ...(entry.hint !== undefined ? { hint: entry.hint } : {}),
          ...(typeof entry.checked === "boolean"
            ? { checked: entry.checked }
            : {}),
          ...(entry.disabled ? { disabled: true } : {}),
          ...(entry.danger ? { danger: true } : {}),
          ...(entry.title !== undefined ? { title: entry.title } : {}),
        });
      }
    }
    return out;
  };

  return { entries: walk(entries, 0), actions };
}

/** CSS custom properties copied from the workspace root so the floating menu matches 1:1. */
const POPUP_MENU_THEME_VARS: readonly string[] = [
  "--bg",
  "--surface",
  "--surface-2",
  "--panel",
  "--panel-2",
  "--line",
  "--line-2",
  "--border",
  "--border-hi",
  "--shadow-rgb",
  "--shadow-a",
  "--ease",
  "--text",
  "--text-2",
  "--text-3",
  "--hi-rgb",
  "--accent",
  "--accent-rgb",
  "--red",
  "--sans",
  "--mono",
  "--ui-scale",
];

const POPUP_MENU_ROOT_ATTRS: readonly string[] = [
  "data-theme",
  "data-scheme",
  "data-contrast",
];

/** Capture active theme/scale tokens from `doc` (the workspace window's document). */
export function captureMenuThemeSnapshot(
  doc: Document | undefined = typeof document !== "undefined"
    ? document
    : undefined,
): PopupMenuThemeSnapshot | undefined {
  const root = doc?.documentElement;
  if (!root || typeof getComputedStyle !== "function") return undefined;
  const style = getComputedStyle(root);
  const vars: Record<string, string> = {};
  for (const name of POPUP_MENU_THEME_VARS) {
    const val = style.getPropertyValue(name).trim();
    if (val) vars[name] = val;
  }
  const attrs: Record<string, string> = {};
  for (const attr of POPUP_MENU_ROOT_ATTRS) {
    const val = root.getAttribute(attr);
    if (val !== null) attrs[attr] = val;
  }
  const scheme = style.colorScheme?.trim() || undefined;
  return {
    vars,
    ...(scheme ? { scheme } : {}),
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
  };
}

/** Apply a captured theme snapshot onto the floating popup-menu window's `<html>` element. */
export function applyMenuThemeSnapshot(
  root: HTMLElement | null | undefined,
  snap: PopupMenuThemeSnapshot | undefined,
): void {
  if (!root || !snap) return;
  for (const [name, value] of Object.entries(snap.vars)) {
    if (name.startsWith("--")) root.style.setProperty(name, value);
  }
  if (snap.scheme) root.style.colorScheme = snap.scheme;
  if (snap.attrs) {
    for (const [attr, value] of Object.entries(snap.attrs)) {
      if (POPUP_MENU_ROOT_ATTRS.includes(attr)) {
        root.setAttribute(attr, value);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Live native WebView registry (client-side)
// ---------------------------------------------------------------------------------------------

let liveNativeWebViews = 0;

/**
 * Mark a native WebView (`drawsAboveHtml: true`) as mounted in this window. Returns an idempotent
 * unregister function called when the WebView closes.
 */
export function registerNativeWebView(): () => void {
  liveNativeWebViews++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    liveNativeWebViews = Math.max(0, liveNativeWebViews - 1);
  };
}

/** Whether at least one native WebView (`drawsAboveHtml: true`) is currently live in this window. */
export function hasLiveNativeWebView(): boolean {
  return liveNativeWebViews > 0;
}

// ---------------------------------------------------------------------------------------------
// IPC validation helpers (used by desktop/hub.ts)
// ---------------------------------------------------------------------------------------------

function finite(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function parseAt(v: unknown): PopupMenuAt | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  const x = finite(r.x);
  const y = finite(r.y);
  if (x !== null && y !== null) return { x, y };
  const left = finite(r.left);
  const top = finite(r.top);
  const right = finite(r.right);
  const bottom = finite(r.bottom);
  if (left !== null && top !== null && right !== null && bottom !== null) {
    return { left, top, right, bottom };
  }
  return null;
}

function parseIcon(v: unknown): SerializedMenuIcon | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const r = v as Record<string, unknown>;
  if (r.kind !== "web-icon" || typeof r.name !== "string" || !r.name) {
    return undefined;
  }
  const size = finite(r.size);
  return {
    kind: "web-icon",
    name: r.name.slice(0, 40),
    ...(size !== null && size > 0 && size <= 64 ? { size } : {}),
    ...(r.filled === true ? { filled: true } : {}),
  };
}

function parseEntries(
  raw: unknown,
  depth: number,
  budget: { left: number },
): SerializedMenuEntry[] | null {
  if (!Array.isArray(raw) || depth > MAX_MENU_DEPTH) return null;
  const out: SerializedMenuEntry[] = [];
  for (const item of raw) {
    if (budget.left <= 0) break;
    budget.left--;
    if (typeof item !== "object" || item === null) return null;
    const r = item as Record<string, unknown>;
    if (r.kind === "sep") {
      out.push({ kind: "sep" });
    } else if (r.kind === "heading" && typeof r.label === "string") {
      out.push({ kind: "heading", label: r.label.slice(0, 200) });
    } else if (
      r.kind === "submenu" && typeof r.id === "string" &&
      typeof r.label === "string"
    ) {
      const children = parseEntries(r.entries, depth + 1, budget);
      if (!children) return null;
      const icon = parseIcon(r.icon);
      out.push({
        kind: "submenu",
        id: r.id.slice(0, 128),
        label: r.label.slice(0, 200),
        ...(icon ? { icon } : {}),
        entries: children,
      });
    } else if (
      r.kind === "item" && typeof r.id === "string" &&
      typeof r.actionKey === "string" && typeof r.label === "string"
    ) {
      const icon = parseIcon(r.icon);
      out.push({
        kind: "item",
        id: r.id.slice(0, 128),
        actionKey: r.actionKey.slice(0, 64),
        label: r.label.slice(0, 300),
        ...(icon ? { icon } : {}),
        ...(typeof r.hint === "string" ? { hint: r.hint.slice(0, 80) } : {}),
        ...(typeof r.checked === "boolean" ? { checked: r.checked } : {}),
        ...(r.disabled === true ? { disabled: true } : {}),
        ...(r.danger === true ? { danger: true } : {}),
        ...(typeof r.title === "string"
          ? { title: r.title.slice(0, 500) }
          : {}),
      });
    } else {
      return null;
    }
  }
  return out;
}

function parseTheme(v: unknown): PopupMenuThemeSnapshot | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const r = v as Record<string, unknown>;
  const vars: Record<string, string> = {};
  if (typeof r.vars === "object" && r.vars !== null) {
    let count = 0;
    for (const [k, val] of Object.entries(r.vars as Record<string, unknown>)) {
      if (count >= 40) break;
      if (
        k.startsWith("--") && k.length <= 48 && typeof val === "string" &&
        val.length <= 200
      ) {
        vars[k] = val;
        count++;
      }
    }
  }
  const attrs: Record<string, string> = {};
  if (typeof r.attrs === "object" && r.attrs !== null) {
    for (const [k, val] of Object.entries(r.attrs as Record<string, unknown>)) {
      if (
        POPUP_MENU_ROOT_ATTRS.includes(k) && typeof val === "string" &&
        val.length <= 64
      ) {
        attrs[k] = val;
      }
    }
  }
  const scheme = typeof r.scheme === "string" && r.scheme.length <= 32
    ? r.scheme
    : undefined;
  return {
    vars,
    ...(scheme ? { scheme } : {}),
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
  };
}

/** Validate an incoming `popupMenuOpen` payload; returns the parsed request or an error string. */
export function popupMenuOpenFrom(
  v: Record<string, unknown>,
): PopupMenuOpenRequest | string {
  const openId = finite(v.openId);
  if (openId === null || !Number.isInteger(openId) || openId < 1) {
    return "openId must be a positive integer";
  }
  const at = parseAt(v.at);
  if (!at) return "at must be a point or anchor rectangle";
  if (typeof v.label !== "string" || v.label.length > 200) {
    return "label must be a string";
  }
  const vp = v.viewport as Record<string, unknown> | null | undefined;
  const width = finite(vp?.width);
  const height = finite(vp?.height);
  if (
    width === null || height === null || width < 1 || height < 1 ||
    width > 16000 || height > 16000
  ) {
    return "viewport must be { width, height }";
  }
  const entries = parseEntries(v.entries, 0, { left: MAX_MENU_ENTRIES });
  if (!entries) return "entries must be a list of menu entries";
  const theme = parseTheme(v.theme);
  return {
    openId,
    at,
    entries,
    label: v.label,
    ...(typeof v.testid === "string" ? { testid: v.testid.slice(0, 80) } : {}),
    viewport: { width: Math.round(width), height: Math.round(height) },
    ...(v.child === true ? { child: true } : {}),
    ...(v.hasItemContext === true ? { hasItemContext: true } : {}),
    ...(theme ? { theme } : {}),
  };
}
