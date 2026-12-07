/**
 * Serves the bundled block lists (resources/blocklists/, built by scripts/build-blocklists.ts) at
 * `/blocklists/<file>` on the app's own origin, where the web tiles read them to compile
 * (lib/blocking/blocker.ts). `denext build` / `export` publish them with the build (so they ship
 * inside the app); `denext dev` serves them from the folder. Nothing is ever fetched from the
 * network.
 *
 * Server-only (denext.config.ts `plugins`).
 *
 * @module
 */

import type { DenextPlugin } from "denext/server";
import { join } from "@std/path";
import { BLOCKLISTS_PATH } from "./lists.ts";

/** A list file's name as served: letters, digits, `-`, `_` and `.json` (or NOTICE.txt). */
export function isBlocklistFile(name: string): boolean {
  return /^[a-z0-9_-]+\.json$/i.test(name) || name === "NOTICE.txt";
}

/** The plugin (`plugins: [blocklistsPlugin()]`). */
export function blocklistsPlugin(): DenextPlugin {
  return {
    name: "qutty-blocklists",
    setup(ctx) {
      const dir = join(ctx.projectRoot, "resources", "blocklists");
      ctx.addBuildStep(async (build) => {
        for await (const e of Deno.readDir(dir)) {
          if (!e.isFile || !isBlocklistFile(e.name)) continue;
          await build.emitFile({
            fileName: `blocklists/${e.name}`,
            source: await Deno.readFile(join(dir, e.name)),
          });
        }
      });
      if (ctx.mode !== "dev") return;
      ctx.addRequestHandler(async (request) => {
        const { pathname } = new URL(request.url);
        if (!pathname.startsWith(BLOCKLISTS_PATH)) return null;
        const name = pathname.slice(BLOCKLISTS_PATH.length);
        if (!isBlocklistFile(name)) return null;
        try {
          return new Response(await Deno.readFile(join(dir, name)), {
            headers: {
              "content-type": name.endsWith(".json")
                ? "application/json"
                : "text/plain; charset=utf-8",
            },
          });
        } catch {
          return null;
        }
      });
    },
  };
}
