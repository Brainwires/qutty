import { assert, assertEquals, assertMatch } from "@std/assert";
import {
  buildJupyterHtmlSrcDoc,
  buildSshJupyterTunnelCommand,
  createEmptyNotebook,
  extractJupyterLaunchUrl,
  extractNotebookToc,
  jupyterTitle,
  notebookToScript,
  parseJupyterServerList,
  parseKernelspecList,
  parseNotebook,
  sanitizeHtmlOutput,
  sanitizeJupyterTile,
  serializeNotebook,
  stripNotebookOutputs,
  summarizeNotebookDiff,
} from "../lib/jupyter/nbformat.ts";
import { parseLatexMath, splitMarkdownMath } from "../lib/jupyter/math.ts";
import { createDemoJupyterBackend } from "../lib/jupyter/demo.ts";
import { resolveKernelKind } from "../desktop/jupyter-kernels.ts";
import {
  COURSE_STARTER_PACKS,
  coursePackById,
  coursePackToJson,
} from "../lib/workspace/course-packs.ts";
import {
  buildProjectTemplate,
  parseProjectTemplate,
} from "../lib/workspace/project-template.ts";
import {
  DEFAULT_SETTINGS,
  initialState,
  reduce,
} from "../lib/workspace/store.ts";
import {
  parseSnapshot,
  planRestore,
  snapshotOf,
} from "../lib/workspace/session.ts";
import type { DiffFile } from "../lib/scm/types.ts";

Deno.test("nbformat: parseNotebook, serializeNotebook, stripNotebookOutputs, and notebookToScript", () => {
  const raw = JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        name: "python3",
        display_name: "Python 3 (ipykernel)",
        language: "python",
      },
    },
    cells: [
      {
        cell_type: "markdown",
        id: "md-1",
        metadata: {},
        source: ["# Lab 1\n", "Hello world"],
      },
      {
        cell_type: "code",
        id: "code-1",
        execution_count: 3,
        metadata: {},
        source: ["x = 6 * 7\n", "print(x)"],
        outputs: [
          { output_type: "stream", name: "stdout", text: ["42\n"] },
          {
            output_type: "display_data",
            data: { "image/png": "iVBORw0KGgo=" },
            metadata: {},
          },
        ],
      },
    ],
  });

  const parsed = parseNotebook(raw);
  assert(parsed.ok);
  assertEquals(parsed.doc.kernelName, "python3");
  assertEquals(parsed.doc.cells.length, 2);
  assertEquals(parsed.doc.cells[1].execution_count, 3);
  assertEquals(parsed.doc.cells[1].outputs.length, 2);

  // Round-trip serialization preserves cells and outputs.
  const rt = parseNotebook(serializeNotebook(parsed.doc));
  assert(rt.ok);
  assertEquals(rt.doc.cells[1].source, "x = 6 * 7\nprint(x)");
  assertEquals(rt.doc.cells[1].outputs[0].text, "42\n");

  // Strip outputs clears outputs & execution counts cleanly for Git.
  const stripped = stripNotebookOutputs(parsed.doc);
  assertEquals(stripped.cells[1].execution_count, null);
  assertEquals(stripped.cells[1].outputs.length, 0);

  // Script export produces valid percent-cell Python script.
  const py = notebookToScript(parsed.doc);
  assertMatch(py, /# %% \[markdown\]/);
  assertMatch(py, /print\(x\)/);
});

Deno.test("Jupyter discovery parsers: kernelspecs, server list (JSON & text), and launch URL", () => {
  const kernels = parseKernelspecList(JSON.stringify({
    kernelspecs: {
      python3: {
        resource_dir: "/opt/venv/share/jupyter/kernels/python3",
        spec: { display_name: "Python 3 (venv)", language: "python" },
      },
      deno: {
        spec: { display_name: "Deno", language: "typescript" },
      },
    },
  }));
  assertEquals(kernels.length, 2);
  assertEquals(kernels[0].displayName, "Python 3 (venv)");
  assertEquals(kernels[1].language, "typescript");

  const servers = parseJupyterServerList(
    `${
      JSON.stringify({
        url: "http://localhost:8888/",
        token: "abc123",
        port: 8888,
        root_dir: "/proj",
        pid: 42,
      })
    }\n` +
      `http://127.0.0.1:8889/?token=xyz :: /other/dir\n`,
  );
  assertEquals(servers.length, 2);
  assertEquals(servers[0].url, "http://localhost:8888/lab?token=abc123");
  assertEquals(servers[1].port, 8889);
  assertEquals(servers[1].rootDir, "/other/dir");

  const launchUrl = extractJupyterLaunchUrl(
    "[I 2026] Or copy and paste one of these URLs:\n    http://127.0.0.1:8890/lab?token=deadbeef01\n",
  );
  assertEquals(launchUrl, "http://127.0.0.1:8890/lab?token=deadbeef01");
});

