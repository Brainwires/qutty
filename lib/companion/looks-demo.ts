/**
 * The demo's looks folder, in memory: empty at first; "Create a look…" adds the starter look
 * (lib/companion/look-template.ts, built the way the desktop builds a folder); the e2e suite adds
 * looks it read from disk through desktop/companion-looks.ts (`window.__e2e.addLook`).
 *
 * Client-safe.
 *
 * @module
 */

import { buildLook } from "./look-build.ts";
import { starterFiles, starterFolderName } from "./look-template.ts";
import {
  builtinLook,
  type ImportLookPackInput,
  isLookId,
  type Look,
  type LooksBackend,
  type LookSummary,
  type SaveLookInput,
} from "./looks.ts";
import {
  base64ToBytes,
  bytesToBase64,
  isAllowedPackFileName,
  LOOK_PACK_EXT,
  packLookZip,
  STUDIO_RECIPE_FILE,
  unpackLookZip,
} from "./studio-zip.ts";

/** The demo's looks, and `add` for the e2e suite. */
export interface DemoLooks extends LooksBackend {
  /** Put `look` in the folder (replacing one with its id). */
  add(look: Look): void;
}

/** A demo looks folder. */
export function createDemoLooks(): DemoLooks {
  const looks = new Map<string, Look>();
  const rawFiles = new Map<string, Map<string, Uint8Array>>();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const save = (
    input: SaveLookInput,
  ): Promise<{ look: Look } | { error: string }> => {
    const id = input.id.trim();
    if (!isLookId(id) || builtinLook(id)) {
      return Promise.resolve({ error: `Invalid look id "${id}"` });
    }
    const files = new Map<string, Uint8Array>();
    for (const f of input.files) {
      if (!isAllowedPackFileName(f.name)) continue;
      files.set(f.name, base64ToBytes(f.base64));
    }
    const built = buildLook(files);
    if (!built.ok) return Promise.resolve({ error: built.error });
    looks.set(id, built.look);
    rawFiles.set(id, files);
    return Promise.resolve({ look: built.look });
  };

  return {
    add: (look) => void looks.set(look.id, look),
    list: () =>
      Promise.resolve({
        dir: "",
        looks: [...looks.values()].map(({ images, css: _css, ...m }) => ({
          ...m,
          thumbnail: images.idle,
        } as LookSummary)),
        problems: [],
      }),
    get: (id) => {
      const look = looks.get(id);
      return Promise.resolve(
        look ? { look } : { error: `no look "${id}" in the demo` },
      );
    },
    create: () => {
      const id = starterFolderName(new Set(looks.keys()));
      const files = new Map(
        Object.entries(starterFiles(id)).map((
          [n, t],
        ) => [n, encoder.encode(t)]),
      );
      const built = buildLook(files);
      if (!built.ok) return Promise.reject(new Error(built.error));
      looks.set(id, built.look);
      rawFiles.set(id, files);
      return Promise.resolve({ path: `(demo) ${id}` });
    },
    openFolder: () => Promise.resolve(),
    save,
    remove: (id) => {
      if (!looks.has(id)) {
        return Promise.resolve({ ok: false, error: `no look "${id}"` });
      }
      looks.delete(id);
      rawFiles.delete(id);
      return Promise.resolve({ ok: true });
    },
    exportPack: async (id) => {
      const files = rawFiles.get(id);
      if (!files) return { error: `No exportable files for "${id}"` };
      const zip = await packLookZip(files);
      return { filename: `${id}${LOOK_PACK_EXT}`, base64: bytesToBase64(zip) };
    },
    importPack: async (input: ImportLookPackInput) => {
      const unpacked = await unpackLookZip(base64ToBytes(input.base64));
      if (!unpacked.ok) return { error: unpacked.error };
      const files = unpacked.files;
      const built = buildLook(files);
      if (!built.ok) return { error: built.error };
      let id = built.look.id;
      if (looks.has(id) && !input.overwrite) {
        let n = 2;
        while (looks.has(`${id}-${n}`)) n++;
        id = `${id}-${n}`;
        const m = JSON.parse(decoder.decode(files.get("look.json")!));
        m.id = id;
        files.set(
          "look.json",
          encoder.encode(`${JSON.stringify(m, null, 2)}\n`),
        );
      }
      const res = await save({
        id,
        files: [...files.entries()].map(([name, b]) => ({
          name,
          base64: bytesToBase64(b),
        })),
      });
      if ("error" in res) return res;
      const rec = files.get(STUDIO_RECIPE_FILE);
      return {
        look: res.look,
        ...(rec ? { recipeJson: decoder.decode(rec) } : {}),
      };
    },
    readRecipe: (id) => {
      const rec = rawFiles.get(id)?.get(STUDIO_RECIPE_FILE);
      return Promise.resolve({
        recipeJson: rec ? decoder.decode(rec) : null,
      });
    },
  };
}
