// Built-in Local Web Playground desktop extension (`playground`).
//
// Powers Qutty's Hybrid Playground tile:
// - Detects local runtimes (`denext`, `deno`, `node`, `npx`, `livecodes`).
// - Transpiles TypeScript / JSX snippets cleanly offline.
// - Atomically exports a playground to a local static web folder OR scaffolds a runnable Denext
//   project (`deno.json` + `app/page.tsx` + `public/styles.css`) using `desktop/libc.ts` (zero
//   `--allow-write` needed on macOS/Linux).
// - Optionally starts & stops a managed local LiveCodes server (`livecodes` or `npx -y livecodes`)
//   to open in a Qutty Web Tile on demand.

import { defineDesktopExtension } from "denext/desktop";
import { emptyInput, objectSchema, optBool, str } from "./schema.ts";
import { programPath, resolveProgram } from "./pty.ts";
import { ensureDir, writeFileAtomic } from "./libc.ts";
import {
  type PlaygroundEnvInfo,
  type PlaygroundRunningServer,
  type PlaygroundScriptMode,
  transpileLightTsJsx,
} from "../lib/playground/templates.ts";

const dec = new TextDecoder();
const enc = new TextEncoder();
const IS_WINDOWS = Deno.build.os === "windows";
const MAX_SRC_BYTES = 512 * 1024;

interface ManagedLiveCodes {
  id: string;
  child: Deno.ChildProcess;
  info: PlaygroundRunningServer;
}

function writeTextSafe(path: string, content: string): Promise<void> {
  const bytes = enc.encode(content);
  if (IS_WINDOWS) return Deno.writeFile(path, bytes);
  writeFileAtomic(path, bytes, 0o644);
  return Promise.resolve();
}

function ensureDirSafe(dir: string): Promise<void> {
  if (IS_WINDOWS) return Deno.mkdir(dir, { recursive: true });
  ensureDir(dir, 0o755);
  return Promise.resolve();
}

export class PlaygroundService {
  #servers = new Map<string, ManagedLiveCodes>();
  #nextId = 0;