Deno.test("SSH JupyterLab tunnel builder validates host and rejects shell injection", () => {
  const cmd = buildSshJupyterTunnelCommand({
    host: "alice@gpu01.cs.edu",
    localPort: 8899,
    remotePort: 8888,
    remoteDir: "~/cs229/lab2",
  });
  assertEquals(
    cmd,
    `ssh -t -L 8899:127.0.0.1:8888 alice@gpu01.cs.edu "cd '~/cs229/lab2' && jupyter lab --no-browser --ip=127.0.0.1 --port=8888"`,
  );
  assertEquals(
    buildSshJupyterTunnelCommand({ host: "-oProxyCommand=id" }),
    null,
  );
  assertEquals(buildSshJupyterTunnelCommand({ host: "host; rm -rf /" }), null);
  assertEquals(buildSshJupyterTunnelCommand({ host: "" }), null);
});

Deno.test("summarizeNotebookDiff filters noisy execution counts and base64 blobs", () => {
  const file: DiffFile = {
    oldPath: "lab1.ipynb",
    newPath: "lab1.ipynb",
    header: [],
    binary: false,
    hunks: [
      {
        header: "@@ -10,6 +10,6 @@",
        oldStart: 10,
        oldLines: 6,
        newStart: 10,
        newLines: 6,
        lines: [
          '    "cell_type": "code",',
          '-   "execution_count": 1,',
          '+   "execution_count": 2,',
          '    "source": [',
          '-    "lr = 0.01\\n"',
          '+    "lr = 0.001\\n"',
          "    ],",
          `+    "image/png": "${"A".repeat(500)}"`,
        ],
      },
    ],
  };
  const summary = summarizeNotebookDiff(file);
  assertEquals(summary.skippedNoise, 3);
  assertEquals(summary.blocks.length, 1);
  assertEquals(
    summary.blocks[0].lines.some((l) =>
      l.kind === "del" && l.text === "lr = 0.01"
    ),
    true,
  );
  assertEquals(
    summary.blocks[0].lines.some((l) =>
      l.kind === "add" && l.text === "lr = 0.001"
    ),
    true,
  );
});

Deno.test("Demo JupyterBackend discovers notebooks/kernels, runs cells, and manages local servers", async () => {
  const demo = createDemoJupyterBackend();
  const d = await demo.discover();
  assert(d.kernels.length >= 2);
  assert(d.notebooks.length >= 1);

  const opened = await demo.openNotebook(d.notebooks[0]);
  assert(opened.ok);
  const parsed = parseNotebook(opened.content);
  assert(parsed.ok);

  const exec = await demo.executeCell({
    code: 'print("42")',
    language: "python",
    executionCount: 1,
  });
  assertEquals(exec.ok, true);
  assertEquals(exec.outputs[0].text, "42\n");

  const nodeKernel = d.kernels.find((k) => k.name === "nodejs");
  assertEquals(nodeKernel?.language, "javascript");
  const denextKernel = d.kernels.find((k) => k.name === "denext");
  const denoKernel = d.kernels.find((k) => k.name === "deno");
  assertEquals(denextKernel?.displayName, "Denext (TypeScript)");
  assertEquals(denoKernel?.displayName, "Deno (TypeScript)");
  const jsExec = await demo.executeCell({
    code: 'console.log("hello node")',
    language: "javascript",
    kernelName: "nodejs",
    executionCount: 2,
  });
  assertEquals(jsExec.ok, true);
  assertEquals(jsExec.outputs[0].text, "hello node\n");

  const started = await demo.startServer({ port: 8891 });
  assert(started.ok);
  assertEquals(started.server.port, 8891);
  const stopped = await demo.stopServer(started.server.id!);
  assertEquals(stopped.ok, true);

  const empty = createEmptyNotebook();
  const saved = await demo.saveNotebook(
    "/workspace/labs/new.ipynb",
    serializeNotebook(empty),
  );
  assert(saved.ok);
});

