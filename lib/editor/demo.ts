// Demo Editor backend for plain-browser development & E2E tests.

import {
  type EditorDirEntry,
  type EditorFileData,
  isBinaryBytes,
} from "./types.ts";

export interface EditorBackend {
  editorRead(path: string): Promise<EditorFileData>;
  editorWrite(path: string, base64: string): Promise<{ size: number }>;
  editorListDir(path: string): Promise<EditorDirEntry[]>;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function createDemoEditor(): EditorBackend {
  const files = new Map<string, Uint8Array>([
    [
      "/workspace/README.md",
      enc.encode(
        "# Qutty Workspace\n\nWelcome to the **built-in** Qutty editor.\n\n- Code editor\n- Markdown preview & WYSIWYG\n- Hex viewer / editor\n",
      ),
    ],
    [
      "/workspace/deno.json",
      enc.encode('{\n  "name": "@demo/app",\n  "version": "0.1.0"\n}\n'),
    ],
    [
      "/workspace/sample.bin",
      new Uint8Array([
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        0x00,
        0x00,
        0x00,
        0x0d,
        0x49,
        0x48,
        0x44,
        0x52,
      ]),
    ],
  ]);

  return {
    editorRead(path) {
      const bytes = files.get(path);
      if (!bytes) return Promise.reject(new Error(`File not found: ${path}`));
      const binary = isBinaryBytes(bytes, path);
      return Promise.resolve({
        path,
        size: bytes.length,
        binary,
        ...(binary ? {} : { text: dec.decode(bytes) }),
        base64: toB64(bytes),
        mtimeMs: Date.now(),
      });
    },
    editorWrite(path, base64) {
      const bytes = fromB64(base64);
      files.set(path, bytes);
      return Promise.resolve({ size: bytes.length });
    },
    editorListDir(path) {
      const prefix = path.replace(/\/+$/, "") || "/workspace";
      const out: EditorDirEntry[] = [];
      for (const p of files.keys()) {
        if (p.startsWith(`${prefix}/`) || prefix === "/workspace") {
          const name = p.slice(p.lastIndexOf("/") + 1);
          out.push({ name, path: p, isDir: false });
        }
      }
      return Promise.resolve(out.sort((a, b) => a.name.localeCompare(b.name)));
    },
  };
}
