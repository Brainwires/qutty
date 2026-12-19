/**
 * Client-side `JupyterBackend` interface and built-in interactive demo backend (for browser demo
 * and e2e tests). Mirrors `desktop/jupyter.ts` one-for-one.
 *
 * Pure and client-safe.
 *
 * @module
 */

import {
  createEmptyNotebook,
  type JupyterDiscovery,
  type JupyterExecuteResult,
  type JupyterRunningServer,
  type NotebookDoc,
  type NotebookOutput,
  parseNotebook,
  serializeNotebook,
} from "./nbformat.ts";

export interface JupyterBackend {
  discover(cwd?: string): Promise<JupyterDiscovery>;
  openNotebook(
    path: string,
  ): Promise<
    { ok: true; path: string; content: string } | { ok: false; error: string }
  >;
  saveNotebook(
    path: string,
    content: string,
  ): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  startServer(opts: { cwd?: string; port?: number }): Promise<
    { ok: true; server: JupyterRunningServer } | { ok: false; error: string }
  >;
  stopServer(id: string): Promise<{ ok: boolean }>;
  executeCell(opts: {
    code: string;
    language: string;
    kernelName?: string;
    cwd?: string;
    executionCount: number;
  }): Promise<JupyterExecuteResult>;
}

const DEMO_NOTEBOOK_DOC: NotebookDoc = {
  nbformat: 4,
  nbformat_minor: 5,
  kernelName: "python3",
  kernelDisplayName: "Python 3 (ipykernel)",
  language: "python",
  metadata: {},
  cells: [
    {
      id: "demo-md-1",
      cell_type: "markdown",
      source:
        "# CS 229 — Gradient Descent Lab\n\nWelcome to **Qutty + Jupyter**! Edit Markdown, run code cells with **Shift+Enter**, strip outputs before committing to Git, or launch full **JupyterLab** in a side-by-side tile.",
      execution_count: null,
      outputs: [],
      metadata: {},
    },
    {
      id: "demo-code-1",
      cell_type: "code",
      source:
        "xs = [1, 2, 3, 4, 5]\nys = [x ** 2 for x in xs]\nprint('Squares:', ys)\nprint('Mean:', sum(ys) / len(ys))",
      execution_count: 1,
      outputs: [
        {
          output_type: "stream",
          name: "stdout",
          text: "Squares: [1, 4, 9, 16, 25]\nMean: 11.0\n",
        },
      ],
      metadata: {},
    },
    {
      id: "demo-code-2",
      cell_type: "code",
      source:
        "# Try editing this cell and pressing Shift+Enter\nprint('Hello from Qutty Jupyter kernel!')",
      execution_count: null,
      outputs: [],
      metadata: {},
    },
  ],
};

/** Create an in-memory interactive Jupyter demo backend for browser & e2e mode. */
export function createDemoJupyterBackend(): JupyterBackend {
  const files = new Map<string, string>([
    [
      "/workspace/labs/lab01_gradient_descent.ipynb",
      serializeNotebook(DEMO_NOTEBOOK_DOC),
    ],
    [
      "/workspace/labs/lab02_sql_and_pandas.ipynb",
      serializeNotebook(
        createEmptyNotebook("python3", "Python 3 (ipykernel)", "python"),
      ),
    ],
  ]);
  const servers: JupyterRunningServer[] = [];

  return {
    discover(cwd = "/workspace/labs") {
      return Promise.resolve({
        jupyterBin: "/usr/local/bin/jupyter",
        pythonBin: "/usr/bin/python3",
        nodeBin: "/usr/local/bin/node",
        denextBin: "/Users/demo/.denext/bin/denext",
        denoBin: "/usr/local/bin/deno",
        uvBin: "/usr/local/bin/uv",
        kernels: [
          {
            name: "python3",
            displayName: "Python 3 (ipykernel)",
            language: "python",
          },
          {
            name: "nodejs",
            displayName: "Node.js (JavaScript)",
            language: "javascript",
          },
          {
            name: "denext",
            displayName: "Denext (TypeScript)",
            language: "typescript",
          },
          {
            name: "deno",
            displayName: "Deno (TypeScript)",
            language: "typescript",
          },
          { name: "ir", displayName: "R", language: "r" },
        ],
        servers: [...servers],
        notebooks: [...files.keys()],
        cwd,
        checkedAt: Date.now(),
      });
    },
    openNotebook(path) {
      const content = files.get(path);
      if (content === undefined) {
        return Promise.resolve({
          ok: false,
          error: `Notebook not found: ${path}`,
        });
      }
      return Promise.resolve({ ok: true, path, content });
    },
    saveNotebook(path, content) {
      const check = parseNotebook(content);
      if (!check.ok) return Promise.resolve({ ok: false, error: check.error });
      files.set(path, content);
      return Promise.resolve({ ok: true, path });
    },
    startServer(opts) {
      const port = opts.port ?? 8888;
      const server: JupyterRunningServer = {
        id: `demo-jlab-${port}`,
        url: `http://127.0.0.1:${port}/lab?token=qutty-demo-token`,
        port,
        rootDir: opts.cwd ?? "/workspace/labs",
        managed: true,
      };
      servers.push(server);
      return Promise.resolve({ ok: true, server });
    },
    stopServer(id) {
      const idx = servers.findIndex((s) => s.id === id);
      if (idx >= 0) servers.splice(idx, 1);
      return Promise.resolve({ ok: idx >= 0 });
    },
    executeCell(opts) {
      const lines = opts.code.split("\n");
      const printed: string[] = [];
      for (const l of lines) {
        const m = /^\s*(?:print|console\.log)\((.*)\)\s*;?\s*$/.exec(l);
        if (m) {
          printed.push(m[1].replace(/^['"]|['"]$/g, ""));
        }
      }
      const outputs: NotebookOutput[] = [
        {
          output_type: "stream",
          name: "stdout",
          text: printed.length > 0
            ? `${printed.join("\n")}\n`
            : `[demo ${opts.language} kernel] executed ${lines.length} line(s)\n`,
        },
      ];
      return Promise.resolve({
        ok: true,
        executionCount: opts.executionCount,
        durationMs: 12,
        outputs,
      });
    },
  };
}
