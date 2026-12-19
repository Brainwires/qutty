// Built-in Jupyter desktop extension (`jupyter`).
//
// Integrates directly with the real Jupyter ecosystem:
// - Discovers `jupyter`, `python3`, `uv`, installed kernelspecs (`jupyter kernelspec list --json`),
//   running Jupyter servers (`jupyter server list --jsonlist`), and local `.ipynb` notebooks.
// - Reads & atomically writes `.ipynb` files (via `desktop/libc.ts` — zero `--allow-write` needed).
// - Starts & stops managed local `jupyter lab --no-browser` instances (falling back to `uvx jupyterlab`)
//   and extracts the authenticated localhost URL so Qutty can open JupyterLab directly in a Web Tile.
// - Executes code cells live against real local Python / Deno / Node / R / Bash runtimes with
//   structured stdout/stderr/traceback capture for the native `.ipynb` notebook tile.

import { defineDesktopExtension } from "denext/desktop";
import { emptyInput, objectSchema, optStr, str } from "./schema.ts";
import { programPath, resolveProgram } from "./pty.ts";
import { writeFileAtomic } from "./libc.ts";
import {
  extractJupyterLaunchUrl,
  type JupyterDiscovery,
  type JupyterExecuteResult,
  type JupyterKernelSpec,
  type JupyterRunningServer,
  type NotebookOutput,
  parseJupyterServerList,
  parseKernelspecList,
  parseNotebook,
} from "../lib/jupyter/nbformat.ts";

const dec = new TextDecoder();
const enc = new TextEncoder();
const IS_WINDOWS = Deno.build.os === "windows";
const MAX_NOTEBOOK_BYTES = 16 * 1024 * 1024;
const MAX_SCANNED_NOTEBOOKS = 40;

interface ManagedServer {
  id: string;
  child: Deno.ChildProcess;
  info: JupyterRunningServer;
}

const PY_CELL_WRAPPER = `
import io, json, sys, traceback, contextlib
code = sys.stdin.read()
out_buf, err_buf = io.StringIO(), io.StringIO()
res = {"stdout": "", "stderr": "", "error": None}
try:
    with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
        exec(compile(code, "<qutty-cell>", "exec"), {"__name__": "__main__"})
except BaseException as e:
    res["error"] = {
        "ename": type(e).__name__,
        "evalue": str(e),
        "traceback": traceback.format_exc().splitlines(),
    }
res["stdout"] = out_buf.getvalue()
res["stderr"] = err_buf.getvalue()
sys.stdout.write("__QUTTY_JUPYTER_JSON__" + json.dumps(res))
`;

async function runQuick(
  bin: string,
  args: string[],
  cwd?: string,
  timeoutMs = 10_000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const out = await new Deno.Command(bin, {
      args,
      ...(cwd ? { cwd } : {}),
      env: { PATH: programPath(bin) },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(timeoutMs),
    }).output();
    return {
      ok: out.success,
      stdout: dec.decode(out.stdout),
      stderr: dec.decode(out.stderr),
    };
  } catch (e) {
    return {
      ok: false,
      stdout: "",
      stderr: e instanceof Error ? e.message : String(e),
    };
  }
}

async function scanNotebooks(root: string): Promise<string[]> {
  const found: string[] = [];
  const skip = new Set([
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".ipynb_checkpoints",
    "target",
    "dist",
    "build",
  ]);
  const walk = async (dir: string, depth: number) => {
    if (depth > 2 || found.length >= MAX_SCANNED_NOTEBOOKS) return;
    try {
      for await (const entry of Deno.readDir(dir)) {
        if (found.length >= MAX_SCANNED_NOTEBOOKS) break;
        if (entry.name.startsWith(".") && entry.name !== ".") continue;
        const full = `${dir.replace(/[\\/]+$/, "")}/${entry.name}`;
        if (entry.isFile && entry.name.toLowerCase().endsWith(".ipynb")) {
          found.push(full);
        } else if (entry.isDirectory && !skip.has(entry.name)) {
          await walk(full, depth + 1);
        }
      }
    } catch { /* unreadable dir */ }
  };
  await walk(root, 0);
  found.sort();
  return found;
}

