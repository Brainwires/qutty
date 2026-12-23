// Companion looks, the desktop side: a desktop extension (`looks`) beside `hub`. The user's looks
// are folders in `companions/` under the app-support folder (Denext's per-app data folder:
// `~/Library/Application Support/org.qutty.Qutty/companions` on macOS,
// `$XDG_DATA_HOME/org.qutty.Qutty/companions`, by default `~/.local/share/…`, on Linux,
// `%APPDATA%\org.qutty.Qutty\companions` on Windows). Each folder
// holds a `look.json`, pictures named by mood and maybe a `look.css` (lib/companion/looks.ts;
// docs/companion-looks.md).
//
// - `list`: the looks (their manifests and `idle` pictures, for Settings' thumbnails) and the
//   folders that are not usable looks, with why.
// - `get`: one look with all its pictures, as `data:` URLs, and its scoped CSS.
// - `create`: copy the starter look (lib/companion/look-template.ts) into a new folder and open it.
// - `openFolder`: open the looks folder in Finder (Linux: the file manager).
//
// Only a folder's own regular files are read: sub-folders, symbolic links and names a look cannot
// have are skipped, so a look cannot reach outside its folder; each file's size is checked before
// it is read (lib/companion/look-build.ts checks the rest). The page never gets a path to load:
// the pictures arrive as `data:` URLs. Opening a folder runs `/usr/bin/open` (`xdg-open`) in a
// hidden PTY, as desktop/links.ts does; on Windows it is `ShellExecuteW` (desktop/os/win32.ts).

import { defineDesktopExtension } from "denext/desktop";
import { join } from "@std/path";
import { emptyInput, objectSchema, str } from "./schema.ts";
import { resolveProgram } from "./pty.ts";
import { type CommandRunner, helperRunner } from "./ollama.ts";
import { openCommand } from "./links.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import { makeDir } from "./hub-socket.ts";
import { removeFile, removeTree } from "./os/remove.ts";
import { shellOpen } from "./os/win32.ts";
import { type HostOs, hostOs } from "./os/env.ts";
import { buildLook, isLookFileName } from "../lib/companion/look-build.ts";
import {
  builtinLook,
  type ImportLookPackInput,
  isLookId,
  type Look,
  LOOK_LIMITS,
  type LookFilePayload,
  type LookListing,
  type LookProblem,
  type LookSummary,
  type SaveLookInput,
} from "../lib/companion/looks.ts";
import {
  starterFiles,
  starterFolderName,
} from "../lib/companion/look-template.ts";
import {
  base64ToBytes,
  bytesToBase64,
  isAllowedPackFileName,
  LOOK_PACK_EXT,
  packLookZip,
  STUDIO_RECIPE_FILE,
  unpackLookZip,
} from "../lib/companion/studio-zip.ts";

/** The looks folder's name in the app-support folder. */
export const LOOKS_FOLDER = "companions";

/** The biggest file read from a look folder (the largest picture). */
const MAX_FILE = Math.max(
  LOOK_LIMITS.imageBytes,
  LOOK_LIMITS.cssBytes,
  LOOK_LIMITS.manifestBytes,
);
const enc = new TextEncoder();

/** A look folder's files (only `wanted` names, when given), each checked before it is read. */
async function readFolderFiles(
  dir: string,
  wanted?: (name: string) => boolean,
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for await (const entry of Deno.readDir(dir)) {
    // `isFile` is false for a symbolic link: links are never followed.
    if (!entry.isFile || !isLookFileName(entry.name)) continue;
    if (wanted && !wanted(entry.name)) continue;
    const path = join(dir, entry.name);
    const info = await Deno.lstat(path);
    if (!info.isFile) continue;
    if (info.size > MAX_FILE) {
      // Too big to read: a stand-in just past the limit, which buildLook reports by name.
      files.set(entry.name, new Uint8Array(MAX_FILE + 1));
      continue;
    }
    files.set(entry.name, await Deno.readFile(path));
  }
  return files;
}