Deno.test("Course Starter Packs validate and round-trip cleanly as .qutty.json templates", () => {
  assertEquals(COURSE_STARTER_PACKS.length, 4);
  for (const pack of COURSE_STARTER_PACKS) {
    assertEquals(coursePackById(pack.id)?.id, pack.id);
    const json = coursePackToJson(pack);
    const parsed = parseProjectTemplate(json);
    assert(parsed.ok, `Pack ${pack.id} failed template parse`);
    assertEquals(parsed.template.tiles.length, pack.template.tiles.length);
  }
});

Deno.test("JupyterTile store, snapshot restore, and project-template round-trip", () => {
  const tile = sanitizeJupyterTile({
    tab: "notebook",
    notebookPath: "/labs/hw1.ipynb",
    hubUrl: "https://jupyterhub.cs.edu",
    remotePort: 8888,
  })!;
  assertEquals(jupyterTitle(tile), "Jupyter — hw1.ipynb");

  let s = initialState(DEFAULT_SETTINGS);
  s = reduce(s, { type: "add", id: "t1", now: 1001, jupyter: tile });
  assertEquals(s.terminals.length, 1);
  assertEquals(s.terminals[0].title, "Jupyter — hw1.ipynb");

  s = reduce(s, {
    type: "updateJupyter",
    id: "t1",
    patch: { tab: "ssh", notebookPath: undefined, sshHost: "gpu.cs.edu" },
  });
  assertEquals(s.terminals[0].title, "Jupyter SSH — gpu.cs.edu");

  const snap = snapshotOf(s, 2, () => undefined);
  const parsedSnap = parseSnapshot(JSON.parse(JSON.stringify(snap)))!;
  const restored = planRestore(parsedSnap, [])!;
  assertEquals(restored.terminals.length, 1);
  assertEquals(restored.terminals[0].jupyter?.sshHost, "gpu.cs.edu");

  const tpl = buildProjectTemplate(s.terminals, "master-stack", "ML Lab");
  assertEquals(tpl.tiles[0].kind, "jupyter");
});

Deno.test("LaTeX math parser and Markdown math splitter handle equations safely", () => {
  const segs = splitMarkdownMath(
    "Cost is $50, inline $\\alpha + \\frac{1}{2}$, code `$x$`, and $$E = mc^2$$.",
  );
  assertEquals(
    segs.filter((s) => s.kind === "inline-math").map((s) => s.tex),
    ["\\alpha + \\frac{1}{2}"],
  );
  assertEquals(
    segs.filter((s) => s.kind === "display-math").map((s) => s.tex),
    ["E = mc^2"],
  );

  const nodes = parseLatexMath("\\frac{\\nabla L}{\\sqrt{n}} + \\mathbb{R}^d");
  assert(nodes.some((n) => n.kind === "frac"));
  assert(nodes.some((n) => n.kind === "sup"));
});

