// Built-in VS Code-style editor tile types, language/mode detection, and sanitizers.

import { languageDisplayName } from "./syntax.ts";
import { parseRemoteSshUri } from "../ssh/workspace-host.ts";

export type EditorMode =
  | "code"
  | "markdown-preview"
  | "markdown-wysiwyg"
  | "hex";

export interface EditorTile {
  path?: string;
  mode?: EditorMode;
  root?: string;
  /** Optional 1-based target line to jump to when opening the file. */
  line?: number;
  /** When true on an empty tile, immediately opens a blank untitled buffer ready to type. */
  untitled?: boolean;
  /** Transient in-memory seed id to open an editable Multibuffer (not persisted). */
  multibufferSeedId?: string;
}

export interface EditorFileData {
  path: string;
  size: number;
  binary: boolean;
  text?: string;
  base64: string;
  mtimeMs?: number;
}

export interface EditorDirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

const BINARY_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "icns",
  "pdf",
  "zip",
  "gz",
  "tar",
  "wasm",
  "dylib",
  "so",
  "dll",
  "exe",
  "bin",
  "o",
  "a",
  "mp3",
  "mp4",
  "wav",
  "woff",
  "woff2",
  "ttf",
  "otf",
]);

function extOf(path: string): string {
  const base = path.slice(
    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
  );
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function isBinaryBytes(bytes: Uint8Array, path?: string): boolean {
  if (path && BINARY_EXTS.has(extOf(path))) return true;
  const sample = Math.min(bytes.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sample; i++) {
    const b = bytes[i];
    if (b === 0) return true;
    if (b < 7 || (b > 14 && b < 32)) suspicious++;
  }
  return sample > 0 && suspicious / sample > 0.12;
}

function isMarkdownPath(path: string | undefined): boolean {
  if (!path) return false;
  const ext = extOf(path);
  return ext === "md" || ext === "mdx" || ext === "markdown";
}

export function detectDefaultMode(
  path: string | undefined,
  binary: boolean,
): EditorMode {
  if (binary) return "hex";
  if (isMarkdownPath(path)) return "markdown-preview";
  return "code";
}

export function detectLanguage(
  path: string | undefined,
  content?: string,
  override?: string,
): string {
  if (!path && !override && !content) return "Plain Text";
  return languageDisplayName(path, content, override);
}

export function sanitizeEditorTile(raw: unknown): EditorTile | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const path = typeof r.path === "string" && r.path.trim()
    ? r.path.trim().slice(0, 4096)
    : undefined;
  const root = typeof r.root === "string" && r.root.trim()
    ? r.root.trim().slice(0, 4096)
    : undefined;
  const mode = r.mode === "code" || r.mode === "markdown-preview" ||
      r.mode === "markdown-wysiwyg" || r.mode === "hex"
    ? r.mode
    : undefined;
  const line = typeof r.line === "number" && Number.isInteger(r.line) &&
      r.line >= 1
    ? r.line
    : undefined;
  return {
    ...(path ? { path } : {}),
    ...(root ? { root } : {}),
    ...(mode ? { mode } : {}),
    ...(line ? { line } : {}),
  };
}

export function editorTitle(tile: EditorTile): string {
  if (tile.path) {
    const remote = parseRemoteSshUri(tile.path);
    if (remote) {
      const base = remote.remotePath.split("/").pop() || remote.remotePath;
      return `${base} (${remote.host})`;
    }
    const sep = Math.max(
      tile.path.lastIndexOf("/"),
      tile.path.lastIndexOf("\\"),
    );
    return sep >= 0 ? tile.path.slice(sep + 1) || tile.path : tile.path;
  }
  if (tile.root) {
    const remote = parseRemoteSshUri(tile.root);
    if (remote) return `Editor (${remote.host})`;
  }
  return "Editor";
}

/**
 * Decide whether `EditorTileBody` needs to load `tilePath` from disk: true whenever a non-empty
 * `tilePath` is either not the currently active tab or has not been loaded into `loadedPaths` yet
 * (e.g. initial mount of a tile opened via Finder / OS file association / SCM "Edit").
 */
export function shouldLoadEditorTilePath(
  tilePath: string | undefined,
  activePath: string,
  loadedPaths: readonly string[],
): boolean {
  if (!tilePath) return false;
  return tilePath !== activePath || !loadedPaths.includes(tilePath);
}