  async detectEnvironment(): Promise<PlaygroundEnvInfo> {
    const [denextBin, denoBin, nodeBin, npxBin, livecodesBin] = await Promise
      .all([
        resolveProgram("denext"),
        resolveProgram("deno"),
        resolveProgram("node"),
        resolveProgram("npx"),
        resolveProgram("livecodes"),
      ]);
    return {
      ...(denextBin ? { denextBin } : {}),
      ...(denoBin ? { denoBin } : {}),
      ...(nodeBin ? { nodeBin } : {}),
      ...(npxBin ? { npxBin } : {}),
      ...(livecodesBin ? { livecodesBin } : {}),
      servers: [...this.#servers.values()].map((s) => s.info),
      checkedAt: Date.now(),
    };
  }

  transpile(opts: {
    code: string;
    mode: PlaygroundScriptMode;
  }): { ok: true; js: string } | { ok: false; error: string } {
    try {
      return { ok: true, js: transpileLightTsJsx(opts.code, opts.mode) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async exportFolder(opts: {
    dir: string;
    title: string;
    html: string;
    css: string;
    script: string;
    scriptMode: PlaygroundScriptMode;
    asDenext?: boolean;
  }): Promise<
    { ok: true; dir: string; files: readonly string[] } | {
      ok: false;
      error: string;
    }
  > {
    const root = opts.dir.trim().replace(/[\\/]+$/, "");
    if (!root) return { ok: false, error: "Destination folder is required." };
    const safeTitle = (opts.title || "Qutty Playground").replace(/[<>&"]/g, "");
    try {
      await ensureDirSafe(root);
      if (opts.asDenext) {
        await ensureDirSafe(`${root}/app`);
        await ensureDirSafe(`${root}/public`);
        const denoJson = JSON.stringify(
          {
            tasks: {
              dev: "denext dev .",
              build: "denext build .",
              start: "denext start .",
            },
            imports: {
              denext: "jsr:@denext/denext@^4.32.1",
            },
          },
          null,
          2,
        ) + "\n";
        const pageTsx =
          `// Promoted from Qutty Local Playground\nimport { useEffect } from "denext";\n\nexport default function Page() {\n  useEffect(() => {\n${
            opts.script.split("\n").map((l) => `    ${l}`).join("\n")
          }\n  }, []);\n\n  return (\n    <>\n      <link rel="stylesheet" href="/styles.css" />\n      <div dangerouslySetInnerHTML={{ __html: ${
            JSON.stringify(opts.html)
          } }} />\n    </>\n  );\n}\n`;
        await writeTextSafe(`${root}/deno.json`, denoJson);
        await writeTextSafe(`${root}/app/page.tsx`, pageTsx);
        await writeTextSafe(`${root}/public/styles.css`, `${opts.css}\n`);
        return {
          ok: true,
          dir: root,
          files: ["deno.json", "app/page.tsx", "public/styles.css"],
        };
      }

      const scriptName = opts.scriptMode === "jsx"
        ? "main.jsx"
        : opts.scriptMode === "ts"
        ? "main.ts"
        : "main.js";
      const compiled = opts.scriptMode === "js"
        ? opts.script
        : transpileLightTsJsx(opts.script, opts.scriptMode);
      const indexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
${opts.html}
  <script type="module" src="./main.js"></script>
</body>
</html>
`;
      const files = ["index.html", "styles.css", "main.js"];
      await writeTextSafe(`${root}/index.html`, indexHtml);
      await writeTextSafe(`${root}/styles.css`, `${opts.css}\n`);
      await writeTextSafe(`${root}/main.js`, `${compiled}\n`);
      if (scriptName !== "main.js") {
        await writeTextSafe(`${root}/${scriptName}`, `${opts.script}\n`);
        files.push(scriptName);
      }
      return { ok: true, dir: root, files };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async startLiveCodes(opts: { port?: number }): Promise<
    { ok: true; server: PlaygroundRunningServer } | {
      ok: false;
      error: string;
    }
  > {
    const port = Math.max(1024, Math.min(65535, Math.round(opts.port ?? 4173)));
    const lcBin = await resolveProgram("livecodes");
    const npxBin = lcBin ? undefined : await resolveProgram("npx");
    const bin = lcBin ?? npxBin;
    if (!bin) {
      return {
        ok: false,
        error:
          "Neither `livecodes` nor `npx` was found on PATH. Install Node.js or open https://livecodes.io directly below.",
      };
    }
    const args = lcBin
      ? ["--port", String(port)]
      : ["-y", "livecodes", "--port", String(port)];

    try {
      const child = new Deno.Command(bin, {
        args,
        env: { PATH: programPath(bin) },
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
      }).spawn();

      const id = `lc-${++this.#nextId}`;
      let buf = "";
      let foundUrl: string | null = null;
      const deadline = Date.now() + 20_000;

      const pump = async (stream: ReadableStream<Uint8Array>) => {
        const reader = stream.getReader();
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (buf.length < 24_000) buf += dec.decode(value, { stream: true });
            if (!foundUrl) {
              const m = /https?:\/\/(?:127\.0\.0\.1|localhost):\d+[^\s"']*/i
                .exec(buf);
              if (m) foundUrl = m[0];
            }
          }
        } catch {
          /* stream closed */
        } finally {
          reader.releaseLock();
        }
      };
      void pump(child.stdout);
      void pump(child.stderr);

      while (!foundUrl && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200));
      }

      const url = foundUrl ?? `http://127.0.0.1:${port}`;
      const info: PlaygroundRunningServer = { id, url, port, pid: child.pid };
      this.#servers.set(id, { id, child, info });
      void child.status.then(() => {
        this.#servers.delete(id);
      }).catch(() => {
        this.#servers.delete(id);
      });
      return { ok: true, server: info };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  stopLiveCodes(id: string): { ok: boolean } {
    const s = this.#servers.get(id);
    if (!s) return { ok: false };
    this.#servers.delete(id);
    try {
      s.child.kill();
    } catch { /* already exited */ }
    return { ok: true };
  }

  stopAll(): void {
    for (const id of [...this.#servers.keys()]) this.stopLiveCodes(id);
  }
}

const service = new PlaygroundService();

const transpileInput = objectSchema<{
  code: string;
  mode: PlaygroundScriptMode;
}>((v, issues) => ({
  code: str(v, "code", issues, MAX_SRC_BYTES),
  mode: v.mode === "ts" || v.mode === "jsx" ? v.mode : "js",
}));

const exportFolderInput = objectSchema<{
  dir: string;
  title: string;
  html: string;
  css: string;
  script: string;
  scriptMode: PlaygroundScriptMode;
  asDenext?: boolean;
}>((v, issues) => ({
  dir: str(v, "dir", issues, 4096),
  title: str(v, "title", issues, 120),
  html: str(v, "html", issues, MAX_SRC_BYTES),
  css: str(v, "css", issues, MAX_SRC_BYTES),
  script: str(v, "script", issues, MAX_SRC_BYTES),
  scriptMode: v.scriptMode === "ts" || v.scriptMode === "jsx"
    ? v.scriptMode
    : "js",
  asDenext: optBool(v, "asDenext", issues),
}));

const startLiveCodesInput = objectSchema<{ port?: number }>((v) => ({
  ...(typeof v.port === "number" && Number.isInteger(v.port) &&
      v.port >= 1024 && v.port <= 65535
    ? { port: v.port }
    : {}),
}));

const stopLiveCodesInput = objectSchema<{ id: string }>((v, issues) => ({
  id: str(v, "id", issues, 64),
}));

export default defineDesktopExtension({
  name: "playground",
  setup: () => {
    globalThis.addEventListener("unload", () => service.stopAll());
  },
  methods: {
    detectEnvironment: {
      input: emptyInput,
      handler: () => service.detectEnvironment(),
    },
    transpile: {
      input: transpileInput,
      handler: (args: unknown) =>
        service.transpile(
          args as { code: string; mode: PlaygroundScriptMode },
        ),
    },
    exportFolder: {
      input: exportFolderInput,
      handler: (args: unknown) =>
        service.exportFolder(
          args as {
            dir: string;
            title: string;
            html: string;
            css: string;
            script: string;
            scriptMode: PlaygroundScriptMode;
            asDenext?: boolean;
          },
        ),
    },
    startLiveCodes: {
      input: startLiveCodesInput,
      handler: (args: unknown) =>
        service.startLiveCodes(args as { port?: number }),
    },
    stopLiveCodes: {
      input: stopLiveCodesInput,
      handler: (args: unknown) =>
        service.stopLiveCodes((args as { id: string }).id),
    },
  },
});
