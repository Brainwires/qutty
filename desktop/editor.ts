// Built-in VS Code-style Editor desktop extension (`editor`).
//
// Reads files (up to 4 MB), lists directories (for the file explorer sidebar), and writes edits
// atomically via libc `writeFileAtomic` (no `--allow-write` permission needed).

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, str } from "./schema.ts";
import { writeFileAtomic } from "./libc.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  type EditorDirEntry,
  type EditorFileData,
  isBinaryBytes,
} from "../lib/editor/types.ts";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_DIR_ENTRIES = 250;
const SKIP_DIRS = new Set([".git", "node_modules", ".denext", "target"]);
const dec = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class EditorService {
  async read(path: string): Promise<EditorFileData> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    const st = await Deno.stat(path);
    if (!st.isFile) throw new Error(`${path} is not a file`);
    if (st.size > MAX_FILE_BYTES) {
      throw new Error(
        `File exceeds ${
          Math.round(MAX_FILE_BYTES / (1024 * 1024))
        } MB built-in editor limit`,
      );
    }
    const bytes = await Deno.readFile(path);
    const binary = isBinaryBytes(bytes, path);
    return {
      path,
      size: bytes.length,
      binary,
      ...(binary ? {} : { text: dec.decode(bytes) }),
      base64: bytesToBase64(bytes),
      ...(st.mtime ? { mtimeMs: st.mtime.getTime() } : {}),
    };
  }

  async write(path: string, base64: string): Promise<{ size: number }> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    const bytes = base64ToBytes(base64);
    if (bytes.length > MAX_FILE_BYTES) {
      throw new Error("Content exceeds built-in editor size limit");
    }
    let mode = 0o644;
    try {
      const st = await Deno.stat(path);
      if (st.mode !== null) mode = st.mode & 0o777;
    } catch { /* new file */ }
    writeFileAtomic(path, bytes, mode);
    return { size: bytes.length };
  }

  async listDir(path: string): Promise<EditorDirEntry[]> {
    if (!isAbsolutePath(path)) throw new Error("Path must be absolute");
    const entries: EditorDirEntry[] = [];
    for await (const e of Deno.readDir(path)) {
      if (e.isDirectory && SKIP_DIRS.has(e.name)) continue;
      if (!e.isFile && !e.isDirectory) continue;
      entries.push({
        name: e.name,
        path: joinLike(path, e.name),
        isDir: e.isDirectory,
      });
      if (entries.length >= MAX_DIR_ENTRIES) break;
    }
    entries.sort((a, b) =>
      a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)
    );
    return entries;
  }
}

const service = new EditorService();

const pathInput = objectSchema<{ path: string }>((v, issues) => ({
  path: str(v, "path", issues, 4096),
}));

const writeInput = objectSchema<{ path: string; base64: string }>(
  (v, issues) => ({
    path: str(v, "path", issues, 4096),
    base64: str(v, "base64", issues, Math.ceil(MAX_FILE_BYTES * 1.4)),
  }),
);

export default defineDesktopExtension({
  name: "editor",
  methods: {
    editorRead: {
      input: pathInput,
      handler: (args: unknown): Promise<EditorFileData> =>
        service.read((args as { path: string }).path),
    },
    editorWrite: {
      input: writeInput,
      handler: (args: unknown): Promise<{ size: number }> => {
        const a = args as { path: string; base64: string };
        return service.write(a.path, a.base64);
      },
    },
    editorListDir: {
      input: pathInput,
      handler: (args: unknown): Promise<EditorDirEntry[]> =>
        service.listDir((args as { path: string }).path),
    },
  },
});