/** The looks in a looks folder (exported for tests, which point it at a temp folder). */
export class LookStore {
  readonly dir: string;
  #runner: CommandRunner | undefined;
  #os: HostOs;
  #shellOpen: (path: string) => void;

  constructor(
    dir: string,
    opts: {
      runner?: CommandRunner;
      os?: HostOs;
      /** Windows: open a folder (default: `ShellExecuteW`). */
      shellOpen?: (path: string) => void;
    } = {},
  ) {
    this.dir = dir;
    this.#runner = opts.runner;
    this.#os = opts.os ?? hostOs;
    this.#shellOpen = opts.shellOpen ?? ((path) => shellOpen(path));
  }

  /** The look folders' names (real folders, not links), sorted; none when there is no folder. */
  async #folders(): Promise<string[]> {
    const names: string[] = [];
    try {
      for await (const entry of Deno.readDir(this.dir)) {
        if (entry.isDirectory && !entry.name.startsWith(".")) {
          names.push(entry.name);
        }
      }
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return [];
      throw e;
    }
    return names.sort().slice(0, LOOK_LIMITS.looks);
  }

  /**
   * Every look folder read with `only` pictures: the usable looks (the first folder of an id
   * wins) and the folders that are not, with why.
   */
  async #scan(
    only?: readonly string[],
  ): Promise<
    { looks: { folder: string; look: Look }[]; problems: LookProblem[] }
  > {
    const looks: { folder: string; look: Look }[] = [];
    const problems: LookProblem[] = [];
    const wanted = only
      ? (name: string) =>
        name === "look.json" ||
        only.includes(name.slice(0, name.lastIndexOf(".")))
      : undefined;
    for (const folder of await this.#folders()) {
      let files: Map<string, Uint8Array>;
      try {
        files = await readFolderFiles(join(this.dir, folder), wanted);
      } catch (e) {
        problems.push({
          folder,
          error: e instanceof Error ? e.message : String(e),
        });
        continue;
      }
      const built = buildLook(files, only);
      if (!built.ok) {
        problems.push({ folder, error: built.error });
        continue;
      }
      const twin = looks.find((l) => l.look.id === built.look.id);
      if (twin) {
        problems.push({
          folder,
          error: `its id "${built.look.id}" is the folder ${twin.folder}'s too`,
        });
        continue;
      }
      looks.push({ folder, look: built.look });
    }
    return { looks, problems };
  }

  /** The looks, with their `idle` pictures for the thumbnails, and the folders that are not. */
  async list(): Promise<LookListing> {
    const { looks, problems } = await this.#scan(["idle"]);
    return {
      dir: this.dir,
      looks: looks.map(({ look }): LookSummary => {
        const { images, css: _css, ...manifest } = look;
        return { ...manifest, thumbnail: images.idle };
      }),
      problems,
    };
  }

  /** Look `id` with all its pictures, or why it cannot be had. */
  async get(id: string): Promise<{ look: Look } | { error: string }> {
    if (!isLookId(id)) return { error: "not a look id" };
    // Find its folder by the manifests alone, then read that folder whole.
    const { looks, problems } = await this.#scan(["idle"]);
    const found = looks.find((l) => l.look.id === id);
    if (!found) {
      const bad = problems.find((p) => p.folder === id);
      return { error: bad ? bad.error : `no look "${id}" in ${this.dir}` };
    }
    const built = buildLook(
      await readFolderFiles(join(this.dir, found.folder)),
    );
    return built.ok ? { look: built.look } : { error: built.error };
  }

  /** Copy the starter look into a new folder (`my-look`, `my-look-2`, …); its path. */
  async create(): Promise<string> {
    ensureDir(this.dir, 0o755);
    const taken = new Set<string>();
    for await (const entry of Deno.readDir(this.dir)) taken.add(entry.name);
    const id = starterFolderName(taken);
    const folder = join(this.dir, id);
    if (!makeDir(folder, 0o755)) {
      throw new Error(`Look folder already exists: ${folder}`);
    }
    for (const [name, text] of Object.entries(starterFiles(id))) {
      writeFileAtomic(join(folder, name), enc.encode(text), 0o644);
    }
    return folder;
  }

  /** Open `path` (the looks folder by default, made first) in the file manager. */
  async open(path: string = this.dir): Promise<void> {
    if (this.#os === "windows") {
      ensureDir(this.dir, 0o755);
      return this.#shellOpen(path);
    }
    if (!this.#runner) throw new Error("opening folders is not available");
    ensureDir(this.dir, 0o755);
    const [program, ...args] = openCommand(this.#os, "open", path);
    const exe = program.startsWith("/")
      ? program
      : await resolveProgram(program);
    if (!exe) throw new Error(`${program} is not installed`);
    const r = await this.#runner.run(exe, args, { timeoutMs: 15_000 });
    if (r.code !== 0) throw new Error(`${program} exited with ${r.code}`);
  }

  /** Save a validated local look folder inside `<app support>/companions/<id>/`. */
  async save(
    input: SaveLookInput,
  ): Promise<{ look: Look } | { error: string }> {
    const id = input.id.trim();
    if (!isLookId(id)) {
      return {
        error:
          'Look id must be lower-case letters, digits and dashes (like "my-look")',
      };
    }
    if (builtinLook(id)) {
      return {
        error: `"${id}" is a built-in look id and cannot be overwritten`,
      };
    }
    const files = new Map<string, Uint8Array>();
    for (const f of input.files) {
      if (!isAllowedPackFileName(f.name)) continue;
      let bytes: Uint8Array;
      try {
        bytes = base64ToBytes(f.base64);
      } catch {
        return { error: `Invalid base64 payload for "${f.name}"` };
      }
      files.set(f.name, bytes);
    }
    const built = buildLook(files);
    if (!built.ok) return { error: built.error };
    if (built.look.id !== id) {
      return {
        error: `look.json id "${built.look.id}" does not match "${id}"`,
      };
    }

    ensureDir(this.dir, 0o755);
    const folder = join(this.dir, id);
    ensureDir(folder, 0o755);

    // Remove stale look/studio files that are no longer part of this look.
    try {
      for await (const entry of Deno.readDir(folder)) {
        if (
          entry.isFile && isAllowedPackFileName(entry.name) &&
          !files.has(entry.name)
        ) {
          removeFile(join(folder, entry.name));
        }
      }
    } catch { /* ignore */ }

    for (const [name, bytes] of files) {
      writeFileAtomic(join(folder, name), bytes, 0o644);
    }
    return { look: built.look };
  }

  /** Remove a locally installed custom look folder (built-ins can never be deleted). */
  async remove(id: string): Promise<{ ok: boolean; error?: string }> {
    if (!isLookId(id) || builtinLook(id)) {
      return { ok: false, error: `Cannot delete "${id}"` };
    }
    const { looks } = await this.#scan(["idle"]);
    const found = looks.find((l) => l.look.id === id);
    const folderName = found?.folder ?? id;
    const target = join(this.dir, folderName);
    try {
      const info = await Deno.lstat(target);
      if (!info.isDirectory) {
        return { ok: false, error: `Look "${id}" is not a folder` };
      }
      await removeTree(target);
      return { ok: true };
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) {
        return { ok: false, error: `Look "${id}" not found` };
      }
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Export a local look folder as a shareable `.quttylook` ZIP archive (base64). */
  async exportPack(
    id: string,
  ): Promise<{ filename: string; base64: string } | { error: string }> {
    if (!isLookId(id)) return { error: "not a look id" };
    const { looks } = await this.#scan(["idle"]);
    const found = looks.find((l) => l.look.id === id);
    if (!found) return { error: `No local look "${id}" found` };
    const folder = join(this.dir, found.folder);
    const files = new Map<string, Uint8Array>();
    for await (const entry of Deno.readDir(folder)) {
      if (!entry.isFile || !isAllowedPackFileName(entry.name)) continue;
      const p = join(folder, entry.name);
      const info = await Deno.lstat(p);
      if (!info.isFile || info.size > MAX_FILE) continue;
      files.set(entry.name, await Deno.readFile(p));
    }
    const built = buildLook(files);
    if (!built.ok) return { error: built.error };
    const zip = await packLookZip(files);
    return {
      filename: `${id}${LOOK_PACK_EXT}`,
      base64: bytesToBase64(zip),
    };
  }

  /** Import a `.quttylook` ZIP archive (base64) into the local looks folder. */
  async importPack(
    input: ImportLookPackInput,
  ): Promise<{ look: Look; recipeJson?: string } | { error: string }> {
    let rawZip: Uint8Array;
    try {
      rawZip = base64ToBytes(input.base64);
    } catch {
      return { error: "Invalid archive encoding" };
    }
    const unpacked = await unpackLookZip(rawZip);
    if (!unpacked.ok) return { error: unpacked.error };
    const files = unpacked.files;
    const initial = buildLook(files);
    if (!initial.ok) return { error: initial.error };

    let finalId = initial.look.id;
    ensureDir(this.dir, 0o755);
    const taken = new Set<string>();
    try {
      for await (const entry of Deno.readDir(this.dir)) taken.add(entry.name);
    } catch { /* empty */ }

    if (taken.has(finalId) && !input.overwrite) {
      let n = 2;
      while (taken.has(`${finalId}-${n}`)) n++;
      finalId = `${finalId}-${n}`;
      const dec = new TextDecoder();
      const enc = new TextEncoder();
      const manifestObj = JSON.parse(dec.decode(files.get("look.json")!));
      manifestObj.id = finalId;
      files.set(
        "look.json",
        enc.encode(`${JSON.stringify(manifestObj, null, 2)}\n`),
      );
      if (files.has(STUDIO_RECIPE_FILE)) {
        try {
          const recObj = JSON.parse(dec.decode(files.get(STUDIO_RECIPE_FILE)!));
          recObj.id = finalId;
          files.set(
            STUDIO_RECIPE_FILE,
            enc.encode(`${JSON.stringify(recObj, null, 2)}\n`),
          );
        } catch { /* ignore malformed optional recipe */ }
      }
    }

    const payloads: LookFilePayload[] = [...files.entries()].map((
      [name, bytes],
    ) => ({ name, base64: bytesToBase64(bytes) }));
    const saved = await this.save({ id: finalId, files: payloads });
    if ("error" in saved) return saved;
    const recipeBytes = files.get(STUDIO_RECIPE_FILE);
    return {
      look: saved.look,
      ...(recipeBytes
        ? { recipeJson: new TextDecoder().decode(recipeBytes) }
        : {}),
    };
  }

  /** Read `studio.json` from a local look folder, if it was created with Companion Studio. */
  async readRecipe(id: string): Promise<{ recipeJson: string | null }> {
    if (!isLookId(id)) return { recipeJson: null };
    const { looks } = await this.#scan(["idle"]);
    const found = looks.find((l) => l.look.id === id);
    if (!found) return { recipeJson: null };
    try {
      const p = join(this.dir, found.folder, STUDIO_RECIPE_FILE);
      const info = await Deno.lstat(p);
      if (!info.isFile || info.size > LOOK_LIMITS.manifestBytes) {
        return { recipeJson: null };
      }
      return { recipeJson: await Deno.readTextFile(p) };
    } catch {
      return { recipeJson: null };
    }
  }
}

let store: LookStore | undefined;

function requireStore(): LookStore {
  if (!store) throw new Error("companion looks are not available");
  return store;
}

const idInput = objectSchema<{ id: string }>((v, issues) => ({
  id: str(v, "id", issues, 64),
}));

const saveInput = objectSchema<SaveLookInput>((v, issues) => {
  const id = str(v, "id", issues, 64);
  const rawFiles = v.files;
  const files: LookFilePayload[] = [];
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    issues.push({ path: ["files"], message: "must be a non-empty array" });
  } else if (rawFiles.length > LOOK_LIMITS.images + 8) {
    issues.push({ path: ["files"], message: "too many files" });
  } else {
    for (let i = 0; i < rawFiles.length; i++) {
      const item = rawFiles[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        issues.push({ path: ["files", i], message: "must be an object" });
        continue;
      }
      const o = item as Record<string, unknown>;
      const name = typeof o.name === "string" ? o.name : "";
      const b64 = typeof o.base64 === "string" ? o.base64 : "";
      if (!name || name.length > 64) {
        issues.push({ path: ["files", i, "name"], message: "invalid name" });
      }
      if (!b64 || b64.length > 2 * 1024 * 1024) {
        issues.push({
          path: ["files", i, "base64"],
          message: "invalid or oversized file payload",
        });
      }
      files.push({ name, base64: b64 });
    }
  }
  return { id, files };
});

const importPackInput = objectSchema<ImportLookPackInput>((v, issues) => {
  const base64 = typeof v.base64 === "string" ? v.base64 : "";
  if (!base64 || base64.length > 14 * 1024 * 1024) {
    issues.push({
      path: ["base64"],
      message: "must be a non-empty base64 .quttylook payload",
    });
  }
  let overwrite: boolean | undefined;
  if (v.overwrite !== undefined) {
    if (typeof v.overwrite !== "boolean") {
      issues.push({ path: ["overwrite"], message: "must be a boolean" });
    } else {
      overwrite = v.overwrite;
    }
  }
  return {
    base64,
    ...(overwrite !== undefined ? { overwrite } : {}),
  };
});

export default defineDesktopExtension({
  name: "looks",
  setup: (host) => {
    if (!host.appSupportDir) return;
    store = new LookStore(join(host.appSupportDir, LOOKS_FOLDER), {
      runner: helperRunner(),
    });
  },
  methods: {
    /** The looks folder, its looks (with thumbnails) and the folders that are not looks. */
    list: {
      input: emptyInput,
      handler: (): Promise<LookListing> => requireStore().list(),
    },
    /** One look whole (`error`: missing or not usable). */
    get: {
      input: idInput,
      handler: (args: unknown): Promise<{ look: Look } | { error: string }> =>
        requireStore().get((args as { id: string }).id),
    },
    /** Copy the starter look into the looks folder and open it; its folder. */
    create: {
      input: emptyInput,
      handler: async (): Promise<{ path: string }> => {
        const s = requireStore();
        const path = await s.create();
        await s.open(path).catch((e) =>
          console.error("looks: could not open the new look", e)
        );
        return { path };
      },
    },
    /** Open the looks folder (made if missing). */
    openFolder: {
      input: emptyInput,
      handler: (): Promise<void> => requireStore().open(),
    },
    /** Save a validated local look folder from Companion Studio. */
    save: {
      input: saveInput,
      handler: (
        args: unknown,
      ): Promise<{ look: Look } | { error: string }> =>
        requireStore().save(args as SaveLookInput),
    },
    /** Delete a locally installed custom look folder. */
    remove: {
      input: idInput,
      handler: (
        args: unknown,
      ): Promise<{ ok: boolean; error?: string }> =>
        requireStore().remove((args as { id: string }).id),
    },
    /** Export a local look as a shareable `.quttylook` zip archive (base64). */
    exportPack: {
      input: idInput,
      handler: (
        args: unknown,
      ): Promise<{ filename: string; base64: string } | { error: string }> =>
        requireStore().exportPack((args as { id: string }).id),
    },
    /** Import a `.quttylook` zip archive (base64) into the local looks folder. */
    importPack: {
      input: importPackInput,
      handler: (
        args: unknown,
      ): Promise<{ look: Look; recipeJson?: string } | { error: string }> =>
        requireStore().importPack(args as ImportLookPackInput),
    },
    /** Read saved `studio.json` recipe for a local look (if any). */
    readRecipe: {
      input: idInput,
      handler: (args: unknown): Promise<{ recipeJson: string | null }> =>
        requireStore().readRecipe((args as { id: string }).id),
    },
  },
});