export class JupyterService {
  #managed = new Map<string, ManagedServer>();
  #nextId = 0;

  async #detectTools(): Promise<{
    jupyterBin?: string;
    pythonBin?: string;
    nodeBin?: string;
    denextBin?: string;
    denoBin?: string;
    uvBin?: string;
  }> {
    const [jupyterBin, python3, python, nodeBin, denextCli, rawDenoBin, uvBin] =
      await Promise.all([
        resolveProgram("jupyter"),
        resolveProgram("python3"),
        resolveProgram("python"),
        resolveProgram("node"),
        resolveProgram("denext"),
        resolveProgram("deno"),
        resolveProgram("uv"),
      ]);
    // Keep Denext and stock Deno strictly separate: if `deno` on PATH is actually Denext's
    // patched Deno runtime (`3.0.0-denext.*`), classify it as Denext rather than reporting it as
    // stock Deno.
    let denextBin = denextCli;
    let denoBin = rawDenoBin;
    if (rawDenoBin) {
      const ver = await runQuick(rawDenoBin, ["--version"], undefined, 4_000);
      if (/\bdenext\b/i.test(`${ver.stdout}\n${ver.stderr}`)) {
        if (!denextBin) denextBin = rawDenoBin;
        denoBin = undefined;
      }
    }
    return {
      ...(jupyterBin ? { jupyterBin } : {}),
      ...(python3 || python ? { pythonBin: python3 ?? python } : {}),
      ...(nodeBin ? { nodeBin } : {}),
      ...(denextBin ? { denextBin } : {}),
      ...(denoBin ? { denoBin } : {}),
      ...(uvBin ? { uvBin } : {}),
    };
  }

  async discover(cwd?: string): Promise<JupyterDiscovery> {
    const dir = cwd?.trim() || Deno.env.get("HOME") ||
      Deno.env.get("USERPROFILE") || ".";
    const tools = await this.#detectTools();
    let kernels: JupyterKernelSpec[] = [];
    const discoveredServers: JupyterRunningServer[] = [];

    if (tools.jupyterBin) {
      const [ksOut, srvOut] = await Promise.all([
        runQuick(tools.jupyterBin, ["kernelspec", "list", "--json"], dir),
        runQuick(tools.jupyterBin, ["server", "list", "--jsonlist"], dir),
      ]);
      if (ksOut.ok) kernels = parseKernelspecList(ksOut.stdout);
      if (srvOut.ok || srvOut.stdout || srvOut.stderr) {
        discoveredServers.push(
          ...parseJupyterServerList(`${srvOut.stdout}\n${srvOut.stderr}`),
        );
      }
    }

    if (kernels.length === 0 && tools.pythonBin) {
      kernels.push({
        name: "python3",
        displayName: "Python 3 (local)",
        language: "python",
      });
    }
    if (tools.nodeBin) {
      if (
        !kernels.some((k) => k.name === "nodejs" || k.name === "javascript")
      ) {
        kernels.push({
          name: "nodejs",
          displayName: "Node.js (JavaScript)",
          language: "javascript",
        });
      }
    }
    if (tools.denextBin) {
      if (!kernels.some((k) => k.name === "denext")) {
        kernels.push({
          name: "denext",
          displayName: "Denext (TypeScript)",
          language: "typescript",
        });
      }
    }
    if (tools.denoBin) {
      if (!kernels.some((k) => k.name === "deno")) {
        kernels.push({
          name: "deno",
          displayName: "Deno (TypeScript)",
          language: "typescript",
        });
      }
    }

    // Merge managed servers first.
    const servers: JupyterRunningServer[] = [];
    const seen = new Set<string>();
    for (const m of this.#managed.values()) {
      seen.add(m.info.url);
      servers.push(m.info);
    }
    for (const s of discoveredServers) {
      if (!seen.has(s.url)) {
        seen.add(s.url);
        servers.push(s);
      }
    }

    const notebooks = await scanNotebooks(dir);
    return {
      ...tools,
      kernels,
      servers,
      notebooks,
      cwd: dir,
      checkedAt: Date.now(),
    };
  }

  async openNotebook(
    path: string,
  ): Promise<
    { ok: true; path: string; content: string } | { ok: false; error: string }
  > {
    const p = path.trim();
    if (!p.toLowerCase().endsWith(".ipynb")) {
      return { ok: false, error: "Only .ipynb files can be opened here." };
    }
    try {
      const st = await Deno.stat(p);
      if (!st.isFile || st.size > MAX_NOTEBOOK_BYTES) {
        return { ok: false, error: "Notebook is missing or exceeds 16 MiB." };
      }
      const content = await Deno.readTextFile(p);
      const check = parseNotebook(content);
      if (!check.ok) return { ok: false, error: check.error };
      return { ok: true, path: p, content };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async saveNotebook(
    path: string,
    content: string,
  ): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
    const p = path.trim();
    if (!p.toLowerCase().endsWith(".ipynb")) {
      return { ok: false, error: "Notebook path must end with .ipynb." };
    }
    const check = parseNotebook(content);
    if (!check.ok) return { ok: false, error: check.error };
    try {
      const bytes = enc.encode(content);
      if (IS_WINDOWS) {
        await Deno.writeFile(p, bytes);
      } else {
        writeFileAtomic(p, bytes, 0o644);
      }
      return { ok: true, path: p };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async startServer(opts: {
    cwd?: string;
    port?: number;
  }): Promise<
    { ok: true; server: JupyterRunningServer } | { ok: false; error: string }
  > {
    const dir = opts.cwd?.trim() || Deno.env.get("HOME") || ".";
    const port = Math.max(1024, Math.min(65535, Math.round(opts.port ?? 8888)));
    const tools = await this.#detectTools();
    let bin: string | undefined;
    let args: string[];
    if (tools.jupyterBin) {
      bin = tools.jupyterBin;
      args = [
        "lab",
        "--no-browser",
        "--ip=127.0.0.1",
        `--port=${port}`,
      ];
    } else if (tools.uvBin) {
      bin = tools.uvBin;
      args = [
        "tool",
        "run",
        "jupyterlab",
        "--no-browser",
        "--ip=127.0.0.1",
        `--port=${port}`,
      ];
    } else {
      return {
        ok: false,
        error:
          "Neither `jupyter` nor `uv` was found on PATH. Install with `pip install jupyterlab` or `brew install uv`.",
      };
    }

    try {
      const child = new Deno.Command(bin, {
        args,
        cwd: dir,
        env: { PATH: programPath(bin) },
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
      }).spawn();

      const id = `jlab-${++this.#nextId}`;
      let buf = "";
      let foundUrl: string | null = null;
      const deadline = Date.now() + 18_000;

      const pump = async (stream: ReadableStream<Uint8Array>) => {
        const reader = stream.getReader();
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (buf.length < 32_000) buf += dec.decode(value, { stream: true });
            if (!foundUrl) foundUrl = extractJupyterLaunchUrl(buf);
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

      if (!foundUrl) {
        try {
          child.kill();
        } catch { /* ignore */ }
        return {
          ok: false,
          error: `JupyterLab did not print a server URL within 18s. Output: ${
            buf.slice(-300).trim()
          }`,
        };
      }

      const info: JupyterRunningServer = {
        id,
        url: foundUrl,
        port,
        rootDir: dir,
        pid: child.pid,
        managed: true,
      };
      this.#managed.set(id, { id, child, info });
      void child.status.then(() => {
        this.#managed.delete(id);
      }).catch(() => {
        this.#managed.delete(id);
      });
      return { ok: true, server: info };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  stopServer(id: string): { ok: boolean } {
    const m = this.#managed.get(id);
    if (!m) return { ok: false };
    this.#managed.delete(id);
    try {
      m.child.kill();
    } catch { /* already exited */ }
    return { ok: true };
  }

  stopAll(): void {
    for (const id of [...this.#managed.keys()]) this.stopServer(id);
  }

  async executeCell(opts: {
    code: string;
    language: string;
    kernelName?: string;
    cwd?: string;
    executionCount: number;
  }): Promise<JupyterExecuteResult> {
    const start = Date.now();
    const lang = (opts.language || "python").toLowerCase();
    const cwd = opts.cwd?.trim() || undefined;

    if (lang === "python") {
      const py = (await resolveProgram("python3")) ??
        (await resolveProgram("python"));
      if (!py) {
        return {
          ok: false,
          executionCount: opts.executionCount,
          durationMs: Date.now() - start,
          outputs: [{
            output_type: "error",
            ename: "KernelNotFound",
            evalue: "python3 not found on PATH",
            traceback: ["Install Python 3 or activate a virtualenv."],
          }],
          error: "python3 not found on PATH",
        };
      }
      try {
        const child = new Deno.Command(py, {
          args: ["-u", "-c", PY_CELL_WRAPPER],
          ...(cwd ? { cwd } : {}),
          env: { PATH: programPath(py), PYTHONIOENCODING: "utf-8" },
          stdin: "piped",
          stdout: "piped",
          stderr: "piped",
          signal: AbortSignal.timeout(30_000),
        }).spawn();
        const w = child.stdin.getWriter();
        await w.write(enc.encode(opts.code));
        await w.close();
        const res = await child.output();
        const rawOut = dec.decode(res.stdout);
        const rawErr = dec.decode(res.stderr);
        const marker = "__QUTTY_JUPYTER_JSON__";
        const idx = rawOut.lastIndexOf(marker);
        const outputs: NotebookOutput[] = [];
        if (idx >= 0) {
          const parsed = JSON.parse(rawOut.slice(idx + marker.length)) as {
            stdout?: string;
            stderr?: string;
            error?:
              | { ename: string; evalue: string; traceback: string[] }
              | null;
          };
          if (parsed.stdout) {
            outputs.push({
              output_type: "stream",
              name: "stdout",
              text: parsed.stdout,
            });
          }
          if (parsed.stderr) {
            outputs.push({
              output_type: "stream",
              name: "stderr",
              text: parsed.stderr,
            });
          }
          if (parsed.error) {
            outputs.push({
              output_type: "error",
              ename: parsed.error.ename,
              evalue: parsed.error.evalue,
              traceback: parsed.error.traceback,
            });
          }
          return {
            ok: !parsed.error,
            executionCount: opts.executionCount,
            durationMs: Date.now() - start,
            outputs,
            ...(parsed.error ? { error: parsed.error.evalue } : {}),
          };
        }
        if (rawOut) {
          outputs.push({ output_type: "stream", name: "stdout", text: rawOut });
        }
        if (rawErr) {
          outputs.push({ output_type: "stream", name: "stderr", text: rawErr });
        }
        return {
          ok: res.success,
          executionCount: opts.executionCount,
          durationMs: Date.now() - start,
          outputs,
        };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return {
          ok: false,
          executionCount: opts.executionCount,
          durationMs: Date.now() - start,
          outputs: [{
            output_type: "error",
            ename: "ExecutionError",
            evalue: msg,
            traceback: [msg],
          }],
          error: msg,
        };
      }
    }

    // Denext (TypeScript), Deno (TypeScript), Node.js (JavaScript), R via Rscript, or Bash/Sh.
    const wantDenext = opts.kernelName === "denext";
    const wantNode = !wantDenext && (
      opts.kernelName === "nodejs" ||
      opts.kernelName === "javascript" ||
      opts.kernelName === "ijavascript" ||
      (lang === "javascript" && opts.kernelName !== "deno")
    );
    let runtimeSpec: { cmd: string; args: string[] };
    if (wantDenext) {
      const denextCli = await resolveProgram("denext");
      runtimeSpec = denextCli
        ? { cmd: "denext", args: ["deno", "eval", "--no-lock", opts.code] }
        : { cmd: "deno", args: ["eval", "--no-lock", opts.code] };
    } else if (wantNode) {
      runtimeSpec = { cmd: "node", args: ["-e", opts.code] };
    } else if (
      lang === "typescript" || lang === "javascript" ||
      opts.kernelName === "deno"
    ) {
      runtimeSpec = { cmd: "deno", args: ["eval", "--no-lock", opts.code] };
    } else if (lang === "r") {
      runtimeSpec = { cmd: "Rscript", args: ["-e", opts.code] };
    } else {
      runtimeSpec = { cmd: "bash", args: ["-c", opts.code] };
    }

    const bin = await resolveProgram(runtimeSpec.cmd);
    if (!bin) {
      return {
        ok: false,
        executionCount: opts.executionCount,
        durationMs: Date.now() - start,
        outputs: [{
          output_type: "error",
          ename: "KernelNotFound",
          evalue: `${runtimeSpec.cmd} not found on PATH`,
          traceback: [`${runtimeSpec.cmd} not found on PATH`],
        }],
        error: `${runtimeSpec.cmd} not found on PATH`,
      };
    }

    const r = await runQuick(bin, runtimeSpec.args, cwd, 30_000);
    const outputs: NotebookOutput[] = [];
    if (r.stdout) {
      outputs.push({ output_type: "stream", name: "stdout", text: r.stdout });
    }
    if (r.stderr) {
      outputs.push({ output_type: "stream", name: "stderr", text: r.stderr });
    }
    return {
      ok: r.ok,
      executionCount: opts.executionCount,
      durationMs: Date.now() - start,
      outputs,
      ...(!r.ok
        ? { error: r.stderr.trim() || `${runtimeSpec.cmd} exited non-zero` }
        : {}),
    };
  }
}

const service = new JupyterService();

const discoverInput = objectSchema<{ cwd?: string }>((v, issues) => ({
  cwd: optStr(v, "cwd", issues),
}));

const openInput = objectSchema<{ path: string }>((v, issues) => ({
  path: str(v, "path", issues, 4096),
}));

const saveInput = objectSchema<{ path: string; content: string }>(
  (v, issues) => ({
    path: str(v, "path", issues, 4096),
    content: str(v, "content", issues, MAX_NOTEBOOK_BYTES),
  }),
);

const startServerInput = objectSchema<{ cwd?: string; port?: number }>(
  (v, issues) => ({
    cwd: optStr(v, "cwd", issues),
    ...(typeof v.port === "number" && Number.isInteger(v.port) &&
        v.port >= 1024 && v.port <= 65535
      ? { port: v.port }
      : {}),
  }),
);

const stopServerInput = objectSchema<{ id: string }>((v, issues) => ({
  id: str(v, "id", issues, 64),
}));

const executeCellInput = objectSchema<{
  code: string;
  language: string;
  kernelName?: string;
  cwd?: string;
  executionCount: number;
}>((v, issues) => ({
  code: str(v, "code", issues, 512 * 1024),
  language: str(v, "language", issues, 64),
  kernelName: optStr(v, "kernelName", issues, 64),
  cwd: optStr(v, "cwd", issues, 4096),
  executionCount: typeof v.executionCount === "number" &&
      Number.isInteger(v.executionCount) && v.executionCount >= 1
    ? v.executionCount
    : 1,
}));

export default defineDesktopExtension({
  name: "jupyter",
  setup: () => {
    globalThis.addEventListener("unload", () => service.stopAll());
  },
  methods: {
    discover: {
      input: discoverInput,
      handler: (args: unknown) =>
        service.discover((args as { cwd?: string }).cwd),
    },
    openNotebook: {
      input: openInput,
      handler: (args: unknown) =>
        service.openNotebook((args as { path: string }).path),
    },
    saveNotebook: {
      input: saveInput,
      handler: (args: unknown) => {
        const a = args as { path: string; content: string };
        return service.saveNotebook(a.path, a.content);
      },
    },
    startServer: {
      input: startServerInput,
      handler: (args: unknown) =>
        service.startServer(args as { cwd?: string; port?: number }),
    },
    stopServer: {
      input: stopServerInput,
      handler: (args: unknown) =>
        service.stopServer((args as { id: string }).id),
    },
    executeCell: {
      input: executeCellInput,
      handler: (args: unknown) =>
        service.executeCell(
          args as {
            code: string;
            language: string;
            kernelName?: string;
            cwd?: string;
            executionCount: number;
          },
        ),
    },
    ping: {
      input: emptyInput,
      handler: () => ({ ok: true }),
    },
  },
});