Deno.test("sanitizeHtmlOutput preserves Pandas tables and strips XSS payloads", async () => {
  const dirty =
    '<table class="dataframe"><tr><td onclick="alert(1)">42</td></tr></table>' +
    '<script>evil()</script><iframe src="https://x"></iframe>' +
    '<a href="javascript:alert(2)">click</a>';
  const clean = sanitizeHtmlOutput(dirty);
  assertMatch(clean, /<table class="dataframe">/);
  assertMatch(clean, />42<\/td>/);
  assertEquals(clean.includes("<script"), false);
  assertEquals(clean.includes("<iframe"), false);
  assertEquals(clean.includes("onclick"), false);
  assertEquals(clean.includes("javascript:"), false);

  // C3 bypass regressions: nested tags, style/svg/math/foreignObject/form/meta/base/link,
  // slash- and quote-delimited event handlers, unquoted and entity-encoded dangerous URLs.
  const bypasses = [
    "<scr<script>ipt>alert(1)</script>",
    "<style>body{background:url(javascript:alert(1))}</style>",
    "<svg><script>alert(1)</script></svg>",
    "<math><mtext><img src=x onerror=alert(1)></mtext></math>",
    "<foreignObject><body onload=alert(1)></body></foreignObject>",
    '<form action="https://evil.test"><input name="x"></form>',
    '<meta http-equiv="refresh" content="0;url=https://evil.test">',
    '<base href="https://evil.test/">',
    '<link rel="stylesheet" href="https://evil.test/x.css">',
    "<img/onerror=alert(1)>",
    '<a href="https://ok.example"onclick="alert(1)">ok</a>',
    "<div title='x'onmouseover=alert(1)>hi</div>",
    "<a href=javascript:alert(1)>unquoted</a>",
    '<a href="&#x6a;avascript:alert(1)">hex-entity</a>',
    '<a href="&#106;avascript:alert(1)">dec-entity</a>',
    '<a href="java&#x09;script:alert(1)">tab-entity</a>',
    '<a href="vbscript:msgbox(1)">vbs</a>',
    '<a href="data:text/html,<script>alert(1)</script>">data-html</a>',
    '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
  ];
  for (const payload of bypasses) {
    const out = sanitizeHtmlOutput(payload).toLowerCase();
    assertEquals(out.includes("<script"), false, payload);
    assertEquals(out.includes("<style"), false, payload);
    assertEquals(out.includes("<svg"), false, payload);
    assertEquals(out.includes("<math"), false, payload);
    assertEquals(out.includes("<foreignobject"), false, payload);
    assertEquals(out.includes("<form"), false, payload);
    assertEquals(out.includes("<meta"), false, payload);
    assertEquals(out.includes("<base"), false, payload);
    assertEquals(out.includes("<link"), false, payload);
    assertEquals(/on[a-z]+\s*=/.test(out), false, payload);
    assertEquals(out.includes("javascript:"), false, payload);
    assertEquals(out.includes("vbscript:"), false, payload);
    assertEquals(out.includes("data:text/html"), false, payload);
    assertEquals(out.includes("data:image/svg+xml"), false, payload);
  }

  // buildJupyterHtmlSrcDoc wraps sanitized output in a styled document.
  const doc = buildJupyterHtmlSrcDoc(
    "<table><tr><td>ok</td></tr></table><script>x()</script>",
  );
  assert(doc.includes("color-scheme: light dark"));
  assert(doc.includes("<table><tr><td>ok</td></tr></table>"));
  assertEquals(doc.includes("<script"), false);

  // app/jupyter-outputs.tsx must render text/html inside <iframe sandbox=""> with no dangerouslySetInnerHTML.
  const outSrc = await Deno.readTextFile(
    new URL("../app/jupyter-outputs.tsx", import.meta.url),
  );
  assertEquals(outSrc.includes("dangerouslySetInnerHTML"), false);
  assert(outSrc.includes('sandbox=""'));
  assertEquals(outSrc.includes("allow-scripts"), false);
  assertEquals(outSrc.includes("allow-same-origin"), false);
});

Deno.test("extractNotebookToc builds outline and skips fenced code blocks", () => {
  const nb = parseNotebook(JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      {
        cell_type: "markdown",
        id: "m1",
        metadata: {},
        source: "# Lab 1\n```python\n# not a heading\n```\n## Part A",
      },
      {
        cell_type: "code",
        id: "c1",
        metadata: {},
        source: "# comment",
        outputs: [],
      },
      { cell_type: "markdown", id: "m2", metadata: {}, source: "### Results" },
    ],
  }));
  assert(nb.ok);
  const toc = extractNotebookToc(nb.doc.cells);
  assertEquals(toc.map((t) => [t.level, t.text, t.cellId]), [
    [1, "Lab 1", "m1"],
    [2, "Part A", "m1"],
    [3, "Results", "m2"],
  ]);
});

Deno.test("Demo JupyterBackend stateful variables, completion, restart & kernel kind resolution", async () => {
  assertEquals(resolveKernelKind("python", "python3"), "python");
  assertEquals(resolveKernelKind("javascript", "nodejs"), "nodejs");
  assertEquals(resolveKernelKind("typescript", "denext"), "denext");
  assertEquals(resolveKernelKind("typescript", "deno"), "deno");
  assertEquals(resolveKernelKind("bash", "bash"), null);

  const demo = createDemoJupyterBackend();
  const r1 = await demo.executeCell({
    sessionId: "s1",
    code: "alpha = 99\nprint(alpha)",
    language: "python",
    executionCount: 1,
  });
  assertEquals(r1.ok, true);
  assertEquals(r1.outputs[0].text, "99\n");
  assert(r1.variables?.some((v) => v.name === "alpha" && v.value === "99"));

  const comp = await demo.completeCode({
    sessionId: "s1",
    language: "python",
    code: "alp",
    cursor: 3,
  });
  assertEquals(comp.matches, ["alpha"]);
  assertEquals(comp.replaceStart, 0);

  await demo.restartKernel("s1");
  const after = await demo.listVariables("s1");
  assertEquals(after.length, 0);
});
